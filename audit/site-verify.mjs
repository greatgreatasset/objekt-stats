import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { aggregate, aggregateHash, attach, scenarios } from "./site-facts.mjs";
import { fingerprint } from "./site-template.mjs";
import { bundle, openVersion } from "./site-selector.mjs";

const sum = (rows, key) => rows.reduce((s, r) => s + r[key], 0);
const sort = (rows) => rows.map((r) => r.slug).sort();
function sameRows(rows, expected, key, fields) {
  const map = new Map(expected.map((row) => [row[key], row]));
  assert.equal(map.size, expected.length, "Duplicate reference " + key);
  for (const row of rows) {
    const ref = map.get(row[key]);
    assert.ok(ref, "Unexpected " + key + " " + row[key]);
    for (const field of fields)
      assert.equal(row[field], ref[field], row[key] + " " + field);
    map.delete(row[key]);
  }
  assert.equal(map.size, 0, "Missing " + key);
}

export async function verifySession(session, reference) {
  const { queries: q, db, DB, manifest } = session;
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const totals = {
    rounds: 0,
    days: 0,
    cards: 0,
    members: 0,
    ranked: 0,
    flags: 0,
    solo: 0,
    held: 0,
    eligible: 0,
    supply: 0,
    inputs: 0,
    paired: 0,
    grids: 0,
  };
  const hash = createHash("sha256");
  const observe = (value) => hash.update(JSON.stringify(value) + "\n");
  // Compare the website to the original aggregate by source ID. URL slugs
  // differ for split events and solos. Never join those by number or title.
  const groups = Object.fromEntries(
    reference
      .prepare("SELECT * FROM a.release_totals WHERE artist_id<>'idntt'")
      .all()
      .map((r) => [r.rid, r]),
  );
  const sourceDays = Object.groupBy(
    reference.prepare("SELECT * FROM a.release_daily ORDER BY rid,day").all(),
    (r) => r.rid,
  );
  const sourceCards = Object.groupBy(
    reference
      .prepare(
        `SELECT p.rid,c.collection_id,t.supply,t.recipients
    FROM a.policy p JOIN a.cards c USING(card_id) JOIN a.card_totals t USING(card_id) WHERE p.tracked`,
      )
      .all(),
    (r) => r.rid,
  );
  const sourceMembers = Object.groupBy(
    reference.prepare("SELECT * FROM a.release_members WHERE eligible>0").all(),
    (r) => r.rid,
  );
  const info = new Map(
    all("SELECT * FROM site_releases").map((r) => [r.slug, r]),
  );
  const seen = new Set();
  for (const artist of ["artms", "triples"]) {
    const overview = await q.getArtistOverview(artist);
    const matrix = await q.getMembersMatrix(artist);
    const events = await q.getEventsWithImpact(artist);
    const earnings = await q.getEarningsDataset(artist);
    const spin = await q.getSpinAnalytics({ artist });
    const seasonal = await q.getSeasonalLeaderboardCutoffs(artist);
    const balances = all(
      "SELECT * FROM site_balances WHERE artist_id=?",
      artist,
    );
    const artistTotal = balances.find((b) => b.member_id === "");
    const o = overview.totals;
    assert.equal(overview.artist.id, artist);
    assert.ok(overview.baseSyncStalled && overview.baseCatchingUp);
    assert.deepEqual(
      [
        o.totalMints,
        o.paidDigitalMints,
        o.uniquePaidBuyers,
        o.uniqueAllMinters,
        o.buyersSnapshotAt,
      ],
      [
        artistTotal.supply,
        artistTotal.eligible,
        artistTotal.wallets,
        artistTotal.recipients,
        manifest.snapshot_at,
      ],
    );
    assert.equal(overview.rounds.length, o.roundCount);
    assert.equal(sum(overview.rounds, "totalMints"), o.totalMints);
    assert.equal(
      sum(
        overview.members.map((m) => m.allTime),
        "paidMints",
      ),
      o.paidDigitalMints,
    );
    const ranked = overview.rounds.filter((r) => r.includeInPopularity);
    assert.equal(ranked.length, o.popularityRoundCount);
    assert.deepEqual(sort(matrix.rounds), sort(ranked));
    assert.equal(
      overview.calcMeta.qualifyingPopularityRoundCount,
      ranked.length,
    );
    assert.equal(
      sum(seasonal.seasons, "totalEligibleObjekts"),
      o.paidDigitalMints,
    );
    assert.equal(spin.analytics.totals.totalMints, o.totalMints);
    assert.equal(spin.analytics.totals.totalSpins, o.totalSpins);
    assert.equal(sum(earnings.seasons, "allClassSpins"), o.totalSpins);
    const paired = spin.analytics.pairedSummary.totalPairedSpins;
    assert.equal(sum(earnings.seasons, "pairedSpinInputs"), paired);
    for (const s of earnings.seasons) {
      const [{ n }] = all(
        "SELECT coalesce(sum(pairs),0) n FROM site_spin_seasons WHERE artist_id=? AND input_season=?",
        artist,
        s.season,
      );
      assert.equal(s.pairedSpinInputs, n);
    }
    assert.equal(
      earnings.rows.reduce(
        (n, r) =>
          n +
          r.rawFcoMints -
          (r.pairedFcoMints ?? 0) +
          r.paidDcoMints +
          r.paidMcoMints,
        0,
      ),
      o.paidDigitalMints,
    );
    const bySlug = new Map(overview.rounds.map((r) => [r.slug, r]));
    assert.equal(events.events.length, overview.events.length);
    for (const e of events.events)
      for (const r of e.nearbyRounds) {
        const item = bySlug.get(r.slug);
        assert.equal(item.totalMints, r.totalMints);
        assert.equal(item.uniqueBuyers, r.uniqueBuyers);
        assert.equal(item.includeInPopularity, r.includeInPopularity);
      }
    const byMember = new Map(overview.members.map((m) => [m.id, []]));
    observe([overview.totals, matrix, events, spin, earnings, seasonal]);
    totals.inputs += o.totalSpins;
    totals.paired += paired;
    for (const r of overview.rounds) {
      const h = info.get(r.slug),
        s = groups[h.rid];
      assert(!seen.has(h.rid));
      seen.add(h.rid);
      assert.equal(s.slug, h.original);
      assert.equal(s.artist_id, artist);
      const hold =
        (h.cohort === "open" && manifest.scenario !== "baseline") ||
        (h.cohort === "companion" && manifest.scenario === "joint");
      assert.equal(Boolean(h.held), hold);
      const n = hold ? 0 : s.eligible;
      assert.deepEqual(
        [
          r.totalMints,
          r.uniqueBuyers,
          r.participatingMembers,
          r.startAt,
          r.endAt,
          r.includeInPopularity,
        ],
        [
          s.supply,
          hold ? 0 : s.wallets,
          hold ? 0 : s.members,
          s.first_day,
          s.last_day,
          !hold && s.members >= 2,
        ],
        r.slug,
      );
      const detail = await q.getRoundDetail(r.slug);
      assert.ok(
        detail.dailyComplete &&
          detail.totalsMatch &&
          !detail.shareVerified &&
          !detail.walletsVerified,
        r.slug,
      );
      assert.deepEqual(
        [
          detail.round.slug,
          detail.eligibleMints,
          detail.pairedRewards,
          detail.recipientWallets,
          detail.chartedMints,
        ],
        [
          r.slug,
          n,
          r.objektClass === "First" ? s.paired : 0,
          s.recipients,
          s.supply,
        ],
        r.slug,
      );
      if (hold)
        assert.deepEqual(
          [r.saleMechanic, r.unitPriceUsd, detail.leaderboard.length],
          ["unverified", null, 0],
        );
      if (h.original === "artms-divine01-dco-347z")
        assert.deepEqual(
          [r.saleMechanic, n, s.supply],
          ["random_pack", 0, 28530],
        );
      const days = sourceDays[h.rid];
      assert.deepEqual(
        detail.dailyCurve.map((d) => [d.mintDate, d.mintCount, d.uniqueBuyers]),
        days.map((d) => [d.day, d.supply, hold ? 0 : d.wallets]),
        r.slug + " daily activity",
      );
      sameRows(
        detail.collections,
        sourceCards[h.rid].map((c) => ({
          collectionId: c.collection_id,
          totalMints: c.supply,
          uniqueMinters: c.recipients,
        })),
        "collectionId",
        ["totalMints", "uniqueMinters"],
      );
      sameRows(
        detail.leaderboard,
        (hold ? [] : (sourceMembers[h.rid] ?? [])).map((m) => ({
          memberId: m.member_id,
          mintCount: m.eligible,
          uniqueBuyers: m.wallets,
        })),
        "memberId",
        ["mintCount", "uniqueBuyers"],
      );
      assert.equal(sum(detail.leaderboard, "mintCount"), n);
      if (n) {
        assert.equal(
          r.topSeller.mintCount,
          Math.max(...detail.leaderboard.map((t) => t.mintCount)),
        );
        assert.equal(
          r.topSellerByBuyers.uniqueBuyers,
          Math.max(...detail.leaderboard.map((t) => t.uniqueBuyers)),
        );
      } else assert(!r.topSeller && !r.topSellerByBuyers);
      for (const row of detail.leaderboard) {
        byMember
          .get(row.memberId)
          .push({ ...row, includeInPopularity: r.includeInPopularity });
        if (row.isAnomaly) totals.flags++;
      }
      if (r.includeInPopularity) totals.ranked++;
      if (r.saleMechanic === "solo_select") totals.solo++;
      if (hold) totals.held++;
      totals.rounds++;
      totals.cards += detail.collections.length;
      totals.days += days.length;
      totals.supply += s.supply;
      totals.eligible += n;
      observe([
        r,
        detail.round,
        detail.dailyCurve,
        detail.leaderboard,
        detail.collections,
        detail.eligibleMints,
        detail.recipientWallets,
      ]);
    }
    assert.equal(overview.members.length, artist === "artms" ? 5 : 24);
    for (const m of overview.members) {
      const b = balances.find((r) => r.member_id === m.id);
      const d = await q.getMemberDetail(m.id);
      const mx = matrix.members.find((r) => r.id === m.id);
      const history = byMember.get(m.id),
        pop = history.filter((x) => x.includeInPopularity);
      const fields = [
        "rank",
        "uniqueBuyersRank",
        "mintCount",
        "uniqueBuyers",
        "relativeIndex",
        "uniqueBuyersRelativeIndex",
        "isAnomaly",
      ];
      sameRows(d.roundHistory, history, "roundSlug", [
        ...fields,
        "includeInPopularity",
        "rolling5Rank",
        "rankDeltaPrev",
        "anomalyReason",
      ]);
      sameRows(mx.history, pop, "roundSlug", fields);
      assert.deepEqual(
        [
          m.allTime.paidMints,
          m.allTime.uniquePaidBuyers,
          m.allTime.uniqueAllMinters,
          m.allTime.allTimeMints,
          d.totalIndexedMints,
        ],
        [b.eligible, b.wallets, b.recipients, b.supply, b.supply],
        m.id,
      );
      assert.equal(sum(d.roundHistory, "mintCount"), b.eligible);
      assert.equal(
        d.anomalies.length,
        history.filter((t) => t.isAnomaly).length,
      );
      assert.equal(mx.totalMints, sum(pop, "mintCount"));
      assert.equal(sum(d.classBreakdown, "totalMints"), mx.totalMints);
      assert.equal(mx.uniquePaidBuyers, b.wallets);
      assert.equal(mx.avgRank, m.stats.avgRank);
      assert.equal(mx.avgBuyersRank, m.stats.avgBuyersRank);
      const seasons = seasonal.rows.filter((r) => r.memberId === m.id);
      assert.equal(sum(seasons, "objektTotalEligible"), b.eligible);
      assert.equal(
        sum(seasons, "gridTotalCompleted"),
        d.gridSummary.totalGridsCompleted,
        m.id + " grids",
      );
      totals.grids += d.gridSummary.totalGridsCompleted;
      totals.members++;
      observe([m, d]);
    }
  }
  assert.equal(seen.size, Object.keys(groups).length);
  assert.equal(await q.getRoundDetail("missing-release"), null);
  assert.equal(await q.getMemberDetail("missing-member"), null);
  if (DB.errors.length) throw DB.errors[0];
  return { ...totals, reads: DB.reads, queryDigest: hash.digest("hex") };
}

export async function verify(dir) {
  const data = bundle(dir),
    results = {};
  const reference = new DatabaseSync(":memory:");
  try {
    await attach(reference, "a", aggregate, aggregateHash);
    reference.exec("PRAGMA query_only=ON");
    for (const name of scenarios) {
      const h = await openVersion(dir, data, name);
      try {
        const result = await verifySession(h, reference);
        for (const k of ["eligible", "ranked", "held", "flags"])
          assert.equal(result[k], data.builds[name][k], name + " " + k);
        results[name] = { ...result, hash: data.builds[name].hash };
        console.log(name, result);
      } finally {
        h.close();
      }
    }
  } finally {
    reference.close();
  }
  return { bundle: fingerprint(data), results };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [, , dir, mode] = process.argv;
  if (!dir || (mode && mode !== "--record")) throw Error("Pass DIR [--record]");
  const checks = await verify(dir);
  if (mode)
    writeFileSync(
      join(dir, "checks.json"),
      JSON.stringify(checks, null, 2) + "\n",
      { flag: "wx", mode: 0o600 },
    );
  else
    assert.deepEqual(
      checks,
      JSON.parse(readFileSync(join(dir, "checks.json"), "utf8")),
    );
}
