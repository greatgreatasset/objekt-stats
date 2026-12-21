import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import {
  fixture,
  seed,
  mint,
  spin,
  time,
  hex,
  start,
  topic,
  transfer,
} from "../apps/web/test/live-fixture.mjs";

function local(t) {
  const f = fixture(),
    previous = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previous;
    f.db.close();
  });
  return f;
}

test("0026 rebuilds settled address membership, preserves partial imports and rejects disjoint samples", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const dir = new URL("../packages/db/migrations/", import.meta.url);
  const files = readdirSync(dir)
    .filter((s) => s.endsWith(".sql"))
    .sort();
  const apply = (name) => db.exec(readFileSync(new URL(name, dir), "utf8"));
  files.slice(0, 26).forEach(apply);
  db.exec(
    seed +
      `
    INSERT INTO artists(id,name,cosmo_artist_name,is_primary,accent_color,debut_date)
    VALUES('artms','ARTMS','ARTMS',0,'#000','2024-01-01');
    INSERT INTO spin_outcome_stats(artist_id,total_paired_spins,blank_count,fco_count,unique_spinners,updated_at)
    VALUES('triples',3,1,2,0,'now'),('artms',21,1,20,15,'now');
    INSERT INTO processed_live_spins(tx_hash,log_index,wallet,token_id,spun_at,input_artist_id,status,synced_at)
    VALUES('a',0,'0xAb',1,'2026-12-10','triples','paired','now'),
          ('b',0,'0xab',2,'2026-12-10','triples','blank','now'),
          ('c',0,'0xBC',3,'2026-12-10','triples','paired','now'),
          ('d',0,'0xCD',4,'2026-12-10','triples','open','now'),
          ('e',0,'0xAB',5,'2026-12-10','artms','blank','now');
    SAVEPOINT old;`,
  );
  apply(files[26]);
  const counts = () =>
    db
      .prepare(
        `SELECT artist_id,unique_spinners,outcomes,wallets
    FROM spin_outcome_stats LEFT JOIN spin_wallet_coverage USING(artist_id) ORDER BY artist_id`,
      )
      .all()
      .map((r) => Object.values(r));
  assert.deepEqual(counts(), [
    ["artms", 15, 1, 1],
    ["triples", 2, 3, 2],
  ]);
  assert.equal(
    db.prepare("SELECT count(*) n FROM spin_wallets WHERE wallet='0xab'").get()
      .n,
    2,
  );
  db.exec(
    "ROLLBACK TO old; UPDATE spin_outcome_stats SET sample_end_at='2026-11-24'",
  );
  apply(files[26]);
  assert.deepEqual(counts(), [
    ["artms", 15, null, null],
    ["triples", 0, null, null],
  ]);
});

test("wallet changes roll back with a failed reward, survive a lost acknowledgement and count returning blanks once", async (t) => {
  const { db, one, options, tick } = local(t);
  options.fail = "INSERT OR IGNORE INTO spin_wallets";
  await assert.rejects(tick([spin(100), mint(101, start + 1)]), /injected/);
  assert.equal(one("SELECT count(*) n FROM spin_wallet_coverage").n, 0);
  assert.equal(one("SELECT status FROM processed_live_spins").status, "open");
  options.fail = "";
  options.failAfter = "INSERT INTO spin_outcome_stats";
  await assert.rejects(tick([], start + 6), /acknowledgement/);
  options.failAfter = "";
  await tick([], start + 7);
  assert.equal(one("SELECT unique_spinners n FROM spin_outcome_stats").n, 1);
  // Simulate removal of a settled input after verified archival.
  db.exec("DELETE FROM processed_live_spins WHERE status='paired'");
  const other = spin(103, start + 9);
  other.topics[1] = topic(2);
  await tick([spin(102, start + 8), other], start + 10);
  assert.equal(one("SELECT count(*) n FROM spin_wallets").n, 1);
  await tick([], start + 200);
  await tick([], start + 201);
  const row = one(
    "SELECT * FROM spin_outcome_stats JOIN spin_wallet_coverage USING(artist_id)",
  );
  assert.deepEqual(
    [
      row.total_paired_spins,
      row.blank_count,
      row.unique_spinners,
      row.outcomes,
      row.wallets,
    ],
    [3, 2, 2, 3, 2],
  );
});

test("a missing historical set never adds overlapping wallet counts", async (t) => {
  const { db, one, tick } = local(t);
  db.exec(
    "INSERT INTO spin_outcome_stats(artist_id,total_paired_spins,unique_spinners,updated_at) VALUES('triples',12,9,'now')",
  );
  await tick([spin(100), mint(101, start + 1)]);
  assert.equal(one("SELECT unique_spinners n FROM spin_outcome_stats").n, 9);
  assert.equal(one("SELECT wallets FROM spin_wallet_coverage").wallets, 1);
});

function gifts(first, n, block, samePair = false) {
  return Array.from({ length: n }, (_, i) => {
    const id = first + i;
    return {
      ...mint(id, block),
      logIndex: hex(i),
      blockTimestamp: hex(time - 2200 + block - start),
      topics: [
        transfer,
        topic(777),
        topic(samePair ? 999 : 10000 + id),
        topic(id),
      ],
    };
  });
}
for (const grouped of [false, true])
  test(
    "old trade IDs get a turn beyond the 64-pair page, grouped=" + grouped,
    async (t) => {
      const { tick, options, one } = local(t);
      options.unavailable = true;
      await tick(gifts(100, 10, start, grouped));
      const requested = [];
      options.fetch = (url) => {
        if (String(url).includes("nft-metadata"))
          requested.push(Number(String(url).split("/").at(-1)));
      };
      await tick(gifts(200, 85, start + 6), start + 7);
      assert.equal(new Set(requested).size, 25);
      assert.equal(requested.filter((n) => n < 200).length, 5);
      const first = requested.filter((n) => n < 200);
      requested.length = 0;
      options.unavailable = false;
      await tick(gifts(300, 85, start + 8), start + 9);
      assert.equal(requested.filter((n) => n < 200).length, 5);
      assert.equal(
        new Set([...first, ...requested.filter((n) => n < 200)]).size,
        10,
      );
      assert.equal(
        one(
          "SELECT count(*) n FROM trade_token_evidence WHERE metadata IS NOT NULL",
        ).n,
        25,
      );
      if (grouped)
        assert.equal(
          one(
            "SELECT count(*) n FROM pending_p2p_transfers WHERE token_id<200 AND status='open'",
          ).n,
          10,
        );
    },
  );

test("Gravity reserves retry slots while continuing fresh reveals and poll work", async (t) => {
  const { db, tick, options, one } = local(t);
  const insert =
    db.prepare(`INSERT INTO gravity_reveals(tx_hash,poll_id,token_id,block_number,attempts,last_attempt)
    VALUES(?,42,1,?,?,?)`);
  for (let i = 0; i < 50; i++)
    insert.run(topic(i + 1), start, i < 6 ? 7 : 0, i < 6 ? 1 : 0);
  const dirty = db.prepare(
    "INSERT INTO gravity_coverage(poll_id,attempts,last_attempt) VALUES(?,?,?)",
  );
  for (let i = 0; i < 20; i++) dirty.run(101 + i, i < 2 ? 4 : 0, i < 2 ? 1 : 0);
  const reads = [];
  options.fetch = (_, body) => {
    if (body?.method === "eth_getTransactionByHash") {
      reads.push(Number(body.params[0]));
      return Response.json({ result: null });
    }
  };
  await tick([]);
  assert.equal(reads.length, 15);
  assert.deepEqual(reads.slice(0, 3), [1, 2, 3]);
  assert.equal(
    one("SELECT count(*) n FROM gravity_coverage WHERE attempts=5").n,
    1,
  );
  assert.equal(
    one("SELECT count(*) n FROM gravity_coverage WHERE attempts=1").n,
    3,
  );
  reads.length = 0;
  await tick([]);
  assert.deepEqual(reads.slice(0, 3), [4, 5, 6]);
  assert.equal(
    one("SELECT count(*) n FROM gravity_coverage WHERE attempts=5").n,
    2,
  );
  assert.equal(
    one("SELECT count(*) n FROM gravity_reveals WHERE resolved=1").n,
    0,
  );
});

test("new evidence after a successful poll retry keeps its place among fresh jobs", async (t) => {
  const { db, tick, one } = local(t);
  // Poll 10 was published successfully, then dirtied by a new reveal.
  // Poll 90 is still waiting on its earlier failure. No metadata is
  // supplied here, so attempt increments identify all four selections.
  db.exec(`INSERT INTO gravity_coverage(poll_id,state,attempts,last_attempt) VALUES
      (10,'missing reveal',7,0),(11,'pending',0,0),(12,'pending',0,0),
      (13,'pending',0,0),(14,'pending',0,0),(90,'awaiting metadata or replay',2,1)`);
  await tick([]);
  const tries = (poll) =>
    one("SELECT attempts FROM gravity_coverage WHERE poll_id=" + poll).attempts;
  assert.deepEqual([10, 11, 12, 13, 14, 90].map(tries), [8, 1, 1, 0, 0, 3]);
});
