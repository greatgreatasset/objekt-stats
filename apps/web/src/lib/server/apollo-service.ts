import { leaseFence } from "./live-lease";
import { inArray } from "drizzle-orm";
import {
  apolloCollectionCache,
  apolloDropMetadata,
  type AppDatabase,
} from "@objekt-stats/db";
import {
  APOLLO_BASE_URL,
  classifyApolloProvenance,
  makeApolloDropKey,
  toApolloSlug,
  type ApolloCollectionStats,
  type ApolloDropProvenance,
  type ApolloMetadataApiResponse,
  type ProvenanceClass,
} from "@objekt-stats/stats";

const APOLLO_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface ApolloEnrichTarget {
  collectionOnly?: boolean;
  collectionSlug?: string;
  apolloSlug: string;
  dropKey: string;
  artistId: string;
  season: string;
  collectionNo: string;
  objektClass?: string;
  onOffline?: "online" | "offline";
  minExpectedCopies?: number;
}

function rowToDropProvenance(
  r: typeof apolloDropMetadata.$inferSelect,
): ApolloDropProvenance {
  return {
    dropKey: r.dropKey,
    sampleApolloSlug: r.sampleApolloSlug,
    artistId: r.artistId,
    season: r.season,
    collectionNo: r.collectionNo,
    description: r.description ?? null,
    eventSlug: r.eventSlug ?? null,
    eventName: r.eventName ?? null,
    eventType: r.eventType ?? null,
    eventDescription: r.eventDescription ?? null,
    twitterUrl: r.twitterUrl ?? null,
    eraSlug: r.eraSlug ?? null,
    eraName: r.eraName ?? null,
    eraImageUrl: r.eraImageUrl ?? null,
    provenanceClass: (r.provenanceClass as ProvenanceClass) || "unknown",
    passBillingMonth: r.passBillingMonth ?? null,
    passBillingLabel: r.passBillingLabel ?? null,
    isFreeDistribution: Boolean(r.isFreeDistribution),
    fetchedAt: r.fetchedAt,
  };
}

function rowToCollectionStats(
  r: typeof apolloCollectionCache.$inferSelect,
): ApolloCollectionStats {
  return {
    apolloSlug: r.apolloSlug,
    dropKey: r.dropKey,
    totalCopies: r.totalCopies,
    transferableCopies: r.transferableCopies,
    transferablePct: r.transferablePct,
    unobtainable: Boolean(r.unobtainable),
    description: r.description ?? null,
    eventSlug: r.eventSlug ?? null,
    eventName: r.eventName ?? null,
    eventType: r.eventType ?? null,
    eventDescription: r.eventDescription ?? null,
    twitterUrl: r.twitterUrl ?? null,
    eraSlug: r.eraSlug ?? null,
    eraName: r.eraName ?? null,
    eraImageUrl: r.eraImageUrl ?? null,
    medianPriceUsd: r.medianPriceUsd ?? null,
    minPriceUsd: r.minPriceUsd ?? null,
    maxPriceUsd: r.maxPriceUsd ?? null,
    listingCount: r.listingCount ?? null,
    priceUpdatedAt: r.priceUpdatedAt ?? null,
    fetchedAt: r.fetchedAt,
  };
}

/**
 * Loads all cached drop-level provenance records from D1 (`apollo_drop_metadata`).
 * Lightweight (~1k small rows) so `/wallet` immediately classifies free rewards & Pass+ drops.
 */
export async function loadAllApolloDrops(
  db: AppDatabase,
): Promise<Record<string, ApolloDropProvenance>> {
  const out: Record<string, ApolloDropProvenance> = {};
  try {
    const rows = await db.select().from(apolloDropMetadata);
    for (const r of rows) {
      out[r.dropKey] = rowToDropProvenance(r);
    }
  } catch {
    // Graceful fallback before migration is applied
  }
  return out;
}

/**
 * Loads cached per-member Apollo collection stats from D1 for a list of Apollo slugs.
 */
export async function readCachedApolloCollections(
  db: AppDatabase,
  apolloSlugs: string[],
): Promise<{
  found: Record<string, ApolloCollectionStats>;
  staleOrMissingSlugs: string[];
}> {
  const unique = Array.from(
    new Set(apolloSlugs.map((s) => s.trim().toLowerCase()).filter(Boolean)),
  );
  const found: Record<string, ApolloCollectionStats> = {};
  const freshSet = new Set<string>();
  const nowMs = Date.now();

  try {
    for (let i = 0; i < unique.length; i += 80) {
      const slice = unique.slice(i, i + 80);
      const rows = await db
        .select()
        .from(apolloCollectionCache)
        .where(inArray(apolloCollectionCache.apolloSlug, slice));

      for (const r of rows) {
        const stats = rowToCollectionStats(r);
        found[r.apolloSlug] = stats;
        const fetchedMs = Date.parse(r.fetchedAt);
        if (
          !Number.isNaN(fetchedMs) &&
          nowMs - fetchedMs < APOLLO_CACHE_TTL_MS
        ) {
          freshSet.add(r.apolloSlug);
        }
      }
    }
  } catch {
    // Table may not be migrated yet
  }

  const staleOrMissingSlugs = unique.filter((slug) => !freshSet.has(slug));
  return { found, staleOrMissingSlugs };
}

async function fetchSingleApolloMetadata(
  apolloSlug: string,
): Promise<ApolloMetadataApiResponse | null> {
  try {
    const res = await fetch(
      `${APOLLO_BASE_URL}/api/objekts/metadata/${encodeURIComponent(apolloSlug)}`,
      {
        headers: {
          "user-agent": "objekt-stats/1.0 (+https://objektstats.com)",
          accept: "application/json",
        },
        signal: AbortSignal.timeout(6_000),
      },
    );
    if (!res.ok) return null;
    return (await res.json()) as ApolloMetadataApiResponse;
  } catch {
    return null;
  }
}

/**
 * Read-through D1 cache wrapper around `https://apollo.cafe/api/objekts/metadata/{slug}`.
 * Respectfully caps external requests per call (`maxFetch`), fetches in small waves.
 * Only scheduled sync can publish provenance or change the evidence cache.
 */
export async function enrichApolloCollectionsWithCache(
  db: AppDatabase,
  targets: ApolloEnrichTarget[],
  maxFetch = 15,
  writer?: { db: D1Database; owner: string },
): Promise<{
  collections: Record<string, ApolloCollectionStats>;
  newDrops: Record<string, ApolloDropProvenance>;
  remainingSlugs: string[];
}> {
  const targetBySlug = new Map<string, ApolloEnrichTarget>();
  for (const t of targets) {
    const slug = t.apolloSlug.trim().toLowerCase();
    if (!slug) continue;
    if (!targetBySlug.has(slug)) {
      targetBySlug.set(slug, { ...t, apolloSlug: slug });
    }
  }

  const allSlugs = Array.from(targetBySlug.keys());
  if (allSlugs.length === 0) {
    return { collections: {}, newDrops: {}, remainingSlugs: [] };
  }

  const { found, staleOrMissingSlugs: baseStaleOrMissing } =
    await readCachedApolloCollections(db, allSlugs);

  // Also treat a cached Apollo row as stale if our live on-chain mint count already
  // exceeds its cached `totalCopies` (happens when Apollo was cached mid-drop),
  // with a short cooldown so large multi-card rounds cycle through all stale cards
  // instead of re-fetching the same batch on consecutive loads.
  const MIN_STALE_REFRESH_COOLDOWN_MS = 10 * 60 * 1000;
  const nowMs = Date.now();
  const staleSet = new Set(baseStaleOrMissing);
  for (const [slug, t] of targetBySlug.entries()) {
    const cached = found[slug];
    if (writer) staleSet.add(slug);
    if (
      cached &&
      t.minExpectedCopies !== undefined &&
      t.minExpectedCopies > 0 &&
      cached.totalCopies < t.minExpectedCopies
    ) {
      const fetchedMs = cached.fetchedAt ? Date.parse(cached.fetchedAt) : NaN;
      if (
        Number.isNaN(fetchedMs) ||
        nowMs - fetchedMs >= MIN_STALE_REFRESH_COOLDOWN_MS
      ) {
        staleSet.add(slug);
      }
    }
  }
  const staleOrMissingSlugs = allSlugs
    .filter((slug) => staleSet.has(slug))
    .sort((a, b) => {
      const ca = found[a];
      const cb = found[b];
      if (!ca) return cb ? -1 : 0;
      if (!cb) return 1;
      return (ca.fetchedAt ?? "").localeCompare(cb.fetchedAt ?? "");
    });

  const safeCap = Math.min(Math.max(0, maxFetch), 20);
  const toFetch = staleOrMissingSlugs.slice(0, safeCap);
  const remainingSlugs = staleOrMissingSlugs.slice(toFetch.length);

  const newlyFetchedCols: ApolloCollectionStats[] = [];
  const newlyFetchedDrops: ApolloDropProvenance[] = [];
  const seenDropKeys = new Set<string>();
  const now = new Date().toISOString();

  // Fetch politely in waves of 5
  for (let i = 0; i < toFetch.length; i += 5) {
    const wave = toFetch.slice(i, i + 5);
    const waveRes = await Promise.all(
      wave.map(async (slug) => ({
        slug,
        payload: await fetchSingleApolloMetadata(slug),
      })),
    );

    for (const { slug, payload } of waveRes) {
      if (
        !payload ||
        (payload.data?.collectionId && payload.data.collectionId !== slug)
      )
        continue;
      if (writer && payload.data?.collectionId !== slug) continue;
      const t = targetBySlug.get(slug)!;
      const ev = payload.data?.event ?? null;
      const era = ev?.era ?? null;
      if (
        [
          payload.data?.description,
          ev?.slug,
          ev?.name,
          ev?.eventType,
          ev?.description,
          ev?.twitterUrl,
          era?.slug,
          era?.name,
          era?.imageUrl,
          era?.spotifyAlbumArt,
          payload.priceStats?.updatedAt,
        ].some(
          (v) => v != null && (typeof v !== "string" || v.length > 8192),
        ) ||
        [
          payload.total,
          payload.transferable,
          payload.percentage,
          payload.priceStats?.medianPriceUsd,
          payload.priceStats?.minPriceUsd,
          payload.priceStats?.maxPriceUsd,
          payload.priceStats?.listingCount,
        ].some((v) => v != null && (!Number.isFinite(v) || v < 0))
      )
        continue;
      const desc = payload.data?.description?.trim() || null;
      if (writer && !desc && !ev?.slug?.trim() && !ev?.name?.trim()) continue;
      if (ev?.slug && !/^[a-z0-9][a-z0-9_-]*$/i.test(ev.slug)) continue;
      const dropKey = makeApolloDropKey(t.artistId, t.season, t.collectionNo);

      const colStats: ApolloCollectionStats = {
        apolloSlug: slug,
        dropKey,
        totalCopies: payload.total ?? 0,
        transferableCopies: payload.transferable ?? 0,
        transferablePct: payload.percentage ?? 0,
        unobtainable: Boolean(payload.unobtainable),
        description: desc,
        eventSlug: ev?.slug ?? null,
        eventName: ev?.name ?? null,
        eventType: ev?.eventType ?? null,
        eventDescription: ev?.description?.trim() || null,
        twitterUrl: ev?.twitterUrl ?? null,
        eraSlug: era?.slug ?? null,
        eraName: era?.name ?? null,
        eraImageUrl: era?.imageUrl ?? era?.spotifyAlbumArt ?? null,
        medianPriceUsd: payload.priceStats?.medianPriceUsd ?? null,
        minPriceUsd: payload.priceStats?.minPriceUsd ?? null,
        maxPriceUsd: payload.priceStats?.maxPriceUsd ?? null,
        listingCount: payload.priceStats?.listingCount ?? null,
        priceUpdatedAt: payload.priceStats?.updatedAt ?? null,
        fetchedAt: now,
      };

      found[slug] = colStats;
      newlyFetchedCols.push(colStats);

      if (!t.collectionOnly && (desc || ev) && !seenDropKeys.has(dropKey)) {
        seenDropKeys.add(dropKey);
        const onOffline: "online" | "offline" =
          t.onOffline ??
          (t.collectionNo.toUpperCase().endsWith("A") ? "offline" : "online");
        const classified = classifyApolloProvenance({
          artistId: t.artistId,
          season: t.season,
          collectionNo: t.collectionNo,
          objektClass: t.objektClass ?? null,
          onOffline,
          description: desc,
          eventSlug: ev?.slug ?? null,
          eventName: ev?.name ?? null,
          eventType: ev?.eventType ?? null,
          eventDescription: ev?.description?.trim() || null,
        });
        newlyFetchedDrops.push({
          dropKey,
          sampleApolloSlug: slug,
          artistId: t.artistId.toLowerCase(),
          season: t.season,
          collectionNo: t.collectionNo.toUpperCase(),
          description: desc,
          eventSlug: ev?.slug ?? null,
          eventName: ev?.name ?? null,
          eventType: ev?.eventType ?? null,
          eventDescription: ev?.description?.trim() || null,
          twitterUrl: ev?.twitterUrl ?? null,
          eraSlug: era?.slug ?? null,
          eraName: era?.name ?? null,
          eraImageUrl: era?.imageUrl ?? era?.spotifyAlbumArt ?? null,
          provenanceClass: classified.provenanceClass,
          passBillingMonth: classified.passBillingMonth,
          passBillingLabel: classified.passBillingLabel,
          isFreeDistribution: classified.isFreeDistribution,
          fetchedAt: now,
        });
      }
    }
  }

  const newDropsRecord = Object.fromEntries(
    newlyFetchedDrops.map((d) => [d.dropKey, d]),
  );
  if (writer && toFetch.length) {
    const rawD1 = writer.db;
    const batch = [leaseFence(rawD1, writer.owner)];
    for (const slug of toFetch) {
      const t = targetBySlug.get(slug)!;
      if (!t.collectionSlug) throw Error("Missing release review target");
      const fresh = newlyFetchedCols.find((c) => c.apolloSlug === slug);
      batch.push(
        fresh
          ? rawD1
              .prepare(
                `UPDATE release_reviews SET checked_at=unixepoch(),last_error=NULL,
              attempts=0,retry_at=unixepoch()+?,dirty=1 WHERE collection_slug=?`,
              )
              .bind(fresh.eventSlug ? 86400 : 3600, t.collectionSlug)
          : rawD1
              .prepare(
                `UPDATE release_reviews SET checked_at=unixepoch(),last_error='unavailable_or_invalid',
              retry_at=unixepoch()+CASE WHEN attempts=0 THEN 0 ELSE 60*(1 << min(8,attempts-1)) END,
              attempts=attempts+1 WHERE collection_slug=?`,
              )
              .bind(t.collectionSlug),
      );
    }
    const colStmt = rawD1.prepare(
      `INSERT OR REPLACE INTO apollo_collection_cache
          (apollo_slug, drop_key, total_copies, transferable_copies, transferable_pct, unobtainable, description, event_slug, event_name, event_type, event_description, twitter_url, era_slug, era_name, era_image_url, median_price_usd, min_price_usd, max_price_usd, listing_count, price_updated_at, fetched_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const c of newlyFetchedCols) {
      batch.push(
        colStmt.bind(
          c.apolloSlug,
          c.dropKey,
          c.totalCopies,
          c.transferableCopies,
          c.transferablePct,
          c.unobtainable ? 1 : 0,
          c.description,
          c.eventSlug,
          c.eventName,
          c.eventType,
          c.eventDescription,
          c.twitterUrl,
          c.eraSlug,
          c.eraName,
          c.eraImageUrl,
          c.medianPriceUsd,
          c.minPriceUsd,
          c.maxPriceUsd,
          c.listingCount,
          c.priceUpdatedAt,
          c.fetchedAt ?? now,
        ),
      );
    }

    const dropStmt = rawD1.prepare(
      `INSERT INTO apollo_drop_metadata
          (drop_key, sample_apollo_slug, artist_id, season, collection_no, description, event_slug, event_name, event_type, event_description, twitter_url, era_slug, era_name, era_image_url, provenance_class, pass_billing_month, pass_billing_label, is_free_distribution, fetched_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(drop_key) DO UPDATE SET
           description=excluded.description,event_slug=excluded.event_slug,event_name=excluded.event_name,
           event_type=excluded.event_type,event_description=excluded.event_description,twitter_url=excluded.twitter_url,
           era_slug=excluded.era_slug,era_name=excluded.era_name,era_image_url=excluded.era_image_url,
           provenance_class=excluded.provenance_class,pass_billing_month=excluded.pass_billing_month,
           pass_billing_label=excluded.pass_billing_label,is_free_distribution=excluded.is_free_distribution,
           fetched_at=excluded.fetched_at WHERE sample_apollo_slug=excluded.sample_apollo_slug`,
    );
    for (const d of newlyFetchedDrops) {
      batch.push(
        dropStmt.bind(
          d.dropKey,
          d.sampleApolloSlug,
          d.artistId,
          d.season,
          d.collectionNo,
          d.description,
          d.eventSlug,
          d.eventName,
          d.eventType,
          d.eventDescription,
          d.twitterUrl,
          d.eraSlug,
          d.eraName,
          d.eraImageUrl,
          d.provenanceClass,
          d.passBillingMonth,
          d.passBillingLabel,
          d.isFreeDistribution ? 1 : 0,
          d.fetchedAt ?? now,
        ),
      );
    }

    await rawD1.batch(batch);
  }

  return {
    collections: found,
    newDrops: newDropsRecord,
    remainingSlugs,
  };
}

// Each card has one vote. Listing-level prices are unavailable.
export function cardPrices(
  rows: Array<
    Pick<
      ApolloCollectionStats,
      "medianPriceUsd" | "priceUpdatedAt" | "fetchedAt"
    >
  >,
) {
  const priced = rows.filter(
    (r) => Number.isFinite(r.medianPriceUsd) && (r.medianPriceUsd ?? 0) > 0,
  );
  const prices = priced.map((r) => r.medianPriceUsd!).sort((a, b) => a - b);
  const middle = Math.floor(prices.length / 2);
  const oldest = (key: "priceUpdatedAt" | "fetchedAt") => {
    const times = priced.map((r) => Date.parse(r[key] ?? ""));
    if (!times.length || times.some((t) => !Number.isFinite(t))) return null;
    return new Date(Math.min(...times)).toISOString();
  };
  return {
    medianMarketPriceUsd: prices.length
      ? (prices[middle]! + prices[Math.floor((prices.length - 1) / 2)]!) / 2
      : null,
    pricedCards: prices.length,
    oldestPriceAt: oldest("priceUpdatedAt"),
    oldestFetchAt: oldest("fetchedAt"),
  };
}

export interface RoundApolloSupplySummary extends ReturnType<typeof cardPrices> {
  matchedCollections: number;
  totalCollections: number;
  totalCopies: number;
  transferableCopies: number;
  transferablePct: number | null;
  medianMarketPriceUsd: number | null;
  totalListings: number;
  byCollectionSlug: Record<string, ApolloCollectionStats>;
}

/**
 * Enriches a Sale Round's member collections with cached Apollo supply (`total`,
 * `transferable`, `percentage`) and secondary market `priceStats`.
 * Caps live Apollo calls at 12 per page load so Worker subrequest limits are never approached.
 */
export async function getRoundApolloSupply(
  db: AppDatabase,
  rawD1: D1Database,
  linkedCols: Array<{
    slug: string;
    artistId: string;
    season: string;
    rawMemberName: string;
    objektClass: string;
    collectionNo: string;
    onOffline: string;
    totalMints?: number;
  }>,
  maxLiveFetch = 12,
): Promise<RoundApolloSupplySummary> {
  const targets: Array<{ colSlug: string; target: ApolloEnrichTarget }> =
    linkedCols.map((c) => {
      const apolloSlug = toApolloSlug(
        c.season,
        c.rawMemberName,
        c.collectionNo,
      );
      return {
        colSlug: c.slug,
        target: {
          apolloSlug,
          dropKey: makeApolloDropKey(c.artistId, c.season, c.collectionNo),
          artistId: c.artistId,
          season: c.season,
          collectionNo: c.collectionNo,
          objektClass: c.objektClass,
          onOffline: c.onOffline === "offline" ? "offline" : "online",
          minExpectedCopies: c.totalMints,
        },
      };
    });

  const started = Date.now();
  const enriched = await enrichApolloCollectionsWithCache(
    db,
    targets.map((x) => x.target),
    maxLiveFetch,
  );

  // Page reads may warm supply, never author or replace release evidence.
  const supply = Object.values(enriched.collections).filter(
    (c) => c.fetchedAt && Date.parse(c.fetchedAt) >= started,
  );
  if (maxLiveFetch > 0 && supply.length) {
    const cache = rawD1.prepare(`INSERT INTO apollo_collection_cache
      (apollo_slug, drop_key, total_copies, transferable_copies, transferable_pct, unobtainable, fetched_at)
      VALUES (?,?,?,?,?,?,?) ON CONFLICT(apollo_slug) DO UPDATE SET
      total_copies=excluded.total_copies,transferable_copies=excluded.transferable_copies,
      transferable_pct=excluded.transferable_pct,unobtainable=excluded.unobtainable,fetched_at=excluded.fetched_at
      WHERE drop_key=excluded.drop_key AND fetched_at<excluded.fetched_at`);
    await rawD1
      .batch(
        supply.map((c) =>
          cache.bind(
            c.apolloSlug,
            c.dropKey,
            c.totalCopies,
            c.transferableCopies,
            c.transferablePct,
            Number(c.unobtainable),
            c.fetchedAt,
          ),
        ),
      )
      .catch(() => undefined);
  }
  const byCollectionSlug: Record<string, ApolloCollectionStats> = {};
  let matchedCollections = 0;
  let totalCopies = 0;
  let transferableCopies = 0;
  let totalListings = 0;

  for (const item of targets) {
    const stats = enriched.collections[item.target.apolloSlug];
    if (!stats || stats.totalCopies <= 0) continue;
    byCollectionSlug[item.colSlug] = stats;
    matchedCollections++;
    totalCopies += stats.totalCopies;
    transferableCopies += stats.transferableCopies;
    if (stats.listingCount !== null && stats.listingCount > 0) {
      totalListings += stats.listingCount;
    }
  }

  return {
    matchedCollections,
    totalCollections: targets.length,
    totalCopies,
    transferableCopies,
    transferablePct:
      totalCopies > 0
        ? Math.round((transferableCopies / totalCopies) * 10000) / 100
        : null,
    ...cardPrices(Object.values(byCollectionSlug)),
    totalListings,
    byCollectionSlug,
  };
}
