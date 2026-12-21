// Compare the original four reads per member with the actual projection.
// Both probes only read the disposable D1. Summary and test setup reads
// are outside both wallet-query measurements.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createDb, seasonalLeaderboardCutoffs } from "@objekt-stats/db";
import { eq, and } from "drizzle-orm";
import { projectSeason } from "../apps/web/src/lib/server/seasonal-projection.ts";
import { versions } from "./broad-oracle.mjs";
import { sandbox, unavailable } from "./worker-local.mjs";

const out = process.argv[2];
if (out && !out.endsWith(".json")) throw Error("Pass a fresh JSON report path");
await sandbox(async ({ run, snapshots }) => {
  snapshots.set("reviewed", versions.reviewed);
  await run("reviewed", unavailable, async ({ db }) => {
    const groups = (
      await db
        .prepare(
          "SELECT artist_id,season,sum(objekt_total_eligible) objects,sum(grid_total_completed) grids FROM seasonal_leaderboard_cutoffs GROUP BY 1,2 ORDER BY 1,2",
        )
        .all()
    ).results;
    const members = (
      await db.prepare("SELECT artist_id,id FROM members ORDER BY id").all()
    ).results;
    const measurements = [];
    for (const { artist_id, season, objects, grids } of groups) {
      const roster = members.filter((m) => m.artist_id === artist_id);
      const record = {
        artist_id,
        season,
        queries: 0,
        rows: 0,
        top: 0,
        totals: 0,
      };
      for (const [column, expected] of [
        ["objekt_count", objects],
        ["grid_count", grids],
      ]) {
        const filter =
          " FROM seasonal_wallet_leaderboard WHERE artist_id=? AND season=? AND member_id=? AND " +
          column +
          ">0";
        const top = db.prepare(
          "SELECT " +
            column +
            " AS v" +
            filter +
            " ORDER BY " +
            column +
            " DESC LIMIT 50",
        );
        const totals = db.prepare(
          "SELECT count(*) AS cnt,coalesce(sum(" +
            column +
            "),0) AS total" +
            filter,
        );
        const requests = roster.flatMap((m) => [
          top.bind(artist_id, season, m.id),
          totals.bind(artist_id, season, m.id),
        ]);
        const results = await db.batch(requests);
        let sum = 0;
        for (const [i, r] of results.entries()) {
          assert(
            r.success &&
              r.meta.rows_written === 0 &&
              Number.isSafeInteger(r.meta.rows_read),
          );
          record.queries++;
          record.rows += r.meta.rows_read;
          record[i % 2 === 0 ? "top" : "totals"] += r.meta.rows_read;
          if (i % 2) sum += r.results[0].total;
        }
        assert.equal(sum, expected);
      }
      const current = await createDb(db)
        .select()
        .from(seasonalLeaderboardCutoffs)
        .where(
          and(
            eq(seasonalLeaderboardCutoffs.artistId, artist_id),
            eq(seasonalLeaderboardCutoffs.season, season),
          ),
        );
      // Exercise both indexes for every roster member, including a new
      // wallet and a returning leader where a prior balance exists.
      const changes = [];
      for (const { id } of roster) {
        const leader = await db
          .prepare(
            `SELECT wallet,objekt_count,grid_count FROM seasonal_wallet_leaderboard
          WHERE artist_id=? AND season=? AND member_id=? ORDER BY objekt_count DESC LIMIT 1`,
          )
          .bind(artist_id, season, id)
          .first();
        if (leader)
          changes.push({
            memberId: id,
            wallet: leader.wallet,
            objDelta: 2,
            grdDelta: 1,
          });
        changes.push({ memberId: id, wallet: "new", objDelta: 1, grdDelta: 1 });
      }
      const project = (ds) =>
        projectSeason(
          db,
          artist_id,
          season,
          roster.map((m) => m.id),
          current,
          ds,
          false,
        );
      const { rows, stats } = await project(changes);
      const single = await project([changes.at(-1)]);
      const sum = (list, key) => list.reduce((n, r) => n + r[key], 0);
      assert.equal(
        sum(rows, "objektTotalEligible"),
        objects + sum(changes, "objDelta"),
      );
      assert.equal(
        sum(rows, "gridTotalCompleted"),
        grids + sum(changes, "grdDelta"),
      );
      assert.equal(stats.recounts, 0);
      assert(
        stats.rowsRead > 0 && stats.rowsRead < record.rows / 10,
        "Unexpected D1 wallet read cost",
      );
      measurements.push({
        ...record,
        projectionQueries: stats.queries,
        projected: stats.rowsRead,
        single: single.stats.rowsRead,
        savedPct: Math.round((1 - stats.rowsRead / record.rows) * 10000) / 100,
      });
    }
    console.table(measurements);
    if (out)
      writeFileSync(
        out,
        JSON.stringify(
          {
            format: "objekt-stats/seasonal-reads/1",
            seed: versions.reviewed.hash,
            measurements,
          },
          null,
          2,
        ) + "\n",
        { flag: "wx", mode: 0o600 },
      );
  });
});
