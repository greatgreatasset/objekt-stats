import { reviewReleases, reconcileReleaseCredits } from "./release-review";
import { eq, inArray, sql } from "drizzle-orm";
import { captureTransfers, mintBudget } from "./live-capture";
import { leaseFence, withSyncLease } from "./live-lease";
import { archiveIgnoredMints } from "./ignored-archive";
import { archiveTracked, checkTrackedArchive } from "./tracked-archive";
import { measureStorage } from "./storage-health";
import {
  cardWallets,
  dayWallets,
  liveBuyerSummary,
  receiptLedger,
  rewardCount,
  rewardWallets,
} from "./retained-ledger";
export { parseSuggestedRpcEndBlock } from "./live-capture";
import { refreshDropScheduleIfStale } from "./drop-schedule-service";
import { runLiveGravitySync } from "./live-gravity-sync";
import {
  resolveLiveCollectionMemberIds,
  recordLiveSpinInputs,
  pairLiveSpinMints,
  updateLiveSeasonalLeaderboards,
  type LiveResolvedMint,
  type LiveSpinLog,
} from "./live-leaderboards-spins";
import {
  apolloCollectionCache,
  apolloDropMetadata,
  collections,
  createDb,
  members,
  pendingP2pTransfers,
  saleRoundMemberStats,
  saleRounds,
  type AppDatabase,
} from "@objekt-stats/db";
import {
  resolveReleases,
  inferAutoRoundGroup,
  type ReleaseRule,
  classifyApolloProvenance,
  seasonalCredit,
  classifyTradeSymmetry,
  computeArtistSeriesStats,
  DEFAULT_TRADE_MAX_GAP_SECONDS,
  DEFAULT_TRADE_MAX_SPAN_SECONDS,
  detectTradesFromTransfers,
  isCleanSoloPremiumSwap,
  isRealisticAsymmetricSwap,
  isSameClassSwap,
  isSameEditionSoloSwap,
  makeApolloDropKey,
  BASE_SPIN_WINDOW_SECONDS,
  shortenAddress,
  toApolloSlug,
  type ApolloDropProvenance,
  type P2PTransferEvent,
  type ProvenanceClass,
  type SaleRoundInput,
} from "@objekt-stats/stats";

const COSMO_API = "https://api.cosmo.fans";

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

export { inferAutoRoundGroup } from "@objekt-stats/stats";

type FetchMetaResult =
  | { kind: "ok"; meta: ParsedMeta }
  | { kind: "not_found" | "incomplete" }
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
      if (typeof a.value === "string" || typeof a.value === "number") {
        attrs.set(a.trait_type.toLowerCase(), String(a.value).trim());
      }
    }
    const rawArtist = attrs.get("artist") ?? "";
    const rawMember =
      attrs.get("member") ||
      attrs.get("group") ||
      (attrs.get("class") === "Unit"
        ? Array.from(attrs.values()).find((value) =>
            /^[SA]\d+\s*[x×]\s*[SA]\d+$/i.test(value),
          )
        : attrs.get("class") === "Group"
          ? rawArtist
          : undefined);
    const season = attrs.get("season") ?? "";
    const objektClass = attrs.get("class") ?? "";
    const collectionNo = attrs.get("collection") ?? "";
    if (!rawArtist || !season || !collectionNo || !objektClass || !rawMember) {
      return { kind: "incomplete" };
    }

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
        objektClass,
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
 * from the stored collection totals and wallet ledger.
 * Preserves existing curated (non-auto-detected) round titles/mechanics if present.
 */
export async function recomputeSaleRoundsInD1(
  db: AppDatabase,
  rawD1: D1Database,
  dirtyRounds?: Set<string>,
  dirtySeasonsHint?: Set<string>,
  dirtyCollectionSlugs?: Set<string>,
  owner?: string,
) {
  const allMembers = await db.select().from(members);
  const memberNameById = new Map(allMembers.map((m) => [m.id, m.name]));
  const memberLookup = new Map<string, string>();
  const codeLookup = new Map<string, string>();
  for (const m of allMembers) {
    for (const name of [m.name, m.cosmoName, m.fullName])
      memberLookup.set(m.artistId + ":" + normalizeMemberKey(name), m.id);
    codeLookup.set(m.artistId + ":" + m.code.toUpperCase(), m.id);
  }
  const rules = new Map<string, ReleaseRule[]>();
  const editions = await rawD1
    .prepare("SELECT artist_id,version,rules FROM release_curation")
    .all<{ artist_id: string; version: number; rules: string }>();
  for (const edition of editions.results) {
    if (edition.version !== 1)
      throw Error("Unsupported release curation version");
    rules.set(edition.artist_id, JSON.parse(edition.rules));
  }

  const existingRounds = await db.select().from(saleRounds);
  const curatedMetaBySlug = new Map(
    existingRounds.filter((r) => !r.isAutoDetected).map((r) => [r.slug, r]),
  );

  // Load cached Apollo drop provenance so live cron upserts preserve/apply event titles & popularity exclusions
  const apolloDropMap = new Map<string, ApolloDropProvenance>();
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
  const apolloColMap = new Map<
    string,
    typeof apolloCollectionCache.$inferSelect
  >();
  const colApolloSlugs = Array.from(
    new Set(
      allCols
        .filter(
          (c) =>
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

  const resolveColApolloProvenance = (
    col: (typeof allCols)[number],
  ): ApolloDropProvenance | null => {
    const onOffline: "online" | "offline" =
      col.onOffline === "offline" ? "offline" : "online";
    const dropKey = makeApolloDropKey(
      col.artistId,
      col.season,
      col.collectionNo,
    );
    const apolloSlug = toApolloSlug(
      col.season,
      col.rawMemberName,
      col.collectionNo,
    );
    const cachedCol = apolloColMap.get(apolloSlug);
    if (
      cachedCol?.dropKey === dropKey &&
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
    return !cachedCol && dropProv?.sampleApolloSlug === apolloSlug
      ? dropProv
      : null;
  };

  const evidence = new Map<string, ApolloDropProvenance>();
  for (const c of allCols) {
    const p = resolveColApolloProvenance(c);
    if (p) evidence.set(c.slug, p);
  }
  const { rounds, prepared: colPrepared } = resolveReleases(allCols, {
    memberNames: memberNameById,
    rules,
    legacy: curatedMetaBySlug,
    evidence,
  });
  type RoundAcc = NonNullable<ReturnType<typeof rounds.get>>;

  // Follow both old and new memberships to a fixed point. A change to a
  // single card can split an event, merge solos, or move the last card out
  // of an old release. Never leave the other side with stale totals.
  const priorLinks = (
    await rawD1
      .prepare(
        `SELECT round_slug,collection_slug FROM sale_round_collections
     WHERE collection_slug IN (SELECT value FROM json_each(?))`,
      )
      .bind(JSON.stringify(allCols.map((c) => c.slug)))
      .all<{ round_slug: string; collection_slug: string }>()
  ).results;
  const touched = new Set(dirtyCollectionSlugs);
  const scope = new Set(dirtyRounds);
  const full = !dirtyRounds?.size;
  for (const r of rounds.values()) {
    if (full || [...r.componentAutoSlugs].some((slug) => scope.has(slug)))
      scope.add(r.slug);
  }
  // A second member on another number can turn a previously solo event
  // into a group event. Include both the old and current event identities.
  const events = new Set<string>();
  const eventId = (r: {
    artistId: string;
    season: string;
    apolloEventSlug: string | null;
  }) =>
    r.apolloEventSlug && [r.artistId, r.season, r.apolloEventSlug].join("|");
  let priorSize = -1;
  while (priorSize !== touched.size + scope.size + events.size) {
    priorSize = touched.size + scope.size + events.size;
    for (const r of [...existingRounds, ...rounds.values()]) {
      const key = eventId(r);
      if (!key) continue;
      if (scope.has(r.slug)) events.add(key);
      if (events.has(key)) scope.add(r.slug);
    }
    for (const { round_slug, collection_slug } of priorLinks) {
      if (touched.has(collection_slug)) scope.add(round_slug);
      if (scope.has(round_slug)) touched.add(collection_slug);
    }
    for (const r of rounds.values()) {
      if (r.collectionSlugs.some((c) => touched.has(c))) scope.add(r.slug);
      if (scope.has(r.slug)) for (const c of r.collectionSlugs) touched.add(c);
    }
  }
  const validRounds = [...rounds.values()].filter((r) => scope.has(r.slug));
  const replaced = new Set(
    priorLinks
      .filter((l) => touched.has(l.collection_slug))
      .map((l) => l.round_slug),
  );
  const removed = [...replaced].filter((s) => !rounds.has(s));
  const oldMembers = new Map<string, Set<string>>();
  const linked = new Set<string>();
  const duplicateLinks = new Set<string>();
  for (const l of priorLinks) {
    if (linked.has(l.collection_slug)) duplicateLinks.add(l.collection_slug);
    linked.add(l.collection_slug);
    if (!oldMembers.has(l.round_slug)) oldMembers.set(l.round_slug, new Set());
    oldMembers.get(l.round_slug)!.add(l.collection_slug);
  }
  const regrouped = new Set(
    validRounds
      .filter((r) => {
        const old = oldMembers.get(r.slug);
        return old && [...old].some((c) => !r.collectionSlugs.includes(c));
      })
      .map((r) => r.slug),
  );

  // Preserve exact deduplicated unique buyers & top-wallet share from deep indexer where available
  const contextSlugs = existingRounds
    .filter(
      (r) =>
        scope.has(r.slug) ||
        (r.includeInPopularity &&
          validRounds.some((v) => v.artistId === r.artistId)),
    )
    .map((r) => r.slug);
  const existingRoundStats = await db
    .select()
    .from(saleRoundMemberStats)
    .where(
      sql`${saleRoundMemberStats.roundSlug} IN (SELECT value FROM json_each(${JSON.stringify(contextSlugs)}))`,
    );
  const existingStatByKey = new Map(
    existingRoundStats.map((s) => [`${s.roundSlug}|${s.memberId}`, s]),
  );
  const existingRoundBuyers = new Map(
    existingRounds.map((r) => [r.slug, r.uniqueBuyers]),
  );

  for (const slug of regrouped) {
    existingRoundBuyers.delete(slug);
    for (const id of memberNameById.keys())
      existingStatByKey.delete(slug + "|" + id);
  }

  // The original wallet ledger and daily curves retain every receipt. Derive
  // purchase estimates from the paired tokens on every rebuild, including retries.
  const spinCollections = new Map<string, number>();
  const colBySlug = new Map(allCols.map((col) => [col.slug, col]));
  if (validRounds.length) {
    const slugs = validRounds.flatMap((r) => r.collectionSlugs);
    const counts = await rawD1
      .prepare(
        `SELECT c.slug, ${rewardCount} AS n FROM collections c
         WHERE c.slug IN (SELECT value FROM json_each(?))`,
      )
      .bind(JSON.stringify(slugs))
      .all<{ slug: string; n: number }>();
    for (const row of counts.results)
      if (row.n) spinCollections.set(row.slug, row.n);
  }
  for (const r of validRounds) {
    if (r.seasonalFco) {
      // One member appearing first doesn't make an edition a solo or unit
      // release. Preserve curated exclusions and prices.
      r.memberUniqueBuyers.clear();
      for (const slug of r.collectionSlugs) {
        const col = colBySlug.get(slug)!;
        const id = col.memberId!;
        const rewards = spinCollections.get(slug) ?? 0;
        if (rewards > col.totalMints)
          throw new Error("Spin rewards exceed collection supply");
        const remaining = r.memberMints.get(id)! - rewards;
        if (remaining > 0) r.memberMints.set(id, remaining);
        else r.memberMints.delete(id);
        // Conservative fallback when the historical ledger is incomplete.
        r.memberUniqueBuyers.set(
          id,
          Math.max(
            r.memberUniqueBuyers.get(id) ?? 0,
            col.uniqueMinters - rewards,
          ),
        );
      }
      if (!r.memberMints.size) r.includeInPopularity = false;
      continue;
    }
    if (
      r.isAutoDetected &&
      r.saleMechanic !== "reward" &&
      r.collectionSlugs.some((slug) => spinCollections.has(slug))
    ) {
      r.saleMechanic = "mixed";
      r.includeInPopularity = false;
      r.unitPriceUsd = null;
    }
  }

  // Load exact deduplicated unique buyers & top-wallet counts from `live_round_buyers` ledger
  const exactRoundBuyersMap = new Map<string, number>();
  const ledgerVolume = new Map<string, number>();
  const exactMemberBuyersMap = new Map<
    string,
    { uniqueBuyers: number; topBuyerMints: number; covered: number }
  >();
  if (validRounds.length > 0) {
    // Group receipts live under the original coarse keys. For event
    // splits, curated remaps and unassigned cards use the token ledger.
    const byCard = validRounds.filter(
      (r) =>
        (!r.memberMints.size && !r.seasonalFco) ||
        (!r.isSolo &&
          (r.componentAutoSlugs.size !== 1 ||
            !r.componentAutoSlugs.has(r.slug))),
    );
    const groups = validRounds.filter((r) => !r.isSolo && !byCard.includes(r));
    for (const r of byCard) {
      const rows = await rawD1
        .prepare(
          `WITH cards AS (SELECT value AS slug FROM json_each(?)), receipts AS (
         SELECT c.member_id AS member,e.minter AS wallet FROM cards t CROSS JOIN collections c
         CROSS JOIN live_mint_events e WHERE c.slug=t.slug AND e.collection_slug=t.slug AND (?=0 OR e.spin_reward=0)
         UNION ALL
         SELECT c.member_id,w.wallet FROM cards t CROSS JOIN collections c CROSS JOIN archive_cards k
         CROSS JOIN archived_mints a CROSS JOIN archive_wallets w WHERE c.slug=t.slug AND k.slug=t.slug
         AND a.card_id=k.id AND w.id=a.wallet_id AND (?=0 OR a.spin_reward=0)
        ), totals AS (SELECT member,wallet,count(*) qty FROM receipts GROUP BY 1,2)
        SELECT member,count(*) n,sum(qty) volume,max(qty) top_mints FROM totals GROUP BY member
        UNION ALL SELECT NULL,count(DISTINCT wallet),sum(qty),0 FROM totals`,
        )
        .bind(
          JSON.stringify(r.collectionSlugs),
          Number(r.seasonalFco),
          Number(r.seasonalFco),
        )
        .all<{
          member: string | null;
          n: number;
          volume: number;
          top_mints: number;
        }>();
      for (const row of rows.results) {
        if (row.member)
          exactMemberBuyersMap.set(r.slug + "|" + row.member, {
            uniqueBuyers: row.n,
            topBuyerMints: row.top_mints,
            covered: row.volume,
          });
        else {
          exactRoundBuyersMap.set(r.slug, row.n);
          ledgerVolume.set(r.slug, row.volume ?? 0);
        }
      }
    }
    const archived = groups.length > 0 && await rawD1
      .prepare("SELECT 1 FROM archived_buyers LIMIT 1").first();
    for (let i = 0; i < groups.length; i += 40) {
      const slice = groups.slice(i, i + 40);
      const slugs = slice.map((r) => r.slug);
      const affected = slice.flatMap((r) =>
        r.seasonalFco
          ? r.collectionSlugs
              .filter((slug) => spinCollections.has(slug))
              .map((slug) => [slug, r.slug, colBySlug.get(slug)!.memberId])
          : [],
      );
      const args = [JSON.stringify(slugs), JSON.stringify(affected)];
      if (!archived) {
        const { results } = await rawD1.prepare(liveBuyerSummary).bind(...args)
          .all<{ slug: string; member: string | null; cnt: number; volume: number; top_mints: number }>();
        // Nonpositive legacy receipts need the full positive-balance calculation.
        if (results.every((r) => r.cnt >= 0)) {
          for (const row of results) {
            if (row.member === null) {
              if (row.cnt > 0) {
                exactRoundBuyersMap.set(row.slug, row.cnt);
                ledgerVolume.set(row.slug, row.volume);
              }
            } else {
              exactMemberBuyersMap.set(row.slug + "|" + row.member, {
                uniqueBuyers: row.cnt,
                topBuyerMints: row.top_mints,
                covered: row.volume,
              });
            }
          }
          continue;
        }
      }
      // Use the new collection mapping even before links have been published.
      // Subtract at (round, member, wallet) before DISTINCT and MAX.
      const ledger = `WITH requested AS (SELECT DISTINCT value FROM json_each(?)),
      receipts AS (${receiptLedger}),
      targets AS (
        SELECT value->>0 AS card,value->>1 AS slug,value->>2 AS member FROM json_each(?)
      ), rewards AS (
        SELECT slug,member,wallet,COUNT(*) AS n FROM (${rewardWallets})
        GROUP BY slug,member,wallet
      ), buyers AS (
        SELECT b.round_slug, b.member_id, b.wallet, b.mint_count - COALESCE(r.n, 0) AS qty
        FROM receipts b LEFT JOIN rewards r
          ON b.round_slug = r.slug AND b.member_id = r.member AND b.wallet = r.wallet
      )`;
      const [roundRes, memberRes] = await rawD1.batch([
        rawD1
          .prepare(
            `${ledger}
          SELECT round_slug, COUNT(DISTINCT wallet) AS cnt, SUM(qty) AS volume
          FROM buyers WHERE qty > 0 GROUP BY round_slug`,
          )
          .bind(...args),
        rawD1
          .prepare(
            `${ledger}
          SELECT round_slug, member_id, COUNT(*) AS cnt, SUM(qty) AS covered, MAX(qty) AS top_mints
          FROM buyers WHERE qty > 0 GROUP BY round_slug, member_id`,
          )
          .bind(...args),
      ]);
      for (const row of (roundRes?.results ?? []) as Array<{
        round_slug: string;
        cnt: number;
        volume: number;
      }>) {
        exactRoundBuyersMap.set(row.round_slug, Number(row.cnt ?? 0));
        ledgerVolume.set(row.round_slug, Number(row.volume));
      }
      for (const row of (memberRes?.results ?? []) as Array<{
        round_slug: string;
        member_id: string;
        cnt: number;
        covered: number;
        top_mints: number;
      }>) {
        exactMemberBuyersMap.set(`${row.round_slug}|${row.member_id}`, {
          uniqueBuyers: Number(row.cnt ?? 0),
          topBuyerMints: Number(row.top_mints ?? 0),
          covered: Number(row.covered),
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
      const soloRes = await rawD1
        .prepare(
          `WITH requested AS (SELECT value FROM json_each(?)), receipts AS (${receiptLedger})
           SELECT COUNT(*) AS cnt, SUM(wallet_mints) AS covered, MAX(wallet_mints) AS top_mints
           FROM (
             SELECT wallet, SUM(mint_count) AS wallet_mints
             FROM receipts WHERE member_id = ?
             GROUP BY wallet
           )`,
        )
        .bind(JSON.stringify(lookupSlugs), r.soloMemberId!)
        .first<{
          cnt: number | null;
          top_mints: number | null;
          covered: number | null;
        }>();
      const cnt = Number(soloRes?.cnt ?? 0);
      const topMints = Number(soloRes?.top_mints ?? 0);
      if (cnt > 0) {
        exactRoundBuyersMap.set(r.slug, cnt);
        ledgerVolume.set(r.slug, Number(soloRes?.covered));
        exactMemberBuyersMap.set(`${r.slug}|${r.soloMemberId!}`, {
          uniqueBuyers: cnt,
          topBuyerMints: topMints,
          covered: Number(soloRes?.covered),
        });
      }
    }
  }

  // Only replace a historical estimate when every member's volume matches
  // the retained wallet ledger. A partial ledger gives a lower bound.
  function roundWallets(r: RoundAcc) {
    const wallets = exactRoundBuyersMap.get(r.slug) ?? 0;
    const entries = Array.from(r.memberMints.entries());
    if (!entries.length && r.seasonalFco) return 0;
    if (!entries.length) {
      if (ledgerVolume.get(r.slug) === r.totalMints) return wallets;
      return Math.min(
        r.totalMints,
        Math.max(
          wallets,
          existingRoundBuyers.get(r.slug) ?? 0,
          ...r.collectionSlugs.map((s) => colBySlug.get(s)!.uniqueMinters),
        ),
      );
    }
    const complete = entries.every(
      ([memberId, n]) =>
        exactMemberBuyersMap.get(`${r.slug}|${memberId}`)?.covered === n,
    );
    const total = entries.reduce((sum, [, n]) => sum + n, 0);
    if (
      complete &&
      ledgerVolume.get(r.slug) === total &&
      wallets > 0 &&
      wallets <= total
    )
      return wallets;
    const memberMax = entries.reduce(
      (max, [id, n]) =>
        Math.max(
          max,
          Math.min(
            n,
            Math.max(
              r.memberUniqueBuyers.get(id) ?? 0,
              existingStatByKey.get(`${r.slug}|${id}`)?.uniqueBuyers ?? 0,
              exactMemberBuyersMap.get(`${r.slug}|${id}`)?.uniqueBuyers ?? 0,
            ),
          ),
        ),
      0,
    );
    return Math.min(
      total,
      Math.max(
        existingRoundBuyers.get(r.slug) ?? 0,
        (ledgerVolume.get(r.slug) ?? 0) <= total ? wallets : 0,
        memberMax,
      ),
    );
  }

  const statsByRound = new Map<
    string,
    ReturnType<typeof computeArtistSeriesStats> extends Map<string, infer V>
      ? V
      : never
  >();

  const successors: D1PreparedStatement[] = [];
  for (const artistId of ["triples", "artms"] as const) {
    const artistDirtyRounds = validRounds.filter(
      (r) => r.artistId === artistId,
    );
    if (artistDirtyRounds.length === 0) continue;

    const dirtySlugSet = new Set(artistDirtyRounds.map((r) => r.slug));

    // Use the full chronological series, including predecessors of old
    // corrections. Only write changed derived fields on unaffected releases.
    const historyRoundsMeta = existingRounds.filter(
      (r) =>
        r.artistId === artistId &&
        r.includeInPopularity &&
        !dirtySlugSet.has(r.slug) &&
        !removed.includes(r.slug),
    );
    const historyStatsBySlug = new Map<string, typeof existingRoundStats>();
    for (const row of existingRoundStats) {
      const list = historyStatsBySlug.get(row.roundSlug) ?? [];
      list.push(row);
      historyStatsBySlug.set(row.roundSlug, list);
    }
    const historyInputs: SaleRoundInput[] = historyRoundsMeta
      .map((r) => {
        const rows = historyStatsBySlug.get(r.slug) ?? [];
        return {
          slug: r.slug,
          artistId: r.artistId,
          startAt: r.startAt,
          includeInPopularity: true,
          uniqueBuyers: r.uniqueBuyers,
          memberMints: rows.map((row) => ({
            memberId: row.memberId,
            mintCount: row.mintCount,
            uniqueBuyers: row.uniqueBuyers,
            topBuyerMints:
              row.topBuyerSharePct !== null &&
              row.topBuyerSharePct !== undefined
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
      uniqueBuyers: roundWallets(r),
      memberMints: Array.from(r.memberMints.entries()).map(
        ([memberId, mintCount]) => {
          const prev = existingStatByKey.get(`${r.slug}|${memberId}`);
          const exact = exactMemberBuyersMap.get(`${r.slug}|${memberId}`);
          const prevBuyers = prev?.uniqueBuyers ?? 0;
          const exactBuyers = exact?.uniqueBuyers ?? 0;
          const useExactTop = exact?.covered === mintCount;
          const estBuyers = useExactTop
            ? exactBuyers
            : Math.max(
                prevBuyers,
                exactBuyers,
                r.memberUniqueBuyers.get(memberId) ?? 1,
              );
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

    const computed = computeArtistSeriesStats(
      [...historyInputs, ...dirtyInputs].sort((a, b) =>
        a.slug.localeCompare(b.slug),
      ),
    );
    for (const [slug, rows] of computed.entries()) {
      if (dirtySlugSet.has(slug)) {
        statsByRound.set(slug, rows);
        continue;
      }
      for (const s of rows) {
        const old = existingStatByKey.get(slug + "|" + s.memberId);
        if (
          !old ||
          (old.rankDeltaPrev === s.rankDeltaPrev &&
            old.rolling5Rank === s.rolling5Rank &&
            old.rolling10Rank === s.rolling10Rank &&
            old.rolling5RelativeIndex === s.rolling5RelativeIndex &&
            old.rolling10RelativeIndex === s.rolling10RelativeIndex &&
            old.isAnomaly === s.isAnomaly &&
            old.anomalyDirection === s.anomalyDirection &&
            old.anomalyReason === s.anomalyReason)
        )
          continue;
        successors.push(
          rawD1
            .prepare(
              `UPDATE sale_round_member_stats SET rank_delta_prev=?,rolling5_rank=?,
          rolling10_rank=?,rolling5_relative_index=?,rolling10_relative_index=?,is_anomaly=?,anomaly_direction=?,
          anomaly_reason=? WHERE round_slug=? AND member_id=?`,
            )
            .bind(
              s.rankDeltaPrev,
              s.rolling5Rank,
              s.rolling10Rank,
              s.rolling5RelativeIndex,
              s.rolling10RelativeIndex,
              Number(s.isAnomaly),
              s.anomalyDirection,
              s.anomalyReason,
              slug,
              s.memberId,
            ),
        );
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
       is_auto_detected = excluded.is_auto_detected,
       notes = excluded.notes,
       apollo_event_slug = excluded.apollo_event_slug,
       apollo_event_name = excluded.apollo_event_name,
       apollo_event_type = excluded.apollo_event_type,
       apollo_era_name = excluded.apollo_era_name,
       apollo_twitter_url = excluded.apollo_twitter_url,
       apollo_description = excluded.apollo_description,
       start_at = excluded.start_at,
       end_at = excluded.end_at,
       total_mints = excluded.total_mints,
       unique_buyers = excluded.unique_buyers,
       participating_members = excluded.participating_members`,
  );
  const insertRoundCol = rawD1.prepare(
    `INSERT OR IGNORE INTO sale_round_collections (round_slug, collection_slug) VALUES (?, ?)`,
  );
  const pruneMovedCol = rawD1.prepare(
    `DELETE FROM sale_round_collections WHERE collection_slug = ? AND round_slug != ?`,
  );
  const upsertStat = rawD1.prepare(
    `INSERT INTO sale_round_member_stats
      (round_slug, member_id, mint_count, unique_buyers, mints_per_buyer, top_buyer_share_pct, rank, unique_buyers_rank, share_pct, unique_buyers_share_pct, relative_index, unique_buyers_relative_index, z_score, rank_delta_prev, rolling5_rank, rolling10_rank, rolling5_relative_index, rolling10_relative_index, is_anomaly, anomaly_direction, anomaly_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(round_slug, member_id) DO UPDATE SET
       mint_count = excluded.mint_count,
       unique_buyers = excluded.unique_buyers,
       mints_per_buyer = excluded.mints_per_buyer,
       top_buyer_share_pct = excluded.top_buyer_share_pct,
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
    const totalMints = r.totalMints;
    if (oldMembers.has(r.slug)) {
      stmts.push(
        rawD1
          .prepare(
            `DELETE FROM sale_round_member_stats WHERE round_slug=?
        AND member_id NOT IN (SELECT value FROM json_each(?))`,
          )
          .bind(r.slug, JSON.stringify([...r.memberMints.keys()])),
      );
    }
    const roundUniqueBuyers = roundWallets(r);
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
      if (oldMembers.get(r.slug)?.has(cSlug) && !duplicateLinks.has(cSlug))
        continue;
      stmts.push(pruneMovedCol.bind(cSlug, r.slug));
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
    // Retiring or shrinking a legacy release would lose its historical
    // daily curve. Only substitute complete card-day histories. A gap
    // requires a matched historical rebuild, never a partial reassignment.
    if (removed.length || regrouped.size) {
      const old = JSON.stringify([...removed, ...regrouped]);
      const gap = await rawD1
        .prepare(
          `SELECT x.round_slug FROM sale_round_collections x
        JOIN collections c ON c.slug=x.collection_slug
        WHERE x.round_slug IN (SELECT value FROM json_each(?))
        AND EXISTS (SELECT 1 FROM round_daily_mints d WHERE d.round_slug=x.round_slug)
        AND c.total_mints<>(SELECT coalesce(sum(mint_count),0) FROM collection_daily_mints d
          WHERE d.collection_slug=c.slug) LIMIT 1`,
        )
        .bind(old)
        .first();
      if (gap)
        throw Error("Release regrouping needs complete historical card days");
      stmts.push(
        rawD1
          .prepare(
            "DELETE FROM round_daily_mints WHERE round_slug IN (SELECT value FROM json_each(?))",
          )
          .bind(old),
      );
    }
    const retired = JSON.stringify(removed);
    if (removed.length) {
      stmts.unshift(
        rawD1
          .prepare(
            `INSERT OR IGNORE INTO release_aliases(slug,collection_slug)
        SELECT round_slug,collection_slug FROM sale_round_collections
        WHERE round_slug IN (SELECT value FROM json_each(?))`,
          )
          .bind(retired),
      );
      stmts.push(
        rawD1
          .prepare(
            `DELETE FROM sale_rounds WHERE slug IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (SELECT 1 FROM sale_round_collections x WHERE x.round_slug=sale_rounds.slug)`,
          )
          .bind(retired),
      );
    }
    stmts.push(...successors);
  }

  const cutoffByCard = new Map<string, ReturnType<typeof seasonalCredit>>();
  for (const { col, cutoffRule: curated, apolloProv } of colPrepared) {
    if (!touched.has(col.slug)) continue;
    const ids = resolveLiveCollectionMemberIds(
      col.artistId,
      col.rawMemberName,
      memberLookup,
      codeLookup,
    );
    cutoffByCard.set(
      col.slug,
      seasonalCredit(
        col,
        ids.length,
        false,
        apolloProv ?? undefined,
        curated
          ? {
              ...curated,
              unitPriceUsd: curated.unitPriceUsd ?? null,
              includeInPopularity:
                curated.includeInPopularity ??
                curated.saleMechanic === "member_select",
            }
          : undefined,
      ),
    );
  }
  // The same transaction that changes the catalog schedules any work
  // required on already-published tokens. An interrupted batch stays dirty.
  if (cutoffByCard.size) {
    stmts.push(
      rawD1
        .prepare(
          `WITH decisions AS (SELECT value->>0 card,value->>1 kind FROM json_each(?))
      UPDATE release_reviews SET dirty=0, credit_pending=CASE
        WHEN credit IS NOT decisions.kind AND EXISTS (
          SELECT 1 FROM live_mint_events e WHERE e.collection_slug=decisions.card AND e.status='published'
          AND e.spin_reward=0 AND e.wallet_applied=(decisions.kind IN ('excluded','unresolved'))
        ) THEN 1 ELSE credit_pending END, credit=decisions.kind
        FROM decisions WHERE collection_slug=decisions.card AND (dirty=1 OR credit IS NOT decisions.kind)`,
        )
        .bind(JSON.stringify([...cutoffByCard])),
    );
  }
  if (stmts.length) {
    if (owner) stmts.unshift(leaseFence(rawD1, owner));
    await rawD1.batch(stmts);
  }
  return { roundsUpdated: validRounds.length, cutoffByCard };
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
  seasonalUnresolved?: number;
  seasonalCorrections?: number;
  seasonalWalletRowsRead?: number;
  gravityVotesAdded?: number;
  gravityPollsRecomputed?: number;
  pendingMints?: number;
  archivedIgnoredMints?: number;
  trackedArchive?: Awaited<ReturnType<typeof archiveTracked>>;
  archiveFailed?: boolean;
  partialBlock?: boolean;
  skippedReason?: string;
}

async function settlePendingTradesInD1(
  db: AppDatabase,
  rawD1: D1Database,
  options: {
    referenceIso: string;
    maxMetaBudget: number;
    owner: string;
    memberLookup: Map<string, string>;
    memberInfoById: Map<string, { name: string; hexColor: string }>;
  },
): Promise<{ tradesDetected: number }> {
  const { referenceIso, maxMetaBudget, memberLookup, memberInfoById } = options;
  const refMs = Date.parse(referenceIso);
  if (Number.isNaN(refMs)) return { tradesDetected: 0 };

  // Settle the oldest complete session per pair. A later session can
  // remain active indefinitely. Match the offline detector's inclusive
  // 30-minute gap and 60-minute span. Chain timestamps are whole seconds.
  const cutoff = new Date(
    refMs - DEFAULT_TRADE_MAX_GAP_SECONDS * 1000,
  ).toISOString();
  // Reserve a fifth of the existing capacity on both sides of the page
  // boundary. Otherwise a retry may never reach the token selector.
  const retrySlots = Math.ceil(maxMetaBudget / 5);
  const keys = await rawD1
    .prepare(
      `
    WITH ordered AS (
      SELECT pair_key, transferred_at,
        lag(transferred_at) OVER chronological AS prior,
        first_value(transferred_at) OVER chronological AS first_at
      FROM pending_p2p_transfers WHERE status='open' AND chain='base'
      WINDOW chronological AS (PARTITION BY pair_key ORDER BY transferred_at, block_number, log_index)
    ), sessions AS (
      SELECT pair_key, coalesce(min(prior) FILTER (WHERE
        unixepoch(transferred_at)-unixepoch(prior) > ? OR
        unixepoch(transferred_at)-unixepoch(first_at) > ?),
        max(transferred_at)) AS last_at
      FROM ordered GROUP BY pair_key
    ), due AS MATERIALIZED (
      SELECT s.pair_key,s.last_at,min(p.transferred_at) AS first_at,
        min(CASE WHEN e.metadata IS NULL THEN coalesce(e.attempts,0) END) AS tries,
        min(e.last_attempt) FILTER (WHERE e.metadata IS NULL AND e.attempts>0) AS retry
      FROM sessions s JOIN pending_p2p_transfers p ON p.pair_key=s.pair_key
      LEFT JOIN trade_token_evidence e ON e.token_id=p.token_id
      WHERE s.last_at < ? AND p.status='open' AND p.chain='base' AND p.transferred_at<=s.last_at
      GROUP BY s.pair_key,s.last_at
    ), reserved AS (
      SELECT pair_key FROM due WHERE retry IS NOT NULL ORDER BY retry,first_at,pair_key LIMIT ?
    )
    SELECT pair_key,last_at FROM due
    ORDER BY pair_key IN (SELECT pair_key FROM reserved) DESC,tries,first_at,pair_key LIMIT 64`,
    )
    .bind(DEFAULT_TRADE_MAX_GAP_SECONDS, DEFAULT_TRADE_MAX_SPAN_SECONDS, cutoff, retrySlots)
    .all<{ pair_key: string; last_at: string }>();
  if (!keys.results.length) return { tradesDetected: 0 };
  const openRows = await db
    .select()
    .from(pendingP2pTransfers)
    .where(
      sql`${pendingP2pTransfers.status}='open' AND ${pendingP2pTransfers.chain}='base'
      AND ${inArray(
        pendingP2pTransfers.pairKey,
        keys.results.map((k) => k.pair_key),
      )}`,
    )
    .orderBy(pendingP2pTransfers.blockNumber, pendingP2pTransfers.logIndex);

  if (openRows.length === 0) return { tradesDetected: 0 };

  const ends = new Map(keys.results.map((k) => [k.pair_key, k.last_at]));
  const byPair = new Map<string, typeof openRows>(
    keys.results.map((k) => [k.pair_key, []]),
  );
  for (const row of openRows) {
    if (row.transferredAt > ends.get(row.pairKey)!) continue;
    const arr = byPair.get(row.pairKey) ?? [];
    arr.push(row);
    byPair.set(row.pairKey, arr);
  }

  let tradesDetected = 0;
  const now = new Date().toISOString();
  const metaCache = new Map<number, ParsedMeta | null>();
  const retries = new Map<number, number>();
  const existing = await rawD1
    .prepare(
      `SELECT e.* FROM trade_token_evidence e
    WHERE token_id IN (SELECT token_id FROM pending_p2p_transfers WHERE status='open'
      AND pair_key IN (SELECT value FROM json_each(?)))`,
    )
    .bind(JSON.stringify([...byPair.keys()]))
    .all<{ token_id: number; metadata: string | null; attempts: number; last_attempt: number }>();
  for (const e of existing.results) {
    if (e.metadata) metaCache.set(e.token_id, JSON.parse(e.metadata));
    else if (e.attempts > 0) retries.set(e.token_id, e.last_attempt);
  }
  const memberships: string[][] = [];
  const participants = (scope: string, key: string, wallets: Set<string>) => {
    for (const wallet of wallets) memberships.push([scope, key, wallet]);
  };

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
      firstAt: string | null;
      lastAt: string | null;
    }
  >();
  const memberTradeDeltas = new Map<
    string,
    {
      memberId: string;
      artistId: string;
      traders: Set<string>;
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
      lastAt: string | null;
    }
  >();
  const dailyDeltas = new Map<
    string,
    {
      artistId: string;
      date: string;
      traders: Set<string>;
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

  const collectionDelta = (meta: ParsedMeta, memberId: string | null) => {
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
        firstAt: null,
        lastAt: null,
      };
      colTradeDeltas.set(meta.slug, col);
    }
    return col;
  };
  const memberDelta = (meta: ParsedMeta, memberId: string) => {
    let mAcc = memberTradeDeltas.get(memberId);
    if (!mAcc) {
      mAcc = {
        memberId,
        traders: new Set(),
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
        lastAt: null,
      };
      memberTradeDeltas.set(memberId, mAcc);
    }
    return mAcc;
  };
  const dailyDelta = (meta: ParsedMeta, tradeDate: string) => {
    const dKey = `${meta.artistId}|${tradeDate}`;
    let dAcc = dailyDeltas.get(dKey);
    if (!dAcc) {
      dAcc = {
        artistId: meta.artistId,
        date: tradeDate,
        traders: new Set(),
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
    return dAcc;
  };
  const statuses: [string, number, string][] = [];
  const fetchedEvidence: [number, string | null][] = [];
  const missing = new Set<number>();
  const sessions = Array.from(byPair.values(), (rows) => {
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

    const ids = [...new Set(res.eligibleTransfers.map((l) => l.tokenId))];
    for (const id of ids) if (!metaCache.has(id)) missing.add(id);
    return { rows, res, ids };
  });
  // Rotate failed IDs by their last actual attempt, including failures
  // within a large session. Either queue can use the other's idle slots.
  const prior = [...missing].filter((id) => retries.has(id))
    .sort((a, b) => retries.get(a)! - retries.get(b)!);
  const need = [
    ...prior.slice(0, retrySlots),
    ...[...missing].filter((id) => !retries.has(id)),
    ...prior.slice(retrySlots),
  ].slice(0, maxMetaBudget);
  for (let i = 0; i < need.length; i += 6) {
    await Promise.all(need.slice(i, i + 6).map(async (id) => {
      const meta = await fetchMetaV3(id);
      metaCache.set(id, meta);
      fetchedEvidence.push([id, meta ? JSON.stringify(meta) : null]);
    }));
  }
  for (const { rows, res, ids } of sessions) {
    if (ids.some((id) => !metaCache.get(id))) continue;
    // Count all direct legs on the transfer day, swaps on their completion day.
    for (const leg of res.eligibleTransfers) {
      const meta = metaCache.get(leg.tokenId)!;
      if (meta.artistId !== "triples" && meta.artistId !== "artms") continue;
      const memberId =
        memberLookup.get(
          `${meta.artistId}:${normalizeMemberKey(meta.rawMember)}`,
        ) ?? null;
      collectionDelta(meta, memberId).directTransfers++;
      if (memberId) memberDelta(meta, memberId).directTransfers++;
      dailyDelta(meta, leg.transferredAt.slice(0, 10)).directTransfers++;
    }
    const traded = new Set(
      res.trades.flatMap((t) =>
        t.allLegs.map((l) => l.txHash + ":" + l.logIndex),
      ),
    );
    for (const row of rows)
      statuses.push([
        row.txHash,
        row.logIndex,
        traded.has(row.txHash + ":" + row.logIndex) ? "traded" : "expired",
      ]);

    for (const trade of res.trades) {
      tradesDetected++;
      const touchedArtists = new Set<string>();
      const touchedCols = new Set<string>();
      const touchedMembers = new Set<string>();
      const tradeDate = trade.completedAt.slice(0, 10);

      const sym = classifyTradeSymmetry(
        trade.sideALegs.length,
        trade.sideBLegs.length,
      );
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
          memberLookup.get(
            `${m.artistId}:${normalizeMemberKey(m.rawMember)}`,
          ) ?? null;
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

      const rateA =
        !sym.isAsymmetric || realisticAsym ? sym.sideAExchangeRate : 1;
      const rateB =
        !sym.isAsymmetric || realisticAsym ? sym.sideBExchangeRate : 1;
      const sidePairs: Array<readonly [readonly P2PTransferEvent[], number]> = [
        [trade.sideALegs, rateA],
        [trade.sideBLegs, rateB],
      ];

      for (const [sideLegs, legRate] of sidePairs) {
        for (const leg of sideLegs) {
          const meta = metaCache.get(leg.tokenId) ?? null;
          if (
            !meta ||
            (meta.artistId !== "triples" && meta.artistId !== "artms")
          ) {
            continue;
          }
          touchedArtists.add(meta.artistId);
          const memberId =
            memberLookup.get(
              `${meta.artistId}:${normalizeMemberKey(meta.rawMember)}`,
            ) ?? null;

          const col = collectionDelta(meta, memberId);
          col.tradedCount++;
          col.traders.add(leg.from);
          col.traders.add(leg.to);
          applyDeltaAsym(col, legRate);
          if (!col.firstAt || leg.transferredAt < col.firstAt)
            col.firstAt = leg.transferredAt;
          if (!col.lastAt || leg.transferredAt > col.lastAt)
            col.lastAt = leg.transferredAt;
          if (!touchedCols.has(meta.slug)) {
            col.tradeSessions++;
            touchedCols.add(meta.slug);
          }

          if (memberId) {
            const mAcc = memberDelta(meta, memberId);
            mAcc.traders.add(leg.from).add(leg.to);
            mAcc.tradedCount++;
            applyDeltaAsym(mAcc, legRate);
            if (!mAcc.lastAt || leg.transferredAt > mAcc.lastAt)
              mAcc.lastAt = leg.transferredAt;
            if (!touchedMembers.has(memberId)) {
              mAcc.tradeSessions++;
              touchedMembers.add(memberId);
            }
          }

          const dAcc = dailyDelta(meta, tradeDate);
          dAcc.traders.add(leg.from).add(leg.to);
          dAcc.tradedObjekts++;
        }
      }

      if (isCleanSolo && premSideLegs.length === 1) {
        const premLeg = premSideLegs[0]!;
        const pMeta = metaCache.get(premLeg.tokenId) ?? null;
        if (
          pMeta &&
          (pMeta.artistId === "triples" || pMeta.artistId === "artms")
        ) {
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
          if (
            !bMeta ||
            (bMeta.artistId !== "triples" && bMeta.artistId !== "artms")
          ) {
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
    }
  }

  const stmts = [leaseFence(rawD1, options.owner)];
  for (let i = 0; i < fetchedEvidence.length; i += 10) {
    stmts.push(
      rawD1
        .prepare(
          `INSERT INTO trade_token_evidence(token_id,metadata,attempts,last_attempt)
      SELECT value->>0,value->>1,1,CASE WHEN (value->>1) IS NULL THEN ? ELSE 0 END FROM json_each(?) WHERE true
      ON CONFLICT(token_id) DO UPDATE SET attempts=attempts+1, last_attempt=excluded.last_attempt,
        metadata=coalesce(excluded.metadata,metadata)`,
        )
        .bind(Date.parse(now), JSON.stringify(fetchedEvidence.slice(i, i + 10))),
    );
  }
  for (let i = 0; i < statuses.length; i += 300) {
    stmts.push(
      rawD1
        .prepare(
          `UPDATE pending_p2p_transfers AS p SET status=j.value->>2
      FROM json_each(?) j WHERE p.tx_hash=j.value->>0 AND p.log_index=j.value->>1`,
        )
        .bind(JSON.stringify(statuses.slice(i, i + 300))),
    );
  }

  const round4 = (v: number) => Math.round(v * 10000) / 10000;

  // Keep weighted averages at storage precision across ticks. Rounding a
  // batch before combining it with history makes the result depend on timing.
  const upsertColTrade = rawD1.prepare(
    `INSERT INTO collection_trade_stats
      (collection_slug, collection_id, artist_id, member_id, raw_member_name, season, objekt_class, collection_no, on_offline, front_image_url, background_color, traded_count, trade_sessions, direct_transfer_count, unique_traders, premium_count, bulk_count, premium_2x_count, premium_3x_count, avg_exchange_rate, max_exchange_rate, same_class_legs, same_class_premium_count, same_class_bulk_count, same_class_2x_count, same_class_3x_count, same_class_avg_rate, clean_solo_2x_count, clean_solo_3x_count, unique_overpayers, same_edition_2x_count, same_edition_3x_count, same_edition_overpayers, first_trade_at, last_trade_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(collection_slug) DO UPDATE SET
       avg_exchange_rate = CASE WHEN collection_trade_stats.traded_count + excluded.traded_count > 0 THEN
         (collection_trade_stats.avg_exchange_rate * collection_trade_stats.traded_count + excluded.avg_exchange_rate * excluded.traded_count)
          / (collection_trade_stats.traded_count + excluded.traded_count) ELSE 1 END,
       same_class_avg_rate = CASE WHEN collection_trade_stats.same_class_legs + excluded.same_class_legs > 0 THEN
         (collection_trade_stats.same_class_avg_rate * collection_trade_stats.same_class_legs + excluded.same_class_avg_rate * excluded.same_class_legs)
          / (collection_trade_stats.same_class_legs + excluded.same_class_legs) ELSE 1 END,
       traded_count = collection_trade_stats.traded_count + excluded.traded_count,
       trade_sessions = collection_trade_stats.trade_sessions + excluded.trade_sessions,
       direct_transfer_count = collection_trade_stats.direct_transfer_count + excluded.direct_transfer_count,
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
       same_edition_2x_count = collection_trade_stats.same_edition_2x_count + excluded.same_edition_2x_count,
       same_edition_3x_count = collection_trade_stats.same_edition_3x_count + excluded.same_edition_3x_count,
       first_trade_at = CASE WHEN collection_trade_stats.first_trade_at IS NULL OR excluded.first_trade_at < collection_trade_stats.first_trade_at THEN excluded.first_trade_at ELSE collection_trade_stats.first_trade_at END,
       last_trade_at = CASE WHEN collection_trade_stats.last_trade_at IS NULL OR excluded.last_trade_at > collection_trade_stats.last_trade_at THEN excluded.last_trade_at ELSE collection_trade_stats.last_trade_at END,
       front_image_url = COALESCE(NULLIF(collection_trade_stats.front_image_url, ''), excluded.front_image_url),
       updated_at = excluded.updated_at`,
  );

  for (const d of colTradeDeltas.values()) {
    participants("card", d.meta.slug, d.traders);
    participants("card-over", d.meta.slug, d.overpayers);
    participants("card-ed", d.meta.slug, d.sameEditionOverpayers);
    const avgRate = d.tradedCount > 0 ? d.rateSum / d.tradedCount : 1;
    const scAvgRate =
      d.sameClassLegs > 0 ? d.sameClassRateSum / d.sameClassLegs : 1;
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
     VALUES (?, ?, ?, ?, ?, 0, 0, 999, 0, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, ?, ?)
     ON CONFLICT(member_id) DO UPDATE SET
       avg_exchange_rate = CASE WHEN member_trade_stats.traded_count + excluded.traded_count > 0 THEN
         (member_trade_stats.avg_exchange_rate * member_trade_stats.traded_count + excluded.avg_exchange_rate * excluded.traded_count)
          / (member_trade_stats.traded_count + excluded.traded_count) ELSE 1 END,
       same_class_avg_rate = CASE WHEN member_trade_stats.same_class_legs + excluded.same_class_legs > 0 THEN
         (member_trade_stats.same_class_avg_rate * member_trade_stats.same_class_legs + excluded.same_class_avg_rate * excluded.same_class_legs)
          / (member_trade_stats.same_class_legs + excluded.same_class_legs) ELSE 1 END,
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
       same_edition_2x_count = member_trade_stats.same_edition_2x_count + excluded.same_edition_2x_count,
       same_edition_3x_count = member_trade_stats.same_edition_3x_count + excluded.same_edition_3x_count,
       same_edition_bulk_count = member_trade_stats.same_edition_bulk_count + excluded.same_edition_bulk_count,
       last_trade_at = CASE WHEN member_trade_stats.last_trade_at IS NULL OR excluded.last_trade_at > member_trade_stats.last_trade_at THEN excluded.last_trade_at ELSE member_trade_stats.last_trade_at END,
       updated_at = excluded.updated_at`,
  );

  for (const m of memberTradeDeltas.values()) {
    participants("member", m.memberId, m.traders);
    participants("member-over", m.memberId, m.overpayers);
    participants("member-ed", m.memberId, m.sameEditionOverpayers);
    const avgRate = m.tradedCount > 0 ? m.rateSum / m.tradedCount : 1;
    const scAvgRate =
      m.sameClassLegs > 0 ? m.sameClassRateSum / m.sameClassLegs : 1;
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
    participants("day", d.artistId + "|" + d.date, d.traders);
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
      .prepare(
        "DELETE FROM pending_p2p_transfers WHERE status != 'open' AND transferred_at < ?",
      )
      .bind(pruneIso),
  );

  // Imported unique counts have no wallet set. Retain them as a lower
  // bound and never add them to the new exact membership counts.
  for (let i = 0; i < memberships.length; i += 200) {
    stmts.push(
      rawD1
        .prepare(
          `INSERT OR IGNORE INTO trade_participants(scope,bucket,wallet)
      SELECT value->>0,value->>1,value->>2 FROM json_each(?)`,
        )
        .bind(JSON.stringify(memberships.slice(i, i + 200))),
    );
  }
  const unique = (scope: string, key: string) =>
    `(SELECT count(*) FROM trade_participants WHERE scope='${scope}' AND bucket=${key})`;
  for (const [table, scope, key, ids] of [
    [
      "collection_trade_stats",
      "card",
      "collection_slug",
      [...colTradeDeltas.keys()],
    ],
    [
      "member_trade_stats",
      "member",
      "member_id",
      [...memberTradeDeltas.keys()],
    ],
    [
      "daily_trade_stats",
      "day",
      "artist_id||'|'||trade_date",
      [...dailyDeltas.keys()],
    ],
  ] as const) {
    if (!ids.length) continue;
    const extras =
      scope === "day"
        ? ""
        : `,
      unique_overpayers=max(unique_overpayers,${unique(scope + "-over", key)}),
      same_edition_overpayers=max(same_edition_overpayers,${unique(scope + "-ed", key)})`;
    stmts.push(
      rawD1
        .prepare(
          `UPDATE ${table} SET unique_traders=max(unique_traders,${unique(scope, key)})${extras}
      WHERE ${key} IN (SELECT value FROM json_each(?))`,
        )
        .bind(JSON.stringify(ids)),
    );
  }
  if (memberTradeDeltas.size)
    stmts.push(
      rawD1.prepare(`
    WITH ranked AS (SELECT member_id,rank() OVER (PARTITION BY artist_id ORDER BY traded_count DESC) r,
      round(100.0*traded_count/sum(traded_count) OVER (PARTITION BY artist_id),4) share,
      round(traded_count/avg(traded_count) OVER (PARTITION BY artist_id),4) relative
      FROM member_trade_stats)
    UPDATE member_trade_stats AS m SET trade_rank=r,trade_share_pct=share,trade_relative_index=relative,
      collections_traded=(SELECT count(*) FROM collection_trade_stats c WHERE c.member_id=m.member_id AND c.traded_count>0)
    FROM ranked WHERE ranked.member_id=m.member_id AND share IS NOT NULL`),
    );
  await rawD1.batch(stmts);

  return { tradesDetected };
}

// Hold only possible single-token outputs for a queued input. A transfer
// of the input token itself must still be allowed to populate its collection.
const readyMint = `status = 'pending' AND (tx_wallet_mints != 1 OR NOT EXISTS (
  SELECT 1 FROM live_spin_queue q WHERE q.wallet = live_mint_events.minter
  AND q.token_id != live_mint_events.token_id
  AND unixepoch(live_mint_events.minted_at) - unixepoch(q.spun_at) BETWEEN 0 AND ${BASE_SPIN_WINDOW_SECONDS}
))`;

const spinAllowance = 15;

async function nextSpinInputs(
  db: D1Database,
  maxTokens: number,
  partial: boolean,
) {
  const idle = Math.max(spinAllowance, Math.min(40, maxTokens));
  const share = Math.max(idle, Math.min(80, Math.floor(maxTokens / 5)));
  // Keep the original split when capture filled the mint page. A failed
  // lookup must not shift subsequent supply snapshots across a partial block.
  // Otherwise allow two 80-key lookup pages in one fenced input transaction.
  const ceiling = partial
    ? share
    : Math.max(idle, Math.min(160, Math.floor((2 * maxTokens) / 5)));
  const { results } = await db
    .prepare(
      `SELECT tx_hash AS txHash, log_index AS logIndex, token_id AS tokenId,
            block_number AS blockNumber, wallet, spun_at AS spunAt
     FROM live_spin_queue ORDER BY attempts, block_number, log_index LIMIT ?`,
    )
    .bind(ceiling)
    .all<LiveSpinLog>();
  if (results.length <= idle) return results;
  // Usually the entire queue fits. Probe only the pending index in that
  // case, without testing every mint against every queued Spin.
  const combined = maxTokens + spinAllowance;
  const remaining = combined - results.length;
  const waiting = await db
    .prepare(
      "SELECT count(*) AS n FROM (SELECT 1 FROM live_mint_events WHERE status = 'pending' LIMIT ?)",
    )
    .bind(results.length > share ? remaining + 1 : 1)
    .first<number>("n");
  if (!waiting) return results.slice(0, idle);
  if (results.length <= share || waiting <= remaining) return results;

  // Protect work we can do now. Counting blocked rewards as mint demand
  // would withhold the very slots needed to release them. Stop counting
  // once the whole mint share is spoken for, including due retries.
  const ready = await db
    .prepare(
      `SELECT count(*) AS n FROM (
       SELECT 1 FROM live_mint_events WHERE ${readyMint} AND retry_at <= unixepoch() LIMIT ?
     )`,
    )
    .bind(combined - share)
    .first<number>("n");
  return results.slice(0, ready === null ? share : combined - ready);
}

type PendingMint = {
  tokenId: number;
  minter: string;
  timestampIso: string;
  attempts: number;
};

async function resolveQueuedMints(
  env: Env,
  owner: string,
  maxTokens: number,
  memberLookup: Map<string, string>,
  recordInputs: (() => Promise<number>) | null,
) {
  // Reserve a share of every tick for older retries even during a new drop.
  const select = `SELECT token_id AS tokenId, minter, minted_at AS timestampIso, attempts
    FROM live_mint_events WHERE ${readyMint}`;
  const due = await env.DB.prepare(
    `${select} AND retry_at > 0 AND retry_at <= unixepoch()
    ORDER BY retry_at, block_number, log_index LIMIT ?`,
  )
    .bind(maxTokens)
    .all<PendingMint>();
  // Apply the reserved, already-ready retries before measuring supply for
  // the next Spin page. A possible output of a queued input is still blocked
  // by readyMint. Keep this due list fixed so a failed retry cannot run twice.
  const reserve = Math.min(due.results.length, Math.ceil(maxTokens / 5));
  const early = recordInputs ? due.results.splice(0, reserve) : [];
  const retried = await applyMintBatch(env, owner, early, memberLookup);
  const spinsProcessed = recordInputs ? await recordInputs() : 0;
  const fresh = await env.DB.prepare(
    `${select} AND retry_at = 0 ORDER BY block_number, log_index, token_id LIMIT ?`,
  )
    .bind(maxTokens - reserve)
    .all<PendingMint>();
  const batch = [
    ...fresh.results,
    ...due.results.slice(0, maxTokens - early.length - fresh.results.length),
  ];
  const latest = await applyMintBatch(env, owner, batch, memberLookup);
  return {
    spinsProcessed,
    attempted: retried.attempted + latest.attempted,
    tokensResolved: retried.tokensResolved + latest.tokensResolved,
    trackedMintsAdded: retried.trackedMintsAdded + latest.trackedMintsAdded,
  };
}

async function applyMintBatch(
  env: Env,
  owner: string,
  batch: PendingMint[],
  memberLookup: Map<string, string>,
) {
  if (!batch.length)
    return { attempted: 0, tokensResolved: 0, trackedMintsAdded: 0 };
  const resolved: Array<PendingMint & { result: FetchMetaResult }> = [];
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
      firstAt: string;
      lastAt: string;
    }
  >();
  const dailyDeltas = new Map<
    string,
    { slug: string; date: string; count: number }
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
  const successes: [number, string | null][] = [];
  const writeStmts = [leaseFence(env.DB, owner)];
  const now = new Date().toISOString();
  const defer = env.DB.prepare(
    `UPDATE live_mint_events SET attempts = attempts + 1, retry_at = unixepoch() + ?, last_error = ?
     WHERE token_id = ? AND status = 'pending'`,
  );
  for (const item of resolved) {
    if (item.result.kind !== "ok") {
      const delay =
        item.attempts === 0 ? 0 : 60 * 2 ** Math.min(8, item.attempts - 1);
      writeStmts.push(defer.bind(delay, item.result.kind, item.tokenId));
      continue;
    }
    const meta = item.result.meta;
    const tracked = meta.artistId === "triples" || meta.artistId === "artms";
    successes.push([item.tokenId, tracked ? meta.slug : null]);
    if (!tracked) continue;
    trackedMintsAdded++;
    const memberId =
      memberLookup.get(
        `${meta.artistId}:${normalizeMemberKey(meta.rawMember)}`,
      ) ?? null;

    const existing = colDeltas.get(meta.slug);
    if (existing) {
      existing.count++;
      if (item.timestampIso < existing.firstAt)
        existing.firstAt = item.timestampIso;
      if (item.timestampIso > existing.lastAt)
        existing.lastAt = item.timestampIso;
    } else {
      colDeltas.set(meta.slug, {
        meta,
        memberId,
        count: 1,
        firstAt: item.timestampIso,
        lastAt: item.timestampIso,
      });
    }

    const day = item.timestampIso.slice(0, 10);
    const dKey = `${meta.slug}|${day}`;
    const dPrev = dailyDeltas.get(dKey);
    if (dPrev) {
      dPrev.count++;
    } else {
      dailyDeltas.set(dKey, {
        slug: meta.slug,
        date: day,
        count: 1,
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
        if (item.timestampIso > rbPrev.lastAt)
          rbPrev.lastAt = item.timestampIso;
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

  // A duplicate marker is a hard rollback, never permission to add a delta.
  // Ledger changes, both aggregate scopes and the publication flag are atomic.
  for (let offset = 0; offset < successes.length; offset += 100) {
    const rows = JSON.stringify(successes.slice(offset, offset + 100));
    writeStmts.push(
      env.DB.prepare(
        `INSERT INTO processed_live_mints (token_id, synced_at)
        SELECT value->>0, ? FROM json_each(?)`,
      ).bind(now, rows),
      env.DB.prepare(
        `UPDATE live_mint_events SET
          status = CASE WHEN value->>1 IS NULL THEN 'ignored' ELSE 'applied' END,
          collection_slug = value->>1, last_error = NULL, retry_at = 0
        FROM json_each(?) WHERE token_id = value->>0 AND status = 'pending'`,
      ).bind(rows),
    );
  }

  // Historical totals may predate this ledger. Keep the old lower bound
  // until we can reconstruct the historical wallet union from archived events.
  const upsertCol = env.DB.prepare(
    `INSERT INTO collections
      (slug, collection_id, artist_id, member_id, raw_member_name, season, objekt_class, collection_no, on_offline, como_amount, total_mints, max_serial, spun_count, unique_minters, first_mint_at, last_mint_at, front_image_url, thumbnail_image_url, accent_color, background_color, text_color, is_unobtainable, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, (${cardWallets}), ?, ?, ?, ?, ?, ?, NULL, 0, ?)
     ON CONFLICT(slug) DO UPDATE SET
       total_mints = collections.total_mints + excluded.total_mints,
       max_serial = MAX(collections.max_serial, collections.total_mints + excluded.total_mints),
       unique_minters = MAX(collections.unique_minters, excluded.unique_minters),
       first_mint_at = CASE WHEN collections.first_mint_at IS NULL OR excluded.first_mint_at < collections.first_mint_at THEN excluded.first_mint_at ELSE collections.first_mint_at END,
       last_mint_at = CASE WHEN collections.last_mint_at IS NULL OR excluded.last_mint_at > collections.last_mint_at THEN excluded.last_mint_at ELSE collections.last_mint_at END,
       front_image_url = COALESCE(NULLIF(collections.front_image_url, ''), excluded.front_image_url),
       accent_color = COALESCE(collections.accent_color, excluded.accent_color),
       updated_at = excluded.updated_at`,
  );

  for (const d of colDeltas.values()) {
    const como =
      d.meta.objektClass === "Double" || d.meta.objektClass === "Premier"
        ? 2
        : 1;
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
        d.meta.slug,
        d.meta.slug,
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
     VALUES (?, ?, ?, (${dayWallets}), 0)
     ON CONFLICT(collection_slug, mint_date) DO UPDATE SET
       mint_count = collection_daily_mints.mint_count + excluded.mint_count,
       unique_minters = MAX(collection_daily_mints.unique_minters, excluded.unique_minters)`,
  );
  for (const d of dailyDeltas.values()) {
    writeStmts.push(
      upsertDaily.bind(d.slug, d.date, d.count, d.slug, d.date, d.slug, d.date),
    );
  }

  const upsertRoundBuyer = env.DB.prepare(
    `INSERT INTO live_round_buyers (round_slug, member_id, wallet, mint_count, last_mint_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(round_slug, member_id, wallet) DO UPDATE SET
       mint_count = live_round_buyers.mint_count + excluded.mint_count,
       last_mint_at = MAX(live_round_buyers.last_mint_at, excluded.last_mint_at)`,
  );
  for (const rb of roundBuyerDeltas.values()) {
    writeStmts.push(
      upsertRoundBuyer.bind(
        rb.roundSlug,
        rb.memberId,
        rb.wallet,
        rb.count,
        rb.lastAt,
      ),
    );
  }
  if (successes.length) {
    writeStmts.push(
      env.DB.prepare(
        "UPDATE sync_state SET total_tokens_indexed = total_tokens_indexed + ? WHERE chain = 'base'",
      ).bind(successes.length),
    );
  }
  if (batch.length) await env.DB.batch(writeStmts);
  return {
    trackedMintsAdded,
    tokensResolved: successes.length,
    attempted: batch.length,
  };
}

// One bounded set at a time can be awaiting publication. Always drain
// that set before applying another, including on ticks with no new logs.
async function syncWithLease(
  env: Env & {
    ARCHIVE_IGNORED_DAYS?: string;
    ARCHIVE_TRACKED_DAYS?: string;
    D1_BUDGET_BYTES?: string;
  },
  owner: string,
): Promise<LiveSyncResult> {
  const db = createDb(env.DB);
  const maxTokens = mintBudget(env.SYNC_MAX_TOKENS);
  const recovering = await env.DB.prepare(
    "SELECT token_id FROM live_mint_events WHERE status = 'applied' LIMIT 1",
  ).first();
  const {
    baseRpcUrls,
    headBlock,
    fromBlock,
    toBlock,
    partial,
    latestLogIso,
    p2pTransfersBuffered,
  } = await captureTransfers(env, owner, maxTokens, !!recovering);

  // Load member lookup maps once (shared by mint sync, trade settling, spins, and live leaderboards)
  const allMembers = await db.select().from(members);
  const memberLookup = new Map<string, string>();
  const codeLookup = new Map<string, string>();
  const memberInfoById = new Map<string, { name: string; hexColor: string }>();
  for (const m of allMembers) {
    memberInfoById.set(m.id, { name: m.name, hexColor: m.hexColor });
    memberLookup.set(`${m.artistId}:${normalizeMemberKey(m.name)}`, m.id);
    memberLookup.set(`${m.artistId}:${normalizeMemberKey(m.cosmoName)}`, m.id);
    memberLookup.set(`${m.artistId}:${normalizeMemberKey(m.fullName)}`, m.id);
    codeLookup.set(`${m.artistId}:${m.code.toUpperCase()}`, m.id);
  }

  // An applied batch has already consumed its Spin inputs. Resolving the
  // next page here changes the supply observed for those sacrifices and
  // can introduce new candidates into a partially published batch.
  const spinLogs = recovering
    ? []
    : await nextSpinInputs(env.DB, maxTokens, partial);
  const recordInputs = () =>
    recordLiveSpinInputs(db, env.DB, {
      owner,
      spinLogs,
      maxMetaBudget: spinLogs.length,
      memberLookup,
      fetchMeta: fetchMetaV3,
    });
  const mintSlots = maxTokens - Math.max(0, spinLogs.length - spinAllowance);
  const { tokensResolved, trackedMintsAdded, attempted, spinsProcessed } =
    recovering
      ? {
          tokensResolved: 0,
          trackedMintsAdded: 0,
          attempted: 0,
          spinsProcessed: 0,
        }
      : await resolveQueuedMints(
          env,
          owner,
          mintSlots,
          memberLookup,
          spinLogs.length ? recordInputs : null,
        );
  const applied = await env.DB.prepare(
    `SELECT e.token_id AS tokenId, e.tx_hash AS txHash, e.block_number AS blockNumber, e.log_index AS logIndex,
            e.minted_at AS timestampIso, e.minter, e.tx_wallet_mints AS txCount,
            e.spin_reward AS paired, e.wallet_applied AS walletApplied,
            c.slug, c.collection_id AS collectionId, c.artist_id AS artistId,
            c.raw_member_name AS rawMember, c.season, c.objekt_class AS objektClass,
            c.collection_no AS collectionNo, c.on_offline AS onOffline,
            COALESCE(c.front_image_url, '') AS imageUrl, COALESCE(c.background_color, '#09090b') AS backgroundColor
     FROM live_mint_events e LEFT JOIN collections c ON e.collection_slug = c.slug
     WHERE e.status = 'applied' ORDER BY e.block_number, e.log_index, e.token_id`,
  ).all<
    ParsedMeta &
      Omit<LiveResolvedMint, "meta"> & {
        txCount: number;
        paired: number;
        walletApplied: number;
      }
  >();
  const okResolvedMints: LiveResolvedMint[] = [];
  const txWalletMintCounts = new Map<string, number>();
  const alreadyPaired = new Set<number>();
  const walletsApplied = new Set<number>();
  const colDeltas = new Map<string, { meta: ParsedMeta }>();
  for (const row of applied.results) {
    if (!row.slug) throw new Error("Missing collection for applied Base mint");
    const {
      tokenId,
      txHash,
      blockNumber,
      logIndex,
      minter,
      timestampIso,
      txCount,
      paired,
      walletApplied,
      ...meta
    } = row;
    okResolvedMints.push({
      tokenId,
      txHash,
      blockNumber,
      logIndex,
      minter,
      timestampIso,
      meta,
    });
    colDeltas.set(meta.slug, { meta });
    txWalletMintCounts.set(`${txHash}|${minter}`, txCount);
    if (paired) alreadyPaired.add(tokenId);
    if (walletApplied) walletsApplied.add(tokenId);
  }
  const pending = await env.DB.prepare(
    `SELECT COUNT(*) AS n, EXISTS(
       SELECT 1 FROM live_mint_events WHERE ${readyMint} AND retry_at = 0
     ) AS fresh FROM live_mint_events WHERE status = 'pending'`,
  ).first<{ n: number; fresh: number }>();
  const allConsumed = !recovering && !partial && !pending?.fresh;
  const spinRes = await pairLiveSpinMints(db, env.DB, {
    chain: "base",
    owner,
    resolvedMints: okResolvedMints.filter(
      (m) => !alreadyPaired.has(m.tokenId) && !walletsApplied.has(m.tokenId),
    ),
    txWalletMintCounts,
    referenceIso: latestLogIso,
    memberLookup,
  });
  for (const id of alreadyPaired) spinRes.pairedSpinRewardTokenIds.add(id);

  if (!recovering) {
    for (const meta of await reviewReleases(
      db,
      env.DB,
      owner,
      allConsumed ? 5 : 2,
    ))
      colDeltas.set(meta.slug, { meta });
  }

  let roundsUpdated = 0;
  let leaderboardSeasonsUpdated = 0;
  let seasonalUnresolved = 0;
  let seasonalWalletRowsRead = 0;
  if (colDeltas.size > 0) {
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
      owner,
    );
    roundsUpdated = rec.roundsUpdated;

    const lbRes = await updateLiveSeasonalLeaderboards(db, env.DB, {
      owner,
      walletsApplied,
      resolvedMints: okResolvedMints,
      pairedSpinRewardTokenIds: spinRes.pairedSpinRewardTokenIds,
      cutoffByCard: rec.cutoffByCard,
      allMembers,
      memberLookup,
      codeLookup,
    });
    leaderboardSeasonsUpdated = lbRes.leaderboardSeasonsUpdated;
    seasonalUnresolved = lbRes.seasonalUnresolved;
    seasonalWalletRowsRead = lbRes.seasonalWalletRowsRead;
    if (okResolvedMints.length)
      await env.DB.batch([
        leaseFence(env.DB, owner),
        env.DB.prepare(
          "UPDATE live_mint_events SET status = 'published' WHERE status = 'applied'",
        ),
        env.DB.prepare(
          "UPDATE live_sync_guard SET published_at = ? WHERE chain = 'base'",
        ).bind(new Date().toISOString()),
      ]);
  }
  const corrections = recovering
    ? { tokens: 0, rowsRead: 0 }
    : await reconcileReleaseCredits(db, env.DB, {
        owner,
        allMembers,
        memberLookup,
        codeLookup,
      });
  seasonalWalletRowsRead += corrections.rowsRead;
  // Only settle P2P trades when caught up on mints (dedicate 100% of subrequests to mints during drops!)
  let tradesDetected = 0;
  const remainingTradeBudget = allConsumed
    ? Math.max(0, Math.min(25, Math.max(46, mintSlots) - attempted - 4))
    : 0;
  if (remainingTradeBudget >= 2) {
    const settled = await settlePendingTradesInD1(db, env.DB, {
      referenceIso: latestLogIso,
      owner,
      maxMetaBudget: remainingTradeBudget,
      memberLookup,
      memberInfoById,
    }).catch(() => {
      console.warn("Trade settlement deferred. Open transfers retained.");
      return { tradesDetected: 0 };
    });
    tradesDetected = settled.tradesDetected;
  }

  // Keep cached COSMO drop schedule warm in D1 (refreshes at most once every 30 min)
  await refreshDropScheduleIfStale(db, env.DB, owner).catch(() => 0);

  // Sync live Base Gravity votes, reveals, and metadata (only when caught up on Objekt mints)
  const gravitySync = allConsumed
    ? await runLiveGravitySync(db, env.DB, baseRpcUrls, headBlock, owner).catch(
        () => {
          console.warn("Base Gravity scan deferred. Check capture and pending poll coverage.");
          return {
          metadataRefreshed: 0,
          votesAdded: 0,
          revealsDecoded: 0,
          pollsRecomputed: 0,
          fromBlock: 0,
          toBlock: 0,
          };
        },
      )
    : { votesAdded: 0, pollsRecomputed: 0 };
  let archivedIgnoredMints = 0;
  let trackedArchive = null;
  let archiveFailed = false;
  if (allConsumed && toBlock === headBlock && env.ARCHIVE_TRACKED_DAYS) {
    try {
      await checkTrackedArchive(env.DB, env.SNAPSHOTS, owner);
      trackedArchive = await archiveTracked(
        env.DB,
        env.SNAPSHOTS,
        owner,
        env.ARCHIVE_TRACKED_DAYS,
      );
    } catch {
      archiveFailed = true;
      console.error(JSON.stringify({ event: "tracked_archive_failed" }));
    }
  }
  if (allConsumed && env.ARCHIVE_IGNORED_DAYS) {
    try {
      archivedIgnoredMints = await archiveIgnoredMints(
        env.DB,
        env.SNAPSHOTS,
        owner,
        env.ARCHIVE_IGNORED_DAYS,
      );
    } catch {
      // Mint publication is independent of archival. Retry on a later tick.
      archiveFailed = true;
      console.error(JSON.stringify({ event: "ignored_mint_archive_failed" }));
    }
  }
  try {
    const storage = await measureStorage(env.DB, env.D1_BUDGET_BYTES, true);
    if (
      storage.capacityStatus === "warning" ||
      storage.capacityStatus === "critical"
    )
      console.warn(JSON.stringify({ event: "storage_capacity", ...storage }));
  } catch {
    console.error(JSON.stringify({ event: "storage_measurement_failed" }));
  }
  return {
    fromBlock,
    archivedIgnoredMints,
    trackedArchive,
    archiveFailed,
    toBlock,
    headBlock,
    tokensResolved,
    pendingMints: pending?.n ?? 0,
    partialBlock: partial,
    trackedMintsAdded,
    roundsUpdated,
    p2pTransfersBuffered,
    tradesDetected,
    spinsProcessed,
    spinsPaired: spinRes.spinsPaired,
    leaderboardSeasonsUpdated,
    seasonalUnresolved,
    seasonalCorrections: corrections.tokens,
    seasonalWalletRowsRead,
    gravityVotesAdded: gravitySync.votesAdded,
    gravityPollsRecomputed: gravitySync.pollsRecomputed,
  };
}

export async function runEdgeLiveSync(env: Env): Promise<LiveSyncResult> {
  const result = await withSyncLease(env.DB, (owner) =>
    syncWithLease(env, owner),
  );
  return (
    result ?? {
      fromBlock: 0,
      toBlock: 0,
      headBlock: 0,
      tokensResolved: 0,
      trackedMintsAdded: 0,
      roundsUpdated: 0,
      p2pTransfersBuffered: 0,
      tradesDetected: 0,
      skippedReason: "sync_in_progress",
    }
  );
}
