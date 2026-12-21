import { walletLimit } from "../../../lib/server/wallet-requests";
import { createFileRoute } from "@tanstack/react-router";
import { env } from "cloudflare:workers";
import { matchesMigration } from "../../../lib/base-history";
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
        const limited = walletLimit(request);
        if (limited) return limited;
        const url = new URL(request.url);
        const q = (url.searchParams.get("q") ?? "").trim();
        const scope = url.searchParams.get("chain") ?? "auto";
        if (q.length > 80 || (scope !== "auto" && scope !== "base" && scope !== "abstract" && scope !== "polygon") ||
            (scope !== "auto" && !/^0x[a-f0-9]{40}$/i.test(q))) {
          return Response.json({ error: "Use a wallet address for single-chain searches." }, { status: 400 });
        }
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
            loadWalletHistory(identity, abstractRpc, env.SNAPSHOTS, scope),
            loadWalletReferenceData(db),
            loadAllApolloDrops(db),
          ]);

          const warnings: string[] = [];
          if (scope === "auto" && base && !base.openingTokenIds.length && !abstract) {
            warnings.push("No Objekts migrated to this address. To check earlier activity, search your previous wallet address.");
          }
          if (scope === "auto" && base?.openingTokenIds.length && !abstract) {
            warnings.push("Base holdings are verified, but earlier wallet history could not be linked. Spend only includes Base activity.");
          }
          let polygonAddress: string | null = null;
          const expected = scope === "auto" ? abstract?.migratedTokenIds ?? [] : [];
          if (expected.length) {
            polygonAddress = await detectLegacyPolygonAddress(
              expected,
            );
            if (!polygonAddress) warnings.push("The original Polygon wallet could not be verified. Earlier purchases are missing.");
          } else if (
            (scope === "auto" || scope === "polygon") && identity.inputType === "address" &&
            !base && !abstract && !needsBaseRefresh
          ) {
            // User may have pasted their old Polygon Ramper address directly
            polygonAddress = identity.address;
          }

          let polygonLogs = null;
          let polygonFromCache = false;
          if (polygonAddress) {
            polygonLogs = await getCachedPolygonLogs(db, polygonAddress);
            if (polygonLogs && expected.length && !matchesMigration(polygonAddress, polygonLogs, expected)) {
              warnings.push("Polygon holdings do not match the migration. Polygon history was excluded.");
              polygonAddress = null;
              polygonLogs = null;
            }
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
              address: expected.length && !polygonFromCache ? null : polygonAddress,
              candidate: expected.length && !polygonFromCache ? polygonAddress : null,
              expected,
              linkedAutomatically: expected.length > 0 && polygonFromCache,
              loaded: polygonFromCache || (!polygonAddress && !expected.length),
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
          }, { headers: { "Cache-Control": "private, no-store" } });
        } catch (err) {
          const message =
            err instanceof Error ? err.message : "Failed to load wallet history";
          return Response.json({ error: message }, { status: 500 });
        }
      },
    },
  },
});
