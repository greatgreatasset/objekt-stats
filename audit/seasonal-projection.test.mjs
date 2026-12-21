import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDb, seasonalLeaderboardCutoffs } from "@objekt-stats/db";
import {
  projectSeason,
  projectMetric,
} from "../apps/web/src/lib/server/seasonal-projection.ts";
import { fixture, mint, start } from "../apps/web/test/live-fixture.mjs";
const check = readFileSync(
  new URL("seasonal-checks.sql", import.meta.url),
  "utf8",
);
function setup(t) {
  const original = globalThis.fetch;
  const f = fixture();
  t.after(() => {
    globalThis.fetch = original;
    f.db.close();
  });
  return f;
}

test("top 50 projection agrees with sorting the complete wallet population across ties and threshold crossings", () => {
  for (const n of [0, 1, 2, 9, 10, 49, 50, 51, 140, 1500]) {
    const rows = Array.from({ length: n }, (_, i) => ({
      wallet: "w" + i,
      v: 1 + ((i * 7) % 17),
    }));
    const before = rows
      .slice()
      .sort((a, b) => b.v - a.v)
      .slice(0, 50);
    const changes = [];
    const original = rows.reduce((s, r) => s + r.v, 0);
    for (let i = 0; i < n + 5; i += 2) {
      const delta = {
        wallet: "w" + i,
        objects: rows[i]?.v ?? 0,
        objDelta: 1 + ((i * 11) % 29),
      };
      changes.push(delta);
      if (i < n) rows[i].v += delta.objDelta;
      else rows.push({ wallet: delta.wallet, v: delta.objDelta });
    }
    const out = projectMetric(before, original, n, changes, "objects");
    const sorted = rows.map((r) => r.v).sort((a, b) => b - a);
    assert.equal(out.count, sorted.length);
    assert.equal(
      out.total,
      sorted.reduce((s, x) => s + x, 0),
    );
    assert.equal(
      out.ten,
      sorted.slice(0, 10).reduce((s, x) => s + x, 0),
    );
    assert.deepEqual(
      [out.first, out.third, out.tenth, out.twentyFifth, out.fiftieth],
      [1, 3, 10, 25, 50].map((i) => sorted[i - 1] ?? 0),
    );
  }
});

test("mixed wallet updates preserve independent zero-to-positive counts and rescore untouched peers", async (t) => {
  const f = setup(t);
  const first = Array.from({ length: 230 }, (_, i) =>
    mint(3 + i, start, i + 1),
  );
  await f.tick([...first, mint(2, start, 1)], start);
  const sync = async (nextBlock, ids, card, cls) => {
    Object.assign(f.options, { card, cls });
    await f.tick(
      ids.map(([id, w]) => mint(id, nextBlock, w)),
      nextBlock,
    );
    assert.deepEqual(f.db.prepare(check).all(), []);
  };
  await sync(
    start + 1,
    [
      [300, 1],
      [301, 231],
      [302, 1],
    ],
    "201Z",
    "Special",
  );
  await sync(
    start + 2,
    [
      [310, 231],
      [311, 1],
      [312, 231],
      [313, 232],
    ],
    "103Z",
    "First",
  );
  await sync(
    start + 3,
    [
      [320, 1],
      [321, 232],
      [322, 233],
    ],
    "202Z",
    "Special",
  );
  const c = f.one(
    "SELECT * FROM seasonal_leaderboard_cutoffs WHERE member_id='s1'",
  );
  assert.equal(c.objekt_unique_collectors, 232);
  assert.equal(c.objekt_total_eligible, 234);
  assert.equal(c.grid_unique_gridders, 4);
  assert.equal(c.grid_total_completed, 6);
  assert.equal(c.grid_top1, 3);
  assert.equal(c.objekt_top1, 2);
  assert.equal(
    f.one(
      "SELECT grid_cutoff_rank r FROM seasonal_leaderboard_cutoffs WHERE member_id='s2'",
    ).r,
    1,
  );
});

test("a changing cutoff reranks an untouched member, including ties", async (t) => {
  const f = setup(t);
  const ten = Array.from({ length: 10 }, (_, i) => mint(i + 3, start, i + 1));
  await f.tick([...ten, mint(2, start, 1)], start);
  const rank = () =>
    f.one(
      "SELECT objekt_cutoff_rank n FROM seasonal_leaderboard_cutoffs WHERE member_id='s2'",
    ).n;
  assert.equal(rank(), 2);
  f.options.fetch = (url) =>
    url.includes("/nft-metadata/")
      ? Response.json({
          attributes: Object.entries({
            artist: "tripleS",
            member: "HyeRin",
            season: "Divine02",
            class: "First",
            collection: "101Z",
          }).map(([trait_type, value]) => ({ trait_type, value })),
        })
      : null;
  await f.tick(
    Array.from({ length: 9 }, (_, i) => mint(i + 20, start + 1, i + 2)),
    start + 1,
  );
  assert.equal(rank(), 1);
  await f.tick(
    Array.from({ length: 10 }, (_, i) => mint(i + 30, start + 2, i + 1)),
    start + 2,
  );
  assert.equal(
    f.one(
      "SELECT objekt_cutoff_rank n FROM seasonal_leaderboard_cutoffs WHERE member_id='s1'",
    ).n,
    2,
  );
  assert.deepEqual(f.db.prepare(check).all(), []);
});

test("a partially missing member seed stops publication instead of replacing a cutoff", async (t) => {
  const f = setup(t);
  await f.tick([mint(1), mint(2)], start);
  f.db.exec("DELETE FROM seasonal_wallet_leaderboard WHERE member_id='s1'");
  await assert.rejects(
    f.tick([mint(3, start + 1)], start + 1),
    /Incomplete seasonal wallet seed/,
  );
  assert.equal(
    f.one("SELECT wallet_applied n FROM live_mint_events WHERE token_id=3").n,
    0,
  );
  assert.equal(
    f.one(
      "SELECT objekt_total_eligible n FROM seasonal_leaderboard_cutoffs WHERE member_id='s1'",
    ).n,
    1,
  );
});

test("a cutoff write abort rolls back wallet, credit markers and derived rows as one unit", async (t) => {
  const f = setup(t);
  await f.tick([mint(1)], start);
  f.options.fail = "INSERT INTO seasonal_leaderboard_cutoffs";
  await assert.rejects(
    f.tick([mint(3, start + 1), mint(4, start + 1, 2)], start + 1),
    /injected failure/,
  );
  assert.equal(
    f.one("SELECT sum(objekt_count) n FROM seasonal_wallet_leaderboard").n,
    1,
  );
  assert.equal(
    f.one("SELECT sum(wallet_applied) n FROM live_mint_events").n,
    1,
  );
  assert.deepEqual(f.db.prepare(check).all(), []);
  f.options.fail = "";
  f.options.failAfter = "INSERT INTO seasonal_leaderboard_cutoffs";
  await assert.rejects(f.tick([], start + 2), /lost acknowledgement/);
  f.options.failAfter = "";
  await f.tick([], start + 3);
  assert.deepEqual(f.db.prepare(check).all(), []);
  assert.equal(
    f.one("SELECT sum(objekt_count) n FROM seasonal_wallet_leaderboard").n,
    3,
  );
  assert.equal(
    f.one("SELECT sum(wallet_applied) n FROM live_mint_events").n,
    3,
  );
});

test("missing summaries and legacy split writes can be recounted without double credit", async (t) => {
  const f = setup(t);
  await f.tick(
    Array.from({ length: 65 }, (_, i) => mint(i + 3, start, i + 1)),
    start,
  );
  const prior = await createDb(f.DB).select().from(seasonalLeaderboardCutoffs);
  const delta = {
    memberId: "s1",
    wallet: "0x" + (1).toString(16).padStart(40, "0"),
    objDelta: 1,
    grdDelta: 0,
  };
  const project = (rows, retry = false) =>
    projectSeason(f.DB, "triples", "Divine02", ["s1"], rows, [delta], retry);
  const missing = await project([]);
  assert.equal(missing.stats.recounts, 1);
  assert.equal(missing.rows[0].objektTotalEligible, 66);
  assert.equal(missing.rows[0].objektUniqueCollectors, 65);
  f.db
    .prepare(
      "UPDATE seasonal_wallet_leaderboard SET objekt_count=2,updated_at='other' WHERE wallet=?",
    )
    .run(delta.wallet);
  const retry = await project(prior, true);
  assert.equal(retry.rows[0].objektTotalEligible, 66);
  assert.equal(retry.rows[0].objektUniqueCollectors, 65);
  assert.equal(retry.stats.recounts, 1);
});

test("a closed unseeded historical season stays closed", async (t) => {
  const f = setup(t);
  await f.tick([mint(1)], start);
  f.db.exec("DELETE FROM seasonal_wallet_leaderboard");
  await f.tick([mint(3, start + 1, 2)], start + 1);
  assert.equal(
    f.one("SELECT count(*) n FROM seasonal_wallet_leaderboard").n,
    0,
  );
  assert.equal(
    f.one("SELECT objekt_total_eligible n FROM seasonal_leaderboard_cutoffs").n,
    1,
  );
  assert.equal(
    f.one("SELECT wallet_applied n FROM live_mint_events WHERE token_id=3").n,
    0,
  );
});
