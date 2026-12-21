import { sql } from "drizzle-orm";
import {
  blob,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const artists = sqliteTable("artists", {
  id: text("id").primaryKey(), // "triples" | "artms"
  name: text("name").notNull(),
  cosmoArtistName: text("cosmo_artist_name").notNull(),
  isPrimary: integer("is_primary", { mode: "boolean" }).notNull().default(false),
  accentColor: text("accent_color").notNull(),
  debutDate: text("debut_date").notNull(),
});

export const members = sqliteTable(
  "members",
  {
    id: text("id").primaryKey(), // e.g. "triples-yooyeon"
    artistId: text("artist_id")
      .notNull()
      .references(() => artists.id, { onDelete: "cascade" }),
    code: text("code").notNull(), // "S1".."S24", "A1".."A5"
    memberOrder: integer("member_order").notNull(),
    name: text("name").notNull(),
    fullName: text("full_name").notNull(),
    cosmoName: text("cosmo_name").notNull(),
    hexColor: text("hex_color").notNull(),
    revealDate: text("reveal_date").notNull(),
  },
  (t) => [
    index("idx_members_artist_order").on(t.artistId, t.memberOrder),
  ],
);

export const collections = sqliteTable(
  "collections",
  {
    slug: text("slug").primaryKey(), // e.g. "ever01-yooyeon-301z"
    collectionId: text("collection_id").notNull(), // raw COSMO collectionId
    artistId: text("artist_id")
      .notNull()
      .references(() => artists.id, { onDelete: "cascade" }),
    memberId: text("member_id").references(() => members.id, {
      onDelete: "set null",
    }),
    rawMemberName: text("raw_member_name").notNull(),
    season: text("season").notNull(), // e.g. "Atom01", "Ever01"
    objektClass: text("objekt_class").notNull(), // "First" | "Double" | "Special" | "Premier" | "Motion" | "Welcome" | "Zero"
    collectionNo: text("collection_no").notNull(), // e.g. "101Z", "301Z", "401A"
    onOffline: text("on_offline").notNull(), // "online" | "offline"
    comoAmount: integer("como_amount").notNull().default(1),
    totalMints: integer("total_mints").notNull().default(0),
    maxSerial: integer("max_serial").notNull().default(0),
    spunCount: integer("spun_count").notNull().default(0),
    uniqueMinters: integer("unique_minters").notNull().default(0),
    firstMintAt: text("first_mint_at"),
    lastMintAt: text("last_mint_at"),
    frontImageUrl: text("front_image_url"),
    thumbnailImageUrl: text("thumbnail_image_url"),
    accentColor: text("accent_color"),
    backgroundColor: text("background_color"),
    textColor: text("text_color"),
    isUnobtainable: integer("is_unobtainable", { mode: "boolean" })
      .notNull()
      .default(false),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("idx_collections_artist_season").on(t.artistId, t.season, t.objektClass),
    index("idx_collections_member").on(t.memberId),
    index("idx_collections_first_mint").on(t.artistId, t.firstMintAt),
  ],
);

export const collectionDailyMints = sqliteTable(
  "collection_daily_mints",
  {
    collectionSlug: text("collection_slug")
      .notNull()
      .references(() => collections.slug, { onDelete: "cascade" }),
    mintDate: text("mint_date").notNull(), // YYYY-MM-DD (UTC)
    mintCount: integer("mint_count").notNull().default(0),
    uniqueMinters: integer("unique_minters").notNull().default(0),
    spinCount: integer("spin_count").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.collectionSlug, t.mintDate] }),
    index("idx_daily_mints_date").on(t.mintDate),
  ],
);

export const roundDailyMints = sqliteTable(
  "round_daily_mints",
  {
    roundSlug: text("round_slug")
      .notNull()
      .references(() => saleRounds.slug, { onDelete: "cascade" }),
    mintDate: text("mint_date").notNull(), // YYYY-MM-DD (UTC)
    mintCount: integer("mint_count").notNull().default(0),
    uniqueBuyers: integer("unique_buyers").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.roundSlug, t.mintDate] }),
    index("idx_round_daily_date").on(t.mintDate),
  ],
);

export const saleRounds = sqliteTable(
  "sale_rounds",
  {
    slug: text("slug").primaryKey(), // e.g. "triples-divine01-dco-301z"
    artistId: text("artist_id")
      .notNull()
      .references(() => artists.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    season: text("season").notNull(),
    objektClass: text("objekt_class").notNull(), // "First" | "Double" | "Premier" | "Motion" | "Mixed"
    onOffline: text("on_offline").notNull().default("online"),
    saleMechanic: text("sale_mechanic").notNull(), // "member_select" | "random_pack" | "unit_select" | "unit_random" | "physical_scan" | "reward"
    startAt: text("start_at").notNull(),
    endAt: text("end_at"),
    unitPriceUsd: real("unit_price_usd"),
    totalMints: integer("total_mints").notNull().default(0),
    uniqueBuyers: integer("unique_buyers").notNull().default(0),
    participatingMembers: integer("participating_members").notNull().default(0),
    includeInPopularity: integer("include_in_popularity", { mode: "boolean" })
      .notNull()
      .default(true),
    isAutoDetected: integer("is_auto_detected", { mode: "boolean" })
      .notNull()
      .default(false),
    notes: text("notes"),
    apolloEventSlug: text("apollo_event_slug"),
    apolloEventName: text("apollo_event_name"),
    apolloEventType: text("apollo_event_type"),
    apolloEraName: text("apollo_era_name"),
    apolloTwitterUrl: text("apollo_twitter_url"),
    apolloDescription: text("apollo_description"),
  },
  (t) => [
    index("idx_sale_rounds_artist_start").on(t.artistId, t.startAt),
    index("idx_sale_rounds_popularity").on(t.artistId, t.includeInPopularity, t.startAt),
  ],
);

export const saleRoundCollections = sqliteTable(
  "sale_round_collections",
  {
    roundSlug: text("round_slug")
      .notNull()
      .references(() => saleRounds.slug, { onDelete: "cascade" }),
    collectionSlug: text("collection_slug")
      .notNull()
      .references(() => collections.slug, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.roundSlug, t.collectionSlug] }),
    index("idx_src_collection").on(t.collectionSlug),
  ],
);

export const saleRoundMemberStats = sqliteTable(
  "sale_round_member_stats",
  {
    roundSlug: text("round_slug")
      .notNull()
      .references(() => saleRounds.slug, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    mintCount: integer("mint_count").notNull().default(0),
    uniqueBuyers: integer("unique_buyers").notNull().default(0),
    mintsPerBuyer: real("mints_per_buyer").notNull().default(1),
    topBuyerSharePct: real("top_buyer_share_pct"),
    rank: integer("rank").notNull(),
    uniqueBuyersRank: integer("unique_buyers_rank").notNull().default(1),
    sharePct: real("share_pct").notNull(), // 0..100
    uniqueBuyersSharePct: real("unique_buyers_share_pct").notNull().default(0),
    relativeIndex: real("relative_index").notNull(), // 1.0 = exact round mean
    uniqueBuyersRelativeIndex: real("unique_buyers_relative_index")
      .notNull()
      .default(1),
    zScore: real("z_score").notNull(),
    rankDeltaPrev: integer("rank_delta_prev"), // positive = improved (e.g. #4 -> #2 = +2)
    rolling5Rank: real("rolling5_rank"),
    rolling10Rank: real("rolling10_rank"),
    rolling5RelativeIndex: real("rolling5_relative_index"),
    rolling10RelativeIndex: real("rolling10_relative_index"),
    isAnomaly: integer("is_anomaly", { mode: "boolean" }).notNull().default(false),
    anomalyDirection: text("anomaly_direction"), // "surge" | "drop" | null
    anomalyReason: text("anomaly_reason"),
  },
  (t) => [
    primaryKey({ columns: [t.roundSlug, t.memberId] }),
    index("idx_srms_member").on(t.memberId),
    index("idx_srms_round_rank").on(t.roundSlug, t.rank),
  ],
);

export const events = sqliteTable(
  "events",
  {
    id: text("id").primaryKey(),
    artistId: text("artist_id")
      .notNull()
      .references(() => artists.id, { onDelete: "cascade" }),
    eventDate: text("event_date").notNull(), // YYYY-MM-DD
    endDate: text("end_date"),
    category: text("category").notNull(), // "comeback" | "gravity" | "subunit" | "variety" | "viral" | "tour" | "hiatus" | "controversy" | "reveal"
    title: text("title").notNull(),
    summary: text("summary").notNull(),
    sourceUrl: text("source_url"),
  },
  (t) => [
    index("idx_events_artist_date").on(t.artistId, t.eventDate),
  ],
);

export const eventMembers = sqliteTable(
  "event_members",
  {
    eventId: text("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.eventId, t.memberId] }),
    index("idx_event_members_member").on(t.memberId),
  ],
);

export const syncState = sqliteTable("sync_state", {
  chain: text("chain").primaryKey(), // "polygon" | "abstract"
  lastIndexedBlock: integer("last_indexed_block").notNull().default(0),
  lastIndexedTimestamp: text("last_indexed_timestamp"),
  totalTokensIndexed: integer("total_tokens_indexed").notNull().default(0),
  updatedAt: text("updated_at").notNull(),
});

// Retain Base inputs across ticks. "applied" means the mint and wallet totals
// committed together but derived views still need publication.
export const liveMintEvents = sqliteTable(
  "live_mint_events",
  {
    tokenId: integer("token_id").primaryKey(),
    txHash: text("tx_hash").notNull(),
    logIndex: integer("log_index").notNull(),
    blockNumber: integer("block_number").notNull(),
    mintedAt: text("minted_at").notNull(),
    minter: text("minter").notNull(),
    txWalletMints: integer("tx_wallet_mints").notNull(),
    status: text("status", { enum: ["pending", "applied", "published", "ignored"] }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    retryAt: integer("retry_at").notNull().default(0),
    lastError: text("last_error"),
    collectionSlug: text("collection_slug"),
    spinReward: integer("spin_reward", { mode: "boolean" }).notNull().default(false),
    spinInputSeason: text("spin_input_season"),
    walletApplied: integer("wallet_applied", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [
    index("idx_live_mint_queue").on(t.status, t.retryAt, t.blockNumber, t.logIndex),
    index("idx_live_mint_wallets").on(t.collectionSlug, t.minter, t.mintedAt),
    index("idx_live_spin_rewards").on(t.collectionSlug, t.minter).where(sql`spin_reward = 1`),
  ],
);

// Content-addressed R2 objects with a durable D1 receipt for each compacted batch.
export const ignoredMintArchives = sqliteTable("ignored_mint_archives", {
  digest: text("digest").primaryKey(),
  eventCount: integer("event_count").notNull(),
  archivedAt: text("archived_at").notNull(),
});

// Private Base archive. Each compact fact points to the immutable R2 page
// containing the original row. IDs are local to this database generation.
export const archiveBatches = sqliteTable("archive_batches", {
  id: integer("id").primaryKey(),
  digest: text("digest").notNull().unique(),
  archivedAt: text("archived_at").notNull(),
  bytes: integer("bytes").notNull(),
  mints: integer("mints").notNull(),
  spins: integer("spins").notNull(),
  buyers: integer("buyers").notNull(),
  verifiedAt: text("verified_at"),
  failureAt: text("failure_at"),
}, t => [index("idx_archive_check").on(t.verifiedAt)]);
export const archiveWallets = sqliteTable("archive_wallets", {
  id: integer("id").primaryKey(),
  wallet: text("wallet").notNull().unique(),
});
export const archiveCards = sqliteTable("archive_cards", {
  id: integer("id").primaryKey(),
  slug: text("slug").notNull().unique(),
});
export const archiveGroups = sqliteTable("archive_groups", {
  id: integer("id").primaryKey(),
  roundSlug: text("round_slug").notNull(),
  memberId: text("member_id").notNull(),
}, t => [uniqueIndex("idx_archive_group").on(t.roundSlug, t.memberId)]);

export const archivedMints = sqliteTable("archived_mints", {
  tokenId: integer("token_id").primaryKey(),
  batchId: integer("batch_id").notNull().references(() => archiveBatches.id),
  walletId: integer("wallet_id").notNull().references(() => archiveWallets.id),
  cardId: integer("card_id").notNull().references(() => archiveCards.id),
  mintDate: text("mint_date").notNull(),
  spinReward: integer("spin_reward").notNull(),
  spinInputSeason: text("spin_input_season"),
}, t => [
  index("idx_archived_wallets").on(t.cardId, t.walletId, t.mintDate),
  index("idx_archived_rewards").on(t.cardId, t.walletId).where(sql`spin_reward = 1`),
]);
export const archivedSpins = sqliteTable("archived_spins", {
  txHash: blob("tx_hash").notNull(),
  logIndex: integer("log_index").notNull(),
  batchId: integer("batch_id").notNull().references(() => archiveBatches.id),
}, t => [primaryKey({columns: [t.txHash, t.logIndex]})]);
export const archivedBuyers = sqliteTable("archived_buyers", {
  groupId: integer("group_id").notNull().references(() => archiveGroups.id),
  walletId: integer("wallet_id").notNull().references(() => archiveWallets.id),
  batchId: integer("batch_id").notNull().references(() => archiveBatches.id),
  mintCount: integer("mint_count").notNull(),
}, t => [primaryKey({columns: [t.groupId, t.walletId, t.batchId]})]);

export const storageSamples = sqliteTable("storage_samples", {
  day: text("day").primaryKey(),
  bytes: integer("bytes").notNull(),
});

export const liveSpinQueue = sqliteTable(
  "live_spin_queue",
  {
    txHash: text("tx_hash").notNull(),
    logIndex: integer("log_index").notNull(),
    tokenId: integer("token_id").notNull(),
    blockNumber: integer("block_number").notNull(),
    spunAt: text("spun_at").notNull(),
    wallet: text("wallet").notNull(),
    attempts: integer("attempts").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.txHash, t.logIndex] })],
);

export const liveSyncGuard = sqliteTable("live_sync_guard", {
  chain: text("chain").primaryKey(),
  owner: text("owner").notNull(),
  expiresAt: integer("expires_at").notNull(),
  blockNumber: integer("block_number"),
  blockHash: text("block_hash"),
  complete: integer("complete", { mode: "boolean" }).notNull().default(false),
  publishedAt: text("published_at"),
});

export const processedLiveMints = sqliteTable(
  "processed_live_mints",
  {
    tokenId: integer("token_id").primaryKey(),
    syncedAt: text("synced_at").notNull(),
  },
  (t) => [index("idx_processed_live_mints_synced").on(t.syncedAt)],
);

/**
 * Secondary user-to-user trade analytics tables.
 * Strictly isolated from primary newly-minted sales (`collections`, `sale_rounds`).
 */
export const collectionTradeStats = sqliteTable(
  "collection_trade_stats",
  {
    collectionSlug: text("collection_slug").primaryKey(),
    collectionId: text("collection_id").notNull(),
    artistId: text("artist_id")
      .notNull()
      .references(() => artists.id, { onDelete: "cascade" }),
    memberId: text("member_id").references(() => members.id, {
      onDelete: "set null",
    }),
    rawMemberName: text("raw_member_name").notNull(),
    season: text("season").notNull(),
    objektClass: text("objekt_class").notNull(),
    collectionNo: text("collection_no").notNull(),
    onOffline: text("on_offline").notNull(),
    frontImageUrl: text("front_image_url"),
    backgroundColor: text("background_color"),
    tradedCount: integer("traded_count").notNull().default(0),
    tradeSessions: integer("trade_sessions").notNull().default(0),
    directTransferCount: integer("direct_transfer_count").notNull().default(0),
    uniqueTraders: integer("unique_traders").notNull().default(0),
    premiumCount: integer("premium_count").notNull().default(0),
    bulkCount: integer("bulk_count").notNull().default(0),
    premium2xCount: integer("premium_2x_count").notNull().default(0),
    premium3xCount: integer("premium_3x_count").notNull().default(0),
    avgExchangeRate: real("avg_exchange_rate").notNull().default(1),
    maxExchangeRate: real("max_exchange_rate").notNull().default(1),
    sameClassLegs: integer("same_class_legs").notNull().default(0),
    sameClassPremiumCount: integer("same_class_premium_count").notNull().default(0),
    sameClassBulkCount: integer("same_class_bulk_count").notNull().default(0),
    sameClass2xCount: integer("same_class_2x_count").notNull().default(0),
    sameClass3xCount: integer("same_class_3x_count").notNull().default(0),
    sameClassAvgRate: real("same_class_avg_rate").notNull().default(1),
    cleanSolo2xCount: integer("clean_solo_2x_count").notNull().default(0),
    cleanSolo3xCount: integer("clean_solo_3x_count").notNull().default(0),
    uniqueOverpayers: integer("unique_overpayers").notNull().default(0),
    sameEdition2xCount: integer("same_edition_2x_count").notNull().default(0),
    sameEdition3xCount: integer("same_edition_3x_count").notNull().default(0),
    sameEditionOverpayers: integer("same_edition_overpayers").notNull().default(0),
    firstTradeAt: text("first_trade_at"),
    lastTradeAt: text("last_trade_at"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("idx_cts_artist_traded").on(t.artistId, t.tradedCount),
    index("idx_cts_member").on(t.memberId),
    index("idx_cts_artist_season").on(t.artistId, t.season, t.objektClass),
  ],
);

export const memberTradeStats = sqliteTable(
  "member_trade_stats",
  {
    memberId: text("member_id")
      .primaryKey()
      .references(() => members.id, { onDelete: "cascade" }),
    artistId: text("artist_id")
      .notNull()
      .references(() => artists.id, { onDelete: "cascade" }),
    tradedCount: integer("traded_count").notNull().default(0),
    tradeSessions: integer("trade_sessions").notNull().default(0),
    directTransferCount: integer("direct_transfer_count").notNull().default(0),
    uniqueTraders: integer("unique_traders").notNull().default(0),
    collectionsTraded: integer("collections_traded").notNull().default(0),
    tradeRank: integer("trade_rank").notNull(),
    tradeSharePct: real("trade_share_pct").notNull(),
    tradeRelativeIndex: real("trade_relative_index").notNull(),
    premiumCount: integer("premium_count").notNull().default(0),
    bulkCount: integer("bulk_count").notNull().default(0),
    premium2xCount: integer("premium_2x_count").notNull().default(0),
    premium3xCount: integer("premium_3x_count").notNull().default(0),
    avgExchangeRate: real("avg_exchange_rate").notNull().default(1),
    maxExchangeRate: real("max_exchange_rate").notNull().default(1),
    sameClassLegs: integer("same_class_legs").notNull().default(0),
    sameClassPremiumCount: integer("same_class_premium_count").notNull().default(0),
    sameClassBulkCount: integer("same_class_bulk_count").notNull().default(0),
    sameClass2xCount: integer("same_class_2x_count").notNull().default(0),
    sameClass3xCount: integer("same_class_3x_count").notNull().default(0),
    sameClassAvgRate: real("same_class_avg_rate").notNull().default(1),
    cleanSolo2xCount: integer("clean_solo_2x_count").notNull().default(0),
    cleanSolo3xCount: integer("clean_solo_3x_count").notNull().default(0),
    cleanSoloBulkCount: integer("clean_solo_bulk_count").notNull().default(0),
    uniqueOverpayers: integer("unique_overpayers").notNull().default(0),
    topOverpayerSharePct: real("top_overpayer_share_pct"),
    sameEdition2xCount: integer("same_edition_2x_count").notNull().default(0),
    sameEdition3xCount: integer("same_edition_3x_count").notNull().default(0),
    sameEditionBulkCount: integer("same_edition_bulk_count").notNull().default(0),
    sameEditionOverpayers: integer("same_edition_overpayers").notNull().default(0),
    sameEditionTopSharePct: real("same_edition_top_share_pct"),
    lastTradeAt: text("last_trade_at"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("idx_mts_artist_rank").on(t.artistId, t.tradeRank)],
);

export const dailyTradeStats = sqliteTable(
  "daily_trade_stats",
  {
    artistId: text("artist_id")
      .notNull()
      .references(() => artists.id, { onDelete: "cascade" }),
    tradeDate: text("trade_date").notNull(), // YYYY-MM-DD (UTC)
    tradeSessions: integer("trade_sessions").notNull().default(0),
    asymmetricSessions: integer("asymmetric_sessions").notNull().default(0),
    ratio2xSessions: integer("ratio_2x_sessions").notNull().default(0),
    ratio3xSessions: integer("ratio_3x_sessions").notNull().default(0),
    sameClassAsymmetricSessions: integer("same_class_asymmetric_sessions")
      .notNull()
      .default(0),
    tradedObjekts: integer("traded_objekts").notNull().default(0),
    directTransfers: integer("direct_transfers").notNull().default(0),
    uniqueTraders: integer("unique_traders").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.artistId, t.tradeDate] }),
    index("idx_dts_date").on(t.tradeDate),
  ],
);

export const recentTrades = sqliteTable(
  "recent_trades",
  {
    tradeId: text("trade_id").notNull(),
    artistId: text("artist_id")
      .notNull()
      .references(() => artists.id, { onDelete: "cascade" }),
    chain: text("chain").notNull(), // "abstract" | "polygon"
    tradedAt: text("traded_at").notNull(),
    durationSeconds: integer("duration_seconds").notNull(),
    sideACount: integer("side_a_count").notNull(),
    sideBCount: integer("side_b_count").notNull(),
    isAsymmetric: integer("is_asymmetric", { mode: "boolean" })
      .notNull()
      .default(false),
    isSameClass: integer("is_same_class", { mode: "boolean" })
      .notNull()
      .default(false),
    isCleanSolo: integer("is_clean_solo", { mode: "boolean" })
      .notNull()
      .default(false),
    isSameEdition: integer("is_same_edition", { mode: "boolean" })
      .notNull()
      .default(false),
    ratioMultiple: real("ratio_multiple").notNull().default(1),
    walletAShort: text("wallet_a_short").notNull(),
    walletBShort: text("wallet_b_short").notNull(),
    sideASummary: text("side_a_summary").notNull(), // JSON array of traded legs
    sideBSummary: text("side_b_summary").notNull(), // JSON array of traded legs
  },
  (t) => [
    primaryKey({ columns: [t.tradeId, t.artistId] }),
    index("idx_recent_trades_artist_time").on(t.artistId, t.tradedAt),
  ],
);

export const tradeTokenEvidence = sqliteTable("trade_token_evidence", {
  tokenId: integer("token_id").primaryKey(),
  metadata: text("metadata"),
  attempts: integer("attempts").notNull().default(0),
  lastAttempt: integer("last_attempt").notNull().default(0),
});

export const tradeParticipants = sqliteTable("trade_participants", {
  scope: text("scope").notNull(),
  bucket: text("bucket").notNull(),
  wallet: text("wallet").notNull(),
}, t => [primaryKey({ columns: [t.scope, t.bucket, t.wallet] })]);

export const gravityReveals = sqliteTable("gravity_reveals", {
  txHash: text("tx_hash").primaryKey(),
  pollId: integer("poll_id").notNull(),
  tokenId: integer("token_id").notNull(),
  blockNumber: integer("block_number").notNull(),
  attempts: integer("attempts").notNull().default(0),
  decoded: text("decoded"),
  resolved: integer("resolved").notNull().default(0),
  lastAttempt: integer("last_attempt").notNull().default(0),
}, t => [index("gravity_reveal_retry").on(t.resolved, t.attempts, t.blockNumber),
  index("gravity_reveal_poll").on(t.pollId)]);

export const gravityCoverage = sqliteTable("gravity_coverage", {
  pollId: integer("poll_id").primaryKey(),
  finalizedBlock: integer("finalized_block"),
  state: text("state").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  dirty: integer("dirty").notNull().default(1),
  lastAttempt: integer("last_attempt").notNull().default(0),
});

export const pendingP2pTransfers = sqliteTable(
  "pending_p2p_transfers",
  {
    txHash: text("tx_hash").notNull(),
    logIndex: integer("log_index").notNull(),
    chain: text("chain").notNull(),
    blockNumber: integer("block_number").notNull(),
    transferredAt: text("transferred_at").notNull(),
    fromAddr: text("from_addr").notNull(),
    toAddr: text("to_addr").notNull(),
    pairKey: text("pair_key").notNull(),
    tokenId: integer("token_id").notNull(),
    status: text("status").notNull().default("open"), // "open" | "traded" | "expired"
  },
  (t) => [
    primaryKey({ columns: [t.txHash, t.logIndex] }),
    index("idx_ppt_status_pair").on(t.status, t.pairKey),
    index("idx_ppt_time").on(t.transferredAt),
  ],
);

/**
 * Immutable per-token COSMO v3 metadata cache & frozen pre-migration Polygon wallet
 * history cache used by the User Cost Estimator (`/wallet`).
 * Strictly read/write cache tables — never alters primary sales or round rankings.
 */
export const tokenMetadataCache = sqliteTable(
  "token_metadata_cache",
  {
    tokenId: integer("token_id").primaryKey(),
    slug: text("slug").notNull(),
    collectionId: text("collection_id").notNull(),
    artistId: text("artist_id").notNull(),
    rawArtist: text("raw_artist").notNull(),
    memberName: text("member_name").notNull(),
    season: text("season").notNull(),
    objektClass: text("objekt_class").notNull(),
    collectionNo: text("collection_no").notNull(),
    onOffline: text("on_offline").notNull(),
    imageUrl: text("image_url"),
    backgroundColor: text("background_color"),
    isMissing: integer("is_missing", { mode: "boolean" }).notNull().default(false),
    cachedAt: text("cached_at").notNull(),
  },
  (t) => [index("idx_tmc_slug").on(t.slug)],
);

export const walletPolygonCache = sqliteTable("wallet_polygon_cache", {
  polygonAddress: text("polygon_address").primaryKey(),
  logsJson: text("logs_json").notNull(),
  txCount: integer("tx_count").notNull().default(0),
  cachedAt: text("cached_at").notNull(),
});

/**
 * Drop-level release provenance & classification sourced from Apollo (https://apollo.cafe).
 * Keyed by normalized drop key (`artistId|seasonLower|collectionNoUpper`), shared across
 * all members of a drop so 1 polite Apollo lookup covers up to 24 member collections.
 */
export const apolloDropMetadata = sqliteTable(
  "apollo_drop_metadata",
  {
    dropKey: text("drop_key").primaryKey(),
    sampleApolloSlug: text("sample_apollo_slug").notNull(),
    artistId: text("artist_id").notNull(),
    season: text("season").notNull(),
    collectionNo: text("collection_no").notNull(),
    description: text("description"),
    eventSlug: text("event_slug"),
    eventName: text("event_name"),
    eventType: text("event_type"),
    eventDescription: text("event_description"),
    twitterUrl: text("twitter_url"),
    eraSlug: text("era_slug"),
    eraName: text("era_name"),
    eraImageUrl: text("era_image_url"),
    provenanceClass: text("provenance_class").notNull().default("unknown"),
    passBillingMonth: text("pass_billing_month"),
    passBillingLabel: text("pass_billing_label"),
    isFreeDistribution: integer("is_free_distribution", { mode: "boolean" })
      .notNull()
      .default(false),
    fetchedAt: text("fetched_at").notNull(),
  },
  (t) => [
    index("idx_adm_artist_class").on(t.artistId, t.provenanceClass),
    index("idx_adm_event_slug").on(t.eventSlug),
  ],
);

/**
 * Per-member collection supply (total + transferable), provenance, and secondary
 * market price stats cached from Apollo (https://apollo.cafe).
 */
export const apolloCollectionCache = sqliteTable(
  "apollo_collection_cache",
  {
    apolloSlug: text("apollo_slug").primaryKey(),
    dropKey: text("drop_key").notNull(),
    totalCopies: integer("total_copies").notNull().default(0),
    transferableCopies: integer("transferable_copies").notNull().default(0),
    transferablePct: real("transferable_pct").notNull().default(0),
    unobtainable: integer("unobtainable", { mode: "boolean" })
      .notNull()
      .default(false),
    description: text("description"),
    eventSlug: text("event_slug"),
    eventName: text("event_name"),
    eventType: text("event_type"),
    eventDescription: text("event_description"),
    twitterUrl: text("twitter_url"),
    eraSlug: text("era_slug"),
    eraName: text("era_name"),
    eraImageUrl: text("era_image_url"),
    medianPriceUsd: real("median_price_usd"),
    minPriceUsd: real("min_price_usd"),
    maxPriceUsd: real("max_price_usd"),
    listingCount: integer("listing_count"),
    priceUpdatedAt: text("price_updated_at"),
    fetchedAt: text("fetched_at").notNull(),
  },
  (t) => [index("idx_acc_drop_key").on(t.dropKey)],
);

/**
 * Verified on-chain COSMO Spin outcome statistics paired from `Transfer(wallet -> SPIN)`
 * and subsequent `Transfer(0x0 -> wallet)` reward mints (blank/nothing vs FCO vs SCO vs Premier).
 */
export const spinOutcomeStats = sqliteTable("spin_outcome_stats", {
  artistId: text("artist_id")
    .primaryKey()
    .references(() => artists.id, { onDelete: "cascade" }),
  totalPairedSpins: integer("total_paired_spins").notNull().default(0),
  blankCount: integer("blank_count").notNull().default(0),
  fcoCount: integer("fco_count").notNull().default(0),
  scoCount: integer("sco_count").notNull().default(0),
  premierCount: integer("premier_count").notNull().default(0),
  otherCount: integer("other_count").notNull().default(0),
  uniqueSpinners: integer("unique_spinners").notNull().default(0),
  sampleStartAt: text("sample_start_at"),
  sampleEndAt: text("sample_end_at"),
  updatedAt: text("updated_at").notNull(),
});

// Keep address membership after processed inputs move into verified archives.
// Imported outcome totals may not have a corresponding set of addresses.
export const spinWallets = sqliteTable("spin_wallets", {
  artistId: text("artist_id").notNull(),
  wallet: text("wallet").notNull(),
}, t => [primaryKey({ columns: [t.artistId, t.wallet] })]);

export const spinWalletCoverage = sqliteTable("spin_wallet_coverage", {
  artistId: text("artist_id").primaryKey(),
  outcomes: integer("outcomes").notNull(),
  wallets: integer("wallets").notNull(),
});

export const spinMemberOutcomeStats = sqliteTable(
  "spin_member_outcome_stats",
  {
    memberId: text("member_id")
      .primaryKey()
      .references(() => members.id, { onDelete: "cascade" }),
    artistId: text("artist_id")
      .notNull()
      .references(() => artists.id, { onDelete: "cascade" }),
    pairedSentCount: integer("paired_sent_count").notNull().default(0),
    pairedPulledCount: integer("paired_pulled_count").notNull().default(0),
    pairedBlankFromCount: integer("paired_blank_from_count").notNull().default(0),
    pairedRarePulledCount: integer("paired_rare_pulled_count").notNull().default(0),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("idx_smos_artist").on(t.artistId)],
);

export const recentNotableSpins = sqliteTable(
  "recent_notable_spins",
  {
    spinKey: text("spin_key").primaryKey(), // txHash:logIndex
    artistId: text("artist_id")
      .notNull()
      .references(() => artists.id, { onDelete: "cascade" }),
    chain: text("chain").notNull(), // "abstract" | "polygon"
    spunAt: text("spun_at").notNull(),
    walletShort: text("wallet_short").notNull(),
    inputTokenId: integer("input_token_id").notNull(),
    inputCollectionId: text("input_collection_id").notNull(),
    inputMemberName: text("input_member_name").notNull(),
    inputClass: text("input_class").notNull(),
    inputSeason: text("input_season").notNull(),
    inputCollectionNo: text("input_collection_no").notNull(),
    inputImageUrl: text("input_image_url"),
    inputSupply: integer("input_supply"),
    outcomeKind: text("outcome_kind").notNull(), // "blank" | "fco" | "sco" | "premier" | "other"
    outputTokenId: integer("output_token_id"),
    outputCollectionId: text("output_collection_id"),
    outputMemberName: text("output_member_name"),
    outputClass: text("output_class"),
    outputSeason: text("output_season"),
    outputCollectionNo: text("output_collection_no"),
    outputImageUrl: text("output_image_url"),
    delaySeconds: integer("delay_seconds"),
  },
  (t) => [
    index("idx_rns_artist_time").on(t.artistId, t.spunAt),
    index("idx_rns_artist_outcome").on(t.artistId, t.outcomeKind),
  ],
);

/**
 * Cached COSMO Objekt drop schedule (active, upcoming, and recent past drops)
 * synced automatically from Apollo's live events feed and cross-linked to sale_rounds.
 */
export const dropSchedule = sqliteTable(
  "drop_schedule",
  {
    slug: text("slug").primaryKey(),
    artistId: text("artist_id")
      .notNull()
      .references(() => artists.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    eventType: text("event_type").notNull(), // "shop" | "seasonal" | "tour" | "merch" | "offline" | "promotional" | "album"
    startAt: text("start_at"),
    endAt: text("end_at"),
    twitterUrl: text("twitter_url"),
    imageUrl: text("image_url"),
    source: text("source").notNull().default("apollo"), // "apollo" | "manual"
    fetchedAt: text("fetched_at").notNull(),
  },
  (t) => [
    index("idx_drop_schedule_artist_start").on(t.artistId, t.startAt),
    index("idx_drop_schedule_artist_end").on(t.artistId, t.endAt),
  ],
);

/**
 * Verified per-season COSMO Leaderboard Cutoffs (Objekts & Grids) for every member.
 *
 * Cross-verified against live COSMO Cream02 Top-10 leaderboards:
 * - Grids: exact count of seasonal online Special Class (`*Z`) grid-reward mints per minter wallet.
 * - Objekts: primary purchased/scanned seasonal mints (including paired `Si X Sj` Unit cards),
 *   excluding Special/Welcome/Zero/reward Premiers (`402Z`), reward Units (`602Z`), Apollo-verified
 *   free/Pass+ distributions, and exact wallet-paired COSMO Spin reward mints.
 */
export const seasonalLeaderboardCutoffs = sqliteTable(
  "seasonal_leaderboard_cutoffs",
  {
    artistId: text("artist_id")
      .notNull()
      .references(() => artists.id, { onDelete: "cascade" }),
    season: text("season").notNull(), // e.g. "Cream02", "Binary02"
    seasonOrder: integer("season_order").notNull(), // chronological 1..N per artist
    memberId: text("member_id")
      .notNull()
      .references(() => members.id, { onDelete: "cascade" }),
    seasonStartAt: text("season_start_at").notNull(),
    seasonEndAt: text("season_end_at").notNull(),
    // Seasonal Objekts Leaderboard Cutoffs
    objektTop1: integer("objekt_top1").notNull().default(0),
    objektTop3: integer("objekt_top3").notNull().default(0),
    objektTop10: integer("objekt_top10").notNull().default(0),
    objektTop25: integer("objekt_top25").notNull().default(0),
    objektTop50: integer("objekt_top50").notNull().default(0),
    objektTop10Sum: integer("objekt_top10_sum").notNull().default(0),
    objektTotalEligible: integer("objekt_total_eligible").notNull().default(0),
    objektUniqueCollectors: integer("objekt_unique_collectors").notNull().default(0),
    objektTop10SharePct: real("objekt_top10_share_pct").notNull().default(0),
    objektTop10EstUsd: real("objekt_top10_est_usd").notNull().default(0),
    objektCutoffRank: integer("objekt_cutoff_rank").notNull().default(1),
    objektBuyersRank: integer("objekt_buyers_rank").notNull().default(1),
    // Seasonal Grids Leaderboard Cutoffs
    gridTop1: integer("grid_top1").notNull().default(0),
    gridTop3: integer("grid_top3").notNull().default(0),
    gridTop10: integer("grid_top10").notNull().default(0),
    gridTop25: integer("grid_top25").notNull().default(0),
    gridTop50: integer("grid_top50").notNull().default(0),
    gridTotalCompleted: integer("grid_total_completed").notNull().default(0),
    gridUniqueGridders: integer("grid_unique_gridders").notNull().default(0),
    gridTop10SharePct: real("grid_top10_share_pct").notNull().default(0),
    gridCutoffRank: integer("grid_cutoff_rank").notNull().default(1),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.artistId, t.season, t.memberId] }),
    index("idx_slc_artist_season").on(t.artistId, t.seasonOrder),
    index("idx_slc_member").on(t.memberId, t.seasonOrder),
  ],
);

/**
 * Live per-wallet seasonal Objekt & Grid counters for active and newly launching
 * seasons, enabling Cloudflare Cron live-sync to recompute `seasonal_leaderboard_cutoffs`
 * dynamically every minute without touching historical closed seasons.
 */
export const seasonalWalletLeaderboard = sqliteTable(
  "seasonal_wallet_leaderboard",
  {
    artistId: text("artist_id").notNull(),
    season: text("season").notNull(),
    memberId: text("member_id").notNull(),
    wallet: text("wallet").notNull(),
    objektCount: integer("objekt_count").notNull().default(0),
    gridCount: integer("grid_count").notNull().default(0),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.artistId, t.season, t.memberId, t.wallet] }),
    index("idx_swl_obj").on(t.artistId, t.season, t.memberId, t.objektCount),
    index("idx_swl_grd").on(t.artistId, t.season, t.memberId, t.gridCount),
  ],
);

/**
 * Live COSMO Spin deduplication & 90-second Spin -> Reward Mint pairing buffer
 * used by the 1-minute edge cron worker to keep `collections.spun_count`,
 * `spin_outcome_stats`, `recent_notable_spins`, and leaderboard Spin exclusions live.
 */
export const processedLiveSpins = sqliteTable(
  "processed_live_spins",
  {
    txHash: text("tx_hash").notNull(),
    logIndex: integer("log_index").notNull(),
    wallet: text("wallet").notNull(),
    tokenId: integer("token_id").notNull(),
    spunAt: text("spun_at").notNull(),
    inputArtistId: text("input_artist_id"),
    inputMemberId: text("input_member_id"),
    inputCollectionId: text("input_collection_id"),
    inputMemberName: text("input_member_name"),
    inputClass: text("input_class"),
    inputSeason: text("input_season"),
    inputCollectionNo: text("input_collection_no"),
    inputImageUrl: text("input_image_url"),
    inputSupply: integer("input_supply"),
    status: text("status").notNull().default("open"), // "open" | "paired" | "blank"
    syncedAt: text("synced_at").notNull(),
    blockNumber: integer("block_number"),
    rewardTokenId: integer("reward_token_id"),
  },
  (t) => [
    primaryKey({ columns: [t.txHash, t.logIndex] }),
    index("idx_pls_wallet_time").on(t.wallet, t.spunAt),
    index("idx_pls_status_time").on(t.status, t.spunAt),
  ],
);

/**
 * Recent portion of the per-round distinct minter ledger. Combine it with
 * archived_buyers before computing distinct wallets and top shares so
 * multi-member & multi-card drops (e.g. 101–108Z FCOs, 24-member DCOs) compute
 * exact deduplicated `sale_rounds.unique_buyers` and per-member buyer counts
 * in real time rather than falling back to single-collection maximums.
 */
export const liveRoundBuyers = sqliteTable(
  "live_round_buyers",
  {
    roundSlug: text("round_slug").notNull(),
    memberId: text("member_id").notNull(),
    wallet: text("wallet").notNull(),
    mintCount: integer("mint_count").notNull().default(1),
    lastMintAt: text("last_mint_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.roundSlug, t.memberId, t.wallet] }),
    index("idx_lrb_round_wallet").on(t.roundSlug, t.wallet),
    index("idx_lrb_member_quantity").on(t.roundSlug, t.memberId, t.mintCount),
    index("idx_lrb_last_mint").on(t.lastMintAt),
  ],
);

/**
 * Exact all-time distinct purchasing wallets & minters per artist, deduplicated
 * across the complete Polygon + Abstract primary mint history. Live mint/spin
 * volumes are summed directly from `collections` at query time.
 */
export const artistAllTimeStats = sqliteTable("artist_all_time_stats", {
  artistId: text("artist_id")
    .primaryKey()
    .references(() => artists.id, { onDelete: "cascade" }),
  uniquePaidBuyers: integer("unique_paid_buyers").notNull().default(0),
  uniqueAllMinters: integer("unique_all_minters").notNull().default(0),
  snapshotBlock: integer("snapshot_block").notNull().default(0),
  snapshotAt: text("snapshot_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/**
 * Exact all-time distinct purchasing wallets & minters per member, deduplicated
 * across the complete Polygon + Abstract primary mint history so the front-page
 * overview can show true cross-round unique buyers alongside live purchased & spun counts.
 */
export const memberAllTimeStats = sqliteTable(
  "member_all_time_stats",
  {
    memberId: text("member_id")
      .primaryKey()
      .references(() => members.id, { onDelete: "cascade" }),
    artistId: text("artist_id")
      .notNull()
      .references(() => artists.id, { onDelete: "cascade" }),
    uniquePaidBuyers: integer("unique_paid_buyers").notNull().default(0),
    uniqueAllMinters: integer("unique_all_minters").notNull().default(0),
    snapshotBlock: integer("snapshot_block").notNull().default(0),
    snapshotAt: text("snapshot_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("idx_mats_artist").on(t.artistId)],
);

/**
 * COSMO Gravity voting sessions across Polygon (2022–Apr 2025) & Abstract (Apr 2025–present).
 * Metadata (titles, banners, poll schedules, candidate labels) is synced from Apollo/COSMO,
 * while all vote tallies, whale concentration, timelines, and wallet histories are computed
 * directly from on-chain Governor/Gravity `Voted` logs and `reveal()` transactions.
 */
export const gravities = sqliteTable(
  "gravities",
  {
    cosmoId: integer("cosmo_id").primaryKey(),
    artistId: text("artist_id")
      .notNull()
      .references(() => artists.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    bannerImageUrl: text("banner_image_url"),
    gravityType: text("gravity_type").notNull().default("event-gravity"), // "event-gravity" | "grand-gravity"
    pollType: text("poll_type").notNull().default("single-poll"), // "single-poll" | "combination-poll" | "unit-poll"
    chain: text("chain").notNull(), // "polygon" | "abstract"
    startAt: text("start_at").notNull(),
    endAt: text("end_at").notNull(),
    pollCount: integer("poll_count").notNull().default(0),
    totalComo: integer("total_como").notNull().default(0),
    totalVotes: integer("total_votes").notNull().default(0),
    uniqueVoters: integer("unique_voters").notNull().default(0),
    top10SharePct: real("top10_share_pct").notNull().default(0),
    flippedPollsCount: integer("flipped_polls_count").notNull().default(0),
    winnerSummary: text("winner_summary"),
    metadataSource: text("metadata_source").notNull().default("apollo"),
    fetchedAt: text("fetched_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("idx_gravities_artist_start").on(t.artistId, t.startAt),
    index("idx_gravities_artist_end").on(t.artistId, t.endAt),
  ],
);

export const gravityPolls = sqliteTable(
  "gravity_polls",
  {
    cosmoPollId: integer("cosmo_poll_id").primaryKey(),
    gravityId: integer("gravity_id")
      .notNull()
      .references(() => gravities.cosmoId, { onDelete: "cascade" }),
    artistId: text("artist_id")
      .notNull()
      .references(() => artists.id, { onDelete: "cascade" }),
    chain: text("chain").notNull(), // "polygon" | "abstract"
    comoTokenId: integer("como_token_id").notNull().default(1), // 1 = tripleS, 2 = ARTMS
    onChainPollId: integer("on_chain_poll_id").notNull(),
    indexInGravity: integer("index_in_gravity").notNull().default(1),
    title: text("title").notNull(),
    pollType: text("poll_type").notNull().default("single-poll"),
    imageUrl: text("image_url"),
    startAt: text("start_at").notNull(),
    endAt: text("end_at").notNull(),
    revealAt: text("reveal_at"),
    finalized: integer("finalized", { mode: "boolean" }).notNull().default(false),
    officialTotalComo: integer("official_total_como"),
    totalComo: integer("total_como").notNull().default(0),
    revealedComo: integer("revealed_como").notNull().default(0),
    totalVotes: integer("total_votes").notNull().default(0),
    revealedVotes: integer("revealed_votes").notNull().default(0),
    uniqueVoters: integer("unique_voters").notNull().default(0),
    avgComoPerVoter: real("avg_como_per_voter").notNull().default(0),
    medianComoPerVoter: real("median_como_per_voter").notNull().default(0),
    maxSingleVoteComo: integer("max_single_vote_como").notNull().default(0),
    maxWalletComo: integer("max_wallet_como").notNull().default(0),
    top1VoterSharePct: real("top1_voter_share_pct").notNull().default(0),
    top10VoterSharePct: real("top10_voter_share_pct").notNull().default(0),
    top25VoterSharePct: real("top25_voter_share_pct").notNull().default(0),
    oneComoVoterCount: integer("one_como_voter_count").notNull().default(0),
    oneComoVoterPct: real("one_como_voter_pct").notNull().default(0),
    whaleWalletCount: integer("whale_wallet_count").notNull().default(0),
    whaleComoSharePct: real("whale_como_share_pct").notNull().default(0),
    giniCoefficient: real("gini_coefficient").notNull().default(0),
    lastHourComo: integer("last_hour_como").notNull().default(0),
    lastHourComoPct: real("last_hour_como_pct").notNull().default(0),
    lastHourWindowMinutes: integer("last_hour_window_minutes").notNull().default(60),
    comoWinnerCandidateId: integer("como_winner_candidate_id"),
    voterWinnerCandidateId: integer("voter_winner_candidate_id"),
    flippedByWhales: integer("flipped_by_whales", { mode: "boolean" })
      .notNull()
      .default(false),
    winningMarginComo: integer("winning_margin_como").notNull().default(0),
    winningMarginPct: real("winning_margin_pct").notNull().default(0),
    decisiveTopVoters: integer("decisive_top_voters"),
    firstVoteBlock: integer("first_vote_block"),
    lastVoteBlock: integer("last_vote_block"),
    finalizedBlock: integer("finalized_block"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("idx_gp_gravity_idx").on(t.gravityId, t.indexInGravity),
    index("idx_gp_artist_start").on(t.artistId, t.startAt),
    index("idx_gp_chain_poll").on(t.chain, t.comoTokenId, t.onChainPollId),
  ],
);

export const gravityPollCandidates = sqliteTable(
  "gravity_poll_candidates",
  {
    cosmoPollId: integer("cosmo_poll_id")
      .notNull()
      .references(() => gravityPolls.cosmoPollId, { onDelete: "cascade" }),
    candidateId: integer("candidate_id").notNull(),
    cosmoChoiceId: text("cosmo_choice_id"),
    title: text("title").notNull(),
    description: text("description"),
    imageUrl: text("image_url"),
    memberId: text("member_id").references(() => members.id, {
      onDelete: "set null",
    }),
    memberIdsJson: text("member_ids_json"),
    comoAmount: integer("como_amount").notNull().default(0),
    voteCount: integer("vote_count").notNull().default(0),
    uniqueVoters: integer("unique_voters").notNull().default(0),
    comoSharePct: real("como_share_pct").notNull().default(0),
    voterSharePct: real("voter_share_pct").notNull().default(0),
    comoRank: integer("como_rank").notNull().default(0),
    voterRank: integer("voter_rank").notNull().default(0),
    avgComoPerVoter: real("avg_como_per_voter").notNull().default(0),
    officialComoUsed: integer("official_como_used"),
    officialRank: integer("official_rank"),
  },
  (t) => [
    primaryKey({ columns: [t.cosmoPollId, t.candidateId] }),
    index("idx_gpc_poll_rank").on(t.cosmoPollId, t.comoRank),
    index("idx_gpc_member").on(t.memberId),
  ],
);

export const gravityPollTimeline = sqliteTable(
  "gravity_poll_timeline",
  {
    cosmoPollId: integer("cosmo_poll_id")
      .notNull()
      .references(() => gravityPolls.cosmoPollId, { onDelete: "cascade" }),
    bucketStartAt: text("bucket_start_at").notNull(),
    bucketMinutes: integer("bucket_minutes").notNull().default(30),
    voteCount: integer("vote_count").notNull().default(0),
    comoAmount: integer("como_amount").notNull().default(0),
    uniqueVoters: integer("unique_voters").notNull().default(0),
    candidateComoJson: text("candidate_como_json"),
  },
  (t) => [
    primaryKey({ columns: [t.cosmoPollId, t.bucketStartAt] }),
    index("idx_gpt_poll_time").on(t.cosmoPollId, t.bucketStartAt),
  ],
);

export const gravityPollTopVoters = sqliteTable(
  "gravity_poll_top_voters",
  {
    cosmoPollId: integer("cosmo_poll_id")
      .notNull()
      .references(() => gravityPolls.cosmoPollId, { onDelete: "cascade" }),
    rank: integer("rank").notNull(),
    wallet: text("wallet").notNull(),
    nickname: text("nickname"),
    totalComo: integer("total_como").notNull().default(0),
    voteCount: integer("vote_count").notNull().default(0),
    sharePct: real("share_pct").notNull().default(0),
    primaryCandidateId: integer("primary_candidate_id"),
    candidatesJson: text("candidates_json"),
    firstVoteAt: text("first_vote_at").notNull(),
    lastVoteAt: text("last_vote_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.cosmoPollId, t.rank] }),
    index("idx_gptv_wallet").on(t.wallet),
  ],
);

export const gravityPollTopVotes = sqliteTable(
  "gravity_poll_top_votes",
  {
    cosmoPollId: integer("cosmo_poll_id")
      .notNull()
      .references(() => gravityPolls.cosmoPollId, { onDelete: "cascade" }),
    rank: integer("rank").notNull(),
    txHash: text("tx_hash").notNull(),
    logIndex: integer("log_index").notNull(),
    wallet: text("wallet").notNull(),
    nickname: text("nickname"),
    comoAmount: integer("como_amount").notNull().default(0),
    candidateId: integer("candidate_id"),
    votedAt: text("voted_at").notNull(),
    blockNumber: integer("block_number").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.cosmoPollId, t.rank] }),
    index("idx_gptvo_wallet").on(t.wallet),
  ],
);

export const gravityAllTimeVoters = sqliteTable(
  "gravity_all_time_voters",
  {
    artistId: text("artist_id")
      .notNull()
      .references(() => artists.id, { onDelete: "cascade" }),
    wallet: text("wallet").notNull(),
    nickname: text("nickname"),
    rank: integer("rank").notNull(),
    totalComo: integer("total_como").notNull().default(0),
    totalVotes: integer("total_votes").notNull().default(0),
    pollsParticipated: integer("polls_participated").notNull().default(0),
    gravitiesParticipated: integer("gravities_participated").notNull().default(0),
    winningPollCount: integer("winning_poll_count").notNull().default(0),
    revealedPollCount: integer("revealed_poll_count").notNull().default(0),
    maxSinglePollComo: integer("max_single_poll_como").notNull().default(0),
    maxSinglePollId: integer("max_single_poll_id"),
    chains: text("chains").notNull().default("abstract"), // "polygon" | "abstract" | "both"
    firstVoteAt: text("first_vote_at").notNull(),
    lastVoteAt: text("last_vote_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.artistId, t.wallet] }),
    index("idx_gatv_artist_rank").on(t.artistId, t.rank),
  ],
);

/**
 * Per-wallet × per-poll voting totals across full Polygon + Abstract history.
 * Powers instant `/wallet` Gravity voting history lookups for any user wallet.
 */
export const gravityWalletPollTotals = sqliteTable(
  "gravity_wallet_poll_totals",
  {
    wallet: text("wallet").notNull(),
    cosmoPollId: integer("cosmo_poll_id").notNull(),
    gravityId: integer("gravity_id").notNull(),
    artistId: text("artist_id").notNull(),
    chain: text("chain").notNull(),
    totalComo: integer("total_como").notNull().default(0),
    voteCount: integer("vote_count").notNull().default(0),
    primaryCandidateId: integer("primary_candidate_id"),
    candidatesJson: text("candidates_json"),
    votedForWinner: integer("voted_for_winner"), // 1 = picked winner, 0 = lost, NULL = unrevealed
    firstVoteAt: text("first_vote_at").notNull(),
    lastVoteAt: text("last_vote_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.wallet, t.cosmoPollId] }),
    index("idx_gwpt_wallet_time").on(t.wallet, t.firstVoteAt),
    index("idx_gwpt_poll").on(t.cosmoPollId),
  ],
);

/**
 * Aggregated member Gravity backing across member-selection and unit/combination polls,
 * cross-compared with Objekt sales rankings on `/gravity`.
 */
export const gravityMemberStats = sqliteTable(
  "gravity_member_stats",
  {
    memberId: text("member_id")
      .primaryKey()
      .references(() => members.id, { onDelete: "cascade" }),
    artistId: text("artist_id")
      .notNull()
      .references(() => artists.id, { onDelete: "cascade" }),
    soloPollsAppeared: integer("solo_polls_appeared").notNull().default(0),
    soloPollsWon: integer("solo_polls_won").notNull().default(0),
    soloTotalComo: integer("solo_total_como").notNull().default(0),
    soloAvgSharePct: real("solo_avg_share_pct").notNull().default(0),
    soloAvgRelativeIndex: real("solo_avg_relative_index").notNull().default(0),
    soloUniqueVoters: integer("solo_unique_voters").notNull().default(0),
    allPollsAppeared: integer("all_polls_appeared").notNull().default(0),
    allTotalComo: integer("all_total_como").notNull().default(0),
    comoRank: integer("como_rank").notNull().default(1),
    relativeRank: integer("relative_rank").notNull().default(1),
    topPollId: integer("top_poll_id"),
    topPollTitle: text("top_poll_title"),
    topPollComo: integer("top_poll_como").notNull().default(0),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("idx_gms_artist_rank").on(t.artistId, t.comoRank)],
);

/**
 * Ephemeral live-sync buffer storing individual votes ONLY for active / unfinalized
 * Abstract polls so the 1-minute Worker cron can match `reveal(...)` positions in real time.
 */
export const gravityLiveVotes = sqliteTable(
  "gravity_live_votes",
  {
    txHash: text("tx_hash").notNull(),
    logIndex: integer("log_index").notNull(),
    chain: text("chain").notNull().default("abstract"),
    comoTokenId: integer("como_token_id").notNull(),
    onChainPollId: integer("on_chain_poll_id").notNull(),
    cosmoPollId: integer("cosmo_poll_id").notNull(),
    blockNumber: integer("block_number").notNull(),
    votedAt: text("voted_at").notNull(),
    voter: text("voter").notNull(),
    comoAmount: integer("como_amount").notNull(),
    candidateId: integer("candidate_id"),
  },
  (t) => [
    primaryKey({ columns: [t.txHash, t.logIndex] }),
    index("idx_glv_poll_order").on(
      t.comoTokenId,
      t.onChainPollId,
      t.blockNumber,
      t.logIndex,
    ),
    index("idx_glv_cosmo_poll").on(t.cosmoPollId),
  ],
);

/**
 * Cached EVM wallet -> COSMO nickname lookup table populated from Apollo top-voter
 * metadata and `/wallet` searches.
 */
export const gravityWalletNicknames = sqliteTable("gravity_wallet_nicknames", {
  wallet: text("wallet").primaryKey(),
  nickname: text("nickname").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export type ArtistRow = typeof artists.$inferSelect;
export type MemberRow = typeof members.$inferSelect;
export type CollectionRow = typeof collections.$inferSelect;
export type SaleRoundRow = typeof saleRounds.$inferSelect;
export type SaleRoundMemberStatRow = typeof saleRoundMemberStats.$inferSelect;
export type EventRow = typeof events.$inferSelect;
export type CollectionTradeStatRow = typeof collectionTradeStats.$inferSelect;
export type MemberTradeStatRow = typeof memberTradeStats.$inferSelect;
export type DailyTradeStatRow = typeof dailyTradeStats.$inferSelect;
export type RecentTradeRow = typeof recentTrades.$inferSelect;
export type TokenMetadataCacheRow = typeof tokenMetadataCache.$inferSelect;
export type WalletPolygonCacheRow = typeof walletPolygonCache.$inferSelect;
export type ApolloDropMetadataRow = typeof apolloDropMetadata.$inferSelect;
export type ApolloCollectionCacheRow = typeof apolloCollectionCache.$inferSelect;
export type SpinOutcomeStatRow = typeof spinOutcomeStats.$inferSelect;
export type SpinMemberOutcomeStatRow = typeof spinMemberOutcomeStats.$inferSelect;
export type RecentNotableSpinRow = typeof recentNotableSpins.$inferSelect;
export type DropScheduleRow = typeof dropSchedule.$inferSelect;
export type SeasonalLeaderboardCutoffRow = typeof seasonalLeaderboardCutoffs.$inferSelect;
export type SeasonalWalletLeaderboardRow = typeof seasonalWalletLeaderboard.$inferSelect;
export type ProcessedLiveSpinRow = typeof processedLiveSpins.$inferSelect;
export type LiveRoundBuyerRow = typeof liveRoundBuyers.$inferSelect;
export type ArtistAllTimeStatRow = typeof artistAllTimeStats.$inferSelect;
export type MemberAllTimeStatRow = typeof memberAllTimeStats.$inferSelect;
export type GravityRow = typeof gravities.$inferSelect;
export type GravityPollRow = typeof gravityPolls.$inferSelect;
export type GravityPollCandidateRow = typeof gravityPollCandidates.$inferSelect;
export type GravityPollTimelineRow = typeof gravityPollTimeline.$inferSelect;
export type GravityPollTopVoterRow = typeof gravityPollTopVoters.$inferSelect;
export type GravityPollTopVoteRow = typeof gravityPollTopVotes.$inferSelect;
export type GravityAllTimeVoterRow = typeof gravityAllTimeVoters.$inferSelect;
export type GravityWalletPollTotalRow = typeof gravityWalletPollTotals.$inferSelect;
export type GravityMemberStatRow = typeof gravityMemberStats.$inferSelect;
export type GravityLiveVoteRow = typeof gravityLiveVotes.$inferSelect;
export type GravityWalletNicknameRow = typeof gravityWalletNicknames.$inferSelect;

// One record per supply-bearing card. Review, publication and seasonal
// reconciliation are distinct, restartable operations.
export const releaseReviews = sqliteTable("release_reviews", {
  collectionSlug: text("collection_slug").primaryKey().references(() => collections.slug, { onDelete: "cascade" }),
  retryAt: integer("retry_at").notNull().default(0),
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
  checkedAt: integer("checked_at"),
  dirty: integer("dirty").notNull().default(0),
  creditPending: integer("credit_pending").notNull().default(0),
  credit: text("credit"),
}, (t) => [
  index("idx_release_due").on(t.retryAt, t.collectionSlug),
  index("idx_release_publish").on(t.dirty, t.collectionSlug),
  index("idx_release_credit").on(t.creditPending, t.collectionSlug),
]);

// Resolve old links via their component cards. Never choose one of several
// destinations arbitrarily when a previously shared number splits.
export const releaseAliases = sqliteTable("release_aliases", {
  slug: text("slug").notNull(),
  collectionSlug: text("collection_slug").notNull().references(() => collections.slug, { onDelete: "cascade" }),
}, (t) => [primaryKey({ columns: [t.slug, t.collectionSlug] })]);

export const releaseCuration = sqliteTable("release_curation", {
  artistId: text("artist_id").primaryKey().references(() => artists.id),
  version: integer("version").notNull(),
  revision: text("revision").notNull(),
  rules: text("rules").notNull(),
});

// Bounds supplied before this Worker started tracking credits. Never
// contract a seeded historical window while reversing live evidence.
export const releaseSeasonBounds = sqliteTable("release_season_bounds", {
  artistId: text("artist_id").notNull(),
  season: text("season").notNull(),
  startAt: text("start_at").notNull(),
  endAt: text("end_at").notNull(),
}, (t) => [primaryKey({ columns: [t.artistId, t.season] })]);

// Last usable response and last attempted check are independent. A failed
// parse must never retire events or make stale data look freshly confirmed.
export const scheduleChecks = sqliteTable("schedule_checks", {
  artistId: text("artist_id").primaryKey().references(() => artists.id, { onDelete: "cascade" }),
  attemptedAt: text("attempted_at").notNull(),
  succeededAt: text("succeeded_at"),
  failure: text("failure"),
});
