import { createServerFn } from "@tanstack/react-start";
import { asc, desc, eq, inArray } from "drizzle-orm";
import { env } from "cloudflare:workers";
import {
  artists,
  createDb,
  gravities,
  gravityAllTimeVoters,
  gravityMemberStats,
  gravityPollCandidates,
  gravityPollTimeline,
  gravityPollTopVoters,
  gravityPollTopVotes,
  gravityPolls,
  memberAllTimeStats,
  members,
  saleRoundMemberStats,
  saleRounds,
  syncState,
} from "@objekt-stats/db";
import {
  computeMemberGravityCorrelation,
  type GravityCorrelationSummary,
} from "@objekt-stats/stats";

export type GravityArtistSlug = "triples" | "artms";

// Legacy snapshots could mark mismatched polls final and break ties by
// candidate ID. Validate those rows at read time without rewriting the backup.
async function checkPolls(
  rows: Array<typeof gravityPolls.$inferSelect>,
  artistId: string,
) {
  const checks = await env.DB.prepare(
    `SELECT p.cosmo_poll_id id,g.state,
    sum(c.como_rank=1) como,sum(c.voter_rank=1) supporters,sum(c.como_amount) amount,
    max(CASE WHEN c.como_rank=1 THEN c.candidate_id END) leader,
    max(CASE WHEN c.voter_rank=1 THEN c.candidate_id END) popular
    FROM gravity_polls p LEFT JOIN gravity_coverage g ON g.poll_id=p.cosmo_poll_id
    LEFT JOIN gravity_poll_candidates c USING(cosmo_poll_id)
    WHERE p.artist_id=? GROUP BY p.cosmo_poll_id`,
  )
    .bind(artistId)
    .all<{
      id: number;
      state: string | null;
      como: number;
      supporters: number;
      amount: number;
      leader: number;
      popular: number;
    }>();
  const byId = new Map(checks.results.map((r) => [r.id, r]));
  for (const p of rows) {
    const r = byId.get(p.cosmoPollId);
    p.finalized =
      !!r &&
      p.finalized &&
      (p.chain !== "base" || r.state === "complete") &&
      p.totalComo > 0 &&
      p.totalComo === p.officialTotalComo &&
      p.revealedComo === p.totalComo &&
      p.totalVotes === p.revealedVotes &&
      p.totalComo === r.amount;
    p.comoWinnerCandidateId = p.finalized && r?.como === 1 ? r.leader : null;
    p.voterWinnerCandidateId =
      p.finalized && r?.supporters === 1 ? r.popular : null;
    p.flippedByWhales =
      p.comoWinnerCandidateId !== null &&
      p.voterWinnerCandidateId !== null &&
      p.comoWinnerCandidateId !== p.voterWinnerCandidateId;
    if (p.comoWinnerCandidateId === null) p.decisiveTopVoters = null;
  }
}

function normalizeArtist(input?: string): GravityArtistSlug {
  return input?.toLowerCase() === "artms" ? "artms" : "triples";
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export interface GravityArchiveItem {
  cosmoId: number;
  artistId: string;
  title: string;
  description: string | null;
  bannerImageUrl: string | null;
  gravityType: string;
  pollType: string;
  chain: string;
  startAt: string;
  endAt: string;
  status: "live" | "upcoming" | "counting" | "ended";
  pollCount: number;
  totalComo: number;
  totalVotes: number;
  uniqueVoters: number;
  top10SharePct: number;
  avgGini: number;
  avgLastHourPct: number;
  flippedPollsCount: number;
  winnerSummary: string | null;
  decisiveTopVoters: number | null;
  winningMarginPct: number | null;
}

export interface WhaleFlipSpotlight {
  gravityId: number;
  cosmoPollId: number;
  gravityTitle: string;
  pollTitle: string;
  chain: string;
  startAt: string;
  totalComo: number;
  uniqueVoters: number;
  comoWinnerTitle: string;
  comoWinnerComo: number;
  comoWinnerVoters: number;
  voterWinnerTitle: string;
  voterWinnerComo: number;
  voterWinnerVoters: number;
  winningMarginPct: number;
  decisiveTopVoters: number | null;
  top10VoterSharePct: number;
}

export interface ClosestRaceItem {
  gravityId: number;
  cosmoPollId: number;
  gravityTitle: string;
  pollTitle: string;
  chain: string;
  startAt: string;
  totalComo: number;
  uniqueVoters: number;
  winnerTitle: string;
  runnerUpTitle: string;
  winningMarginComo: number;
  winningMarginPct: number;
  decisiveTopVoters: number | null;
}

export interface AllTimeGravityVoterItem {
  rank: number;
  wallet: string;
  nickname: string | null;
  totalComo: number;
  totalVotes: number;
  pollsParticipated: number;
  gravitiesParticipated: number;
  winningPollCount: number;
  revealedPollCount: number;
  winRatePct: number | null;
  maxSinglePollComo: number;
  maxSinglePollId: number | null;
  maxSinglePollGravityId: number | null;
  maxSinglePollTitle: string | null;
  chains: string;
  firstVoteAt: string;
  lastVoteAt: string;
}

export interface MemberGravityVsObjektRow {
  memberId: string;
  code: string;
  name: string;
  hexColor: string;
  soloPollsAppeared: number;
  soloPollsWon: number;
  soloTotalComo: number;
  soloAvgSharePct: number;
  gravityRelativeIndex: number;
  gravityComoRank: number;
  gravityRelativeRank: number;
  allPollsAppeared: number;
  allTotalComo: number;
  soloUniqueVoters: number;
  topPollId: number | null;
  topPollGravityId: number | null;
  topPollTitle: string | null;
  topPollComo: number;
  objektRelativeIndex: number;
  objektRank: number;
  objektUniqueBuyers: number;
  indexDelta: number; // gravityRelativeIndex - objektRelativeIndex
}

export const getGravityOverview = createServerFn({ method: "GET" })
  .validator((input: { artist?: string }) => ({
    artist: normalizeArtist(input?.artist),
  }))
  .handler(async ({ data }) => {
    const db = createDb(env.DB);
    const artistId = data.artist;
    const nowMs = Date.now();
    const serverNowIso = new Date(nowMs).toISOString();

    const [artist] = await db
      .select()
      .from(artists)
      .where(eq(artists.id, artistId))
      .limit(1);

    // Gracefully handle empty/unmigrated state
    let gravityRows: Array<typeof gravities.$inferSelect> = [];
    let pollRows: Array<typeof gravityPolls.$inferSelect> = [];
    let topVoterRows: Array<typeof gravityAllTimeVoters.$inferSelect> = [];
    let memberStatRows: Array<typeof gravityMemberStats.$inferSelect> = [];
    let gravitySyncRow: typeof syncState.$inferSelect | undefined;
    let uniqueVotersAllTime = 0;

    try {
      const [gRes, pRes, vRes, mRes, syncRes] = await Promise.all([
        db
          .select()
          .from(gravities)
          .where(eq(gravities.artistId, artistId))
          .orderBy(desc(gravities.startAt), desc(gravities.cosmoId)),
        db
          .select()
          .from(gravityPolls)
          .where(eq(gravityPolls.artistId, artistId))
          .orderBy(desc(gravityPolls.startAt)),
        db
          .select()
          .from(gravityAllTimeVoters)
          .where(eq(gravityAllTimeVoters.artistId, artistId))
          .orderBy(asc(gravityAllTimeVoters.rank))
          .limit(100),
        db
          .select()
          .from(gravityMemberStats)
          .where(eq(gravityMemberStats.artistId, artistId))
          .orderBy(asc(gravityMemberStats.comoRank)),
        db
          .select()
          .from(syncState)
          .where(
            inArray(syncState.chain, [
              "base_gravity_capture",
              "abstract_gravity",
              `gravity_voters_${artistId}`,
            ]),
          ),
      ]);
      gravityRows = gRes;
      pollRows = pRes;
      topVoterRows = vRes;
      memberStatRows = mRes;
      gravitySyncRow =
        syncRes.find((s) => s.chain === "base_gravity_capture") ??
        syncRes.find((s) => s.chain === "abstract_gravity");
      const voterCountRow = syncRes.find((s) => s.chain === `gravity_voters_${artistId}`);
      uniqueVotersAllTime =
        voterCountRow?.totalTokensIndexed ??
        pollRows.reduce((mx, p) => Math.max(mx, p.uniqueVoters), 0);
    } catch {
      // Migration 0016 not yet applied
    }

    await checkPolls(pollRows, artistId);
    const pollById = new Map(pollRows.map((p) => [p.cosmoPollId, p] as const));
    const gravityById = new Map(gravityRows.map((g) => [g.cosmoId, g] as const));
    const pollsByGravity = new Map<number, Array<typeof gravityPolls.$inferSelect>>();
    for (const p of pollRows) {
      const arr = pollsByGravity.get(p.gravityId) ?? [];
      arr.push(p);
      pollsByGravity.set(p.gravityId, arr);
    }

    // Load candidates ONLY for spotlight polls (flipped polls + top 12 closest races)
    const flippedPolls = pollRows
      .filter((p) => p.flippedByWhales && p.totalComo > 0)
      .sort((a, b) => b.totalComo - a.totalComo);
    const closestPolls = pollRows
      .filter((p) => p.finalized && p.comoWinnerCandidateId !== null && p.revealedComo >= 2_500 && p.winningMarginPct > 0)
      .sort((a, b) => a.winningMarginPct - b.winningMarginPct || b.totalComo - a.totalComo)
      .slice(0, 12);

    const spotlightPollIds = Array.from(
      new Set([
        ...flippedPolls.map((p) => p.cosmoPollId),
        ...closestPolls.map((p) => p.cosmoPollId),
      ]),
    );

    const spotlightCandsByPoll = new Map<
      number,
      Array<typeof gravityPollCandidates.$inferSelect>
    >();
    if (spotlightPollIds.length > 0) {
      for (let i = 0; i < spotlightPollIds.length; i += 60) {
        const slice = spotlightPollIds.slice(i, i + 60);
        const rows = await db
          .select()
          .from(gravityPollCandidates)
          .where(inArray(gravityPollCandidates.cosmoPollId, slice));
        for (const c of rows) {
          const arr = spotlightCandsByPoll.get(c.cosmoPollId) ?? [];
          arr.push(c);
          spotlightCandsByPoll.set(c.cosmoPollId, arr);
        }
      }
    }

    const whaleFlips: WhaleFlipSpotlight[] = flippedPolls.slice(0, 20).map((p) => {
      const cands = spotlightCandsByPoll.get(p.cosmoPollId) ?? [];
      const comoWin = cands.find((c) => c.candidateId === p.comoWinnerCandidateId);
      const voterWin = cands.find((c) => c.candidateId === p.voterWinnerCandidateId);
      const g = gravityById.get(p.gravityId);
      return {
        gravityId: p.gravityId,
        cosmoPollId: p.cosmoPollId,
        gravityTitle: g?.title ?? p.title,
        pollTitle: p.title,
        chain: p.chain,
        startAt: p.startAt,
        totalComo: p.totalComo,
        uniqueVoters: p.uniqueVoters,
        comoWinnerTitle: comoWin?.title ?? `Candidate #${(p.comoWinnerCandidateId ?? 0) + 1}`,
        comoWinnerComo: comoWin?.comoAmount ?? 0,
        comoWinnerVoters: comoWin?.uniqueVoters ?? 0,
        voterWinnerTitle: voterWin?.title ?? `Candidate #${(p.voterWinnerCandidateId ?? 0) + 1}`,
        voterWinnerComo: voterWin?.comoAmount ?? 0,
        voterWinnerVoters: voterWin?.uniqueVoters ?? 0,
        winningMarginPct: p.winningMarginPct,
        decisiveTopVoters: p.decisiveTopVoters,
        top10VoterSharePct: p.top10VoterSharePct,
      };
    });

    const closestRaces: ClosestRaceItem[] = closestPolls.slice(0, 10).map((p) => {
      const cands = [...(spotlightCandsByPoll.get(p.cosmoPollId) ?? [])].sort(
        (a, b) => a.comoRank - b.comoRank || b.comoAmount - a.comoAmount,
      );
      const g = gravityById.get(p.gravityId);
      return {
        gravityId: p.gravityId,
        cosmoPollId: p.cosmoPollId,
        gravityTitle: g?.title ?? p.title,
        pollTitle: p.title,
        chain: p.chain,
        startAt: p.startAt,
        totalComo: p.totalComo,
        uniqueVoters: p.uniqueVoters,
        winnerTitle: cands[0]?.title ?? "Winner",
        runnerUpTitle: cands[1]?.title ?? "Runner-up",
        winningMarginComo: p.winningMarginComo,
        winningMarginPct: p.winningMarginPct,
        decisiveTopVoters: p.decisiveTopVoters,
      };
    });

    // Build enriched Gravity Archive items
    const archive: GravityArchiveItem[] = gravityRows.map((g) => {
      const gPolls = pollsByGravity.get(g.cosmoId) ?? [];
      const activePolls = gPolls.filter((p) => p.totalComo > 0);
      const avgGini =
        activePolls.length > 0
          ? round2(
              (activePolls.reduce((s, p) => s + p.giniCoefficient, 0) /
                activePolls.length) *
                100,
            ) / 100
          : 0;
      const avgLastHourPct =
        activePolls.length > 0
          ? round2(
              activePolls.reduce((s, p) => s + p.lastHourComoPct, 0) /
                activePolls.length,
            )
          : 0;

      const sMs = Date.parse(g.startAt);
      const eMs = Date.parse(g.endAt);
      let status: GravityArchiveItem["status"] = "ended";
      if (!Number.isNaN(sMs) && sMs > nowMs) {
        status = "upcoming";
      } else if (!Number.isNaN(eMs) && eMs > nowMs) {
        const latestPollEnd = gPolls.reduce(
          (mx, p) => Math.max(mx, Date.parse(p.endAt) || 0),
          0,
        );
        status = latestPollEnd > 0 && nowMs > latestPollEnd ? "counting" : "live";
      }

      const mainPoll = activePolls.sort((a, b) => b.totalComo - a.totalComo)[0];

      return {
        cosmoId: g.cosmoId,
        artistId: g.artistId,
        title: g.title,
        description: g.description,
        bannerImageUrl: g.bannerImageUrl,
        gravityType: g.gravityType,
        pollType: g.pollType,
        chain: g.chain,
        startAt: g.startAt,
        endAt: g.endAt,
        status,
        pollCount: g.pollCount || gPolls.length,
        totalComo: g.totalComo,
        totalVotes: g.totalVotes,
        uniqueVoters: g.uniqueVoters,
        top10SharePct: g.top10SharePct,
        avgGini,
        avgLastHourPct,
        flippedPollsCount: gPolls.filter(p => p.flippedByWhales).length,
        winnerSummary: !gPolls.length || gPolls.some(p => !p.finalized)
          ? (status === "ended" ? "Partial coverage" : null)
          : gPolls.some(p => p.comoWinnerCandidateId === null) ? "COMO tie" : g.winnerSummary ?? "Reconciled",
        decisiveTopVoters: mainPoll?.decisiveTopVoters ?? null,
        winningMarginPct:
          mainPoll && mainPoll.revealedComo > 0 ? mainPoll.winningMarginPct : null,
      };
    });

    const activeOrUpcoming = archive.filter((g) => g.status !== "ended");

    // Macro KPIs
    let totalComo = 0;
    let polygonComo = 0;
    let abstractComo = 0, baseComo = 0;
    let totalVotes = 0;
    let revealedPollsCount = 0;
    let flippedPollsCount = 0;
    let top10Sum = 0;
    let giniSum = 0;
    let snipeSum = 0;
    let votedPollsCount = 0;

    for (const p of pollRows) {
      totalComo += p.totalComo;
      totalVotes += p.totalVotes;
      if (p.chain === "polygon") polygonComo += p.totalComo;
      else if (p.chain === "base") baseComo += p.totalComo;
      else if (p.chain === "abstract") abstractComo += p.totalComo;
      if (p.finalized && p.comoWinnerCandidateId !== null && p.voterWinnerCandidateId !== null) revealedPollsCount++;
      if (p.flippedByWhales) flippedPollsCount++;
      if (p.totalComo > 0 && p.uniqueVoters >= 5) {
        votedPollsCount++;
        top10Sum += p.top10VoterSharePct;
        giniSum += p.giniCoefficient;
        snipeSum += p.lastHourComoPct;
      }
    }

    const macro = {
      totalGravities: gravityRows.length,
      totalPolls: pollRows.length,
      totalComo,
      polygonComo,
      abstractComo, baseComo,
      partial: pollRows.filter(p => !p.finalized).length,
      totalVotes,
      uniqueVotersAllTime,
      avgTop10SharePct:
        votedPollsCount > 0 ? round2(top10Sum / votedPollsCount) : 0,
      avgGini:
        votedPollsCount > 0 ? Math.round((giniSum / votedPollsCount) * 1000) / 1000 : 0,
      avgLastHourSnipePct:
        votedPollsCount > 0 ? round2(snipeSum / votedPollsCount) : 0,
      revealedPollsCount,
      flippedPollsCount,
      flipRatePct:
        revealedPollsCount > 0
          ? round2((flippedPollsCount / revealedPollsCount) * 100)
          : 0,
    };

    // Chronological COMO burn timeline (for the Macro Economy chart)
    const burnTimeline = [...archive]
      .filter((g) => g.totalComo > 0)
      .sort((a, b) => a.startAt.localeCompare(b.startAt))
      .map((g) => ({
        cosmoId: g.cosmoId,
        title: g.title,
        startAt: g.startAt,
        chain: g.chain,
        gravityType: g.gravityType,
        totalComo: g.totalComo,
        uniqueVoters: g.uniqueVoters,
        top10SharePct: g.top10SharePct,
        flipped: g.flippedPollsCount > 0,
      }));

    const biggestGravities = [...archive]
      .filter((g) => g.totalComo > 0)
      .sort((a, b) => b.totalComo - a.totalComo)
      .slice(0, 12);

    // Enrich top all-time voters with max-poll title & gravityId
    const topAllTimeVoters: AllTimeGravityVoterItem[] = topVoterRows.map((v) => {
      const maxPoll = v.maxSinglePollId ? pollById.get(v.maxSinglePollId) : undefined;
      const maxGrav = maxPoll ? gravityById.get(maxPoll.gravityId) : undefined;
      return {
        rank: v.rank,
        wallet: v.wallet,
        nickname: v.nickname,
        totalComo: v.totalComo,
        totalVotes: v.totalVotes,
        pollsParticipated: v.pollsParticipated,
        gravitiesParticipated: v.gravitiesParticipated,
        winningPollCount: v.winningPollCount,
        revealedPollCount: v.revealedPollCount,
        winRatePct:
          v.revealedPollCount > 0
            ? round2((v.winningPollCount / v.revealedPollCount) * 100)
            : null,
        maxSinglePollComo: v.maxSinglePollComo,
        maxSinglePollId: v.maxSinglePollId,
        maxSinglePollGravityId: maxPoll?.gravityId ?? null,
        maxSinglePollTitle: maxGrav?.title ?? maxPoll?.title ?? null,
        chains: v.chains,
        firstVoteAt: v.firstVoteAt,
        lastVoteAt: v.lastVoteAt,
      };
    });

    // Member Gravity Backing vs. Objekt Sales Correlation
    const [artistMembers, popRoundRows, allTimeMemberRows] = await Promise.all([
      db
        .select()
        .from(members)
        .where(eq(members.artistId, artistId))
        .orderBy(asc(members.memberOrder)),
      db
        .select({ slug: saleRounds.slug })
        .from(saleRounds)
        .where(eq(saleRounds.artistId, artistId)),
      db
        .select()
        .from(memberAllTimeStats)
        .where(eq(memberAllTimeStats.artistId, artistId)),
    ]);

    const popRoundSlugs = popRoundRows.map((r) => r.slug);
    const objektIndexAcc = new Map<string, { sum: number; count: number }>();
    if (popRoundSlugs.length > 0) {
      // Load popularity-eligible round stats to compute each member's average Objekt Relative Share Index
      const roundStats = await env.DB.prepare(
        `SELECT s.member_id, AVG(s.relative_index) AS avg_rel, COUNT(*) AS cnt
         FROM sale_round_member_stats s
         INNER JOIN sale_rounds r ON r.slug = s.round_slug
         WHERE r.artist_id = ? AND r.include_in_popularity = 1 AND r.sale_mechanic != 'reward'
         GROUP BY s.member_id`,
      )
        .bind(artistId)
        .all<{ member_id: string; avg_rel: number; cnt: number }>();
      for (const r of roundStats.results ?? []) {
        objektIndexAcc.set(r.member_id, {
          sum: Number(r.avg_rel ?? 0),
          count: Number(r.cnt ?? 0),
        });
      }
    }

    const allTimeBuyersByMember = new Map(
      allTimeMemberRows.map((r) => [r.memberId, r.uniquePaidBuyers] as const),
    );
    const gStatByMember = new Map(
      memberStatRows.map((r) => [r.memberId, r] as const),
    );

    const sortedByObjekt = [...artistMembers].sort(
      (a, b) =>
        (objektIndexAcc.get(b.id)?.sum ?? 0) - (objektIndexAcc.get(a.id)?.sum ?? 0),
    );
    const objektRankByMember = new Map<string, number>();
    sortedByObjekt.forEach((m, i) => objektRankByMember.set(m.id, i + 1));

    const memberComparison: MemberGravityVsObjektRow[] = artistMembers.map((m) => {
      const gs = gStatByMember.get(m.id);
      const objRel = round2(objektIndexAcc.get(m.id)?.sum ?? 0);
      const gravRel = round2(gs?.soloAvgRelativeIndex ?? 0);
      const topPoll = gs?.topPollId ? pollById.get(gs.topPollId) : undefined;
      return {
        memberId: m.id,
        code: m.code,
        name: m.name,
        hexColor: m.hexColor,
        soloPollsAppeared: gs?.soloPollsAppeared ?? 0,
        soloPollsWon: gs?.soloPollsWon ?? 0,
        soloTotalComo: gs?.soloTotalComo ?? 0,
        soloAvgSharePct: gs?.soloAvgSharePct ?? 0,
        gravityRelativeIndex: gravRel,
        gravityComoRank: gs?.comoRank ?? artistMembers.length,
        gravityRelativeRank: gs?.relativeRank ?? artistMembers.length,
        allPollsAppeared: gs?.allPollsAppeared ?? 0,
        allTotalComo: gs?.allTotalComo ?? 0,
        soloUniqueVoters: gs?.soloUniqueVoters ?? 0,
        topPollId: gs?.topPollId ?? null,
        topPollGravityId: topPoll?.gravityId ?? null,
        topPollTitle: gs?.topPollTitle ?? null,
        topPollComo: gs?.topPollComo ?? 0,
        objektRelativeIndex: objRel,
        objektRank: objektRankByMember.get(m.id) ?? artistMembers.length,
        objektUniqueBuyers: allTimeBuyersByMember.get(m.id) ?? 0,
        indexDelta: round2(gravRel - objRel),
      };
    });

    const correlation: GravityCorrelationSummary = computeMemberGravityCorrelation(
      memberComparison
        .filter((m) => m.soloPollsAppeared > 0 && m.objektRelativeIndex > 0)
        .map((m) => ({
          memberId: m.memberId,
          gravityIndex: m.gravityRelativeIndex,
          objektIndex: m.objektRelativeIndex,
        })),
    );

    return {
      artist: artist ?? null,
      artistId,
      serverNowIso,
      activeOrUpcoming,
      archive,
      macro,
      burnTimeline,
      biggestGravities,
      whaleFlips,
      closestRaces,
      topAllTimeVoters,
      memberComparison,
      correlation,
      syncStatus: gravitySyncRow
        ? {
            chain: gravitySyncRow.chain === "base_gravity_capture" ? "Base" : "Abstract",
            capturedAt: gravitySyncRow.lastIndexedTimestamp,
            lastBlock: gravitySyncRow.lastIndexedBlock,
            updatedAt: gravitySyncRow.updatedAt,
          }
        : null,
    };
  });

export const getGravityDetail = createServerFn({ method: "GET" })
  .validator((input: { gravityId: number; pollId?: number }) => ({
    gravityId: Number(input.gravityId),
    pollId: input.pollId !== undefined ? Number(input.pollId) : undefined,
  }))
  .handler(async ({ data }) => {
    const db = createDb(env.DB);
    if (!Number.isInteger(data.gravityId) || data.gravityId <= 0) {
      return null;
    }

    const [gravity] = await db
      .select()
      .from(gravities)
      .where(eq(gravities.cosmoId, data.gravityId))
      .limit(1);
    if (!gravity) return null;

    const [artist, polls, artistMembers, siblingGravities] = await Promise.all([
      db
        .select()
        .from(artists)
        .where(eq(artists.id, gravity.artistId))
        .limit(1)
        .then((r) => r[0] ?? null),
      db
        .select()
        .from(gravityPolls)
        .where(eq(gravityPolls.gravityId, gravity.cosmoId))
        .orderBy(asc(gravityPolls.indexInGravity), asc(gravityPolls.cosmoPollId)),
      db
        .select()
        .from(members)
        .where(eq(members.artistId, gravity.artistId)),
      db
        .select({
          cosmoId: gravities.cosmoId,
          title: gravities.title,
          startAt: gravities.startAt,
        })
        .from(gravities)
        .where(eq(gravities.artistId, gravity.artistId))
        .orderBy(desc(gravities.startAt), desc(gravities.cosmoId)),
    ]);

    await checkPolls(polls,gravity.artistId);
    const selectedPoll =
      (data.pollId
        ? polls.find((p) => p.cosmoPollId === data.pollId)
        : undefined) ??
      polls[polls.length - 1] ??
      polls[0] ??
      null;

    if (!selectedPoll) {
      return {
        artist,
        gravity,
        polls,
        selectedPoll: null,
        candidates: [],
        timeline: [],
        topVoters: [],
        topVotes: [],
        prevGravity: null,
        nextGravity: null,
        serverNowIso: new Date().toISOString(),
      };
    }

    const [candRows, timelineRows, topVoterRows, topVoteRows] = await Promise.all([
      db
        .select()
        .from(gravityPollCandidates)
        .where(eq(gravityPollCandidates.cosmoPollId, selectedPoll.cosmoPollId))
        .orderBy(
          asc(gravityPollCandidates.comoRank),
          asc(gravityPollCandidates.candidateId),
        ),
      db
        .select()
        .from(gravityPollTimeline)
        .where(eq(gravityPollTimeline.cosmoPollId, selectedPoll.cosmoPollId))
        .orderBy(asc(gravityPollTimeline.bucketStartAt)),
      db
        .select()
        .from(gravityPollTopVoters)
        .where(eq(gravityPollTopVoters.cosmoPollId, selectedPoll.cosmoPollId))
        .orderBy(asc(gravityPollTopVoters.rank)),
      db
        .select()
        .from(gravityPollTopVotes)
        .where(eq(gravityPollTopVotes.cosmoPollId, selectedPoll.cosmoPollId))
        .orderBy(asc(gravityPollTopVotes.rank)),
    ]);

    const memberById = new Map(artistMembers.map((m) => [m.id, m] as const));

    const candidates = candRows.map((c) => {
      const linked = c.memberId ? memberById.get(c.memberId) : undefined;
      return {
        ...c,
        memberCode: linked?.code ?? null,
        memberName: linked?.name ?? null,
        memberColor: linked?.hexColor ?? null,
      };
    });

    const timeline = timelineRows.map((t) => ({
      bucketStartAt: t.bucketStartAt,
      bucketMinutes: t.bucketMinutes,
      voteCount: t.voteCount,
      comoAmount: t.comoAmount,
      uniqueVoters: t.uniqueVoters,
      candidateComo: t.candidateComoJson
        ? (JSON.parse(t.candidateComoJson) as Record<string, number>)
        : {},
    }));

    const topVoters = topVoterRows.map((tv) => ({
      ...tv,
      candidates: tv.candidatesJson
        ? (JSON.parse(tv.candidatesJson) as Array<{
            candidateId: number | null;
            como: number;
            votes: number;
          }>)
        : [],
    }));

    const curIdx = siblingGravities.findIndex((g) => g.cosmoId === gravity.cosmoId);
    const nextGravity = curIdx > 0 ? siblingGravities[curIdx - 1] ?? null : null;
    const prevGravity =
      curIdx >= 0 && curIdx + 1 < siblingGravities.length
        ? siblingGravities[curIdx + 1] ?? null
        : null;

    return {
      artist,
      gravity,
      polls,
      selectedPoll,
      candidates,
      timeline,
      topVoters,
      topVotes: topVoteRows,
      prevGravity,
      nextGravity,
      serverNowIso: new Date().toISOString(),
    };
  });
