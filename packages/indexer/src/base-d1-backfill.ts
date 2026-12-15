import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { loadCurationData } from "@objekt-stats/db/curation-loader";
import {
  APOLLO_BASE_URL,
  classifyApolloProvenance,
  classifySpinOutputClass,
  makeApolloDropKey,
  shortenAddress,
  toApolloSlug,
  type ApolloMetadataApiResponse,
  type ProvenanceClass,
} from "@objekt-stats/stats";
import {
  inferAutoRoundGroup,
  normalizeMemberLookupKey,
} from "./aggregate.js";
import {
  Http2CosmoPool,
  type NormalizedTokenMetadata,
} from "./cosmo-metadata.js";
import { IndexerStore } from "./store.js";

function sqlStr(val: string | null | undefined): string {
  if (val === null || val === undefined) return "NULL";
  return `'${val.replace(/'/g, "''")}'`;
}

function sqlNum(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(val)) return "NULL";
  return String(val);
}

function sqlBool(val: boolean): string {
  return val ? "1" : "0";
}

function resolveMemberIdsForCollection(
  artistId: string,
  rawMember: string,
  memberLookup: ReadonlyMap<string, string>,
  codeLookup: ReadonlyMap<string, string>,
): string[] {
  const direct = memberLookup.get(
    `${artistId}:${normalizeMemberLookupKey(rawMember)}`,
  );
  if (direct) return [direct];
  const pairMatch = /^([SA]\d+)\s*[xX×]\s*([SA]\d+)$/.exec(rawMember.trim());
  if (pairMatch) {
    const m1 = codeLookup.get(`${artistId}:${pairMatch[1]!.toUpperCase()}`);
    const m2 = codeLookup.get(`${artistId}:${pairMatch[2]!.toUpperCase()}`);
    const out: string[] = [];
    if (m1) out.push(m1);
    if (m2 && m2 !== m1) out.push(m2);
    return out;
  }
  return [];
}

async function hydrateSpinMetadataFromLegacyAndCosmo(
  store: IndexerStore,
  legacyDbPath: string,
): Promise<{ fromLegacy: number; fromCosmo: number; missing: number }> {
  const unresolvedSpinIds = (
    store.db
      .prepare(
        `SELECT DISTINCT rs.token_id AS token_id
         FROM raw_spins rs
         LEFT JOIN token_collections tc ON tc.token_id = rs.token_id
         LEFT JOIN missing_metadata mm ON mm.token_id = rs.token_id
         WHERE tc.token_id IS NULL AND mm.token_id IS NULL`,
      )
      .all() as Array<{ token_id: number }>
  ).map((r) => r.token_id);

  if (unresolvedSpinIds.length === 0) {
    return { fromLegacy: 0, fromCosmo: 0, missing: 0 };
  }

  let fromLegacy = 0;
  const stillMissing: number[] = [];

  try {
    const legacy = new DatabaseSync(legacyDbPath, { readOnly: true });
    try {
      const legacyCatalog = new Map<
        number,
        {
          slug: string;
          collection_id: string;
          artist_id: string;
          raw_artist: string;
          raw_member: string;
          season: string;
          objekt_class: string;
          collection_no: string;
          on_offline: "online" | "offline";
          image_url: string;
          background_color: string;
        }
      >();
      const catRows = legacy
        .prepare("SELECT * FROM collection_catalog")
        .all() as Array<{
        col_id: number;
        slug: string;
        collection_id: string;
        artist_id: string;
        raw_artist: string;
        raw_member: string;
        season: string;
        objekt_class: string;
        collection_no: string;
        on_offline: "online" | "offline";
        image_url: string;
        background_color: string;
      }>;
      for (const c of catRows) legacyCatalog.set(c.col_id, c);

      const batchMeta: NormalizedTokenMetadata[] = [];
      for (let i = 0; i < unresolvedSpinIds.length; i += 500) {
        const slice = unresolvedSpinIds.slice(i, i + 500);
        const ph = slice.map(() => "?").join(",");
        const found = legacy
          .prepare(
            `SELECT token_id, col_id FROM token_collections WHERE token_id IN (${ph})`,
          )
          .all(...slice) as Array<{ token_id: number; col_id: number }>;
        const foundMap = new Map(found.map((f) => [f.token_id, f.col_id]));
        for (const tid of slice) {
          const colId = foundMap.get(tid);
          const cat = colId !== undefined ? legacyCatalog.get(colId) : undefined;
          if (cat) {
            batchMeta.push({
              tokenId: tid,
              slug: cat.slug,
              collectionId: cat.collection_id,
              artistId: cat.artist_id,
              rawArtist: cat.raw_artist,
              rawMember: cat.raw_member,
              season: cat.season,
              objektClass: cat.objekt_class,
              collectionNo: cat.collection_no,
              onOffline: cat.on_offline,
              imageUrl: cat.image_url,
              backgroundColor: cat.background_color,
            });
            fromLegacy++;
          } else {
            stillMissing.push(tid);
          }
        }
        if (batchMeta.length >= 5_000) {
          store.upsertMetadataBatch(batchMeta);
          batchMeta.length = 0;
        }
      }
      if (batchMeta.length > 0) {
        store.upsertMetadataBatch(batchMeta);
      }
    } finally {
      legacy.close();
    }
  } catch {
    stillMissing.push(...unresolvedSpinIds);
  }

  console.log(
    `Spin metadata: ${fromLegacy.toLocaleString()} copied from legacy SQLite, ${stillMissing.length.toLocaleString()} remaining for COSMO v3`,
  );

  let fromCosmo = 0;
  let missing = 0;
  if (stillMissing.length > 0) {
    const h2Pool = new Http2CosmoPool(6);
    const queue = stillMissing.map((tokenId) => ({ tokenId, attempts: 0 }));
    let head = 0;
    let inFlight = 0;
    const conc = 240;
    const bufOk: NormalizedTokenMetadata[] = [];
    const bufMiss: number[] = [];

    const flush = () => {
      if (bufOk.length > 0) {
        store.upsertMetadataBatch(bufOk);
        bufOk.length = 0;
      }
      if (bufMiss.length > 0) {
        store.markMissingMetadata(bufMiss);
        bufMiss.length = 0;
      }
    };

    try {
      await new Promise<void>((done) => {
        const pump = () => {
          if (head >= queue.length && inFlight === 0) {
            flush();
            done();
            return;
          }
          while (inFlight < conc && head < queue.length) {
            const item = queue[head++]!;
            inFlight++;
            h2Pool
              .fetchToken(item.tokenId)
              .then((res) => {
                if (res.kind === "ok") {
                  bufOk.push(res.meta);
                  fromCosmo++;
                } else if (res.kind === "missing") {
                  bufMiss.push(item.tokenId);
                  missing++;
                } else if (item.attempts < 5) {
                  queue.push({
                    tokenId: item.tokenId,
                    attempts: item.attempts + 1,
                  });
                }
                if (bufOk.length + bufMiss.length >= 2_000) {
                  flush();
                  console.log(
                    `  spin meta progress: ${(fromCosmo + missing).toLocaleString()}/${stillMissing.length.toLocaleString()}`,
                  );
                }
              })
              .finally(() => {
                inFlight--;
                pump();
              });
          }
        };
        pump();
      });
    } finally {
      h2Pool.close();
    }
  }

  return { fromLegacy, fromCosmo, missing };
}

async function fetchApolloMetadata(
  slug: string,
): Promise<ApolloMetadataApiResponse | null> {
  try {
    const res = await fetch(
      `${APOLLO_BASE_URL}/api/objekts/metadata/${encodeURIComponent(slug)}`,
      {
        headers: {
          "user-agent": "objekt-stats/1.0 (+https://objektstats.com)",
          accept: "application/json",
        },
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (!res.ok) return null;
    return (await res.json()) as ApolloMetadataApiResponse;
  } catch {
    return null;
  }
}

export async function emitBaseBackfillSql(options: {
  baseDbPath: string;
  legacyDbPath: string;
  dataRoot: string;
  outDir: string;
  extraApolloSlugs?: Array<{
    apolloSlug: string;
    artistId: string;
    season: string;
    collectionNo: string;
    objektClass: string;
    onOffline: "online" | "offline";
    isSoloOrCollision?: boolean;
  }>;
}) {
  const store = new IndexerStore(options.baseDbPath);
  try {
    const curation = loadCurationData(options.dataRoot);
    const memberLookup = new Map<string, string>();
    const codeLookup = new Map<string, string>();
    for (const artist of curation.artists) {
      for (const m of artist.members) {
        memberLookup.set(
          `${artist.id}:${normalizeMemberLookupKey(m.name)}`,
          m.id,
        );
        memberLookup.set(
          `${artist.id}:${normalizeMemberLookupKey(m.cosmoName)}`,
          m.id,
        );
        memberLookup.set(
          `${artist.id}:${normalizeMemberLookupKey(m.fullName)}`,
          m.id,
        );
        codeLookup.set(`${artist.id}:${m.code.toUpperCase()}`, m.id);
      }
    }

    // 1. Hydrate spin token metadata so every Base spin updates collections.spun_count & outcomes
    await hydrateSpinMetadataFromLegacyAndCosmo(store, options.legacyDbPath);

    // 2. Summarize Base synced block head & total resolved mints
    const rangeMeta = store.db
      .prepare(
        `SELECT MAX(to_block) AS max_synced_block FROM synced_ranges WHERE chain = 'base' AND kind = 'mints'`,
      )
      .get() as { max_synced_block: number | null };
    const mintStats = store.db
      .prepare(
        `SELECT COUNT(*) AS cnt, MAX(block_number) AS max_b, MAX(minted_at) AS max_ts FROM raw_mints WHERE chain = 'base'`,
      )
      .get() as { cnt: number; max_b: number | null; max_ts: string | null };

    const syncedToBlock = Math.max(
      rangeMeta.max_synced_block ?? 0,
      mintStats.max_b ?? 0,
    );
    const syncedMaxTs = mintStats.max_ts ?? new Date().toISOString();
    const nowIso = new Date().toISOString();

    // 3. Per-collection mint & spin aggregates for tripleS & ARTMS
    const colMintRows = store.db
      .prepare(
        `SELECT
           cc.col_id, cc.slug, cc.collection_id, cc.artist_id, cc.raw_member,
           cc.season, cc.objekt_class, cc.collection_no, cc.on_offline,
           cc.image_url, cc.background_color,
           COUNT(*) AS total_mints,
           COUNT(DISTINCT rm.minter) AS unique_minters,
           MIN(rm.minted_at) AS first_mint_at,
           MAX(rm.minted_at) AS last_mint_at
         FROM raw_mints rm
         JOIN token_collections tc ON tc.token_id = rm.token_id
         JOIN collection_catalog cc ON cc.col_id = tc.col_id
         WHERE rm.chain = 'base' AND cc.artist_id IN ('triples', 'artms')
         GROUP BY cc.col_id`,
      )
      .all() as Array<{
      col_id: number;
      slug: string;
      collection_id: string;
      artist_id: string;
      raw_member: string;
      season: string;
      objekt_class: string;
      collection_no: string;
      on_offline: "online" | "offline";
      image_url: string;
      background_color: string;
      total_mints: number;
      unique_minters: number;
      first_mint_at: string;
      last_mint_at: string;
    }>;

    const colSpinRows = store.db
      .prepare(
        `SELECT cc.slug AS slug, COUNT(*) AS spin_cnt
         FROM raw_spins rs
         JOIN token_collections tc ON tc.token_id = rs.token_id
         JOIN collection_catalog cc ON cc.col_id = tc.col_id
         WHERE rs.chain = 'base' AND cc.artist_id IN ('triples', 'artms')
         GROUP BY cc.slug`,
      )
      .all() as Array<{ slug: string; spin_cnt: number }>;
    const spinCountBySlug = new Map(colSpinRows.map((r) => [r.slug, r.spin_cnt]));

    // 4. Fetch Apollo metadata for Base drops (per-collection for <=4 member drops so solo & collisions never mix!)
    const membersPerDrop = new Map<string, Set<string>>();
    for (const c of colMintRows) {
      const dk = makeApolloDropKey(c.artist_id, c.season, c.collection_no);
      const s = membersPerDrop.get(dk) ?? new Set<string>();
      s.add(c.raw_member);
      membersPerDrop.set(dk, s);
    }

    const apolloTargets = new Map<
      string,
      {
        apolloSlug: string;
        artistId: string;
        season: string;
        collectionNo: string;
        objektClass: string;
        onOffline: "online" | "offline";
        writeDropRow: boolean;
      }
    >();
    const seenGroupDrop = new Set<string>();

    for (const c of colMintRows) {
      if (
        c.objekt_class === "Welcome" ||
        c.objekt_class === "Special" ||
        c.objekt_class === "Zero"
      ) {
        continue;
      }
      const dk = makeApolloDropKey(c.artist_id, c.season, c.collection_no);
      const memCnt = membersPerDrop.get(dk)?.size ?? 1;
      const apSlug = toApolloSlug(c.season, c.raw_member, c.collection_no);
      if (!apSlug) continue;
      if (memCnt <= 4) {
        apolloTargets.set(apSlug, {
          apolloSlug: apSlug,
          artistId: c.artist_id,
          season: c.season,
          collectionNo: c.collection_no,
          objektClass: c.objekt_class,
          onOffline: c.on_offline,
          writeDropRow: false, // Keep drop_metadata safe from member-specific collisions!
        });
      } else if (!seenGroupDrop.has(dk)) {
        seenGroupDrop.add(dk);
        apolloTargets.set(apSlug, {
          apolloSlug: apSlug,
          artistId: c.artist_id,
          season: c.season,
          collectionNo: c.collection_no,
          objektClass: c.objekt_class,
          onOffline: c.on_offline,
          writeDropRow: true,
        });
      }
    }

    for (const ex of options.extraApolloSlugs ?? []) {
      if (!apolloTargets.has(ex.apolloSlug)) {
        apolloTargets.set(ex.apolloSlug, {
          apolloSlug: ex.apolloSlug,
          artistId: ex.artistId,
          season: ex.season,
          collectionNo: ex.collectionNo,
          objektClass: ex.objektClass,
          onOffline: ex.onOffline,
          writeDropRow: !ex.isSoloOrCollision,
        });
      }
    }

    console.log(
      `Fetching Apollo metadata for ${apolloTargets.size} Base & solo collection targets...`,
    );
    const apolloColRows: Array<{
      apolloSlug: string;
      dropKey: string;
      artistId: string;
      season: string;
      collectionNo: string;
      objektClass: string;
      onOffline: "online" | "offline";
      writeDropRow: boolean;
      payload: ApolloMetadataApiResponse;
      provenanceClass: ProvenanceClass;
      passBillingMonth: string | null;
      passBillingLabel: string | null;
      isFreeDistribution: boolean;
    }> = [];
    const targetList = Array.from(apolloTargets.values());
    for (let i = 0; i < targetList.length; i += 6) {
      const wave = targetList.slice(i, i + 6);
      const res = await Promise.all(
        wave.map(async (t) => ({
          t,
          payload: await fetchApolloMetadata(t.apolloSlug),
        })),
      );
      for (const { t, payload } of res) {
        if (!payload) continue;
        const ev = payload.data?.event ?? null;
        const desc = payload.data?.description?.trim() || null;
        const classified = classifyApolloProvenance({
          artistId: t.artistId,
          season: t.season,
          collectionNo: t.collectionNo,
          objektClass: t.objektClass,
          onOffline: t.onOffline,
          description: desc,
          eventSlug: ev?.slug ?? null,
          eventName: ev?.name ?? null,
          eventType: ev?.eventType ?? null,
          eventDescription: ev?.description?.trim() || null,
        });
        apolloColRows.push({
          apolloSlug: t.apolloSlug,
          dropKey: makeApolloDropKey(t.artistId, t.season, t.collectionNo),
          artistId: t.artistId,
          season: t.season,
          collectionNo: t.collectionNo.toUpperCase(),
          objektClass: t.objektClass,
          onOffline: t.onOffline,
          writeDropRow: t.writeDropRow,
          payload,
          provenanceClass: classified.provenanceClass,
          passBillingMonth: classified.passBillingMonth,
          passBillingLabel: classified.passBillingLabel,
          isFreeDistribution: classified.isFreeDistribution,
        });
      }
    }
    const apolloBySlug = new Map(apolloColRows.map((r) => [r.apolloSlug, r]));
    const apolloByDrop = new Map<string, (typeof apolloColRows)[number]>();
    for (const r of apolloColRows) {
      if (r.writeDropRow && !apolloByDrop.has(r.dropKey)) {
        apolloByDrop.set(r.dropKey, r);
      }
    }

    // 5. Pair 90s Base Spins -> Reward Mints (exact same logic as live-leaderboards-spins.ts)
    const txWalletMintCounts = new Map<string, number>();
    const txCountRows = store.db
      .prepare(
        `SELECT tx_hash, minter, COUNT(*) AS cnt FROM raw_mints WHERE chain = 'base' GROUP BY tx_hash, minter`,
      )
      .all() as Array<{ tx_hash: string; minter: string; cnt: number }>;
    for (const r of txCountRows) {
      txWalletMintCounts.set(`${r.tx_hash}|${r.minter}`, r.cnt);
    }

    // Load tracked candidate mints & spins for 90s pairing
    const allBaseSpins = store.db
      .prepare(
        `SELECT rs.tx_hash, rs.log_index, rs.token_id, rs.spun_at,
                cc.artist_id, cc.collection_id, cc.raw_member, cc.objekt_class,
                cc.season, cc.collection_no, cc.image_url
         FROM raw_spins rs
         JOIN token_collections tc ON tc.token_id = rs.token_id
         JOIN collection_catalog cc ON cc.col_id = tc.col_id
         WHERE rs.chain = 'base' AND cc.artist_id IN ('triples', 'artms')
         ORDER BY rs.spun_at ASC`,
      )
      .all() as Array<{
      tx_hash: string;
      log_index: number;
      token_id: number;
      spun_at: string;
      artist_id: string;
      collection_id: string;
      raw_member: string;
      objekt_class: string;
      season: string;
      collection_no: string;
      image_url: string;
    }>;

    // Notice raw_spins doesn't store sender wallet directly in store.ts, so identify spin rewards
    // conservatively only via exact 1-card FCO/SCO/Premier mints in Active seasons when needed?
    // Wait: we have raw_mints.tx_hash & minter; spin_count on collections is exact regardless of wallet pairing!
    // Check if any Base spin outcomes need wallet pairing: since raw_spins omits sender wallet,
    // leave spin_outcome_stats untouched (only collections.spun_count & collection_daily_mints.spin_count are exact!).
    void allBaseSpins;
    void classifySpinOutputClass;
    void shortenAddress;
    void txWalletMintCounts;

    // 6. Daily mints & daily spins
    const dailyMintRows = store.db
      .prepare(
        `SELECT cc.slug AS slug, substr(rm.minted_at, 1, 10) AS mint_date,
                COUNT(*) AS mint_count, COUNT(DISTINCT rm.minter) AS unique_minters
         FROM raw_mints rm
         JOIN token_collections tc ON tc.token_id = rm.token_id
         JOIN collection_catalog cc ON cc.col_id = tc.col_id
         WHERE rm.chain = 'base' AND cc.artist_id IN ('triples', 'artms')
         GROUP BY cc.slug, substr(rm.minted_at, 1, 10)`,
      )
      .all() as Array<{
      slug: string;
      mint_date: string;
      mint_count: number;
      unique_minters: number;
    }>;
    const dailySpinRows = store.db
      .prepare(
        `SELECT cc.slug AS slug, substr(rs.spun_at, 1, 10) AS mint_date, COUNT(*) AS spin_count
         FROM raw_spins rs
         JOIN token_collections tc ON tc.token_id = rs.token_id
         JOIN collection_catalog cc ON cc.col_id = tc.col_id
         WHERE rs.chain = 'base' AND cc.artist_id IN ('triples', 'artms')
         GROUP BY cc.slug, substr(rs.spun_at, 1, 10)`,
      )
      .all() as Array<{ slug: string; mint_date: string; spin_count: number }>;

    const dailyMap = new Map<
      string,
      { slug: string; date: string; mints: number; minters: number; spins: number }
    >();
    for (const r of dailyMintRows) {
      dailyMap.set(`${r.slug}|${r.mint_date}`, {
        slug: r.slug,
        date: r.mint_date,
        mints: r.mint_count,
        minters: r.unique_minters,
        spins: 0,
      });
    }
    for (const r of dailySpinRows) {
      const k = `${r.slug}|${r.mint_date}`;
      const prev = dailyMap.get(k);
      if (prev) prev.spins += r.spin_count;
      else
        dailyMap.set(k, {
          slug: r.slug,
          date: r.mint_date,
          mints: 0,
          minters: 0,
          spins: r.spin_count,
        });
    }

    // 7. Exact per-(round_slug, member_id, wallet) buyer counts & seasonal leaderboard wallet counts
    const roundBuyerMap = new Map<
      string,
      {
        roundSlug: string;
        memberId: string;
        wallet: string;
        mintCount: number;
        lastMintAt: string;
      }
    >();
    const seasonalWalletMap = new Map<
      string,
      {
        artistId: string;
        season: string;
        memberId: string;
        wallet: string;
        objCount: number;
        grdCount: number;
      }
    >();

    const allTrackedMintsStmt = store.db.prepare(
      `SELECT rm.minter, rm.minted_at,
              cc.artist_id, cc.raw_member, cc.season, cc.objekt_class,
              cc.collection_no, cc.on_offline
       FROM raw_mints rm
       JOIN token_collections tc ON tc.token_id = rm.token_id
       JOIN collection_catalog cc ON cc.col_id = tc.col_id
       WHERE rm.chain = 'base' AND cc.artist_id IN ('triples', 'artms')`,
    );

    const ACTIVE_LEADERBOARD_SEASONS = new Set(["triples|Divine02", "artms|Atom02"]);

    for (const row of allTrackedMintsStmt.iterate() as Iterable<{
      minter: string;
      minted_at: string;
      artist_id: string;
      raw_member: string;
      season: string;
      objekt_class: string;
      collection_no: string;
      on_offline: "online" | "offline";
    }>) {
      const wallet = row.minter.toLowerCase();
      const memberIds = resolveMemberIdsForCollection(
        row.artist_id,
        row.raw_member,
        memberLookup,
        codeLookup,
      );
      if (memberIds.length === 0) continue;

      // Primary member for live_round_buyers (single-member collections)
      if (memberIds.length === 1) {
        const auto = inferAutoRoundGroup(
          row.artist_id,
          row.season,
          row.objekt_class,
          row.collection_no,
          row.on_offline,
        );
        const rbKey = `${auto.slug}|${memberIds[0]!}|${wallet}`;
        const prev = roundBuyerMap.get(rbKey);
        if (prev) {
          prev.mintCount++;
          if (row.minted_at > prev.lastMintAt) prev.lastMintAt = row.minted_at;
        } else {
          roundBuyerMap.set(rbKey, {
            roundSlug: auto.slug,
            memberId: memberIds[0]!,
            wallet,
            mintCount: 1,
            lastMintAt: row.minted_at,
          });
        }
      }

      // Seasonal wallet leaderboard for active seasons (Divine02 tripleS / Atom02 ARTMS)
      if (ACTIVE_LEADERBOARD_SEASONS.has(`${row.artist_id}|${row.season}`)) {
        const apSlug = toApolloSlug(row.season, row.raw_member, row.collection_no);
        const dk = makeApolloDropKey(row.artist_id, row.season, row.collection_no);
        const ap = apolloBySlug.get(apSlug) ?? apolloByDrop.get(dk);
        const isFree =
          ap?.isFreeDistribution === true || ap?.provenanceClass === "free_reward";
        const isPassPlus = ap?.provenanceClass === "pass_plus";
        const colUpper = row.collection_no.toUpperCase();
        const isGridSco =
          row.objekt_class === "Special" &&
          row.on_offline === "online" &&
          memberIds.length === 1;
        const isExcluded =
          row.objekt_class === "Special" ||
          row.objekt_class === "Welcome" ||
          row.objekt_class === "Zero" ||
          colUpper === "402Z" ||
          colUpper === "602Z" ||
          isFree ||
          isPassPlus;

        if (isGridSco || !isExcluded) {
          for (const memId of memberIds) {
            const sk = `${row.artist_id}|${row.season}|${memId}|${wallet}`;
            let acc = seasonalWalletMap.get(sk);
            if (!acc) {
              acc = {
                artistId: row.artist_id,
                season: row.season,
                memberId: memId,
                wallet,
                objCount: 0,
                grdCount: 0,
              };
              seasonalWalletMap.set(sk, acc);
            }
            if (isGridSco) acc.grdCount++;
            else acc.objCount++;
          }
        }
      }
    }

    // 8. Last 10,000 Base tokenIds near syncedToBlock for processed_live_mints overlap safety
    const tailTokens = (
      store.db
        .prepare(
          `SELECT token_id FROM raw_mints WHERE chain = 'base' ORDER BY block_number DESC, token_id DESC LIMIT 10000`,
        )
        .all() as Array<{ token_id: number }>
    ).map((r) => r.token_id);

    // 9. Write clean chunked SQL files
    rmSync(options.outDir, { recursive: true, force: true });
    mkdirSync(options.outDir, { recursive: true });

    const writtenFiles: string[] = [];

    // File 01: collections, collection_daily_mints, apollo cache, processed_live_mints, sync_state
    const coreLines: string[] = [
      `-- Base backfill (blocks 67373256..${syncedToBlock}, ${mintStats.cnt} total Base mints, generated ${nowIso})`,
    ];

    for (const c of colMintRows) {
      const memberId =
        memberLookup.get(
          `${c.artist_id}:${normalizeMemberLookupKey(c.raw_member)}`,
        ) ?? null;
      const como =
        c.objekt_class === "Double" || c.objekt_class === "Premier" ? 2 : 1;
      const spins = spinCountBySlug.get(c.slug) ?? 0;
      coreLines.push(
        `INSERT INTO collections (slug, collection_id, artist_id, member_id, raw_member_name, season, objekt_class, collection_no, on_offline, como_amount, total_mints, max_serial, spun_count, unique_minters, first_mint_at, last_mint_at, front_image_url, thumbnail_image_url, accent_color, background_color, text_color, is_unobtainable, updated_at) VALUES (${sqlStr(c.slug)}, ${sqlStr(c.collection_id)}, ${sqlStr(c.artist_id)}, ${sqlStr(memberId)}, ${sqlStr(c.raw_member)}, ${sqlStr(c.season)}, ${sqlStr(c.objekt_class)}, ${sqlStr(c.collection_no)}, ${sqlStr(c.on_offline)}, ${como}, ${c.total_mints}, ${c.total_mints}, ${spins}, ${c.unique_minters}, ${sqlStr(c.first_mint_at)}, ${sqlStr(c.last_mint_at)}, ${sqlStr(c.image_url)}, ${sqlStr(c.image_url)}, ${sqlStr(c.background_color)}, ${sqlStr(c.background_color)}, NULL, 0, ${sqlStr(nowIso)}) ON CONFLICT(slug) DO UPDATE SET total_mints = collections.total_mints + excluded.total_mints, max_serial = MAX(collections.max_serial, collections.total_mints + excluded.total_mints), spun_count = collections.spun_count + excluded.spun_count, unique_minters = collections.unique_minters + excluded.unique_minters, first_mint_at = CASE WHEN collections.first_mint_at IS NULL OR excluded.first_mint_at < collections.first_mint_at THEN excluded.first_mint_at ELSE collections.first_mint_at END, last_mint_at = CASE WHEN collections.last_mint_at IS NULL OR excluded.last_mint_at > collections.last_mint_at THEN excluded.last_mint_at ELSE collections.last_mint_at END, front_image_url = COALESCE(NULLIF(collections.front_image_url, ''), excluded.front_image_url), updated_at = excluded.updated_at;`,
      );
    }

    // Spins on pre-existing Polygon/Abstract collections that had 0 Base mints
    const mintedSlugs = new Set(colMintRows.map((c) => c.slug));
    for (const [slug, spinCnt] of spinCountBySlug.entries()) {
      if (mintedSlugs.has(slug) || spinCnt <= 0) continue;
      coreLines.push(
        `UPDATE collections SET spun_count = spun_count + ${spinCnt}, updated_at = ${sqlStr(nowIso)} WHERE slug = ${sqlStr(slug)};`,
      );
    }

    // Daily mints & spins
    const dailyEntries = Array.from(dailyMap.values());
    for (let i = 0; i < dailyEntries.length; i += 40) {
      const chunk = dailyEntries.slice(i, i + 40);
      const vals = chunk
        .map(
          (d) =>
            `(${sqlStr(d.slug)}, ${sqlStr(d.date)}, ${d.mints}, ${d.minters}, ${d.spins})`,
        )
        .join(", ");
      coreLines.push(
        `INSERT INTO collection_daily_mints (collection_slug, mint_date, mint_count, unique_minters, spin_count) VALUES ${vals} ON CONFLICT(collection_slug, mint_date) DO UPDATE SET mint_count = collection_daily_mints.mint_count + excluded.mint_count, unique_minters = collection_daily_mints.unique_minters + excluded.unique_minters, spin_count = collection_daily_mints.spin_count + excluded.spin_count;`,
      );
    }

    // Apollo collection cache & drop metadata
    for (const r of apolloColRows) {
      const ev = r.payload.data?.event ?? null;
      const era = ev?.era ?? null;
      const desc = r.payload.data?.description?.trim() || null;
      coreLines.push(
        `INSERT OR REPLACE INTO apollo_collection_cache (apollo_slug, drop_key, total_copies, transferable_copies, transferable_pct, unobtainable, description, event_slug, event_name, event_type, event_description, twitter_url, era_slug, era_name, era_image_url, median_price_usd, min_price_usd, max_price_usd, listing_count, price_updated_at, fetched_at) VALUES (${sqlStr(r.apolloSlug)}, ${sqlStr(r.dropKey)}, ${sqlNum(r.payload.total ?? 0)}, ${sqlNum(r.payload.transferable ?? 0)}, ${sqlNum(r.payload.percentage ?? 0)}, ${sqlBool(Boolean(r.payload.unobtainable))}, ${sqlStr(desc)}, ${sqlStr(ev?.slug ?? null)}, ${sqlStr(ev?.name ?? null)}, ${sqlStr(ev?.eventType ?? null)}, ${sqlStr(ev?.description?.trim() || null)}, ${sqlStr(ev?.twitterUrl ?? null)}, ${sqlStr(era?.slug ?? null)}, ${sqlStr(era?.name ?? null)}, ${sqlStr(era?.imageUrl ?? era?.spotifyAlbumArt ?? null)}, ${sqlNum(r.payload.priceStats?.medianPriceUsd ?? null)}, ${sqlNum(r.payload.priceStats?.minPriceUsd ?? null)}, ${sqlNum(r.payload.priceStats?.maxPriceUsd ?? null)}, ${sqlNum(r.payload.priceStats?.listingCount ?? null)}, ${sqlStr(r.payload.priceStats?.updatedAt ?? null)}, ${sqlStr(nowIso)});`,
      );
      if (r.writeDropRow && (desc || ev)) {
        coreLines.push(
          `INSERT OR REPLACE INTO apollo_drop_metadata (drop_key, sample_apollo_slug, artist_id, season, collection_no, description, event_slug, event_name, event_type, event_description, twitter_url, era_slug, era_name, era_image_url, provenance_class, pass_billing_month, pass_billing_label, is_free_distribution, fetched_at) VALUES (${sqlStr(r.dropKey)}, ${sqlStr(r.apolloSlug)}, ${sqlStr(r.artistId)}, ${sqlStr(r.season)}, ${sqlStr(r.collectionNo)}, ${sqlStr(desc)}, ${sqlStr(ev?.slug ?? null)}, ${sqlStr(ev?.name ?? null)}, ${sqlStr(ev?.eventType ?? null)}, ${sqlStr(ev?.description?.trim() || null)}, ${sqlStr(ev?.twitterUrl ?? null)}, ${sqlStr(era?.slug ?? null)}, ${sqlStr(era?.name ?? null)}, ${sqlStr(era?.imageUrl ?? era?.spotifyAlbumArt ?? null)}, ${sqlStr(r.provenanceClass)}, ${sqlStr(r.passBillingMonth)}, ${sqlStr(r.passBillingLabel)}, ${sqlBool(r.isFreeDistribution)}, ${sqlStr(nowIso)});`,
        );
      }
    }

    // Tail processed_live_mints for clean handoff to live cron
    for (let i = 0; i < tailTokens.length; i += 200) {
      const vals = tailTokens
        .slice(i, i + 200)
        .map((id) => `(${id}, ${sqlStr(nowIso)})`)
        .join(", ");
      coreLines.push(
        `INSERT OR IGNORE INTO processed_live_mints (token_id, synced_at) VALUES ${vals};`,
      );
    }

    // Base sync_state cursors (mints + gravity; verified zero real Gravity votes between 67373256 and head)
    coreLines.push(
      `INSERT INTO sync_state (chain, last_indexed_block, last_indexed_timestamp, total_tokens_indexed, updated_at) VALUES ('base', ${syncedToBlock}, ${sqlStr(syncedMaxTs)}, ${mintStats.cnt}, ${sqlStr(nowIso)}) ON CONFLICT(chain) DO UPDATE SET last_indexed_block = MAX(sync_state.last_indexed_block, excluded.last_indexed_block), last_indexed_timestamp = excluded.last_indexed_timestamp, total_tokens_indexed = MAX(sync_state.total_tokens_indexed, excluded.total_tokens_indexed), updated_at = excluded.updated_at;`,
    );
    coreLines.push(
      `INSERT INTO sync_state (chain, last_indexed_block, last_indexed_timestamp, total_tokens_indexed, updated_at) VALUES ('base_gravity', ${syncedToBlock}, ${sqlStr(syncedMaxTs)}, 0, ${sqlStr(nowIso)}) ON CONFLICT(chain) DO UPDATE SET last_indexed_block = MAX(sync_state.last_indexed_block, excluded.last_indexed_block), last_indexed_timestamp = excluded.last_indexed_timestamp, updated_at = excluded.updated_at;`,
    );

    const corePath = resolve(options.outDir, "01-base-core.sql");
    writeFileSync(corePath, coreLines.join("\n") + "\n", "utf8");
    writtenFiles.push(corePath);

    // Chunked live_round_buyers files (max ~2,000 rows per file so remote D1 executes cleanly)
    const rbEntries = Array.from(roundBuyerMap.values());
    const ROWS_PER_FILE = 2_000;
    for (let f = 0; f < rbEntries.length; f += ROWS_PER_FILE) {
      const partIdx = String(Math.floor(f / ROWS_PER_FILE) + 1).padStart(2, "0");
      const slice = rbEntries.slice(f, f + ROWS_PER_FILE);
      const lines: string[] = [];
      for (let i = 0; i < slice.length; i += 40) {
        const vals = slice
          .slice(i, i + 40)
          .map(
            (r) =>
              `(${sqlStr(r.roundSlug)}, ${sqlStr(r.memberId)}, ${sqlStr(r.wallet)}, ${r.mintCount}, ${sqlStr(r.lastMintAt)})`,
          )
          .join(", ");
        lines.push(
          `INSERT INTO live_round_buyers (round_slug, member_id, wallet, mint_count, last_mint_at) VALUES ${vals} ON CONFLICT(round_slug, member_id, wallet) DO UPDATE SET mint_count = live_round_buyers.mint_count + excluded.mint_count, last_mint_at = MAX(live_round_buyers.last_mint_at, excluded.last_mint_at);`,
        );
      }
      const p = resolve(options.outDir, `02-round-buyers-${partIdx}.sql`);
      writeFileSync(p, lines.join("\n") + "\n", "utf8");
      writtenFiles.push(p);
    }

    // Chunked seasonal_wallet_leaderboard files
    const swEntries = Array.from(seasonalWalletMap.values());
    for (let f = 0; f < swEntries.length; f += ROWS_PER_FILE) {
      const partIdx = String(Math.floor(f / ROWS_PER_FILE) + 1).padStart(2, "0");
      const slice = swEntries.slice(f, f + ROWS_PER_FILE);
      const lines: string[] = [];
      for (let i = 0; i < slice.length; i += 40) {
        const vals = slice
          .slice(i, i + 40)
          .map(
            (s) =>
              `(${sqlStr(s.artistId)}, ${sqlStr(s.season)}, ${sqlStr(s.memberId)}, ${sqlStr(s.wallet)}, ${s.objCount}, ${s.grdCount}, ${sqlStr(nowIso)})`,
          )
          .join(", ");
        lines.push(
          `INSERT INTO seasonal_wallet_leaderboard (artist_id, season, member_id, wallet, objekt_count, grid_count, updated_at) VALUES ${vals} ON CONFLICT(artist_id, season, member_id, wallet) DO UPDATE SET objekt_count = seasonal_wallet_leaderboard.objekt_count + excluded.objekt_count, grid_count = seasonal_wallet_leaderboard.grid_count + excluded.grid_count, updated_at = excluded.updated_at;`,
        );
      }
      const p = resolve(options.outDir, `03-seasonal-wallets-${partIdx}.sql`);
      writeFileSync(p, lines.join("\n") + "\n", "utf8");
      writtenFiles.push(p);
    }

    const summary = {
      syncedToBlock,
      syncedMaxTs,
      totalBaseMints: mintStats.cnt,
      trackedCollections: colMintRows.length,
      trackedSpunCollections: colSpinRows.length,
      apolloFetched: apolloColRows.length,
      roundBuyerRows: rbEntries.length,
      seasonalWalletRows: swEntries.length,
      filesWritten: writtenFiles.length,
    };
    console.log("✓ Emitted Base D1 backfill SQL:", summary);
    return summary;
  } finally {
    store.close();
  }
}
