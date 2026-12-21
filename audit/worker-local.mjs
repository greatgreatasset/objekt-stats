// Local workerd only. Never load Wrangler config, credentials or default storage.
import assert from "node:assert/strict";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { randomUUID } from "node:crypto";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  copyFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync, backup } from "node:sqlite";
import { digest } from "./custody.mjs";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";

const dist = resolve("apps/web/dist/server");
const dir = "packages/db/migrations";
const files = readdirSync(dir)
  .filter((f) => f.endsWith(".sql"))
  .sort();
const sql = (f) => readFileSync(join(dir, f), "utf8");
const workerMigration = 26;
export const unavailable = () => new Response(null, { status: 503 });

export async function migrate(db, through = workerMigration) {
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS d1_migrations(
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE,
    applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)`,
    )
    .run();
  const prior = (
    await db.prepare("SELECT name FROM d1_migrations ORDER BY id").all()
  ).results.map((r) => r.name);
  assert.ok(prior.length <= through + 1);
  assert.deepEqual(prior, files.slice(0, prior.length));
  const todo = files.slice(prior.length, through + 1);
  assert.equal(prior.length + todo.length, through + 1);
  for (const name of todo) {
    const statements = sql(name)
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean);
    await db.batch([
      ...statements.map((s) => db.prepare(s)),
      db.prepare("INSERT INTO d1_migrations(name) VALUES(?)").bind(name),
    ]);
  }
  return todo.length;
}

// A closed local D1 is a SQLite file. Locate only our own new binding by
// creating an empty store first. No caller-supplied persistence paths.
export async function sandbox(work) {
  const snapshots = new Map();
  const id = randomUUID();
  const modules = [
    "index.js",
    ...readdirSync(join(dist, "assets"))
      .filter((f) => f.endsWith(".js"))
      .sort()
      .map((f) => "assets/" + f),
  ].map((f) => ({
    type: "ESModule",
    path: join(dist, f),
    contents: readFileSync(join(dist, f), "utf8"),
  }));
  // Keep the built code fixed for the entire exercise, across restarts.
  const root = mkdtempSync(resolve("data/raw/drill-"));
  async function run(snapshot, outboundService, job, save, inspect) {
    const temp = mkdtempSync(join(root, "isolate-"));
    const launch = () =>
      new Miniflare({
        ...convertV4MiniflareOptions({
          cf: false,
          modules,
          modulesRoot: dist,
          compatibilityDate: "2026-11-17",
          d1Databases: { DB: id },
          r2Buckets: { SNAPSHOTS: "handoff-" + id },
          d1Persist: temp,
          r2Persist: temp,
          bindings: {
            BASE_RPC_URL: "https://base.invalid",
            SYNC_MAX_TOKENS: "400",
          },
          outboundService,
        }),
        resourcePersistencePath: temp,
        logRequests: false,
      });
    let mf = launch();
    try {
      const db = await mf.getD1Database("DB");
      await db.prepare("CREATE TABLE local_probe(id INTEGER)").run();
    } finally {
      await mf.dispose();
    }
    const stores = readdirSync(temp, { recursive: true }).filter((f) => {
      if (!f.endsWith(".sqlite")) return false;
      const store = new DatabaseSync(join(temp, f), { readOnly: true });
      try {
        return !!store
          .prepare("SELECT 1 FROM sqlite_schema WHERE name='local_probe'")
          .get();
      } finally {
        store.close();
      }
    });
    assert.equal(stores.length, 1);
    const path = join(temp, stores[0]);
    const empty = new DatabaseSync(path);
    try {
      empty.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } finally {
      empty.close();
    }
    frozenSource(path);
    if (snapshot) {
      const src = snapshots.get(snapshot);
      if (!src) throw Error("Unknown local backup");
      frozenSource(src.path);
      assert.equal(await digest(src.path), src.hash, "Backup digest mismatch");
      copyFileSync(src.path, path);
      assert.equal(await digest(path), src.hash, "Restored copy mismatch");
    }
    mf = launch();
    let result;
    try {
      const db = await mf.getD1Database("DB");
      if (!snapshot) await db.prepare("DROP TABLE local_probe").run();
      const worker = await mf.getWorker();
      const tick = () => worker.scheduled({ cron: "* * * * *" });
      const health = async () => {
        const res = await mf.dispatchFetch("http://localhost/api/health");
        assert.equal(res.status, 503);
        const body = await res.json();
        assert.equal(body.status, "degraded");
        return body;
      };
      result = await job({
        db,
        tick,
        health,
        fetch: (path, init = {}) =>
          mf.dispatchFetch("http://localhost" + path, {
            ...init,
            redirect: "manual",
          }),
      });
      const bucket = await mf.getR2Bucket("SNAPSHOTS");
      assert.equal((await bucket.list()).objects.length, 0);
    } finally {
      await mf.dispose();
    }
    // Inspect large local results after workerd stops. This includes any
    // committed WAL pages without serializing millions of rows over RPC.
    if (inspect) {
      const source = new DatabaseSync(path, { readOnly: true });
      try {
        source.exec("PRAGMA query_only=ON;PRAGMA cache_size=-262144");
        await inspect(source, result);
      } finally {
        source.close();
      }
    }
    if (save) {
      assert(!snapshots.has(save));
      const dest = join(root, randomUUID() + ".sqlite");
      const source = new DatabaseSync(path, { readOnly: true });
      try {
        assert.equal(
          source.prepare("PRAGMA quick_check").get().quick_check,
          "ok",
        );
        await backup(source, dest);
      } finally {
        source.close();
      }
      snapshots.set(save, { path: dest, hash: await digest(dest) });
    }
    return result;
  }
  try {
    return await work({ run, snapshots });
  } finally {
    rmSync(root, {
      recursive: true,
      force: true,
      maxRetries: 4,
      retryDelay: 250,
    });
  }
}

// Phase 4 private wallet seeds were built from the first 23 SQL files,
// without a Wrangler journal. Only apply this on a fresh sandbox copy.
export async function upgradeFrozenSeed(db) {
  const steps = files
    .slice(23, workerMigration + 1)
    .map(sql)
    .join("\n--> statement-breakpoint\n")
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean);
  await db.batch(steps.map((s) => db.prepare(s)));
}
