import type { seasonalLeaderboardCutoffs } from "@objekt-stats/db";

type Cutoff = typeof seasonalLeaderboardCutoffs.$inferSelect;
export type WalletDelta = {
  memberId: string;
  wallet: string;
  objDelta: number;
  grdDelta: number;
};
type Balance = {
  memberId: string;
  wallet: string;
  objects: number;
  grids: number;
  stamp: string | null;
};
type Position = { wallet: string; v: number };
const DEFAULT_UNIT_PRICE_USD = 3.29;
type Metric = "objects" | "grids";
type Change = WalletDelta & Balance;
type Summary = Omit<
  Cutoff,
  | "artistId"
  | "season"
  | "seasonStartAt"
  | "seasonEndAt"
  | "seasonOrder"
  | "updatedAt"
  | "objektCutoffRank"
  | "objektBuyersRank"
  | "gridCutoffRank"
>;

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

// On a reversal include one additional position per decreasing wallet.
// No other unchanged wallet can enter the top 50. Replace balances by
// identity, including ties across the boundary and exits to zero.
export function projectMetric(
  top: Position[],
  total: number,
  count: number,
  changes: Change[],
  metric: Metric,
) {
  const candidates = new Map(top.map((r) => [r.wallet, r.v]));
  for (const change of changes) {
    const increment = metric === "objects" ? change.objDelta : change.grdDelta;
    if (!increment) continue;
    const old = change[metric];
    if (old === 0) count++;
    total += increment;
    if (old + increment < 0) throw Error("Negative seasonal balance");
    if (old + increment === 0) {
      count--;
      candidates.delete(change.wallet);
    } else candidates.set(change.wallet, old + increment);
  }
  const values = [...candidates.values()].sort((a, b) => b - a);
  const ten = values.slice(0, 10).reduce((a, b) => a + b, 0);
  if (
    total < count ||
    ten > total ||
    Math.min(50, count) !== Math.min(50, values.length)
  )
    throw new Error("Inconsistent seasonal wallet totals");
  return {
    total,
    count,
    ten,
    share: total ? round2((100 * ten) / total) : 0,
    first: values[0] ?? 0,
    third: values[2] ?? 0,
    tenth: values[9] ?? 0,
    twentyFifth: values[24] ?? 0,
    fiftieth: values[49] ?? 0,
  };
}

// Caller holds the Base lease through the final atomic write. Only
// reconciled seeds can supply previous totals. A bounded index prefix
// alone cannot detect an arbitrary change below position 50.
export async function projectSeason(
  raw: D1Database,
  artist: string,
  season: string,
  roster: readonly string[],
  cutoffs: readonly Cutoff[],
  deltas: WalletDelta[],
  alreadyApplied: boolean,
) {
  const previous = new Map(cutoffs.map((row) => [row.memberId, row]));
  const members = new Set(roster);
  const seen = new Set<string>();
  for (const d of deltas) {
    const key = d.memberId + "|" + d.wallet;
    if (
      !members.has(d.memberId) ||
      seen.has(key) ||
      !Number.isSafeInteger(d.objDelta) ||
      !Number.isSafeInteger(d.grdDelta) ||
      (!d.objDelta && !d.grdDelta) ||
      (alreadyApplied && (d.objDelta < 0 || d.grdDelta < 0))
    )
      throw new Error("Invalid seasonal wallet delta");
    seen.add(key);
  }
  const changes = new Map<string, Change[]>();
  const reads: D1PreparedStatement[] = [];
  const lookup =
    raw.prepare(`SELECT j.value->>0 AS memberId, j.value->>1 AS wallet,
     coalesce(w.objekt_count,0) AS objects, coalesce(w.grid_count,0) AS grids, w.updated_at AS stamp
   FROM json_each(?) j LEFT JOIN seasonal_wallet_leaderboard w
     ON w.artist_id=? AND w.season=? AND w.member_id=j.value->>0 AND w.wallet=j.value->>1
   ORDER BY j.key`);
  for (let i = 0; i < deltas.length; i += 100)
    reads.push(
      lookup.bind(
        JSON.stringify(
          deltas.slice(i, i + 100).map((d) => [d.memberId, d.wallet]),
        ),
        artist,
        season,
      ),
    );
  const pages = reads.length;
  const topIndexes = new Map<string, number>();
  for (const id of roster) {
    for (const metric of ["objects", "grids"] as const) {
      if (
        previous.has(id) &&
        !deltas.some(
          (d) =>
            d.memberId === id &&
            (metric === "objects" ? d.objDelta : d.grdDelta) !== 0,
        )
      )
        continue;
      const field = metric === "objects" ? "objekt_count" : "grid_count";
      const extra = deltas.filter(
        (d) =>
          d.memberId === id &&
          (metric === "objects" ? d.objDelta : d.grdDelta) < 0,
      ).length;
      topIndexes.set(id + "|" + metric, reads.length);
      reads.push(
        raw
          .prepare(
            `SELECT wallet,${field} AS v FROM seasonal_wallet_leaderboard
       WHERE artist_id=? AND season=? AND member_id=? AND ${field}>0
       ORDER BY ${field} DESC LIMIT ${50 + extra}`,
          )
          .bind(artist, season, id),
      );
    }
  }
  const results = await raw.batch<Balance | Position>(reads);
  const stats = {
    rowsRead: results.reduce((n, r) => n + (r.meta.rows_read ?? 0), 0),
    queries: reads.length,
    recounts: 0,
  };
  const balances = results
    .slice(0, pages)
    .flatMap((r) => r.results) as Balance[];
  if (balances.length !== deltas.length)
    throw new Error("Missing seasonal wallet lookup");
  for (const [idx, delta] of deltas.entries()) {
    const b = balances[idx]!;
    if (
      b.memberId !== delta.memberId ||
      b.wallet !== delta.wallet ||
      b.objects < 0 ||
      b.grids < 0 ||
      (alreadyApplied &&
        (b.objects < delta.objDelta || b.grids < delta.grdDelta))
    )
      throw new Error("Inconsistent seasonal wallet lookup");
    const group = changes.get(delta.memberId) ?? [];
    group.push({ ...b, ...delta });
    changes.set(delta.memberId, group);
  }
  const rows: Summary[] = [];
  for (const id of roster) {
    const prior = previous.get(id);
    const group = changes.get(id) ?? [];
    if (prior && !group.length) {
      rows.push(prior);
      continue;
    }
    async function project(metric: Metric) {
      const index = topIndexes.get(id + "|" + metric);
      if (index === undefined) return null;
      const top = results[index]!.results as Position[];
      const obj = metric === "objects";
      let total = prior
        ? obj
          ? prior.objektTotalEligible
          : prior.gridTotalCompleted
        : 0;
      let count = prior
        ? obj
          ? prior.objektUniqueCollectors
          : prior.gridUniqueGridders
        : 0;
      // A missing summary can occur on imported wallets. Old split commits
      // can also leave a marker with a stale summary. Rebuild these from
      // the authoritative index, without ever applying the increment twice.
      const oldSplit =
        alreadyApplied && group.some((c) => c.stamp !== prior?.updatedAt);
      if (top.length < Math.min(50, count))
        throw new Error("Incomplete seasonal wallet seed");
      if (top.length < 50) {
        total = top.reduce((n, t) => n + t.v, 0);
        count = top.length;
      } else if (
        !prior ||
        group.some((c) => (obj ? c.objDelta : c.grdDelta) < 0) ||
        oldSplit ||
        count < 50 ||
        top[0]!.v !== (obj ? prior.objektTop1 : prior.gridTop1) ||
        top[49]!.v !== (obj ? prior.objektTop50 : prior.gridTop50)
      ) {
        const field = obj ? "objekt_count" : "grid_count";
        const result = await raw
          .prepare(
            `SELECT count(*) AS n,sum(${field}) AS total
           FROM seasonal_wallet_leaderboard WHERE artist_id=? AND season=? AND member_id=? AND ${field}>0`,
          )
          .bind(artist, season, id)
          .all<{ n: number; total: number }>();
        stats.rowsRead += result.meta.rows_read ?? 0;
        stats.queries++;
        stats.recounts++;
        const row = result.results[0]!;
        total = row.total;
        count = row.n;
      }
      return projectMetric(
        top,
        total,
        count,
        alreadyApplied ? [] : group,
        metric,
      );
    }
    const o = await project("objects"),
      g = await project("grids");
    if (
      !(o?.count ?? prior?.objektUniqueCollectors) &&
      !(g?.count ?? prior?.gridUniqueGridders)
    )
      continue;
    rows.push({
      memberId: id,
      objektTop1: o?.first ?? prior!.objektTop1,
      objektTop3: o?.third ?? prior!.objektTop3,
      objektTop10: o?.tenth ?? prior!.objektTop10,
      objektTop25: o?.twentyFifth ?? prior!.objektTop25,
      objektTop50: o?.fiftieth ?? prior!.objektTop50,
      objektTop10Sum: o?.ten ?? prior!.objektTop10Sum,
      objektTotalEligible: o?.total ?? prior!.objektTotalEligible,
      objektUniqueCollectors: o?.count ?? prior!.objektUniqueCollectors,
      objektTop10SharePct: o?.share ?? prior!.objektTop10SharePct,
      objektTop10EstUsd: o
        ? round2(o.tenth * DEFAULT_UNIT_PRICE_USD)
        : prior!.objektTop10EstUsd,
      gridTop1: g?.first ?? prior!.gridTop1,
      gridTop3: g?.third ?? prior!.gridTop3,
      gridTop10: g?.tenth ?? prior!.gridTop10,
      gridTop25: g?.twentyFifth ?? prior!.gridTop25,
      gridTop50: g?.fiftieth ?? prior!.gridTop50,
      gridTotalCompleted: g?.total ?? prior!.gridTotalCompleted,
      gridUniqueGridders: g?.count ?? prior!.gridUniqueGridders,
      gridTop10SharePct: g?.share ?? prior!.gridTop10SharePct,
    });
  }
  return { rows, stats };
}
