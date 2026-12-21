import {
  artistRequest,
  rankingScope,
  rankedHistory,
  historyFields,
} from "./popularity";
import { packHistory } from "../trend-history";
import { catalogSearch, type CatalogSearch } from "../catalog";
import { readCatalog } from "./catalog-query";
import { dailyActivity, readBaseHealth } from "./integrity";
import {
  estimatedGross,
  isHistoryShadow,
  loadArtistEarningsAggregates,
  readMemberTotals,
  readRoundAccounting,
} from "./release-accounting";
import { createServerFn } from "@tanstack/react-start";
import { asc, desc, eq, sql } from "drizzle-orm";
import { env } from "cloudflare:workers";
import {
  artistAllTimeStats,
  artists,
  collectionDailyMints,
  collections,
  createDb,
  dropSchedule,
  eventMembers,
  events,
  memberAllTimeStats,
  members,
  recentNotableSpins,
  roundDailyMints,
  saleRoundCollections,
  saleRoundMemberStats,
  saleRounds,
  seasonalLeaderboardCutoffs,
  spinMemberOutcomeStats,
  spinOutcomeStats,
  syncState,
} from "@objekt-stats/db";
import {
  classifyFcoGridEdition,
  classifyGridRewardSco,
  compareSeasonsDesc,
  computeEditionGridSupply,
  computeMemberEarnings,
  computeSpinAnalytics,
  correlateEventsForMemberRound,
  DEFAULT_EARNINGS_CONFIG,
  toApolloSlug,
  type EarningsMemberInfo,
  type GridEditionId,
  type PairedMemberSpinOutcome,
  type PairedSpinOutcomeSummary,
  type SpinCollectionInput,
  type SpinMemberInfo,
} from "@objekt-stats/stats";
import {
  getRoundApolloSupply,
  cardPrices,
  readCachedApolloCollections,
  type RoundApolloSupplySummary,
} from "./apollo-service";
import { getArtistDropSchedule } from "./drop-schedule-service";
import { expectedFullRosterSize, isFullRosterRound } from "../roster-scope";

export type ArtistSlug = "triples" | "artms";

function normalizeArtist(input?: string): ArtistSlug {
  return input === "artms" ? "artms" : "triples";
}

/**
 * Minimum unique buyers required for a paid round to count in career member
 * popularity averages & trend lines — prevents 10-buyer stray/promo drops
 * from carrying the same weight as 20,000-buyer main sale rounds.
 */
function minLeaderboardBuyers(artistId: ArtistSlug): number {
  return artistId === "artms" ? 50 : 150;
}

async function loadArtistEventsWithMembers(
  db: ReturnType<typeof createDb>,
  artistId: ArtistSlug,
) {
  const eventList = await db
    .select()
    .from(events)
    .where(eq(events.artistId, artistId))
    .orderBy(desc(events.eventDate));

  const links = await db.select().from(eventMembers);
  const byEvent = new Map<string, string[]>();
  for (const l of links) {
    const arr = byEvent.get(l.eventId) ?? [];
    arr.push(l.memberId);
    byEvent.set(l.eventId, arr);
  }

  return eventList.map((ev) => ({
    ...ev,
    memberIds: byEvent.get(ev.id) ?? [],
  }));
}

type DetailRequest = { id: string; evidence?: "confirmed" };
function detailRequest(input: string | DetailRequest) {
  return {
    id: (typeof input === "string" ? input : input.id).trim(),
    confirmedOnly: typeof input === "object" && input.evidence === "confirmed",
  };
}

export const getReleaseCatalog = createServerFn({ method: "GET" })
  .validator((input: CatalogSearch) => catalogSearch(input ?? {}))
  .handler(({ data }) => readCatalog(env.DB, data));

export const getArtistOverview = createServerFn({ method: "GET" })
  .validator(artistRequest)
  .handler(async ({ data: { artistId, confirmedOnly } }) => {
    const scope = await rankingScope(env.DB, artistId, confirmedOnly);
    const history = await rankedHistory(env.DB, artistId, scope);
    const db = createDb(env.DB);

    const [artist] = await db
      .select()
      .from(artists)
      .where(eq(artists.id, artistId))
      .limit(1);

    const memberList = await db
      .select()
      .from(members)
      .where(eq(members.artistId, artistId))
      .orderBy(asc(members.memberOrder));
    const memberById = new Map(memberList.map((m) => [m.id, m]));

    const roundList = await db
      .select()
      .from(saleRounds)
      .where(eq(saleRounds.artistId, artistId))
      .orderBy(desc(saleRounds.startAt), desc(saleRounds.totalMints));

    const roundTopByMints = new Map<
      string,
      { memberId: string; mintCount: number; sharePct: number }
    >();
    const roundTopByBuyers = new Map<
      string,
      { memberId: string; uniqueBuyers: number; sharePct: number }
    >();

    if (roundList.length > 0) {
      const rank1Rows = await db
        .select({
          roundSlug: saleRoundMemberStats.roundSlug,
          memberId: saleRoundMemberStats.memberId,
          mintCount: saleRoundMemberStats.mintCount,
          sharePct: saleRoundMemberStats.sharePct,
          rank: saleRoundMemberStats.rank,
          uniqueBuyers: saleRoundMemberStats.uniqueBuyers,
          uniqueBuyersSharePct: saleRoundMemberStats.uniqueBuyersSharePct,
          uniqueBuyersRank: saleRoundMemberStats.uniqueBuyersRank,
        })
        .from(saleRoundMemberStats)
        .innerJoin(
          saleRounds,
          eq(saleRounds.slug, saleRoundMemberStats.roundSlug),
        )
        .where(
          sql`${saleRounds.artistId} = ${artistId} AND (${saleRoundMemberStats.rank} = 1 OR ${saleRoundMemberStats.uniqueBuyersRank} = 1)`,
        );

      for (const row of rank1Rows) {
        if (row.rank === 1) {
          const prev = roundTopByMints.get(row.roundSlug);
          if (!prev || row.mintCount > prev.mintCount) {
            roundTopByMints.set(row.roundSlug, {
              memberId: row.memberId,
              mintCount: row.mintCount,
              sharePct: row.sharePct,
            });
          }
        }
        if (row.uniqueBuyersRank === 1) {
          const prev = roundTopByBuyers.get(row.roundSlug);
          if (!prev || row.uniqueBuyers > prev.uniqueBuyers) {
            roundTopByBuyers.set(row.roundSlug, {
              memberId: row.memberId,
              uniqueBuyers: row.uniqueBuyers,
              sharePct: row.uniqueBuyersSharePct,
            });
          }
        }
      }
    }

    const minBuyers = minLeaderboardBuyers(artistId);
    const fullRosterSize = expectedFullRosterSize(artistId);
    const memberTotalsRows = await db
      .select({
        memberId: saleRoundMemberStats.memberId,
        totalMints: sql<number>`coalesce(sum(${saleRoundMemberStats.mintCount}), 0)`,
        totalUniqueBuyers: sql<number>`coalesce(sum(${saleRoundMemberStats.uniqueBuyers}), 0)`,
        roundsCount: sql<number>`count(*)`,
        avgRank: sql<number>`coalesce(avg(case when ${saleRounds.participatingMembers} >= ${fullRosterSize} then ${saleRoundMemberStats.rank} end), avg(${saleRoundMemberStats.rank}))`,
        avgBuyersRank: sql<number>`coalesce(avg(case when ${saleRounds.participatingMembers} >= ${fullRosterSize} then ${saleRoundMemberStats.uniqueBuyersRank} end), avg(${saleRoundMemberStats.uniqueBuyersRank}))`,
        avgRelativeIndex: sql<number>`avg(${saleRoundMemberStats.relativeIndex})`,
        avgBuyersRelativeIndex: sql<number>`avg(${saleRoundMemberStats.uniqueBuyersRelativeIndex})`,
        avgMintsPerBuyer: sql<number>`case when sum(${saleRoundMemberStats.uniqueBuyers}) > 0 then cast(sum(${saleRoundMemberStats.mintCount}) as real) / sum(${saleRoundMemberStats.uniqueBuyers}) else null end`,
        bestRank: sql<number>`coalesce(min(case when ${saleRounds.participatingMembers} >= ${fullRosterSize} then ${saleRoundMemberStats.rank} end), min(${saleRoundMemberStats.rank}))`,
      })
      .from(saleRoundMemberStats)
      .innerJoin(
        saleRounds,
        eq(saleRounds.slug, saleRoundMemberStats.roundSlug),
      )
      .where(
        sql`${saleRounds.artistId} = ${artistId} AND ${scope.predicate} AND ${saleRounds.uniqueBuyers} >= ${minBuyers}`,
      )
      .groupBy(saleRoundMemberStats.memberId);

    const memberStatsMap = new Map(
      memberTotalsRows.map((r) => [
        r.memberId,
        {
          totalMints: Number(r.totalMints),
          totalUniqueBuyers: Number(r.totalUniqueBuyers),
          roundsCount: Number(r.roundsCount),
          avgRank: r.avgRank !== null ? Number(r.avgRank.toFixed(2)) : null,
          avgBuyersRank:
            r.avgBuyersRank !== null
              ? Number(r.avgBuyersRank.toFixed(2))
              : null,
          avgRelativeIndex:
            r.avgRelativeIndex !== null
              ? Number(r.avgRelativeIndex.toFixed(3))
              : null,
          avgBuyersRelativeIndex:
            r.avgBuyersRelativeIndex !== null
              ? Number(r.avgBuyersRelativeIndex.toFixed(3))
              : null,
          avgMintsPerBuyer:
            r.avgMintsPerBuyer !== null
              ? Number(r.avgMintsPerBuyer.toFixed(2))
              : null,
          bestRank: r.bestRank !== null ? Number(r.bestRank) : null,
        },
      ]),
    );

    const eventsWithMembers = await loadArtistEventsWithMembers(db, artistId);
    const timelineEvents = eventsWithMembers.map((e) => ({
      ...e,
      members: e.memberIds,
    }));

    const shopMaturityCutoffIso = new Date(
      Date.now() - 24 * 3_600_000,
    ).toISOString();
    const seasonalMaturityCutoffIso = new Date(
      Date.now() - 72 * 3_600_000,
    ).toISOString();

    const mature = history?.all
      .filter(
        (r) =>
          r.startAt <=
          (["First", "Motion"].includes(r.objektClass)
            ? seasonalMaturityCutoffIso
            : shopMaturityCutoffIso),
      )
      .sort(
        (a, b) =>
          b.startAt.localeCompare(a.startAt) ||
          b.roundSlug.localeCompare(a.roundSlug) ||
          b.uniqueBuyers - a.uniqueBuyers,
      );
    const anomalyRows = mature
      ? mature.filter((r) => r.isAnomaly).slice(0, 8)
      : await db
          .select({
            roundSlug: saleRoundMemberStats.roundSlug,
            roundTitle: saleRounds.title,
            startAt: saleRounds.startAt,
            memberId: saleRoundMemberStats.memberId,
            rank: saleRoundMemberStats.rank,
            uniqueBuyersRank: saleRoundMemberStats.uniqueBuyersRank,
            rankDeltaPrev: saleRoundMemberStats.rankDeltaPrev,
            relativeIndex: saleRoundMemberStats.relativeIndex,
            uniqueBuyersRelativeIndex:
              saleRoundMemberStats.uniqueBuyersRelativeIndex,
            rolling5RelativeIndex: saleRoundMemberStats.rolling5RelativeIndex,
            rolling5Rank: saleRoundMemberStats.rolling5Rank,
            zScore: saleRoundMemberStats.zScore,
            mintCount: saleRoundMemberStats.mintCount,
            uniqueBuyers: saleRoundMemberStats.uniqueBuyers,
            roundUniqueBuyers: saleRounds.uniqueBuyers,
            participatingMembers: saleRounds.participatingMembers,
            anomalyDirection: saleRoundMemberStats.anomalyDirection,
            anomalyReason: saleRoundMemberStats.anomalyReason,
          })
          .from(saleRoundMemberStats)
          .innerJoin(
            saleRounds,
            eq(saleRounds.slug, saleRoundMemberStats.roundSlug),
          )
          .where(
            sql`${saleRounds.artistId} = ${artistId} AND ${scope.predicate} AND ${saleRoundMemberStats.isAnomaly} = 1 AND (CASE WHEN ${saleRounds.objektClass} IN ('First', 'Motion') THEN ${saleRounds.startAt} <= ${seasonalMaturityCutoffIso} ELSE ${saleRounds.startAt} <= ${shopMaturityCutoffIso} END)`,
          )
          .orderBy(
            desc(saleRounds.startAt),
            desc(saleRoundMemberStats.uniqueBuyers),
          )
          .limit(8);

    const anomalies = anomalyRows.map((a) => {
      const m = memberById.get(a.memberId);
      const correlated = correlateEventsForMemberRound(
        a.startAt,
        artistId,
        a.memberId,
        timelineEvents,
        14,
        7,
      );
      return {
        ...a,
        memberName: m?.name ?? a.memberId,
        memberCode: m?.code ?? "",
        hexColor: m?.hexColor ?? "#22AEFF",
        nearestEvent: correlated[0]
          ? {
              id: correlated[0].event.id,
              title: correlated[0].event.title,
              eventDate: correlated[0].event.eventDate,
              dayOffset: correlated[0].dayOffset,
              scope: correlated[0].scope,
            }
          : null,
      };
    });

    const recentMoversRows = mature
      ? mature.filter((r) => !!r.rankDeltaPrev).slice(0, 180)
      : await db
          .select({
            roundSlug: saleRoundMemberStats.roundSlug,
            roundTitle: saleRounds.title,
            startAt: saleRounds.startAt,
            participatingMembers: saleRounds.participatingMembers,
            roundUniqueBuyers: saleRounds.uniqueBuyers,
            memberId: saleRoundMemberStats.memberId,
            rank: saleRoundMemberStats.rank,
            uniqueBuyersRank: saleRoundMemberStats.uniqueBuyersRank,
            rankDeltaPrev: saleRoundMemberStats.rankDeltaPrev,
            relativeIndex: saleRoundMemberStats.relativeIndex,
            uniqueBuyersRelativeIndex:
              saleRoundMemberStats.uniqueBuyersRelativeIndex,
            mintCount: saleRoundMemberStats.mintCount,
            uniqueBuyers: saleRoundMemberStats.uniqueBuyers,
          })
          .from(saleRoundMemberStats)
          .innerJoin(
            saleRounds,
            eq(saleRounds.slug, saleRoundMemberStats.roundSlug),
          )
          .where(
            sql`${saleRounds.artistId} = ${artistId} AND ${scope.predicate} AND ${saleRoundMemberStats.rankDeltaPrev} IS NOT NULL AND ${saleRoundMemberStats.rankDeltaPrev} != 0 AND (CASE WHEN ${saleRounds.objektClass} IN ('First', 'Motion') THEN ${saleRounds.startAt} <= ${seasonalMaturityCutoffIso} ELSE ${saleRounds.startAt} <= ${shopMaturityCutoffIso} END)`,
          )
          .orderBy(desc(saleRounds.startAt))
          .limit(180);

    // Pick the latest qualifying round that has BOTH risers and fallers so the card never
    // renders a blank half-box when an 8-member drop had a single 1-spot swap.
    const moversByRound = new Map<string, typeof recentMoversRows>();
    const moverRoundOrder: string[] = [];
    for (const row of recentMoversRows) {
      let arr = moversByRound.get(row.roundSlug);
      if (!arr) {
        arr = [];
        moversByRound.set(row.roundSlug, arr);
        moverRoundOrder.push(row.roundSlug);
      }
      arr.push(row);
    }

    const balancedMoverSlug =
      moverRoundOrder.find((slug) => {
        const rows = moversByRound.get(slug) ?? [];
        const risersCount = rows.filter(
          (r) => (r.rankDeltaPrev ?? 0) > 0,
        ).length;
        const fallersCount = rows.filter(
          (r) => (r.rankDeltaPrev ?? 0) < 0,
        ).length;
        if (risersCount === 0 || fallersCount === 0) return false;
        return artistId === "artms" ? true : risersCount + fallersCount >= 3;
      }) ??
      moverRoundOrder.find((slug) => {
        const rows = moversByRound.get(slug) ?? [];
        return (
          rows.some((r) => (r.rankDeltaPrev ?? 0) > 0) &&
          rows.some((r) => (r.rankDeltaPrev ?? 0) < 0)
        );
      }) ??
      moverRoundOrder[0] ??
      null;

    const latestMoverRoundSlug = balancedMoverSlug;
    const latestMoverRows = latestMoverRoundSlug
      ? (moversByRound.get(latestMoverRoundSlug) ?? [])
      : [];

    const biggestRisers = [...latestMoverRows]
      .filter((r) => (r.rankDeltaPrev ?? 0) > 0)
      .sort((a, b) => (b.rankDeltaPrev ?? 0) - (a.rankDeltaPrev ?? 0))
      .slice(0, 4)
      .map((r) => {
        const m = memberById.get(r.memberId);
        return {
          ...r,
          prevBuyersRank: r.uniqueBuyersRank + (r.rankDeltaPrev ?? 0),
          memberName: m?.name ?? r.memberId,
          memberCode: m?.code ?? "",
          hexColor: m?.hexColor ?? "#22AEFF",
        };
      });

    const biggestFallers = [...latestMoverRows]
      .filter((r) => (r.rankDeltaPrev ?? 0) < 0)
      .sort((a, b) => (a.rankDeltaPrev ?? 0) - (b.rankDeltaPrev ?? 0))
      .slice(0, 4)
      .map((r) => {
        const m = memberById.get(r.memberId);
        return {
          ...r,
          prevBuyersRank: r.uniqueBuyersRank + (r.rankDeltaPrev ?? 0),
          memberName: m?.name ?? r.memberId,
          memberCode: m?.code ?? "",
          hexColor: m?.hexColor ?? "#22AEFF",
        };
      });

    const syncRows = await db.select().from(syncState);
    const health = await readBaseHealth(env.DB, syncRows);

    const [roundTotals] = await db
      .select({
        roundCount: sql<number>`count(*)`,
        popularityRoundCount: sql<number>`sum(case when ${scope.predicate} then 1 else 0 end)`,
        randomPackRoundCount: sql<number>`sum(case when ${saleRounds.saleMechanic} in ('random_pack', 'unit_random') then 1 else 0 end)`,
        qualifyingPopularityRoundCount: sql<number>`sum(case when ${scope.predicate} and ${saleRounds.uniqueBuyers} >= ${minBuyers} then 1 else 0 end)`,
        estGrossUsd: estimatedGross,
      })
      .from(saleRounds)
      .where(eq(saleRounds.artistId, artistId));

    const [collectionTotals] = await db
      .select({
        collectionCount: sql<number>`count(*)`,
        unitMints: sql<number>`coalesce(sum(case when ${collections.objektClass} = 'Unit' and ${collections.memberId} is null then ${collections.totalMints} else 0 end), 0)`,
        totalMints: sql<number>`coalesce(sum(${collections.totalMints}), 0)`,
        totalSpins: sql<number>`coalesce(sum(${collections.spunCount}), 0)`,
      })
      .from(collections)
      .where(eq(collections.artistId, artistId));

    // Live per-member all-time purchased (paid digital) & Spin totals directly from collections
    const memberAllTimeColMap = new Map<
      string,
      {
        allTimeMints: number;
        allTimeSpun: number;
        paidMints: number;
        paidSpun: number;
      }
    >();
    let paidDigitalMintsTotal = 0;
    const colAggRes = await readMemberTotals(env.DB, artistId);
    for (const row of colAggRes.results ?? []) {
      const paidMints = Number(row.paid_mints ?? 0);
      paidDigitalMintsTotal += paidMints;
      if (row.member_id) {
        memberAllTimeColMap.set(row.member_id, {
          allTimeMints: Number(row.all_time_mints ?? 0),
          allTimeSpun: Number(row.all_time_spun ?? 0),
          paidMints,
          paidSpun: Number(row.paid_spun ?? 0),
        });
      }
    }

    // Exact all-time deduplicated distinct purchasing wallets (Polygon + Abstract)
    let artistBuyersRow: {
      uniquePaidBuyers: number;
      uniqueAllMinters: number;
      snapshotBlock: number;
      snapshotAt: string;
    } | null = null;
    const memberBuyersMap = new Map<
      string,
      {
        uniquePaidBuyers: number;
        uniqueAllMinters: number;
        snapshotBlock: number;
        snapshotAt: string;
      }
    >();
    try {
      const [aRow] = await db
        .select()
        .from(artistAllTimeStats)
        .where(eq(artistAllTimeStats.artistId, artistId))
        .limit(1);
      if (aRow) {
        artistBuyersRow = {
          uniquePaidBuyers: aRow.uniquePaidBuyers,
          uniqueAllMinters: aRow.uniqueAllMinters,
          snapshotBlock: aRow.snapshotBlock,
          snapshotAt: aRow.snapshotAt,
        };
      }
      const mRows = await db
        .select()
        .from(memberAllTimeStats)
        .where(eq(memberAllTimeStats.artistId, artistId));
      for (const mr of mRows) {
        memberBuyersMap.set(mr.memberId, {
          uniquePaidBuyers: mr.uniquePaidBuyers,
          uniqueAllMinters: mr.uniqueAllMinters,
          snapshotBlock: mr.snapshotBlock,
          snapshotAt: mr.snapshotAt,
        });
      }
    } catch {
      // Graceful before migration 0015 is populated
    }

    const enrichedRounds = roundList.map((r) => {
      const confidence = scope.levels.get(r.slug);
      const topSeller = roundTopByMints.get(r.slug) ?? null;
      const topSellerByBuyers = roundTopByBuyers.get(r.slug) ?? null;
      const isBuyersLowerBound = Boolean(
        r.participatingMembers > 1 &&
        topSellerByBuyers &&
        r.uniqueBuyers > 0 &&
        r.uniqueBuyers <= topSellerByBuyers.uniqueBuyers,
      );
      return {
        ...r,
        ...(confidence && {
          confidence,
          includeInPopularity: scope.added.has(r.slug),
        }),
        topSeller,
        topSellerByBuyers,
        isBuyersLowerBound,
      };
    });

    const dropScheduleData = await getArtistDropSchedule(
      db,
      env.DB,
      artistId,
      enrichedRounds,
    );

    return {
      artist: artist ?? null,
      members: memberList.map((m) => {
        const colAgg = memberAllTimeColMap.get(m.id);
        const buyerAgg = memberBuyersMap.get(m.id);
        const allTimeMints = colAgg?.allTimeMints ?? 0;
        const paidMints = colAgg?.paidMints ?? 0;
        const spunCount = colAgg?.allTimeSpun ?? 0;
        const paidSpunCount = colAgg?.paidSpun ?? 0;
        return {
          ...m,
          stats: memberStatsMap.get(m.id) ?? null,
          allTime: {
            uniquePaidBuyers: buyerAgg?.uniquePaidBuyers ?? null,
            uniqueAllMinters: buyerAgg?.uniqueAllMinters ?? null,
            paidMints,
            allTimeMints,
            spunCount,
            paidSpunCount,
            spinRatePct:
              allTimeMints > 0
                ? Number(((spunCount / allTimeMints) * 100).toFixed(2))
                : 0,
            paidSpinRatePct:
              paidMints > 0
                ? Number(((paidSpunCount / paidMints) * 100).toFixed(2))
                : 0,
          },
        };
      }),
      // The catalog has a dedicated, paged query. Retain the complete
      // payload only for the versioned offline reconciliation adapter.
      rounds: isHistoryShadow(env.DB)
        ? enrichedRounds
        : enrichedRounds
            .filter(
              (r, i) =>
                i < 6 ||
                r.includeInPopularity ||
                r.saleMechanic === "solo_select",
            )
            .slice(0, 48)
            .map(
              ({
                slug,
                title,
                season,
                objektClass,
                saleMechanic,
                startAt,
                totalMints,
                uniqueBuyers,
                participatingMembers,
                includeInPopularity,
                apolloEventSlug,
                apolloEventName,
                isBuyersLowerBound,
                topSeller,
                topSellerByBuyers,
              }) => ({
                slug,
                title,
                season,
                objektClass,
                saleMechanic,
                startAt,
                totalMints,
                uniqueBuyers,
                participatingMembers,
                includeInPopularity,
                apolloEventSlug,
                apolloEventName,
                isBuyersLowerBound,
                topSeller,
                topSellerByBuyers,
                confidence: scope.levels.get(slug),
              }),
            ),
      anomalies,
      movers: {
        roundSlug: latestMoverRoundSlug,
        roundTitle: latestMoverRows[0]?.roundTitle ?? null,
        roundStartAt: latestMoverRows[0]?.startAt ?? null,
        participatingMembers: latestMoverRows[0]?.participatingMembers ?? 0,
        roundUniqueBuyers: latestMoverRows[0]?.roundUniqueBuyers ?? 0,
        risers: biggestRisers,
        fallers: biggestFallers,
      },
      events: eventsWithMembers,
      dropSchedule: dropScheduleData,
      syncState: syncRows,
      baseLagMinutes: health.lagMinutes,
      baseSyncStalled: health.stalled,
      baseCatchingUp: health.catchingUp,
      calcMeta: {
        minLeaderboardBuyers: minBuyers,
        qualifyingPopularityRoundCount: Number(
          roundTotals?.qualifyingPopularityRoundCount ?? 0,
        ),
        excludedRoundCount: Math.max(
          0,
          Number(roundTotals?.roundCount ?? 0) -
            Number(roundTotals?.popularityRoundCount ?? 0),
        ),
      },
      totals: {
        roundCount: Number(roundTotals?.roundCount ?? 0),
        popularityRoundCount: Number(roundTotals?.popularityRoundCount ?? 0),
        randomPackRoundCount: Number(roundTotals?.randomPackRoundCount ?? 0),
        collectionCount: Number(collectionTotals?.collectionCount ?? 0),
        unitMints: Number(collectionTotals?.unitMints ?? 0),
        totalMints: Number(collectionTotals?.totalMints ?? 0),
        paidDigitalMints: paidDigitalMintsTotal,
        totalSpins: Number(collectionTotals?.totalSpins ?? 0),
        estGrossUsd: Number(roundTotals?.estGrossUsd ?? 0),
        uniquePaidBuyers: artistBuyersRow?.uniquePaidBuyers ?? null,
        uniqueAllMinters: artistBuyersRow?.uniqueAllMinters ?? null,
        buyersSnapshotBlock: artistBuyersRow?.snapshotBlock ?? null,
        buyersSnapshotAt: artistBuyersRow?.snapshotAt ?? null,
      },
    };
  });

export const getRoundSuccessors = createServerFn({ method: "GET" })
  .validator((slug: string) => slug.trim())
  .handler(async ({ data }) => {
    if (isHistoryShadow(env.DB)) return [];
    const rows = await env.DB.prepare(
      `SELECT DISTINCT r.slug, r.title FROM release_aliases a
      JOIN sale_round_collections x USING(collection_slug)
      JOIN sale_rounds r ON r.slug=x.round_slug WHERE a.slug=? ORDER BY r.slug`,
    )
      .bind(data)
      .all<{ slug: string; title: string }>();
    return rows.results;
  });

export const getRoundDetail = createServerFn({ method: "GET" })
  .validator(detailRequest)
  .handler(async ({ data: { id: slug, confirmedOnly } }) => {
    const db = createDb(env.DB);

    if (!isHistoryShadow(env.DB)) {
      // Follow component ownership directly, without alias chains. A split
      // with multiple destinations has no unique canonical redirect.
      const alias = await env.DB.prepare(
        `SELECT min(x.round_slug) AS target
        FROM release_aliases a JOIN sale_round_collections x USING(collection_slug)
        WHERE a.slug=? AND NOT EXISTS (SELECT 1 FROM sale_rounds WHERE slug=?)
        HAVING count(DISTINCT x.round_slug)=1`,
      )
        .bind(slug, slug)
        .first<{ target: string }>();
      if (alias) slug = alias.target;
    }
    const [round] = await db
      .select()
      .from(saleRounds)
      .where(eq(saleRounds.slug, slug))
      .limit(1);

    if (!round) return null;

    const scope = await rankingScope(env.DB, round.artistId, confirmedOnly);
    const confidence = scope.levels.get(slug);
    const history =
      round.includeInPopularity || scope.added.has(slug)
        ? await rankedHistory(env.DB, round.artistId, scope)
        : null;
    const memberRows = await db
      .select()
      .from(members)
      .where(eq(members.artistId, round.artistId))
      .orderBy(asc(members.memberOrder));
    const memberById = new Map(memberRows.map((m) => [m.id, m]));

    const statRows = await db
      .select()
      .from(saleRoundMemberStats)
      .where(eq(saleRoundMemberStats.roundSlug, slug))
      .orderBy(
        asc(saleRoundMemberStats.rank),
        desc(saleRoundMemberStats.uniqueBuyers),
      );

    const linkedCols = await db
      .select({
        slug: collections.slug,
        collectionId: collections.collectionId,
        artistId: collections.artistId,
        season: collections.season,
        rawMemberName: collections.rawMemberName,
        objektClass: collections.objektClass,
        onOffline: collections.onOffline,
        memberId: collections.memberId,
        collectionNo: collections.collectionNo,
        totalMints: collections.totalMints,
        uniqueMinters: collections.uniqueMinters,
        spunCount: collections.spunCount,
        frontImageUrl: collections.frontImageUrl,
        backgroundColor: collections.backgroundColor,
      })
      .from(saleRoundCollections)
      .innerJoin(
        collections,
        eq(collections.slug, saleRoundCollections.collectionSlug),
      )
      .where(eq(saleRoundCollections.roundSlug, slug))
      .orderBy(desc(collections.totalMints));

    const roundDailyRows = await db
      .select({
        mintDate: roundDailyMints.mintDate,
        mintCount: roundDailyMints.mintCount,
        uniqueBuyers: roundDailyMints.uniqueBuyers,
      })
      .from(roundDailyMints)
      .where(eq(roundDailyMints.roundSlug, slug))
      .orderBy(asc(roundDailyMints.mintDate))
      .catch(() => []);

    const cardDays = await db
      .select({
        mintDate: collectionDailyMints.mintDate,
        mintCount: sql<number>`sum(${collectionDailyMints.mintCount})`,
      })
      .from(collectionDailyMints)
      .innerJoin(
        saleRoundCollections,
        eq(
          saleRoundCollections.collectionSlug,
          collectionDailyMints.collectionSlug,
        ),
      )
      .where(eq(saleRoundCollections.roundSlug, slug))
      .groupBy(collectionDailyMints.mintDate);
    const activity = dailyActivity(roundDailyRows, cardDays, round.totalMints);
    const accounting = await readRoundAccounting(
      env.DB,
      round,
      linkedCols,
      statRows,
    );
    const { walletsVerified } = accounting;

    const eventsWithMembers = await loadArtistEventsWithMembers(
      db,
      normalizeArtist(round.artistId),
    );
    const correlated = correlateEventsForMemberRound(
      round.startAt,
      round.artistId,
      linkedCols.flatMap((c) => (c.memberId ? [c.memberId] : [])),
      eventsWithMembers.map((e) => ({ ...e, members: e.memberIds })),
      14,
      7,
    );

    const previewByMember = new Map<string, string>();
    for (const c of linkedCols) {
      if (c.memberId && c.frontImageUrl && !previewByMember.has(c.memberId)) {
        previewByMember.set(c.memberId, c.frontImageUrl);
      }
    }

    const apolloSupply: RoundApolloSupplySummary = await getRoundApolloSupply(
      db,
      env.DB,
      linkedCols,
      0, // Only cached supply on the read path. Scheduled reviews refresh it.
    ).catch((): RoundApolloSupplySummary => ({
      matchedCollections: 0,
      totalCollections: linkedCols.length,
      totalCopies: 0,
      transferableCopies: 0,
      transferablePct: null,
      ...cardPrices([]),
      totalListings: 0,
      byCollectionSlug: {},
    }));

    const apolloMemberAccum = new Map<
      string,
      {
        apolloSlug: string;
        totalCopies: number;
        transferableCopies: number;
        prices: Parameters<typeof cardPrices>[0];
        listingCount: number;
      }
    >();
    for (const c of linkedCols) {
      if (!c.memberId) continue;
      const stats = apolloSupply.byCollectionSlug[c.slug];
      if (!stats) continue;
      const prev = apolloMemberAccum.get(c.memberId);
      if (!prev) {
        apolloMemberAccum.set(c.memberId, {
          apolloSlug: stats.apolloSlug,
          totalCopies: stats.totalCopies,
          transferableCopies: stats.transferableCopies,
          prices: [stats],
          listingCount: stats.listingCount ?? 0,
        });
      } else {
        prev.totalCopies += stats.totalCopies;
        prev.transferableCopies += stats.transferableCopies;
        prev.prices.push(stats);
        prev.listingCount += stats.listingCount ?? 0;
      }
    }

    const apolloByMemberId = new Map<
      string,
      {
        apolloSlug: string;
        totalCopies: number;
        transferableCopies: number;
        transferablePct: number;
        medianPriceUsd: number | null;
        pricedCards: number;
        totalCards: number;
        oldestPriceAt: string | null;
        oldestFetchAt: string | null;
        listingCount: number | null;
      }
    >();
    for (const [memberId, acc] of apolloMemberAccum.entries()) {
      const prices = cardPrices(acc.prices);
      apolloByMemberId.set(memberId, {
        apolloSlug: acc.apolloSlug,
        totalCopies: acc.totalCopies,
        transferableCopies: acc.transferableCopies,
        transferablePct:
          acc.totalCopies > 0
            ? Math.round((acc.transferableCopies / acc.totalCopies) * 10000) /
              100
            : 0,
        medianPriceUsd: prices.medianMarketPriceUsd,
        pricedCards: prices.pricedCards,
        totalCards: linkedCols.filter(c => c.memberId === memberId).length,
        oldestPriceAt: prices.oldestPriceAt,
        oldestFetchAt: prices.oldestFetchAt,
        listingCount: acc.listingCount > 0 ? acc.listingCount : null,
      });
    }

    const syncRows = await db.select().from(syncState);
    const activeSyncRow = syncRows.find((s) => s.chain === "base");
    const health = await readBaseHealth(env.DB, syncRows);

    const [window] =
      round.apolloEventSlug && !isHistoryShadow(env.DB)
        ? await db
            .select({ start: dropSchedule.startAt, end: dropSchedule.endAt })
            .from(dropSchedule)
            .where(
              sql`${dropSchedule.slug}=${round.apolloEventSlug} AND ${dropSchedule.artistId}=${round.artistId}
          AND ${dropSchedule.source} IN ('manual','apollo')`,
            )
            .limit(1)
        : [];
    const now = Date.now();
    const nextBoundary = [window?.start, window?.end]
      .flatMap((t) => (t && Date.parse(t) > now ? [Date.parse(t)] : []))
      .sort((a, b) => a - b)[0];
    return {
      round: {
        ...round,
        ...(confidence && {
          confidence,
          includeInPopularity: scope.added.has(slug),
        }),
      },
      nextBoundary,
      refreshing: window
        ? (!window.start || Date.parse(window.start) <= now) &&
          (!window.end || Date.parse(window.end) > now)
        : Math.abs(now - Date.parse(round.endAt ?? round.startAt)) < 86400000,
      baseSync: activeSyncRow
        ? {
            chain: activeSyncRow.chain,
            lastIndexedBlock: activeSyncRow.lastIndexedBlock,
            lastIndexedTimestamp: activeSyncRow.lastIndexedTimestamp,
            lagMinutes: health.lagMinutes,
            status: health.status,
            incomplete: health.stalled || health.catchingUp,
          }
        : null,
      apolloSupply: {
        matchedCollections: apolloSupply.matchedCollections,
        totalCollections: apolloSupply.totalCollections,
        totalCopies: apolloSupply.totalCopies,
        transferableCopies: apolloSupply.transferableCopies,
        transferablePct: apolloSupply.transferablePct,
        medianMarketPriceUsd: apolloSupply.medianMarketPriceUsd,
        totalListings: apolloSupply.totalListings,
        pricedCards: apolloSupply.pricedCards,
        oldestPriceAt: apolloSupply.oldestPriceAt,
        oldestFetchAt: apolloSupply.oldestFetchAt,
      },
      leaderboard: statRows.map((s) => {
        const m = memberById.get(s.memberId);
        const apollo = apolloByMemberId.get(s.memberId) ?? null;
        return {
          ...s,
          ...historyFields(history, slug, s.memberId),
          memberCode: m?.code ?? "",
          memberName: m?.name ?? s.memberId,
          memberFullName: m?.fullName ?? "",
          hexColor: m?.hexColor ?? "#22AEFF",
          previewImageUrl: previewByMember.get(s.memberId) ?? null,
          apollo,
        };
      }),
      collections: linkedCols.map((c) => {
        const m = c.memberId ? memberById.get(c.memberId) : undefined;
        const apollo = apolloSupply.byCollectionSlug[c.slug] ?? null;
        return {
          ...c,
          memberCode: m?.code ?? "",
          memberName: m?.name ?? c.rawMemberName,
          memberOrder: m?.memberOrder ?? 999,
          hexColor: m?.hexColor ?? "#22AEFF",
          apolloSlug:
            apollo?.apolloSlug ??
            toApolloSlug(c.season, c.rawMemberName, c.collectionNo),
          apolloTotalCopies: apollo?.totalCopies ?? null,
          apolloTransferableCopies: apollo?.transferableCopies ?? null,
          apolloTransferablePct: apollo?.transferablePct ?? null,
          apolloMedianPriceUsd: apollo?.medianPriceUsd ?? null,
          apolloMinPriceUsd: apollo?.minPriceUsd ?? null,
          apolloMaxPriceUsd: apollo?.maxPriceUsd ?? null,
          apolloListingCount: apollo?.listingCount ?? null,
          apolloPriceUpdatedAt: apollo?.priceUpdatedAt ?? null,
        };
      }),
      ...activity,
      ...accounting,
      shareVerified: Boolean(
        walletsVerified &&
        activity.dailyComplete &&
        !health.stalled &&
        !health.catchingUp &&
        (round.includeInPopularity || round.saleMechanic === "solo_select"),
      ),
      correlatedEvents: correlated,
    };
  });

export const getMembersMatrix = createServerFn({ method: "GET" })
  .validator(artistRequest)
  .handler(({ data }) => loadMatrix(data.artistId, data.confirmedOnly));

export const getMemberTrends = createServerFn({ method: "GET" })
  .validator(artistRequest)
  .handler(async ({ data }) => {
    const matrix = await loadMatrix(data.artistId, data.confirmedOnly);
    const indices = new Map(matrix.rounds.map((r, i) => [r.slug, i]));
    return {
      ...matrix,
      members: matrix.members.map((m) => ({
        ...m,
        history: packHistory(m.history, indices),
      })),
    };
  });

async function loadMatrix(artistId: ArtistSlug, confirmedOnly: boolean) {
  const scope = await rankingScope(env.DB, artistId, confirmedOnly);
  const db = createDb(env.DB);

  const [artist] = await db
    .select()
    .from(artists)
    .where(eq(artists.id, artistId))
    .limit(1);

  const memberList = await db
    .select()
    .from(members)
    .where(eq(members.artistId, artistId))
    .orderBy(asc(members.memberOrder));

  const minBuyers = minLeaderboardBuyers(artistId);
  const popRounds = await db
    .select()
    .from(saleRounds)
    .where(
      sql`${saleRounds.artistId} = ${artistId} AND ${scope.predicate} AND ${saleRounds.uniqueBuyers} >= ${minBuyers}`,
    )
    .orderBy(asc(saleRounds.startAt), asc(saleRounds.slug));

  const statRows =
    popRounds.length > 0
      ? await db
          .select({
            roundSlug: saleRoundMemberStats.roundSlug,
            memberId: saleRoundMemberStats.memberId,
            mintCount: saleRoundMemberStats.mintCount,
            uniqueBuyers: saleRoundMemberStats.uniqueBuyers,
            mintsPerBuyer: saleRoundMemberStats.mintsPerBuyer,
            topBuyerSharePct: saleRoundMemberStats.topBuyerSharePct,
            rank: saleRoundMemberStats.rank,
            uniqueBuyersRank: saleRoundMemberStats.uniqueBuyersRank,
            sharePct: saleRoundMemberStats.sharePct,
            uniqueBuyersSharePct: saleRoundMemberStats.uniqueBuyersSharePct,
            relativeIndex: saleRoundMemberStats.relativeIndex,
            uniqueBuyersRelativeIndex:
              saleRoundMemberStats.uniqueBuyersRelativeIndex,
            zScore: saleRoundMemberStats.zScore,
            rankDeltaPrev: saleRoundMemberStats.rankDeltaPrev,
            rolling5Rank: saleRoundMemberStats.rolling5Rank,
            rolling10Rank: saleRoundMemberStats.rolling10Rank,
            rolling5RelativeIndex: saleRoundMemberStats.rolling5RelativeIndex,
            rolling10RelativeIndex: saleRoundMemberStats.rolling10RelativeIndex,
            isAnomaly: saleRoundMemberStats.isAnomaly,
            anomalyDirection: saleRoundMemberStats.anomalyDirection,
            anomalyReason: saleRoundMemberStats.anomalyReason,
          })
          .from(saleRoundMemberStats)
          .innerJoin(
            saleRounds,
            eq(saleRounds.slug, saleRoundMemberStats.roundSlug),
          )
          .where(
            sql`${saleRounds.artistId} = ${artistId} AND ${scope.predicate} AND ${saleRounds.uniqueBuyers} >= ${minBuyers}`,
          )
      : [];

  if (scope.added.size) {
    const history = await rankedHistory(env.DB, artistId, scope);
    for (const s of statRows)
      Object.assign(s, historyFields(history, s.roundSlug, s.memberId));
  }
  const statsByMember = new Map<string, typeof statRows>();
  for (const s of statRows) {
    const arr = statsByMember.get(s.memberId) ?? [];
    arr.push(s);
    statsByMember.set(s.memberId, arr);
  }

  const roundOrderMap = new Map(popRounds.map((r, i) => [r.slug, i]));
  const roundParticipantsMap = new Map(
    popRounds.map((r) => [r.slug, r.participatingMembers]),
  );
  const eventsWithMembers = await loadArtistEventsWithMembers(db, artistId);

  const memberBuyersMap = new Map<
    string,
    {
      uniquePaidBuyers: number;
      uniqueAllMinters: number;
      snapshotBlock: number;
      snapshotAt: string;
    }
  >();
  try {
    const mRows = await db
      .select()
      .from(memberAllTimeStats)
      .where(eq(memberAllTimeStats.artistId, artistId));
    for (const mr of mRows) {
      memberBuyersMap.set(mr.memberId, {
        uniquePaidBuyers: mr.uniquePaidBuyers,
        uniqueAllMinters: mr.uniqueAllMinters,
        snapshotBlock: mr.snapshotBlock,
        snapshotAt: mr.snapshotAt,
      });
    }
  } catch {
    // Graceful before migration 0015 is populated
  }

  const matrix = memberList.map((m) => {
    const buyerAgg = memberBuyersMap.get(m.id);
    const rows = (statsByMember.get(m.id) ?? []).sort(
      (a, b) =>
        (roundOrderMap.get(a.roundSlug) ?? 0) -
        (roundOrderMap.get(b.roundSlug) ?? 0),
    );
    const fullRows = rows.filter((r) =>
      isFullRosterRound(roundParticipantsMap.get(r.roundSlug) ?? 0, artistId),
    );
    const rankRows = fullRows.length > 0 ? fullRows : rows;
    const latest = rankRows[rankRows.length - 1];
    const prevRankRow =
      rankRows.length >= 2 ? rankRows[rankRows.length - 2] : undefined;
    const totalMints = rows.reduce((acc, r) => acc + r.mintCount, 0);
    const totalUniqueBuyers = rows.reduce((acc, r) => acc + r.uniqueBuyers, 0);
    const avgBuyersPerRound =
      rows.length > 0 ? Math.round(totalUniqueBuyers / rows.length) : null;
    const avgRankVal =
      rankRows.length > 0
        ? rankRows.reduce((acc, r) => acc + r.rank, 0) / rankRows.length
        : null;
    const avgBuyersRankVal =
      rankRows.length > 0
        ? rankRows.reduce((acc, r) => acc + r.uniqueBuyersRank, 0) /
          rankRows.length
        : null;
    const tail5RankRows = rankRows.slice(-5);
    const rolling5RankVal =
      tail5RankRows.length > 0
        ? Number(
            (
              tail5RankRows.reduce((acc, r) => acc + r.uniqueBuyersRank, 0) /
              tail5RankRows.length
            ).toFixed(2),
          )
        : null;
    const rankVolatility =
      rankRows.length >= 2 && avgRankVal !== null
        ? Number(
            Math.sqrt(
              rankRows.reduce((acc, r) => acc + (r.rank - avgRankVal) ** 2, 0) /
                rankRows.length,
            ).toFixed(2),
          )
        : null;
    const avgRelativeIndex =
      rows.length > 0
        ? Number(
            (
              rows.reduce((acc, r) => acc + r.relativeIndex, 0) / rows.length
            ).toFixed(3),
          )
        : null;
    const avgBuyersRelativeIndex =
      rows.length > 0
        ? Number(
            (
              rows.reduce((acc, r) => acc + r.uniqueBuyersRelativeIndex, 0) /
              rows.length
            ).toFixed(3),
          )
        : null;
    const avgMintsPerBuyer =
      totalUniqueBuyers > 0
        ? Number((totalMints / totalUniqueBuyers).toFixed(2))
        : null;
    const bestRank =
      rankRows.length > 0 ? Math.min(...rankRows.map((r) => r.rank)) : null;

    return {
      ...m,
      roundsCount: rows.length,
      totalMints,
      totalUniqueBuyers,
      avgBuyersPerRound,
      uniquePaidBuyers: buyerAgg?.uniquePaidBuyers ?? null,
      uniqueAllMinters: buyerAgg?.uniqueAllMinters ?? null,
      buyersSnapshotBlock: buyerAgg?.snapshotBlock ?? null,
      buyersSnapshotAt: buyerAgg?.snapshotAt ?? null,
      avgMintsPerBuyer,
      latestRank: latest?.rank ?? null,
      latestBuyersRank: latest?.uniqueBuyersRank ?? null,
      latestRankDelta:
        latest && prevRankRow
          ? prevRankRow.uniqueBuyersRank - latest.uniqueBuyersRank
          : (latest?.rankDeltaPrev ?? null),
      rolling5Rank: rolling5RankVal,
      avgRank: avgRankVal !== null ? Number(avgRankVal.toFixed(2)) : null,
      avgBuyersRank:
        avgBuyersRankVal !== null ? Number(avgBuyersRankVal.toFixed(2)) : null,
      avgRelativeIndex,
      avgBuyersRelativeIndex,
      bestRank,
      rankVolatility,
      anomaliesCount: rows.filter((r) => r.isAnomaly).length,
      history: rows.map((r) => ({
        roundSlug: r.roundSlug,
        rank: r.rank,
        uniqueBuyersRank: r.uniqueBuyersRank,
        relativeIndex: r.relativeIndex,
        uniqueBuyersRelativeIndex: r.uniqueBuyersRelativeIndex,
        mintCount: r.mintCount,
        uniqueBuyers: r.uniqueBuyers,
        sharePct: r.sharePct,
        isAnomaly: r.isAnomaly,
        anomalyDirection: r.anomalyDirection,
      })),
    };
  });

  return {
    artist: artist ?? null,
    rounds: popRounds.map((r) => ({
      ...(scope.levels.has(r.slug) && { confidence: scope.levels.get(r.slug) }),
      slug: r.slug,
      title: r.title,
      season: r.season,
      objektClass: r.objektClass,
      startAt: r.startAt,
      totalMints: r.totalMints,
      uniqueBuyers: r.uniqueBuyers,
      participatingMembers: r.participatingMembers,
    })),
    events: eventsWithMembers.map((e) => ({
      id: e.id,
      eventDate: e.eventDate,
      category: e.category,
      title: e.title,
      ...(isHistoryShadow(env.DB)
        ? {}
        : { endDate: e.endDate, memberIds: e.memberIds }),
    })),
    members: matrix,
  };
}

export const getMemberDetail = createServerFn({ method: "GET" })
  .validator(detailRequest)
  .handler(async ({ data: { id: memberId, confirmedOnly } }) => {
    const db = createDb(env.DB);

    const [member] = await db
      .select()
      .from(members)
      .where(eq(members.id, memberId))
      .limit(1);

    if (!member) return null;

    const scope = await rankingScope(env.DB, member.artistId, confirmedOnly);
    const history = await rankedHistory(env.DB, member.artistId, scope);
    const storedHistory = await db
      .select({
        roundSlug: saleRounds.slug,
        title: saleRounds.title,
        season: saleRounds.season,
        objektClass: saleRounds.objektClass,
        saleMechanic: saleRounds.saleMechanic,
        startAt: saleRounds.startAt,
        includeInPopularity: saleRounds.includeInPopularity,
        participatingMembers: saleRounds.participatingMembers,
        roundTotalMints: saleRounds.totalMints,
        roundUniqueBuyers: saleRounds.uniqueBuyers,
        mintCount: saleRoundMemberStats.mintCount,
        uniqueBuyers: saleRoundMemberStats.uniqueBuyers,
        mintsPerBuyer: saleRoundMemberStats.mintsPerBuyer,
        topBuyerSharePct: saleRoundMemberStats.topBuyerSharePct,
        rank: saleRoundMemberStats.rank,
        uniqueBuyersRank: saleRoundMemberStats.uniqueBuyersRank,
        sharePct: saleRoundMemberStats.sharePct,
        uniqueBuyersSharePct: saleRoundMemberStats.uniqueBuyersSharePct,
        relativeIndex: saleRoundMemberStats.relativeIndex,
        uniqueBuyersRelativeIndex:
          saleRoundMemberStats.uniqueBuyersRelativeIndex,
        zScore: saleRoundMemberStats.zScore,
        rankDeltaPrev: saleRoundMemberStats.rankDeltaPrev,
        rolling5Rank: saleRoundMemberStats.rolling5Rank,
        isAnomaly: saleRoundMemberStats.isAnomaly,
        anomalyDirection: saleRoundMemberStats.anomalyDirection,
        anomalyReason: saleRoundMemberStats.anomalyReason,
      })
      .from(saleRoundMemberStats)
      .innerJoin(
        saleRounds,
        eq(saleRounds.slug, saleRoundMemberStats.roundSlug),
      )
      .where(eq(saleRoundMemberStats.memberId, memberId))
      .orderBy(desc(saleRounds.startAt), desc(saleRounds.slug));

    const roundHistory = storedHistory.map((r) => {
      const confidence = scope.levels.get(r.roundSlug);
      return {
        ...r,
        ...historyFields(history, r.roundSlug, memberId),
        ...(confidence && {
          confidence,
          includeInPopularity: scope.added.has(r.roundSlug),
        }),
      };
    });
    const classMap = new Map<
      string,
      {
        objektClass: string;
        rounds: number;
        fullRosterRounds: number;
        totalMints: number;
        uniqueBuyersSum: number;
        rankSum: number;
        buyersRankSum: number;
        fullRankSum: number;
        fullBuyersRankSum: number;
        relSum: number;
      }
    >();
    const normalizedMemberArtist = normalizeArtist(member.artistId);
    const minBuyers = minLeaderboardBuyers(normalizedMemberArtist);
    for (const r of roundHistory) {
      if (!r.includeInPopularity || r.roundUniqueBuyers < minBuyers) continue;
      const isFull = isFullRosterRound(
        r.participatingMembers,
        normalizedMemberArtist,
      );
      const prev = classMap.get(r.objektClass) ?? {
        objektClass: r.objektClass,
        rounds: 0,
        fullRosterRounds: 0,
        totalMints: 0,
        uniqueBuyersSum: 0,
        rankSum: 0,
        buyersRankSum: 0,
        fullRankSum: 0,
        fullBuyersRankSum: 0,
        relSum: 0,
      };
      prev.rounds++;
      prev.totalMints += r.mintCount;
      prev.uniqueBuyersSum += r.uniqueBuyers;
      prev.rankSum += r.rank;
      prev.buyersRankSum += r.uniqueBuyersRank;
      if (isFull) {
        prev.fullRosterRounds++;
        prev.fullRankSum += r.rank;
        prev.fullBuyersRankSum += r.uniqueBuyersRank;
      }
      prev.relSum += r.relativeIndex;
      classMap.set(r.objektClass, prev);
    }

    const classBreakdown = Array.from(classMap.values()).map((c) => {
      const useFull = c.fullRosterRounds > 0;
      const rankDenom = useFull ? c.fullRosterRounds : c.rounds;
      return {
        objektClass: c.objektClass,
        rounds: c.rounds,
        fullRosterRounds: c.fullRosterRounds,
        totalMints: c.totalMints,
        avgRank: Number(
          ((useFull ? c.fullRankSum : c.rankSum) / rankDenom).toFixed(2),
        ),
        avgBuyersRank: Number(
          (
            (useFull ? c.fullBuyersRankSum : c.buyersRankSum) / rankDenom
          ).toFixed(2),
        ),
        avgRelativeIndex: Number((c.relSum / c.rounds).toFixed(2)),
        avgMintsPerBuyer:
          c.uniqueBuyersSum > 0
            ? Number((c.totalMints / c.uniqueBuyersSum).toFixed(2))
            : 1,
      };
    });

    const memberCollectionsRaw = await db
      .select()
      .from(collections)
      .where(eq(collections.memberId, memberId))
      .orderBy(desc(collections.totalMints))
      .limit(24);

    const [memberMintTotals] = await db
      .select({
        totalIndexedMints: sql<number>`COALESCE(SUM(${collections.totalMints}), 0)`,
        totalCollectionCount: sql<number>`COUNT(*)`,
      })
      .from(collections)
      .where(eq(collections.memberId, memberId));

    const memberApolloSlugs = memberCollectionsRaw.map((c) =>
      toApolloSlug(c.season, c.rawMemberName, c.collectionNo),
    );
    const { found: memberApolloBySlug } = await readCachedApolloCollections(
      db,
      memberApolloSlugs,
    ).catch(() => ({
      found: {} as Record<string, never>,
      staleOrMissingSlugs: [],
    }));

    const memberCollections = memberCollectionsRaw.map((c) => {
      const apolloSlug = toApolloSlug(
        c.season,
        c.rawMemberName,
        c.collectionNo,
      );
      const apollo = memberApolloBySlug[apolloSlug] ?? null;
      return {
        ...c,
        apolloSlug,
        apolloTotalCopies: apollo?.totalCopies ?? null,
        apolloTransferableCopies: apollo?.transferableCopies ?? null,
        apolloTransferablePct: apollo?.transferablePct ?? null,
        apolloMedianPriceUsd: apollo?.medianPriceUsd ?? null,
        apolloMinPriceUsd: apollo?.minPriceUsd ?? null,
        apolloMaxPriceUsd: apollo?.maxPriceUsd ?? null,
        apolloListingCount: apollo?.listingCount ?? null,
        apolloPriceUpdatedAt: apollo?.priceUpdatedAt ?? null,
      };
    });

    // Compute per-edition COSMO Grid completion & supply lock stats for this member
    const memberGridRows = await db
      .select({
        season: collections.season,
        objektClass: collections.objektClass,
        collectionNo: collections.collectionNo,
        onOffline: collections.onOffline,
        totalMints: isHistoryShadow(env.DB)
          ? sql<number>`CASE WHEN ${collections.objektClass}='Special' THEN coalesce((
              SELECT g.n FROM site_cards h JOIN site_grid_cards g USING(card_id)
              WHERE h.slug=collections.slug),0) ELSE ${collections.totalMints} END`
          : collections.totalMints,
        spunCount: collections.spunCount,
        lastMintAt: collections.lastMintAt,
      })
      .from(collections)
      .where(
        sql`${collections.memberId} = ${memberId} AND ${collections.onOffline} = 'online' AND ${collections.objektClass} IN ('First', 'Special')`,
      )
      .catch(() => []);

    const memberEdMap = new Map<
      string,
      {
        season: string;
        editionId: GridEditionId;
        editionLabel: string;
        shortLabel: string;
        gridSize: 4 | 8;
        fcoMints: number;
        scoMints: number;
        spunCount: number;
        latestMintAt: string;
      }
    >();

    for (const row of memberGridRows) {
      if (row.totalMints <= 0) continue;
      if (row.objektClass === "Special") {
        const sco = classifyGridRewardSco(
          member.artistId,
          row.season,
          row.objektClass,
          row.collectionNo,
          row.onOffline,
        );
        if (!sco) continue;
        const key = `${row.season}|${sco.editionId}`;
        let acc = memberEdMap.get(key);
        if (!acc) {
          acc = {
            season: row.season,
            editionId: sco.editionId,
            editionLabel: sco.editionLabel,
            shortLabel: sco.shortLabel,
            gridSize: sco.gridSize,
            fcoMints: 0,
            scoMints: 0,
            spunCount: 0,
            latestMintAt: row.lastMintAt ?? "",
          };
          memberEdMap.set(key, acc);
        }
        acc.scoMints += row.totalMints;
        if (row.lastMintAt && row.lastMintAt > acc.latestMintAt) {
          acc.latestMintAt = row.lastMintAt;
        }
      } else if (row.objektClass === "First") {
        const fco = classifyFcoGridEdition(
          member.artistId,
          row.season,
          row.objektClass,
          row.collectionNo,
          row.onOffline,
        );
        if (!fco) continue;
        const key = `${row.season}|${fco.editionId}`;
        let acc = memberEdMap.get(key);
        if (!acc) {
          acc = {
            season: row.season,
            editionId: fco.editionId,
            editionLabel: fco.editionLabel,
            shortLabel: fco.shortLabel,
            gridSize: fco.gridSize,
            fcoMints: 0,
            scoMints: 0,
            spunCount: 0,
            latestMintAt: row.lastMintAt ?? "",
          };
          memberEdMap.set(key, acc);
        }
        acc.fcoMints += row.totalMints;
        acc.spunCount += row.spunCount ?? 0;
        if (row.lastMintAt && row.lastMintAt > acc.latestMintAt) {
          acc.latestMintAt = row.lastMintAt;
        }
      }
    }

    const gridEditions = Array.from(memberEdMap.entries())
      .filter(([, a]) => a.fcoMints > 0)
      .map(([key, a]) => {
        const m = computeEditionGridSupply({
          fcoMints: a.fcoMints,
          scoMints: a.scoMints,
          spunCount: a.spunCount,
          gridSize: a.gridSize,
          slotCount: a.gridSize,
        });
        return {
          key,
          season: a.season,
          editionId: a.editionId,
          editionLabel: a.editionLabel,
          shortLabel: a.shortLabel,
          gridSize: a.gridSize,
          fcoMints: a.fcoMints,
          gridsCompleted: m.gridsCompleted,
          lockedFcos: m.lockedFcos,
          gridLockPct: m.gridLockPct,
          estTradableFloat: m.estTradableFloat,
          estTradableFloatPerSlot: m.estTradableFloatPerSlot,
          latestMintAt: a.latestMintAt,
        };
      })
      .sort(
        (a, b) =>
          b.latestMintAt.localeCompare(a.latestMintAt) ||
          b.fcoMints - a.fcoMints,
      );

    const gridSummary = {
      totalGridsCompleted: gridEditions.reduce(
        (s, g) => s + g.gridsCompleted,
        0,
      ),
      totalLockedFcos: gridEditions.reduce((s, g) => s + g.lockedFcos, 0),
      totalFcoMints: gridEditions.reduce((s, g) => s + g.fcoMints, 0),
      editions: gridEditions,
    };

    const artistEvents = await loadArtistEventsWithMembers(
      db,
      normalizeArtist(member.artistId),
    );
    const relatedEvents = artistEvents.filter((e) =>
      e.memberIds.includes(memberId),
    );

    const timelineForCorrelation = artistEvents.map((e) => ({
      ...e,
      members: e.memberIds,
    }));

    const anomalies = roundHistory
      .filter((r) => r.isAnomaly)
      .map((r) => {
        const matched = correlateEventsForMemberRound(
          r.startAt,
          member.artistId,
          memberId,
          timelineForCorrelation,
          14,
          7,
        );
        return {
          ...r,
          nearestEvent: matched[0]
            ? {
                title: matched[0].event.title,
                eventDate: matched[0].event.eventDate,
                dayOffset: matched[0].dayOffset,
              }
            : null,
        };
      });

    // Compute compact member earnings snapshot across 100%-indexed seasons
    let memberEarnings: {
      selectedSeasons: string[];
      spanDays: number | null;
      hasPartialCoverageSeason: boolean;
      rawFcoMints: number;
      estSpinFcoMints: number;
      paidFcoMints: number;
      paidDcoMints: number;
      paidMcoMints: number;
      passPlusMints: number;
      physicalMints: number;
      freeExcludedMints: number;
      totalGrossUsd: number;
      netRevenueUsd: number;
      effectiveFeePct: number;
      earningsAt20Usd: number;
      earningsAt30Usd: number;
      earningsAt50Usd: number;
      rankInGroup: number;
      groupMemberCount: number;
      shareOfGroupPct: number;
      relativeToAvg: number;
    } | null = null;

    try {
      const artistSlugNorm = normalizeArtist(member.artistId);
      const artistMembers = await db
        .select()
        .from(members)
        .where(eq(members.artistId, artistSlugNorm))
        .orderBy(asc(members.memberOrder));
      const { seasons: earningsSeasons, rows: earningsRows } =
        await loadArtistEarningsAggregates(env.DB, artistSlugNorm);

      if (earningsSeasons.length > 0 && earningsRows.length > 0) {
        const memberInfos: EarningsMemberInfo[] = artistMembers.map((m) => ({
          id: m.id,
          code: m.code,
          memberOrder: m.memberOrder,
          name: m.name,
          fullName: m.fullName,
          hexColor: m.hexColor,
          revealDate: m.revealDate,
        }));
        const base30 = computeMemberEarnings({
          artistId: artistSlugNorm,
          members: memberInfos,
          seasons: earningsSeasons,
          rows: earningsRows,
          config: { ...DEFAULT_EARNINGS_CONFIG, memberSplitPct: 30 },
        });
        const mine = base30.members.find((m) => m.member.id === memberId);
        if (mine && mine.totalGrossUsd > 0) {
          memberEarnings = {
            selectedSeasons: base30.selectedSeasons,
            spanDays: base30.spanDays,
            hasPartialCoverageSeason: base30.hasPartialCoverageSeason,
            rawFcoMints: mine.rawFcoMints,
            estSpinFcoMints: mine.estSpinFcoMints,
            paidFcoMints: mine.paidFcoMints,
            paidDcoMints: mine.paidDcoMints,
            paidMcoMints: mine.paidMcoMints,
            passPlusMints: mine.passPlusMints,
            physicalMints: mine.physicalMints,
            freeExcludedMints: mine.freeExcludedMints,
            totalGrossUsd: mine.totalGrossUsd,
            netRevenueUsd: mine.netRevenueUsd,
            effectiveFeePct: mine.effectiveFeePct,
            earningsAt20Usd: Math.round(mine.netRevenueUsd * 0.2),
            earningsAt30Usd: Math.round(mine.netRevenueUsd * 0.3),
            earningsAt50Usd: Math.round(mine.netRevenueUsd * 0.5),
            rankInGroup: mine.rank,
            groupMemberCount: artistMembers.length,
            shareOfGroupPct: mine.shareOfGroupPct,
            relativeToAvg: mine.relativeToAvg,
          };
        }
      }
    } catch {
      memberEarnings = null;
    }

    return {
      member,
      roundHistory,
      classBreakdown,
      anomalies,
      collections: memberCollections,
      totalIndexedMints: Number(memberMintTotals?.totalIndexedMints ?? 0),
      totalCollectionCount: Number(memberMintTotals?.totalCollectionCount ?? 0),
      events: relatedEvents,
      gridSummary,
      memberEarnings,
    };
  });

export const getEarningsDataset = createServerFn({ method: "GET" })
  .validator((artistId?: string) => normalizeArtist(artistId))
  .handler(async ({ data: artistId }) => {
    const db = createDb(env.DB);

    const [artist] = await db
      .select()
      .from(artists)
      .where(eq(artists.id, artistId))
      .limit(1);

    const memberList = await db
      .select()
      .from(members)
      .where(eq(members.artistId, artistId))
      .orderBy(asc(members.memberOrder));

    const { seasons, rows, accounting } = await loadArtistEarningsAggregates(
      env.DB,
      artistId,
    );

    const syncRows = await db.select().from(syncState);

    return {
      artist: artist ?? null,
      members: memberList.map((m) => ({
        id: m.id,
        code: m.code,
        memberOrder: m.memberOrder,
        name: m.name,
        fullName: m.fullName,
        hexColor: m.hexColor,
        revealDate: m.revealDate,
      })),
      seasons,
      rows,
      ...(accounting && { accounting }),
      syncState: syncRows,
    };
  });

export const getEventsWithImpact = createServerFn({ method: "GET" })
  .validator(artistRequest)
  .handler(async ({ data: { artistId, confirmedOnly } }) => {
    const scope = await rankingScope(env.DB, artistId, confirmedOnly);
    const db = createDb(env.DB);
    const [artist] = await db
      .select()
      .from(artists)
      .where(eq(artists.id, artistId))
      .limit(1);

    const memberList = await db
      .select()
      .from(members)
      .where(eq(members.artistId, artistId))
      .orderBy(asc(members.memberOrder));

    const eventList = await loadArtistEventsWithMembers(db, artistId);
    const allRounds = await db
      .select({
        slug: saleRounds.slug,
        title: saleRounds.title,
        season: saleRounds.season,
        startAt: saleRounds.startAt,
        totalMints: saleRounds.totalMints,
        uniqueBuyers: saleRounds.uniqueBuyers,
        includeInPopularity: saleRounds.includeInPopularity,
      })
      .from(saleRounds)
      .where(eq(saleRounds.artistId, artistId))
      .orderBy(desc(saleRounds.startAt));

    // The sealed website/1 adapter verifies the original timeline digest.
    // Live pages use the same duration and participant test as round detail.
    for (const r of allRounds)
      if (scope.added.has(r.slug)) r.includeInPopularity = true;
    const frozen = isHistoryShadow(env.DB);
    const participants = new Map<string, string[]>();
    if (!frozen) {
      const pairs = await env.DB.prepare(
        `SELECT DISTINCT x.round_slug, c.member_id
        FROM sale_round_collections x JOIN collections c ON c.slug=x.collection_slug
        WHERE c.artist_id=? AND c.member_id IS NOT NULL`,
      )
        .bind(artistId)
        .all<{ round_slug: string; member_id: string }>();
      for (const { round_slug, member_id } of pairs.results) {
        const group = participants.get(round_slug) ?? [];
        group.push(member_id);
        participants.set(round_slug, group);
      }
    }
    const MS_PER_DAY = 86_400_000;
    const eventsWithRounds = eventList.map((ev) => {
      if (!frozen) {
        const event = { ...ev, members: ev.memberIds };
        const nearbyRounds = allRounds
          .flatMap((r) => {
            const [match] = correlateEventsForMemberRound(
              r.startAt,
              artistId,
              participants.get(r.slug) ?? [],
              [event],
            );
            return match ? [{ r, distance: Math.abs(match.dayOffset) }] : [];
          })
          .sort(
            (a, b) =>
              a.distance - b.distance || a.r.slug.localeCompare(b.r.slug),
          )
          .map((x) => x.r);
        return { ...ev, nearbyRounds };
      }
      const evMs = Date.parse(ev.eventDate + "T00:00:00Z");
      const nearbyRounds = allRounds
        .filter((r) => {
          const rMs = Date.parse(r.startAt.slice(0, 10) + "T00:00:00Z");
          const diffDays = (rMs - evMs) / MS_PER_DAY;
          return diffDays >= -10 && diffDays <= 18;
        })
        .slice(0, 4);
      return {
        ...ev,
        nearbyRounds,
      };
    });

    return {
      artist: artist ?? null,
      members: memberList,
      events: eventsWithRounds,
    };
  });

interface RawSpinCollectionRow {
  slug: string;
  collection_id: string;
  artist_id: string;
  member_id: string | null;
  raw_member_name: string;
  season: string;
  objekt_class: string;
  collection_no: string;
  on_offline: string;
  total_mints: number;
  spun_count: number;
  front_image_url: string | null;
  apollo_total_copies: number | null;
  apollo_median_price_usd: number | null;
  apollo_listing_count: number | null;
}

export const getSpinAnalytics = createServerFn({ method: "GET" })
  .validator((input?: { artist?: string; season?: string }) => ({
    artist: normalizeArtist(input?.artist),
    season: input?.season && input.season.trim() ? input.season.trim() : "all",
  }))
  .handler(async ({ data }) => {
    const { artist: artistId, season: seasonFilter } = data;
    const db = createDb(env.DB);

    const [artist] = await db
      .select()
      .from(artists)
      .where(eq(artists.id, artistId))
      .limit(1);

    const memberList = await db
      .select()
      .from(members)
      .where(eq(members.artistId, artistId))
      .orderBy(asc(members.memberOrder));

    let rawCols: RawSpinCollectionRow[] = [];
    try {
      const res = await env.DB.prepare(
        `SELECT
           c.slug,
           c.collection_id,
           c.artist_id,
           c.member_id,
           c.raw_member_name,
           c.season,
           c.objekt_class,
           c.collection_no,
           c.on_offline,
           c.total_mints,
           c.spun_count,
           c.front_image_url,
           acc.total_copies AS apollo_total_copies,
           acc.median_price_usd AS apollo_median_price_usd,
           acc.listing_count AS apollo_listing_count
         FROM collections c
         LEFT JOIN apollo_collection_cache acc
           ON acc.apollo_slug = lower(c.season) || '-' || replace(lower(c.raw_member_name), ' ', '') || '-' || lower(c.collection_no)
         WHERE c.artist_id = ?`,
      )
        .bind(artistId)
        .all<RawSpinCollectionRow>();
      rawCols = res.results ?? [];
    } catch {
      const res = await env.DB.prepare(
        `SELECT
           c.slug,
           c.collection_id,
           c.artist_id,
           c.member_id,
           c.raw_member_name,
           c.season,
           c.objekt_class,
           c.collection_no,
           c.on_offline,
           c.total_mints,
           c.spun_count,
           c.front_image_url,
           NULL AS apollo_total_copies,
           NULL AS apollo_median_price_usd,
           NULL AS apollo_listing_count
         FROM collections c
         WHERE c.artist_id = ?`,
      )
        .bind(artistId)
        .all<RawSpinCollectionRow>();
      rawCols = res.results ?? [];
    }

    const availableSeasons = Array.from(
      new Set(rawCols.map((c) => c.season).filter(Boolean)),
    ).sort((a, b) => compareSeasonsDesc(a, b));

    const spinInputs: SpinCollectionInput[] = rawCols.map((c) => ({
      slug: c.slug,
      collectionId: c.collection_id,
      artistId: c.artist_id,
      memberId: c.member_id,
      rawMemberName: c.raw_member_name,
      season: c.season,
      objektClass: c.objekt_class,
      collectionNo: c.collection_no,
      onOffline: c.on_offline,
      totalMints: Number(c.total_mints ?? 0),
      spunCount: Number(c.spun_count ?? 0),
      frontImageUrl: c.front_image_url ?? null,
      apolloTotalCopies:
        c.apollo_total_copies !== null && c.apollo_total_copies !== undefined
          ? Number(c.apollo_total_copies)
          : null,
      apolloMedianPriceUsd:
        c.apollo_median_price_usd !== null &&
        c.apollo_median_price_usd !== undefined
          ? Number(c.apollo_median_price_usd)
          : null,
      apolloListingCount:
        c.apollo_listing_count !== null && c.apollo_listing_count !== undefined
          ? Number(c.apollo_listing_count)
          : null,
    }));

    const memberInfos: SpinMemberInfo[] = memberList.map((m) => ({
      id: m.id,
      code: m.code,
      memberOrder: m.memberOrder,
      name: m.name,
      fullName: m.fullName,
      hexColor: m.hexColor,
    }));

    // The outcome sample has its own time range. The sealed website/1
    // adapter has fixed historical counts and does not use live membership.
    const [outcomeRow] = await db
      .select()
      .from(spinOutcomeStats)
      .where(eq(spinOutcomeStats.artistId, artistId))
      .limit(1)
      .catch(() => []);

    const frozenSpins = isHistoryShadow(env.DB);
    const coverage = outcomeRow && !frozenSpins
      ? await env.DB.prepare("SELECT outcomes,wallets FROM spin_wallet_coverage WHERE artist_id=?")
          .bind(artistId)
          .first<{ outcomes: number; wallets: number }>()
          .catch(() => null)
      : null;
    const pairedSummary: PairedSpinOutcomeSummary | null =
      outcomeRow && outcomeRow.totalPairedSpins > 0
        ? {
            totalPairedSpins: Number(outcomeRow.totalPairedSpins),
            blankCount: Number(outcomeRow.blankCount),
            fcoCount: Number(outcomeRow.fcoCount),
            scoCount: Number(outcomeRow.scoCount),
            premierCount: Number(outcomeRow.premierCount),
            otherCount: Number(outcomeRow.otherCount),
            uniqueSpinners: Number(outcomeRow.uniqueSpinners),
            ...(!frozenSpins &&
            (coverage?.outcomes !== outcomeRow.totalPairedSpins ||
              coverage?.wallets !== outcomeRow.uniqueSpinners)
              ? { walletCountIsLowerBound: true }
              : {}),
            sampleStartAt: outcomeRow.sampleStartAt ?? null,
            sampleEndAt: outcomeRow.sampleEndAt ?? null,
          }
        : null;

    const memberOutcomeRows = await db
      .select()
      .from(spinMemberOutcomeStats)
      .where(eq(spinMemberOutcomeStats.artistId, artistId))
      .catch(() => []);

    const pairedMemberOutcomes: PairedMemberSpinOutcome[] =
      memberOutcomeRows.map((r) => ({
        memberId: r.memberId,
        pairedSentCount: Number(r.pairedSentCount),
        pairedPulledCount: Number(r.pairedPulledCount),
        pairedBlankFromCount: Number(r.pairedBlankFromCount),
        pairedRarePulledCount: Number(r.pairedRarePulledCount),
      }));

    const notableSpins = await db
      .select()
      .from(recentNotableSpins)
      .where(eq(recentNotableSpins.artistId, artistId))
      .orderBy(desc(recentNotableSpins.spunAt))
      .limit(40)
      .catch(() => []);

    const analytics = computeSpinAnalytics({
      artistId,
      members: memberInfos,
      collections: spinInputs,
      seasonFilter,
      pairedSummary,
      pairedMemberOutcomes,
    });

    return {
      artist: artist ?? null,
      seasonFilter,
      availableSeasons,
      analytics,
      notableSpins,
    };
  });

export const getSeasonalLeaderboardCutoffs = createServerFn({ method: "GET" })
  .validator((artistId?: string) => normalizeArtist(artistId))
  .handler(async ({ data: artistId }) => {
    const db = createDb(env.DB);

    const [artist] = await db
      .select()
      .from(artists)
      .where(eq(artists.id, artistId))
      .limit(1);

    const memberList = await db
      .select()
      .from(members)
      .where(eq(members.artistId, artistId))
      .orderBy(asc(members.memberOrder));

    const cutoffRows = await db
      .select()
      .from(seasonalLeaderboardCutoffs)
      .where(eq(seasonalLeaderboardCutoffs.artistId, artistId))
      .orderBy(
        asc(seasonalLeaderboardCutoffs.seasonOrder),
        asc(seasonalLeaderboardCutoffs.memberId),
      )
      .catch(() => []);

    const syncRows = await db
      .select()
      .from(syncState)
      .catch(() => []);

    const seasonAcc = new Map<
      string,
      {
        season: string;
        seasonOrder: number;
        seasonStartAt: string;
        seasonEndAt: string;
        memberCount: number;
        objTop10Sum: number;
        gridTop10Sum: number;
        maxObjektTop10: number;
        maxGridTop10: number;
        totalEligibleObjekts: number;
        totalGridsCompleted: number;
      }
    >();

    for (const r of cutoffRows) {
      let s = seasonAcc.get(r.season);
      if (!s) {
        s = {
          season: r.season,
          seasonOrder: r.seasonOrder,
          seasonStartAt: r.seasonStartAt,
          seasonEndAt: r.seasonEndAt,
          memberCount: 0,
          objTop10Sum: 0,
          gridTop10Sum: 0,
          maxObjektTop10: 0,
          maxGridTop10: 0,
          totalEligibleObjekts: 0,
          totalGridsCompleted: 0,
        };
        seasonAcc.set(r.season, s);
      }
      s.memberCount += 1;
      s.objTop10Sum += r.objektTop10;
      s.gridTop10Sum += r.gridTop10;
      if (r.objektTop10 > s.maxObjektTop10) s.maxObjektTop10 = r.objektTop10;
      if (r.gridTop10 > s.maxGridTop10) s.maxGridTop10 = r.gridTop10;
      s.totalEligibleObjekts += r.objektTotalEligible;
      s.totalGridsCompleted += r.gridTotalCompleted;
      if (r.seasonStartAt < s.seasonStartAt) s.seasonStartAt = r.seasonStartAt;
      if (r.seasonEndAt > s.seasonEndAt) s.seasonEndAt = r.seasonEndAt;
    }

    const seasons = Array.from(seasonAcc.values())
      .sort((a, b) => a.seasonOrder - b.seasonOrder)
      .map((s) => ({
        season: s.season,
        seasonOrder: s.seasonOrder,
        seasonStartAt: s.seasonStartAt,
        seasonEndAt: s.seasonEndAt,
        memberCount: s.memberCount,
        avgObjektTop10:
          s.memberCount > 0 ? Math.round(s.objTop10Sum / s.memberCount) : 0,
        avgGridTop10:
          s.memberCount > 0 ? Math.round(s.gridTop10Sum / s.memberCount) : 0,
        maxObjektTop10: s.maxObjektTop10,
        maxGridTop10: s.maxGridTop10,
        totalEligibleObjekts: s.totalEligibleObjekts,
        totalGridsCompleted: s.totalGridsCompleted,
      }));

    return {
      artist: artist ?? null,
      members: memberList.map((m) => ({
        id: m.id,
        code: m.code,
        memberOrder: m.memberOrder,
        name: m.name,
        fullName: m.fullName,
        hexColor: m.hexColor,
      })),
      seasons,
      rows: cutoffRows,
      syncState: syncRows,
    };
  });
