import assert from "node:assert/strict";
import test from "node:test";
import { backup, DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fixture, topic } from "./live-fixture.mjs";
import {
  archiveIgnoredMints,
  archivePrefix,
} from "../src/lib/server/ignored-archive.ts";
import { readArchiveHealth } from "../src/lib/server/storage-health.ts";
import {
  restoreIgnoredRows,
  restoreSnapshot,
} from "../../../audit/restore-ignored.mjs";

function setup(t, n = 3) {
  const f = fixture();
  t.after(() => f.db.close());
  const objects = new Map();
  const bucket = {
    async put(key, text) {
      if (!objects.has(key)) objects.set(key, text);
    },
    async get(key) {
      return objects.has(key) ? { text: async () => objects.get(key) } : null;
    },
  };
  f.db.exec(
    "INSERT INTO live_sync_guard(chain,owner,expires_at,block_number,complete) VALUES ('base','holder',unixepoch()+120,1000,1)",
  );
  const event = f.db.prepare(
    "INSERT INTO live_mint_events(token_id,tx_hash,log_index,block_number,minter,minted_at,tx_wallet_mints,attempts,status) VALUES (?,?,1,?,?,'2025-01-01T00:00:00.000Z',1,2,'ignored')",
  );
  const marker = f.db.prepare(
    "INSERT INTO processed_live_mints VALUES (?, '2025-01-03T00:00:00.000Z')",
  );
  for (let i = 1; i <= n; i++) {
    event.run(i, topic(i), i, topic(i).slice(0, 42));
    marker.run(i);
  }
  return {
    ...f,
    objects,
    bucket,
    archive: (days = "30") => archiveIgnoredMints(f.DB, bucket, "holder", days),
    rows: () =>
      f.db.prepare("SELECT * FROM live_mint_events ORDER BY token_id").all(),
    read: (filename) => objects.get(archivePrefix + filename),
  };
}

test("archive only old ignored events below a complete checkpoint and preserve all markers", async (t) => {
  const f = setup(t, 9);
  f.db.exec(`UPDATE live_mint_events SET status='pending' WHERE token_id=2;
    UPDATE live_mint_events SET status='applied' WHERE token_id=3;
    UPDATE live_mint_events SET status='published', spin_reward=1 WHERE token_id=4;
    UPDATE live_mint_events SET minted_at='2999-01-01' WHERE token_id=5;
    UPDATE live_mint_events SET block_number=1000 WHERE token_id=6;
    UPDATE live_mint_events SET collection_slug='card' WHERE token_id=7;
    UPDATE processed_live_mints SET synced_at='2999-01-01' WHERE token_id=8;
    UPDATE live_sync_guard SET complete=0`);
  assert.equal(await f.archive(), 0);
  f.db.exec("UPDATE live_sync_guard SET complete=1");
  assert.equal(
    await archiveIgnoredMints(f.DB, f.bucket, "holder", undefined),
    0,
  );
  await assert.rejects(f.archive("0"), /retention/);
  assert.equal(f.objects.size, 0);
  const original = f.rows();
  assert.equal(await f.archive(), 2);
  assert.deepEqual(f.rows(), original.slice(1, -1));
  assert.equal(f.one("SELECT COUNT(*) n FROM processed_live_mints").n, 9);
  assert.equal((await readArchiveHealth(f.DB)).archivedIgnoredMints, 2);
  assert.equal(await f.archive(), 0);
  assert.equal((await restoreIgnoredRows(f.db, f.read)).restored, 2);
  assert.deepEqual(f.rows(), original);
});

for (const failure of [
  "write",
  "missing",
  "corrupt",
  "lease",
  "row change",
  "marker",
  "delete rollback",
]) {
  test("no eviction or receipt on " + failure, async (t) => {
    const f = setup(t);
    const get = f.bucket.get;
    f.bucket.get = async (key) => {
      if (failure === "missing") return null;
      if (failure === "corrupt") return { text: async () => "{}" };
      if (failure === "lease")
        f.db.exec("UPDATE live_sync_guard SET owner='other'");
      if (failure === "row change")
        f.db.exec("UPDATE live_mint_events SET attempts=4 WHERE token_id=1");
      if (failure === "marker")
        f.db.exec(
          "UPDATE processed_live_mints SET synced_at='changed' WHERE token_id=1",
        );
      return get(key);
    };
    if (failure === "write")
      f.bucket.put = async () => {
        throw Error("R2 unavailable");
      };
    if (failure === "delete rollback")
      f.options.fail = "DELETE FROM live_mint_events";
    await assert.rejects(f.archive());
    assert.equal(f.rows().length, 3);
    assert.equal(f.one("SELECT count(*) n FROM ignored_mint_archives").n, 0);
  });
}

test("lost acknowledgement, multiple batches and a damaged second archive never cause partial recovery", async (t) => {
  const f = setup(t, 259);
  const original = f.rows();
  f.options.failAfter = "DELETE FROM live_mint_events";
  await assert.rejects(f.archive(), /lost acknowledgement/);
  f.options.failAfter = "";
  assert.equal(f.rows().length, 3);
  assert.equal(await f.archive(), 3);
  assert.equal(f.objects.size, 2);
  let i = 0;
  await assert.rejects(
    restoreIgnoredRows(f.db, (name) => (i++ ? "corrupt" : f.read(name))),
    /checksum/,
  );
  assert.equal(f.rows().length, 0);
  assert.deepEqual(await restoreIgnoredRows(f.db, f.read), {
    receipts: 2,
    restored: 259,
  });
  assert.deepEqual(f.rows(), original);
});

test("offline restore only writes to a new copy and refuses an existing destination", async (t) => {
  const f = setup(t);
  const original = f.rows();
  await f.archive();
  const dir = mkdtempSync(join(tmpdir(), "objekt-restore-test-"));
  t.after(() => {
    if (
      dirname(dir) === resolve(tmpdir()) &&
      dir.startsWith(join(tmpdir(), "objekt-restore-test-"))
    )
      rmSync(dir, { recursive: true, force: true });
  });
  for (const [key, text] of f.objects)
    writeFileSync(join(dir, key.slice(archivePrefix.length)), text);
  const source = join(dir, "source.sqlite"),
    destination = join(dir, "new.sqlite");
  await backup(f.db, source);
  assert.deepEqual(await restoreSnapshot(source, dir, destination), {
    receipts: 1,
    restored: 3,
  });
  await assert.rejects(restoreSnapshot(source, dir, destination), /EEXIST/);
  for (const [file, expected] of [
    [source, []],
    [destination, original],
  ]) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      assert.deepEqual(
        db.prepare("SELECT * FROM live_mint_events ORDER BY token_id").all(),
        expected,
      );
    } finally {
      db.close();
    }
  }
});
