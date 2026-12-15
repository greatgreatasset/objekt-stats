import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";
import { loadWalletHistory } from "../../../lib/server/base-wallet";
import { toApolloSlug } from "@objekt-stats/stats";
import {
  POLYGON_ERAS,
  createWalletDb,
  detectLegacyPolygonAddress,
  getCachedPolygonLogs,
  loadWalletReferenceData,
  readCachedTokenMetadata,
  resolveCosmoIdentity,
} from "../../../lib/server/wallet-service";
import {
  loadAllApolloDrops,
  readCachedApolloCollections,
} from "../../../lib/server/apollo-service";

export const Route = createFileRoute("/api/wallet/lookup")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const q = (url.searchParams.get("q") ?? "").trim();
        if (!q) {
          return Response.json(
            { error: "Missing query parameter `q` (COSMO nickname or 0x wallet address)." },
            { status: 400 },
          );
        }

        try {
          const identity = await resolveCosmoIdentity(q);
          if (!identity) {
            return Response.json(
              {
                error: `No COSMO user found for "${q}". Check spelling (COSMO nicknames are exact) or paste a 0x wallet address.`,
              },
              { status: 404 },
            );
          }

          const db = createWalletDb(env.DB);
          const abstractRpc = env.ABSTRACT_RPC_URL || "https://api.mainnet.abs.xyz";

          const [{ base, abstract, needsBaseRefresh }, refData, apolloDrops] = await Promise.all([
            loadWalletHistory(identity, abstractRpc, env.SNAPSHOTS),
            loadWalletReferenceData(db),
            loadAllApolloDrops(db),
          ]);

          const warnings: string[] = [];
          if (base && !base.openingTokenIds.length) {
            warnings.push("No Objekts migrated to this address. To check earlier activity, search your previous wallet address.");
          }
          if (base?.openingTokenIds.length && !abstract) {
            warnings.push("Base holdings are verified, but earlier wallet history could not be linked. Spend only includes Base activity.");
          }
          let polygonAddress: string | null = null;
          if (abstract?.migratedTokenIds.length) {
            polygonAddress = await detectLegacyPolygonAddress(
              abstract.migratedTokenIds,
            );
            if (!polygonAddress) warnings.push("The original Polygon wallet could not be verified. Earlier purchases are missing.");
          } else if (
            identity.inputType === "address" &&
            !base && !abstract && !needsBaseRefresh
          ) {
            // User may have pasted their old Polygon Ramper address directly
            polygonAddress = identity.address;
          }

          let polygonLogs = null;
          let polygonFromCache = false;
          if (polygonAddress) {
            polygonLogs = await getCachedPolygonLogs(db, polygonAddress);
            if (polygonLogs !== null) {
              polygonFromCache = true;
            }
          }

          // Gather all unique tokenIds known so far and read D1 metadata cache immediately
          const tokenIdSet = new Set<number>(base?.openingTokenIds);
          for (const l of base?.logs ?? []) tokenIdSet.add(l.tokenId);
          for (const l of abstract?.logs ?? []) tokenIdSet.add(l.tokenId);
          for (const l of polygonLogs ?? []) tokenIdSet.add(l.tokenId);

          const metaCache = await readCachedTokenMetadata(
            db,
            Array.from(tokenIdSet),
          );

          // Pre-read any already-cached per-collection Apollo supply & priceStats from D1 (0 external calls)
          const knownApolloSlugs = Array.from(
            new Set(
              Object.values(metaCache.found).map((m) =>
                toApolloSlug(m.season, m.memberName, m.collectionNo),
              ),
            ),
          );
          const apolloColsCache =
            knownApolloSlugs.length > 0
              ? await readCachedApolloCollections(db, knownApolloSlugs)
              : { found: {}, staleOrMissingSlugs: [] };

          return Response.json({
            identity,
            needsBaseRefresh: !!needsBaseRefresh,
            warnings,
            base,
            abstract: {
              address: abstract?.address ?? null,
              headBlock: abstract?.headBlock ?? null,
              logs: abstract?.logs ?? [],
              migratedTokenCount: abstract?.migratedTokenIds.length ?? 0,
            },
            polygon: {
              address: polygonAddress,
              linkedAutomatically:
                polygonAddress !== null && polygonAddress !== identity.address,
              loaded: polygonFromCache || (!polygonAddress && !abstract?.migratedTokenIds.length),
              fromCache: polygonFromCache,
              logs: polygonLogs ?? [],
              eras: POLYGON_ERAS.map((e) => ({ index: e.index, label: e.label })),
            },
            metadata: metaCache.found,
            missingTokenIds: metaCache.missingIds,
            unresolvedTokenIds: metaCache.uncachedIds,
            members: refData.members,
            curatedPrices: refData.curatedPrices,
            apolloDrops,
            apolloCollections: apolloColsCache.found,
          });
        } catch (err) {
          const message =
            err instanceof Error ? err.message : "Failed to load wallet history";
          return Response.json({ error: message }, { status: 500 });
        }
      },
    },
  },
});
