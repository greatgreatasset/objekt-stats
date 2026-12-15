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
  processedLiveMints,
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
        const [liveDedupeRow] = await db
          .select({ count: sql<number>`count(*)` })
          .from(processedLiveMints);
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
        const activeChain =
          chains.find((c) => c.chain === "base") ??
          chains.find((c) => c.chain === "abstract");
        const activeTsMs = activeChain?.lastIndexedTimestamp
          ? Date.parse(activeChain.lastIndexedTimestamp)
          : NaN;
        const activeLagMinutes = Number.isNaN(activeTsMs)
          ? null
          : Math.max(0, Math.round((now.getTime() - activeTsMs) / 60_000));
        const activeUpdatedMs = activeChain?.updatedAt
          ? Date.parse(activeChain.updatedAt)
          : NaN;
        const activeSyncStalled =
          !Number.isNaN(activeUpdatedMs) &&
          now.getTime() - activeUpdatedMs >= 15 * 60_000 &&
          (activeLagMinutes ?? 0) >= 15;

        return Response.json({
          status: "ok",
          service: "objekt-stats",
          domain: "objektstats.com",
          timestamp: now.toISOString(),
          liveSync: {
            chain: activeChain?.chain ?? "base",
            cronSchedule: "* * * * *",
            maxTokensPerTick: Number(env.SYNC_MAX_TOKENS || "400"),
            liveMintsDedupeTracked: Number(liveDedupeRow?.count ?? 0),
            lagMinutes: activeLagMinutes,
            syncStalled: activeSyncStalled,
            baseLagMinutes:
              activeChain?.chain === "base" ? activeLagMinutes : null,
            baseSyncStalled:
              activeChain?.chain === "base" ? activeSyncStalled : false,
            abstractLagMinutes:
              activeChain?.chain === "abstract" ? activeLagMinutes : null,
            abstractSyncStalled:
              activeChain?.chain === "abstract" ? activeSyncStalled : false,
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
        });
      },
    },
  },
});
