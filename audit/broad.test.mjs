import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { decide, checkBinding, lineage } from "./broad-seed.mjs";
import { walletDigest } from "./broad-oracle.mjs";
import { migrations } from "./site-template.mjs";

const base = {
  artist_id: "triples",
  season: "Cream01",
  objekt_class: "Double",
  on_offline: "online",
  collection_no: "325Z",
  basis: "random_pack",
};
const shop = {
  eventType: "shop",
  provenanceClass: "shop_paid",
  isFreeDistribution: false,
};
const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8");

test("a verified shop channel can support a cutoff without removing historical holds", () => {
  assert.equal(decide(base, ["s1"], shop), "shop");
  assert.equal(decide(base, ["s1"], null), "unresolved");
  assert.equal(
    decide(base, ["s1"], { ...shop, eventType: "merch" }),
    "unresolved",
  );
  for (const changes of [
    { held: 1 },
    { basis: "hold_holder_bonus" },
    { basis: "conflict" },
  ])
    assert.equal(decide({ ...base, ...changes }, ["s1"], shop), "held");
  for (const basis of ["subscription", "dual_distribution", "reward"])
    assert.equal(decide({ ...base, basis }, ["s1"], shop), "excluded");
  assert.equal(decide(base, [], shop), "unmapped");
  const unit = {
    ...base,
    objekt_class: "Unit",
    collection_no: "601Z",
    basis: "unverified",
  };
  assert.equal(decide(unit, ["s1", "s2"], null), "unit");
  assert.equal(
    decide({ ...unit, collection_no: "602Z" }, ["s1", "s2"], shop),
    "excluded",
  );
});

test("the seed refuses mismatched generations, unsealed work and existing ingestion", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      `CREATE TABLE broad_manifest(format,mode,binding,through,stage,status,totals); CREATE TABLE sync_state(chain)`,
    );
    db.prepare(
      "INSERT INTO broad_manifest VALUES('objekt-stats/broad-cutoffs/1','before',?,71790000,'sealed','incomplete','{}')",
    ).run(lineage("before"));
    assert.deepEqual(checkBinding(db, "before"), {});
    assert.throws(() => checkBinding(db, "reviewed"));
    for (const drift of [
      "UPDATE broad_manifest SET stage='draft'",
      "UPDATE broad_manifest SET through=71790001",
      "UPDATE broad_manifest SET binding='other'",
      "INSERT INTO sync_state VALUES('base')",
    ]) {
      db.exec("SAVEPOINT test;" + drift);
      assert.throws(() => checkBinding(db, "before"));
      db.exec("ROLLBACK TO test; RELEASE test");
    }
  } finally {
    db.close();
  }
});

test("wallet rebuild credits both Unit members, excludes origin exceptions and preserves address unions", () => {
  const db = new DatabaseSync(":memory:");
  try {
    for (const sql of migrations()) db.exec(sql);
    db.exec(`ATTACH ':memory:' AS a; ATTACH ':memory:' AS s;
    INSERT INTO artists VALUES('triples','tripleS','tripleS',1,'#abc','2022-01-01');
    INSERT INTO members VALUES('s1','triples','S1',1,'M','M','M','#abc','2022-01-01'),
     ('s2','triples','S2',2,'N','N','N','#def','2022-01-01');
    CREATE TABLE s.site_manifest(snapshot_at);
    INSERT INTO s.site_manifest VALUES('2026-12-18');
    CREATE TABLE s.seasonal_leaderboard_cutoffs(artist_id,season,season_order,season_start_at,season_end_at);
    INSERT INTO s.seasonal_leaderboard_cutoffs VALUES('triples','Cream01',13,'2024-01-01','2026-12-18');
    CREATE TABLE broad_cards(card_id,member_id,second_member,season,credit);
    INSERT INTO broad_cards VALUES(1,'s1',null,'Cream01','seasonal'),(2,'s1','s2','Cream01','unit'),
     (3,'s2',null,'Cream01','grid'),(4,'s1',null,'Cream01','held'),(5,'s2',null,'Cream01','physical');
    CREATE TABLE a.wallets(wallet_id INTEGER PRIMARY KEY,address);
    INSERT INTO a.wallets VALUES(1,'spin'),(2,'a'),(3,'b');
    CREATE TABLE a.supply(card_id,wallet_id,reason,paired);
    INSERT INTO a.supply VALUES(1,2,'seasonal',0),(1,2,'seasonal',0),(1,2,'probable_spin',1),
    (1,1,'direct_to_spin',0),(1,3,'opening_without_prior',0),(2,2,'physical_scan',0),
    (2,3,'polygon_pair_first',0),(3,2,'reward',0),(3,3,'probable_spin',1),
    (4,3,'shop_inferred',0),(5,3,'physical_scan',0);`);
    db.exec(read("broad-wallets.sql"));
    assert.deepEqual(
      db
        .prepare(
          "SELECT member_id,wallet,objekt_count,grid_count FROM seasonal_wallet_leaderboard ORDER BY 1,2",
        )
        .all()
        .map(Object.values),
      [
        ["s1", "a", 3, 0],
        ["s2", "a", 1, 1],
        ["s2", "b", 1, 0],
      ],
    );
    assert.deepEqual(db.prepare(read("seasonal-checks.sql")).all(), []);
    const expected = walletDigest(
      db,
      new Map([
        [
          "s2|Cream01",
          new Map([
            ["a", [1, 1]],
            ["aa", [2, 0]],
          ]),
        ],
      ]),
    );
    assert.equal(expected.newKeys, 1);
    assert.equal(expected.returningObjects, 1);
    assert.equal(expected.returningGrids, 1);
    db.exec(`UPDATE seasonal_wallet_leaderboard SET objekt_count=2,grid_count=2 WHERE member_id='s2' AND wallet='a';
    INSERT INTO seasonal_wallet_leaderboard VALUES('triples','Cream01','s2','aa',2,0,'2026-12-18')`);
    assert.equal(walletDigest(db).digest, expected.digest);
    db.exec(
      "UPDATE seasonal_wallet_leaderboard SET wallet='ab' WHERE wallet='aa'",
    );
    assert.notEqual(walletDigest(db).digest, expected.digest);
  } finally {
    db.close();
  }
});
