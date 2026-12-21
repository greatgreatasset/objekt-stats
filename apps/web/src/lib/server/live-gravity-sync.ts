import { leaseFence } from "./live-lease";
import { gravityRollups } from "./gravity-rollups";
import { eq } from "drizzle-orm";
import {
  gravities,
  gravityPollCandidates,
  gravityPolls,
  members,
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
  address?: string;
  removed?: boolean;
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
  owner: string,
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
             finalized = CASE WHEN excluded.chain='base' THEN 0 ELSE gravity_polls.finalized END,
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
          0,
          p.officialTotalComo,
          nowIso,
        ),
    );

    if (detail.chain === "base")
      stmts.push(
        rawD1
          .prepare(
            "UPDATE gravity_coverage SET dirty=1,state='pending' WHERE poll_id=?",
          )
          .bind(p.cosmoPollId),
      );

    const officialByNorm = new Map(
      p.officialResults.map(
        (r) => [r.choiceName.trim().toLowerCase(), r] as const,
      ),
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

  await rawD1.batch([leaseFence(rawD1, owner), ...stmts]);
}

async function refreshRecentGravityMetadataIfStale(
  db: AppDatabase,
  rawD1: D1Database,
  memberRefs: readonly GravityMemberRef[],
  owner: string,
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

  const ttlMs = hasActiveOrRecent
    ? METADATA_ACTIVE_TTL_MS
    : METADATA_IDLE_TTL_MS;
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
  const pending = await rawD1
    .prepare(
      `SELECT DISTINCT p.gravity_id FROM gravity_coverage c
    JOIN gravity_polls p ON c.poll_id=p.cosmo_poll_id WHERE c.state != 'complete'`,
    )
    .all<{ gravity_id: number }>();
  const retry = new Set(pending.results.map((r) => r.gravity_id));
  const targets = items
    .filter(
      (item) =>
        retry.has(item.cosmoId) ||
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
    const detail = parseApolloGravityDetailHtml(
      await dRes.text(),
      item.cosmoId,
    );
    if (!detail) continue;
    await upsertApolloGravityMetadataToD1(
      rawD1,
      detail,
      memberRefs,
      nowIso,
      owner,
    );
    updated++;
  }

  return updated;
}

async function recomputeLivePollInD1(
  db: AppDatabase,
  rawD1: D1Database,
  cosmoPollId: number,
  finalizedBlock: number | null,
  owner: string,
): Promise<boolean> {
  const pollRow = (
    await db
      .select()
      .from(gravityPolls)
      .where(eq(gravityPolls.cosmoPollId, cosmoPollId))
      .limit(1)
  )[0];
  if (!pollRow || pollRow.chain !== "base") return false;

  const liveVoteRows = await rawD1
    .prepare(
      `SELECT tx_hash, log_index, block_number, voted_at, voter, como_amount, candidate_id
       FROM gravity_live_votes
       WHERE cosmo_poll_id = ? AND chain='base' AND como_token_id=?
       ORDER BY block_number ASC, log_index ASC`,
    )
    .bind(cosmoPollId, pollRow.comoTokenId)
    .all<{
      tx_hash: string;
      log_index: number;
      block_number: number;
      voted_at: string;
      voter: string;
      como_amount: number;
      candidate_id: number | null;
    }>();

  const votes: RawGravityVoteInput[] = (liveVoteRows.results ?? []).map(
    (v) => ({
      txHash: v.tx_hash,
      logIndex: v.log_index,
      blockNumber: v.block_number,
      votedAt: v.voted_at,
      voter: v.voter,
      comoAmount: v.como_amount,
      candidateId: null,
    }),
  );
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

  if (!candRows.length) return false;
  const candidates = new Set(candRows.map((c) => c.candidateId));
  const reveals = await rawD1
    .prepare("SELECT decoded,token_id FROM gravity_reveals WHERE poll_id=?")
    .bind(cosmoPollId)
    .all<{ decoded: string | null; token_id: number }>();
  let pending = false;
  for (const row of reveals.results) {
    if (!row.decoded) {
      pending = true;
      continue;
    }
    const { offset, candidateIds } = JSON.parse(row.decoded) as {
      offset: number;
      candidateIds: number[];
    };
    if (
      row.token_id !== pollRow.comoTokenId ||
      offset + candidateIds.length > votes.length
    )
      return false;
    for (const [i, id] of candidateIds.entries()) {
      const vote = votes[offset + i]!;
      if (vote.candidateId !== null || !candidates.has(id)) return false;
      vote.candidateId = id;
    }
  }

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

  const state = pending
    ? "missing reveal"
    : !finalizedBlock
      ? "awaiting finalization"
      : stats.totalVotes !== stats.revealedVotes ||
          stats.totalComo !== stats.revealedComo
        ? "partial reveals"
        : !pollRow.officialTotalComo
          ? "missing official total"
          : pollRow.officialTotalComo !== stats.totalComo ||
              stats.candidates.some(
                (c) =>
                  c.officialComoUsed != null &&
                  c.officialComoUsed !== c.comoAmount,
              )
            ? "total mismatch"
            : "complete";
  const complete = state === "complete";
  const nowIso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [leaseFence(rawD1, owner)];

  stmts.push(
    rawD1
      .prepare(
        `UPDATE gravity_polls SET
           finalized = ?,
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
        complete ? 1 : 0,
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
        complete ? stats.comoWinnerCandidateId : null,
        complete ? stats.voterWinnerCandidateId : null,
        complete && stats.flippedByWhales ? 1 : 0,
        stats.winningMarginComo,
        stats.winningMarginPct,
        complete ? stats.decisiveTopVoters : null,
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
    rawD1
      .prepare("DELETE FROM gravity_poll_timeline WHERE cosmo_poll_id = ?")
      .bind(cosmoPollId),
    rawD1
      .prepare("DELETE FROM gravity_poll_top_voters WHERE cosmo_poll_id = ?")
      .bind(cosmoPollId),
    rawD1
      .prepare("DELETE FROM gravity_poll_top_votes WHERE cosmo_poll_id = ?")
      .bind(cosmoPollId),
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

  stmts.push(
    rawD1
      .prepare("DELETE FROM gravity_wallet_poll_totals WHERE cosmo_poll_id=?")
      .bind(cosmoPollId),
  );
  for (let i = 0; i < stats.walletTotals.length; i += 100) {
    const rows = stats.walletTotals
      .slice(i, i + 100)
      .map((w) => [
        w.wallet,
        w.totalComo,
        w.voteCount,
        w.primaryCandidateId,
        JSON.stringify(w.candidates),
        complete ? w.votedForWinner : null,
        w.firstVoteAt,
        w.lastVoteAt,
      ]);
    stmts.push(
      rawD1
        .prepare(
          `INSERT INTO gravity_wallet_poll_totals
      (wallet,cosmo_poll_id,gravity_id,artist_id,chain,total_como,vote_count,primary_candidate_id,candidates_json,voted_for_winner,first_vote_at,last_vote_at)
      SELECT value->>0,?,?,?,'base',value->>1,value->>2,value->>3,value->>4,value->>5,value->>6,value->>7 FROM json_each(?)`,
        )
        .bind(
          cosmoPollId,
          pollRow.gravityId,
          pollRow.artistId,
          JSON.stringify(rows),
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

  stmts.push(
    rawD1
      .prepare("UPDATE gravity_coverage SET state=?,dirty=0,last_attempt=0 WHERE poll_id=?")
      .bind(state, cosmoPollId),
    ...gravityRollups(rawD1, pollRow.artistId, nowIso),
  );
  await rawD1.batch(stmts);
  return true;
}

const BASE_GRAVITY_START_BLOCK = 67_373_256;

/**
 * Lightweight 1-minute live Gravity sync invoked at the tail of `runEdgeLiveSync`.
 * Stores raw `Voted` / `Revealed` / `Finalized`
 * Base Gravity events into D1 during active Gravities.
 */
export async function runLiveGravitySync(
  db: AppDatabase,
  rawD1: D1Database,
  baseRpcUrls: string | readonly string[],
  headBlock: number,
  owner: string,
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
    owner,
  ).catch(() => 0);

  // The previous cursor skipped reveal bodies. Start this ledger at the
  // migration boundary, regardless of a legacy cursor or a sparse tip.
  const last = await rawD1
    .prepare(
      "SELECT last_indexed_block FROM sync_state WHERE chain='base_gravity_capture'",
    )
    .first<number>("last_indexed_block");
  const fromBlock = (last ?? BASE_GRAVITY_START_BLOCK - 1) + 1;
  const toBlock = Math.min(headBlock, fromBlock + 14_999);
  const nowIso = new Date().toISOString();
  let votesAdded = 0,
    revealsDecoded = 0,
    pollsRecomputed = 0;
  const batch = (writes: D1PreparedStatement[]) =>
    rawD1.batch([leaseFence(rawD1, owner), ...writes]);
  if (fromBlock <= toBlock) {
    const logs = await rpcCall<RpcLog[]>(baseRpcUrls, "eth_getLogs", [
      {
        address: GRAVITY_CONTRACTS.BASE_GRAVITY,
        topics: [],
        fromBlock: "0x" + fromBlock.toString(16),
        toBlock: "0x" + toBlock.toString(16),
      },
    ]);
    if (!Array.isArray(logs)) throw Error("Missing Gravity range");
    const times = new Map<number, string>();
    const timeAt = async (block: number) => {
      if (!times.has(block)) {
        const h = await rpcCall<{ number: string; timestamp: string }>(
          baseRpcUrls,
          "eth_getBlockByNumber",
          ["0x" + block.toString(16), false],
        );
        if (Number(h?.number) !== block || !Number(h.timestamp))
          throw Error("Missing Gravity block");
        times.set(block, new Date(Number(h.timestamp) * 1000).toISOString());
      }
      return times.get(block)!;
    };
    const writes: D1PreparedStatement[] = [];
    const dirty = new Map<number, number | null>();
    const votes: (number | string)[][] = [];
    const seen = new Set<string>();
    for (const log of logs) {
      const block = Number(log.blockNumber),
        idx = Number(log.logIndex),
        hash = log.transactionHash.toLowerCase();
      const event = log.topics[0]?.toLowerCase();
      if (
        !event ||
        log.removed ||
        (log.address &&
          log.address.toLowerCase() !== GRAVITY_CONTRACTS.BASE_GRAVITY) ||
        !Number.isSafeInteger(block) ||
        block < fromBlock ||
        block > toBlock ||
        !Number.isSafeInteger(idx) ||
        !/^0x[0-9a-f]{64}$/.test(hash) ||
        seen.has(hash + ":" + idx)
      )
        throw Error("Invalid Gravity log");
      seen.add(hash + ":" + idx);
      if (
        event !== GRAVITY_TOPICS.ABSTRACT_VOTED &&
        event !== GRAVITY_TOPICS.ABSTRACT_REVEALED &&
        event !== GRAVITY_TOPICS.ABSTRACT_FINALIZED
      )
        continue;
      const token = Number(log.topics[1]),
        id = Number(log.topics[2]);
      if (!Number.isSafeInteger(token) || !Number.isSafeInteger(id))
        throw Error("Invalid Gravity topics");
      if (!getArtistIdFromComoTokenId(token)) continue;
      if (!dirty.has(id)) dirty.set(id, null);
      if (event === GRAVITY_TOPICS.ABSTRACT_VOTED) {
        const v = decodeAbstractVotedLog(log);
        if (!v) throw Error("Invalid Gravity vote");
        const at = log.blockTimestamp
          ? new Date(Number(log.blockTimestamp) * 1000).toISOString()
          : await timeAt(block);
        votes.push([hash, idx, token, id, block, at, v.voter, v.comoAmount]);
      } else if (event === GRAVITY_TOPICS.ABSTRACT_REVEALED) {
        writes.push(
          rawD1
            .prepare(
              `INSERT OR IGNORE INTO gravity_reveals(tx_hash,poll_id,token_id,block_number)
          VALUES(?,?,?,?)`,
            )
            .bind(hash, id, token, block),
        );
      } else dirty.set(id, block);
    }
    votesAdded = votes.length;
    for (let i = 0; i < votes.length; i += 150)
      writes.push(
        rawD1
          .prepare(
            `INSERT OR REPLACE INTO gravity_live_votes
      (tx_hash,log_index,chain,como_token_id,on_chain_poll_id,cosmo_poll_id,block_number,voted_at,voter,como_amount)
      SELECT value->>0,value->>1,'base',value->>2,value->>3,value->>3,value->>4,value->>5,value->>6,value->>7
      FROM json_each(?)`,
          )
          .bind(JSON.stringify(votes.slice(i, i + 150))),
      );
    for (const [id, fin] of dirty)
      writes.push(
        rawD1
          .prepare(
            `INSERT INTO gravity_coverage(poll_id,finalized_block) VALUES(?,?)
        ON CONFLICT(poll_id) DO UPDATE SET dirty=1,state='pending',
        finalized_block=coalesce(excluded.finalized_block,finalized_block)`,
          )
          .bind(id, fin),
        rawD1
          .prepare(
            "UPDATE gravity_polls SET finalized=0 WHERE cosmo_poll_id=? AND chain='base'",
          )
          .bind(id),
      );
    writes.push(
      rawD1
        .prepare(
          `INSERT INTO sync_state(chain,last_indexed_block,last_indexed_timestamp,total_tokens_indexed,updated_at)
      VALUES('base_gravity_capture',?,?,?,?) ON CONFLICT(chain) DO UPDATE SET last_indexed_block=excluded.last_indexed_block,
      last_indexed_timestamp=excluded.last_indexed_timestamp,total_tokens_indexed=total_tokens_indexed+excluded.total_tokens_indexed,
      updated_at=excluded.updated_at`,
        )
        .bind(toBlock, await timeAt(toBlock), votesAdded, nowIso),
    );
    await batch(writes);
  }
  // Keep three of the fifteen reads available to the least recently
  // attempted bodies, even when every new block brings more than a page.
  // The remaining slots keep the untouched-first order and can also retry.
  const queue = await rawD1
    .prepare(
      `WITH retries AS MATERIALIZED (
        SELECT tx_hash FROM gravity_reveals WHERE resolved=0 AND attempts>0
        ORDER BY last_attempt,attempts,block_number,tx_hash LIMIT 3
      ), front AS (
        SELECT tx_hash FROM gravity_reveals WHERE resolved=0
        ORDER BY attempts,block_number,tx_hash LIMIT 15
      )
      SELECT * FROM gravity_reveals WHERE tx_hash IN
        (SELECT tx_hash FROM front UNION SELECT tx_hash FROM retries)
      ORDER BY tx_hash IN (SELECT tx_hash FROM retries) DESC,attempts,block_number,tx_hash LIMIT 15`,
    )
    .all<{
      tx_hash: string;
      poll_id: number;
      token_id: number;
      block_number: number;
    }>();
  const updates: D1PreparedStatement[] = [];
  for (const row of queue.results) {
    let decoded: ReturnType<typeof decodeAbstractRevealCalldata> = null;
    try {
      const tx = await rpcCall<{
        hash?: string;
        blockNumber?: string;
        to?: string;
        input: string;
      }>(baseRpcUrls, "eth_getTransactionByHash", [row.tx_hash]);
      if (
        tx?.input &&
        (!tx.hash || tx.hash.toLowerCase() === row.tx_hash) &&
        (!tx.to || tx.to.toLowerCase() === GRAVITY_CONTRACTS.BASE_GRAVITY) &&
        (!tx.blockNumber || Number(tx.blockNumber) === row.block_number)
      )
        decoded = decodeAbstractRevealCalldata(tx.input);
    } catch {
      /* keep unresolved */
    }
    const valid =
      decoded &&
      decoded.tokenId === row.token_id &&
      decoded.pollId === row.poll_id &&
      decoded.candidateIds.length;
    updates.push(
      rawD1
        .prepare(
          "UPDATE gravity_reveals SET attempts=attempts+1,decoded=?,resolved=?,last_attempt=? WHERE tx_hash=?",
        )
        .bind(
          valid ? JSON.stringify(decoded) : null,
          valid ? 1 : 0,
          valid ? 0 : Date.parse(nowIso),
          row.tx_hash,
        ),
    );
    if (valid) {
      revealsDecoded += decoded!.candidateIds.length;
      updates.push(
        rawD1
          .prepare("UPDATE gravity_coverage SET dirty=1 WHERE poll_id=?")
          .bind(row.poll_id),
      );
    }
  }
  if (updates.length) await batch(updates);
  // A successful poll can become dirty again as reveals arrive. Only a
  // still-failed publication gets the reserved slot on the next page.
  const jobs = await rawD1
    .prepare(
      `WITH retries AS (
        SELECT poll_id FROM gravity_coverage WHERE dirty=1 AND last_attempt>0
        ORDER BY last_attempt,attempts,poll_id LIMIT 1
      )
      SELECT poll_id,finalized_block FROM gravity_coverage
      WHERE dirty=1 ORDER BY poll_id IN (SELECT poll_id FROM retries) DESC,
        CASE WHEN last_attempt>0 THEN attempts ELSE 0 END,poll_id LIMIT 4`,
    )
    .all<{ poll_id: number; finalized_block: number | null }>();
  for (const job of jobs.results) {
    const ok = await recomputeLivePollInD1(
      db,
      rawD1,
      job.poll_id,
      job.finalized_block,
      owner,
    ).catch(() => {
      console.warn("Gravity publication deferred", job.poll_id);
      return false;
    });
    if (ok) pollsRecomputed++;
    else
      await batch([
        rawD1
          .prepare(
            `UPDATE gravity_coverage SET attempts=attempts+1,last_attempt=?,state='awaiting metadata or replay'
      WHERE poll_id=? AND dirty=1`,
          )
          .bind(Date.parse(nowIso), job.poll_id),
      ]);
  }
  return {
    metadataRefreshed,
    votesAdded,
    revealsDecoded,
    pollsRecomputed,
    fromBlock,
    toBlock,
  };
}
