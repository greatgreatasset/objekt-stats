// Run only against the pinned pre-Base local Wrangler backup.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { digest } from "./custody.mjs";
import { sandbox, migrate, unavailable } from "./worker-local.mjs";
import { fingerprint } from "./site-template.mjs";

const path = "data/raw/backups/2026-12-16T04-15-34.489Z/local-d1.sqlite";
const hash = "596a6d7f622ccc401341f910c1a196f8e8e918d78732346a537583cd06c9e6f4";
async function legacy(db) {
  const sql = readFileSync(new URL("reconcile.sql", import.meta.url), "utf8");
  const checks = [];
  for (const statement of sql
    .replace(/^--.*$/gm, "")
    .split(";")
    .filter((a) => a.trim())) {
    const rows = await db.prepare(statement).raw();
    checks.push(rows.map((r) => JSON.stringify(r)).sort());
  }
  const totals = await db
    .prepare(
      `SELECT
  (SELECT count(*) FROM collections) cards,
  (SELECT sum(total_mints) FROM collections) supply,
  (SELECT count(*) FROM sale_rounds) releases,
  (SELECT sum(total_mints) FROM sale_rounds) releaseSupply,
  (SELECT count(*) FROM sync_state WHERE chain='base') cursors`,
    )
    .first();
  assert.deepEqual(totals, {
    cards: 13794,
    supply: 21496964,
    releases: 824,
    releaseSupply: 21005719,
    cursors: 0,
  });
  return { totals, checks: checks.length, digest: fingerprint(checks) };
}

await sandbox(async ({ run, snapshots }) => {
  snapshots.set("legacy", { path, hash });
  const original = await run(
    "legacy",
    unavailable,
    async ({ db }) => {
      assert.equal(await migrate(db, 16), 0);
      const result = await legacy(db);
      assert.equal(await migrate(db, 19), 3);
      return result;
    },
    "partial",
  );
  async function finish({ db, health }, count) {
    assert.equal(await migrate(db), count);
    assert.equal(await migrate(db), 0);
    assert.deepEqual(await legacy(db), original);
    const status = await health();
    assert.equal(status.liveSync.complete, null);
    const expected = await db
      .prepare(
        `SELECT count(*) n FROM collections WHERE total_mints>0
      AND artist_id IN ('triples','artms')`,
      )
      .first("n");
    assert.equal(status.releaseReviews.cards, expected);
    assert.equal(status.releaseReviews.awaitingPublication, expected);
    assert.deepEqual(
      (await db.prepare("PRAGMA foreign_key_check").all()).results,
      [],
    );
  }
  await run("partial", unavailable, (ctx) => finish(ctx, 7), "migrated");
  await run("migrated", unavailable, (ctx) => finish(ctx, 0));
  // Restore the earlier schema to a fresh binding, verify before upgrading.
  await run("legacy", unavailable, async (ctx) => {
    assert.equal(await migrate(ctx.db, 16), 0);
    assert.deepEqual(await legacy(ctx.db), original);
    await finish(ctx, 10);
  });
  assert.equal(await digest(path), hash);
  console.log({ version: 26, restored: [16, 26], ...original });
});
