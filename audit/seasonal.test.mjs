import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fixture, mint, start } from "../apps/web/test/live-fixture.mjs";
const sql = readFileSync(
  new URL("seasonal-checks.sql", import.meta.url),
  "utf8",
);

test("seasonal audit detects missing wallets, wrong distributions and missing cutoffs", async (t) => {
  const original = globalThis.fetch,
    f = fixture();
  t.after(() => {
    globalThis.fetch = original;
    f.db.close();
  });
  await f.tick(Array.from({ length: 30 }, (_, i) => mint(3 + i, start, i + 1)));
  const issues = () =>
    f.db
      .prepare(sql)
      .all()
      .map((r) => r.issue);
  assert.deepEqual(issues(), []);
  f.db.exec(
    "UPDATE seasonal_wallet_leaderboard SET objekt_count=2 WHERE rowid=1",
  );
  assert.deepEqual(issues(), ["wallet distribution mismatch"]);
  f.db.exec(
    "UPDATE seasonal_wallet_leaderboard SET objekt_count=1;UPDATE seasonal_leaderboard_cutoffs SET objekt_top10=2",
  );
  assert.deepEqual(issues(), ["wallet distribution mismatch"]);
  f.db.exec("SAVEPOINT missing;DELETE FROM seasonal_wallet_leaderboard");
  assert.deepEqual(issues(), ["missing seed"]);
  f.db.exec("ROLLBACK TO missing;DELETE FROM seasonal_leaderboard_cutoffs");
  assert.deepEqual(issues(), ["missing cutoff"]);
});
