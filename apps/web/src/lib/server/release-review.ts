import { leaseFence } from "./live-lease";
import {
  COSMO_SPIN_ADDRESS,
  updateLiveSeasonalLeaderboards,
} from "./live-leaderboards-spins";
import type { seasonalCredit } from "@objekt-stats/stats";

import type { AppDatabase } from "@objekt-stats/db";
import { makeApolloDropKey, toApolloSlug } from "@objekt-stats/stats";
import { enrichApolloCollectionsWithCache } from "./apollo-service";
import type { LiveParsedMeta } from "./live-leaderboards-spins";

const cardColumns = `c.slug,c.collection_id AS collectionId,c.artist_id AS artistId,
  c.raw_member_name AS rawMember,c.season,c.objekt_class AS objektClass,
  c.collection_no AS collectionNo,c.on_offline AS onOffline,
  c.front_image_url AS imageUrl,c.background_color AS backgroundColor`;

// A deadline, rather than an offset into a changing list, gives other
// cards a turn even when a permanently missing response keeps retrying.
export async function reviewReleases(
  db: AppDatabase,
  raw: D1Database,
  owner: string,
  budget: number,
) {
  const due = await raw
    .prepare(
      `SELECT ${cardColumns} FROM release_reviews q
    JOIN collections c ON c.slug=q.collection_slug
    WHERE q.retry_at<=unixepoch() ORDER BY q.retry_at,q.collection_slug LIMIT ?`,
    )
    .bind(budget)
    .all<LiveParsedMeta>();
  if (due.results.length) {
    const targets = due.results.map((c) => ({
      collectionSlug: c.slug,
      apolloSlug: toApolloSlug(c.season, c.rawMember, c.collectionNo),
      artistId: c.artistId,
      season: c.season,
      collectionNo: c.collectionNo,
      dropKey: makeApolloDropKey(c.artistId, c.season, c.collectionNo),
      objektClass: c.objektClass,
      onOffline: c.onOffline,
    }));
    await enrichApolloCollectionsWithCache(db, targets, budget, {
      db: raw,
      owner,
    });
  }
  const dirty = await raw
    .prepare(
      `SELECT ${cardColumns} FROM release_reviews q
    JOIN collections c ON c.slug=q.collection_slug WHERE q.dirty=1
    ORDER BY q.collection_slug LIMIT ?`,
    )
    .bind(budget)
    .all<LiveParsedMeta>();
  // Also repair a pre-existing incorrectly excluded FCO on an idle tick.
  const edition = await raw
    .prepare(
      `SELECT ${cardColumns} FROM sale_rounds r
    JOIN sale_round_collections x ON x.round_slug=r.slug JOIN collections c ON c.slug=x.collection_slug
    WHERE r.is_auto_detected=1 AND r.objekt_class='First' AND r.on_offline='online'
    AND r.slug GLOB '*-fco-ed[123]-digital' AND (r.sale_mechanic<>'member_select' OR r.unit_price_usd IS NULL
    OR (r.include_in_popularity=0 AND r.participating_members>0)) ORDER BY r.slug LIMIT 1`,
    )
    .first<LiveParsedMeta>();
  if (edition) dirty.results.push(edition);
  return dirty.results;
}

type Credit = ReturnType<typeof seasonalCredit>;
type Context = Pick<
  Parameters<typeof updateLiveSeasonalLeaderboards>[2],
  "owner" | "allMembers" | "memberLookup" | "codeLookup"
>;

// Only replay tracked, published tokens with an actual marker mismatch.
// If a write succeeds and the acknowledgment is lost, those tokens fall
// out of the next page. Never move a cursor over unpaid work.
export async function reconcileReleaseCredits(
  db: AppDatabase,
  raw: D1Database,
  context: Context,
) {
  const reviews = await raw
    .prepare(
      `SELECT ${cardColumns},q.credit FROM release_reviews q
    JOIN collections c ON c.slug=q.collection_slug WHERE q.credit_pending=1 AND q.dirty=0
    ORDER BY q.collection_slug LIMIT 5`,
    )
    .all<LiveParsedMeta & { credit: Credit }>();
  let remaining = 200;
  const finished: string[] = [];
  const closed: string[] = [];
  let rowsRead = 0;
  for (const { credit, ...meta } of reviews.results) {
    const reverse = credit === "excluded" || credit === "unresolved";
    const page = await raw
      .prepare(
        `SELECT token_id AS tokenId,tx_hash AS txHash,block_number AS blockNumber,
      log_index AS logIndex,minted_at AS timestampIso,minter FROM live_mint_events
      WHERE collection_slug=? AND status='published' AND spin_reward=0 AND wallet_applied=? AND minter<>?
      ORDER BY token_id LIMIT ?`,
      )
      .bind(meta.slug, Number(reverse), COSMO_SPIN_ADDRESS, remaining + 1)
      .all<{
        tokenId: number;
        txHash: string;
        blockNumber: number;
        logIndex: number;
        timestampIso: string;
        minter: string;
      }>();
    const more = page.results.length > remaining;
    const selected = page.results.slice(0, remaining);
    if (selected.length) {
      // Special rewards are grid credits. All other credits, including
      // both halves of a Unit, affect only the Objekt metric.
      const kind = reverse
        ? meta.objektClass === "Special"
          ? "grid"
          : "seasonal"
        : credit;
      const result = await updateLiveSeasonalLeaderboards(db, raw, {
        ...context,
        walletsApplied: new Set(),
        pairedSpinRewardTokenIds: new Set(),
        reverseCredits: reverse,
        cutoffByCard: new Map([[meta.slug, kind]]),
        resolvedMints: selected.map((row) => ({ ...row, meta })),
      });
      if (!result.leaderboardSeasonsUpdated) {
        // Separately visible, without starving the rest of the queue.
        closed.push(meta.slug);
        continue;
      }
      rowsRead += result.seasonalWalletRowsRead;
      remaining -= selected.length;
    }
    if (!more) finished.push(meta.slug);
    if (!remaining) break;
  }
  if (finished.length || closed.length)
    await raw.batch([
      leaseFence(raw, context.owner),
      raw
        .prepare(
          `UPDATE release_reviews SET credit_pending=0
      WHERE collection_slug IN (SELECT value FROM json_each(?))`,
        )
        .bind(JSON.stringify(finished)),
      raw
        .prepare(
          `UPDATE release_reviews SET credit_pending=2
      WHERE collection_slug IN (SELECT value FROM json_each(?))`,
        )
        .bind(JSON.stringify(closed)),
    ]);
  return { tokens: 200 - remaining, rowsRead };
}
