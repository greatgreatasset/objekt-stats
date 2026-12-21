import { leaseFence } from "./live-lease";
import { projectSeason, type WalletDelta } from "./seasonal-projection";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import {
  collections,
  processedLiveSpins,
  seasonalLeaderboardCutoffs,
  seasonalWalletLeaderboard,
  tokenMetadataCache,
  type AppDatabase,
} from "@objekt-stats/db";
import {
  classifySpinOutputClass,
  isSpinOutput,
  BASE_SPIN_WINDOW_SECONDS,
  seasonalCredit,
  shortenAddress,
} from "@objekt-stats/stats";

export const COSMO_SPIN_ADDRESS = "0xd3d5f29881ad87bb10c1100e2c709c9596de345f";
const SPIN_REWARD_MATCH_WINDOW_MS = BASE_SPIN_WINDOW_SECONDS * 1000;
const SPIN_BLANK_EXPIRE_MS = 180_000;

export interface LiveParsedMeta {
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

export interface LiveSpinLog {
  txHash: string;
  logIndex: number;
  blockNumber: number;
  spunAt: string;
  wallet: string;
  tokenId: number;
}

export interface LiveResolvedMint {
  tokenId: number;
  txHash: string;
  blockNumber: number;
  logIndex: number;
  minter: string;
  timestampIso: string;
  meta: LiveParsedMeta;
}

export interface LiveMemberRecord {
  id: string;
  artistId: string;
  code: string;
  name: string;
  cosmoName: string;
  fullName: string;
}

function normalizeMemberKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Resolves a collection's `rawMember` into 1 or 2 tracked member IDs,
 * supporting both solo names and paired Unit cards (`S13 X S22`, `A1 X A2`).
 */
export function resolveLiveCollectionMemberIds(
  artistId: string,
  rawMember: string,
  memberLookup: ReadonlyMap<string, string>,
  codeLookup: ReadonlyMap<string, string>,
): string[] {
  const direct = memberLookup.get(
    `${artistId}:${normalizeMemberKey(rawMember)}`,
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

function getSeasonSortKey(season: string, fallbackFirstMint: string): string {
  const m = /^(Atom|Binary|Cream|Divine|Ever)(\d+)$/i.exec(season.trim());
  if (!m) return `99-9-${fallbackFirstMint}`;
  const phaseOrder: Record<string, number> = {
    atom: 1,
    binary: 2,
    cream: 3,
    divine: 4,
    ever: 5,
  };
  const cycle = Number(m[2]);
  const phase = phaseOrder[m[1]!.toLowerCase()] ?? 9;
  return `${String(cycle).padStart(2, "0")}-${phase}-${fallbackFirstMint}`;
}

function assignCompetitionRanks<T extends { memberId: string }>(
  items: readonly T[],
  valueOf: (item: T) => number,
): Map<string, number> {
  const sorted = [...items].sort((a, b) => {
    const diff = valueOf(b) - valueOf(a);
    return diff !== 0 ? diff : a.memberId.localeCompare(b.memberId);
  });
  const ranks = new Map<string, number>();
  let currentRank = 1;
  sorted.forEach((item, idx) => {
    if (idx > 0 && valueOf(item) < valueOf(sorted[idx - 1]!)) {
      currentRank = idx + 1;
    }
    ranks.set(item.memberId, currentRank);
  });
  return ranks;
}

/** Record spin inputs first so outputs cannot be published as sales while
 * their input is still waiting on metadata or the request budget. */
export async function recordLiveSpinInputs(
  db: AppDatabase,
  rawD1: D1Database,
  options: {
    owner: string;
    spinLogs: readonly LiveSpinLog[];
    maxMetaBudget: number;
    memberLookup: ReadonlyMap<string, string>;
    fetchMeta: (tokenId: number) => Promise<LiveParsedMeta | null>;
  },
) {
  const { spinLogs, maxMetaBudget, memberLookup, fetchMeta } = options;
  const now = new Date().toISOString();
  let spinsProcessed = 0;

  // 1. Deduplicate incoming spin logs against processed_live_spins
  const newSpins: LiveSpinLog[] = [];
  if (spinLogs.length > 0) {
    const seenSpinKeys = new Set<string>();
    const uniqueTxHashes = Array.from(new Set(spinLogs.map((s) => s.txHash)));
    for (let i = 0; i < uniqueTxHashes.length; i += 80) {
      const slice = uniqueTxHashes.slice(i, i + 80);
      const rows = await db
        .select({
          txHash: processedLiveSpins.txHash,
          logIndex: processedLiveSpins.logIndex,
        })
        .from(processedLiveSpins)
        .where(inArray(processedLiveSpins.txHash, slice));
      for (const r of rows) {
        seenSpinKeys.add(`${r.txHash}:${r.logIndex}`);
      }
    }
    for (const s of spinLogs) {
      const key = `${s.txHash}:${s.logIndex}`;
      if (!seenSpinKeys.has(key)) {
        seenSpinKeys.add(key);
        newSpins.push(s);
      }
    }
  }

  // 2. Resolve metadata for new spin input tokens (D1 cache first -> COSMO v3 up to budget)
  if (newSpins.length > 0) {
    const tokenIds = Array.from(new Set(newSpins.map((s) => s.tokenId)));
    const metaByToken = new Map<number, LiveParsedMeta | null>();

    for (let i = 0; i < tokenIds.length; i += 80) {
      const slice = tokenIds.slice(i, i + 80);
      const cached = await db
        .select()
        .from(tokenMetadataCache)
        .where(inArray(tokenMetadataCache.tokenId, slice))
        .catch(() => []);
      for (const c of cached) {
        if (!c.isMissing) {
          metaByToken.set(c.tokenId, {
            slug: c.slug,
            collectionId: c.collectionId,
            artistId: c.artistId,
            rawMember: c.memberName,
            season: c.season,
            objektClass: c.objektClass,
            collectionNo: c.collectionNo,
            onOffline: c.onOffline === "offline" ? "offline" : "online",
            imageUrl: c.imageUrl ?? "",
            backgroundColor: c.backgroundColor ?? "#09090b",
          });
        }
      }
    }

    const toFetch = tokenIds
      .filter((id) => !metaByToken.has(id))
      .slice(0, Math.max(0, maxMetaBudget));

    for (let i = 0; i < toFetch.length; i += 10) {
      const wave = toFetch.slice(i, i + 10);
      const fetched = await Promise.all(
        wave.map(async (id) => ({
          id,
          meta: await fetchMeta(id).catch(() => null),
        })),
      );
      for (const f of fetched) {
        if (f.meta) metaByToken.set(f.id, f.meta);
      }
    }

    // Fetch current supply for resolved spin collections so notable rare sacrifices get accurate supply
    const spinSlugs = Array.from(
      new Set(
        Array.from(metaByToken.values())
          .filter((m): m is LiveParsedMeta => Boolean(m))
          .map((m) => m.slug),
      ),
    );
    const supplyBySlug = new Map<string, number>();
    for (let i = 0; i < spinSlugs.length; i += 80) {
      const slice = spinSlugs.slice(i, i + 80);
      const cols = await db
        .select({
          slug: collections.slug,
          totalMints: collections.totalMints,
        })
        .from(collections)
        .where(inArray(collections.slug, slice));
      for (const c of cols) supplyBySlug.set(c.slug, c.totalMints);
    }

    const colSpinInc = new Map<string, number>();
    const dailySpinInc = new Map<
      string,
      { slug: string; date: string; count: number }
    >();
    const stmts: D1PreparedStatement[] = [];
    const insertSpin = rawD1.prepare(
      `INSERT INTO processed_live_spins
          (tx_hash, log_index, wallet, token_id, spun_at, input_artist_id, input_member_id, input_collection_id, input_member_name, input_class, input_season, input_collection_no, input_image_url, input_supply, status, synced_at,block_number)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?,?)`,
    );

    for (const s of newSpins) {
      const meta = metaByToken.get(s.tokenId);
      if (!meta) {
        stmts.push(
          rawD1
            .prepare(
              "UPDATE live_spin_queue SET attempts = attempts + 1 WHERE tx_hash = ? AND log_index = ?",
            )
            .bind(s.txHash, s.logIndex),
        );
        continue;
      }
      stmts.push(
        rawD1
          .prepare(
            "DELETE FROM live_spin_queue WHERE tx_hash = ? AND log_index = ?",
          )
          .bind(s.txHash, s.logIndex),
      );
      spinsProcessed++;

      const isTracked =
        meta !== null &&
        (meta.artistId === "triples" || meta.artistId === "artms");
      const memberId = isTracked
        ? (memberLookup.get(
            `${meta.artistId}:${normalizeMemberKey(meta.rawMember)}`,
          ) ?? null)
        : null;
      const supply = supplyBySlug.get(meta.slug) ?? null;
      if (isTracked && supply === null) {
        // A valid sacrifice can predate our mint history. Give its spin a
        // collection without fabricating a mint or blocking the output.
        stmts.push(
          rawD1
            .prepare(
              `INSERT INTO collections
           (slug, collection_id, artist_id, member_id, raw_member_name, season,
            objekt_class, collection_no, on_offline, como_amount, front_image_url,
            thumbnail_image_url, background_color, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(slug) DO NOTHING`,
            )
            .bind(
              meta.slug,
              meta.collectionId,
              meta.artistId,
              memberId,
              meta.rawMember,
              meta.season,
              meta.objektClass,
              meta.collectionNo,
              meta.onOffline,
              meta.objektClass === "Double" || meta.objektClass === "Premier"
                ? 2
                : 1,
              meta.imageUrl,
              meta.imageUrl,
              meta.backgroundColor,
              now,
            ),
        );
      }

      stmts.push(
        insertSpin.bind(
          s.txHash,
          s.logIndex,
          s.wallet,
          s.tokenId,
          s.spunAt,
          isTracked ? meta.artistId : null,
          memberId,
          meta?.collectionId ?? null,
          meta?.rawMember ?? null,
          meta?.objektClass ?? null,
          meta?.season ?? null,
          meta?.collectionNo ?? null,
          meta?.imageUrl || null,
          supply,
          now,
          s.blockNumber,
        ),
      );

      if (isTracked && meta) {
        colSpinInc.set(meta.slug, (colSpinInc.get(meta.slug) ?? 0) + 1);
        const day = s.spunAt.slice(0, 10);
        const dKey = `${meta.slug}|${day}`;
        const prev = dailySpinInc.get(dKey);
        if (prev) prev.count++;
        else dailySpinInc.set(dKey, { slug: meta.slug, date: day, count: 1 });
      }
    }

    const incColSpin = rawD1.prepare(
      "UPDATE collections SET spun_count = spun_count + ?, updated_at = ? WHERE slug = ?",
    );
    for (const [slug, cnt] of colSpinInc.entries()) {
      stmts.push(incColSpin.bind(cnt, now, slug));
    }

    const incDailySpin = rawD1.prepare(
      `INSERT INTO collection_daily_mints (collection_slug, mint_date, mint_count, unique_minters, spin_count)
         VALUES (?, ?, 0, 0, ?)
         ON CONFLICT(collection_slug, mint_date) DO UPDATE SET
           spin_count = collection_daily_mints.spin_count + excluded.spin_count`,
    );
    for (const d of dailySpinInc.values()) {
      stmts.push(incDailySpin.bind(d.slug, d.date, d.count));
    }

    if (stmts.length)
      await rawD1.batch([leaseFence(rawD1, options.owner), ...stmts]);
  }

  return spinsProcessed;
}

export async function pairLiveSpinMints(
  db: AppDatabase,
  rawD1: D1Database,
  options: {
    owner: string;
    chain: "base" | "abstract";
    resolvedMints: readonly LiveResolvedMint[];
    txWalletMintCounts: ReadonlyMap<string, number>;
    referenceIso: string;
    memberLookup: ReadonlyMap<string, string>;
  },
) {
  const {
    chain,
    resolvedMints,
    txWalletMintCounts,
    referenceIso,
    memberLookup,
  } = options;
  const now = new Date().toISOString();
  const pairedSpinRewardTokenIds = new Set<number>();
  let spinsPaired = 0;
  // 3. Pair incoming 1-token-per-wallet mints with open spins within 90s
  const candidateMints = resolvedMints
    .filter((m) => {
      if (m.meta.artistId !== "triples" && m.meta.artistId !== "artms") {
        return false;
      }
      if (!isSpinOutput(m.meta)) return false;
      const countInTx = txWalletMintCounts.get(`${m.txHash}|${m.minter}`) ?? 1;
      return countInTx === 1;
    })
    .sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);

  const outcomeStmts: D1PreparedStatement[] = [];
  const artistOutcomeDeltas = new Map<
    string,
    {
      total: number;
      wallets: Set<string>;
      blank: number;
      fco: number;
      sco: number;
      premier: number;
      other: number;
      startAt: string;
      endAt: string;
    }
  >();
  const memberOutcomeDeltas = new Map<
    string,
    {
      artistId: string;
      sent: number;
      pulled: number;
      blankFrom: number;
      rarePulled: number;
    }
  >();

  const addArtistOutcome = (
    artistId: string,
    wallet: string,
    kind: "blank" | "fco" | "sco" | "premier" | "other",
    ts: string,
  ) => {
    let acc = artistOutcomeDeltas.get(artistId);
    if (!acc) {
      acc = {
        total: 0,
        wallets: new Set(),
        blank: 0,
        fco: 0,
        sco: 0,
        premier: 0,
        other: 0,
        startAt: ts,
        endAt: ts,
      };
      artistOutcomeDeltas.set(artistId, acc);
    }
    acc.total++;
    acc.wallets.add(wallet.toLowerCase());
    acc[kind]++;
    if (ts < acc.startAt) acc.startAt = ts;
    if (ts > acc.endAt) acc.endAt = ts;
  };

  const addMemberOutcome = (
    memberId: string,
    artistId: string,
    patch: Partial<{
      sent: number;
      pulled: number;
      blankFrom: number;
      rarePulled: number;
    }>,
  ) => {
    let acc = memberOutcomeDeltas.get(memberId);
    if (!acc) {
      acc = { artistId, sent: 0, pulled: 0, blankFrom: 0, rarePulled: 0 };
      memberOutcomeDeltas.set(memberId, acc);
    }
    acc.sent += patch.sent ?? 0;
    acc.pulled += patch.pulled ?? 0;
    acc.blankFrom += patch.blankFrom ?? 0;
    acc.rarePulled += patch.rarePulled ?? 0;
  };

  const usedSpinKeys = new Set<string>();
  if (candidateMints.length > 0) {
    const candidateWallets = Array.from(
      new Set(candidateMints.map((m) => m.minter)),
    );
    const openByWallet = new Map<
      string,
      Array<typeof processedLiveSpins.$inferSelect>
    >();

    for (let i = 0; i < candidateWallets.length; i += 80) {
      const slice = candidateWallets.slice(i, i + 80);
      const rows = await db
        .select()
        .from(processedLiveSpins)
        .where(
          and(
            eq(processedLiveSpins.status, "open"),
            inArray(processedLiveSpins.wallet, slice),
          ),
        );
      for (const r of rows) {
        const arr = openByWallet.get(r.wallet) ?? [];
        arr.push(r);
        openByWallet.set(r.wallet, arr);
      }
    }

    for (const arr of openByWallet.values()) {
      arr.sort(
        (a, b) =>
          a.spunAt.localeCompare(b.spunAt) ||
          (a.blockNumber ?? 0) - (b.blockNumber ?? 0) ||
          a.logIndex - b.logIndex,
      );
    }

    const markPaired = rawD1.prepare(
      "UPDATE processed_live_spins SET status = 'paired', reward_token_id = ? WHERE tx_hash = ? AND log_index = ?",
    );
    const insertNotable = rawD1.prepare(
      `INSERT OR REPLACE INTO recent_notable_spins
          (spin_key, artist_id, chain, spun_at, wallet_short, input_token_id, input_collection_id, input_member_name, input_class, input_season, input_collection_no, input_image_url, input_supply, outcome_kind, output_token_id, output_collection_id, output_member_name, output_class, output_season, output_collection_no, output_image_url, delay_seconds)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const m of candidateMints) {
      const spins = openByWallet.get(m.minter);
      if (!spins || spins.length === 0) continue;
      const mintMs = Date.parse(m.timestampIso);
      if (Number.isNaN(mintMs)) continue;

      let matched: typeof processedLiveSpins.$inferSelect | null = null;
      for (const s of spins) {
        const sKey = `${s.txHash}:${s.logIndex}`;
        if (usedSpinKeys.has(sKey) || s.inputArtistId !== m.meta.artistId)
          continue;
        const spinMs = Date.parse(s.spunAt);
        if (Number.isNaN(spinMs)) continue;
        const delta = mintMs - spinMs;
        // Base can have several blocks in a second. An earlier mint cannot
        // reward a later sacrifice. Legacy inputs lack a block, so require
        // a strictly earlier timestamp for those.
        if (
          s.blockNumber === null
            ? delta === 0
            : s.blockNumber > m.blockNumber ||
              (s.blockNumber === m.blockNumber && s.logIndex >= m.logIndex)
        )
          continue;
        if (delta >= 0 && delta <= SPIN_REWARD_MATCH_WINDOW_MS) {
          matched = s;
          usedSpinKeys.add(sKey);
          break;
        }
      }

      if (!matched) continue;
      spinsPaired++;
      pairedSpinRewardTokenIds.add(m.tokenId);
      outcomeStmts.push(
        markPaired.bind(m.tokenId, matched.txHash, matched.logIndex),
      );
      outcomeStmts.push(
        rawD1
          .prepare(
            "UPDATE live_mint_events SET spin_reward = 1, spin_input_season = ? WHERE token_id = ?",
          )
          .bind(matched.inputSeason, m.tokenId),
      );

      const outcomeKind = classifySpinOutputClass(
        m.meta.objektClass,
        m.meta.collectionNo,
      );
      const artistId = matched.inputArtistId ?? m.meta.artistId;
      if (artistId === "triples" || artistId === "artms") {
        addArtistOutcome(artistId, matched.wallet, outcomeKind, m.timestampIso);
      }
      if (matched.inputMemberId && matched.inputArtistId) {
        addMemberOutcome(matched.inputMemberId, matched.inputArtistId, {
          sent: 1,
        });
      }
      const outMemberId =
        memberLookup.get(
          `${m.meta.artistId}:${normalizeMemberKey(m.meta.rawMember)}`,
        ) ?? null;
      if (outMemberId) {
        addMemberOutcome(outMemberId, m.meta.artistId, {
          pulled: 1,
          rarePulled:
            outcomeKind === "premier" || outcomeKind === "sco" ? 1 : 0,
        });
      }

      const isNotable =
        outcomeKind === "premier" ||
        outcomeKind === "sco" ||
        (matched.inputSupply !== null &&
          matched.inputSupply > 0 &&
          matched.inputSupply < 500) ||
        matched.inputClass === "Premier" ||
        matched.inputClass === "Motion";

      if (isNotable && (artistId === "triples" || artistId === "artms")) {
        const delaySec = Math.max(
          0,
          Math.round((mintMs - Date.parse(matched.spunAt)) / 1000),
        );
        outcomeStmts.push(
          insertNotable.bind(
            `${matched.txHash}:${matched.logIndex}`,
            artistId,
            chain,
            matched.spunAt,
            shortenAddress(matched.wallet),
            matched.tokenId,
            matched.inputCollectionId ?? `Objekt #${matched.tokenId}`,
            matched.inputMemberName ?? "Unknown",
            matched.inputClass ?? "First",
            matched.inputSeason ?? m.meta.season,
            matched.inputCollectionNo ?? "",
            matched.inputImageUrl,
            matched.inputSupply,
            outcomeKind,
            m.tokenId,
            m.meta.collectionId,
            m.meta.rawMember,
            m.meta.objektClass,
            m.meta.season,
            m.meta.collectionNo,
            m.meta.imageUrl || null,
            delaySec,
          ),
        );
      }
    }
  }

  // 4. Settle expired open spins (> 180s old) as confirmed Blanks
  const refMs = Date.parse(referenceIso);
  if (!Number.isNaN(refMs)) {
    const blankCutoffIso = new Date(refMs - SPIN_BLANK_EXPIRE_MS).toISOString();
    const expired = await db
      .select()
      .from(processedLiveSpins)
      .where(
        and(
          eq(processedLiveSpins.status, "open"),
          lt(processedLiveSpins.spunAt, blankCutoffIso),
          // Delay a blank only for a wallet with a possible unresolved reward.
          sql`NOT EXISTS (
              SELECT 1 FROM live_mint_events e
              WHERE e.status = 'pending' AND e.minter = ${processedLiveSpins.wallet}
                AND unixepoch(e.minted_at) - unixepoch(${processedLiveSpins.spunAt}) BETWEEN 0 AND ${BASE_SPIN_WINDOW_SECONDS}
            )`,
        ),
      )
      .limit(200);

    const markBlank = rawD1.prepare(
      "UPDATE processed_live_spins SET status = 'blank' WHERE tx_hash = ? AND log_index = ?",
    );
    for (const s of expired) {
      if (usedSpinKeys.has(`${s.txHash}:${s.logIndex}`)) continue;
      outcomeStmts.push(markBlank.bind(s.txHash, s.logIndex));
      if (s.inputArtistId === "triples" || s.inputArtistId === "artms") {
        addArtistOutcome(s.inputArtistId, s.wallet, "blank", s.spunAt);
      }
      if (s.inputMemberId && s.inputArtistId) {
        addMemberOutcome(s.inputMemberId, s.inputArtistId, {
          sent: 1,
          blankFrom: 1,
        });
      }
    }

    // Settled inputs remain replay keys until verified archival takes over.
  }

  // 5. Persist aggregated spin outcome deltas
  const upsertArtistOutcome = rawD1.prepare(
    `INSERT INTO spin_outcome_stats
        (artist_id, total_paired_spins, blank_count, fco_count, sco_count, premier_count, other_count, unique_spinners, sample_start_at, sample_end_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, (SELECT wallets FROM spin_wallet_coverage WHERE artist_id=?), ?, ?, ?)
       ON CONFLICT(artist_id) DO UPDATE SET
         unique_spinners = max(spin_outcome_stats.unique_spinners, excluded.unique_spinners),
         total_paired_spins = spin_outcome_stats.total_paired_spins + excluded.total_paired_spins,
         blank_count = spin_outcome_stats.blank_count + excluded.blank_count,
         fco_count = spin_outcome_stats.fco_count + excluded.fco_count,
         sco_count = spin_outcome_stats.sco_count + excluded.sco_count,
         premier_count = spin_outcome_stats.premier_count + excluded.premier_count,
         other_count = spin_outcome_stats.other_count + excluded.other_count,
         sample_start_at = MIN(COALESCE(spin_outcome_stats.sample_start_at, excluded.sample_start_at), excluded.sample_start_at),
         sample_end_at = MAX(COALESCE(spin_outcome_stats.sample_end_at, excluded.sample_end_at), excluded.sample_end_at),
         updated_at = excluded.updated_at`,
  );
  for (const [artistId, d] of artistOutcomeDeltas.entries()) {
    // Count new keys before inserting them, inside the same lease-fenced
    // transaction as both outcome types. No per-tick scan of past inputs.
    const wallets = JSON.stringify([...d.wallets]);
    outcomeStmts.push(
      rawD1
        .prepare(`INSERT INTO spin_wallet_coverage(artist_id,outcomes,wallets)
        SELECT ?,?,count(*) FROM json_each(?) j WHERE NOT EXISTS
          (SELECT 1 FROM spin_wallets w WHERE w.artist_id=? AND w.wallet=j.value)
        ON CONFLICT(artist_id) DO UPDATE SET outcomes=outcomes+excluded.outcomes,
          wallets=wallets+excluded.wallets`)
        .bind(artistId, d.total, wallets, artistId),
      rawD1
        .prepare(`INSERT OR IGNORE INTO spin_wallets(artist_id,wallet)
        SELECT ?,value FROM json_each(?)`)
        .bind(artistId, wallets),
      upsertArtistOutcome.bind(
        artistId,
        d.total,
        d.blank,
        d.fco,
        d.sco,
        d.premier,
        d.other,
        artistId,
        d.startAt,
        d.endAt,
        now,
      ),
    );
  }

  const upsertMemberOutcome = rawD1.prepare(
    `INSERT INTO spin_member_outcome_stats
        (member_id, artist_id, paired_sent_count, paired_pulled_count, paired_blank_from_count, paired_rare_pulled_count, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(member_id) DO UPDATE SET
         paired_sent_count = spin_member_outcome_stats.paired_sent_count + excluded.paired_sent_count,
         paired_pulled_count = spin_member_outcome_stats.paired_pulled_count + excluded.paired_pulled_count,
         paired_blank_from_count = spin_member_outcome_stats.paired_blank_from_count + excluded.paired_blank_from_count,
         paired_rare_pulled_count = spin_member_outcome_stats.paired_rare_pulled_count + excluded.paired_rare_pulled_count,
         updated_at = excluded.updated_at`,
  );
  for (const [memberId, d] of memberOutcomeDeltas.entries()) {
    outcomeStmts.push(
      upsertMemberOutcome.bind(
        memberId,
        d.artistId,
        d.sent,
        d.pulled,
        d.blankFrom,
        d.rarePulled,
        now,
      ),
    );
  }

  if (outcomeStmts.length) {
    await rawD1.batch([leaseFence(rawD1, options.owner), ...outcomeStmts]);
  }

  return { spinsPaired, pairedSpinRewardTokenIds };
}

/**
 * Incrementally updates `seasonal_wallet_leaderboard` and recomputes
 * `seasonal_leaderboard_cutoffs` in D1 for any active/seeded season OR any
 * brand-new season (e.g. Divine02) touched by live mints.
 *
 * Historical closed seasons (already in `seasonal_leaderboard_cutoffs` but not
 * tracked in `seasonal_wallet_leaderboard`) are strictly preserved untouched.
 */
export async function updateLiveSeasonalLeaderboards(
  db: AppDatabase,
  rawD1: D1Database,
  options: {
    owner: string;
    walletsApplied: ReadonlySet<number>;
    reverseCredits?: boolean;
    resolvedMints: readonly LiveResolvedMint[];
    pairedSpinRewardTokenIds: ReadonlySet<number>;
    cutoffByCard: ReadonlyMap<string, ReturnType<typeof seasonalCredit>>;
    allMembers: readonly LiveMemberRecord[];
    memberLookup: ReadonlyMap<string, string>;
    codeLookup: ReadonlyMap<string, string>;
  },
): Promise<{
  leaderboardSeasonsUpdated: number;
  seasonalUnresolved: number;
  seasonalWalletRowsRead: number;
}> {
  const {
    resolvedMints,
    pairedSpinRewardTokenIds,
    cutoffByCard,
    allMembers,
    memberLookup,
    codeLookup,
  } = options;

  let seasonalUnresolved = 0;
  let seasonalWalletRowsRead = 0;

  // Group incoming eligible mints by (artistId, season)
  const deltasByArtistSeason = new Map<
    string,
    {
      artistId: "triples" | "artms";
      season: string;
      minTs: string;
      maxTs: string;
      creditedTokens: number[];
      walletDeltas: Map<string, WalletDelta>;
    }
  >();

  for (const item of resolvedMints) {
    const m = item.meta;
    if (m.artistId !== "triples" && m.artistId !== "artms") continue;

    const memberIds = resolveLiveCollectionMemberIds(
      m.artistId,
      m.rawMember,
      memberLookup,
      codeLookup,
    );
    if (memberIds.length === 0) continue;

    if (
      pairedSpinRewardTokenIds.has(item.tokenId) ||
      item.minter === COSMO_SPIN_ADDRESS
    )
      continue;
    // Units do not have a single-member round. Retain a credit for each
    // member, while their supply remains a single token.
    const credit = cutoffByCard.get(m.slug);
    if (!credit) throw Error("Missing seasonal decision for " + m.slug);
    if (credit === "unresolved") seasonalUnresolved++;
    if (credit === "excluded" || credit === "unresolved") continue;
    const isGridRewardSco = credit === "grid";
    const step = options.reverseCredits ? -1 : 1;

    const asKey = `${m.artistId}|${m.season}`;
    let bucket = deltasByArtistSeason.get(asKey);
    if (!bucket) {
      bucket = {
        artistId: m.artistId,
        season: m.season,
        minTs: item.timestampIso,
        maxTs: item.timestampIso,
        creditedTokens: [],
        walletDeltas: new Map(),
      };
      deltasByArtistSeason.set(asKey, bucket);
    }
    if (item.timestampIso < bucket.minTs) bucket.minTs = item.timestampIso;
    if (item.timestampIso > bucket.maxTs) bucket.maxTs = item.timestampIso;

    bucket.creditedTokens.push(item.tokenId);
    const wallet = item.minter.toLowerCase();
    if (isGridRewardSco) {
      const memId = memberIds[0]!;
      const wk = `${memId}|${wallet}`;
      const prev = bucket.walletDeltas.get(wk);
      if (prev) prev.grdDelta += step;
      else
        bucket.walletDeltas.set(wk, {
          memberId: memId,
          wallet,
          objDelta: 0,
          grdDelta: step,
        });
    } else {
      for (const memId of memberIds) {
        const wk = `${memId}|${wallet}`;
        const prev = bucket.walletDeltas.get(wk);
        if (prev) prev.objDelta += step;
        else
          bucket.walletDeltas.set(wk, {
            memberId: memId,
            wallet,
            objDelta: step,
            grdDelta: 0,
          });
      }
    }
  }

  if (deltasByArtistSeason.size === 0) {
    return {
      leaderboardSeasonsUpdated: 0,
      seasonalUnresolved,
      seasonalWalletRowsRead,
    };
  }

  const now = new Date().toISOString();
  let leaderboardSeasonsUpdated = 0;

  const upsertWalletStmt = rawD1.prepare(
    `INSERT INTO seasonal_wallet_leaderboard
        (artist_id, season, member_id, wallet, objekt_count, grid_count, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(artist_id, season, member_id, wallet) DO UPDATE SET
         objekt_count = seasonal_wallet_leaderboard.objekt_count + excluded.objekt_count,
         grid_count = seasonal_wallet_leaderboard.grid_count + excluded.grid_count,
         updated_at = excluded.updated_at`,
  );

  for (const bucket of deltasByArtistSeason.values()) {
    // Check if season is live-tracked (already in seasonal_wallet_leaderboard OR brand-new season!)
    const [walletExists] = await db
      .select({ wallet: seasonalWalletLeaderboard.wallet })
      .from(seasonalWalletLeaderboard)
      .where(
        and(
          eq(seasonalWalletLeaderboard.artistId, bucket.artistId),
          eq(seasonalWalletLeaderboard.season, bucket.season),
        ),
      )
      .limit(1);

    const existingCutoffs = await db
      .select()
      .from(seasonalLeaderboardCutoffs)
      .where(
        and(
          eq(seasonalLeaderboardCutoffs.artistId, bucket.artistId),
          eq(seasonalLeaderboardCutoffs.season, bucket.season),
        ),
      );
    const thisSeasonExisting = existingCutoffs[0];

    // Preserve closed historical seasons that aren't wallet-tracked in D1
    if (!walletExists && thisSeasonExisting) {
      continue;
    }

    // 1. Upsert live per-wallet deltas
    const walletStmts: D1PreparedStatement[] = [];
    for (const wd of bucket.walletDeltas.values()) {
      walletStmts.push(
        upsertWalletStmt.bind(
          bucket.artistId,
          bucket.season,
          wd.memberId,
          wd.wallet,
          wd.objDelta,
          wd.grdDelta,
          now,
        ),
      );
    }
    // An excluded token must not look credited just because another card
    // in this batch belongs to its season. Both Unit credits share a marker.
    const ids = bucket.creditedTokens;
    const alreadyApplied = ids.every((id) => options.walletsApplied.has(id));
    if (!alreadyApplied && ids.some((id) => options.walletsApplied.has(id)))
      throw new Error("Partial seasonal wallet commit");
    if (alreadyApplied) walletStmts.length = 0;
    else
      walletStmts.push(
        rawD1
          .prepare(
            `UPDATE live_mint_events SET wallet_applied = ${options.reverseCredits ? 0 : 1} WHERE token_id IN (SELECT value FROM json_each(?))`,
          )
          .bind(JSON.stringify(ids)),
      );

    // 2. Determine chronological season_order
    let seasonOrder = thisSeasonExisting?.seasonOrder ?? 0;
    if (seasonOrder <= 0) {
      const distinctSeasons = new Map<
        string,
        { season: string; firstMintAt: string }
      >();
      const seasons = await db
        .select({
          season: seasonalLeaderboardCutoffs.season,
          seasonStartAt: seasonalLeaderboardCutoffs.seasonStartAt,
        })
        .from(seasonalLeaderboardCutoffs)
        .where(eq(seasonalLeaderboardCutoffs.artistId, bucket.artistId));
      for (const r of seasons) {
        if (!distinctSeasons.has(r.season)) {
          distinctSeasons.set(r.season, {
            season: r.season,
            firstMintAt: r.seasonStartAt,
          });
        }
      }
      distinctSeasons.set(bucket.season, {
        season: bucket.season,
        firstMintAt: bucket.minTs,
      });
      const sorted = Array.from(distinctSeasons.values()).sort((a, b) =>
        getSeasonSortKey(a.season, a.firstMintAt).localeCompare(
          getSeasonSortKey(b.season, b.firstMintAt),
        ),
      );
      const foundIdx = sorted.findIndex((s) => s.season === bucket.season);
      seasonOrder = foundIdx >= 0 ? foundIdx + 1 : sorted.length;
    }

    const seasonStartAt =
      thisSeasonExisting && thisSeasonExisting.seasonStartAt < bucket.minTs
        ? thisSeasonExisting.seasonStartAt
        : bucket.minTs;
    const seasonEndAt =
      thisSeasonExisting && thisSeasonExisting.seasonEndAt > bucket.maxTs
        ? thisSeasonExisting.seasonEndAt
        : bucket.maxTs;

    const { rows: computedRows, stats } = await projectSeason(
      rawD1,
      bucket.artistId,
      bucket.season,
      allMembers.filter((m) => m.artistId === bucket.artistId).map((m) => m.id),
      existingCutoffs,
      [...bucket.walletDeltas.values()],
      alreadyApplied,
    );
    seasonalWalletRowsRead += stats.rowsRead;
    if (!computedRows.length && !options.reverseCredits)
      throw new Error("Missing seasonal wallet projections");
    if (options.reverseCredits) {
      for (const d of bucket.walletDeltas.values()) {
        walletStmts.push(
          rawD1
            .prepare(
              `DELETE FROM seasonal_wallet_leaderboard
          WHERE artist_id=? AND season=? AND member_id=? AND wallet=? AND objekt_count=0 AND grid_count=0`,
            )
            .bind(bucket.artistId, bucket.season, d.memberId, d.wallet),
        );
      }
      walletStmts.push(
        rawD1
          .prepare(
            `DELETE FROM seasonal_leaderboard_cutoffs WHERE artist_id=? AND season=?
        AND member_id NOT IN (SELECT value FROM json_each(?))`,
          )
          .bind(
            bucket.artistId,
            bucket.season,
            JSON.stringify(computedRows.map((r) => r.memberId)),
          ),
      );
    }

    const objCutoffRanks = assignCompetitionRanks(
      computedRows,
      (r) => r.objektTop10,
    );
    const objBuyersRanks = assignCompetitionRanks(
      computedRows,
      (r) => r.objektUniqueCollectors,
    );
    const grdCutoffRanks = assignCompetitionRanks(
      computedRows,
      (r) => r.gridTop10,
    );

    const upsertCutoff = rawD1.prepare(
      `INSERT INTO seasonal_leaderboard_cutoffs
          (artist_id, season, season_order, member_id, season_start_at, season_end_at, objekt_top1, objekt_top3, objekt_top10, objekt_top25, objekt_top50, objekt_top10_sum, objekt_total_eligible, objekt_unique_collectors, objekt_top10_share_pct, objekt_top10_est_usd, objekt_cutoff_rank, objekt_buyers_rank, grid_top1, grid_top3, grid_top10, grid_top25, grid_top50, grid_total_completed, grid_unique_gridders, grid_top10_share_pct, grid_cutoff_rank, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(artist_id, season, member_id) DO UPDATE SET
           season_order = excluded.season_order,
           season_start_at = MIN(seasonal_leaderboard_cutoffs.season_start_at, excluded.season_start_at),
           season_end_at = MAX(seasonal_leaderboard_cutoffs.season_end_at, excluded.season_end_at),
           objekt_top1 = excluded.objekt_top1,
           objekt_top3 = excluded.objekt_top3,
           objekt_top10 = excluded.objekt_top10,
           objekt_top25 = excluded.objekt_top25,
           objekt_top50 = excluded.objekt_top50,
           objekt_top10_sum = excluded.objekt_top10_sum,
           objekt_total_eligible = excluded.objekt_total_eligible,
           objekt_unique_collectors = excluded.objekt_unique_collectors,
           objekt_top10_share_pct = excluded.objekt_top10_share_pct,
           objekt_top10_est_usd = excluded.objekt_top10_est_usd,
           objekt_cutoff_rank = excluded.objekt_cutoff_rank,
           objekt_buyers_rank = excluded.objekt_buyers_rank,
           grid_top1 = excluded.grid_top1,
           grid_top3 = excluded.grid_top3,
           grid_top10 = excluded.grid_top10,
           grid_top25 = excluded.grid_top25,
           grid_top50 = excluded.grid_top50,
           grid_total_completed = excluded.grid_total_completed,
           grid_unique_gridders = excluded.grid_unique_gridders,
           grid_top10_share_pct = excluded.grid_top10_share_pct,
           grid_cutoff_rank = excluded.grid_cutoff_rank,
           updated_at = excluded.updated_at`,
    );

    const cutoffStmts = computedRows.map((r) =>
      upsertCutoff.bind(
        bucket.artistId,
        bucket.season,
        seasonOrder,
        r.memberId,
        seasonStartAt,
        seasonEndAt,
        r.objektTop1,
        r.objektTop3,
        r.objektTop10,
        r.objektTop25,
        r.objektTop50,
        r.objektTop10Sum,
        r.objektTotalEligible,
        r.objektUniqueCollectors,
        r.objektTop10SharePct,
        r.objektTop10EstUsd,
        objCutoffRanks.get(r.memberId) ?? 1,
        objBuyersRanks.get(r.memberId) ?? 1,
        r.gridTop1,
        r.gridTop3,
        r.gridTop10,
        r.gridTop25,
        r.gridTop50,
        r.gridTotalCompleted,
        r.gridUniqueGridders,
        r.gridTop10SharePct,
        grdCutoffRanks.get(r.memberId) ?? 1,
        now,
      ),
    );

    if (options.reverseCredits && computedRows.length) {
      // Run after the marker changes in this transaction. A withdrawn
      // release might have been the sole source of either endpoint.
      cutoffStmts.push(
        rawD1
          .prepare(
            `WITH bounds AS (
        SELECT start_at lo,end_at hi FROM release_season_bounds WHERE artist_id=? AND season=?
        UNION ALL
        SELECT min(e.minted_at),max(e.minted_at) FROM collections c CROSS JOIN live_mint_events e
          WHERE c.artist_id=? AND c.season=? AND e.collection_slug=c.slug AND e.wallet_applied=1
      ) UPDATE seasonal_leaderboard_cutoffs SET season_start_at=(SELECT min(lo) FROM bounds),
        season_end_at=(SELECT max(hi) FROM bounds) WHERE artist_id=? AND season=?`,
          )
          .bind(
            bucket.artistId,
            bucket.season,
            bucket.artistId,
            bucket.season,
            bucket.artistId,
            bucket.season,
          ),
      );
    }

    // Read under the exclusive Base lease, then fence all three changes
    // together. No committed wallet credit can get ahead of its totals.
    await rawD1.batch([
      leaseFence(rawD1, options.owner),
      ...walletStmts,
      ...cutoffStmts,
    ]);
    leaderboardSeasonsUpdated++;
  }

  return {
    leaderboardSeasonsUpdated,
    seasonalUnresolved,
    seasonalWalletRowsRead,
  };
}
