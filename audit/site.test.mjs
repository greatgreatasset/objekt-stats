import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempDisposableSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { walletFacts, fresh } from "./site-facts.mjs";
import { summarize } from "./site-seasons.mjs";
import { webSlug, mechanic } from "./site-releases.mjs";
import { fingerprint, putDays } from "./site-template.mjs";
import { append, head } from "./site-selector.mjs";
import { adapter, connect } from "./site-queries.mjs";
import {
  readRoundAccounting,
  readMemberTotals,
  isHistoryShadow,
} from "../apps/web/src/lib/server/release-accounting.ts";

test("remove only held observations, recompute exact member and artist sets and retain alternative windows", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`ATTACH ':memory:' AS a;
      CREATE TABLE a.policy(card_id,rid,tracked,member_id);
      INSERT INTO a.policy VALUES (1,1,1,'a'),(2,1,1,'b'),(3,2,1,'a'),(4,3,1,'a'),(5,4,1,NULL);
      CREATE TABLE a.releases(rid,artist_id);
      INSERT INTO a.releases VALUES(1,'artist'),(2,'artist'),(3,'artist'),(4,'artist');
      CREATE TABLE a.supply(card_id,wallet_id,eligible,eligible240);
      INSERT INTO a.supply VALUES (1,1,1,0),(2,1,1,1),(3,1,1,1),(3,2,1,1),(4,3,1,1),(1,4,0,0),(5,5,0,0);
      CREATE TABLE a.all_time(artist_id,eligible,wallets,eligible240,wallets240);
      INSERT INTO a.all_time VALUES('artist',5,3,4,3);
      CREATE TABLE a.member_all_time(member_id,eligible,wallets,eligible240,wallets240);
      INSERT INTO a.member_all_time VALUES('a',4,3,3,3),('b',1,1,1,1);
      CREATE TABLE exclusions(rid,cohort);
      INSERT INTO exclusions VALUES(2,'open'),(3,'companion');`);
    walletFacts(db);
    const values = (scenario, id) =>
      Object.values(
        db
          .prepare(
            "SELECT supply,recipients,eligible,wallets,eligible240,wallets240 FROM balances WHERE scenario=? AND member_id=?",
          )
          .get(scenario, id),
      );
    assert.deepEqual(values("baseline", ""), [7, 5, 5, 3, 4, 3]);
    assert.deepEqual(values("exclude65", ""), [7, 5, 3, 2, 2, 2]);
    assert.deepEqual(values("joint", ""), [7, 5, 2, 1, 1, 1]);
    assert.deepEqual(values("joint", "a"), [5, 4, 1, 1, 0, 0]);
  } finally {
    db.close();
  }
});

test("preserve a Spin-only day and daily distinct recipients", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`ATTACH ':memory:' AS a; ATTACH ':memory:' AS f;
     CREATE TABLE a.card_daily(card_id,day,supply,recipients);
     INSERT INTO a.card_daily VALUES(9,'2025-01-01',4,2);
     CREATE TABLE f.spin_days(card_id,day,n);
     INSERT INTO f.spin_days VALUES(9,'2025-01-01',1),(9,'2025-01-02',2);
     CREATE TABLE site_cards(card_id,slug); INSERT INTO site_cards VALUES(9,'card');
     CREATE TABLE collection_daily_mints(collection_slug,mint_date,mint_count,unique_minters,spin_count);`);
    putDays(db);
    assert.deepEqual(
      db
        .prepare(
          "SELECT mint_count,unique_minters,spin_count FROM collection_daily_mints ORDER BY mint_date",
        )
        .all()
        .map(Object.values),
      [
        [4, 2, 1],
        [0, 0, 2],
      ],
    );
  } finally {
    db.close();
  }
});

test("cutoffs use positive quantities, and grid controls stay outside candidate deductions", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE quantities(member_id,season,wallet_id,n,held,sibling,grids);
     INSERT INTO quantities VALUES('a','Spring',1,4,1,1,0),('a','Spring',2,3,3,0,7),('a','Spring',3,5,0,0,0);
     CREATE TABLE buckets(scenario,kind,member_id,season,wallets,total,top1,top3,top10,top25,top50,ten_sum,share);`);
    for (const name of ["baseline", "exclude65", "joint"])
      summarize(db, name, "objects");
    summarize(db, "baseline", "grids");
    assert.deepEqual(
      db
        .prepare("SELECT wallets,total,top1,top3 FROM buckets ORDER BY rowid")
        .all()
        .map(Object.values),
      [
        [3, 12, 5, 3],
        [2, 8, 5, 0],
        [2, 7, 5, 0],
        [1, 7, 7, 0],
      ],
    );
  } finally {
    db.close();
  }
});

test("route-safe event identity, held inventory and recorded offer", () => {
  const r = {
    original: "solo/artms/Atom02/Double/artms-heejin/abc",
    artist_id: "artms",
    season: "Atom02",
    cls: "Double",
    event_slug: "heejin-day",
    event_id: "abc",
  };
  assert.equal(webSlug(r), "artms-atom02-solo-heejin-day");
  assert.equal(
    webSlug({ ...r, cls: "Motion" }),
    "artms-atom02-solo-heejin-day-motion",
  );
  assert.equal(
    webSlug({
      ...r,
      original: "triples-cream02-dco-338z/abc",
      event_slug: "two-members",
    }),
    "triples-cream02-dco-338z-two-members",
  );
  assert.throws(() => webSlug({ ...r, event_id: "wrong" }));
  assert.equal(mechanic({ held: 1, members: 5 }), "unverified");
  assert.equal(
    mechanic({
      members: 0,
      original: "artms-divine01-dco-347z",
      basis: "conflict",
    }),
    "random_pack",
  );
  assert.equal(mechanic({ members: 1 }), "solo_select");
  assert.equal(mechanic({ members: 24 }), "member_select");
});

test("snapshot accounting preserves supply, removes non-Spin exclusions and never claims verified wallets", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE site_releases(slug,supply,recipients,wallets,paired,eligible);
     INSERT INTO site_releases VALUES('fco',12,6,3,4,7),('hold',5,4,0,0,0);
     CREATE TABLE collections(slug,artist_id,member_id,total_mints,spun_count);
     INSERT INTO collections VALUES('a','artms','one',12,8),('b','artms','one',5,2);
     CREATE TABLE site_cards(slug,eligible,eligible_spins); INSERT INTO site_cards VALUES('a',7,2),('b',0,0);
     PRAGMA query_only=ON`);
    const local = adapter(db);
    assert.equal(isHistoryShadow({}), false);
    const account = (slug, n, b, cls, stats) =>
      readRoundAccounting(
        local,
        {
          slug,
          totalMints: n,
          participatingMembers: stats.length,
          uniqueBuyers: b,
          objektClass: cls,
        },
        [{ totalMints: n }],
        stats,
      );
    assert.deepEqual(await account("fco", 12, 3, "First", [{ mintCount: 7 }]), {
      totalsMatch: true,
      walletsVerified: false,
      eligibleMints: 7,
      pairedRewards: 4,
      recipientWallets: 6,
    });
    assert.equal((await account("hold", 5, 0, "Double", [])).eligibleMints, 0);
    assert.equal(
      (await account("hold", 5, 1, "Double", [])).totalsMatch,
      false,
    );
    await assert.rejects(
      account("missing", 5, 0, "Double", []),
      /Missing historical release/,
    );
    const {
      results: [row],
    } = await readMemberTotals(local, "artms");
    assert.deepEqual(
      [row.all_time_mints, row.all_time_spun, row.paid_mints, row.paid_spun],
      [17, 10, 7, 2],
    );
    await assert.rejects(
      local.prepare("DELETE FROM collections").run(),
      /Write attempted/,
    );
  } finally {
    db.close();
  }
});

test("refuse existing outputs, inconsistent hashes, broken history and partial selector writes", async () => {
  const scratch = mkdtempDisposableSync(join(tmpdir(), "site-test-"));
  try {
    const dir = scratch.path,
      file = join(dir, "baseline.sqlite");
    writeFileSync(file, "untouched", { flag: "wx" });
    assert.throws(() => fresh(file), /EEXIST/);
    await assert.rejects(connect(file, "wrong", "baseline"), /digest/);
    assert.equal(readFileSync(file, "utf8"), "untouched");
    const data = { builds: { baseline: { hash: "a" }, joint: { hash: "b" } } };
    const r = {
      seq: 1,
      scenario: "baseline",
      hash: "a",
      parent: null,
      bundle: fingerprint(data),
    };
    assert.throws(
      () =>
        append(dir, r, () => {
          throw Error("interrupted");
        }),
      /interrupted/,
    );
    assert.equal(head(dir, data), null);
    writeFileSync(join(dir, "selections", "00000001.json"), JSON.stringify(r), {
      flag: "wx",
    });
    assert.deepEqual(head(dir, data), r);
    writeFileSync(
      join(dir, "selections", "00000002.json"),
      JSON.stringify({
        ...r,
        seq: 2,
        scenario: "joint",
        hash: "b",
        parent: "wrong",
      }),
      { flag: "wx" },
    );
    assert.throws(() => head(dir, data), /Broken selection/);
  } finally {
    scratch.remove();
  }
});
