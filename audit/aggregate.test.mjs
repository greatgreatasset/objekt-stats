import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { pair, walk, sources } from "./aggregate-pairs.mjs";
import { aggregate, read } from "./aggregate-summary.mjs";
import { compare } from "./aggregate-compare.mjs";
import { policyResolver } from "./purchase-policy.mjs";
import { BASE_ADDRESSES } from "../packages/indexer/src/constants.ts";

const spin = BASE_ADDRESSES.SPIN;
const inputs = {
  artists: [
    {
      id: "triples",
      members: ["A", "B"].map((name) => ({ name, id: "s" + name })),
    },
  ],
  roundsByArtist: {},
  drops: [],
};
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "objekt-aggregation-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const p = join(dir, "projection.sqlite"),
    a = join(dir, "aggregation.sqlite");
  const db = new DatabaseSync(p);
  db.exec(`
    CREATE TABLE manifest(format,stage,sealed_at);
    INSERT INTO manifest VALUES('objekt-stats/full-issuance/1','sealed',1);
    CREATE TABLE contracts(source,chain,contract);
    CREATE TABLE coverage(source,missing_blocks,gaps);
    CREATE TABLE cards(card_id,artist_id,season,member,objekt_class,on_offline,collection_no,collection_id,seasonal_edition);
    INSERT INTO cards VALUES(1,'triples','Old','A','First','online','101Z','Old A 101Z',1),
      (2,'triples','New','A','First','online','102Z','New A 102Z',1),
      (3,'triples','New','B','First','online','102Z','New B 102Z',1),
      (4,'artms','New','B','Special','online','201Z','New B 201Z',NULL);
    CREATE TABLE pair_review(token_id,artist_first,same_recipient,first_source,first_recipient,second_recipient);
    INSERT INTO pair_review VALUES(1,0,0,'polygon-triples','a','b');
    CREATE TABLE issuance(source,block_number,log_index,block_time,token_id,card_id,role,tx_hash,recipient);
    INSERT INTO issuance VALUES('polygon-triples',1,0,1,1,1,'polygon_pair_first','t','a'),
      ('polygon-artms',2,0,2,1,1,'polygon_pair_second','u','b'),
      ('abstract',10,1,100,2,1,'first_observed','ab','a'),
      ('abstract',10,2,100,3,1,'first_observed','ac','a'),
      ('abstract',15,0,190,4,2,'first_observed','ad','a'),
      ('abstract',15,1,190,5,3,'first_observed','ad','b'),
      ('abstract',16,0,191,6,2,'first_observed','ae','b'),
      ('abstract',17,0,193,7,3,'first_observed','af','a'),
      ('abstract',18,0,194,8,1,'first_observed','ag','${spin}'),
      ('base',1,0,250,9,2,'opening_without_prior','b1','a'),
      ('base',2,1,251,4,2,'repeated_mint','b2','a'),
      ('base',2,2,251,10,2,'first_observed','b2','a');
    CREATE TABLE spin_inputs(source,block_number,log_index,block_time,token_id,card_id,tx_hash,sender);
    INSERT INTO spin_inputs VALUES('abstract',11,0,100,2,1,'s1','a'),
      ('abstract',14,0,102,3,1,'s2','a'),('base',2,0,251,9,2,'s3','a');
  `);
  for (const s of sources) {
    db.prepare("INSERT INTO contracts VALUES(?,?,?)").run(
      s,
      s.split("-")[0],
      s,
    );
    for (let i = 0; i < 3; i++)
      db.prepare("INSERT INTO coverage VALUES(?,0,'[]')").run(s);
  }
  db.exec(`CREATE TABLE lineage AS SELECT DISTINCT token_id FROM issuance;
    CREATE TABLE events AS SELECT *,0 AS is_spin FROM issuance;
    CREATE INDEX event_token ON events(token_id);
    CREATE TABLE token_cards AS SELECT DISTINCT token_id,card_id FROM issuance;
    CREATE TABLE role_counts AS SELECT source,role,count(*) AS n FROM issuance GROUP BY 1,2;
    CREATE TABLE stream_counts AS SELECT c.source,(SELECT count(*) FROM issuance WHERE source=c.source) mints,
      (SELECT count(*) FROM spin_inputs WHERE source=c.source) spins FROM contracts c`);
  db.close();
  return { p, a };
}

test("rolls up exact sets, keeps opening and Polygon alternatives and excludes only the paired output", async (t) => {
  const { p, a } = fixture(t);
  const run = await pair(p, a);
  assert.equal(run.total, 15);
  await assert.rejects(pair(p, a), /EEXIST/);
  assert.throws(() => read(a), /sealed/);
  await assert.rejects(
    aggregate(a, p, { ...inputs, drops: [drop, drop] }),
    /Duplicate cached/,
  );
  await aggregate(a, p, inputs);
  assert.equal(read(a)[0][0].stage, "sealed");
  await assert.rejects(aggregate(a, p, inputs), /paired/);
  const check = await compare(a, p);
  assert.equal(check.alternatives[0].wallets, 2);
  assert.equal(check.alternatives[0].extra_opening, 1);
  assert.equal(check.alternatives[0].affected_address_balances, 2);
  assert.equal(check.direct[0].paired, 0);
  const db = new DatabaseSync(a, { readOnly: true });
  try {
    const n = (sql) => Object.values(db.prepare(sql).get())[0];
    assert.equal(n("SELECT count(*) FROM supply"), 10);
    assert.equal(n("SELECT count(*) FROM spin_pairs"), 1);
    assert.equal(n("SELECT input_token FROM spin_pairs"), 2);
    assert.equal(n("SELECT output_token FROM spin_pairs"), 4);
    assert.equal(n("SELECT input_season FROM spin_pairs"), "Old");
    assert.equal(n("SELECT output_season FROM spin_pairs"), "New");
    assert.equal(n("SELECT candidates FROM spin_pairs"), 2);
    assert.equal(n("SELECT sum(pairs240) FROM window_comparison"), 2);
    assert.equal(n("SELECT eligible FROM supply WHERE token_id=10"), 1);
    assert.equal(n("SELECT eligible FROM supply WHERE token_id=4"), 0);
    assert.equal(n("SELECT wallets FROM all_time"), 2);
    assert.equal(
      n(
        "SELECT wallets FROM release_totals WHERE slug='triples-new-fco-ed1-digital'",
      ),
      2,
    );
    assert.equal(
      n(
        "SELECT sum(wallets) FROM release_members WHERE rid=(SELECT rid FROM release_totals WHERE slug='triples-new-fco-ed1-digital')",
      ),
      4,
    );
    assert.equal(
      n("SELECT count(*) FROM rankings WHERE scenario='primary'"),
      2,
    );
  } finally {
    db.close();
  }
});

const first = {
  artist_id: "triples",
  member: "A",
  season: "New",
  objekt_class: "First",
  on_offline: "online",
  collection_no: "101Z",
  collection_id: "New A 101Z",
  seasonal_edition: 1,
};
const dco = {
  ...first,
  objekt_class: "Double",
  collection_no: "325Z",
  collection_id: "New A 325Z",
  seasonal_edition: null,
};
const drop = {
  artist_id: "triples",
  season: "New",
  collection_no: "325Z",
  provenance_class: "shop_paid",
  event_type: "shop",
};
function rule(card, cache = [], rounds = []) {
  return policyResolver({
    ...inputs,
    drops: cache,
    roundsByArtist: { triples: rounds },
  })(card);
}

test("protects seasonal FCOs and curated prices, blocks conflicting, mixed, random and unverified demand", () => {
  const curated = {
    slug: "override",
    collectionMatchers: {
      seasons: ["New"],
      collectionNos: ["101Z", "325Z"],
      memberIds: ["sA"],
    },
    onOffline: "online",
    objektClass: "Mixed",
    saleMechanic: "member_select",
    unitPriceUsd: 4.25,
  };
  for (const collectionNo of ["101Z", "108Z", "109Z", "116Z", "117Z", "120Z"]) {
    const c = {
      ...first,
      collection_no: collectionNo,
      seasonal_edition:
        Number(collectionNo.slice(0, 3)) <= 108
          ? 1
          : Number(collectionNo.slice(0, 3)) <= 116
            ? 2
            : 3,
    };
    assert.equal(
      rule(c, [
        { ...drop, collection_no: collectionNo, provenance_class: "pass_plus" },
      ]).eligible,
      1,
    );
  }
  assert.equal(
    rule({ ...first, collection_no: "121Z", seasonal_edition: null }).eligible,
    0,
  );
  assert.equal(
    rule(first, [], [{ ...curated, includeInPopularity: false }]).eligible,
    0,
  );
  assert.equal(
    rule(first, [], [{ ...curated, saleMechanic: "reward" }]).eligible,
    0,
  );
  assert.equal(rule(dco).basis, "unverified");
  assert.equal(rule(dco, [drop]).basis, "shop_inferred");
  assert.equal(rule({ ...dco, member: "unknown" }, [drop]).eligible, 0);
  assert.equal(
    rule({ ...dco, on_offline: "offline" }, [drop]).basis,
    "physical_scan",
  );
  assert.equal(rule({ ...dco, artist_id: "idntt" }, [drop]).eligible, 0);
  assert.equal(
    rule(dco, [{ ...drop, event_name: "S21-S24 Blind DCO" }]).basis,
    "random_pack",
  );
  assert.equal(
    rule({ ...dco, season: "Atom02" }, [{ ...drop, season: "Atom02" }]).basis,
    "random_pack",
  );
  for (const p of ["pass_plus", "free_reward", "dual_distribution"]) {
    const bad = [{ ...drop, provenance_class: p }];
    assert.equal(rule(dco, bad).eligible, 0);
    const r = rule(dco, bad, [curated]);
    assert.equal(r.basis, "conflict");
    assert.equal(r.curated.unitPriceUsd, 4.25);
    assert.equal(r.slug, "override");
    assert.equal(r.eligible, 0);
  }
  assert.throws(() => rule(dco, [drop, drop]), /Duplicate cached/);
  assert.throws(
    () => rule(dco, [], [curated, curated]),
    /Overlapping curation/,
  );
});

const classes = new Map([
  [1, { artist: "triples", output: true }],
  [2, { artist: "artms", output: true }],
  [3, { artist: "triples", output: false }],
  [4, { artist: "idntt", output: true }],
]);
function match(rows) {
  const result = [],
    wallets = new Map();
  walk(
    rows,
    classes,
    (w) => {
      if (!wallets.has(w)) wallets.set(w, wallets.size + 1);
      return wallets.get(w);
    },
    0,
    (...r) =>
      result.push({ n: r[10], short: r[11], choices: r[12], long: r[13] }),
  );
  return result;
}
test("a mint cannot precede its input, consume another artist or use a mixed wallet batch", () => {
  const m = "first_observed",
    s = "spin";
  const rows = [
    [1, 0, 1, 1, 1, 1, m, "a", "w"],
    [1, 1, 1, 2, 1, 1, s, "b", "w"],
    [1, 2, 1, 3, 2, 2, m, "c", "w"],
    [1, 3, 1, 4, 3, 1, m, "d", "w"],
    [1, 4, 1, 5, 1, 1, m, "e", "w"],
    [1, 5, 1, 6, 1, 1, "repeated_mint", "e", "w"],
    [1, 6, 1, 7, 1, 1, m, "f", "w"],
    [1, 7, 1, 8, 1, 1, m, "f", "v"],
    [2, 0, 2, 9, 1, 1, s, "g", "w"],
    [3, 0, 242, 10, 1, 1, m, "h", "w"],
    [4, 0, 243, 11, 1, 1, s, "i", "w"],
    [5, 0, 484, 12, 1, 1, m, "j", "w"],
  ];
  assert.deepEqual(
    match(rows).map((r) => [r.n, r.short, r.long]),
    [
      [1, null, null],
      [0, null, null],
      [1, null, null],
      [1, null, null],
      [2, null, null],
      [2, null, null],
      [1, 2, 2],
      [1, null, null],
      [0, null, null],
      [1, null, 9],
      [0, null, null],
      [1, null, null],
    ],
  );
  assert.throws(
    () =>
      match([
        [1, 1, 2, 1, 1, 1, m, "a", "w"],
        [1, 0, 2, 2, 1, 1, s, "b", "w"],
      ]),
    /chain order/,
  );
});

test("streaming matches an independent input-first search across queue expiry and overlapping windows", () => {
  let seed = 77;
  const random = (n) => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return Math.floor((seed / 4294967296) * n);
  };
  let time = 0;
  const rows = Array.from({ length: 25000 }, (_, i) => [
    i,
    0,
    (time += random(4)),
    i + 1,
    1 + random(2),
    1,
    random(2) ? "spin" : "first_observed",
    String(i),
    String(random(5)),
  ]);
  const matched = match(rows);
  for (const [window, key] of [
    [90, "short"],
    [240, "long"],
  ]) {
    const inputs = new Map();
    for (let i = 0; i < rows.length; i++) {
      const a = rows[i];
      if (a[6] !== "spin") continue;
      for (let j = i + 1; j < rows.length && rows[j][2] - a[2] <= window; j++) {
        const b = rows[j];
        if (
          !inputs.has(j) &&
          b[6] === "first_observed" &&
          a[4] === b[4] &&
          a[8] === b[8]
        ) {
          inputs.set(j, i + 1);
          break;
        }
      }
    }
    for (let i = 0; i < matched.length; i++)
      assert.equal(matched[i][key], inputs.get(i) ?? null);
  }
});
