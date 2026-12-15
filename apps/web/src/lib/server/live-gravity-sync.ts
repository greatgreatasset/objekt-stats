import { eq } from "drizzle-orm";
import {
  gravities,
  gravityPollCandidates,
  gravityPolls,
  members,
  syncState,
  type AppDatabase,
} from "@objekt-stats/db";
import {
  APOLLO_BASE_URL,
  GRAVITY_CONTRACTS,
  GRAVITY_TOPICS,
  computePollAnalytics,
  decodeAbstractRevealCalldata,
  decodeAbstractVotedLog,
  getArtistIdFromComoTokenId,
  getComoTokenId,
  matchCandidateMembers,
  parseApolloGravityDetailHtml,
  parseApolloGravityListHtml,
  resolveOnChainPollId,
  type CandidateDescriptorInput,
  type GravityMemberRef,
  type ParsedApolloGravityDetail,
  type RawGravityVoteInput,
} from "@objekt-stats/stats";

const APOLLO_HEADERS = {
  "user-agent": "objekt-stats/1.0 (+https://objektstats.com)",
  accept: "text/html,application/xhtml+xml",
};

const METADATA_IDLE_TTL_MS = 30 * 60_000; // 30 min when no active gravity
const METADATA_ACTIVE_TTL_MS = 5 * 60_000; // 5 min during active/counting gravity

interface RpcLog {
  blockNumber: string;
  transactionHash: string;
  logIndex: string;
  topics: string[];
  data: string;
  blockTimestamp?: string;
}

export interface LiveGravitySyncSummary {
  metadataRefreshed: number;
  votesAdded: number;
  revealsDecoded: number;
  pollsRecomputed: number;
  fromBlock: number;
  toBlock: number;
}

async function rpcCall<T>(
  rpcUrls: string | readonly string[],
  method: string,
  params: unknown[],
): Promise<T> {
  const urls = Array.isArray(rpcUrls) ? rpcUrls : [rpcUrls];
  let lastError: Error | null = null;
  for (const rpcUrl of urls) {
    try {
      const res = await fetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        lastError = new Error(`Gravity RPC HTTP ${res.status}`);
        continue;
      }
      const json = (await res.json()) as {
        result?: T;
        error?: { message?: string };
      };
      if (json.error) {
        lastError = new Error(
          `Gravity RPC error: ${json.error.message ?? "unknown"}`,
        );
        continue;
      }
      return json.result as T;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastError ?? new Error("Gravity RPC failed");
}

async function upsertApolloGravityMetadataToD1(
  rawD1: D1Database,
  detail: ParsedApolloGravityDetail,
  memberRefs: readonly GravityMemberRef[],
  nowIso: string,
): Promise<void> {
  const stmts: D1PreparedStatement[] = [];
  const tokenId = getComoTokenId(detail.artistId);

  stmts.push(
    rawD1
      .prepare(
        `INSERT INTO gravities
           (cosmo_id, artist_id, title, description, banner_image_url, gravity_type, poll_type, chain, start_at, end_at, poll_count, metadata_source, fetched_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'apollo', ?, ?)
         ON CONFLICT(cosmo_id) DO UPDATE SET
           title = excluded.title,
           description = COALESCE(excluded.description, gravities.description),
           banner_image_url = COALESCE(excluded.banner_image_url, gravities.banner_image_url),
           gravity_type = excluded.gravity_type,
           poll_type = excluded.poll_type,
           start_at = excluded.start_at,
           end_at = excluded.end_at,
           poll_count = MAX(gravities.poll_count, excluded.poll_count),
           fetched_at = excluded.fetched_at,
           updated_at = excluded.updated_at`,
      )
      .bind(
        detail.cosmoId,
        detail.artistId,
        detail.title,
        detail.description,
        detail.bannerImageUrl,
        detail.gravityType,
        detail.pollType,
        detail.chain,
        detail.startAt,
        detail.endAt,
        detail.polls.length,
        nowIso,
        nowIso,
      ),
  );

  for (const p of detail.polls) {
    const onChainPollId = resolveOnChainPollId({
      chain: detail.chain,
      gravityCosmoId: detail.cosmoId,
      pollCosmoId: p.cosmoPollId,
      pollIdOnChain: p.pollIdOnChain,
    });

    stmts.push(
      rawD1
        .prepare(
          `INSERT INTO gravity_polls
             (cosmo_poll_id, gravity_id, artist_id, chain, como_token_id, on_chain_poll_id, index_in_gravity, title, poll_type, image_url, start_at, end_at, reveal_at, finalized, official_total_como, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(cosmo_poll_id) DO UPDATE SET
             title = excluded.title,
             image_url = COALESCE(excluded.image_url, gravity_polls.image_url),
             start_at = excluded.start_at,
             end_at = excluded.end_at,
             reveal_at = COALESCE(excluded.reveal_at, gravity_polls.reveal_at),
             finalized = MAX(gravity_polls.finalized, excluded.finalized),
             official_total_como = COALESCE(excluded.official_total_como, gravity_polls.official_total_como),
             updated_at = excluded.updated_at`,
        )
        .bind(
          p.cosmoPollId,
          detail.cosmoId,
          detail.artistId,
          detail.chain,
          tokenId,
          onChainPollId,
          p.indexInGravity,
          p.title,
          p.pollType,
          p.imageUrl,
          p.startAt,
          p.endAt,
          p.revealAt,
          p.finalized ? 1 : 0,
          p.officialTotalComo,
          nowIso,
        ),
    );

    const officialByNorm = new Map(
      p.officialResults.map((r) => [r.choiceName.trim().toLowerCase(), r] as const),
    );

    for (const c of p.choices) {
      const m = matchCandidateMembers(
        c.title,
        c.cosmoChoiceId,
        detail.artistId,
        memberRefs,
        c.slotChoiceNames,
      );
      const off = officialByNorm.get(c.title.trim().toLowerCase());
      stmts.push(
        rawD1
          .prepare(
            `INSERT INTO gravity_poll_candidates
               (cosmo_poll_id, candidate_id, cosmo_choice_id, title, description, image_url, member_id, member_ids_json, official_como_used, official_rank)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(cosmo_poll_id, candidate_id) DO UPDATE SET
               cosmo_choice_id = COALESCE(excluded.cosmo_choice_id, gravity_poll_candidates.cosmo_choice_id),
               title = excluded.title,
               description = COALESCE(excluded.description, gravity_poll_candidates.description),
               image_url = COALESCE(excluded.image_url, gravity_poll_candidates.image_url),
               member_id = COALESCE(excluded.member_id, gravity_poll_candidates.member_id),
               member_ids_json = COALESCE(excluded.member_ids_json, gravity_poll_candidates.member_ids_json),
               official_como_used = COALESCE(excluded.official_como_used, gravity_poll_candidates.official_como_used),
               official_rank = COALESCE(excluded.official_rank, gravity_poll_candidates.official_rank)`,
          )
          .bind(
            p.cosmoPollId,
            c.candidateId,
            c.cosmoChoiceId,
            c.title,
            c.description,
            c.imageUrl,
            m.primaryMemberId,
            m.memberIds.length > 0 ? JSON.stringify(m.memberIds) : null,
            off?.comoUsed ?? null,
            off?.rank ?? null,
          ),
      );
    }
  }

  for (const n of detail.nicknames ?? []) {
    stmts.push(
      rawD1
        .prepare(
          `INSERT INTO gravity_wallet_nicknames (wallet, nickname, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(wallet) DO UPDATE SET nickname = excluded.nickname, updated_at = excluded.updated_at`,
        )
        .bind(n.wallet, n.nickname, nowIso),
    );
  }

  for (let i = 0; i < stmts.length; i += 60) {
    await rawD1.batch(stmts.slice(i, i + 60));
  }
}

async function refreshRecentGravityMetadataIfStale(
  db: AppDatabase,
  rawD1: D1Database,
  memberRefs: readonly GravityMemberRef[],
): Promise<number> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const recentRows = await db
    .select({
      cosmoId: gravities.cosmoId,
      endAt: gravities.endAt,
      fetchedAt: gravities.fetchedAt,
    })
    .from(gravities);

  let latestFetchedMs = 0;
  let hasActiveOrRecent = false;
  for (const r of recentRows) {
    const fMs = Date.parse(r.fetchedAt);
    if (!Number.isNaN(fMs) && fMs > latestFetchedMs) latestFetchedMs = fMs;
    const eMs = Date.parse(r.endAt);
    if (!Number.isNaN(eMs) && eMs >= nowMs - 6 * 3600_000) {
      hasActiveOrRecent = true;
    }
  }

  const ttlMs = hasActiveOrRecent ? METADATA_ACTIVE_TTL_MS : METADATA_IDLE_TTL_MS;
  if (recentRows.length > 0 && nowMs - latestFetchedMs < ttlMs) {
    return 0;
  }

  const listRes = await fetch(`${APOLLO_BASE_URL}/gravity`, {
    headers: APOLLO_HEADERS,
    signal: AbortSignal.timeout(5_000),
  }).catch(() => null);
  if (!listRes?.ok) return 0;
  const listHtml = await listRes.text();
  const items = parseApolloGravityListHtml(listHtml);

  const knownIds = new Set(recentRows.map((r) => r.cosmoId));
  // Sync brand-new gravities OR currently active/recently-ended gravities (cap at 4 per cron tick!)
  const targets = items
    .filter(
      (item) =>
        !knownIds.has(item.cosmoId) ||
        Date.parse(item.endAt) >= nowMs - 12 * 3600_000,
    )
    .slice(0, 4);

  let updated = 0;
  for (const item of targets) {
    const slug = item.artistId === "artms" ? "artms" : "tripleS";
    const dRes = await fetch(
      `${APOLLO_BASE_URL}/gravity/${slug}/${item.cosmoId}`,
      {
        headers: APOLLO_HEADERS,
        signal: AbortSignal.timeout(5_000),
      },
    ).catch(() => null);
    if (!dRes?.ok) continue;
    const detail = parseApolloGravityDetailHtml(await dRes.text(), item.cosmoId);
    if (!detail) continue;
    await upsertApolloGravityMetadataToD1(rawD1, detail, memberRefs, nowIso);
    updated++;
  }

  return updated;
}

async function recomputeLivePollInD1(
  db: AppDatabase,
  rawD1: D1Database,
  cosmoPollId: number,
  finalizedBlock: number | null,
): Promise<boolean> {
  const pollRow = (
    await db
      .select()
      .from(gravityPolls)
      .where(eq(gravityPolls.cosmoPollId, cosmoPollId))
      .limit(1)
  )[0];
  if (!pollRow) return false;

  const liveVoteRows = await rawD1
    .prepare(
      `SELECT tx_hash, log_index, block_number, voted_at, voter, como_amount, candidate_id
       FROM gravity_live_votes
       WHERE cosmo_poll_id = ?
       ORDER BY block_number ASC, log_index ASC`,
    )
    .bind(cosmoPollId)
    .all<{
      tx_hash: string;
      log_index: number;
      block_number: number;
      voted_at: string;
      voter: string;
      como_amount: number;
      candidate_id: number | null;
    }>();

  const votes: RawGravityVoteInput[] = (liveVoteRows.results ?? []).map((v) => ({
    txHash: v.tx_hash,
    logIndex: v.log_index,
    blockNumber: v.block_number,
    votedAt: v.voted_at,
    voter: v.voter,
    comoAmount: v.como_amount,
    candidateId: v.candidate_id,
  }));
  if (votes.length === 0) return false;

  const candRows = await db
    .select()
    .from(gravityPollCandidates)
    .where(eq(gravityPollCandidates.cosmoPollId, cosmoPollId));

  const candDescriptors: CandidateDescriptorInput[] = candRows.map((c) => ({
    candidateId: c.candidateId,
    cosmoChoiceId: c.cosmoChoiceId,
    title: c.title,
    description: c.description,
    imageUrl: c.imageUrl,
    memberId: c.memberId,
    memberIds: c.memberIdsJson ? (JSON.parse(c.memberIdsJson) as string[]) : [],
    officialComoUsed: c.officialComoUsed,
    officialRank: c.officialRank,
  }));

  // Fetch cached nicknames for the top voters in this poll
  const nickRes = await rawD1
    .prepare("SELECT wallet, nickname FROM gravity_wallet_nicknames")
    .all<{ wallet: string; nickname: string }>();
  const nicknames = new Map<string, string>();
  for (const r of nickRes.results ?? []) {
    nicknames.set(r.wallet.toLowerCase(), r.nickname);
  }

  const stats = computePollAnalytics({
    votes,
    candidates: candDescriptors,
    startAt: pollRow.startAt,
    endAt: pollRow.endAt,
    nicknames,
  });

  const nowIso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];

  stmts.push(
    rawD1
      .prepare(
        `UPDATE gravity_polls SET
           finalized = CASE WHEN ? IS NOT NULL THEN 1 ELSE finalized END,
           total_como = ?, revealed_como = ?, total_votes = ?, revealed_votes = ?, unique_voters = ?,
           avg_como_per_voter = ?, median_como_per_voter = ?, max_single_vote_como = ?, max_wallet_como = ?,
           top1_voter_share_pct = ?, top10_voter_share_pct = ?, top25_voter_share_pct = ?,
           one_como_voter_count = ?, one_como_voter_pct = ?,
           whale_wallet_count = ?, whale_como_share_pct = ?, gini_coefficient = ?,
           last_hour_como = ?, last_hour_como_pct = ?, last_hour_window_minutes = ?,
           como_winner_candidate_id = ?, voter_winner_candidate_id = ?, flipped_by_whales = ?,
           winning_margin_como = ?, winning_margin_pct = ?, decisive_top_voters = ?,
           first_vote_block = COALESCE(?, first_vote_block),
           last_vote_block = COALESCE(?, last_vote_block),
           finalized_block = COALESCE(?, finalized_block),
           updated_at = ?
         WHERE cosmo_poll_id = ?`,
      )
      .bind(
        finalizedBlock,
        stats.totalComo,
        stats.revealedComo,
        stats.totalVotes,
        stats.revealedVotes,
        stats.uniqueVoters,
        stats.avgComoPerVoter,
        stats.medianComoPerVoter,
        stats.maxSingleVoteComo,
        stats.maxWalletComo,
        stats.top1VoterSharePct,
        stats.top10VoterSharePct,
        stats.top25VoterSharePct,
        stats.oneComoVoterCount,
        stats.oneComoVoterPct,
        stats.whaleWalletCount,
        stats.whaleComoSharePct,
        stats.giniCoefficient,
        stats.lastHourComo,
        stats.lastHourComoPct,
        stats.lastHourWindowMinutes,
        stats.comoWinnerCandidateId,
        stats.voterWinnerCandidateId,
        stats.flippedByWhales ? 1 : 0,
        stats.winningMarginComo,
        stats.winningMarginPct,
        stats.decisiveTopVoters,
        stats.firstVoteBlock,
        stats.lastVoteBlock,
        finalizedBlock,
        nowIso,
        cosmoPollId,
      ),
  );

  for (const c of stats.candidates) {
    stmts.push(
      rawD1
        .prepare(
          `INSERT INTO gravity_poll_candidates
             (cosmo_poll_id, candidate_id, cosmo_choice_id, title, description, image_url, member_id, member_ids_json, como_amount, vote_count, unique_voters, como_share_pct, voter_share_pct, como_rank, voter_rank, avg_como_per_voter, official_como_used, official_rank)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(cosmo_poll_id, candidate_id) DO UPDATE SET
             como_amount = excluded.como_amount,
             vote_count = excluded.vote_count,
             unique_voters = excluded.unique_voters,
             como_share_pct = excluded.como_share_pct,
             voter_share_pct = excluded.voter_share_pct,
             como_rank = excluded.como_rank,
             voter_rank = excluded.voter_rank,
             avg_como_per_voter = excluded.avg_como_per_voter`,
        )
        .bind(
          cosmoPollId,
          c.candidateId,
          c.cosmoChoiceId,
          c.title,
          c.description,
          c.imageUrl,
          c.memberId,
          c.memberIds.length > 0 ? JSON.stringify(c.memberIds) : null,
          c.comoAmount,
          c.voteCount,
          c.uniqueVoters,
          c.comoSharePct,
          c.voterSharePct,
          c.comoRank,
          c.voterRank,
          c.avgComoPerVoter,
          c.officialComoUsed,
          c.officialRank,
        ),
    );
  }

  stmts.push(
    rawD1.prepare("DELETE FROM gravity_poll_timeline WHERE cosmo_poll_id = ?").bind(cosmoPollId),
    rawD1.prepare("DELETE FROM gravity_poll_top_voters WHERE cosmo_poll_id = ?").bind(cosmoPollId),
    rawD1.prepare("DELETE FROM gravity_poll_top_votes WHERE cosmo_poll_id = ?").bind(cosmoPollId),
  );

  for (const b of stats.timeline) {
    stmts.push(
      rawD1
        .prepare(
          `INSERT INTO gravity_poll_timeline (cosmo_poll_id, bucket_start_at, bucket_minutes, vote_count, como_amount, unique_voters, candidate_como_json)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          cosmoPollId,
          b.bucketStartAt,
          b.bucketMinutes,
          b.voteCount,
          b.comoAmount,
          b.uniqueVoters,
          Object.keys(b.candidateComo).length > 0
            ? JSON.stringify(b.candidateComo)
            : null,
        ),
    );
  }

  for (const tv of stats.topVoters) {
    stmts.push(
      rawD1
        .prepare(
          `INSERT INTO gravity_poll_top_voters (cosmo_poll_id, rank, wallet, nickname, total_como, vote_count, share_pct, primary_candidate_id, candidates_json, first_vote_at, last_vote_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          cosmoPollId,
          tv.rank,
          tv.wallet,
          tv.nickname,
          tv.totalComo,
          tv.voteCount,
          tv.sharePct,
          tv.primaryCandidateId,
          JSON.stringify(tv.candidates),
          tv.firstVoteAt,
          tv.lastVoteAt,
        ),
    );
  }

  for (const tve of stats.topVotes) {
    stmts.push(
      rawD1
        .prepare(
          `INSERT INTO gravity_poll_top_votes (cosmo_poll_id, rank, tx_hash, log_index, wallet, nickname, como_amount, candidate_id, voted_at, block_number)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          cosmoPollId,
          tve.rank,
          tve.txHash,
          tve.logIndex,
          tve.wallet,
          tve.nickname,
          tve.comoAmount,
          tve.candidateId,
          tve.votedAt,
          tve.blockNumber,
        ),
    );
  }

  for (const wt of stats.walletTotals) {
    stmts.push(
      rawD1
        .prepare(
          `INSERT OR REPLACE INTO gravity_wallet_poll_totals
             (wallet, cosmo_poll_id, gravity_id, artist_id, chain, total_como, vote_count, primary_candidate_id, candidates_json, voted_for_winner, first_vote_at, last_vote_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          wt.wallet,
          cosmoPollId,
          pollRow.gravityId,
          pollRow.artistId,
          pollRow.chain || "base",
          wt.totalComo,
          wt.voteCount,
          wt.primaryCandidateId,
          JSON.stringify(wt.candidates),
          wt.votedForWinner,
          wt.firstVoteAt,
          wt.lastVoteAt,
        ),
    );
  }

  // Roll up parent `gravities` totals
  stmts.push(
    rawD1
      .prepare(
        `UPDATE gravities SET
           total_como = (SELECT COALESCE(SUM(total_como), 0) FROM gravity_polls WHERE gravity_id = ?),
           total_votes = (SELECT COALESCE(SUM(total_votes), 0) FROM gravity_polls WHERE gravity_id = ?),
           unique_voters = (SELECT COUNT(DISTINCT wallet) FROM gravity_wallet_poll_totals WHERE gravity_id = ?),
           flipped_polls_count = (SELECT COALESCE(SUM(flipped_by_whales), 0) FROM gravity_polls WHERE gravity_id = ?),
           top10_share_pct = (SELECT COALESCE(AVG(top10_voter_share_pct), 0) FROM gravity_polls WHERE gravity_id = ? AND total_como > 0),
           updated_at = ?
         WHERE cosmo_id = ?`,
      )
      .bind(
        pollRow.gravityId,
        pollRow.gravityId,
        pollRow.gravityId,
        pollRow.gravityId,
        pollRow.gravityId,
        nowIso,
        pollRow.gravityId,
      ),
  );

  for (let i = 0; i < stmts.length; i += 70) {
    await rawD1.batch(stmts.slice(i, i + 70));
  }

  return true;
}

const BASE_GRAVITY_START_BLOCK = 67_373_256;

/**
 * Lightweight 1-minute live Gravity sync invoked at the tail of `runEdgeLiveSync`.
 * Uses 1 RPC call when idle and streams live `Voted` / `Revealed` / `Finalized`
 * Base Gravity events into D1 during active Gravities.
 */
export async function runLiveGravitySync(
  db: AppDatabase,
  rawD1: D1Database,
  baseRpcUrls: string | readonly string[],
  headBlock: number,
): Promise<LiveGravitySyncSummary> {
  const allMembers = await db.select().from(members);
  const memberRefs: GravityMemberRef[] = allMembers.map((m) => ({
    id: m.id,
    artistId: m.artistId,
    code: m.code,
    name: m.name,
    cosmoName: m.cosmoName,
  }));

  const metadataRefreshed = await refreshRecentGravityMetadataIfStale(
    db,
    rawD1,
    memberRefs,
  ).catch(() => 0);

  const cursorRow = (
    await db
      .select()
      .from(syncState)
      .where(eq(syncState.chain, "base_gravity"))
      .limit(1)
  )[0];

  const fromBlock =
    cursorRow && cursorRow.lastIndexedBlock > 0
      ? cursorRow.lastIndexedBlock + 1
      : Math.max(BASE_GRAVITY_START_BLOCK, headBlock - 15_000);
  const toBlock = Math.min(headBlock, fromBlock + 14_999);

  if (fromBlock > toBlock) {
    return {
      metadataRefreshed,
      votesAdded: 0,
      revealsDecoded: 0,
      pollsRecomputed: 0,
      fromBlock,
      toBlock,
    };
  }

  const logs = await rpcCall<RpcLog[]>(baseRpcUrls, "eth_getLogs", [
    {
      address: GRAVITY_CONTRACTS.BASE_GRAVITY,
      fromBlock: "0x" + fromBlock.toString(16),
      toBlock: "0x" + toBlock.toString(16),
    },
  ]);

  const nowIso = new Date().toISOString();
  const dirtyPolls = new Map<number, number | null>(); // cosmoPollId -> finalizedBlock | null
  let votesAdded = 0;
  let revealsDecoded = 0;

  if (logs.length > 0) {
    const voteStmts: D1PreparedStatement[] = [];
    const revealTxHashes = new Set<string>();

    for (const l of logs) {
      const t0 = l.topics[0]?.toLowerCase();
      if (!t0) continue;

      if (t0 === GRAVITY_TOPICS.ABSTRACT_VOTED) {
        const dec = decodeAbstractVotedLog(l);
        if (!dec || !getArtistIdFromComoTokenId(dec.tokenId)) continue;
        const bn = Number(BigInt(l.blockNumber));
        const votedAt = l.blockTimestamp
          ? new Date(Number(BigInt(l.blockTimestamp)) * 1000).toISOString()
          : nowIso;
        voteStmts.push(
          rawD1
            .prepare(
              `INSERT OR IGNORE INTO gravity_live_votes
                 (tx_hash, log_index, chain, como_token_id, on_chain_poll_id, cosmo_poll_id, block_number, voted_at, voter, como_amount, candidate_id)
               VALUES (?, ?, 'base', ?, ?, ?, ?, ?, ?, ?, NULL)`,
            )
            .bind(
              l.transactionHash.toLowerCase(),
              Number(BigInt(l.logIndex)),
              dec.tokenId,
              dec.pollId,
              dec.pollId, // Base & Abstract on-chain pollId === cosmoPollId
              bn,
              votedAt,
              dec.voter,
              dec.comoAmount,
            ),
        );
        if (!dirtyPolls.has(dec.pollId)) dirtyPolls.set(dec.pollId, null);
        votesAdded++;
      } else if (t0 === GRAVITY_TOPICS.ABSTRACT_REVEALED) {
        if (l.topics.length < 3) continue;
        const tokenId = Number(BigInt(l.topics[1]!));
        if (!getArtistIdFromComoTokenId(tokenId)) continue;
        revealTxHashes.add(l.transactionHash.toLowerCase());
      } else if (t0 === GRAVITY_TOPICS.ABSTRACT_FINALIZED) {
        if (l.topics.length < 3) continue;
        const tokenId = Number(BigInt(l.topics[1]!));
        if (!getArtistIdFromComoTokenId(tokenId)) continue;
        const pollId = Number(BigInt(l.topics[2]!));
        dirtyPolls.set(pollId, Number(BigInt(l.blockNumber)));
      }
    }

    for (let i = 0; i < voteStmts.length; i += 70) {
      await rawD1.batch(voteStmts.slice(i, i + 70));
    }

    // Decode incoming reveal transactions (cap at 15 tx calls per 1-min tick)
    const txList = Array.from(revealTxHashes).slice(0, 15);
    const revealsByPoll = new Map<
      number,
      Array<{ offset: number; candidateIds: number[] }>
    >();

    for (const txHash of txList) {
      const tx = await rpcCall<{ input?: string } | null>(
        baseRpcUrls,
        "eth_getTransactionByHash",
        [txHash],
      ).catch(() => null);
      if (!tx?.input) continue;
      const rev = decodeAbstractRevealCalldata(tx.input);
      if (!rev || !getArtistIdFromComoTokenId(rev.tokenId)) continue;
      const arr = revealsByPoll.get(rev.pollId) ?? [];
      arr.push({ offset: rev.offset, candidateIds: rev.candidateIds });
      revealsByPoll.set(rev.pollId, arr);
      if (!dirtyPolls.has(rev.pollId)) dirtyPolls.set(rev.pollId, null);
      revealsDecoded += rev.candidateIds.length;
    }

    for (const [pollId, batches] of revealsByPoll.entries()) {
      const orderedVotes = await rawD1
        .prepare(
          `SELECT tx_hash, log_index
           FROM gravity_live_votes
           WHERE cosmo_poll_id = ?
           ORDER BY block_number ASC, log_index ASC`,
        )
        .bind(pollId)
        .all<{ tx_hash: string; log_index: number }>();
      const list = orderedVotes.results ?? [];
      const updStmts: D1PreparedStatement[] = [];
      for (const batch of batches) {
        for (let i = 0; i < batch.candidateIds.length; i++) {
          const row = list[batch.offset + i];
          if (!row) continue;
          updStmts.push(
            rawD1
              .prepare(
                `UPDATE gravity_live_votes SET candidate_id = ?
                 WHERE tx_hash = ? AND log_index = ?`,
              )
              .bind(batch.candidateIds[i]!, row.tx_hash, row.log_index),
          );
        }
      }
      for (let i = 0; i < updStmts.length; i += 70) {
        await rawD1.batch(updStmts.slice(i, i + 70));
      }
    }
  }

  let pollsRecomputed = 0;
  for (const [pollId, finBlock] of dirtyPolls.entries()) {
    const ok = await recomputeLivePollInD1(db, rawD1, pollId, finBlock).catch(
      () => false,
    );
    if (ok) pollsRecomputed++;
  }

  // Advance `base_gravity` cursor & prune old finalized live vote buffer rows (>48h old)
  const pruneCutoffIso = new Date(Date.now() - 48 * 3600_000).toISOString();
  const tailStmts: D1PreparedStatement[] = [
    rawD1
      .prepare(
        `INSERT INTO sync_state (chain, last_indexed_block, last_indexed_timestamp, total_tokens_indexed, updated_at)
         VALUES ('base_gravity', ?, ?, ?, ?)
         ON CONFLICT(chain) DO UPDATE SET
           last_indexed_block = excluded.last_indexed_block,
           last_indexed_timestamp = excluded.last_indexed_timestamp,
           total_tokens_indexed = sync_state.total_tokens_indexed + excluded.total_tokens_indexed,
           updated_at = excluded.updated_at`,
      )
      .bind(toBlock, nowIso, votesAdded, nowIso),
    rawD1
      .prepare(
        `DELETE FROM gravity_live_votes
         WHERE cosmo_poll_id IN (
           SELECT cosmo_poll_id FROM gravity_polls
           WHERE finalized = 1 AND updated_at < ?
         )`,
      )
      .bind(pruneCutoffIso),
  ];

  // Refresh precomputed all-time distinct voter counts only when a live poll actually updated
  if (pollsRecomputed > 0) {
    for (const artistId of ["triples", "artms"] as const) {
      tailStmts.push(
        rawD1
          .prepare(
            `INSERT INTO sync_state (chain, last_indexed_block, last_indexed_timestamp, total_tokens_indexed, updated_at)
             VALUES (?, ?, ?, (SELECT COUNT(DISTINCT wallet) FROM gravity_wallet_poll_totals WHERE artist_id = ?), ?)
             ON CONFLICT(chain) DO UPDATE SET
               last_indexed_block = excluded.last_indexed_block,
               last_indexed_timestamp = excluded.last_indexed_timestamp,
               total_tokens_indexed = excluded.total_tokens_indexed,
               updated_at = excluded.updated_at`,
          )
          .bind(`gravity_voters_${artistId}`, toBlock, nowIso, artistId, nowIso),
      );
    }
  }

  await rawD1.batch(tailStmts);

  return {
    metadataRefreshed,
    votesAdded,
    revealsDecoded,
    pollsRecomputed,
    fromBlock,
    toBlock,
  };
}
