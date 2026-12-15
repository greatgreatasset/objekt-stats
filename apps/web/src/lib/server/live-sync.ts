import { eq, inArray, sql } from "drizzle-orm";
import { refreshDropScheduleIfStale } from "./drop-schedule-service";
import { runLiveGravitySync } from "./live-gravity-sync";
import {
  COSMO_SPIN_ADDRESS,
  enrichMissingApolloDropsLive,
  processLiveSpinsAndPairMints,
  updateLiveSeasonalLeaderboards,
  type LiveResolvedMint,
  type LiveSpinLog,
} from "./live-leaderboards-spins";
import {
  apolloCollectionCache,
  apolloDropMetadata,
  collectionDailyMints,
  collections,
  createDb,
  memberTradeStats,
  members,
  pendingP2pTransfers,
  processedLiveMints,
  saleRoundCollections,
  saleRoundMemberStats,
  saleRounds,
  syncState,
  type AppDatabase,
} from "@objekt-stats/db";
import {
  applyApolloToRoundMeta,
  BASE_OBJEKT_CONTRACT,
  buildEnrichedRoundTitle,
  buildSoloRoundTitle,
  classifyApolloProvenance,
  classifyTradeSymmetry,
  computeArtistSeriesStats,
  computeMemberTradeRankings,
  detectTradesFromTransfers,
  isCleanSoloPremiumSwap,
  isDifferentMemberSoloEvent,
  isEligibleP2PTransfer,
  isRealisticAsymmetricSwap,
  isSameClassSwap,
  isSameEditionSoloSwap,
  makeApolloDropKey,
  makeWalletPairKey,
  shortenAddress,
  toApolloSlug,
  type ApolloDropProvenance,
  type P2PTransferEvent,
  type ProvenanceClass,
  type SaleRoundInput,
} from "@objekt-stats/stats";

const BASE_OBJEKT = BASE_OBJEKT_CONTRACT;
const BASE_FIRST_NATIVE_BLOCK = 67_373_256;
const BASE_FALLBACK_RPCS = [
  "https://base-rpc.publicnode.com",
  "https://base.gateway.tenderly.co",
] as const;
const ERC721_TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const ZERO_TOPIC =
  "0x0000000000000000000000000000000000000000000000000000000000000000";
const COSMO_API = "https://api.cosmo.fans";

function topicToAddress(topic: string): string {
  return "0x" + topic.slice(-40).toLowerCase();
}

interface RpcLog {
  blockNumber: string;
  transactionHash: string;
  logIndex: string;
  topics: string[];
  blockTimestamp?: string;
}

interface ParsedMeta {
  slug: string;
  collectionId: string;
  artistId: string;
  rawMember: string;
  season: string;
  objektClass: string;
  collectionNo: string;
  onOffline: "online" | "offline";
  imageUrl: string;
  backgroundColor: string;
}

function slugifyCollection(input: string): string {
  return input
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\w\s-]/g, "")
    .replace(/\s+/g, "-");
}

function normalizeMemberKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function inferAutoRoundGroup(
  artistId: string,
  season: string,
  objektClass: string,
  collectionNo: string,
  onOffline: "online" | "offline",
) {
  const numMatch = /^(\d+)/.exec(collectionNo);
  const num = numMatch ? Number(numMatch[1]) : 0;
  const suffix = onOffline === "offline" ? "physical" : "digital";
  const seasonLower = season.toLowerCase();

  if (objektClass === "Welcome" || collectionNo.toUpperCase() === "100Z") {
    return {
      slug: `${artistId}-${seasonLower}-welcome-100z`,
      title: `${season} Welcome Objekt (100Z)`,
      saleMechanic: "reward",
      includeInPopularity: false,
      unitPriceUsd: 0,
    };
  }
  if (objektClass === "Zero") {
    return {
      slug: `${artistId}-${seasonLower}-zero-${collectionNo.toLowerCase()}`,
      title: `${season} Zero Class (${collectionNo})`,
      saleMechanic: "reward",
      includeInPopularity: false,
      unitPriceUsd: null,
    };
  }
  if (objektClass === "Special" || (num >= 200 && num < 300)) {
    return {
      slug: `${artistId}-${seasonLower}-sco-${collectionNo.toLowerCase()}`,
      title: `${season} Special Class (${collectionNo})`,
      saleMechanic: "reward",
      includeInPopularity: false,
      unitPriceUsd: null,
    };
  }
  if (objektClass === "First" || (num >= 101 && num < 200)) {
    let editionLabel = collectionNo;
    let editionKey = collectionNo.toLowerCase();
    if (num >= 101 && num <= 108) {
      editionLabel = `1st Edition FCO (101–108${onOffline === "online" ? "Z" : "A"})`;
      editionKey = `fco-ed1-${suffix}`;
    } else if (num >= 109 && num <= 116) {
      editionLabel = `2nd Edition FCO (109–116${onOffline === "online" ? "Z" : "A"})`;
      editionKey = `fco-ed2-${suffix}`;
    } else if (num >= 117 && num <= 120) {
      editionLabel = `3rd Edition FCO (117–120${onOffline === "online" ? "Z" : "A"})`;
      editionKey = `fco-ed3-${suffix}`;
    }
    return {
      slug: `${artistId}-${seasonLower}-${editionKey}`,
      title: `${season} ${editionLabel}`,
      saleMechanic: onOffline === "offline" ? "physical_scan" : "member_select",
      includeInPopularity: onOffline === "online",
      unitPriceUsd: onOffline === "online" ? 3.29 : null,
    };
  }
  if (objektClass === "Double" || (num >= 300 && num < 400)) {
    return {
      slug: `${artistId}-${seasonLower}-dco-${collectionNo.toLowerCase()}`,
      title: `${season} DCO ${collectionNo}`,
      saleMechanic: onOffline === "offline" ? "physical_scan" : "member_select",
      includeInPopularity: onOffline === "online",
      unitPriceUsd: onOffline === "online" ? 3.29 : null,
    };
  }
  if (objektClass === "Premier" || (num >= 400 && num < 500)) {
    const colUpper = collectionNo.toUpperCase();
    const isSeasonalPremierReward = colUpper === "401Z" || colUpper === "402Z";
    return {
      slug: `${artistId}-${seasonLower}-pco-${collectionNo.toLowerCase()}`,
      title: `${season} PCO ${collectionNo}`,
      saleMechanic:
        onOffline === "offline"
          ? "physical_scan"
          : isSeasonalPremierReward
            ? "reward"
            : "member_select",
      includeInPopularity: onOffline === "online" && !isSeasonalPremierReward,
      unitPriceUsd:
        onOffline === "online" ? (isSeasonalPremierReward ? 0 : 3.29) : null,
    };
  }
  if (objektClass === "Motion" || (num >= 500 && num < 600)) {
    return {
      slug: `${artistId}-${seasonLower}-mco-${collectionNo.toLowerCase()}`,
      title: `${season} MCO ${collectionNo}`,
      saleMechanic: onOffline === "offline" ? "physical_scan" : "member_select",
      includeInPopularity: onOffline === "online",
      unitPriceUsd: onOffline === "online" ? 3.29 : null,
    };
  }
  if (objektClass === "Unit" || num >= 600) {
    return {
      slug: `${artistId}-${seasonLower}-unit-${collectionNo.toLowerCase()}`,
      title: `${season} Unit Objekt ${collectionNo}`,
      saleMechanic: onOffline === "offline" ? "physical_scan" : "unit_select",
      includeInPopularity: false,
      unitPriceUsd: onOffline === "online" ? 3.29 : null,
    };
  }
  return {
    slug: `${artistId}-${seasonLower}-${objektClass.toLowerCase()}-${collectionNo.toLowerCase()}`,
    title: `${season} ${objektClass} ${collectionNo}`,
    saleMechanic: onOffline === "offline" ? "physical_scan" : "member_select",
    includeInPopularity: onOffline === "online",
    unitPriceUsd: onOffline === "online" ? 3.29 : null,
  };
}

async function rpc<T>(
  rpcUrls: string | readonly string[],
  method: string,
  params: unknown[],
): Promise<T> {
  const urls = Array.isArray(rpcUrls) ? rpcUrls : [rpcUrls];
  let lastErr: Error | null = null;
  for (const rpcUrl of urls) {
    try {
      const res = await fetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) {
        lastErr = new Error(`RPC HTTP ${res.status} on ${method}`);
        continue;
      }
      const json = (await res.json()) as {
        result?: T;
        error?: { message: string };
      };
      if (json.error) {
        const err = new Error(`RPC error: ${json.error.message}`);
        // Propagate deterministic log-range limits immediately so adaptive halving triggers
        if (isRpcRangeLimitError(err.message)) {
          throw err;
        }
        lastErr = err;
        continue;
      }
      return json.result as T;
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      if (isRpcRangeLimitError(e.message)) {
        throw e;
      }
      lastErr = e;
    }
  }
  throw lastErr ?? new Error(`RPC failed on ${method}`);
}

type FetchMetaResult =
  | { kind: "ok"; meta: ParsedMeta }
  | { kind: "not_found" }
  | { kind: "error" };

async function fetchMetaV3Detailed(tokenId: number): Promise<FetchMetaResult> {
  try {
    const res = await fetch(
      `${COSMO_API}/bff/v3/objekts/nft-metadata/${tokenId}`,
      {
        headers: {
          "user-agent": "objektstats.com (live-sync)",
          accept: "application/json",
        },
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (res.status === 404) return { kind: "not_found" };
    if (!res.ok) return { kind: "error" };
    const raw = (await res.json()) as {
      image?: string;
      background_color?: string;
      attributes?: Array<{ trait_type: string; value: string | number }>;
    };
    const attrs = new Map<string, string>();
    for (const a of raw.attributes ?? []) {
      attrs.set(a.trait_type.toLowerCase(), String(a.value).trim());
    }
    const rawArtist = attrs.get("artist") ?? "";
    const rawMember = attrs.get("member") ?? "";
    const season = attrs.get("season") ?? "";
    const objektClass = attrs.get("class") ?? "";
    const collectionNo = attrs.get("collection") ?? "";
    if (!rawArtist || !season || !collectionNo) return { kind: "not_found" };

    const lowerArtist = rawArtist.toLowerCase();
    const artistId =
      lowerArtist === "triples"
        ? "triples"
        : lowerArtist === "artms"
          ? "artms"
          : lowerArtist;
    const collectionId =
      `${season} ${rawMember || rawArtist} ${collectionNo}`.trim();
    const slug = slugifyCollection(`${artistId}-${collectionId}`);
    const onOffline: "online" | "offline" = collectionNo
      .toUpperCase()
      .includes("Z")
      ? "online"
      : "offline";

    return {
      kind: "ok",
      meta: {
        slug,
        collectionId,
        artistId,
        rawMember: rawMember || rawArtist,
        season,
        objektClass: objektClass || "First",
        collectionNo,
        onOffline,
        imageUrl: raw.image ?? "",
        backgroundColor: raw.background_color ?? "#09090b",
      },
    };
  } catch {
    return { kind: "error" };
  }
}

async function fetchMetaV3(tokenId: number): Promise<ParsedMeta | null> {
  const res = await fetchMetaV3Detailed(tokenId);
  return res.kind === "ok" ? res.meta : null;
}

/**
 * Recomputes `sale_rounds`, `sale_round_collections`, and `sale_round_member_stats`
 * directly from D1's `collections` table so edge cron sync stays 100% consistent.
 * Preserves existing curated (non-auto-detected) round titles/mechanics if present.
 */
export async function recomputeSaleRoundsInD1(
  db: AppDatabase,
  rawD1: D1Database,
  dirtyRounds?: Set<string>,
  dirtySeasonsHint?: Set<string>,
  dirtyCollectionSlugs?: Set<string>,
) {
  const allMembers = await db.select().from(members);
  const memberTotalsByArtist = new Map<string, number>();
  const memberNameById = new Map<string, string>();
  const artistMemberNames = new Map<string, string[]>();
  for (const m of allMembers) {
    memberTotalsByArtist.set(
      m.artistId,
      (memberTotalsByArtist.get(m.artistId) ?? 0) + 1,
    );
    memberNameById.set(m.id, m.name);
    const list = artistMemberNames.get(m.artistId) ?? [];
    list.push(m.name);
    if (m.cosmoName && m.cosmoName !== m.name) list.push(m.cosmoName);
    artistMemberNames.set(m.artistId, list);
  }

  const existingRounds = await db.select().from(saleRounds);
  const curatedMetaBySlug = new Map(
    existingRounds
      .filter((r) => !r.isAutoDetected)
      .map((r) => [r.slug, r]),
  );

  // Load cached Apollo drop provenance so live cron upserts preserve/apply event titles & popularity exclusions
  const apolloDropMap = new Map<string, ApolloDropProvenance>();
  try {
    const dropRows = await db.select().from(apolloDropMetadata);
    for (const d of dropRows) {
      apolloDropMap.set(d.dropKey, {
        dropKey: d.dropKey,
        sampleApolloSlug: d.sampleApolloSlug,
        artistId: d.artistId,
        season: d.season,
        collectionNo: d.collectionNo,
        description: d.description ?? null,
        eventSlug: d.eventSlug ?? null,
        eventName: d.eventName ?? null,
        eventType: d.eventType ?? null,
        eventDescription: d.eventDescription ?? null,
        twitterUrl: d.twitterUrl ?? null,
        eraSlug: d.eraSlug ?? null,
        eraName: d.eraName ?? null,
        eraImageUrl: d.eraImageUrl ?? null,
        provenanceClass: (d.provenanceClass as ProvenanceClass) || "unknown",
        passBillingMonth: d.passBillingMonth ?? null,
        passBillingLabel: d.passBillingLabel ?? null,
        isFreeDistribution: Boolean(d.isFreeDistribution),
        fetchedAt: d.fetchedAt,
      });
    }
  } catch {
    // Graceful before migration
  }

  // When live-sync touches only 1-5 active rounds, skip loading all 20k historical collections.
  // Always include `dirtySeasonsHint` so brand-new rounds (not yet in `sale_rounds`) never have their season omitted!
  const dirtySeasons = new Set<string>(dirtySeasonsHint ?? []);
  const existingRoundBySlug = new Map(existingRounds.map((r) => [r.slug, r]));
  let hasUnknownSeasonRound = false;
  if (dirtyRounds && dirtyRounds.size > 0) {
    for (const slug of dirtyRounds) {
      const ex = existingRoundBySlug.get(slug);
      if (ex) {
        dirtySeasons.add(ex.season);
      } else if (!dirtySeasonsHint || dirtySeasonsHint.size === 0) {
        hasUnknownSeasonRound = true;
      }
    }
  }

  const allCols =
    dirtyRounds &&
    dirtyRounds.size > 0 &&
    !hasUnknownSeasonRound &&
    dirtySeasons.size > 0 &&
    dirtySeasons.size <= 10
      ? await db
          .select()
          .from(collections)
          .where(inArray(collections.season, Array.from(dirtySeasons)))
      : await db.select().from(collections);

  // Also load per-collection Apollo cache rows so member-specific solo events sharing
  // a collectionNo (e.g. Atom02 HeeJin 347Z vs HaSeul 347Z) resolve independently.
  const apolloColMap = new Map<string, typeof apolloCollectionCache.$inferSelect>();
  try {
    const colApolloSlugs = Array.from(
      new Set(
        allCols
          .filter(
            (c) =>
              c.memberId &&
              c.totalMints > 0 &&
              (c.artistId === "triples" || c.artistId === "artms"),
          )
          .map((c) => toApolloSlug(c.season, c.rawMemberName, c.collectionNo))
          .filter(Boolean),
      ),
    );
    for (let i = 0; i < colApolloSlugs.length; i += 80) {
      const rows = await db
        .select()
        .from(apolloCollectionCache)
        .where(
          inArray(
            apolloCollectionCache.apolloSlug,
            colApolloSlugs.slice(i, i + 80),
          ),
        );
      for (const r of rows) {
        apolloColMap.set(r.apolloSlug, r);
      }
    }
  } catch {
    // Graceful if apollo_collection_cache is unavailable
  }

  const resolveColApolloProvenance = (
    col: (typeof allCols)[number],
  ): ApolloDropProvenance | null => {
    const onOffline: "online" | "offline" =
      col.onOffline === "offline" ? "offline" : "online";
    const dropKey = makeApolloDropKey(col.artistId, col.season, col.collectionNo);
    const apolloSlug = toApolloSlug(col.season, col.rawMemberName, col.collectionNo);
    const cachedCol = apolloColMap.get(apolloSlug);
    if (
      cachedCol &&
      (cachedCol.eventSlug || cachedCol.eventName || cachedCol.description)
    ) {
      const classified = classifyApolloProvenance({
        artistId: col.artistId,
        season: col.season,
        collectionNo: col.collectionNo,
        objektClass: col.objektClass,
        onOffline,
        description: cachedCol.description ?? null,
        eventSlug: cachedCol.eventSlug ?? null,
        eventName: cachedCol.eventName ?? null,
        eventType: cachedCol.eventType ?? null,
        eventDescription: cachedCol.eventDescription ?? null,
      });
      return {
        dropKey,
        sampleApolloSlug: apolloSlug,
        artistId: col.artistId,
        season: col.season,
        collectionNo: col.collectionNo.toUpperCase(),
        description: cachedCol.description ?? null,
        eventSlug: cachedCol.eventSlug ?? null,
        eventName: cachedCol.eventName ?? null,
        eventType: cachedCol.eventType ?? null,
        eventDescription: cachedCol.eventDescription ?? null,
        twitterUrl: cachedCol.twitterUrl ?? null,
        eraSlug: cachedCol.eraSlug ?? null,
        eraName: cachedCol.eraName ?? null,
        eraImageUrl: cachedCol.eraImageUrl ?? null,
        provenanceClass: classified.provenanceClass,
        passBillingMonth: classified.passBillingMonth,
        passBillingLabel: classified.passBillingLabel,
        isFreeDistribution: classified.isFreeDistribution,
        fetchedAt: cachedCol.fetchedAt,
      };
    }

    const dropProv = apolloDropMap.get(dropKey) ?? null;
    if (!dropProv) return null;
    const memberNames = artistMemberNames.get(col.artistId) ?? [];
    if (
      isDifferentMemberSoloEvent({
        rawMember: col.rawMemberName,
        eventSlug: dropProv.eventSlug,
        eventName: dropProv.eventName,
        artistMemberNames: memberNames,
      })
    ) {
      return null;
    }
    return dropProv;
  };

  interface RoundAcc {
    slug: string;
    artistId: string;
    title: string;
    season: string;
    objektClass: string;
    onOffline: "online" | "offline";
    saleMechanic: string;
    startAt: string;
    endAt: string;
    unitPriceUsd: number | null;
    includeInPopularity: boolean;
    isAutoDetected: boolean;
    isSolo: boolean;
    soloMemberId: string | null;
    soloMemberName: string | null;
    provenanceClass: ProvenanceClass;
    notes: string | null;
    apolloEventSlug: string | null;
    apolloEventName: string | null;
    apolloEventType: string | null;
    apolloEraName: string | null;
    apolloTwitterUrl: string | null;
    apolloDescription: string | null;
    collectionSlugs: string[];
    collectionNos: Set<string>;
    componentAutoSlugs: Set<string>;
    memberMints: Map<string, number>;
    memberUniqueBuyers: Map<string, number>;
  }

  const rounds = new Map<string, RoundAcc>();

  // First pass: detect 1-member solo drops & member-specific collectionNo collisions
  // (e.g. Atom02 HeeJin 347Z vs HaSeul 347Z, Divine02 SeoAh 308–310Z).
  const eligibleCols = allCols.filter(
    (col) =>
      Boolean(col.memberId) &&
      col.totalMints > 0 &&
      (col.artistId === "triples" || col.artistId === "artms"),
  );
  const colPrepared = eligibleCols.map((col) => {
    const onOffline: "online" | "offline" =
      col.onOffline === "offline" ? "offline" : "online";
    const auto = inferAutoRoundGroup(
      col.artistId,
      col.season,
      col.objektClass,
      col.collectionNo,
      onOffline,
    );
    const apolloProv = resolveColApolloProvenance(col);
    return { col, onOffline, auto, apolloProv };
  });

  const membersByAutoSlug = new Map<string, Set<string>>();
  const eventSlugsByAutoSlug = new Map<string, Set<string>>();
  const membersBySeasonEvent = new Map<string, Set<string>>();
  for (const item of colPrepared) {
    const memId = item.col.memberId!;
    const aMem = membersByAutoSlug.get(item.auto.slug) ?? new Set<string>();
    aMem.add(memId);
    membersByAutoSlug.set(item.auto.slug, aMem);

    if (item.apolloProv?.eventSlug) {
      const aEv = eventSlugsByAutoSlug.get(item.auto.slug) ?? new Set<string>();
      aEv.add(item.apolloProv.eventSlug);
      eventSlugsByAutoSlug.set(item.auto.slug, aEv);

      const seKey = `${item.col.artistId}|${item.col.season}|${item.apolloProv.eventSlug}`;
      const seMem = membersBySeasonEvent.get(seKey) ?? new Set<string>();
      seMem.add(memId);
      membersBySeasonEvent.set(seKey, seMem);
    }
  }

  // Preserve exact deduplicated unique buyers & top-wallet share from deep indexer where available
  const existingRoundStats =
    dirtyRounds && dirtyRounds.size > 0 && dirtyRounds.size <= 40
      ? await db
          .select()
          .from(saleRoundMemberStats)
          .where(inArray(saleRoundMemberStats.roundSlug, Array.from(dirtyRounds)))
      : await db.select().from(saleRoundMemberStats);
  const existingStatByKey = new Map(
    existingRoundStats.map((s) => [`${s.roundSlug}|${s.memberId}`, s]),
  );
  const existingRoundBuyers = new Map(
    existingRounds.map((r) => [r.slug, r.uniqueBuyers]),
  );

  for (const { col, onOffline, auto, apolloProv } of colPrepared) {
    const memberId = col.memberId!;
    const curated = curatedMetaBySlug.get(auto.slug);
    const isSoloEligibleClass =
      col.objektClass !== "First" &&
      col.objektClass !== "Welcome" &&
      col.objektClass !== "Special" &&
      col.objektClass !== "Zero";
    const autoMembers = membersByAutoSlug.get(auto.slug);
    const autoEvents = eventSlugsByAutoSlug.get(auto.slug);
    const seasonEventMembers = apolloProv?.eventSlug
      ? membersBySeasonEvent.get(
          `${col.artistId}|${col.season}|${apolloProv.eventSlug}`,
        )
      : null;
    const isSoloEvent = Boolean(
      apolloProv?.eventSlug &&
        seasonEventMembers &&
        seasonEventMembers.size === 1,
    );
    const isMultiEventCollision = Boolean(
      !curated &&
        isSoloEligibleClass &&
        autoEvents &&
        autoEvents.size >= 2 &&
        isSoloEvent,
    );
    const isSoloCollection = Boolean(
      !curated &&
        isSoloEligibleClass &&
        ((autoMembers?.size ?? 0) === 1 || isMultiEventCollision),
    );

    // Avoid creating transient solo rounds on the very first 1–9 untagged mints of a
    // brand-new multi-member drop before member #2 or Apollo event metadata arrives.
    if (isSoloCollection && !apolloProv?.eventSlug && col.totalMints < 10) {
      continue;
    }

    const baseTitle = curated?.title ?? auto.title;
    const baseMechanic = curated?.saleMechanic ?? auto.saleMechanic;
    const basePop = curated?.includeInPopularity ?? auto.includeInPopularity;
    const basePrice = curated?.unitPriceUsd ?? auto.unitPriceUsd;

    const apolloAdjusted = apolloProv
      ? applyApolloToRoundMeta({
          objektClass: col.objektClass,
          onOffline,
          baseSaleMechanic: baseMechanic,
          baseIncludeInPopularity: basePop,
          baseUnitPriceUsd: basePrice,
          provenance: apolloProv,
        })
      : {
          saleMechanic: baseMechanic,
          includeInPopularity: basePop,
          unitPriceUsd: basePrice,
        };

    const soloSaleMechanic =
      isSoloCollection &&
      (apolloAdjusted.saleMechanic === "member_select" ||
        apolloAdjusted.saleMechanic === "unit_select")
        ? "solo_select"
        : apolloAdjusted.saleMechanic;

    let key = curated?.slug ?? auto.slug;
    if (isSoloCollection) {
      const isBonusBucket =
        soloSaleMechanic === "reward" &&
        (apolloProv?.eventType ?? "").toLowerCase() === "shop";
      const classSuffix =
        col.objektClass !== "Double"
          ? `-${col.objektClass.toLowerCase()}`
          : "";
      const offSuffix = onOffline === "offline" ? "-physical" : "";
      const bonusSuffix = isBonusBucket ? "-bonus" : "";
      if (isSoloEvent && apolloProv?.eventSlug) {
        key = `${col.artistId}-${col.season.toLowerCase()}-solo-${slugifyCollection(apolloProv.eventSlug)}${classSuffix}${offSuffix}${bonusSuffix}`;
      } else {
        const memSlug = slugifyCollection(
          memberNameById.get(memberId) ?? col.rawMemberName,
        );
        key = `${col.artistId}-${col.season.toLowerCase()}-solo-${memSlug}-${col.collectionNo.toLowerCase()}${offSuffix}`;
      }
    }

    let acc = rounds.get(key);
    const firstTs = col.firstMintAt ?? col.updatedAt;
    const lastTs = col.lastMintAt ?? col.updatedAt;

    if (!acc) {
      const enrichedTitle = isSoloCollection
        ? buildSoloRoundTitle({
            memberName: memberNameById.get(memberId) ?? col.rawMemberName,
            season: col.season,
            objektClass: col.objektClass,
            collectionNos: [col.collectionNo],
            apolloEventName: apolloProv?.eventName ?? null,
            apolloDescription: apolloProv?.description ?? null,
            provenanceClass: apolloProv?.provenanceClass ?? "unknown",
          })
        : apolloProv
          ? buildEnrichedRoundTitle({
              fallbackTitle: baseTitle,
              season: col.season,
              objektClass: col.objektClass,
              collectionNo: col.collectionNo,
              apolloEventName: apolloProv.eventName,
              apolloDescription: apolloProv.description,
              provenanceClass: apolloProv.provenanceClass,
            })
          : baseTitle;

      acc = {
        slug: key,
        artistId: col.artistId,
        title: enrichedTitle,
        season: col.season,
        objektClass: col.objektClass,
        onOffline,
        saleMechanic: isSoloCollection
          ? soloSaleMechanic
          : apolloAdjusted.saleMechanic,
        startAt: firstTs,
        endAt: lastTs,
        unitPriceUsd: apolloAdjusted.unitPriceUsd,
        includeInPopularity: isSoloCollection
          ? false
          : apolloAdjusted.includeInPopularity,
        isAutoDetected: curated ? false : true,
        isSolo: isSoloCollection,
        soloMemberId: isSoloCollection ? memberId : null,
        soloMemberName: isSoloCollection
          ? (memberNameById.get(memberId) ?? col.rawMemberName)
          : null,
        provenanceClass: apolloProv?.provenanceClass ?? "unknown",
        notes: curated?.notes ?? apolloProv?.description ?? null,
        apolloEventSlug:
          apolloProv?.eventSlug ?? curated?.apolloEventSlug ?? null,
        apolloEventName:
          apolloProv?.eventName ?? curated?.apolloEventName ?? null,
        apolloEventType:
          apolloProv?.eventType ?? curated?.apolloEventType ?? null,
        apolloEraName: apolloProv?.eraName ?? curated?.apolloEraName ?? null,
        apolloTwitterUrl:
          apolloProv?.twitterUrl ?? curated?.apolloTwitterUrl ?? null,
        apolloDescription:
          apolloProv?.description ?? curated?.apolloDescription ?? null,
        collectionSlugs: [],
        collectionNos: new Set<string>(),
        componentAutoSlugs: new Set<string>(),
        memberMints: new Map(),
        memberUniqueBuyers: new Map(),
      };
      rounds.set(key, acc);
    }

    acc.collectionSlugs.push(col.slug);
    acc.collectionNos.add(col.collectionNo.toUpperCase());
    acc.componentAutoSlugs.add(auto.slug);
    acc.memberMints.set(
      memberId,
      (acc.memberMints.get(memberId) ?? 0) + col.totalMints,
    );
    acc.memberUniqueBuyers.set(
      memberId,
      Math.max(acc.memberUniqueBuyers.get(memberId) ?? 0, col.uniqueMinters),
    );
    if (firstTs < acc.startAt) acc.startAt = firstTs;
    if (lastTs > acc.endAt) acc.endAt = lastTs;
  }

  // Finalize multi-card solo round titles (e.g. "SeoAh My Destiny Sonyo (Divine02 308–310Z)")
  for (const r of rounds.values()) {
    if (r.isSolo && r.soloMemberName) {
      r.title = buildSoloRoundTitle({
        memberName: r.soloMemberName,
        season: r.season,
        objektClass: r.objektClass,
        collectionNos: Array.from(r.collectionNos),
        apolloEventName: r.apolloEventName,
        apolloDescription: r.apolloDescription,
        provenanceClass: r.provenanceClass,
      });
    }
  }

  const validRounds = Array.from(rounds.values()).filter((r) => {
    const eligible = r.memberMints.size >= 2 || (r.isSolo && r.memberMints.size === 1);
    if (!eligible) return false;
    if (!dirtyRounds || dirtyRounds.size === 0) return true;
    if (dirtyRounds.has(r.slug)) return true;
    for (const autoSlug of r.componentAutoSlugs) {
      if (dirtyRounds.has(autoSlug)) return true;
    }
    if (dirtyCollectionSlugs && dirtyCollectionSlugs.size > 0) {
      if (r.collectionSlugs.some((cSlug) => dirtyCollectionSlugs.has(cSlug))) {
        return true;
      }
    }
    return false;
  });

  // Load any previously persisted stats for valid solo/recomputed slugs not covered by dirtyRounds
  const extraStatSlugs = validRounds
    .map((r) => r.slug)
    .filter((slug) => !dirtyRounds || !dirtyRounds.has(slug));
  if (extraStatSlugs.length > 0 && dirtyRounds && dirtyRounds.size > 0) {
    for (let i = 0; i < extraStatSlugs.length; i += 40) {
      const rows = await db
        .select()
        .from(saleRoundMemberStats)
        .where(
          inArray(
            saleRoundMemberStats.roundSlug,
            extraStatSlugs.slice(i, i + 40),
          ),
        );
      for (const s of rows) {
        existingStatByKey.set(`${s.roundSlug}|${s.memberId}`, s);
      }
    }
  }

  for (const r of validRounds) {
    const fullCount = memberTotalsByArtist.get(r.artistId) ?? 24;
    if (r.isSolo) {
      r.includeInPopularity = false;
      continue;
    }
    if (
      r.isAutoDetected &&
      r.saleMechanic === "member_select" &&
      r.memberMints.size <= Math.floor(fullCount * 0.6)
    ) {
      r.saleMechanic = "unit_select";
    }
  }

  // Load exact deduplicated unique buyers & top-wallet counts from rolling `live_round_buyers` ledger
  const exactRoundBuyersMap = new Map<string, number>();
  const exactMemberBuyersMap = new Map<
    string,
    { uniqueBuyers: number; topBuyerMints: number }
  >();
  if (validRounds.length > 0) {
    try {
      const groupTargetSlugs = validRounds
        .filter((r) => !r.isSolo)
        .map((r) => r.slug);
      for (let i = 0; i < groupTargetSlugs.length; i += 40) {
        const slice = groupTargetSlugs.slice(i, i + 40);
        const placeholders = slice.map(() => "?").join(", ");
        const [roundRes, memberRes] = await rawD1.batch([
          rawD1
            .prepare(
              `SELECT round_slug, COUNT(DISTINCT wallet) AS cnt
               FROM live_round_buyers
               WHERE round_slug IN (${placeholders})
               GROUP BY round_slug`,
            )
            .bind(...slice),
          rawD1
            .prepare(
              `SELECT round_slug, member_id, COUNT(*) AS cnt, MAX(mint_count) AS top_mints
               FROM live_round_buyers
               WHERE round_slug IN (${placeholders})
               GROUP BY round_slug, member_id`,
            )
            .bind(...slice),
        ]);
        for (const row of (roundRes?.results ?? []) as Array<{
          round_slug: string;
          cnt: number;
        }>) {
          exactRoundBuyersMap.set(row.round_slug, Number(row.cnt ?? 0));
        }
        for (const row of (memberRes?.results ?? []) as Array<{
          round_slug: string;
          member_id: string;
          cnt: number;
          top_mints: number;
        }>) {
          exactMemberBuyersMap.set(`${row.round_slug}|${row.member_id}`, {
            uniqueBuyers: Number(row.cnt ?? 0),
            topBuyerMints: Number(row.top_mints ?? 0),
          });
        }
      }

      // Deduplicate solo rounds across all their component collectionNos (`308Z + 309Z + 310Z`)
      // filtered by `member_id` so reused collectionNos (e.g. HeeJin vs HaSeul 347Z) never collide.
      const soloRounds = validRounds.filter((r) => r.isSolo && r.soloMemberId);
      for (const r of soloRounds) {
        const lookupSlugs = Array.from(
          new Set([r.slug, ...r.componentAutoSlugs]),
        );
        if (lookupSlugs.length === 0) continue;
        const placeholders = lookupSlugs.map(() => "?").join(", ");
        const soloRes = await rawD1
          .prepare(
            `SELECT COUNT(*) AS cnt, MAX(wallet_mints) AS top_mints
             FROM (
               SELECT wallet, SUM(mint_count) AS wallet_mints
               FROM live_round_buyers
               WHERE round_slug IN (${placeholders}) AND member_id = ?
               GROUP BY wallet
             )`,
          )
          .bind(...lookupSlugs, r.soloMemberId!)
          .first<{ cnt: number | null; top_mints: number | null }>();
        const cnt = Number(soloRes?.cnt ?? 0);
        const topMints = Number(soloRes?.top_mints ?? 0);
        if (cnt > 0) {
          exactRoundBuyersMap.set(r.slug, cnt);
          exactMemberBuyersMap.set(`${r.slug}|${r.soloMemberId!}`, {
            uniqueBuyers: cnt,
            topBuyerMints: topMints,
          });
        }
      }
    } catch {
      // Graceful before migration 0014 is applied
    }
  }

  const statsByRound = new Map<
    string,
    ReturnType<typeof computeArtistSeriesStats> extends Map<string, infer V> ? V : never
  >();

  for (const artistId of ["triples", "artms"] as const) {
    const artistDirtyRounds = validRounds.filter((r) => r.artistId === artistId);
    if (artistDirtyRounds.length === 0) continue;

    const dirtySlugSet = new Set(artistDirtyRounds.map((r) => r.slug));

    // Include recent historical popularity rounds as context so incremental live ticks
    // compute exact rank deltas, rolling 5/10 baselines, and anomaly flags instead of
    // running on a 1-round vacuum.
    const historyRoundsMeta = existingRounds
      .filter(
        (r) =>
          r.artistId === artistId &&
          r.includeInPopularity &&
          !dirtySlugSet.has(r.slug),
      )
      .sort((a, b) => b.startAt.localeCompare(a.startAt))
      .slice(0, 30);

    const historyStatsBySlug = new Map<
      string,
      Array<{
        memberId: string;
        mintCount: number;
        uniqueBuyers: number;
        topBuyerSharePct: number | null;
      }>
    >();
    if (historyRoundsMeta.length > 0) {
      const historySlugs = historyRoundsMeta.map((r) => r.slug);
      const histRows = await db
        .select({
          roundSlug: saleRoundMemberStats.roundSlug,
          memberId: saleRoundMemberStats.memberId,
          mintCount: saleRoundMemberStats.mintCount,
          uniqueBuyers: saleRoundMemberStats.uniqueBuyers,
          topBuyerSharePct: saleRoundMemberStats.topBuyerSharePct,
        })
        .from(saleRoundMemberStats)
        .where(inArray(saleRoundMemberStats.roundSlug, historySlugs));

      for (const row of histRows) {
        const arr = historyStatsBySlug.get(row.roundSlug) ?? [];
        arr.push(row);
        historyStatsBySlug.set(row.roundSlug, arr);
      }
    }

    const historyInputs: SaleRoundInput[] = historyRoundsMeta
      .map((r) => {
        const rows = historyStatsBySlug.get(r.slug) ?? [];
        return {
          slug: r.slug,
          artistId: r.artistId,
          startAt: r.startAt,
          includeInPopularity: true,
          memberMints: rows.map((row) => ({
            memberId: row.memberId,
            mintCount: row.mintCount,
            uniqueBuyers: row.uniqueBuyers,
            topBuyerMints:
              row.topBuyerSharePct !== null && row.topBuyerSharePct !== undefined
                ? Math.round((row.topBuyerSharePct / 100) * row.mintCount)
                : undefined,
          })),
        };
      })
      .filter((r) => r.memberMints.length >= 2);

    const dirtyInputs: SaleRoundInput[] = artistDirtyRounds.map((r) => ({
      slug: r.slug,
      artistId: r.artistId,
      startAt: r.startAt,
      includeInPopularity: r.includeInPopularity,
      memberMints: Array.from(r.memberMints.entries()).map(
        ([memberId, mintCount]) => {
          const prev = existingStatByKey.get(`${r.slug}|${memberId}`);
          const exact = exactMemberBuyersMap.get(`${r.slug}|${memberId}`);
          const prevBuyers = prev?.uniqueBuyers ?? 0;
          const exactBuyers = exact?.uniqueBuyers ?? 0;
          // NEVER let a partial post-migration `live_round_buyers` entry (e.g. 1 spin mint
          // on a closed 2025 season) overwrite a higher historical deduplicated buyer count!
          const estBuyers = Math.max(
            prevBuyers,
            exactBuyers,
            r.memberUniqueBuyers.get(memberId) ?? 1,
          );
          const useExactTop = Boolean(exact && exactBuyers >= prevBuyers);
          const topBuyerMints = useExactTop
            ? exact!.topBuyerMints
            : prev?.topBuyerSharePct !== null &&
                prev?.topBuyerSharePct !== undefined &&
                prev.mintCount === mintCount
              ? Math.round((prev.topBuyerSharePct / 100) * mintCount)
              : undefined;
          return {
            memberId,
            mintCount,
            uniqueBuyers: Math.min(mintCount, Math.max(1, estBuyers)),
            topBuyerMints,
          };
        },
      ),
    }));

    const computed = computeArtistSeriesStats([...historyInputs, ...dirtyInputs]);
    for (const [slug, rows] of computed.entries()) {
      if (dirtySlugSet.has(slug)) {
        statsByRound.set(slug, rows);
      }
    }
  }

  // Zero-downtime incremental UPSERT (NEVER wipe sale_rounds live on Cron ticks!)
  const stmts: D1PreparedStatement[] = [];

  const upsertRound = rawD1.prepare(
    `INSERT INTO sale_rounds
      (slug, artist_id, title, season, objekt_class, on_offline, sale_mechanic, start_at, end_at, unit_price_usd, total_mints, unique_buyers, participating_members, include_in_popularity, is_auto_detected, notes, apollo_event_slug, apollo_event_name, apollo_event_type, apollo_era_name, apollo_twitter_url, apollo_description)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(slug) DO UPDATE SET
       title = COALESCE(excluded.title, sale_rounds.title),
       sale_mechanic = excluded.sale_mechanic,
       include_in_popularity = excluded.include_in_popularity,
       unit_price_usd = excluded.unit_price_usd,
       notes = COALESCE(sale_rounds.notes, excluded.notes),
       apollo_event_slug = COALESCE(excluded.apollo_event_slug, sale_rounds.apollo_event_slug),
       apollo_event_name = COALESCE(excluded.apollo_event_name, sale_rounds.apollo_event_name),
       apollo_event_type = COALESCE(excluded.apollo_event_type, sale_rounds.apollo_event_type),
       apollo_era_name = COALESCE(excluded.apollo_era_name, sale_rounds.apollo_era_name),
       apollo_twitter_url = COALESCE(excluded.apollo_twitter_url, sale_rounds.apollo_twitter_url),
       apollo_description = COALESCE(excluded.apollo_description, sale_rounds.apollo_description),
       start_at = MIN(sale_rounds.start_at, excluded.start_at),
       end_at = MAX(COALESCE(sale_rounds.end_at, excluded.end_at), excluded.end_at),
       total_mints = excluded.total_mints,
       unique_buyers = MAX(sale_rounds.unique_buyers, excluded.unique_buyers),
       participating_members = excluded.participating_members`,
  );
  const insertRoundCol = rawD1.prepare(
    `INSERT OR IGNORE INTO sale_round_collections (round_slug, collection_slug) VALUES (?, ?)`,
  );
  const pruneMovedCol = rawD1.prepare(
    `DELETE FROM sale_round_collections WHERE collection_slug = ? AND round_slug != ?`,
  );
  const pruneTempSoloCol = rawD1.prepare(
    `DELETE FROM sale_round_collections WHERE collection_slug = ? AND round_slug LIKE '%-solo-%' AND round_slug != ?`,
  );
  const upsertStat = rawD1.prepare(
    `INSERT INTO sale_round_member_stats
      (round_slug, member_id, mint_count, unique_buyers, mints_per_buyer, top_buyer_share_pct, rank, unique_buyers_rank, share_pct, unique_buyers_share_pct, relative_index, unique_buyers_relative_index, z_score, rank_delta_prev, rolling5_rank, rolling10_rank, rolling5_relative_index, rolling10_relative_index, is_anomaly, anomaly_direction, anomaly_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(round_slug, member_id) DO UPDATE SET
       mint_count = excluded.mint_count,
       unique_buyers = MAX(sale_round_member_stats.unique_buyers, excluded.unique_buyers),
       mints_per_buyer = excluded.mints_per_buyer,
       top_buyer_share_pct = COALESCE(excluded.top_buyer_share_pct, sale_round_member_stats.top_buyer_share_pct),
       rank = excluded.rank,
       unique_buyers_rank = excluded.unique_buyers_rank,
       share_pct = excluded.share_pct,
       unique_buyers_share_pct = excluded.unique_buyers_share_pct,
       relative_index = excluded.relative_index,
       unique_buyers_relative_index = excluded.unique_buyers_relative_index,
       z_score = excluded.z_score,
       rank_delta_prev = excluded.rank_delta_prev,
       rolling5_rank = excluded.rolling5_rank,
       rolling10_rank = excluded.rolling10_rank,
       rolling5_relative_index = excluded.rolling5_relative_index,
       rolling10_relative_index = excluded.rolling10_relative_index,
       is_anomaly = excluded.is_anomaly,
       anomaly_direction = excluded.anomaly_direction,
       anomaly_reason = excluded.anomaly_reason`,
  );

  for (const r of validRounds) {
    const totalMints = Array.from(r.memberMints.values()).reduce(
      (a, b) => a + b,
      0,
    );
    const maxMemberBuyers = Math.max(
      0,
      ...Array.from(r.memberUniqueBuyers.values()),
    );
    const exactRoundBuyers = exactRoundBuyersMap.get(r.slug) ?? 0;
    const roundUniqueBuyers = Math.max(
      existingRoundBuyers.get(r.slug) ?? 0,
      exactRoundBuyers,
      maxMemberBuyers,
    );
    stmts.push(
      upsertRound.bind(
        r.slug,
        r.artistId,
        r.title,
        r.season,
        r.objektClass,
        r.onOffline,
        r.saleMechanic,
        r.startAt,
        r.endAt,
        r.unitPriceUsd,
        totalMints,
        roundUniqueBuyers,
        r.memberMints.size,
        r.includeInPopularity ? 1 : 0,
        r.isAutoDetected ? 1 : 0,
        r.notes,
        r.apolloEventSlug,
        r.apolloEventName,
        r.apolloEventType,
        r.apolloEraName,
        r.apolloTwitterUrl,
        r.apolloDescription,
      ),
    );
    for (const cSlug of r.collectionSlugs) {
      if (r.isSolo) {
        stmts.push(pruneMovedCol.bind(cSlug, r.slug));
      } else if (r.isAutoDetected) {
        stmts.push(pruneTempSoloCol.bind(cSlug, r.slug));
      }
      stmts.push(insertRoundCol.bind(r.slug, cSlug));
    }
    for (const s of statsByRound.get(r.slug) ?? []) {
      stmts.push(
        upsertStat.bind(
          s.roundSlug,
          s.memberId,
          s.mintCount,
          s.uniqueBuyers,
          s.mintsPerBuyer,
          s.topBuyerSharePct,
          s.rank,
          s.uniqueBuyersRank,
          s.sharePct,
          s.uniqueBuyersSharePct,
          s.relativeIndex,
          s.uniqueBuyersRelativeIndex,
          s.zScore,
          s.rankDeltaPrev,
          s.rolling5Rank,
          s.rolling10Rank,
          s.rolling5RelativeIndex,
          s.rolling10RelativeIndex,
          s.isAnomaly ? 1 : 0,
          s.anomalyDirection,
          s.anomalyReason,
        ),
      );
    }
  }

  if (validRounds.length > 0) {
    // Clean up any empty superseded auto-detected rounds (e.g. temporary solo shells
    // or split reused-collectionNo rounds) whose collections moved to canonical rounds.
    stmts.push(
      rawD1.prepare(
        `DELETE FROM sale_rounds
         WHERE is_auto_detected = 1
           AND NOT EXISTS (
             SELECT 1 FROM sale_round_collections src WHERE src.round_slug = sale_rounds.slug
           )`,
      ),
    );
    stmts.push(
      rawD1.prepare(
        `DELETE FROM sale_round_member_stats
         WHERE NOT EXISTS (
           SELECT 1 FROM sale_rounds sr WHERE sr.slug = sale_round_member_stats.round_slug
         )`,
      ),
    );
  }

  for (let i = 0; i < stmts.length; i += 80) {
    await rawD1.batch(stmts.slice(i, i + 80));
  }

  return { roundsUpdated: validRounds.length };
}

export interface LiveSyncResult {
  fromBlock: number;
  toBlock: number;
  headBlock: number;
  tokensResolved: number;
  trackedMintsAdded: number;
  roundsUpdated: number;
  p2pTransfersBuffered: number;
  tradesDetected: number;
  spinsProcessed?: number;
  spinsPaired?: number;
  leaderboardSeasonsUpdated?: number;
  gravityVotesAdded?: number;
  gravityPollsRecomputed?: number;
  skippedReason?: string;
}

const LIVE_TRADE_SETTLE_DELAY_SEC = 300; // Wait 5 min of inactivity so multi-leg swaps finish completely
const LIVE_TRADE_EXPIRE_SEC = 2_100; // 35 min (> 30 min trade window)

async function settlePendingTradesInD1(
  db: AppDatabase,
  rawD1: D1Database,
  options: {
    referenceIso: string;
    maxMetaBudget: number;
    memberLookup: Map<string, string>;
    memberInfoById: Map<string, { name: string; hexColor: string }>;
  },
): Promise<{ tradesDetected: number }> {
  const { referenceIso, maxMetaBudget, memberLookup, memberInfoById } = options;
  const refMs = Date.parse(referenceIso);
  if (Number.isNaN(refMs)) return { tradesDetected: 0 };

  const openRows = await db
    .select()
    .from(pendingP2pTransfers)
    .where(eq(pendingP2pTransfers.status, "open"))
    .limit(2_000);

  if (openRows.length === 0) return { tradesDetected: 0 };

  const byPair = new Map<string, typeof openRows>();
  for (const row of openRows) {
    const arr = byPair.get(row.pairKey) ?? [];
    arr.push(row);
    byPair.set(row.pairKey, arr);
  }

  let budgetLeft = maxMetaBudget;
  let tradesDetected = 0;
  const now = new Date().toISOString();
  const metaCache = new Map<number, ParsedMeta | null>();

  const colTradeDeltas = new Map<
    string,
    {
      meta: ParsedMeta;
      memberId: string | null;
      tradedCount: number;
      tradeSessions: number;
      directTransfers: number;
      traders: Set<string>;
      premiumCount: number;
      bulkCount: number;
      premium2xCount: number;
      premium3xCount: number;
      rateSum: number;
      maxExchangeRate: number;
      sameClassLegs: number;
      sameClassPremiumCount: number;
      sameClassBulkCount: number;
      sameClass2xCount: number;
      sameClass3xCount: number;
      sameClassRateSum: number;
      cleanSolo2xCount: number;
      cleanSolo3xCount: number;
      overpayers: Set<string>;
      sameEdition2xCount: number;
      sameEdition3xCount: number;
      sameEditionOverpayers: Set<string>;
      firstAt: string;
      lastAt: string;
    }
  >();
  const memberTradeDeltas = new Map<
    string,
    {
      memberId: string;
      artistId: string;
      tradedCount: number;
      tradeSessions: number;
      directTransfers: number;
      premiumCount: number;
      bulkCount: number;
      premium2xCount: number;
      premium3xCount: number;
      rateSum: number;
      maxExchangeRate: number;
      sameClassLegs: number;
      sameClassPremiumCount: number;
      sameClassBulkCount: number;
      sameClass2xCount: number;
      sameClass3xCount: number;
      sameClassRateSum: number;
      cleanSolo2xCount: number;
      cleanSolo3xCount: number;
      cleanSoloBulkCount: number;
      overpayers: Set<string>;
      sameEdition2xCount: number;
      sameEdition3xCount: number;
      sameEditionBulkCount: number;
      sameEditionOverpayers: Set<string>;
      lastAt: string;
    }
  >();
  const dailyDeltas = new Map<
    string,
    {
      artistId: string;
      date: string;
      sessions: number;
      asymmetricSessions: number;
      ratio2xSessions: number;
      ratio3xSessions: number;
      sameClassAsymmetricSessions: number;
      tradedObjekts: number;
      directTransfers: number;
    }
  >();
  const recentInserts: Array<{
    tradeId: string;
    artistId: string;
    chain: string;
    tradedAt: string;
    durationSeconds: number;
    sideACount: number;
    sideBCount: number;
    isAsymmetric: boolean;
    isSameClass: boolean;
    isCleanSolo: boolean;
    isSameEdition: boolean;
    ratioMultiple: number;
    walletAShort: string;
    walletBShort: string;
    sideASummary: string;
    sideBSummary: string;
  }> = [];

  const markStatusStmts: D1PreparedStatement[] = [];
  const updateStatusStmt = rawD1.prepare(
    "UPDATE pending_p2p_transfers SET status = ? WHERE tx_hash = ? AND log_index = ?",
  );

  for (const rows of byPair.values()) {
    const latestMs = Math.max(...rows.map((r) => Date.parse(r.transferredAt) || 0));
    const ageSec = (refMs - latestMs) / 1000;
    if (ageSec < LIVE_TRADE_SETTLE_DELAY_SEC) {
      // Pair is still actively transferring; let multi-card swaps finish first
      continue;
    }

    const events: P2PTransferEvent[] = rows.map((r) => ({
      txHash: r.txHash,
      logIndex: r.logIndex,
      chain:
        r.chain === "polygon"
          ? "polygon"
          : r.chain === "base"
            ? "base"
            : "abstract",
      blockNumber: r.blockNumber,
      transferredAt: r.transferredAt,
      from: r.fromAddr,
      to: r.toAddr,
      tokenId: r.tokenId,
    }));

    const res = detectTradesFromTransfers(events);

    if (res.trades.length === 0) {
      if (ageSec >= LIVE_TRADE_EXPIRE_SEC) {
        for (const r of rows) {
          markStatusStmts.push(updateStatusStmt.bind("expired", r.txHash, r.logIndex));
        }
      }
      continue;
    }

    // Check remaining Worker subrequest budget for unique tokenIds in this pair's trades
    const neededTokenIds = Array.from(
      new Set(
        res.trades
          .flatMap((t) => t.allLegs.map((l) => l.tokenId))
          .filter((id) => !metaCache.has(id)),
      ),
    );
    if (neededTokenIds.length > budgetLeft) {
      // Leave pair open for next 5-min tick so we stay safely within Worker subrequest limits
      continue;
    }

    for (let i = 0; i < neededTokenIds.length; i += 6) {
      const wave = neededTokenIds.slice(i, i + 6);
      const fetched = await Promise.all(
        wave.map(async (id) => ({
          id,
          meta: await fetchMetaV3(id).catch(() => null),
        })),
      );
      for (const f of fetched) metaCache.set(f.id, f.meta);
      budgetLeft -= wave.length;
    }

    for (const trade of res.trades) {
      tradesDetected++;
      const touchedArtists = new Set<string>();
      const touchedCols = new Set<string>();
      const touchedMembers = new Set<string>();
      const tradeDate = trade.completedAt.slice(0, 10);

      const sym = classifyTradeSymmetry(trade.sideALegs.length, trade.sideBLegs.length);
      const realisticAsym = isRealisticAsymmetricSwap(
        trade.sideALegs.length,
        trade.sideBLegs.length,
      );
      const sameClass = isSameClassSwap(
        trade.sideALegs.map((l) => metaCache.get(l.tokenId)?.objektClass),
        trade.sideBLegs.map((l) => metaCache.get(l.tokenId)?.objektClass),
      );

      const premSideLegs =
        sym.premiumSide === "A"
          ? trade.sideALegs
          : sym.premiumSide === "B"
            ? trade.sideBLegs
            : [];
      const bulkSideLegs =
        sym.premiumSide === "A"
          ? trade.sideBLegs
          : sym.premiumSide === "B"
            ? trade.sideALegs
            : [];
      const toCleanMeta = (leg: P2PTransferEvent) => {
        const m = metaCache.get(leg.tokenId);
        if (!m) return null;
        const memberId =
          memberLookup.get(`${m.artistId}:${normalizeMemberKey(m.rawMember)}`) ??
          null;
        return {
          objektClass: m.objektClass,
          onOffline: m.onOffline,
          memberId,
          season: m.season,
          collectionNo: m.collectionNo,
        };
      };
      const premCleanMetas = premSideLegs.map(toCleanMeta);
      const bulkCleanMetas = bulkSideLegs.map(toCleanMeta);
      const isCleanSolo =
        realisticAsym &&
        sym.is2to1Plus &&
        isCleanSoloPremiumSwap(premCleanMetas, bulkCleanMetas);
      const isSameEdition =
        isCleanSolo && isSameEditionSoloSwap(premCleanMetas, bulkCleanMetas);

      const applyDeltaAsym = (
        t: {
          premiumCount: number;
          bulkCount: number;
          premium2xCount: number;
          premium3xCount: number;
          rateSum: number;
          maxExchangeRate: number;
          sameClassLegs: number;
          sameClassPremiumCount: number;
          sameClassBulkCount: number;
          sameClass2xCount: number;
          sameClass3xCount: number;
          sameClassRateSum: number;
        },
        rate: number,
      ) => {
        t.rateSum += rate;
        if (rate > t.maxExchangeRate) t.maxExchangeRate = rate;
        if (rate > 1) t.premiumCount++;
        else if (rate < 1) t.bulkCount++;
        if (rate >= 2) t.premium2xCount++;
        if (rate >= 3) t.premium3xCount++;
        if (sameClass) {
          t.sameClassLegs++;
          t.sameClassRateSum += rate;
          if (rate > 1) t.sameClassPremiumCount++;
          else if (rate < 1) t.sameClassBulkCount++;
          if (rate >= 2) t.sameClass2xCount++;
          if (rate >= 3) t.sameClass3xCount++;
        }
      };

      const rateA = !sym.isAsymmetric || realisticAsym ? sym.sideAExchangeRate : 1;
      const rateB = !sym.isAsymmetric || realisticAsym ? sym.sideBExchangeRate : 1;
      const sidePairs: Array<readonly [readonly P2PTransferEvent[], number]> = [
        [trade.sideALegs, rateA],
        [trade.sideBLegs, rateB],
      ];

      for (const [sideLegs, legRate] of sidePairs) {
        for (const leg of sideLegs) {
          const meta = metaCache.get(leg.tokenId) ?? null;
          if (!meta || (meta.artistId !== "triples" && meta.artistId !== "artms")) {
            continue;
          }
          touchedArtists.add(meta.artistId);
          const memberId =
            memberLookup.get(
              `${meta.artistId}:${normalizeMemberKey(meta.rawMember)}`,
            ) ?? null;

          let col = colTradeDeltas.get(meta.slug);
          if (!col) {
            col = {
              meta,
              memberId,
              tradedCount: 0,
              tradeSessions: 0,
              directTransfers: 0,
              traders: new Set(),
              premiumCount: 0,
              bulkCount: 0,
              premium2xCount: 0,
              premium3xCount: 0,
              rateSum: 0,
              maxExchangeRate: 1,
              sameClassLegs: 0,
              sameClassPremiumCount: 0,
              sameClassBulkCount: 0,
              sameClass2xCount: 0,
              sameClass3xCount: 0,
              sameClassRateSum: 0,
              cleanSolo2xCount: 0,
              cleanSolo3xCount: 0,
              overpayers: new Set(),
              sameEdition2xCount: 0,
              sameEdition3xCount: 0,
              sameEditionOverpayers: new Set(),
              firstAt: leg.transferredAt,
              lastAt: leg.transferredAt,
            };
            colTradeDeltas.set(meta.slug, col);
          }
          col.tradedCount++;
          col.directTransfers++;
          col.traders.add(leg.from);
          col.traders.add(leg.to);
          applyDeltaAsym(col, legRate);
          if (leg.transferredAt < col.firstAt) col.firstAt = leg.transferredAt;
          if (leg.transferredAt > col.lastAt) col.lastAt = leg.transferredAt;
          if (!touchedCols.has(meta.slug)) {
            col.tradeSessions++;
            touchedCols.add(meta.slug);
          }

          if (memberId) {
            let mAcc = memberTradeDeltas.get(memberId);
            if (!mAcc) {
              mAcc = {
                memberId,
                artistId: meta.artistId,
                tradedCount: 0,
                tradeSessions: 0,
                directTransfers: 0,
                premiumCount: 0,
                bulkCount: 0,
                premium2xCount: 0,
                premium3xCount: 0,
                rateSum: 0,
                maxExchangeRate: 1,
                sameClassLegs: 0,
                sameClassPremiumCount: 0,
                sameClassBulkCount: 0,
                sameClass2xCount: 0,
                sameClass3xCount: 0,
                sameClassRateSum: 0,
                cleanSolo2xCount: 0,
                cleanSolo3xCount: 0,
                cleanSoloBulkCount: 0,
                overpayers: new Set(),
                sameEdition2xCount: 0,
                sameEdition3xCount: 0,
                sameEditionBulkCount: 0,
                sameEditionOverpayers: new Set(),
                lastAt: leg.transferredAt,
              };
              memberTradeDeltas.set(memberId, mAcc);
            }
            mAcc.tradedCount++;
            mAcc.directTransfers++;
            applyDeltaAsym(mAcc, legRate);
            if (leg.transferredAt > mAcc.lastAt) mAcc.lastAt = leg.transferredAt;
            if (!touchedMembers.has(memberId)) {
              mAcc.tradeSessions++;
              touchedMembers.add(memberId);
            }
          }

          const dKey = `${meta.artistId}|${tradeDate}`;
          let dAcc = dailyDeltas.get(dKey);
          if (!dAcc) {
            dAcc = {
              artistId: meta.artistId,
              date: tradeDate,
              sessions: 0,
              asymmetricSessions: 0,
              ratio2xSessions: 0,
              ratio3xSessions: 0,
              sameClassAsymmetricSessions: 0,
              tradedObjekts: 0,
              directTransfers: 0,
            };
            dailyDeltas.set(dKey, dAcc);
          }
          dAcc.tradedObjekts++;
          dAcc.directTransfers++;
        }
      }

      if (isCleanSolo && premSideLegs.length === 1) {
        const premLeg = premSideLegs[0]!;
        const pMeta = metaCache.get(premLeg.tokenId) ?? null;
        if (pMeta && (pMeta.artistId === "triples" || pMeta.artistId === "artms")) {
          const overpayer = premLeg.to.toLowerCase();
          const col = colTradeDeltas.get(pMeta.slug);
          if (col) {
            col.cleanSolo2xCount++;
            if (sym.is3to1Plus) col.cleanSolo3xCount++;
            col.overpayers.add(overpayer);
            if (isSameEdition) {
              col.sameEdition2xCount++;
              if (sym.is3to1Plus) col.sameEdition3xCount++;
              col.sameEditionOverpayers.add(overpayer);
            }
          }
          const memberId =
            memberLookup.get(
              `${pMeta.artistId}:${normalizeMemberKey(pMeta.rawMember)}`,
            ) ?? null;
          if (memberId) {
            const mAcc = memberTradeDeltas.get(memberId);
            if (mAcc) {
              mAcc.cleanSolo2xCount++;
              if (sym.is3to1Plus) mAcc.cleanSolo3xCount++;
              mAcc.overpayers.add(overpayer);
              if (isSameEdition) {
                mAcc.sameEdition2xCount++;
                if (sym.is3to1Plus) mAcc.sameEdition3xCount++;
                mAcc.sameEditionOverpayers.add(overpayer);
              }
            }
          }
        }
        for (const bLeg of bulkSideLegs) {
          const bMeta = metaCache.get(bLeg.tokenId) ?? null;
          if (!bMeta || (bMeta.artistId !== "triples" && bMeta.artistId !== "artms")) {
            continue;
          }
          const bMemberId =
            memberLookup.get(
              `${bMeta.artistId}:${normalizeMemberKey(bMeta.rawMember)}`,
            ) ?? null;
          if (bMemberId) {
            const bmAcc = memberTradeDeltas.get(bMemberId);
            if (bmAcc) {
              bmAcc.cleanSoloBulkCount++;
              if (isSameEdition) bmAcc.sameEditionBulkCount++;
            }
          }
        }
      }

      const summarize = (legs: P2PTransferEvent[]) => {
        const grouped = new Map<
          string,
          {
            slug: string;
            collectionId: string;
            artistId: string;
            memberId: string | null;
            memberName: string;
            hexColor: string;
            imageUrl: string | null;
            count: number;
          }
        >();
        for (const leg of legs) {
          const meta = metaCache.get(leg.tokenId) ?? null;
          const slug = meta?.slug ?? `token-${leg.tokenId}`;
          const prev = grouped.get(slug);
          if (prev) {
            prev.count++;
            continue;
          }
          const memberId = meta
            ? (memberLookup.get(
                `${meta.artistId}:${normalizeMemberKey(meta.rawMember)}`,
              ) ?? null)
            : null;
          const mInfo = memberId ? memberInfoById.get(memberId) : null;
          grouped.set(slug, {
            slug,
            collectionId: meta?.collectionId ?? `Objekt #${leg.tokenId}`,
            artistId: meta?.artistId ?? "unknown",
            memberId,
            memberName: mInfo?.name ?? meta?.rawMember ?? "Unknown",
            hexColor: mInfo?.hexColor ?? "#71717a",
            imageUrl: meta?.imageUrl || null,
            count: 1,
          });
        }
        return JSON.stringify(Array.from(grouped.values()));
      };

      const sideASummary = summarize(trade.sideALegs);
      const sideBSummary = summarize(trade.sideBLegs);

      for (const artistId of touchedArtists) {
        const dKey = `${artistId}|${tradeDate}`;
        const dAcc = dailyDeltas.get(dKey);
        if (dAcc) {
          dAcc.sessions++;
          if (realisticAsym) {
            dAcc.asymmetricSessions++;
            if (sym.is2to1Plus) dAcc.ratio2xSessions++;
            if (sym.is3to1Plus) dAcc.ratio3xSessions++;
            if (sameClass) dAcc.sameClassAsymmetricSessions++;
          }
        }

        recentInserts.push({
          tradeId: trade.tradeId,
          artistId,
          chain: trade.chain,
          tradedAt: trade.completedAt,
          durationSeconds: trade.durationSeconds,
          sideACount: trade.sideALegs.length,
          sideBCount: trade.sideBLegs.length,
          isAsymmetric: realisticAsym,
          isSameClass: sameClass,
          isCleanSolo,
          isSameEdition,
          ratioMultiple: realisticAsym ? sym.ratioMultiple : 1,
          walletAShort: shortenAddress(trade.walletA),
          walletBShort: shortenAddress(trade.walletB),
          sideASummary,
          sideBSummary,
        });
      }

      for (const leg of trade.allLegs) {
        markStatusStmts.push(updateStatusStmt.bind("traded", leg.txHash, leg.logIndex));
      }
    }

    if (ageSec >= LIVE_TRADE_EXPIRE_SEC) {
      for (const nt of res.nonTradeTransfers) {
        markStatusStmts.push(updateStatusStmt.bind("expired", nt.txHash, nt.logIndex));
      }
    }
  }

  const stmts: D1PreparedStatement[] = [...markStatusStmts];

  const round4 = (v: number) => Math.round(v * 10000) / 10000;

  const upsertColTrade = rawD1.prepare(
    `INSERT INTO collection_trade_stats
      (collection_slug, collection_id, artist_id, member_id, raw_member_name, season, objekt_class, collection_no, on_offline, front_image_url, background_color, traded_count, trade_sessions, direct_transfer_count, unique_traders, premium_count, bulk_count, premium_2x_count, premium_3x_count, avg_exchange_rate, max_exchange_rate, same_class_legs, same_class_premium_count, same_class_bulk_count, same_class_2x_count, same_class_3x_count, same_class_avg_rate, clean_solo_2x_count, clean_solo_3x_count, unique_overpayers, same_edition_2x_count, same_edition_3x_count, same_edition_overpayers, first_trade_at, last_trade_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(collection_slug) DO UPDATE SET
       avg_exchange_rate = ROUND((collection_trade_stats.avg_exchange_rate * collection_trade_stats.traded_count + excluded.avg_exchange_rate * excluded.traded_count) / MAX(1, collection_trade_stats.traded_count + excluded.traded_count), 4),
       same_class_avg_rate = CASE WHEN collection_trade_stats.same_class_legs + excluded.same_class_legs > 0 THEN ROUND((collection_trade_stats.same_class_avg_rate * collection_trade_stats.same_class_legs + excluded.same_class_avg_rate * excluded.same_class_legs) / (collection_trade_stats.same_class_legs + excluded.same_class_legs), 4) ELSE 1 END,
       traded_count = collection_trade_stats.traded_count + excluded.traded_count,
       trade_sessions = collection_trade_stats.trade_sessions + excluded.trade_sessions,
       direct_transfer_count = collection_trade_stats.direct_transfer_count + excluded.direct_transfer_count,
       unique_traders = collection_trade_stats.unique_traders + excluded.unique_traders,
       premium_count = collection_trade_stats.premium_count + excluded.premium_count,
       bulk_count = collection_trade_stats.bulk_count + excluded.bulk_count,
       premium_2x_count = collection_trade_stats.premium_2x_count + excluded.premium_2x_count,
       premium_3x_count = collection_trade_stats.premium_3x_count + excluded.premium_3x_count,
       max_exchange_rate = MAX(collection_trade_stats.max_exchange_rate, excluded.max_exchange_rate),
       same_class_legs = collection_trade_stats.same_class_legs + excluded.same_class_legs,
       same_class_premium_count = collection_trade_stats.same_class_premium_count + excluded.same_class_premium_count,
       same_class_bulk_count = collection_trade_stats.same_class_bulk_count + excluded.same_class_bulk_count,
       same_class_2x_count = collection_trade_stats.same_class_2x_count + excluded.same_class_2x_count,
       same_class_3x_count = collection_trade_stats.same_class_3x_count + excluded.same_class_3x_count,
       clean_solo_2x_count = collection_trade_stats.clean_solo_2x_count + excluded.clean_solo_2x_count,
       clean_solo_3x_count = collection_trade_stats.clean_solo_3x_count + excluded.clean_solo_3x_count,
       unique_overpayers = collection_trade_stats.unique_overpayers + excluded.unique_overpayers,
       same_edition_2x_count = collection_trade_stats.same_edition_2x_count + excluded.same_edition_2x_count,
       same_edition_3x_count = collection_trade_stats.same_edition_3x_count + excluded.same_edition_3x_count,
       same_edition_overpayers = collection_trade_stats.same_edition_overpayers + excluded.same_edition_overpayers,
       first_trade_at = CASE WHEN collection_trade_stats.first_trade_at IS NULL OR excluded.first_trade_at < collection_trade_stats.first_trade_at THEN excluded.first_trade_at ELSE collection_trade_stats.first_trade_at END,
       last_trade_at = CASE WHEN collection_trade_stats.last_trade_at IS NULL OR excluded.last_trade_at > collection_trade_stats.last_trade_at THEN excluded.last_trade_at ELSE collection_trade_stats.last_trade_at END,
       front_image_url = COALESCE(NULLIF(collection_trade_stats.front_image_url, ''), excluded.front_image_url),
       updated_at = excluded.updated_at`,
  );

  for (const d of colTradeDeltas.values()) {
    const avgRate = d.tradedCount > 0 ? round4(d.rateSum / d.tradedCount) : 1;
    const scAvgRate =
      d.sameClassLegs > 0 ? round4(d.sameClassRateSum / d.sameClassLegs) : 1;
    stmts.push(
      upsertColTrade.bind(
        d.meta.slug,
        d.meta.collectionId,
        d.meta.artistId,
        d.memberId,
        d.meta.rawMember,
        d.meta.season,
        d.meta.objektClass,
        d.meta.collectionNo,
        d.meta.onOffline,
        d.meta.imageUrl || null,
        d.meta.backgroundColor || null,
        d.tradedCount,
        d.tradeSessions,
        d.directTransfers,
        d.traders.size,
        d.premiumCount,
        d.bulkCount,
        d.premium2xCount,
        d.premium3xCount,
        avgRate,
        round4(d.maxExchangeRate),
        d.sameClassLegs,
        d.sameClassPremiumCount,
        d.sameClassBulkCount,
        d.sameClass2xCount,
        d.sameClass3xCount,
        scAvgRate,
        d.cleanSolo2xCount,
        d.cleanSolo3xCount,
        d.overpayers.size,
        d.sameEdition2xCount,
        d.sameEdition3xCount,
        d.sameEditionOverpayers.size,
        d.firstAt,
        d.lastAt,
        now,
      ),
    );
  }

  const upsertMemberTrade = rawD1.prepare(
    `INSERT INTO member_trade_stats
      (member_id, artist_id, traded_count, trade_sessions, direct_transfer_count, unique_traders, collections_traded, trade_rank, trade_share_pct, trade_relative_index, premium_count, bulk_count, premium_2x_count, premium_3x_count, avg_exchange_rate, max_exchange_rate, same_class_legs, same_class_premium_count, same_class_bulk_count, same_class_2x_count, same_class_3x_count, same_class_avg_rate, clean_solo_2x_count, clean_solo_3x_count, clean_solo_bulk_count, unique_overpayers, top_overpayer_share_pct, same_edition_2x_count, same_edition_3x_count, same_edition_bulk_count, same_edition_overpayers, same_edition_top_share_pct, last_trade_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 0, 1, 999, 0, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, ?, ?)
     ON CONFLICT(member_id) DO UPDATE SET
       avg_exchange_rate = ROUND((member_trade_stats.avg_exchange_rate * member_trade_stats.traded_count + excluded.avg_exchange_rate * excluded.traded_count) / MAX(1, member_trade_stats.traded_count + excluded.traded_count), 4),
       same_class_avg_rate = CASE WHEN member_trade_stats.same_class_legs + excluded.same_class_legs > 0 THEN ROUND((member_trade_stats.same_class_avg_rate * member_trade_stats.same_class_legs + excluded.same_class_avg_rate * excluded.same_class_legs) / (member_trade_stats.same_class_legs + excluded.same_class_legs), 4) ELSE 1 END,
       traded_count = member_trade_stats.traded_count + excluded.traded_count,
       trade_sessions = member_trade_stats.trade_sessions + excluded.trade_sessions,
       direct_transfer_count = member_trade_stats.direct_transfer_count + excluded.direct_transfer_count,
       premium_count = member_trade_stats.premium_count + excluded.premium_count,
       bulk_count = member_trade_stats.bulk_count + excluded.bulk_count,
       premium_2x_count = member_trade_stats.premium_2x_count + excluded.premium_2x_count,
       premium_3x_count = member_trade_stats.premium_3x_count + excluded.premium_3x_count,
       max_exchange_rate = MAX(member_trade_stats.max_exchange_rate, excluded.max_exchange_rate),
       same_class_legs = member_trade_stats.same_class_legs + excluded.same_class_legs,
       same_class_premium_count = member_trade_stats.same_class_premium_count + excluded.same_class_premium_count,
       same_class_bulk_count = member_trade_stats.same_class_bulk_count + excluded.same_class_bulk_count,
       same_class_2x_count = member_trade_stats.same_class_2x_count + excluded.same_class_2x_count,
       same_class_3x_count = member_trade_stats.same_class_3x_count + excluded.same_class_3x_count,
       clean_solo_2x_count = member_trade_stats.clean_solo_2x_count + excluded.clean_solo_2x_count,
       clean_solo_3x_count = member_trade_stats.clean_solo_3x_count + excluded.clean_solo_3x_count,
       clean_solo_bulk_count = member_trade_stats.clean_solo_bulk_count + excluded.clean_solo_bulk_count,
       unique_overpayers = member_trade_stats.unique_overpayers + excluded.unique_overpayers,
       same_edition_2x_count = member_trade_stats.same_edition_2x_count + excluded.same_edition_2x_count,
       same_edition_3x_count = member_trade_stats.same_edition_3x_count + excluded.same_edition_3x_count,
       same_edition_bulk_count = member_trade_stats.same_edition_bulk_count + excluded.same_edition_bulk_count,
       same_edition_overpayers = member_trade_stats.same_edition_overpayers + excluded.same_edition_overpayers,
       last_trade_at = CASE WHEN member_trade_stats.last_trade_at IS NULL OR excluded.last_trade_at > member_trade_stats.last_trade_at THEN excluded.last_trade_at ELSE member_trade_stats.last_trade_at END,
       updated_at = excluded.updated_at`,
  );

  for (const m of memberTradeDeltas.values()) {
    const avgRate = m.tradedCount > 0 ? round4(m.rateSum / m.tradedCount) : 1;
    const scAvgRate =
      m.sameClassLegs > 0 ? round4(m.sameClassRateSum / m.sameClassLegs) : 1;
    stmts.push(
      upsertMemberTrade.bind(
        m.memberId,
        m.artistId,
        m.tradedCount,
        m.tradeSessions,
        m.directTransfers,
        m.premiumCount,
        m.bulkCount,
        m.premium2xCount,
        m.premium3xCount,
        avgRate,
        round4(m.maxExchangeRate),
        m.sameClassLegs,
        m.sameClassPremiumCount,
        m.sameClassBulkCount,
        m.sameClass2xCount,
        m.sameClass3xCount,
        scAvgRate,
        m.cleanSolo2xCount,
        m.cleanSolo3xCount,
        m.cleanSoloBulkCount,
        m.overpayers.size,
        m.sameEdition2xCount,
        m.sameEdition3xCount,
        m.sameEditionBulkCount,
        m.sameEditionOverpayers.size,
        m.lastAt,
        now,
      ),
    );
  }

  const upsertDailyTrade = rawD1.prepare(
    `INSERT INTO daily_trade_stats
      (artist_id, trade_date, trade_sessions, asymmetric_sessions, ratio_2x_sessions, ratio_3x_sessions, same_class_asymmetric_sessions, traded_objekts, direct_transfers, unique_traders)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
     ON CONFLICT(artist_id, trade_date) DO UPDATE SET
       trade_sessions = daily_trade_stats.trade_sessions + excluded.trade_sessions,
       asymmetric_sessions = daily_trade_stats.asymmetric_sessions + excluded.asymmetric_sessions,
       ratio_2x_sessions = daily_trade_stats.ratio_2x_sessions + excluded.ratio_2x_sessions,
       ratio_3x_sessions = daily_trade_stats.ratio_3x_sessions + excluded.ratio_3x_sessions,
       same_class_asymmetric_sessions = daily_trade_stats.same_class_asymmetric_sessions + excluded.same_class_asymmetric_sessions,
       traded_objekts = daily_trade_stats.traded_objekts + excluded.traded_objekts,
       direct_transfers = daily_trade_stats.direct_transfers + excluded.direct_transfers`,
  );

  for (const d of dailyDeltas.values()) {
    stmts.push(
      upsertDailyTrade.bind(
        d.artistId,
        d.date,
        d.sessions,
        d.asymmetricSessions,
        d.ratio2xSessions,
        d.ratio3xSessions,
        d.sameClassAsymmetricSessions,
        d.tradedObjekts,
        d.directTransfers,
      ),
    );
  }

  const insertRecent = rawD1.prepare(
    `INSERT OR REPLACE INTO recent_trades
      (trade_id, artist_id, chain, traded_at, duration_seconds, side_a_count, side_b_count, is_asymmetric, is_same_class, is_clean_solo, is_same_edition, ratio_multiple, wallet_a_short, wallet_b_short, side_a_summary, side_b_summary)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const rt of recentInserts) {
    stmts.push(
      insertRecent.bind(
        rt.tradeId,
        rt.artistId,
        rt.chain,
        rt.tradedAt,
        rt.durationSeconds,
        rt.sideACount,
        rt.sideBCount,
        rt.isAsymmetric ? 1 : 0,
        rt.isSameClass ? 1 : 0,
        rt.isCleanSolo ? 1 : 0,
        rt.isSameEdition ? 1 : 0,
        rt.ratioMultiple,
        rt.walletAShort,
        rt.walletBShort,
        rt.sideASummary,
        rt.sideBSummary,
      ),
    );
  }

  // Prune settled/expired rows from pending_p2p_transfers older than 24h
  const pruneIso = new Date(refMs - 86_400_000).toISOString();
  stmts.push(
    rawD1
      .prepare("DELETE FROM pending_p2p_transfers WHERE status != 'open' AND transferred_at < ?")
      .bind(pruneIso),
  );

  for (let i = 0; i < stmts.length; i += 80) {
    await rawD1.batch(stmts.slice(i, i + 80));
  }

  // Re-rank member_trade_stats cleanly when any member trades updated
  if (memberTradeDeltas.size > 0) {
    const rankStmts: D1PreparedStatement[] = [];
    const updateRank = rawD1.prepare(
      `UPDATE member_trade_stats
       SET trade_rank = ?, trade_share_pct = ?, trade_relative_index = ?, updated_at = ?
       WHERE member_id = ?`,
    );

    for (const artistId of ["triples", "artms"] as const) {
      const rows = await db
        .select({
          memberId: memberTradeStats.memberId,
          tradedCount: memberTradeStats.tradedCount,
        })
        .from(memberTradeStats)
        .where(eq(memberTradeStats.artistId, artistId));
      if (rows.length === 0) continue;

      const ranked = computeMemberTradeRankings(rows);
      for (const r of ranked) {
        rankStmts.push(
          updateRank.bind(
            r.tradeRank,
            r.tradeSharePct,
            r.tradeRelativeIndex,
            now,
            r.memberId,
          ),
        );
      }
    }

    for (let i = 0; i < rankStmts.length; i += 80) {
      await rawD1.batch(rankStmts.slice(i, i + 80));
    }
  }

  return { tradesDetected };
}

/**
 * Parses an RPC-suggested safe block range from log-cap errors such as:
 * "RPC error: Query returned more than 10000 results. Try with this block range [0x55f4309, 0x55f4361]."
 */
export function parseSuggestedRpcEndBlock(
  message: string,
  fromBlock: number,
  currentToBlock: number,
): number | null {
  const match = /\[\s*0x([0-9a-f]+)\s*,\s*0x([0-9a-f]+)\s*\]/i.exec(message);
  if (!match) return null;
  try {
    const suggestedTo = Number(BigInt("0x" + match[2]!));
    if (
      Number.isSafeInteger(suggestedTo) &&
      suggestedTo >= fromBlock &&
      suggestedTo < currentToBlock
    ) {
      return suggestedTo;
    }
  } catch {
    return null;
  }
  return null;
}

function isRpcRangeLimitError(message: string): boolean {
  return /more than \d+ results|limit exceeded|too many|response size|block range|10000|query timeout|exceeded/i.test(
    message,
  );
}

/**
 * Automated continuous live sync executed by Cloudflare Workers Cron Trigger.
 * Stays safely within Worker subrequest budgets via `SYNC_MAX_TOKENS` (default 35),
 * deduplicates via `processed_live_mints`, and buffers P2P transfers into
 * `pending_p2p_transfers` for secondary trade detection without EVER adding P2P
 * transfers to primary newly-minted sales (`collections.total_mints` / `sale_rounds`).
 */
export async function runEdgeLiveSync(env: Env): Promise<LiveSyncResult> {
  const db = createDb(env.DB);
  const baseRpcUrls = Array.from(
    new Set([env.BASE_RPC_URL, ...BASE_FALLBACK_RPCS].filter(Boolean)),
  );
  const maxTokens = Math.min(
    800,
    Math.max(10, Number(env.SYNC_MAX_TOKENS || "400")),
  );

  const headHex = await rpc<string>(baseRpcUrls, "eth_blockNumber", []);
  const headBlock = Number(BigInt(headHex));

  const [state] = await db
    .select()
    .from(syncState)
    .where(eq(syncState.chain, "base"))
    .limit(1);

  const fromBlock = state?.lastIndexedBlock
    ? Math.max(BASE_FIRST_NATIVE_BLOCK, state.lastIndexedBlock)
    : BASE_FIRST_NATIVE_BLOCK;
  let toBlock = Math.min(headBlock, fromBlock + 15_000);

  if (fromBlock > headBlock) {
    const gravitySync = await runLiveGravitySync(
      db,
      env.DB,
      baseRpcUrls,
      headBlock,
    ).catch(() => ({ votesAdded: 0, pollsRecomputed: 0 }));
    return {
      fromBlock,
      toBlock: headBlock,
      headBlock,
      tokensResolved: 0,
      trackedMintsAdded: 0,
      roundsUpdated: 0,
      p2pTransfersBuffered: 0,
      tradesDetected: 0,
      gravityVotesAdded: gravitySync.votesAdded,
      gravityPollsRecomputed: gravitySync.pollsRecomputed,
      skippedReason: "already_at_head",
    };
  }

  // Fetch all ERC-721 Transfer logs; honor RPC-suggested safe ranges and adaptively shrink down to a 1-block window
  let allTransferLogs: RpcLog[] = [];
  for (let attempt = 0; attempt < 16; attempt++) {
    try {
      allTransferLogs = await rpc<RpcLog[]>(baseRpcUrls, "eth_getLogs", [
        {
          address: BASE_OBJEKT,
          topics: [ERC721_TRANSFER_TOPIC],
          fromBlock: "0x" + fromBlock.toString(16),
          toBlock: "0x" + toBlock.toString(16),
        },
      ]);
      break;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const suggestedTo = parseSuggestedRpcEndBlock(msg, fromBlock, toBlock);
      if (suggestedTo !== null) {
        toBlock = suggestedTo;
        continue;
      }
      if (toBlock > fromBlock && (isRpcRangeLimitError(msg) || attempt < 2)) {
        toBlock = fromBlock + Math.floor((toBlock - fromBlock) / 2);
        continue;
      }
      throw err;
    }
  }

  const parsedMintLogs: Array<{
    txHash: string;
    blockNumber: number;
    tokenId: number;
    minter: string;
    timestampIso: string;
  }> = [];
  const parsedSpinLogs: LiveSpinLog[] = [];
  const parsedP2PLogs: Array<{
    txHash: string;
    logIndex: number;
    blockNumber: number;
    transferredAt: string;
    fromAddr: string;
    toAddr: string;
    pairKey: string;
    tokenId: number;
  }> = [];

  let latestLogIso = new Date().toISOString();

  for (const l of allTransferLogs) {
    if (l.topics.length < 4) continue;
    const fromTopic = l.topics[1]!.toLowerCase();
    const toTopic = l.topics[2]!.toLowerCase();
    const txHash = l.transactionHash.toLowerCase();
    const logIndex = Number(BigInt(l.logIndex));
    const blockNumber = Number(BigInt(l.blockNumber));
    const tokenId = Number(BigInt(l.topics[3]!));
    const timestampIso = l.blockTimestamp
      ? new Date(Number(BigInt(l.blockTimestamp)) * 1000).toISOString()
      : new Date().toISOString();
    if (timestampIso > latestLogIso) latestLogIso = timestampIso;

    if (fromTopic === ZERO_TOPIC) {
      // Strictly newly minted primary sales ONLY
      parsedMintLogs.push({
        txHash,
        blockNumber,
        tokenId,
        minter: topicToAddress(toTopic),
        timestampIso,
      });
    } else if (toTopic !== ZERO_TOPIC) {
      const fromAddr = topicToAddress(fromTopic);
      const toAddr = topicToAddress(toTopic);
      if (toAddr === COSMO_SPIN_ADDRESS) {
        parsedSpinLogs.push({
          txHash,
          logIndex,
          blockNumber,
          spunAt: timestampIso,
          wallet: fromAddr,
          tokenId,
        });
      } else if (isEligibleP2PTransfer(fromAddr, toAddr)) {
        const { pairKey } = makeWalletPairKey("base", fromAddr, toAddr);
        parsedP2PLogs.push({
          txHash,
          logIndex,
          blockNumber,
          transferredAt: timestampIso,
          fromAddr,
          toAddr,
          pairKey,
          tokenId,
        });
      }
    }
  }

  // Sort mints monotonically so cursor advancement never skips an earlier-block token
  parsedMintLogs.sort(
    (a, b) => a.blockNumber - b.blockNumber || a.tokenId - b.tokenId,
  );

  // Deduplicate newly minted tokens incrementally in 80-param chunks and STOP as soon as
  // we have `maxTokens + 1` pending tokens (avoids 40+ wasted D1 queries during big drops!)
  const seen = new Set<number>();
  const uniqueLogs: typeof parsedMintLogs = [];
  const seenInLogs = new Set<number>();
  for (const l of parsedMintLogs) {
    if (seenInLogs.has(l.tokenId)) continue;
    seenInLogs.add(l.tokenId);
    uniqueLogs.push(l);
  }

  const pending: typeof parsedMintLogs = [];
  for (let i = 0; i < uniqueLogs.length && pending.length <= maxTokens; i += 80) {
    const slice = uniqueLogs.slice(i, i + 80);
    const rows = await db
      .select({ tokenId: processedLiveMints.tokenId })
      .from(processedLiveMints)
      .where(
        inArray(
          processedLiveMints.tokenId,
          slice.map((s) => s.tokenId),
        ),
      );
    for (const r of rows) seen.add(r.tokenId);
    for (const item of slice) {
      if (!seen.has(item.tokenId)) {
        pending.push(item);
        if (pending.length > maxTokens) break;
      }
    }
  }

  const hasMorePending = pending.length > maxTokens;
  const batch = pending.slice(0, maxTokens);

  // Helper to buffer only P2P transfers within the block range actually consumed this tick
  let p2pTransfersBuffered = 0;
  let tradesAvailable = true;
  const bufferP2PUpToBlock = async (maxBlock: number) => {
    const eligible = parsedP2PLogs.filter((p) => p.blockNumber <= maxBlock);
    if (eligible.length === 0) return;
    try {
      const insertP2p = env.DB.prepare(
        `INSERT OR IGNORE INTO pending_p2p_transfers
          (tx_hash, log_index, chain, block_number, transferred_at, from_addr, to_addr, pair_key, token_id, status)
         VALUES (?, ?, 'base', ?, ?, ?, ?, ?, ?, 'open')`,
      );
      const p2pStmts = eligible.map((p) =>
        insertP2p.bind(
          p.txHash,
          p.logIndex,
          p.blockNumber,
          p.transferredAt,
          p.fromAddr,
          p.toAddr,
          p.pairKey,
          p.tokenId,
        ),
      );
      for (let i = 0; i < p2pStmts.length; i += 80) {
        await env.DB.batch(p2pStmts.slice(i, i + 80));
      }
      p2pTransfersBuffered = eligible.length;
    } catch {
      tradesAvailable = false;
    }
  };

  // Load member lookup maps once (shared by mint sync, trade settling, spins, and live leaderboards)
  const allMembers = await db.select().from(members);
  const memberLookup = new Map<string, string>();
  const codeLookup = new Map<string, string>();
  const memberInfoById = new Map<string, { name: string; hexColor: string }>();
  const artistMemberNamesByArtist = new Map<string, string[]>();
  for (const m of allMembers) {
    memberInfoById.set(m.id, { name: m.name, hexColor: m.hexColor });
    memberLookup.set(`${m.artistId}:${normalizeMemberKey(m.name)}`, m.id);
    memberLookup.set(`${m.artistId}:${normalizeMemberKey(m.cosmoName)}`, m.id);
    memberLookup.set(`${m.artistId}:${normalizeMemberKey(m.fullName)}`, m.id);
    codeLookup.set(`${m.artistId}:${m.code.toUpperCase()}`, m.id);
    const list = artistMemberNamesByArtist.get(m.artistId) ?? [];
    list.push(m.name);
    if (m.cosmoName && m.cosmoName !== m.name) list.push(m.cosmoName);
    artistMemberNamesByArtist.set(m.artistId, list);
  }

  // Count mints per (txHash, minter) across the fetched logs to accurately spot 1-card Spin rewards
  const txWalletMintCounts = new Map<string, number>();
  for (const l of parsedMintLogs) {
    const k = `${l.txHash}|${l.minter}`;
    txWalletMintCounts.set(k, (txWalletMintCounts.get(k) ?? 0) + 1);
  }

  if (batch.length === 0) {
    await bufferP2PUpToBlock(toBlock);

    const spinRes = await processLiveSpinsAndPairMints(db, env.DB, {
      chain: "base",
      spinLogs: parsedSpinLogs.filter((s) => s.blockNumber <= toBlock),
      resolvedMints: [],
      txWalletMintCounts,
      referenceIso: latestLogIso,
      maxMetaBudget: Math.min(40, maxTokens),
      memberLookup,
      fetchMeta: fetchMetaV3,
    }).catch(() => ({
      spinsProcessed: 0,
      spinsPaired: 0,
      pairedSpinRewardTokenIds: new Set<number>(),
    }));

    let tradesDetected = 0;
    if (tradesAvailable) {
      const settled = await settlePendingTradesInD1(db, env.DB, {
        referenceIso: latestLogIso,
        maxMetaBudget: Math.min(20, maxTokens),
        memberLookup,
        memberInfoById,
      }).catch(() => ({ tradesDetected: 0 }));
      tradesDetected = settled.tradesDetected;
    }

    await refreshDropScheduleIfStale(db, env.DB).catch(() => 0);

    const gravitySync = await runLiveGravitySync(
      db,
      env.DB,
      baseRpcUrls,
      headBlock,
    ).catch(() => ({ votesAdded: 0, pollsRecomputed: 0 }));

    const nextCursorBlock =
      toBlock === fromBlock && toBlock < headBlock ? toBlock + 1 : toBlock;

    await db
      .insert(syncState)
      .values({
        chain: "base",
        lastIndexedBlock: nextCursorBlock,
        lastIndexedTimestamp: latestLogIso,
        totalTokensIndexed: state?.totalTokensIndexed ?? 0,
        updatedAt: new Date().toISOString(),
      })
      .onConflictDoUpdate({
        target: syncState.chain,
        set: {
          lastIndexedBlock: nextCursorBlock,
          lastIndexedTimestamp: latestLogIso,
          updatedAt: new Date().toISOString(),
        },
      });

    return {
      fromBlock,
      toBlock: nextCursorBlock,
      headBlock,
      tokensResolved: 0,
      trackedMintsAdded: 0,
      roundsUpdated: 0,
      p2pTransfersBuffered,
      tradesDetected,
      spinsProcessed: spinRes.spinsProcessed,
      spinsPaired: spinRes.spinsPaired,
      leaderboardSeasonsUpdated: 0,
      gravityVotesAdded: gravitySync.votesAdded,
      gravityPollsRecomputed: gravitySync.pollsRecomputed,
      skippedReason: "no_new_mints",
    };
  }

  // Fetch metadata for newly minted tokens in waves of 25 (400 tokens ≈ 16 waves / ~3-5s on Paid Workers)
  const resolved: Array<{
    txHash: string;
    tokenId: number;
    blockNumber: number;
    minter: string;
    timestampIso: string;
    result: FetchMetaResult;
  }> = [];

  for (let i = 0; i < batch.length; i += 25) {
    const wave = batch.slice(i, i + 25);
    const waveRes = await Promise.all(
      wave.map(async (item) => ({
        ...item,
        result: await fetchMetaV3Detailed(item.tokenId),
      })),
    );
    resolved.push(...waveRes);
  }

  // Aggregate primary mint deltas in-memory before writing cleanly to D1
  const colDeltas = new Map<
    string,
    {
      meta: ParsedMeta;
      memberId: string | null;
      count: number;
      minters: Set<string>;
      firstAt: string;
      lastAt: string;
    }
  >();
  const dailyDeltas = new Map<
    string,
    { slug: string; date: string; count: number; minters: Set<string> }
  >();
  const roundBuyerDeltas = new Map<
    string,
    {
      roundSlug: string;
      memberId: string;
      wallet: string;
      count: number;
      lastAt: string;
    }
  >();

  let trackedMintsAdded = 0;
  let processedCount = 0;
  let minFailedBlock: number | null = null;
  const now = new Date().toISOString();

  for (const item of resolved) {
    if (item.result.kind === "error") {
      if (minFailedBlock === null || item.blockNumber < minFailedBlock) {
        minFailedBlock = item.blockNumber;
      }
      continue;
    }
    processedCount++;
    if (item.result.kind !== "ok") continue;
    const meta = item.result.meta;
    if (meta.artistId !== "triples" && meta.artistId !== "artms") {
      continue;
    }
    trackedMintsAdded++;
    const memberId =
      memberLookup.get(`${meta.artistId}:${normalizeMemberKey(meta.rawMember)}`) ??
      null;

    const existing = colDeltas.get(meta.slug);
    if (existing) {
      existing.count++;
      existing.minters.add(item.minter);
      if (item.timestampIso < existing.firstAt) existing.firstAt = item.timestampIso;
      if (item.timestampIso > existing.lastAt) existing.lastAt = item.timestampIso;
    } else {
      colDeltas.set(meta.slug, {
        meta,
        memberId,
        count: 1,
        minters: new Set([item.minter]),
        firstAt: item.timestampIso,
        lastAt: item.timestampIso,
      });
    }

    const day = item.timestampIso.slice(0, 10);
    const dKey = `${meta.slug}|${day}`;
    const dPrev = dailyDeltas.get(dKey);
    if (dPrev) {
      dPrev.count++;
      dPrev.minters.add(item.minter);
    } else {
      dailyDeltas.set(dKey, {
        slug: meta.slug,
        date: day,
        count: 1,
        minters: new Set([item.minter]),
      });
    }

    if (memberId) {
      const autoRound = inferAutoRoundGroup(
        meta.artistId,
        meta.season,
        meta.objektClass,
        meta.collectionNo,
        meta.onOffline,
      );
      const walletLower = item.minter.toLowerCase();
      const rbKey = `${autoRound.slug}|${memberId}|${walletLower}`;
      const rbPrev = roundBuyerDeltas.get(rbKey);
      if (rbPrev) {
        rbPrev.count++;
        if (item.timestampIso > rbPrev.lastAt) rbPrev.lastAt = item.timestampIso;
      } else {
        roundBuyerDeltas.set(rbKey, {
          roundSlug: autoRound.slug,
          memberId,
          wallet: walletLower,
          count: 1,
          lastAt: item.timestampIso,
        });
      }
    }
  }

  const writeStmts: D1PreparedStatement[] = [];
  const markToken = env.DB.prepare(
    "INSERT OR IGNORE INTO processed_live_mints (token_id, synced_at) VALUES (?, ?)",
  );
  // Only mark successfully resolved or confirmed 404 tokens as processed — never drop transient errors!
  for (const item of resolved) {
    if (item.result.kind !== "error") {
      writeStmts.push(markToken.bind(item.tokenId, now));
    }
  }

  const upsertCol = env.DB.prepare(
    `INSERT INTO collections
      (slug, collection_id, artist_id, member_id, raw_member_name, season, objekt_class, collection_no, on_offline, como_amount, total_mints, max_serial, spun_count, unique_minters, first_mint_at, last_mint_at, front_image_url, thumbnail_image_url, accent_color, background_color, text_color, is_unobtainable, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?)
     ON CONFLICT(slug) DO UPDATE SET
       total_mints = collections.total_mints + excluded.total_mints,
       max_serial = MAX(collections.max_serial, collections.total_mints + excluded.total_mints),
       unique_minters = collections.unique_minters + excluded.unique_minters,
       first_mint_at = CASE WHEN collections.first_mint_at IS NULL OR excluded.first_mint_at < collections.first_mint_at THEN excluded.first_mint_at ELSE collections.first_mint_at END,
       last_mint_at = CASE WHEN collections.last_mint_at IS NULL OR excluded.last_mint_at > collections.last_mint_at THEN excluded.last_mint_at ELSE collections.last_mint_at END,
       front_image_url = COALESCE(NULLIF(collections.front_image_url, ''), excluded.front_image_url),
       updated_at = excluded.updated_at`,
  );

  for (const d of colDeltas.values()) {
    const como =
      d.meta.objektClass === "Double" || d.meta.objektClass === "Premier" ? 2 : 1;
    writeStmts.push(
      upsertCol.bind(
        d.meta.slug,
        d.meta.collectionId,
        d.meta.artistId,
        d.memberId,
        d.meta.rawMember,
        d.meta.season,
        d.meta.objektClass,
        d.meta.collectionNo,
        d.meta.onOffline,
        como,
        d.count,
        d.count,
        d.minters.size,
        d.firstAt,
        d.lastAt,
        d.meta.imageUrl,
        d.meta.imageUrl,
        d.meta.backgroundColor,
        d.meta.backgroundColor,
        now,
      ),
    );
  }

  const upsertDaily = env.DB.prepare(
    `INSERT INTO collection_daily_mints (collection_slug, mint_date, mint_count, unique_minters, spin_count)
     VALUES (?, ?, ?, ?, 0)
     ON CONFLICT(collection_slug, mint_date) DO UPDATE SET
       mint_count = collection_daily_mints.mint_count + excluded.mint_count,
       unique_minters = collection_daily_mints.unique_minters + excluded.unique_minters`,
  );
  for (const d of dailyDeltas.values()) {
    writeStmts.push(upsertDaily.bind(d.slug, d.date, d.count, d.minters.size));
  }

  // Only advance cursor past blocks where all pending tokens succeeded cleanly
  const allConsumed = !hasMorePending && minFailedBlock === null;
  const highestBatchBlock = batch[batch.length - 1]!.blockNumber;
  const consumedCursorBlock =
    toBlock === fromBlock && toBlock < headBlock ? toBlock + 1 : toBlock;
  const newCursorBlock =
    minFailedBlock !== null
      ? minFailedBlock
      : allConsumed
        ? consumedCursorBlock
        : highestBatchBlock;
  const newCursorTs =
    minFailedBlock !== null
      ? (batch.find((b) => b.blockNumber === minFailedBlock)?.timestampIso ??
        batch[0]!.timestampIso)
      : batch[batch.length - 1]!.timestampIso;

  await bufferP2PUpToBlock(newCursorBlock);

  writeStmts.push(
    env.DB.prepare(
      `INSERT INTO sync_state (chain, last_indexed_block, last_indexed_timestamp, total_tokens_indexed, updated_at)
       VALUES ('base', ?, ?, ?, ?)
       ON CONFLICT(chain) DO UPDATE SET
         last_indexed_block = MAX(sync_state.last_indexed_block, excluded.last_indexed_block),
         last_indexed_timestamp = excluded.last_indexed_timestamp,
         total_tokens_indexed = sync_state.total_tokens_indexed + ?,
         updated_at = excluded.updated_at`,
    ).bind(
      newCursorBlock,
      newCursorTs,
      (state?.totalTokensIndexed ?? 0) + processedCount,
      now,
      processedCount,
    ),
  );

  // Prune processed_live_mints older than 14 days to keep table compact
  const cutoffIso = new Date(Date.now() - 14 * 86_400_000).toISOString();
  writeStmts.push(
    env.DB.prepare("DELETE FROM processed_live_mints WHERE synced_at < ?").bind(
      cutoffIso,
    ),
  );

  for (let i = 0; i < writeStmts.length; i += 80) {
    await env.DB.batch(writeStmts.slice(i, i + 80));
  }

  // Record exact distinct (round_slug, member_id, wallet) mints in rolling 45-day ledger
  // so multi-card & multi-member drops compute true deduplicated unique buyer counts live.
  if (roundBuyerDeltas.size > 0) {
    try {
      const upsertRoundBuyer = env.DB.prepare(
        `INSERT INTO live_round_buyers (round_slug, member_id, wallet, mint_count, last_mint_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(round_slug, member_id, wallet) DO UPDATE SET
           mint_count = live_round_buyers.mint_count + excluded.mint_count,
           last_mint_at = MAX(live_round_buyers.last_mint_at, excluded.last_mint_at)`,
      );
      const rbStmts: D1PreparedStatement[] = [];
      for (const rb of roundBuyerDeltas.values()) {
        rbStmts.push(
          upsertRoundBuyer.bind(
            rb.roundSlug,
            rb.memberId,
            rb.wallet,
            rb.count,
            rb.lastAt,
          ),
        );
      }
      const rbCutoffIso = new Date(Date.now() - 45 * 86_400_000).toISOString();
      rbStmts.push(
        env.DB
          .prepare("DELETE FROM live_round_buyers WHERE last_mint_at < ?")
          .bind(rbCutoffIso),
      );
      for (let i = 0; i < rbStmts.length; i += 80) {
        await env.DB.batch(rbStmts.slice(i, i + 80));
      }
    } catch {
      // Graceful before migration 0014 is applied
    }
  }

  // Process live COSMO Spins up to newCursorBlock, pair 90s Spin rewards, and auto-enrich any brand-new drops via Apollo
  const okResolvedMints: LiveResolvedMint[] = [];
  for (const item of resolved) {
    if (item.result.kind === "ok") {
      okResolvedMints.push({
        tokenId: item.tokenId,
        txHash: item.txHash,
        blockNumber: item.blockNumber,
        minter: item.minter,
        timestampIso: item.timestampIso,
        meta: item.result.meta,
      });
    }
  }

  const spinMetaBudget = allConsumed
    ? Math.max(15, Math.min(40, maxTokens - resolved.length))
    : 15;
  const spinRes = await processLiveSpinsAndPairMints(db, env.DB, {
    chain: "base",
    spinLogs: parsedSpinLogs.filter((s) => s.blockNumber <= newCursorBlock),
    resolvedMints: okResolvedMints,
    txWalletMintCounts,
    referenceIso: latestLogIso,
    maxMetaBudget: spinMetaBudget,
    memberLookup,
    fetchMeta: fetchMetaV3,
  }).catch(() => ({
    spinsProcessed: 0,
    spinsPaired: 0,
    pairedSpinRewardTokenIds: new Set<number>(),
  }));

  const apolloDropMap = await enrichMissingApolloDropsLive(
    db,
    env.DB,
    colDeltas.values(),
    allConsumed ? 5 : 2,
    artistMemberNamesByArtist,
  );

  let roundsUpdated = 0;
  let leaderboardSeasonsUpdated = 0;
  if (trackedMintsAdded > 0) {
    const dirtyRoundSlugs = new Set<string>();
    const dirtySeasons = new Set<string>();
    const dirtyCollectionSlugs = new Set<string>();
    for (const d of colDeltas.values()) {
      const auto = inferAutoRoundGroup(
        d.meta.artistId,
        d.meta.season,
        d.meta.objektClass,
        d.meta.collectionNo,
        d.meta.onOffline,
      );
      dirtyRoundSlugs.add(auto.slug);
      dirtySeasons.add(d.meta.season);
      dirtyCollectionSlugs.add(d.meta.slug);
    }
    const rec = await recomputeSaleRoundsInD1(
      db,
      env.DB,
      dirtyRoundSlugs,
      dirtySeasons,
      dirtyCollectionSlugs,
    );
    roundsUpdated = rec.roundsUpdated;

    const lbRes = await updateLiveSeasonalLeaderboards(db, env.DB, {
      resolvedMints: okResolvedMints,
      pairedSpinRewardTokenIds: spinRes.pairedSpinRewardTokenIds,
      apolloDropMap,
      allMembers,
      memberLookup,
      codeLookup,
    });
    leaderboardSeasonsUpdated = lbRes.leaderboardSeasonsUpdated;
  }

  // Only settle P2P trades when caught up on mints (dedicate 100% of subrequests to mints during drops!)
  let tradesDetected = 0;
  const remainingTradeBudget = allConsumed
    ? Math.max(0, Math.min(25, Math.max(46, maxTokens) - resolved.length - 4))
    : 0;
  if (tradesAvailable && remainingTradeBudget >= 2) {
    const settled = await settlePendingTradesInD1(db, env.DB, {
      referenceIso: latestLogIso,
      maxMetaBudget: remainingTradeBudget,
      memberLookup,
      memberInfoById,
    }).catch(() => ({ tradesDetected: 0 }));
    tradesDetected = settled.tradesDetected;
  }

  // Keep cached COSMO drop schedule warm in D1 (refreshes at most once every 30 min)
  await refreshDropScheduleIfStale(db, env.DB).catch(() => 0);

  // Sync live Base Gravity votes, reveals, and metadata (only when caught up on Objekt mints)
  const gravitySync = allConsumed
    ? await runLiveGravitySync(db, env.DB, baseRpcUrls, headBlock).catch(() => ({
        metadataRefreshed: 0,
        votesAdded: 0,
        revealsDecoded: 0,
        pollsRecomputed: 0,
        fromBlock: 0,
        toBlock: 0,
      }))
    : { votesAdded: 0, pollsRecomputed: 0 };

  void sql;

  return {
    fromBlock,
    toBlock: newCursorBlock,
    headBlock,
    tokensResolved: processedCount,
    trackedMintsAdded,
    roundsUpdated,
    p2pTransfersBuffered,
    tradesDetected,
    spinsProcessed: spinRes.spinsProcessed,
    spinsPaired: spinRes.spinsPaired,
    leaderboardSeasonsUpdated,
    gravityVotesAdded: gravitySync.votesAdded,
    gravityPollsRecomputed: gravitySync.pollsRecomputed,
  };
}
