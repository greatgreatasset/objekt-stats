import { readBaseHealth } from "../../lib/server/integrity";
import { readArchiveHealth } from "../../lib/server/storage-health";
import { mintBudget } from "../../lib/server/live-capture";
import { createFileRoute } from "@tanstack/react-router";
import { sql } from "drizzle-orm";
import { env } from "cloudflare:workers";
import {
  artists,
  collectionTradeStats,
  collections,
  createDb,
  events,
  members,
  recentTrades,
  saleRounds,
  syncState,
} from "@objekt-stats/db";

export const Route = createFileRoute("/api/health")({
  server: {
    handlers: {
      GET: async () => {
        const db = createDb(env.DB);
        const [artistRow] = await db
          .select({ count: sql<number>`count(*)` })
          .from(artists);
        const [memberRow] = await db
          .select({ count: sql<number>`count(*)` })
          .from(members);
        const [eventRow] = await db
          .select({ count: sql<number>`count(*)` })
          .from(events);
        const [roundRow] = await db
          .select({ count: sql<number>`count(*)` })
          .from(saleRounds);
        const [collectionRow] = await db
          .select({ count: sql<number>`count(*)` })
          .from(collections);
        const [tradeColRow] = await db
          .select({ count: sql<number>`count(*)` })
          .from(collectionTradeStats)
          .catch(() => [{ count: 0 }]);
        const [recentTradeRow] = await db
          .select({ count: sql<number>`count(*)` })
          .from(recentTrades)
          .catch(() => [{ count: 0 }]);
        const chains = await db.select().from(syncState);
        const now = new Date();
        const health = await readBaseHealth(env.DB, chains);
        const storage = await readArchiveHealth(
          env.DB,
          (env as Env & { D1_BUDGET_BYTES?: string }).D1_BUDGET_BYTES,
        ).catch(() => null);
        const releaseReviews = await env.DB.prepare(`SELECT count(*) cards,
          coalesce(sum(retry_at<=unixepoch()),0) due,coalesce(sum(attempts>0),0) retrying,
          coalesce(sum(dirty),0) awaitingPublication,coalesce(sum(credit_pending=1),0) awaitingCreditReplay,
          coalesce(sum(credit_pending=2),0) needsSeasonSeed,
          min(CASE WHEN retry_at<=unixepoch() THEN checked_at END) oldestDueCheck
          FROM release_reviews`).first().catch(() => null);
        const degraded =
          !releaseReviews ||
          health.stalled ||
          !storage ||
          !!storage.archiveFailureAt ||
          storage.capacityStatus === "critical";

        return Response.json(
          {
            status: degraded ? "degraded" : health.status,
            service: "objekt-stats",
            domain: "objektstats.com",
            timestamp: now.toISOString(),
            storage,
            releaseReviews,
            secondary: await env.DB.prepare(`SELECT
              (SELECT count(*) FROM pending_p2p_transfers WHERE status='open' AND chain='base') openBaseTransfers,
              (SELECT min(transferred_at) FROM pending_p2p_transfers WHERE status='open' AND chain='base') oldestBaseTransfer,
              (SELECT count(*) FROM gravity_reveals WHERE resolved=0) missingReveals,
              (SELECT min(block_number) FROM gravity_reveals WHERE resolved=0) oldestRevealBlock,
              (SELECT count(*) FROM gravity_coverage WHERE dirty=1) pendingPolls,
              (SELECT count(*) FROM gravity_coverage WHERE state!='complete') incompletePolls`).first().catch(() => null),
            liveSync: {
              ...health,
              chain: "base",
              cronSchedule: "* * * * *",
              maxTokensPerTick: mintBudget(env.SYNC_MAX_TOKENS),
              liveMintsDedupeTracked: storage?.replayKeys ?? null,
              syncStalled: health.stalled,
              baseLagMinutes: health.lagMinutes,
              baseSyncStalled: health.stalled,
              abstractLagMinutes: null,
              abstractSyncStalled: false,
            },
            counts: {
              artists: Number(artistRow?.count ?? 0),
              members: Number(memberRow?.count ?? 0),
              events: Number(eventRow?.count ?? 0),
              saleRounds: Number(roundRow?.count ?? 0),
              collections: Number(collectionRow?.count ?? 0),
              tradedCollections: Number(tradeColRow?.count ?? 0),
              recentDetectedTrades: Number(recentTradeRow?.count ?? 0),
            },
            syncState: chains,
          },
          {
            status: degraded ? 503 : 200,
            headers: { "Cache-Control": "no-store" },
          },
        );
      },
    },
  },
});
