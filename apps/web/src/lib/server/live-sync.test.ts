import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createDb } from "@objekt-stats/db";
import { recomputeSaleRoundsInD1 } from "./live-sync";

function createTestD1(sqlite: DatabaseSync): D1Database {
  const makePrepared = (query: string, bound: unknown[] = []) => ({
    _query: query,
    _bound: bound,
    bind(...values: unknown[]) {
      return makePrepared(query, values);
    },
    async all<T = Record<string, unknown>>() {
      const stmt = sqlite.prepare(query);
      const rows = stmt.all(...(bound as never[])) as T[];
      return { results: rows, success: true, meta: {} };
    },
    async raw<T = unknown[]>() {
      const stmt = sqlite.prepare(query);
      const rows = stmt.all(...(bound as never[])) as Record<string, unknown>[];
      return rows.map((r) => Object.values(r)) as T[];
    },
    async first<T = Record<string, unknown>>(col?: string) {
      const stmt = sqlite.prepare(query);
      const row = stmt.get(...(bound as never[])) as
        | Record<string, unknown>
        | undefined;
      if (!row) return null;
      return (col ? row[col] : row) as T;
    },
    async run() {
      const stmt = sqlite.prepare(query);
      const info = stmt.run(...(bound as never[]));
      return { results: [], success: true, meta: { changes: info.changes } };
    },
  });

  return {
    prepare(query: string) {
      return makePrepared(query);
    },
    async batch(stmts: Array<ReturnType<typeof makePrepared>>) {
      const out = [];
      for (const s of stmts) {
        const q = s._query.trim().toUpperCase();
        if (q.startsWith("SELECT")) {
          out.push(await s.all());
        } else {
          out.push(await s.run());
        }
      }
      return out;
    },
    async exec(query: string) {
      sqlite.exec(query);
      return { count: 1, duration: 0 };
    },
    async dump() {
      return new ArrayBuffer(0);
    },
  } as unknown as D1Database;
}

function initSchema(sqlite: DatabaseSync) {
  sqlite.exec(`
    CREATE TABLE artists (id TEXT PRIMARY KEY, name TEXT NOT NULL, cosmo_artist_name TEXT NOT NULL, is_primary INTEGER NOT NULL DEFAULT 0, accent_color TEXT NOT NULL, debut_date TEXT NOT NULL);
    CREATE TABLE members (id TEXT PRIMARY KEY, artist_id TEXT NOT NULL, code TEXT NOT NULL, member_order INTEGER NOT NULL, name TEXT NOT NULL, full_name TEXT NOT NULL, cosmo_name TEXT NOT NULL, hex_color TEXT NOT NULL, reveal_date TEXT NOT NULL);
    CREATE TABLE collections (
      slug TEXT PRIMARY KEY, collection_id TEXT NOT NULL, artist_id TEXT NOT NULL, member_id TEXT,
      raw_member_name TEXT NOT NULL, season TEXT NOT NULL, objekt_class TEXT NOT NULL, collection_no TEXT NOT NULL,
      on_offline TEXT NOT NULL, como_amount INTEGER NOT NULL DEFAULT 1, total_mints INTEGER NOT NULL DEFAULT 0,
      max_serial INTEGER NOT NULL DEFAULT 0, spun_count INTEGER NOT NULL DEFAULT 0, unique_minters INTEGER NOT NULL DEFAULT 0,
      first_mint_at TEXT, last_mint_at TEXT, front_image_url TEXT, thumbnail_image_url TEXT, accent_color TEXT,
      background_color TEXT, text_color TEXT, is_unobtainable INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL
    );
    CREATE TABLE sale_rounds (
      slug TEXT PRIMARY KEY, artist_id TEXT NOT NULL, title TEXT NOT NULL, season TEXT NOT NULL,
      objekt_class TEXT NOT NULL, on_offline TEXT NOT NULL DEFAULT 'online', sale_mechanic TEXT NOT NULL,
      start_at TEXT NOT NULL, end_at TEXT, unit_price_usd REAL, total_mints INTEGER NOT NULL DEFAULT 0,
      unique_buyers INTEGER NOT NULL DEFAULT 0, participating_members INTEGER NOT NULL DEFAULT 0,
      include_in_popularity INTEGER NOT NULL DEFAULT 1, is_auto_detected INTEGER NOT NULL DEFAULT 0,
      notes TEXT, apollo_event_slug TEXT, apollo_event_name TEXT, apollo_event_type TEXT,
      apollo_era_name TEXT, apollo_twitter_url TEXT, apollo_description TEXT
    );
    CREATE TABLE sale_round_collections (round_slug TEXT NOT NULL, collection_slug TEXT NOT NULL, PRIMARY KEY (round_slug, collection_slug));
    CREATE TABLE sale_round_member_stats (
      round_slug TEXT NOT NULL, member_id TEXT NOT NULL, mint_count INTEGER NOT NULL DEFAULT 0,
      unique_buyers INTEGER NOT NULL DEFAULT 0, mints_per_buyer REAL NOT NULL DEFAULT 1, top_buyer_share_pct REAL,
      rank INTEGER NOT NULL, unique_buyers_rank INTEGER NOT NULL DEFAULT 1, share_pct REAL NOT NULL,
      unique_buyers_share_pct REAL NOT NULL DEFAULT 0, relative_index REAL NOT NULL,
      unique_buyers_relative_index REAL NOT NULL DEFAULT 1, z_score REAL NOT NULL, rank_delta_prev INTEGER,
      rolling5_rank REAL, rolling10_rank REAL, rolling5_relative_index REAL, rolling10_relative_index REAL,
      is_anomaly INTEGER NOT NULL DEFAULT 0, anomaly_direction TEXT, anomaly_reason TEXT,
      PRIMARY KEY (round_slug, member_id)
    );
    CREATE TABLE apollo_drop_metadata (
      drop_key TEXT PRIMARY KEY, sample_apollo_slug TEXT NOT NULL, artist_id TEXT NOT NULL, season TEXT NOT NULL,
      collection_no TEXT NOT NULL, description TEXT, event_slug TEXT, event_name TEXT, event_type TEXT,
      event_description TEXT, twitter_url TEXT, era_slug TEXT, era_name TEXT, era_image_url TEXT,
      provenance_class TEXT NOT NULL DEFAULT 'unknown', pass_billing_month TEXT, pass_billing_label TEXT,
      is_free_distribution INTEGER NOT NULL DEFAULT 0, fetched_at TEXT NOT NULL
    );
    CREATE TABLE apollo_collection_cache (
      apollo_slug TEXT PRIMARY KEY, drop_key TEXT NOT NULL, total_copies INTEGER NOT NULL DEFAULT 0,
      transferable_copies INTEGER NOT NULL DEFAULT 0, transferable_pct REAL NOT NULL DEFAULT 0,
      unobtainable INTEGER NOT NULL DEFAULT 0, description TEXT, event_slug TEXT, event_name TEXT,
      event_type TEXT, event_description TEXT, twitter_url TEXT, era_slug TEXT, era_name TEXT,
      era_image_url TEXT, median_price_usd REAL, min_price_usd REAL, max_price_usd REAL,
      listing_count INTEGER, price_updated_at TEXT, fetched_at TEXT NOT NULL
    );
    CREATE TABLE live_round_buyers (
      round_slug TEXT NOT NULL, member_id TEXT NOT NULL, wallet TEXT NOT NULL,
      mint_count INTEGER NOT NULL DEFAULT 1, last_mint_at TEXT NOT NULL,
      PRIMARY KEY (round_slug, member_id, wallet)
    );
  `);
}

test("groups multi-card solo drops with exact deduplicated buyers and splits reused collectionNo collisions", async () => {
  const sqlite = new DatabaseSync(":memory:");
  initSchema(sqlite);
  const rawD1 = createTestD1(sqlite);
  const db = createDb(rawD1);

  sqlite.exec(`
    INSERT INTO artists VALUES
      ('triples', 'tripleS', 'tripleS', 1, '#22AEFF', '2022-05-01'),
      ('artms', 'ARTMS', 'ARTMS', 0, '#ED0090', '2023-03-17');
    INSERT INTO members VALUES
      ('triples-seoah', 'triples', 'S23', 23, 'SeoAh', 'Jeong HaeRin', 'SeoAh', '#CFE4FF', '2024-04-03'),
      ('artms-heejin', 'artms', 'A1', 1, 'HeeJin', 'Jeon HeeJin', 'HeeJin', '#FF007F', '2016-10-05'),
      ('artms-haseul', 'artms', 'A2', 2, 'HaSeul', 'Jo HaSeul', 'HaSeul', '#00A651', '2016-12-15');

    -- SeoAh 3-card solo drop (Divine02 308Z, 309Z, 310Z)
    INSERT INTO collections (slug, collection_id, artist_id, member_id, raw_member_name, season, objekt_class, collection_no, on_offline, total_mints, unique_minters, first_mint_at, last_mint_at, updated_at) VALUES
      ('triples-divine02-seoah-308z', 'Divine02 SeoAh 308Z', 'triples', 'triples-seoah', 'SeoAh', 'Divine02', 'Double', '308Z', 'online', 740, 500, '2026-12-15T01:00:05.000Z', '2026-12-15T17:00:00.000Z', '2026-12-15T17:00:00.000Z'),
      ('triples-divine02-seoah-309z', 'Divine02 SeoAh 309Z', 'triples', 'triples-seoah', 'SeoAh', 'Divine02', 'Double', '309Z', 'online', 670, 480, '2026-12-15T01:00:08.000Z', '2026-12-15T17:00:00.000Z', '2026-12-15T17:00:00.000Z'),
      ('triples-divine02-seoah-310z', 'Divine02 SeoAh 310Z', 'triples', 'triples-seoah', 'SeoAh', 'Divine02', 'Double', '310Z', 'online', 710, 490, '2026-12-15T01:00:10.000Z', '2026-12-15T17:00:00.000Z', '2026-12-15T17:00:00.000Z'),
      -- HeeJin vs HaSeul 347Z reused collectionNo collision!
      ('artms-atom02-heejin-347z', 'Atom02 HeeJin 347Z', 'artms', 'artms-heejin', 'HeeJin', 'Atom02', 'Double', '347Z', 'online', 1043, 600, '2026-10-05T01:00:00.000Z', '2026-10-06T01:00:00.000Z', '2026-10-06T01:00:00.000Z'),
      ('artms-atom02-haseul-347z', 'Atom02 HaSeul 347Z', 'artms', 'artms-haseul', 'HaSeul', 'Atom02', 'Double', '347Z', 'online', 596, 400, '2026-12-15T01:00:00.000Z', '2026-12-15T17:00:00.000Z', '2026-12-15T17:00:00.000Z');

    INSERT INTO apollo_collection_cache (apollo_slug, drop_key, total_copies, transferable_copies, transferable_pct, description, event_slug, event_name, event_type, fetched_at) VALUES
      ('divine02-seoah-308z', 'triples|divine02|308Z', 740, 728, 98.38, 'My Destiny Sonyo Event, sold on the COSMO app shop.', 'seoah-my-destiny-sonyo', 'SeoAh My Destiny Sonyo', 'shop', '2026-12-15T17:00:00.000Z'),
      ('divine02-seoah-309z', 'triples|divine02|309Z', 670, 661, 98.66, 'My Destiny Sonyo Event, sold on the COSMO app shop.', 'seoah-my-destiny-sonyo', 'SeoAh My Destiny Sonyo', 'shop', '2026-12-15T17:00:00.000Z'),
      ('divine02-seoah-310z', 'triples|divine02|310Z', 710, 697, 98.17, 'My Destiny Sonyo Event, sold on the COSMO app shop.', 'seoah-my-destiny-sonyo', 'SeoAh My Destiny Sonyo', 'shop', '2026-12-15T17:00:00.000Z'),
      ('atom02-heejin-347z', 'artms|atom02|347Z', 1043, 1000, 95.8, 'Sold on the COSMO app shop.', 'heejin-debut-10th-anniversary', 'HeeJin Debut 10th Anniversary', 'shop', '2026-10-06T01:00:00.000Z'),
      ('atom02-haseul-347z', 'artms|atom02|347Z', 596, 580, 97.3, 'Sold on the COSMO app shop.', 'haseul-debut-10th-anniversary', 'HaSeul Debut 10th Anniversary', 'shop', '2026-12-15T17:00:00.000Z');

    -- Wallet 0xaaa bought all 3 SeoAh cards (10 + 10 + 10 = 30), 0xbbb bought only 308Z (5), 0xccc bought only 310Z (2) -> 3 distinct wallets total
    INSERT INTO live_round_buyers VALUES
      ('triples-divine02-dco-308z', 'triples-seoah', '0xaaa', 10, '2026-12-15T10:00:00.000Z'),
      ('triples-divine02-dco-309z', 'triples-seoah', '0xaaa', 10, '2026-12-15T10:00:00.000Z'),
      ('triples-divine02-dco-310z', 'triples-seoah', '0xaaa', 10, '2026-12-15T10:00:00.000Z'),
      ('triples-divine02-dco-308z', 'triples-seoah', '0xbbb', 5, '2026-12-15T11:00:00.000Z'),
      ('triples-divine02-dco-310z', 'triples-seoah', '0xccc', 2, '2026-12-15T12:00:00.000Z');
  `);

  const res = await recomputeSaleRoundsInD1(db, rawD1);
  assert.equal(res.roundsUpdated, 3);

  const rounds = sqlite
    .prepare("SELECT slug, title, sale_mechanic, participating_members, total_mints, include_in_popularity, apollo_event_slug FROM sale_rounds ORDER BY slug")
    .all() as Array<Record<string, unknown>>;

  assert.equal(rounds.length, 3);

  const seoah = rounds.find(
    (r) => r.slug === "triples-divine02-solo-seoah-my-destiny-sonyo",
  );
  assert.ok(seoah, "Expected grouped SeoAh solo round");
  assert.equal(seoah.title, "SeoAh My Destiny Sonyo (Divine02 308–310Z)");
  assert.equal(seoah.sale_mechanic, "solo_select");
  assert.equal(seoah.participating_members, 1);
  assert.equal(seoah.total_mints, 2120);
  assert.equal(seoah.include_in_popularity, 0);
  assert.equal(seoah.apollo_event_slug, "seoah-my-destiny-sonyo");

  const seoahCols = sqlite
    .prepare("SELECT collection_slug FROM sale_round_collections WHERE round_slug = ? ORDER BY collection_slug")
    .all("triples-divine02-solo-seoah-my-destiny-sonyo") as Array<{
    collection_slug: string;
  }>;
  assert.deepEqual(
    seoahCols.map((c) => c.collection_slug),
    [
      "triples-divine02-seoah-308z",
      "triples-divine02-seoah-309z",
      "triples-divine02-seoah-310z",
    ],
  );

  // HeeJin and HaSeul 347Z must be split into TWO independent solo rounds, never merged!
  const heejin = rounds.find(
    (r) => r.slug === "artms-atom02-solo-heejin-debut-10th-anniversary",
  );
  const haseul = rounds.find(
    (r) => r.slug === "artms-atom02-solo-haseul-debut-10th-anniversary",
  );
  assert.ok(heejin && haseul, "Expected separate HeeJin and HaSeul 10th anniversary rounds");
  assert.equal(heejin.total_mints, 1043);
  assert.equal(haseul.total_mints, 596);
  assert.equal(heejin.participating_members, 1);
  assert.equal(haseul.participating_members, 1);

  sqlite.close();
});

test("deduplicates unique buyers and sums top-wallet mints across all cards of a multi-card solo drop", async () => {
  const sqlite = new DatabaseSync(":memory:");
  initSchema(sqlite);
  const rawD1 = createTestD1(sqlite);
  const db = createDb(rawD1);

  sqlite.exec(`
    INSERT INTO artists VALUES ('triples', 'tripleS', 'tripleS', 1, '#22AEFF', '2022-05-01');
    INSERT INTO members VALUES ('triples-seoah', 'triples', 'S23', 23, 'SeoAh', 'Jeong HaeRin', 'SeoAh', '#CFE4FF', '2024-04-03');
    INSERT INTO collections (slug, collection_id, artist_id, member_id, raw_member_name, season, objekt_class, collection_no, on_offline, total_mints, unique_minters, first_mint_at, last_mint_at, updated_at) VALUES
      ('triples-divine02-seoah-308z', 'Divine02 SeoAh 308Z', 'triples', 'triples-seoah', 'SeoAh', 'Divine02', 'Double', '308Z', 'online', 15, 2, '2026-12-15T01:00:05.000Z', '2026-12-15T17:00:00.000Z', '2026-12-15T17:00:00.000Z'),
      ('triples-divine02-seoah-309z', 'Divine02 SeoAh 309Z', 'triples', 'triples-seoah', 'SeoAh', 'Divine02', 'Double', '309Z', 'online', 10, 1, '2026-12-15T01:00:08.000Z', '2026-12-15T17:00:00.000Z', '2026-12-15T17:00:00.000Z'),
      ('triples-divine02-seoah-310z', 'Divine02 SeoAh 310Z', 'triples', 'triples-seoah', 'SeoAh', 'Divine02', 'Double', '310Z', 'online', 12, 2, '2026-12-15T01:00:10.000Z', '2026-12-15T17:00:00.000Z', '2026-12-15T17:00:00.000Z');
    INSERT INTO apollo_collection_cache (apollo_slug, drop_key, total_copies, transferable_copies, transferable_pct, description, event_slug, event_name, event_type, fetched_at) VALUES
      ('divine02-seoah-308z', 'triples|divine02|308Z', 15, 15, 100, 'My Destiny Sonyo Event, sold on the COSMO app shop.', 'seoah-my-destiny-sonyo', 'SeoAh My Destiny Sonyo', 'shop', '2026-12-15T17:00:00.000Z'),
      ('divine02-seoah-309z', 'triples|divine02|309Z', 10, 10, 100, 'My Destiny Sonyo Event, sold on the COSMO app shop.', 'seoah-my-destiny-sonyo', 'SeoAh My Destiny Sonyo', 'shop', '2026-12-15T17:00:00.000Z'),
      ('divine02-seoah-310z', 'triples|divine02|310Z', 12, 12, 100, 'My Destiny Sonyo Event, sold on the COSMO app shop.', 'seoah-my-destiny-sonyo', 'SeoAh My Destiny Sonyo', 'shop', '2026-12-15T17:00:00.000Z');
    INSERT INTO live_round_buyers VALUES
      ('triples-divine02-dco-308z', 'triples-seoah', '0xaaa', 10, '2026-12-15T10:00:00.000Z'),
      ('triples-divine02-dco-309z', 'triples-seoah', '0xaaa', 10, '2026-12-15T10:00:00.000Z'),
      ('triples-divine02-dco-310z', 'triples-seoah', '0xaaa', 10, '2026-12-15T10:00:00.000Z'),
      ('triples-divine02-dco-308z', 'triples-seoah', '0xbbb', 5, '2026-12-15T11:00:00.000Z'),
      ('triples-divine02-dco-310z', 'triples-seoah', '0xccc', 2, '2026-12-15T12:00:00.000Z');
  `);

  await recomputeSaleRoundsInD1(db, rawD1);

  const round = sqlite
    .prepare("SELECT total_mints, unique_buyers FROM sale_rounds WHERE slug = 'triples-divine02-solo-seoah-my-destiny-sonyo'")
    .get() as { total_mints: number; unique_buyers: number };
  assert.equal(round.total_mints, 37);
  assert.equal(round.unique_buyers, 3);

  const stat = sqlite
    .prepare("SELECT mint_count, unique_buyers, top_buyer_share_pct FROM sale_round_member_stats WHERE round_slug = 'triples-divine02-solo-seoah-my-destiny-sonyo'")
    .get() as { mint_count: number; unique_buyers: number; top_buyer_share_pct: number };
  assert.equal(stat.mint_count, 37);
  assert.equal(stat.unique_buyers, 3);
  assert.equal(stat.top_buyer_share_pct, 81.08);

  sqlite.close();
});
