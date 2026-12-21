import assert from "node:assert/strict";
import test from "node:test";
import { backup, DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { fixture, mint, spin, start } from "./live-fixture.mjs";
import {
  archiveTracked,
  checkTrackedArchive,
  trackedPrefix,
} from "../src/lib/server/tracked-archive.ts";
import { withSyncLease } from "../src/lib/server/live-lease.ts";
import { roundCoverage } from "../src/lib/server/retained-ledger.ts";
import {
  readMemberTotals,
  loadArtistEarningsAggregates,
} from "../src/lib/server/release-accounting.ts";
import {
  recoverTracked,
  restoreTrackedRows,
} from "../../../audit/restore-tracked.mjs";
import {
  capacity,
  readArchiveHealth,
  measureStorage,
} from "../src/lib/server/storage-health.ts";

async function setup(t, n = 3) {
  const f = fixture(),
    original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
    f.db.close();
  });
  const objects = new Map();
  const bucket = {
    async put(key, data, options) {
      assert.equal(options.onlyIf.etagDoesNotMatch, "*");
      if (!objects.has(key)) objects.set(key, data);
    },
    async get(key) {
      const data = objects.get(key);
      return { size: Buffer.byteLength(data), text: async () => data };
    },
  };
  const logs = [
    ...Array.from({ length: n }, (_, i) => mint(i + 1, start, i + 2)),
    spin(1001, start + 1),
    mint(1002, start + 2),
  ];
  await f.tick(logs);
  const archive = (days = "30") =>
    withSyncLease(f.DB, async (owner) => {
      const now = Date.now;
      Date.now = () => now() + 60 * 86400000;
      try {
        return await archiveTracked(f.DB, bucket, owner, days);
      } finally {
        Date.now = now;
      }
    });
  const read = (name) => objects.get(trackedPrefix + name);
  const rows = (table) =>
    f.db.prepare("SELECT * FROM " + table + " ORDER BY 1,2,3").all();
  const snapshot = () => [
    rows("live_mint_events"),
    rows("processed_live_spins"),
    rows("live_round_buyers"),
    f.db.prepare("SELECT * FROM processed_live_mints ORDER BY token_id").all(),
  ];
  return { ...f, objects, bucket, read, archive, logs, snapshot, rows };
}

test("archival and rewind preserve FCO supply, reward-only wallets, earnings, member ranks, daily and seasonal counts", async (t) => {
  const f = await setup(t, 160);
  const accounting = async () => ({
    payouts: await loadArtistEarningsAggregates(f.DB, "triples"),
    members: (await readMemberTotals(f.DB, "triples")).results,
    view: f.db
      .prepare(roundCoverage)
      .get(f.one("SELECT slug FROM sale_rounds").slug),
    stats: f.rows("sale_round_member_stats"),
    seasonal: f.rows("seasonal_wallet_leaderboard"),
    daily: f.rows("collection_daily_mints"),
  });
  const before = await accounting();
  assert.deepEqual(
    { ...before.view },
    { n: 161, recipients: 161, buyers: 160, rewards: 1 },
  );
  assert.equal(
    f.one("SELECT reward_token_id FROM processed_live_spins").reward_token_id,
    1002,
  );
  const receipt = await f.archive();
  assert.equal(receipt.mints, 161);
  assert.equal(receipt.spins, 1);
  assert.equal(receipt.buyers, 161);
  const storage = await readArchiveHealth(f.DB);
  assert.equal(storage.replayKeys, 161);
  assert.equal(storage.archivedSpins, 1);
  assert.equal(storage.trackedArchiveBytes, receipt.bytes);
  const checks = readFileSync(
    new URL("../../../audit/live-reconcile.sql", import.meta.url),
    "utf8",
  )
    .split("-- Each remaining query")[1]
    .split("\n")
    .slice(1)
    .join("\n");
  for (const sql of checks.split(";").filter((s) => s.trim()))
    assert.deepEqual(f.db.prepare(sql).all(), [], sql);
  assert.deepEqual(await accounting(), before);
  assert.equal(await f.archive(), null);
  f.db.exec(
    "UPDATE sync_state SET last_indexed_block=" +
      start +
      " WHERE chain='base'; UPDATE live_sync_guard SET block_number=NULL,block_hash=NULL,complete=0",
  );
  const replay = await f.tick(f.logs);
  assert.equal(replay.trackedMintsAdded, 0);
  assert.equal(replay.spinsProcessed, 0);
  assert.equal(f.one("SELECT sum(spun_count) n FROM collections").n, 1);
  assert.deepEqual(await accounting(), before);
  await f.tick(
    [
      mint(2000, start + 6, 2),
      mint(2001, start + 6, 2),
      mint(2002, start + 6, 500),
    ],
    start + 7,
  );
  const after = await accounting();
  assert.deepEqual(
    { ...after.view },
    { n: 164, recipients: 162, buyers: 161, rewards: 1 },
  );
  assert.equal(
    f.one("SELECT unique_buyers FROM sale_rounds").unique_buyers,
    161,
  );
  assert.equal(
    f.one("SELECT unique_minters n FROM collections WHERE member_id='s1'").n,
    161,
  );
  assert.equal(
    f.one("SELECT sum(unique_minters) n FROM collection_daily_mints").n,
    162,
  );
  const stat = f.one(
    "SELECT * FROM sale_round_member_stats WHERE member_id='s1'",
  );
  assert.equal(stat.unique_buyers, 160);
  assert.ok(Math.abs(stat.top_buyer_share_pct - 300 / 162) < 0.01);
  await f.archive();
  await f.tick([mint(3000, start + 8, 2)], start + 9);
  const current = await accounting();
  const restored = await restoreTrackedRows(f.db, f.read);
  assert.equal(restored.mints, 164);
  assert.equal(restored.buyers, 163);
  assert.equal(f.one("SELECT max(mint_count) n FROM live_round_buyers").n, 4);
  assert.deepEqual(await accounting(), current);
});

test("disabled or invalid policy, incomplete checkpoint, young markers, unresolved work and open spins stay live", async (t) => {
  const f = await setup(t);
  assert.equal(await archiveTracked(f.DB, f.bucket, "", undefined), null);
  await assert.rejects(f.archive("-1"), /retention/);
  assert.equal(await f.archive("365"), null);
  f.db.exec("UPDATE live_sync_guard SET complete=0");
  assert.equal(await f.archive(), null);
  assert.equal(f.objects.size, 0);
  f.db.exec(`UPDATE live_sync_guard SET complete=1,block_number=${start + 2};
    UPDATE live_mint_events SET status='pending' WHERE token_id=1;
    UPDATE live_mint_events SET status='applied' WHERE token_id=2;
    UPDATE processed_live_mints SET synced_at='2999-01-01' WHERE token_id=3;
    UPDATE processed_live_spins SET status='open';`);
  const page = await f.archive();
  assert.equal(page.mints, 0);
  assert.equal(page.spins, 0);
  assert.equal(f.rows("live_mint_events").length, 4);
});

for (const failure of [
  "write",
  "missing",
  "truncated",
  "corrupt",
  "lease",
  "checkpoint",
  "mint",
  "spin",
  "marker",
  "buyer",
  "INSERT INTO archived_mints",
  "DELETE FROM processed_live_mints",
  "DELETE FROM processed_live_spins",
  "DELETE FROM live_round_buyers",
]) {
  test("tracked archive rolls back on " + failure, async (t) => {
    const f = await setup(t);
    const get = f.bucket.get;
    if (failure === "write")
      f.bucket.put = async () => {
        throw Error("upload interrupted");
      };
    f.bucket.get = async (key) => {
      const copy = await get(key);
      if (failure === "missing") return null;
      if (failure === "truncated") return { ...copy, size: copy.size - 1 };
      if (failure === "corrupt")
        return {
          ...copy,
          text: async () => "X" + (await copy.text()).slice(1),
        };
      const sql = {
        lease: "UPDATE live_sync_guard SET expires_at=0",
        checkpoint: "UPDATE live_sync_guard SET complete=0",
        mint: "UPDATE live_mint_events SET wallet_applied=1-wallet_applied WHERE token_id=1",
        spin: "UPDATE processed_live_spins SET reward_token_id=NULL",
        marker: "DELETE FROM processed_live_mints WHERE token_id=1",
        buyer: "UPDATE live_round_buyers SET mint_count=mint_count+1",
      }[failure];
      if (sql) f.db.exec(sql);
      return copy;
    };
    if (failure.includes(" ")) f.options.fail = failure;
    await assert.rejects(f.archive());
    assert.equal(f.rows("live_mint_events").length, 4);
    assert.equal(f.rows("processed_live_spins").length, 1);
    assert.equal(f.rows("live_round_buyers").length, 4);
    for (const table of [
      "archive_batches",
      "archived_mints",
      "archived_spins",
      "archived_buyers",
      "archive_wallets",
    ])
      assert.equal(f.one("SELECT count(*) n FROM " + table).n, 0);
  });
}

test("lost commit response, damaged later object, interrupted recovery, compact drift and wrong backup all fail closed", async (t) => {
  const f = await setup(t, 396);
  const before = f.snapshot();
  f.options.failAfter = "DELETE FROM live_round_buyers";
  await assert.rejects(f.archive(), /lost acknowledgement/);
  f.options.failAfter = "";
  await f.archive();
  const last = await f.archive();
  assert.equal(await f.archive(), null);
  assert.equal(f.objects.size, 3);
  for (const bad of ["missing", "checksum", "interrupted"]) {
    let i = 0;
    await assert.rejects(
      restoreTrackedRows(f.db, (name) => {
        if (++i !== 2) return f.read(name);
        if (bad === "interrupted") throw Error("interruption");
        if (bad === "missing") return undefined;
        return f.read(name).slice(0, -1) + "x";
      }),
    );
    assert.equal(f.one("SELECT count(*) n FROM live_mint_events").n, 0);
    assert.equal(f.one("SELECT count(*) n FROM archived_mints").n, 397);
  }
  await assert.rejects(restoreTrackedRows(f.db, f.read, "wrong"), /head/);
  f.db.exec("UPDATE archived_mints SET spin_reward=1 WHERE token_id=1");
  await assert.rejects(restoreTrackedRows(f.db, f.read), /differs/);
  f.db.exec("UPDATE archived_mints SET spin_reward=0 WHERE token_id=1");
  const dir = mkdtempSync(join(tmpdir(), "objekt-tracked-recovery-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, "source.sqlite"),
    out = join(dir, "output.sqlite");
  await backup(f.db, source);
  for (const [key, value] of f.objects)
    writeFileSync(join(dir, key.slice(trackedPrefix.length)), value);
  assert.equal(
    (await recoverTracked(source, dir, out, last.digest)).mints,
    397,
  );
  await assert.rejects(recoverTracked(source, dir, out, last.digest), /EEXIST/);
  const db = new DatabaseSync(out, { readOnly: true });
  try {
    assert.deepEqual(
      db.prepare("SELECT * FROM live_mint_events ORDER BY 1,2,3").all(),
      before[0],
    );
    assert.equal(
      db.prepare("SELECT count(*) n FROM archived_mints").get().n,
      0,
    );
  } finally {
    db.close();
  }
  await restoreTrackedRows(f.db, f.read, last.digest);
  assert.deepEqual(f.snapshot(), before);
});

test("capacity warnings use actual D1 size and at least a week of history", async (t) => {
  const now = Date.parse("2026-12-17T23:59:00Z");
  const result = (n, day = "2026-12-07") =>
    capacity(n, "10000", { day, bytes: 1000 }, now);
  assert.equal(result(null).capacityStatus, "unknown");
  assert.equal(result(3000, "2026-12-13").estimatedDaysRemaining, null);
  assert.equal(result(7000, "2026-12-13").capacityStatus, "warning");
  assert.equal(result(8500, "2026-12-13").capacityStatus, "critical");
  assert.equal(result(2000).estimatedDaysRemaining, 80);
  assert.equal(result(2000).capacityStatus, "warning");
  assert.equal(result(4000).capacityStatus, "critical");
  assert.equal(result(900).estimatedDaysRemaining, null);
  assert.equal(result(11000).remainingBytes, 0);
  assert.throws(() => capacity(1, "0", undefined), /budget/);
  const f = fixture();
  t.after(() => f.db.close());
  const DB = {
    prepare(sql) {
      const stmt = f.DB.prepare(sql);
      if (sql.includes("SELECT day,bytes"))
        return {
          bind: () => ({
            all: async () => ({ results: [], meta: { size_after: 7500 } }),
          }),
        };
      return stmt;
    },
  };
  await measureStorage(DB, "10000", true);
  await measureStorage(DB, "10000", true);
  assert.equal(f.one("SELECT count(*) n FROM storage_samples").n, 1);
  assert.equal(f.one("SELECT bytes FROM storage_samples").bytes, 7500);
});

test("background integrity check retries the same corrupted object until a verified copy is restored", async (t) => {
  const f = await setup(t);
  const { digest } = await f.archive();
  const key = trackedPrefix + digest + ".json";
  const check = () =>
    withSyncLease(f.DB, (owner) => checkTrackedArchive(f.DB, f.bucket, owner));
  const good = f.objects.get(key);
  f.objects.set(key, good.slice(0, -1) + "x");
  f.db.exec("UPDATE archive_batches SET verified_at='2020-01-01'");
  await assert.rejects(check(), /verification/);
  assert.ok((await readArchiveHealth(f.DB)).archiveFailureAt);
  await assert.rejects(check(), /verification/);
  f.objects.set(key, good);
  await check();
  assert.equal((await readArchiveHealth(f.DB)).archiveFailureAt, null);
  assert.equal(f.one("SELECT count(*) n FROM archived_mints").n, 4);
});

test("legacy Spin rows cannot be attributed to a chain without block evidence", async (t) => {
  const f = await setup(t);
  f.db.exec("UPDATE processed_live_spins SET block_number=NULL");
  assert.equal((await f.archive()).spins, 0);
  assert.equal(f.rows("processed_live_spins").length, 1);
});
