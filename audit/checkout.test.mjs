import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  shopLink,
  landing,
  secondaryURL,
  archiveResult,
} from "./checkout-sources.mjs";
import { verifyOffer, model, distinctGivenMixed } from "./checkout-review.mjs";

test("only allow the catalog's official public redirect patterns", () => {
  assert.equal(shopLink("http://bit.ly/49r3XbA"), "https://bit.ly/49r3XbA");
  for (const bad of [
    "https://bit.ly/49r3XbA?wallet=123",
    "https://bit.ly.invalid/49r3XbA",
    "https://shop.cosmo.fans/pay",
    "file:///local",
  ])
    assert.equal(shopLink(bad), null);
  const hop = {
    result: landing(
      "https://officialcosmo.onelink.me/DAxI/9xppn27k",
      "https://bit.ly/1234567",
    ),
  };
  assert.equal(
    secondaryURL({ hop }),
    "https://officialcosmo.onelink.me/DAxI/9xppn27k",
  );
  hop.result.fields.push("key");
  assert.equal(secondaryURL({ hop }), null);
  assert.throws(() => landing("file:///x", "https://bit.ly/1234567"));
});

test("archive errors remain distinct from successful empty results", () => {
  assert.deepEqual(archiveResult("[]", { ok: true }), []);
  assert.equal(archiveResult("offline", { ok: false }), null);
  assert.throws(() =>
    archiveResult('[["bad","https://example.org"]]', { ok: true }),
  );
  const records = archiveResult(
    '[["timestamp","original"],["20251201234845","https://shop.cosmo.fans/en/shop/detail-crypto/id?extra=redacted"]]',
    { ok: true },
  );
  assert.equal(records.length, 1);
  assert.equal(records[0].time, "20251201234845");
  assert.ok(!JSON.stringify(records).includes("redacted"));
});

test("bind random member evidence to the particular ARTMS Double listing and exact roster", () => {
  const [offer] = JSON.parse(
    readFileSync(new URL("checkout-evidence.json", import.meta.url), "utf8"),
  ).offers;
  const cards = ["HeeJin", "HaSeul", "KimLip", "JinSoul", "Choerry"].map(
    (member) => ({
      member,
      event_id: "f423dc5b-70b8-4aab-8df8-156177592151",
      event_slug: "artms-abstract",
      event_key: "artms-divine01-dco-347z",
      artist_id: "artms",
      season: "Divine01",
      cls: "Double",
      collection_no: "347Z",
      notice: "https://x.com/official_artms/status/1990948135556833365",
      cohort: "recorded",
    }),
  );
  assert.deepEqual(verifyOffer(offer, cards), {
    open: Date.parse("2025-11-20T01:00:00Z") / 1000,
    close: Date.parse("2025-11-23T01:00:00Z") / 1000,
  });
  for (const mismatch of [
    { number: "348Z" },
    { artist: "triples" },
    { season: "Atom01" },
    { event: "other" },
    { member_choice: "random_number" },
    { close: offer.open },
    { quantity: 4 },
  ]) {
    assert.throws(
      () => verifyOffer({ ...offer, ...mismatch }, cards),
      /mismatch/,
    );
  }
  assert.throws(() => verifyOffer(offer, cards.slice(1)), /mismatch/);
  assert.throws(
    () => verifyOffer(offer, [...cards.slice(0, 4), cards[0]]),
    /mismatch/,
  );
  assert.throws(
    () =>
      verifyOffer(
        offer,
        cards.map((c) => ({ ...c, cohort: "open" })),
      ),
    /mismatch/,
  );
});

test("conditional reference agrees with enumerated three and four card outcomes", () => {
  for (const roster of [2, 3, 4, 5, 8, 10])
    for (const n of [3, 4]) {
      let mixed = 0,
        distinct = 0;
      for (let index = 0; index < roster ** n; index++) {
        const names = new Set(
          Array.from(
            { length: n },
            (_, k) => Math.floor(index / roster ** k) % roster,
          ),
        );
        if (names.size > 1) mixed++;
        if (names.size === n) distinct++;
      }
      assert.ok(
        Math.abs(distinctGivenMixed(roster, n) - distinct / mixed) < 1e-12,
      );
    }
  assert.throws(() => distinctGivenMixed(4, 2));
  assert.throws(() =>
    model([{ n: 3, n_wallets: 2, same: 2, mixed: 1, all_distinct: 0 }], 4),
  );
  const a = model(
    [{ n: 3, n_wallets: 3, same: 1, mixed: 2, all_distinct: 1 }],
    5,
  );
  assert.equal(a.expected, 1);
});

test("count the first eligible size once and isolate joint Moonshot deliveries per recipient", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TEMP TABLE obs(event_key,event_slug,member_id,collection_no,
        wallet_id,card_id,tx_id,id,wallet_mints,role,paired);
     INSERT INTO obs VALUES
     ('a','artms-moonshot-usa-latam','p','320Z',1,1,11,1,3,1,0),
     ('a','artms-moonshot-usa-latam','p','320Z',1,1,11,2,3,1,0),
     ('a','artms-moonshot-usa-latam','p','320Z',1,1,11,3,3,1,0),
     ('a','artms-moonshot-usa-latam','p','320Z',1,1,12,4,3,1,0),
     ('a','artms-moonshot-usa-latam','q','320Z',1,2,12,5,3,1,0),
     ('a','artms-moonshot-usa-latam','r','320Z',1,3,12,6,3,1,0),
     ('a','artms-moonshot-usa-latam','p','320Z',2,1,12,7,3,1,0),
     ('a','artms-moonshot-usa-latam','q','320Z',2,2,12,8,3,1,0),
     ('b','artms-moonshot-usa-latam','q','321Z',2,4,12,9,3,1,0),
     ('b','artms-moonshot-usa-latam','q','321Z',3,4,13,10,3,1,0),
     ('b','artms-moonshot-usa-latam','p','321Z',3,5,13,11,3,1,0),
     ('b','artms-moonshot-usa-latam','q','321Z',3,4,13,12,3,1,1);`);
    const sql = readFileSync(new URL("checkout.sql", import.meta.url), "utf8");
    db.exec(
      sql.slice(
        sql.indexOf("CREATE TEMP TABLE bundles"),
        sql.indexOf("CREATE TEMP TABLE deductions"),
      ),
    );
    assert.deepEqual(
      { ...db.prepare("SELECT * FROM sample").get() },
      {
        event_key: "a",
        n: 3,
        n_wallets: 1,
        same: 1,
        mixed: 0,
        all_distinct: 0,
      },
    );
    assert.equal(db.prepare("SELECT count(*) n FROM bundles").get().n, 2);
    assert.deepEqual(
      {
        ...db
          .prepare("SELECT batches,both,both_mixed,unique_cards FROM tour")
          .get(),
      },
      { batches: 3, both: 1, both_mixed: 1, unique_cards: 2 },
    );
  } finally {
    db.close();
  }
});
