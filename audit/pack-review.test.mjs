import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { announcement, catalog, endpoint } from "./pack-sources.mjs";
import { validateRoster } from "./pack-review.mjs";
import { decision, pools, schedule } from "./pack-rules.mjs";
import { applyDecisions } from "./pack-aggregate.mjs";

test("require the artist account, exact ID, post URL and text", () => {
  const id = "1772443418540863780",
    url = "https://x.com/triplescosmos/status/" + id;
  const tweet = {
    id,
    url,
    text: "S1-S10",
    author: { screen_name: "triplescosmos" },
  };
  const parse = (overrides) =>
    announcement(
      url,
      JSON.stringify({ code: 200, tweet: { ...tweet, ...overrides } }),
    );
  assert.equal(parse({}), tweet.text);
  for (const forged of [
    { id: "1" },
    { url: url + "2" },
    { author: { screen_name: "other" } },
    { text: "" },
  ])
    assert.throws(() => parse(forged), /Wrong announcement/);
  assert.throws(() => endpoint("catalog", "../private"));
  assert.throws(() => endpoint("notice", url + "?x"));
  assert.throws(() =>
    endpoint("notice", url.replace("triplescosmos", "other")),
  );
});

test("event totals need the full union and matching supplemental member IDs", () => {
  const row =
    'slug:"atom01-a-301z",collectionId:"Atom01 A 301Z",season:"Atom01",member:"A",members:["A"],artist:"triples",collectionNo:"301Z",class:"Double"';
  const page = 'slug:"drop",hasNext:!0,total:2,objekts:[' + row + "];$_TSR.e()";
  const p = catalog("drop", page);
  assert.equal(p.complete, false);
  const e = {
    event_id: "uuid",
    event_slug: "drop",
    artist_id: "triples",
    season: "Atom01",
    cards: 1,
  };
  const original = [p.cards[0]];
  const ref = "atom01-a-302z";
  const card = (id, collectionId = ref) => ({
    ref,
    body: JSON.stringify({
      data: {
        id: 5,
        collectionId,
        event: { id, slug: "drop", name: "Drop", eventType: "shop" },
      },
    }),
  });
  assert.equal(validateRoster(e, p, original, [card("uuid")]).size, 2);
  assert.throws(() => validateRoster(e, p, original, []), /Incomplete/);
  assert.throws(
    () => validateRoster(e, p, original, [card("other")]),
    /supplemental/,
  );
  assert.throws(
    () => validateRoster(e, p, original, [card("uuid", "different")]),
    /supplemental/,
  );
  assert.throws(
    () => validateRoster({ ...e, artist_id: "artms" }, p, original, []),
    /Unexpected/,
  );
  assert.throws(() => catalog("wrong", page), /Missing/);
  assert.throws(
    () => catalog("drop", page.replace("!0", "!1")),
    /Inconsistent/,
  );
  assert.throws(
    () =>
      catalog("drop", page.replace(row, row + "," + row).replace("!0", "!1")),
    /Inconsistent/,
  );
});

test("a sale, reward and adjacent components have independent rules", () => {
  const basis = (s, n, scope = "flagged") => decision(s, n, scope).basis;
  assert.equal(basis("artms-april-fools-day-2026", "330Z"), "duplicate_cap");
  assert.equal(
    basis("artms-april-fools-day-2026", "331Z", "held"),
    "holder_bonus",
  );
  assert.equal(
    basis("triples-summer-edition-2026", "330Z"),
    "member_compensation",
  );
  assert.equal(basis("triples-summer-edition-2026", "331Z"), "unresolved");
  assert.equal(basis("artms-abstract", "347Z", "disputed"), "badge_offer");
  assert.equal(basis("badge-war-2-girls-never-die", "315Z"), "team_report");
  assert.throws(() => basis("another-event", "347Z", "held"));
  for (const groups of Object.values(pools))
    assert.equal(new Set(groups.flat()).size, groups.flat().length);
  assert.equal(pools.partial_pool.flat().length, 20);
  assert.equal(
    schedule("triples-daily-fashion", 19),
    Date.parse("2026-07-01T01:45Z") / 1000,
  );
  assert.equal(schedule("triples-daily-fashion", 10), null);
  assert.equal(
    schedule("triples-summer-edition-2026", 21),
    Date.parse("2026-08-09T02:30Z") / 1000,
  );
});

test("isolate by recipient, preserve cross-number evidence, and compare distinct single deliveries", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`ATTACH ':memory:' AS m;
      CREATE TABLE reviewed(card_id,event_key,member_id,event_slug,collection_no,sale_supported);
      INSERT INTO reviewed VALUES (1,'a','one','event','301Z',1),(2,'a','two','event','301Z',1),(3,'b','two','event','302Z',1);
      CREATE TABLE assignments(card_id,code,pool,start_at);
      INSERT INTO assignments VALUES(1,1,0,10),(2,2,1,10),(3,2,1,NULL);
      CREATE TABLE findings(slug); INSERT INTO findings VALUES('event');
      CREATE TABLE m.observations(id,card_id,tx_id,wallet_id,wallet_mints,at,role,paired);
      INSERT INTO m.observations VALUES
        (1,1,1,1,2,12,1,0),(2,2,1,1,2,12,1,0),(3,1,1,2,1,12,1,0),
        (4,1,2,2,1,13,1,0),(5,2,3,1,1,14,1,0),(6,1,4,1,1,15,1,0),
        (7,1,5,1,2,16,1,0),(8,3,5,1,2,16,1,0),(9,2,6,1,2,17,1,0),
        (10,2,7,1,2,18,1,1),(11,1,7,1,2,18,1,0),(12,2,8,1,1,19,1,0);`);
    db.exec(
      readFileSync(new URL("pack-checks.sql", import.meta.url), "utf8").split(
        "-- Six match days",
      )[0],
    );
    assert.deepEqual(
      { ...db.prepare("SELECT batches,mixed,same_pool FROM sizes").get() },
      { batches: 1, mixed: 1, same_pool: 0 },
    );
    assert.equal(
      db.prepare("SELECT mixed_member FROM across_numbers").get().mixed_member,
      1,
    );
    assert.deepEqual(
      {
        ...db
          .prepare("SELECT wallets,repeated,expected FROM repeat_singles")
          .get(),
      },
      { wallets: 2, repeated: 1, expected: 1 },
    );
  } finally {
    db.close();
  }
});

test("member comparison excludes unavailable members, same-day FCOs and multi-copy batches", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`
      ATTACH ':memory:' AS k;
      ATTACH ':memory:' AS m;
      ATTACH ':memory:' AS a;
      CREATE TABLE k.reviewed(card_id,artist_id,member_id,event_key,event_slug,notice,signal);
      INSERT INTO k.reviewed VALUES(1,'a','p','key','drop','post','shop_sale'),
        (2,'a','q','key','drop','post','shop_sale');
      CREATE TABLE k.findings(event_key,basis);
      INSERT INTO k.findings VALUES('key','unresolved');
      CREATE TABLE m.daily(card_id,day);
      INSERT INTO m.daily VALUES(1,'2026-01-02'),(2,'2026-01-03');
      CREATE TABLE a.policy(card_id,member_id,basis);
      INSERT INTO a.policy VALUES(3,'p','seasonal'),(4,'q','seasonal'),(5,'r','seasonal');
      CREATE TABLE a.cards(card_id,artist_id);
      INSERT INTO a.cards VALUES(3,'a'),(4,'a'),(5,'a');
      CREATE TABLE a.supply(id,card_id,wallet_id,day,eligible);
      INSERT INTO a.supply VALUES
        (1,4,10,'2026-01-01',0),(2,3,10,'2026-01-01',1),
        (3,4,11,'2026-01-01',1),(4,5,12,'2026-01-01',1),
        (5,3,13,'2026-01-02',1),(6,3,14,'2026-01-01',1),
        (7,3,15,'2026-01-04',1);
      CREATE TABLE m.observations(id,card_id,wallet_id,wallet_mints,role,paired);
      INSERT INTO m.observations VALUES
        (10,1,10,1,1,0),(11,2,10,1,1,0),(12,2,11,1,1,0),
        (13,1,12,1,1,0),(14,1,13,1,1,0),(15,1,14,2,1,0),
        (16,1,15,1,1,0);`);
    db.exec(
      readFileSync(new URL("pack-affinity.sql", import.meta.url), "utf8"),
    );
    assert.deepEqual(
      { ...db.prepare("SELECT * FROM affinity").get() },
      {
        event_key: "key",
        recipients: 2,
        matched: 2,
        expected: 1,
      },
    );
  } finally {
    db.close();
  }
});

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(`ATTACH ':memory:' AS k;
    CREATE TABLE releases(rid INTEGER PRIMARY KEY,slug TEXT UNIQUE,artist_id);
    INSERT INTO releases VALUES(1,'group','a'),(2,'fco','a'),(3,'disputed','a'),(4,'override','a');
    CREATE TABLE policy(card_id INTEGER PRIMARY KEY,rid,member_id,basis,eligible,curated_mechanic,spin_output);
    INSERT INTO policy VALUES(1,1,'one','shop_inferred',1,NULL,0),(2,1,'two','shop_inferred',1,NULL,0),
      (3,2,'one','seasonal',1,NULL,1),(4,3,'one','conflict',0,'member_select',0),
      (5,4,'one','curated_exclusion',0,'member_select',0);
    CREATE TABLE cards AS SELECT card_id,'a' artist_id,'X' season,member_id member,'Double' objekt_class,'301Z' collection_no FROM policy;
    CREATE TABLE k.roster AS SELECT card_id,card_id event_id,season,member,collection_no number,objekt_class cls,1 reviewed FROM cards;
    CREATE TABLE k.reviewed AS SELECT card_id,card_id event_id,member_id event_slug,
      CASE card_id WHEN 1 THEN 'solo' WHEN 2 THEN 'held' ELSE 'disputed' END event_key,
      slug old_slug,basis,member_id,artist_id FROM policy JOIN releases USING(rid) WHERE card_id IN (1,2,4);
    CREATE TABLE k.findings(event_key,basis,hold);
    INSERT INTO k.findings VALUES('held','mixed',1),('disputed','badge_offer',0);`);
  return db;
}
test("split by card only, leave eligibility and exclusions intact elsewhere, roll back cleanly", () => {
  const db = fixture();
  try {
    db.exec("BEGIN");
    applyDecisions(db);
    assert.deepEqual(
      db
        .prepare(
          "SELECT slug,basis,eligible,spin_output FROM policy JOIN releases USING(rid) ORDER BY card_id",
        )
        .all()
        .map(Object.values),
      [
        ["solo", "shop_inferred", 1, 0],
        ["held", "hold_mixed", 0, 0],
        ["fco", "seasonal", 1, 1],
        ["disputed", "conflict", 0, 0],
        ["override", "curated_exclusion", 0, 0],
      ],
    );
    db.exec("ROLLBACK");
    assert.equal(
      db.prepare("SELECT count(*) n FROM policy WHERE rid=1").get().n,
      2,
    );
    db.exec("UPDATE k.roster SET number='302Z' WHERE card_id=1");
    assert.throws(() => applyDecisions(db), /Mismatched/);
    db.exec(
      "UPDATE k.roster SET number='301Z'; DELETE FROM k.reviewed WHERE card_id=2",
    );
    assert.throws(() => applyDecisions(db), /Mismatched/);
  } finally {
    db.close();
  }
});
