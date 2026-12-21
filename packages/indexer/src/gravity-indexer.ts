import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { loadCurationData } from "@objekt-stats/db/curation-loader";
import {
  APOLLO_BASE_URL,
  GRAVITY_CONTRACTS,
  GRAVITY_TOPICS,
  computePollAnalytics,
  decodeAbstractRevealCalldata,
  decodeAbstractVotedLog,
  decodePolygonRevealCalldata,
  decodePolygonVotedLog,
  decodeVotesPerCandidatesResult,
  encodeVotesPerCandidatesCall,
  getComoTokenId,
  getArtistIdFromComoTokenId,
  matchCandidateMembers,
  parseApolloGravityDetailHtml,
  parseApolloGravityListHtml,
  resolveOnChainPollId,
  type CandidateDescriptorInput,
  type GravityArtistId,
  type GravityChain,
  type GravityMemberRef,
  type ParsedApolloGravityDetail,
  type ParsedApolloOfficialVoteResult,
  type ParsedApolloPoll,
  type ParsedApolloPollChoice,
  type RawGravityVoteInput,
} from "@objekt-stats/stats";
import {
  ABSTRACT_START_BLOCK,
  BASE_START_BLOCK,
  DEFAULT_ENDPOINTS,
  POLYGON_END_BLOCK,
} from "./constants.js";

const APOLLO_HEADERS = {
  "user-agent": "objekt-stats/1.0 (+https://objektstats.com)",
  accept: "text/html,application/xhtml+xml,application/json",
};

interface RpcLog {
  removed?: boolean;
  address?: string;
  blockNumber: string;
  transactionHash: string;
  logIndex: string;
  topics: string[];
  data: string;
  blockTimestamp?: string;
}

class RpcRangeTooLargeError extends Error {
  suggestedEnd?: number;
  constructor(message: string, suggestedEnd?: number) {
    super(message);
    this.name = "RpcRangeTooLargeError";
    this.suggestedEnd = suggestedEnd;
  }
}

function padUint256Topic(n: number): string {
  return "0x" + BigInt(n).toString(16).padStart(64, "0");
}

function sqlStr(val: string | null | undefined): string {
  if (val === null || val === undefined) return "NULL";
  return `'${val.replace(/'/g, "''")}'`;
}

function sqlNum(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "NULL";
  return String(val);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function isRangeError(code: number | undefined, msg: string, data?: unknown): boolean {
  const combined = `${msg} ${typeof data === "string" ? data : JSON.stringify(data ?? "")}`.toLowerCase();
  return (
    combined.includes("more than") ||
    combined.includes("too large") ||
    combined.includes("exceed") ||
    combined.includes("max results") ||
    combined.includes("log response size") ||
    combined.includes("range is too wide") ||
    (code === -32602 && combined.includes("block range"))
  );
}

async function jsonRpc<T>(
  rpcUrl: string,
  method: string,
  params: unknown[],
  maxAttempts = 10,
): Promise<T> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let res: Response;
    try {
      res = await fetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
        signal: AbortSignal.timeout(25_000),
      });
    } catch (err) {
      if (attempt === maxAttempts) throw err;
      await new Promise((r) => setTimeout(r, Math.min(12_000, 600 * attempt)));
      continue;
    }

    if (res.status === 429 || res.status === 529 || res.status >= 500) {
      if (attempt === maxAttempts) {
        throw new Error(`RPC HTTP ${res.status} on ${method}`);
      }
      await new Promise((r) =>
        setTimeout(r, Math.min(15_000, 600 * Math.pow(1.6, Math.min(attempt, 6)))),
      );
      continue;
    }
    if (!res.ok) {
      throw new Error(`RPC HTTP ${res.status} on ${method}: ${await res.text().catch(() => "")}`);
    }

    const json = (await res.json()) as {
      result?: T;
      error?: { code?: number; message?: string; data?: unknown };
    };
    if (json.error) {
      const code = json.error.code;
      const msg = json.error.message ?? "RPC error";
      if (isRangeError(code, msg, json.error.data)) {
        const raw = `${msg} ${typeof json.error.data === "string" ? json.error.data : ""}`;
        const m = /\[\s*0x([0-9a-f]+)\s*,\s*0x([0-9a-f]+)\s*\]/i.exec(raw);
        const suggestedEnd = m ? Number(BigInt("0x" + m[2]!)) : undefined;
        throw new RpcRangeTooLargeError(raw, suggestedEnd);
      }
      if (
        attempt < maxAttempts &&
        (code === -32005 || code === 429 || msg.toLowerCase().includes("rate") || msg.toLowerCase().includes("timeout"))
      ) {
        await new Promise((r) =>
          setTimeout(r, Math.min(15_000, 700 * Math.pow(1.6, Math.min(attempt, 6)))),
        );
        continue;
      }
      throw new Error(`RPC ${method} error ${code}: ${msg}`);
    }
    return json.result as T;
  }
  throw new Error(`RPC ${method} exhausted retries`);
}

async function fetchLogsRecursive(
  rpcUrl: string,
  address: string,
  topics: Array<string | null>,
  fromBlock: number,
  toBlock: number,
): Promise<RpcLog[]> {
  if (fromBlock > toBlock) return [];
  try {
    return await jsonRpc<RpcLog[]>(rpcUrl, "eth_getLogs", [
      {
        address,
        topics,
        fromBlock: "0x" + fromBlock.toString(16),
        toBlock: "0x" + toBlock.toString(16),
      },
    ]);
  } catch (err) {
    if (err instanceof RpcRangeTooLargeError) {
      const span = toBlock - fromBlock + 1;
      if (span <= 1) throw err;
      const splitPoint =
        err.suggestedEnd !== undefined &&
        err.suggestedEnd >= fromBlock &&
        err.suggestedEnd < toBlock
          ? err.suggestedEnd
          : Math.floor((fromBlock + toBlock) / 2);
      const left = await fetchLogsRecursive(rpcUrl, address, topics, fromBlock, splitPoint);
      const right = await fetchLogsRecursive(rpcUrl, address, topics, splitPoint + 1, toBlock);
      for (const item of right) left.push(item);
      return left;
    }
    throw err;
  }
}

const batchRpcSupportCache = new Map<string, boolean>();

async function fetchTxInputsBatch(
  rpcUrl: string,
  txHashes: string[],
): Promise<Map<string, string>> {
  const unique = Array.from(new Set(txHashes.map((h) => h.toLowerCase())));
  const out = new Map<string, string>();
  if (unique.length === 0) return out;

  const batchSupported = batchRpcSupportCache.get(rpcUrl);

  if (batchSupported !== false) {
    const batchSize = 25;
    let firstBatchFailed = false;
    for (let i = 0; i < unique.length; i += batchSize) {
      const slice = unique.slice(i, i + batchSize);
      const payload = slice.map((h, idx) => ({
        jsonrpc: "2.0",
        method: "eth_getTransactionByHash",
        params: [h],
        id: idx + 1,
      }));

      let ok = false;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const res = await fetch(rpcUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(20_000),
          });
          if (res.ok) {
            const results = (await res.json()) as Array<{
              id: number;
              result?: { hash?: string; input?: string } | null;
            }>;
            if (Array.isArray(results) && results.some((r) => r.result?.input)) {
              for (const item of results) {
                const hash = slice[item.id - 1];
                if (hash && item.result?.input && (!item.result.hash || item.result.hash.toLowerCase() === hash.toLowerCase())) {
                  out.set(hash, item.result.input);
                }
              }
              batchRpcSupportCache.set(rpcUrl, true);
              ok = true;
              break;
            }
          }
          if (res.status === 400 || res.status === 403 || res.status === 405) {
            // Provider explicitly rejects JSON-RPC batch arrays
            batchRpcSupportCache.set(rpcUrl, false);
            firstBatchFailed = true;
            break;
          }
        } catch {
          // retry once
        }
        await new Promise((r) => setTimeout(r, 300 * attempt));
      }
      if (!ok) {
        if (i === 0) {
          batchRpcSupportCache.set(rpcUrl, false);
          firstBatchFailed = true;
        }
        break;
      }
    }
    if (!firstBatchFailed && out.size === unique.length) {
      return out;
    }
  }

  // High-throughput parallel single RPC calls for providers without batch array support
  const remaining = unique.filter((h) => !out.has(h));
  let idx = 0;
  const concurrency = 10;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, remaining.length) }, async () => {
      while (idx < remaining.length) {
        const hash = remaining[idx++]!;
        const tx = await jsonRpc<{ input?: string; hash?: string } | null>(
          rpcUrl,
          "eth_getTransactionByHash",
          [hash],
        );
        if (tx?.input && (!tx.hash || tx.hash.toLowerCase() === hash.toLowerCase())) out.set(hash, tx.input);
      }
    }),
  );

  return out;
}

async function fetchBlockTimestampMap(
  rpcUrl: string,
  blockNumbers: number[],
  cache: Map<number, string>,
): Promise<void> {
  const missing = Array.from(new Set(blockNumbers.filter((b) => !cache.has(b)))).sort(
    (a, b) => a - b,
  );
  if (missing.length === 0) return;

  // If many distinct blocks lack native blockTimestamp, anchor-sample & linearly interpolate
  const targets =
    missing.length <= 40
      ? missing
      : Array.from(
          new Set([
            missing[0]!,
            missing[missing.length - 1]!,
            ...missing.filter((_, idx) => idx % Math.max(1, Math.floor(missing.length / 16)) === 0),
          ]),
        ).sort((a, b) => a - b);

  for (let i = 0; i < targets.length; i += 25) {
    const slice = targets.slice(i, i + 25);
    const payload = slice.map((bn, idx) => ({
      jsonrpc: "2.0",
      method: "eth_getBlockByNumber",
      params: ["0x" + bn.toString(16), false],
      id: idx + 1,
    }));
    try {
      const res = await fetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20_000),
      });
      if (res.ok) {
        const items = (await res.json()) as Array<{
          id: number;
          result?: { timestamp?: string };
        }>;
        if (Array.isArray(items)) {
          for (const it of items) {
            const bn = slice[it.id - 1];
            if (bn !== undefined && it.result?.timestamp) {
              cache.set(bn, new Date(Number(BigInt(it.result.timestamp)) * 1000).toISOString());
            }
          }
          continue;
        }
      }
    } catch {
      // Fallback single calls
    }
    for (const bn of slice) {
      if (cache.has(bn)) continue;
      const blk = await jsonRpc<{ timestamp: string }>(rpcUrl, "eth_getBlockByNumber", [
        "0x" + bn.toString(16),
        false,
      ]);
      cache.set(bn, new Date(Number(BigInt(blk.timestamp)) * 1000).toISOString());
    }
  }

  // Linearly interpolate any remaining non-anchor blocks
  const anchors = targets.filter((b) => cache.has(b));
  if (anchors.length === 0) return;
  let aIdx = 0;
  for (const bn of missing) {
    if (cache.has(bn)) continue;
    while (aIdx + 1 < anchors.length - 1 && anchors[aIdx + 1]! < bn) aIdx++;
    const b0 = anchors[aIdx]!;
    const b1 = anchors[Math.min(aIdx + 1, anchors.length - 1)]!;
    const t0 = Date.parse(cache.get(b0)!);
    const t1 = Date.parse(cache.get(b1)!);
    const ratio = b1 > b0 ? (bn - b0) / (b1 - b0) : 0;
    cache.set(bn, new Date(Math.round(t0 + ratio * (t1 - t0))).toISOString());
  }
}

// ---------------------------------------------------------------------------
// Local Resumable SQLite Store (`data/raw/gravity.sqlite`)
// ---------------------------------------------------------------------------

export class GravityIndexerStore {
  readonly db: DatabaseSync;

  constructor(dbPath: string) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA temp_store = MEMORY;");
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS gravity_kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS raw_gravity_probes (
        cosmo_id INTEGER PRIMARY KEY,
        status TEXT NOT NULL,
        probed_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS raw_gravities (
        cosmo_id INTEGER PRIMARY KEY,
        artist_id TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        banner_image_url TEXT,
        gravity_type TEXT NOT NULL,
        poll_type TEXT NOT NULL,
        chain TEXT NOT NULL,
        start_at TEXT NOT NULL,
        end_at TEXT NOT NULL,
        fetched_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS raw_polls (
        cosmo_poll_id INTEGER PRIMARY KEY,
        gravity_id INTEGER NOT NULL,
        artist_id TEXT NOT NULL,
        chain TEXT NOT NULL,
        como_token_id INTEGER NOT NULL,
        on_chain_poll_id INTEGER NOT NULL,
        index_in_gravity INTEGER NOT NULL,
        title TEXT NOT NULL,
        poll_type TEXT NOT NULL,
        image_url TEXT,
        start_at TEXT NOT NULL,
        end_at TEXT NOT NULL,
        reveal_at TEXT,
        finalized INTEGER NOT NULL DEFAULT 0,
        official_total_como INTEGER,
        official_results_json TEXT,
        choices_json TEXT,
        votes_synced_at TEXT,
        finalized_block INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_rp_chain_poll
        ON raw_polls (chain, como_token_id, on_chain_poll_id);

      CREATE TABLE IF NOT EXISTS raw_votes (
        chain TEXT NOT NULL,
        como_token_id INTEGER NOT NULL,
        on_chain_poll_id INTEGER NOT NULL,
        vote_position INTEGER NOT NULL,
        tx_hash TEXT NOT NULL,
        log_index INTEGER NOT NULL,
        block_number INTEGER NOT NULL,
        voted_at TEXT NOT NULL,
        voter TEXT NOT NULL,
        como_amount INTEGER NOT NULL,
        candidate_id INTEGER,
        PRIMARY KEY (chain, como_token_id, on_chain_poll_id, vote_position)
      );

      CREATE INDEX IF NOT EXISTS idx_rv_voter ON raw_votes (voter);

      CREATE TABLE IF NOT EXISTS raw_nicknames (
        wallet TEXT PRIMARY KEY,
        nickname TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  getKv(key: string): string | null {
    const row = this.db
      .prepare("SELECT value FROM gravity_kv WHERE key = ?")
      .get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setKv(key: string, value: string): void {
    this.db
      .prepare("INSERT OR REPLACE INTO gravity_kv (key, value) VALUES (?, ?)")
      .run(key, value);
  }

  upsertGravityDetail(detail: ParsedApolloGravityDetail, nowIso: string): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          `INSERT INTO raw_gravity_probes (cosmo_id, status, probed_at)
           VALUES (?, ?, ?)
           ON CONFLICT(cosmo_id) DO UPDATE SET status = excluded.status, probed_at = excluded.probed_at`,
        )
        .run(detail.cosmoId, detail.artistId, nowIso);

      this.db
        .prepare(
          `INSERT INTO raw_gravities
             (cosmo_id, artist_id, title, description, banner_image_url, gravity_type, poll_type, chain, start_at, end_at, fetched_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(cosmo_id) DO UPDATE SET
             artist_id = excluded.artist_id,
             title = excluded.title,
             description = excluded.description,
             banner_image_url = excluded.banner_image_url,
             gravity_type = excluded.gravity_type,
             poll_type = excluded.poll_type,
             chain = excluded.chain,
             start_at = excluded.start_at,
             end_at = excluded.end_at,
             fetched_at = excluded.fetched_at`,
        )
        .run(
          detail.cosmoId,
          detail.artistId,
          detail.title,
          detail.description,
          detail.bannerImageUrl,
          detail.gravityType,
          detail.pollType,
          detail.chain,
          detail.startAt,
          detail.endAt,
          nowIso,
        );

      const pollStmt = this.db.prepare(
        `INSERT INTO raw_polls
           (cosmo_poll_id, gravity_id, artist_id, chain, como_token_id, on_chain_poll_id, index_in_gravity, title, poll_type, image_url, start_at, end_at, reveal_at, finalized, official_total_como, official_results_json, choices_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(cosmo_poll_id) DO UPDATE SET
           gravity_id = excluded.gravity_id,
           artist_id = excluded.artist_id,
           chain = excluded.chain,
           como_token_id = excluded.como_token_id,
           on_chain_poll_id = CASE
             WHEN excluded.choices_json IS NOT NULL AND excluded.choices_json != '[]' THEN excluded.on_chain_poll_id
             WHEN raw_polls.choices_json IS NOT NULL AND raw_polls.choices_json != '[]' THEN raw_polls.on_chain_poll_id
             ELSE excluded.on_chain_poll_id
           END,
           index_in_gravity = CASE
             WHEN excluded.choices_json IS NOT NULL AND excluded.choices_json != '[]' THEN excluded.index_in_gravity
             WHEN raw_polls.choices_json IS NOT NULL AND raw_polls.choices_json != '[]' THEN raw_polls.index_in_gravity
             ELSE excluded.index_in_gravity
           END,
           title = excluded.title,
           poll_type = excluded.poll_type,
           image_url = COALESCE(excluded.image_url, raw_polls.image_url),
           start_at = excluded.start_at,
           end_at = excluded.end_at,
           reveal_at = COALESCE(excluded.reveal_at, raw_polls.reveal_at),
           finalized = excluded.finalized,
           official_total_como = COALESCE(excluded.official_total_como, raw_polls.official_total_como),
           official_results_json = CASE
             WHEN excluded.official_results_json IS NOT NULL AND excluded.official_results_json != '[]'
               THEN excluded.official_results_json
             ELSE raw_polls.official_results_json
           END,
           choices_json = CASE
             WHEN excluded.choices_json IS NOT NULL AND excluded.choices_json != '[]'
               THEN excluded.choices_json
             ELSE raw_polls.choices_json
           END`,
      );

      const tokenId = getComoTokenId(detail.artistId);
      for (const p of detail.polls) {
        const onChainPollId = resolveOnChainPollId({
          chain: detail.chain,
          gravityCosmoId: detail.cosmoId,
          pollCosmoId: p.cosmoPollId,
          pollIdOnChain: p.pollIdOnChain,
        });
        pollStmt.run(
          p.cosmoPollId,
          detail.cosmoId,
          detail.artistId,
          detail.chain,
          tokenId,
          onChainPollId,
          p.indexInGravity,
          p.title,
          p.pollType,
          p.imageUrl,
          p.startAt,
          p.endAt,
          p.revealAt,
          p.finalized ? 1 : 0,
          p.officialTotalComo,
          JSON.stringify(p.officialResults),
          p.choices.length > 0 ? JSON.stringify(p.choices) : null,
        );
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  upsertPollVotes(
    chain: GravityChain,
    comoTokenId: number,
    onChainPollId: number,
    cosmoPollId: number,
    votes: Array<{
      votePosition: number;
      txHash: string;
      logIndex: number;
      blockNumber: number;
      votedAt: string;
      voter: string;
      comoAmount: number;
      candidateId: number | null;
    }>,
    finalizedBlock: number | null,
    markSynced: boolean,
  ): void {
    this.db.exec("SAVEPOINT replace_poll_votes");
    try {
      this.db
        .prepare(
          "DELETE FROM raw_votes WHERE chain = ? AND como_token_id = ? AND on_chain_poll_id = ?",
        )
        .run(chain, comoTokenId, onChainPollId);

      const ins = this.db.prepare(
        `INSERT INTO raw_votes
           (chain, como_token_id, on_chain_poll_id, vote_position, tx_hash, log_index, block_number, voted_at, voter, como_amount, candidate_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const v of votes) {
        ins.run(
          chain,
          comoTokenId,
          onChainPollId,
          v.votePosition,
          v.txHash.toLowerCase(),
          v.logIndex,
          v.blockNumber,
          v.votedAt,
          v.voter.toLowerCase(),
          v.comoAmount,
          v.candidateId,
        );
      }

      if (markSynced || finalizedBlock !== null) {
        this.db
          .prepare(
            `UPDATE raw_polls
             SET votes_synced_at = CASE WHEN ? = 1 THEN ? ELSE votes_synced_at END,
                 finalized_block = COALESCE(?, finalized_block)
             WHERE cosmo_poll_id = ?`,
          )
          .run(
            markSynced ? 1 : 0,
            new Date().toISOString(),
            finalizedBlock,
            cosmoPollId,
          );
      }

      this.db.exec("RELEASE replace_poll_votes");
    } catch (err) {
      this.db.exec("ROLLBACK TO replace_poll_votes; RELEASE replace_poll_votes");
      throw err;
    }
  }

  upsertNicknames(entries: Array<{ wallet: string; nickname: string }>): void {
    if (entries.length === 0) return;
    const now = new Date().toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const stmt = this.db.prepare(
        `INSERT INTO raw_nicknames (wallet, nickname, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(wallet) DO UPDATE SET nickname = excluded.nickname, updated_at = excluded.updated_at`,
      );
      for (const e of entries) {
        if (!e.wallet || !e.nickname) continue;
        stmt.run(e.wallet.toLowerCase(), e.nickname.trim(), now);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }
}

// ---------------------------------------------------------------------------
// Stage A: Sync Complete Gravity Catalog Metadata from Apollo
// ---------------------------------------------------------------------------

async function fetchApolloHtml(url: string): Promise<string | null> {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(url, {
        headers: APOLLO_HEADERS,
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 404) return null;
      if (res.ok) return await res.text();
      if (res.status === 429 || res.status >= 500) {
        await new Promise((r) => setTimeout(r, 800 * attempt));
        continue;
      }
      return null;
    } catch {
      if (attempt < 4) await new Promise((r) => setTimeout(r, 600 * attempt));
    }
  }
  return null;
}

export async function syncGravityMetadata(
  store: GravityIndexerStore,
  options: {
    concurrency?: number;
    maxIdOverride?: number;
    forceRefreshActive?: boolean;
    fetchNicknames?: boolean;
  } = {},
): Promise<{
  gravitiesFound: number;
  pollsFound: number;
  nicknamesAdded: number;
}> {
  const concurrency = options.concurrency ?? 5;
  const fetchNicknames = options.fetchNicknames ?? true;

  // 1. Fetch Apollo /gravity list to detect latest Gravity cosmoId
  const listHtml = await fetchApolloHtml(`${APOLLO_BASE_URL}/gravity`);
  let maxId = options.maxIdOverride ?? 260;
  const knownArtistById = new Map<number, GravityArtistId>();

  if (listHtml) {
    // Capture max cosmoId across all artists (including idntt) from SSR links
    for (const m of listHtml.matchAll(/\/gravity\/(tripleS|artms|idntt)\/(\d+)/g)) {
      const id = Number(m[2]);
      if (id > maxId) maxId = id;
      const lower = m[1]!.toLowerCase();
      if (lower === "triples") knownArtistById.set(id, "triples");
      else if (lower === "artms") knownArtistById.set(id, "artms");
    }
    const listItems = parseApolloGravityListHtml(listHtml);
    for (const item of listItems) {
      if (item.cosmoId > maxId) maxId = item.cosmoId;
      knownArtistById.set(item.cosmoId, item.artistId);
    }
  }

  // Check existing probed IDs so we don't re-probe historical idntt / non-existent IDs
  const existingProbes = new Map<number, string>();
  const probeRows = store.db
    .prepare("SELECT cosmo_id, status FROM raw_gravity_probes")
    .all() as Array<{ cosmo_id: number; status: string }>;
  for (const r of probeRows) existingProbes.set(r.cosmo_id, r.status);

  // Also identify any active/recent or unfinalized gravities to refresh
  const activeRefreshCutoff = new Date(Date.now() - 72 * 3600_000).toISOString();
  const activeGravityIds = new Set<number>();
  const activeRows = store.db
    .prepare(
      `SELECT DISTINCT g.cosmo_id
       FROM raw_gravities g
       LEFT JOIN raw_polls p ON p.gravity_id = g.cosmo_id
       WHERE g.end_at >= ? OR p.finalized = 0 OR p.choices_json IS NULL`,
    )
    .all(activeRefreshCutoff) as Array<{ cosmo_id: number }>;
  for (const r of activeRows) activeGravityIds.add(r.cosmo_id);

  const idsToProbe: number[] = [];
  for (let id = 1; id <= maxId; id++) {
    const prev = existingProbes.get(id);
    if (!prev) {
      idsToProbe.push(id);
    } else if (
      (prev === "triples" || prev === "artms") &&
      (options.forceRefreshActive || activeGravityIds.has(id))
    ) {
      idsToProbe.push(id);
    }
  }

  console.log(
    `[gravity-meta] Scanning ${idsToProbe.length} gravity IDs (1..${maxId}, already cached=${existingProbes.size})...`,
  );

  let idx = 0;
  let foundCount = 0;
  const nowIso = new Date().toISOString();

  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (idx < idsToProbe.length) {
        const id = idsToProbe[idx++]!;
        const knownArtist =
          knownArtistById.get(id) ??
          (existingProbes.get(id) === "triples"
            ? "triples"
            : existingProbes.get(id) === "artms"
              ? "artms"
              : undefined);

        const candidatesToTry: Array<{ slug: "tripleS" | "artms"; artist: GravityArtistId }> =
          knownArtist === "artms"
            ? [{ slug: "artms", artist: "artms" }]
            : knownArtist === "triples"
              ? [{ slug: "tripleS", artist: "triples" }]
              : [
                  { slug: "tripleS", artist: "triples" },
                  { slug: "artms", artist: "artms" },
                ];

        let parsed: ParsedApolloGravityDetail | null = null;
        for (const attempt of candidatesToTry) {
          const html = await fetchApolloHtml(
            `${APOLLO_BASE_URL}/gravity/${attempt.slug}/${id}`,
          );
          if (!html) continue;
          const detail = parseApolloGravityDetailHtml(html, id);
          if (detail && detail.artistId === attempt.artist) {
            parsed = detail;
            break;
          }
        }

        if (parsed) {
          store.upsertGravityDetail(parsed, nowIso);
          if (parsed.nicknames && parsed.nicknames.length > 0) {
            store.upsertNicknames(parsed.nicknames);
          }
          foundCount++;
          // If this Gravity has multiple polls, fetch missing poll choices (?poll={pollId})
          const artistSlug = parsed.artistId === "artms" ? "artms" : "tripleS";
          for (const p of parsed.polls) {
            if (p.choices.length > 0) continue;
            const subHtml = await fetchApolloHtml(
              `${APOLLO_BASE_URL}/gravity/${artistSlug}/${id}?poll=${p.cosmoPollId}`,
            );
            if (!subHtml) continue;
            const subDetail = parseApolloGravityDetailHtml(subHtml, id);
            if (subDetail) {
              store.upsertGravityDetail(subDetail, nowIso);
            }
          }
        } else {
          store.db
            .prepare(
              `INSERT OR REPLACE INTO raw_gravity_probes (cosmo_id, status, probed_at)
               VALUES (?, 'other', ?)`,
            )
            .run(id, nowIso);
        }

        if (idx % 25 === 0 || idx === idsToProbe.length) {
          console.log(`  [gravity-meta] probed ${idx}/${idsToProbe.length} (matched=${foundCount})`);
        }
      }
    }),
  );

  // Also backfill any individual poll missing `choices_json`
  const missingChoicePolls = store.db
    .prepare(
      `SELECT cosmo_poll_id, gravity_id, artist_id
       FROM raw_polls
       WHERE choices_json IS NULL OR choices_json = '[]'`,
    )
    .all() as Array<{ cosmo_poll_id: number; gravity_id: number; artist_id: string }>;

  if (missingChoicePolls.length > 0) {
    console.log(
      `[gravity-meta] Fetching choices for ${missingChoicePolls.length} multi-day polls...`,
    );
    let mIdx = 0;
    await Promise.all(
      Array.from({ length: concurrency }, async () => {
        while (mIdx < missingChoicePolls.length) {
          const row = missingChoicePolls[mIdx++]!;
          const artistSlug = row.artist_id === "artms" ? "artms" : "tripleS";
          const html = await fetchApolloHtml(
            `${APOLLO_BASE_URL}/gravity/${artistSlug}/${row.gravity_id}?poll=${row.cosmo_poll_id}`,
          );
          if (!html) continue;
          const detail = parseApolloGravityDetailHtml(html, row.gravity_id);
          if (detail) store.upsertGravityDetail(detail, nowIso);
        }
      }),
    );
  }

  // Optional polite nickname enrichment from Apollo's cached `/api/gravity/{pollId}/aggregated`
  let nicknamesAdded = 0;
  if (fetchNicknames) {
    const allPollIds = (
      store.db
        .prepare("SELECT cosmo_poll_id FROM raw_polls ORDER BY cosmo_poll_id DESC")
        .all() as Array<{ cosmo_poll_id: number }>
    ).map((r) => r.cosmo_poll_id);

    const fetchedSet = new Set<number>(
      JSON.parse(store.getKv("nicknames_fetched_polls") ?? "[]") as number[],
    );
    const pendingNickPolls = allPollIds.filter((id) => !fetchedSet.has(id));

    if (pendingNickPolls.length > 0) {
      console.log(
        `[gravity-meta] Harvesting top-voter COSMO nicknames from ${pendingNickPolls.length} polls...`,
      );
      let nIdx = 0;
      const nickBuffer: Array<{ wallet: string; nickname: string }> = [];

      await Promise.all(
        Array.from({ length: Math.min(4, concurrency) }, async () => {
          while (nIdx < pendingNickPolls.length) {
            const pollId = pendingNickPolls[nIdx++]!;
            try {
              const res = await fetch(
                `${APOLLO_BASE_URL}/api/gravity/${pollId}/aggregated`,
                {
                  headers: APOLLO_HEADERS,
                  signal: AbortSignal.timeout(12_000),
                },
              );
              if (res.ok) {
                const json = (await res.json()) as {
                  topUsers?: Array<{ address?: string; nickname?: string | null }>;
                  topVotes?: Array<{ voter?: string; username?: string | null }>;
                };
                for (const u of json.topUsers ?? []) {
                  if (u.address && u.nickname) {
                    nickBuffer.push({ wallet: u.address.toLowerCase(), nickname: u.nickname });
                  }
                }
                for (const v of json.topVotes ?? []) {
                  if (v.voter && v.username) {
                    nickBuffer.push({ wallet: v.voter.toLowerCase(), nickname: v.username });
                  }
                }
                fetchedSet.add(pollId);
              }
            } catch {
              // Non-fatal
            }
          }
        }),
      );

      if (nickBuffer.length > 0) {
        store.upsertNicknames(nickBuffer);
        nicknamesAdded = nickBuffer.length;
      }
      store.setKv("nicknames_fetched_polls", JSON.stringify(Array.from(fetchedSet)));
    }
  }

  const totalG = (
    store.db.prepare("SELECT COUNT(*) AS c FROM raw_gravities").get() as { c: number }
  ).c;
  const totalP = (
    store.db.prepare("SELECT COUNT(*) AS c FROM raw_polls").get() as { c: number }
  ).c;
  console.log(
    `[gravity-meta] Complete: ${totalG} gravities, ${totalP} polls, +${nicknamesAdded} nickname records.`,
  );
  return { gravitiesFound: totalG, pollsFound: totalP, nicknamesAdded };
}

// ---------------------------------------------------------------------------
// Stage B: Sync Abstract Mainnet Gravity Votes & Reveals Directly On-Chain
// ---------------------------------------------------------------------------

async function findAbstractBlockByTimestamp(
  rpcUrl: string,
  targetMs: number,
  headBlock: number,
  headMs: number,
): Promise<number> {
  if (targetMs >= headMs) return headBlock;
  // Abstract produces ~1 block per second since genesis (~6.36M blocks @ Apr 2025)
  const deltaSec = Math.max(0, Math.floor((headMs - targetMs) / 1000));
  let guess = Math.max(ABSTRACT_START_BLOCK, headBlock - deltaSec);
  // Refine with 2 quick block lookups
  for (let iter = 0; iter < 2; iter++) {
    const blk = await jsonRpc<{ timestamp: string }>(rpcUrl, "eth_getBlockByNumber", [
      "0x" + guess.toString(16),
      false,
    ]);
    const blkMs = Number(BigInt(blk.timestamp)) * 1000;
    const diffSec = Math.round((targetMs - blkMs) / 1000);
    if (Math.abs(diffSec) < 300) break;
    guess = Math.max(ABSTRACT_START_BLOCK, Math.min(headBlock, guess + diffSec));
  }
  return guess;
}

// A separate full Base replay. Read every event, including unknown polls.
// Stage everything before replacing a poll. A missing body or descriptor
// invalidates this generation and must never mark its range as covered.
export async function syncGravityVotesBase(
  store: GravityIndexerStore,
  options: { rpcUrl?: string; toBlock?: number } = {},
) {
  const rpc = options.rpcUrl ?? DEFAULT_ENDPOINTS.baseRpc;
  const head = Number(await jsonRpc<string>(rpc, "eth_blockNumber", [])) - 100;
  const end = options.toBlock ?? head;
  if (
    !Number.isSafeInteger(head) ||
    !Number.isSafeInteger(end) ||
    end < BASE_START_BLOCK ||
    end > head ||
    end < Number(store.getKv("base_gravity:last_block") ?? 0)
  )
    throw Error("Invalid Base Gravity range");
  const polls = new Map<
    number,
    {
      token: number;
      votes: RawGravityVoteInput[];
      reveals: Set<string>;
      final: number | null;
    }
  >();
  const seen = new Set<string>();
  for (let from = BASE_START_BLOCK; from <= end; from += 15_000) {
    const to = Math.min(from + 14_999, end);
    const logs = await fetchLogsRecursive(
      rpc,
      GRAVITY_CONTRACTS.BASE_GRAVITY,
      [],
      from,
      to,
    );
    if (!Array.isArray(logs)) throw Error("Missing Base Gravity logs");
    for (const log of logs) {
      const event = log.topics[0]?.toLowerCase(),
        block = Number(log.blockNumber);
      const hash = log.transactionHash.toLowerCase(),
        index = Number(log.logIndex);
      if (
        log.removed ||
        log.address?.toLowerCase() !== GRAVITY_CONTRACTS.BASE_GRAVITY ||
        !Number.isSafeInteger(block) ||
        block < from ||
        block > to ||
        !Number.isSafeInteger(index) ||
        !/^0x[0-9a-f]{64}$/.test(hash) ||
        seen.has(hash + ":" + index)
      )
        throw Error("Invalid Base Gravity log");
      seen.add(hash + ":" + index);
      if (
        event !== GRAVITY_TOPICS.ABSTRACT_VOTED &&
        event !== GRAVITY_TOPICS.ABSTRACT_REVEALED &&
        event !== GRAVITY_TOPICS.ABSTRACT_FINALIZED
      )
        continue;
      const token = Number(log.topics[1]),
        id = Number(log.topics[2]);
      if (!Number.isSafeInteger(token) || !Number.isSafeInteger(id))
        throw Error("Invalid Base Gravity topics");
      if (!getArtistIdFromComoTokenId(token)) continue;
      if (!polls.has(id))
        polls.set(id, { token, votes: [], reveals: new Set(), final: null });
      const p = polls.get(id)!;
      if (p.token !== token) throw Error("Conflicting Base Gravity poll");
      if (event === GRAVITY_TOPICS.ABSTRACT_FINALIZED) p.final = block;
      else if (event === GRAVITY_TOPICS.ABSTRACT_REVEALED) p.reveals.add(hash);
      else {
        const vote = decodeAbstractVotedLog(log);
        if (!vote) throw Error("Malformed Base vote");
        const stamp =
          log.blockTimestamp ??
          (
            await jsonRpc<{ timestamp: string }>(rpc, "eth_getBlockByNumber", [
              log.blockNumber,
              false,
            ])
          ).timestamp;
        p.votes.push({
          txHash: hash,
          logIndex: index,
          blockNumber: block,
          votedAt: new Date(Number(stamp) * 1000).toISOString(),
          voter: vote.voter,
          comoAmount: vote.comoAmount,
          candidateId: null,
        });
      }
    }
  }
  // A shorter response must never erase an already observed finalized
  // poll, or publish a later checkpoint with a hole in the same history.
  const prior = store.db
    .prepare(
      `SELECT on_chain_poll_id AS id, count(*) AS n FROM raw_votes
    WHERE chain='base' GROUP BY on_chain_poll_id`,
    )
    .all();
  for (const row of prior) {
    if ((polls.get(Number(row.id))?.votes.length ?? 0) < Number(row.n))
      throw Error("Base replay lost previously indexed votes");
  }
  const finalized = store.db
    .prepare(
      `SELECT cosmo_poll_id AS id FROM raw_polls
    WHERE chain='base' AND finalized_block<=?`,
    )
    .all(end);
  for (const row of finalized) {
    if (!polls.get(Number(row.id))?.final)
      throw Error("Missing prior Base finalization");
  }
  for (const [id, p] of polls) {
    const meta = store.db
      .prepare(
        `SELECT choices_json,official_total_como FROM raw_polls WHERE cosmo_poll_id=?
      AND on_chain_poll_id=? AND como_token_id=? AND chain='base'`,
      )
      .get(id, id, p.token);
    if (!meta?.choices_json)
      throw Error("Missing metadata for Base poll " + id);
    const ids = new Set(
      (JSON.parse(String(meta.choices_json)) as ParsedApolloPollChoice[]).map(
        (c) => c.candidateId,
      ),
    );
    if (!ids.size) throw Error("Missing Base poll candidates");
    p.votes.sort(
      (a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex,
    );
    const bodies = await fetchTxInputsBatch(rpc, [...p.reveals]);
    for (const hash of p.reveals) {
      const r = decodeAbstractRevealCalldata(bodies.get(hash) ?? "");
      if (!r?.candidateIds.length || r.pollId !== id || r.tokenId !== p.token)
        throw Error("Missing or invalid Base reveal");
      for (const [i, candidate] of r.candidateIds.entries()) {
        const v = p.votes[r.offset + i];
        if (!v || v.candidateId !== null || !ids.has(candidate))
          throw Error("Conflicting Base reveal");
        v.candidateId = candidate;
      }
    }
    if (
      p.final &&
      (!p.votes.length ||
        p.votes.some((v) => v.candidateId === null) ||
        p.votes.reduce((n, v) => n + v.comoAmount, 0) !==
          meta.official_total_como)
    )
      throw Error("Incomplete finalized Base poll " + id);
  }
  store.db.exec("BEGIN IMMEDIATE");
  try {
    for (const [id, p] of polls)
      store.upsertPollVotes(
        "base",
        p.token,
        id,
        id,
        p.votes.map((v, votePosition) => ({ ...v, votePosition })),
        p.final,
        !!p.final,
      );
    store.setKv("base_gravity:last_block", String(end));
    store.db.exec("COMMIT");
  } catch (error) {
    store.db.exec("ROLLBACK");
    throw error;
  }
  return { headBlock: end, pollsSynced: polls.size };
}

export async function syncGravityVotesAbstract(
  store: GravityIndexerStore,
  options: { rpcUrl?: string; forceResync?: boolean } = {},
): Promise<{ pollsSynced: number; votesIndexed: number; headBlock: number }> {
  const rpcUrl = options.rpcUrl ?? DEFAULT_ENDPOINTS.abstractRpc;
  const headHex = await jsonRpc<string>(rpcUrl, "eth_blockNumber", []);
  const headBlock = Number(BigInt(headHex));
  const headBlk = await jsonRpc<{ timestamp: string }>(rpcUrl, "eth_getBlockByNumber", [
    headHex,
    false,
  ]);
  const headMs = Number(BigInt(headBlk.timestamp)) * 1000;

  // 1. Fetch ALL Abstract Finalized events in ONE single fast RPC call!
  const finLogs = await fetchLogsRecursive(
    rpcUrl,
    GRAVITY_CONTRACTS.ABSTRACT_GRAVITY,
    [GRAVITY_TOPICS.ABSTRACT_FINALIZED],
    ABSTRACT_START_BLOCK,
    headBlock,
  );
  const finalizedBlockByKey = new Map<string, number>();
  for (const l of finLogs) {
    if (l.topics.length < 3) continue;
    const tokenId = Number(BigInt(l.topics[1]!));
    const pollId = Number(BigInt(l.topics[2]!));
    const bn = Number(BigInt(l.blockNumber));
    finalizedBlockByKey.set(`${tokenId}:${pollId}`, bn);
  }
  console.log(
    `[gravity-abstract] Head block=${headBlock.toLocaleString()}, discovered ${finalizedBlockByKey.size} finalized polls on-chain.`,
  );

  const polls = store.db
    .prepare(
      `SELECT cosmo_poll_id, gravity_id, artist_id, como_token_id, on_chain_poll_id, start_at, end_at, reveal_at, finalized, votes_synced_at
       FROM raw_polls
       WHERE chain = 'abstract'
       ORDER BY start_at ASC`,
    )
    .all() as Array<{
    cosmo_poll_id: number;
    gravity_id: number;
    artist_id: string;
    como_token_id: number;
    on_chain_poll_id: number;
    start_at: string;
    end_at: string;
    reveal_at: string | null;
    finalized: number;
    votes_synced_at: string | null;
  }>;

  const blockTsCache = new Map<number, string>();
  let pollsSynced = 0;
  let votesIndexed = 0;

  for (const poll of polls) {
    const key = `${poll.como_token_id}:${poll.on_chain_poll_id}`;
    const finBlock = finalizedBlockByKey.get(key) ?? null;

    // Fetch on-chain ground truth sum for finalized polls so we auto-detect and heal any clipped range!
    let onChainExpectedSum: number | null = null;
    if (finBlock !== null) {
      try {
        const resHex = await jsonRpc<string>(rpcUrl, "eth_call", [
          {
            to: GRAVITY_CONTRACTS.ABSTRACT_GRAVITY,
            data: encodeVotesPerCandidatesCall(poll.como_token_id, poll.on_chain_poll_id),
          },
          "latest",
        ]);
        const onChainTotals = decodeVotesPerCandidatesResult(resHex);
        if (onChainTotals.length > 0) {
          onChainExpectedSum = onChainTotals.reduce((s, x) => s + x, 0);
        }
      } catch {
        // Non-fatal
      }
    }

    if (!options.forceResync && poll.votes_synced_at && (finBlock !== null || poll.finalized === 1)) {
      // Double-check cached sum matches on-chain `votesPerCandidates` before skipping!
      if (onChainExpectedSum === null) continue;
      const cachedSumRow = store.db
        .prepare(
          `SELECT COALESCE(SUM(como_amount), 0) AS s FROM raw_votes
           WHERE chain = 'abstract' AND como_token_id = ? AND on_chain_poll_id = ?`,
        )
        .get(poll.como_token_id, poll.on_chain_poll_id) as { s: number };
      if (cachedSumRow.s === onChainExpectedSum) continue;
    }

    const startMs = Date.parse(poll.start_at);
    const endMs = Date.parse(poll.reveal_at ?? poll.end_at);
    const durationSec = Math.max(3600, Math.ceil((endMs - startMs) / 1000));

    // Abstract runs up to ~2-3 blocks/sec; start with generous 3.5x window + 150k block margin
    let lookbackBlocks = Math.ceil(durationSec * 3.5) + 150_000;
    let toBlock =
      finBlock !== null
        ? Math.min(headBlock, finBlock + 500)
        : Math.min(
            headBlock,
            (await findAbstractBlockByTimestamp(rpcUrl, endMs + 14_400_000, headBlock, headMs)) + 50_000,
          );

    const tokenTopic = padUint256Topic(poll.como_token_id);
    const pollTopic = padUint256Topic(poll.on_chain_poll_id);

    let voteLogs: RpcLog[] = [];
    let revealLogs: RpcLog[] = [];
    let decodedVotes: Array<{
      txHash: string;
      logIndex: number;
      blockNumber: number;
      votedAt: string;
      voter: string;
      comoAmount: number;
      candidateId: number | null;
    }> = [];

    for (let widenAttempt = 0; widenAttempt < 4; widenAttempt++) {
      const fromBlock =
        finBlock !== null
          ? Math.max(ABSTRACT_START_BLOCK, finBlock - lookbackBlocks)
          : Math.max(
              ABSTRACT_START_BLOCK,
              (await findAbstractBlockByTimestamp(rpcUrl, startMs - 7_200_000, headBlock, headMs)) -
                lookbackBlocks,
            );

      [voteLogs, revealLogs] = await Promise.all([
        fetchLogsRecursive(
          rpcUrl,
          GRAVITY_CONTRACTS.ABSTRACT_GRAVITY,
          [GRAVITY_TOPICS.ABSTRACT_VOTED, tokenTopic, pollTopic],
          fromBlock,
          toBlock,
        ),
        fetchLogsRecursive(
          rpcUrl,
          GRAVITY_CONTRACTS.ABSTRACT_GRAVITY,
          [GRAVITY_TOPICS.ABSTRACT_REVEALED, tokenTopic, pollTopic],
          fromBlock,
          toBlock,
        ),
      ]);

      // Collect timestamps from native `log.blockTimestamp` or fallback batch RPC
      const missingTsBlocks: number[] = [];
      for (const l of voteLogs) {
        const bn = Number(BigInt(l.blockNumber));
        if (l.blockTimestamp) {
          blockTsCache.set(bn, new Date(Number(BigInt(l.blockTimestamp)) * 1000).toISOString());
        } else if (!blockTsCache.has(bn)) {
          missingTsBlocks.push(bn);
        }
      }
      if (missingTsBlocks.length > 0) {
        await fetchBlockTimestampMap(rpcUrl, missingTsBlocks, blockTsCache);
      }

      // Sort votes strictly by (blockNumber ASC, logIndex ASC) — exact on-chain vote array order!
      decodedVotes = voteLogs
        .map((l) => {
          const d = decodeAbstractVotedLog(l);
          if (!d) return null;
          const bn = Number(BigInt(l.blockNumber));
          return {
            txHash: l.transactionHash.toLowerCase(),
            logIndex: Number(BigInt(l.logIndex)),
            blockNumber: bn,
            votedAt: blockTsCache.get(bn) ?? poll.start_at,
            voter: d.voter,
            comoAmount: d.comoAmount,
            candidateId: null as number | null,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);

      const indexedSum = decodedVotes.reduce((s, v) => s + v.comoAmount, 0);
      if (
        onChainExpectedSum === null ||
        indexedSum === onChainExpectedSum ||
        fromBlock <= ABSTRACT_START_BLOCK
      ) {
        break;
      }
      // Widen backwards automatically if on-chain sum wasn't reached yet!
      lookbackBlocks = Math.ceil(lookbackBlocks * 2.5) + 400_000;
    }

    // Decode all reveal transaction calldatas and apply by exact offset + i!
    if (revealLogs.length > 0 && decodedVotes.length > 0) {
      const txInputs = await fetchTxInputsBatch(
        rpcUrl,
        revealLogs.map((l) => l.transactionHash),
      );
      for (const inputHex of txInputs.values()) {
        const rev = decodeAbstractRevealCalldata(inputHex);
        if (!rev || rev.tokenId !== poll.como_token_id || rev.pollId !== poll.on_chain_poll_id) {
          continue;
        }
        for (let i = 0; i < rev.candidateIds.length; i++) {
          const pos = rev.offset + i;
          const target = decodedVotes[pos];
          if (target) target.candidateId = rev.candidateIds[i]!;
        }
      }
    }

    let verifyNote = "";
    if (onChainExpectedSum !== null) {
      const indexedSum = decodedVotes.reduce((s, v) => s + v.comoAmount, 0);
      if (onChainExpectedSum !== indexedSum) {
        verifyNote = ` [MISMATCH onChain=${onChainExpectedSum} indexed=${indexedSum}]`;
      }
    }

    const withPos = decodedVotes.map((v, i) => ({ votePosition: i, ...v }));
    const isFinal = finBlock !== null || Date.parse(poll.end_at) < Date.now() - 86_400_000;
    store.upsertPollVotes(
      "abstract",
      poll.como_token_id,
      poll.on_chain_poll_id,
      poll.cosmo_poll_id,
      withPos,
      finBlock,
      isFinal,
    );

    pollsSynced++;
    votesIndexed += withPos.length;
    console.log(
      `  [gravity-abstract] poll ${poll.cosmo_poll_id} (${poll.artist_id} #${poll.on_chain_poll_id}): ${withPos.length.toLocaleString()} votes, ${revealLogs.length} reveals${verifyNote}`,
    );
  }

  store.setKv("abstract_gravity:last_block", String(headBlock));
  return { pollsSynced, votesIndexed, headBlock };
}

// ---------------------------------------------------------------------------
// Stage C: Sync Historical Polygon Governor Votes & Reveals Directly On-Chain
// ---------------------------------------------------------------------------

export async function syncGravityVotesPolygon(
  store: GravityIndexerStore,
  options: { rpcUrl?: string; forceResync?: boolean } = {},
): Promise<{ pollsSynced: number; votesIndexed: number }> {
  const rpcUrl = options.rpcUrl ?? DEFAULT_ENDPOINTS.polygonRpc;

  const contracts: Array<{
    artistId: GravityArtistId;
    tokenId: number;
    address: string;
    fromBlock: number;
  }> = [
    {
      artistId: "triples",
      tokenId: 1,
      address: GRAVITY_CONTRACTS.POLYGON_GOVERNOR_TRIPLES,
      fromBlock: 32_000_000,
    },
    {
      artistId: "artms",
      tokenId: 2,
      address: GRAVITY_CONTRACTS.POLYGON_GOVERNOR_ARTMS,
      fromBlock: 43_000_000,
    },
  ];

  // Fetch exact PollCreated and Finalized blocks for EVERY Polygon poll in 4 quick calls!
  const createdBlockByKey = new Map<string, number>();
  const finalizedBlockByKey = new Map<string, number>();

  for (const c of contracts) {
    const [createdLogs, finalizedLogs] = await Promise.all([
      fetchLogsRecursive(
        rpcUrl,
        c.address,
        [GRAVITY_TOPICS.POLYGON_POLL_CREATED],
        c.fromBlock,
        POLYGON_END_BLOCK,
      ),
      fetchLogsRecursive(
        rpcUrl,
        c.address,
        [GRAVITY_TOPICS.POLYGON_FINALIZED],
        c.fromBlock,
        POLYGON_END_BLOCK,
      ),
    ]);

    for (const l of createdLogs) {
      if (!l.data || l.data.length < 66) continue;
      const pollId = Number(BigInt(l.data.slice(0, 66)));
      const bn = Number(BigInt(l.blockNumber));
      const key = `${c.tokenId}:${pollId}`;
      const prev = createdBlockByKey.get(key);
      if (prev === undefined || bn < prev) createdBlockByKey.set(key, bn);
    }
    for (const l of finalizedLogs) {
      if (l.topics.length < 2) continue;
      const pollId = Number(BigInt(l.topics[1]!));
      const bn = Number(BigInt(l.blockNumber));
      const key = `${c.tokenId}:${pollId}`;
      const prev = finalizedBlockByKey.get(key);
      if (prev === undefined || bn > prev) finalizedBlockByKey.set(key, bn);
    }
    console.log(
      `[gravity-polygon] ${c.artistId}: PollCreated=${createdLogs.length}, Finalized=${finalizedLogs.length}`,
    );
  }

  const polls = store.db
    .prepare(
      `SELECT cosmo_poll_id, gravity_id, artist_id, como_token_id, on_chain_poll_id, start_at, end_at, reveal_at, votes_synced_at
       FROM raw_polls
       WHERE chain = 'polygon'
       ORDER BY start_at ASC`,
    )
    .all() as Array<{
    cosmo_poll_id: number;
    gravity_id: number;
    artist_id: string;
    como_token_id: number;
    on_chain_poll_id: number;
    start_at: string;
    end_at: string;
    reveal_at: string | null;
    votes_synced_at: string | null;
  }>;

  const blockTsCache = new Map<number, string>();
  let pollsSynced = 0;
  let votesIndexed = 0;

  for (const poll of polls) {
    if (!options.forceResync && poll.votes_synced_at) continue;

    const governorAddr =
      poll.artist_id === "artms"
        ? GRAVITY_CONTRACTS.POLYGON_GOVERNOR_ARTMS
        : GRAVITY_CONTRACTS.POLYGON_GOVERNOR_TRIPLES;
    const key = `${poll.como_token_id}:${poll.on_chain_poll_id}`;
    const createdBlock = createdBlockByKey.get(key);
    const finBlock = finalizedBlockByKey.get(key) ?? null;

    if (createdBlock === undefined && finBlock === null) {
      console.log(
        `  [gravity-polygon] poll ${poll.cosmo_poll_id} (${poll.artist_id} onChain=#${poll.on_chain_poll_id}): no on-chain PollCreated/Finalized found — marking empty`,
      );
      store.upsertPollVotes(
        "polygon",
        poll.como_token_id,
        poll.on_chain_poll_id,
        poll.cosmo_poll_id,
        [],
        null,
        true,
      );
      continue;
    }

    const fromBlock =
      createdBlock !== undefined
        ? Math.max(32_000_000, createdBlock - 100)
        : Math.max(32_000_000, (finBlock ?? POLYGON_END_BLOCK) - 250_000);
    const toBlock =
      finBlock !== null
        ? Math.min(POLYGON_END_BLOCK, finBlock + 500)
        : Math.min(POLYGON_END_BLOCK, fromBlock + 400_000);

    const pollTopic = padUint256Topic(poll.on_chain_poll_id);

    const [voteLogs, revealLogs] = await Promise.all([
      fetchLogsRecursive(
        rpcUrl,
        governorAddr,
        [GRAVITY_TOPICS.POLYGON_VOTED, pollTopic],
        fromBlock,
        toBlock,
      ),
      fetchLogsRecursive(
        rpcUrl,
        governorAddr,
        [GRAVITY_TOPICS.POLYGON_REVEALED, pollTopic],
        fromBlock,
        toBlock,
      ),
    ]);

    const missingTsBlocks: number[] = [];
    for (const l of voteLogs) {
      const bn = Number(BigInt(l.blockNumber));
      if (l.blockTimestamp) {
        blockTsCache.set(bn, new Date(Number(BigInt(l.blockTimestamp)) * 1000).toISOString());
      } else if (!blockTsCache.has(bn)) {
        missingTsBlocks.push(bn);
      }
    }
    if (missingTsBlocks.length > 0) {
      await fetchBlockTimestampMap(rpcUrl, missingTsBlocks, blockTsCache);
    }

    const byVoteIndex = new Map<
      number,
      {
        votePosition: number;
        txHash: string;
        logIndex: number;
        blockNumber: number;
        votedAt: string;
        voter: string;
        comoAmount: number;
        candidateId: number | null;
      }
    >();

    for (const l of voteLogs) {
      const d = decodePolygonVotedLog(l);
      if (!d) continue;
      const bn = Number(BigInt(l.blockNumber));
      byVoteIndex.set(d.voteIndex, {
        votePosition: d.voteIndex,
        txHash: l.transactionHash.toLowerCase(),
        logIndex: Number(BigInt(l.logIndex)),
        blockNumber: bn,
        votedAt: blockTsCache.get(bn) ?? poll.start_at,
        voter: d.voter,
        comoAmount: d.comoAmount,
        candidateId: null,
      });
    }

    if (revealLogs.length > 0 && byVoteIndex.size > 0) {
      const txInputs = await fetchTxInputsBatch(
        rpcUrl,
        revealLogs.map((l) => l.transactionHash),
      );
      for (const inputHex of txInputs.values()) {
        const rev = decodePolygonRevealCalldata(inputHex);
        if (!rev || rev.pollId !== poll.on_chain_poll_id) continue;
        for (let i = 0; i < rev.candidateIds.length; i++) {
          const target = byVoteIndex.get(rev.offset + i);
          if (target) target.candidateId = rev.candidateIds[i]!;
        }
      }
    }

    const rows = Array.from(byVoteIndex.values()).sort(
      (a, b) => a.votePosition - b.votePosition,
    );
    store.upsertPollVotes(
      "polygon",
      poll.como_token_id,
      poll.on_chain_poll_id,
      poll.cosmo_poll_id,
      rows,
      finBlock,
      true,
    );

    pollsSynced++;
    votesIndexed += rows.length;
    console.log(
      `  [gravity-polygon] poll ${poll.cosmo_poll_id} (${poll.artist_id} onChain=#${poll.on_chain_poll_id}): ${rows.length.toLocaleString()} votes, ${revealLogs.length} reveals`,
    );
  }

  return { pollsSynced, votesIndexed };
}

// ---------------------------------------------------------------------------
// Stage D: Aggregate All Gravities & Emit D1 SQL Files
// ---------------------------------------------------------------------------

export interface AggregateGravitySummary {
  gravitiesCount: number;
  pollsCount: number;
  candidatesCount: number;
  timelineCount: number;
  walletPollRowsCount: number;
  summarySqlFile: string;
  walletSqlFiles: string[];
}

export function aggregateGravityAndEmitSql(
  store: GravityIndexerStore,
  dataRoot: string,
  outDir: string,
): AggregateGravitySummary {
  const curation = loadCurationData(dataRoot);
  const memberRefs: GravityMemberRef[] = curation.artists.flatMap((a) =>
    a.members.map((m) => ({
      id: m.id,
      artistId: a.id,
      code: m.code,
      name: m.name,
      cosmoName: m.cosmoName,
    })),
  );

  // Load nickname map
  const nicknames = new Map<string, string>();
  const nickRows = store.db
    .prepare("SELECT wallet, nickname FROM raw_nicknames")
    .all() as Array<{ wallet: string; nickname: string }>;
  for (const r of nickRows) nicknames.set(r.wallet.toLowerCase(), r.nickname);

  const rawGravities = store.db
    .prepare("SELECT * FROM raw_gravities ORDER BY start_at ASC, cosmo_id ASC")
    .all() as Array<{
    cosmo_id: number;
    artist_id: string;
    title: string;
    description: string | null;
    banner_image_url: string | null;
    gravity_type: string;
    poll_type: string;
    chain: GravityChain;
    start_at: string;
    end_at: string;
    fetched_at: string;
  }>;

  const rawPolls = store.db
    .prepare("SELECT * FROM raw_polls ORDER BY gravity_id ASC, index_in_gravity ASC, cosmo_poll_id ASC")
    .all() as Array<{
    cosmo_poll_id: number;
    gravity_id: number;
    artist_id: string;
    chain: GravityChain;
    como_token_id: number;
    on_chain_poll_id: number;
    index_in_gravity: number;
    title: string;
    poll_type: string;
    image_url: string | null;
    start_at: string;
    end_at: string;
    reveal_at: string | null;
    finalized: number;
    official_total_como: number | null;
    official_results_json: string | null;
    choices_json: string | null;
    finalized_block: number | null;
  }>;

  const pollsByGravity = new Map<number, typeof rawPolls>();
  for (const p of rawPolls) {
    const arr = pollsByGravity.get(p.gravity_id) ?? [];
    arr.push(p);
    pollsByGravity.set(p.gravity_id, arr);
  }

  const votesQuery = store.db.prepare(
    `SELECT tx_hash, log_index, block_number, voted_at, voter, como_amount, candidate_id
     FROM raw_votes
     WHERE chain = ? AND como_token_id = ? AND on_chain_poll_id = ?
     ORDER BY vote_position ASC`,
  );

  const nowIso = new Date().toISOString();

  // Accumulators for macro rollups
  interface AllTimeVoterAcc {
    totalComo: number;
    totalVotes: number;
    polls: Set<number>;
    gravities: Set<number>;
    winningPolls: number;
    revealedPolls: number;
    maxSinglePollComo: number;
    maxSinglePollId: number | null;
    chains: Set<string>;
    firstVoteAt: string;
    lastVoteAt: string;
  }
  const allTimeByArtist = new Map<string, Map<string, AllTimeVoterAcc>>();

  interface MemberAcc {
    artistId: string;
    soloPolls: number;
    soloWins: number;
    soloComo: number;
    soloShareSum: number;
    soloRelIndexSum: number;
    soloVoters: number;
    allPolls: Set<number>;
    allComo: number;
    topPollId: number | null;
    topPollTitle: string | null;
    topPollComo: number;
  }
  const memberAccMap = new Map<string, MemberAcc>();
  for (const m of memberRefs) {
    memberAccMap.set(m.id, {
      artistId: m.artistId,
      soloPolls: 0,
      soloWins: 0,
      soloComo: 0,
      soloShareSum: 0,
      soloRelIndexSum: 0,
      soloVoters: 0,
      allPolls: new Set<number>(),
      allComo: 0,
      topPollId: null,
      topPollTitle: null,
      topPollComo: 0,
    });
  }

  const summaryLines: string[] = [
    "-- Auto-generated Gravity analytics shadow (Polygon + Abstract + Base). Load ALL wallet shards in this generation.",
    "-- Safe idempotent refresh of Gravity summary tables.",
    "DELETE FROM gravity_poll_top_votes;",
    "DELETE FROM gravity_poll_top_voters;",
    "DELETE FROM gravity_poll_timeline;",
    "DELETE FROM gravity_poll_candidates;",
    "DELETE FROM gravity_polls;",
    "DELETE FROM gravities;",
    "DELETE FROM gravity_all_time_voters;",
    "DELETE FROM gravity_member_stats;",
    "",
  ];

  // Emit wallet nicknames
  for (const [wallet, nick] of nicknames.entries()) {
    summaryLines.push(
      `INSERT INTO gravity_wallet_nicknames (wallet, nickname, updated_at) VALUES (${sqlStr(wallet)}, ${sqlStr(nick)}, ${sqlStr(nowIso)}) ON CONFLICT(wallet) DO UPDATE SET nickname = excluded.nickname, updated_at = excluded.updated_at;`,
    );
  }
  summaryLines.push("");

  const walletSqlStmts: string[] = [];
  let totalPollsEmitted = 0;
  let totalCandidatesEmitted = 0;
  let totalTimelineEmitted = 0;

  for (const g of rawGravities) {
    const gPolls = pollsByGravity.get(g.cosmo_id) ?? [];
    const gravityWalletTotals = new Map<string, number>();
    let gravityTotalComo = 0;
    let gravityTotalVotes = 0;
    let gravityFlippedCount = 0;
    const winnerNames: string[] = [];

    // Buffer poll SQL lines so the parent `gravities` row is inserted FIRST (FK safe!)
    const pollSqlBuffer: string[] = [];

    for (const p of gPolls) {
      const rawVotesRows = votesQuery.all(
        p.chain,
        p.como_token_id,
        p.on_chain_poll_id,
      ) as Array<{
        tx_hash: string;
        log_index: number;
        block_number: number;
        voted_at: string;
        voter: string;
        como_amount: number;
        candidate_id: number | null;
      }>;

      // Remember Polygon has a tiny number of ancient votes never revealed on-chain;
      // keep all votes for totalComo/voter analytics and let `computePollAnalytics`
      // separate `totalComo` vs `revealedComo` transparently.
      const voteInputs: RawGravityVoteInput[] = rawVotesRows.map((v) => ({
        txHash: v.tx_hash,
        logIndex: v.log_index,
        blockNumber: v.block_number,
        votedAt: v.voted_at,
        voter: v.voter,
        comoAmount: v.como_amount,
        candidateId: v.candidate_id,
      }));

      const choices: ParsedApolloPollChoice[] = p.choices_json
        ? (JSON.parse(p.choices_json) as ParsedApolloPollChoice[])
        : [];
      const officialResults: ParsedApolloOfficialVoteResult[] =
        p.official_results_json
          ? (JSON.parse(p.official_results_json) as ParsedApolloOfficialVoteResult[])
          : [];

      const officialByNormTitle = new Map<string, ParsedApolloOfficialVoteResult>();
      for (const or of officialResults) {
        officialByNormTitle.set(or.choiceName.trim().toLowerCase(), or);
      }

      const candDescriptors: CandidateDescriptorInput[] = choices.map((c) => {
        const match = matchCandidateMembers(
          c.title,
          c.cosmoChoiceId,
          p.artist_id,
          memberRefs,
          c.slotChoiceNames,
        );
        const official = officialByNormTitle.get(c.title.trim().toLowerCase());
        return {
          candidateId: c.candidateId,
          cosmoChoiceId: c.cosmoChoiceId,
          title: c.title,
          description: c.description,
          imageUrl: c.imageUrl,
          memberId: match.primaryMemberId,
          memberIds: match.memberIds,
          officialComoUsed: official?.comoUsed ?? null,
          officialRank: official?.rank ?? null,
        };
      });

      const stats = computePollAnalytics({
        votes: voteInputs,
        candidates: candDescriptors,
        startAt: p.start_at,
        endAt: p.end_at,
        nicknames,
      });

      const reconciled = !!(p.chain === "base" ? p.finalized_block : p.finalized) &&
        stats.totalComo > 0 && stats.totalComo === p.official_total_como &&
        stats.revealedVotes === stats.totalVotes && stats.totalComo === stats.revealedComo &&
        stats.candidates.every(c => c.officialComoUsed == null || c.comoAmount === c.officialComoUsed);
      if (!reconciled) {
        stats.comoWinnerCandidateId = stats.voterWinnerCandidateId = stats.decisiveTopVoters = null;
        stats.flippedByWhales = false;
        for (const w of stats.walletTotals) w.votedForWinner = null;
      }
      gravityTotalComo += stats.totalComo;
      gravityTotalVotes += stats.totalVotes;
      if (stats.flippedByWhales) gravityFlippedCount++;

      if (stats.comoWinnerCandidateId !== null) {
        const winCand = stats.candidates.find(
          (c) => c.candidateId === stats.comoWinnerCandidateId,
        );
        if (winCand && winnerNames.length < 3) {
          winnerNames.push(winCand.title);
        }
      }

      // Accumulate gravity-level wallet totals & all-time artist voter stats
      let artistVoters = allTimeByArtist.get(p.artist_id);
      if (!artistVoters) {
        artistVoters = new Map();
        allTimeByArtist.set(p.artist_id, artistVoters);
      }

      for (const wt of stats.walletTotals) {
        gravityWalletTotals.set(
          wt.wallet,
          (gravityWalletTotals.get(wt.wallet) ?? 0) + wt.totalComo,
        );

        let aAcc = artistVoters.get(wt.wallet);
        if (!aAcc) {
          aAcc = {
            totalComo: 0,
            totalVotes: 0,
            polls: new Set(),
            gravities: new Set(),
            winningPolls: 0,
            revealedPolls: 0,
            maxSinglePollComo: 0,
            maxSinglePollId: null,
            chains: new Set(),
            firstVoteAt: wt.firstVoteAt,
            lastVoteAt: wt.lastVoteAt,
          };
          artistVoters.set(wt.wallet, aAcc);
        }
        aAcc.totalComo += wt.totalComo;
        aAcc.totalVotes += wt.voteCount;
        aAcc.polls.add(p.cosmo_poll_id);
        aAcc.gravities.add(g.cosmo_id);
        if (wt.votedForWinner !== null) {
          aAcc.revealedPolls++;
          if (wt.votedForWinner === 1) aAcc.winningPolls++;
        }
        if (wt.totalComo > aAcc.maxSinglePollComo) {
          aAcc.maxSinglePollComo = wt.totalComo;
          aAcc.maxSinglePollId = p.cosmo_poll_id;
        }
        aAcc.chains.add(p.chain);
        if (wt.firstVoteAt < aAcc.firstVoteAt) aAcc.firstVoteAt = wt.firstVoteAt;
        if (wt.lastVoteAt > aAcc.lastVoteAt) aAcc.lastVoteAt = wt.lastVoteAt;

        // Emit wallet × poll total row for `/wallet` Gravity voting history
        walletSqlStmts.push(
          `(${sqlStr(wt.wallet)},${p.cosmo_poll_id},${g.cosmo_id},${sqlStr(p.artist_id)},${sqlStr(p.chain)},${wt.totalComo},${wt.voteCount},${sqlNum(wt.primaryCandidateId)},${sqlStr(JSON.stringify(wt.candidates))},${sqlNum(wt.votedForWinner)},${sqlStr(wt.firstVoteAt)},${sqlStr(wt.lastVoteAt)})`,
        );
      }

      // Accumulate member Gravity stats when candidates map to tracked members
      const soloMemberCands = stats.candidates.filter(
        (c) => c.memberId !== null && c.comoAmount > 0,
      );
      const distinctSoloMembers = new Set(soloMemberCands.map((c) => c.memberId!));
      const isSoloMemberPoll =
        p.poll_type !== "combination-poll" &&
        p.poll_type !== "unit-poll" &&
        soloMemberCands.length >= 2 &&
        distinctSoloMembers.size === soloMemberCands.length &&
        soloMemberCands.length >= stats.candidates.length * 0.6;
      const soloMeanComo =
        isSoloMemberPoll && soloMemberCands.length > 0
          ? soloMemberCands.reduce((s, c) => s + c.comoAmount, 0) /
            soloMemberCands.length
          : 0;

      for (const c of stats.candidates) {
        if (!reconciled) continue;
        if (isSoloMemberPoll && c.memberId && soloMeanComo > 0) {
          const mAcc = memberAccMap.get(c.memberId);
          if (mAcc) {
            mAcc.soloPolls++;
            if (c.comoRank === 1) mAcc.soloWins++;
            mAcc.soloComo += c.comoAmount;
            mAcc.soloShareSum += c.comoSharePct;
            mAcc.soloRelIndexSum += c.comoAmount / soloMeanComo;
            mAcc.soloVoters += c.uniqueVoters;
            if (c.comoAmount > mAcc.topPollComo) {
              mAcc.topPollComo = c.comoAmount;
              mAcc.topPollId = p.cosmo_poll_id;
              mAcc.topPollTitle = `${g.title}${gPolls.length > 1 ? ` — ${p.title}` : ""}`;
            }
          }
        }
        // Also track total COMO across ALL polls mentioning this member (solo + pair/unit)
        if (c.memberIds.length > 0 && c.comoAmount > 0) {
          for (const mid of c.memberIds) {
            const mAcc = memberAccMap.get(mid);
            if (!mAcc) continue;
            mAcc.allPolls.add(p.cosmo_poll_id);
            mAcc.allComo += c.comoAmount;
            if (c.comoAmount > mAcc.topPollComo && !isSoloMemberPoll) {
              mAcc.topPollComo = c.comoAmount;
              mAcc.topPollId = p.cosmo_poll_id;
              mAcc.topPollTitle = `${g.title}${gPolls.length > 1 ? ` — ${p.title}` : ""}`;
            }
          }
        }
      }

      // Emit `gravity_polls` row
      if (p.chain === "base") pollSqlBuffer.push(
        `INSERT INTO gravity_coverage(poll_id,finalized_block,state,dirty) VALUES (${p.cosmo_poll_id},${sqlNum(p.finalized_block)},'${reconciled ? "complete" : "partial"}',0);`);
      pollSqlBuffer.push(
        `INSERT INTO gravity_polls (cosmo_poll_id, gravity_id, artist_id, chain, como_token_id, on_chain_poll_id, index_in_gravity, title, poll_type, image_url, start_at, end_at, reveal_at, finalized, official_total_como, total_como, revealed_como, total_votes, revealed_votes, unique_voters, avg_como_per_voter, median_como_per_voter, max_single_vote_como, max_wallet_como, top1_voter_share_pct, top10_voter_share_pct, top25_voter_share_pct, one_como_voter_count, one_como_voter_pct, whale_wallet_count, whale_como_share_pct, gini_coefficient, last_hour_como, last_hour_como_pct, last_hour_window_minutes, como_winner_candidate_id, voter_winner_candidate_id, flipped_by_whales, winning_margin_como, winning_margin_pct, decisive_top_voters, first_vote_block, last_vote_block, finalized_block, updated_at) VALUES (${p.cosmo_poll_id}, ${g.cosmo_id}, ${sqlStr(p.artist_id)}, ${sqlStr(p.chain)}, ${p.como_token_id}, ${p.on_chain_poll_id}, ${p.index_in_gravity}, ${sqlStr(p.title)}, ${sqlStr(p.poll_type)}, ${sqlStr(p.image_url)}, ${sqlStr(p.start_at)}, ${sqlStr(p.end_at)}, ${sqlStr(p.reveal_at)}, ${reconciled ? 1 : 0}, ${sqlNum(p.official_total_como)}, ${stats.totalComo}, ${stats.revealedComo}, ${stats.totalVotes}, ${stats.revealedVotes}, ${stats.uniqueVoters}, ${stats.avgComoPerVoter}, ${stats.medianComoPerVoter}, ${stats.maxSingleVoteComo}, ${stats.maxWalletComo}, ${stats.top1VoterSharePct}, ${stats.top10VoterSharePct}, ${stats.top25VoterSharePct}, ${stats.oneComoVoterCount}, ${stats.oneComoVoterPct}, ${stats.whaleWalletCount}, ${stats.whaleComoSharePct}, ${stats.giniCoefficient}, ${stats.lastHourComo}, ${stats.lastHourComoPct}, ${stats.lastHourWindowMinutes}, ${sqlNum(stats.comoWinnerCandidateId)}, ${sqlNum(stats.voterWinnerCandidateId)}, ${stats.flippedByWhales ? 1 : 0}, ${stats.winningMarginComo}, ${stats.winningMarginPct}, ${sqlNum(stats.decisiveTopVoters)}, ${sqlNum(stats.firstVoteBlock)}, ${sqlNum(stats.lastVoteBlock)}, ${sqlNum(p.finalized_block)}, ${sqlStr(nowIso)});`,
      );
      totalPollsEmitted++;

      // Emit `gravity_poll_candidates`
      for (const c of stats.candidates) {
        pollSqlBuffer.push(
          `INSERT INTO gravity_poll_candidates (cosmo_poll_id, candidate_id, cosmo_choice_id, title, description, image_url, member_id, member_ids_json, como_amount, vote_count, unique_voters, como_share_pct, voter_share_pct, como_rank, voter_rank, avg_como_per_voter, official_como_used, official_rank) VALUES (${p.cosmo_poll_id}, ${c.candidateId}, ${sqlStr(c.cosmoChoiceId)}, ${sqlStr(c.title)}, ${sqlStr(c.description)}, ${sqlStr(c.imageUrl)}, ${sqlStr(c.memberId)}, ${c.memberIds.length > 0 ? sqlStr(JSON.stringify(c.memberIds)) : "NULL"}, ${c.comoAmount}, ${c.voteCount}, ${c.uniqueVoters}, ${c.comoSharePct}, ${c.voterSharePct}, ${c.comoRank}, ${c.voterRank}, ${c.avgComoPerVoter}, ${sqlNum(c.officialComoUsed)}, ${sqlNum(c.officialRank)});`,
        );
        totalCandidatesEmitted++;
      }

      // Emit `gravity_poll_timeline`
      for (const b of stats.timeline) {
        pollSqlBuffer.push(
          `INSERT INTO gravity_poll_timeline (cosmo_poll_id, bucket_start_at, bucket_minutes, vote_count, como_amount, unique_voters, candidate_como_json) VALUES (${p.cosmo_poll_id}, ${sqlStr(b.bucketStartAt)}, ${b.bucketMinutes}, ${b.voteCount}, ${b.comoAmount}, ${b.uniqueVoters}, ${Object.keys(b.candidateComo).length > 0 ? sqlStr(JSON.stringify(b.candidateComo)) : "NULL"});`,
        );
        totalTimelineEmitted++;
      }

      // Emit `gravity_poll_top_voters`
      for (const tv of stats.topVoters) {
        pollSqlBuffer.push(
          `INSERT INTO gravity_poll_top_voters (cosmo_poll_id, rank, wallet, nickname, total_como, vote_count, share_pct, primary_candidate_id, candidates_json, first_vote_at, last_vote_at) VALUES (${p.cosmo_poll_id}, ${tv.rank}, ${sqlStr(tv.wallet)}, ${sqlStr(tv.nickname)}, ${tv.totalComo}, ${tv.voteCount}, ${tv.sharePct}, ${sqlNum(tv.primaryCandidateId)}, ${sqlStr(JSON.stringify(tv.candidates))}, ${sqlStr(tv.firstVoteAt)}, ${sqlStr(tv.lastVoteAt)});`,
        );
      }

      // Emit `gravity_poll_top_votes`
      for (const tve of stats.topVotes) {
        pollSqlBuffer.push(
          `INSERT INTO gravity_poll_top_votes (cosmo_poll_id, rank, tx_hash, log_index, wallet, nickname, como_amount, candidate_id, voted_at, block_number) VALUES (${p.cosmo_poll_id}, ${tve.rank}, ${sqlStr(tve.txHash)}, ${tve.logIndex}, ${sqlStr(tve.wallet)}, ${sqlStr(tve.nickname)}, ${tve.comoAmount}, ${sqlNum(tve.candidateId)}, ${sqlStr(tve.votedAt)}, ${tve.blockNumber});`,
        );
      }
    }

    // Compute gravity-level Top-10 whale share
    const gWalletDesc = Array.from(gravityWalletTotals.values()).sort((a, b) => b - a);
    const gTop10Sum = gWalletDesc.slice(0, 10).reduce((s, x) => s + x, 0);
    const gTop10SharePct =
      gravityTotalComo > 0 ? round2((gTop10Sum / gravityTotalComo) * 100) : 0;
    const winnerSummary =
      winnerNames.length > 0
        ? winnerNames.join(" · ") + (gPolls.length > 3 ? ` (+${gPolls.length - 3})` : "")
        : null;

    summaryLines.push(
      `INSERT INTO gravities (cosmo_id, artist_id, title, description, banner_image_url, gravity_type, poll_type, chain, start_at, end_at, poll_count, total_como, total_votes, unique_voters, top10_share_pct, flipped_polls_count, winner_summary, metadata_source, fetched_at, updated_at) VALUES (${g.cosmo_id}, ${sqlStr(g.artist_id)}, ${sqlStr(g.title)}, ${sqlStr(g.description)}, ${sqlStr(g.banner_image_url)}, ${sqlStr(g.gravity_type)}, ${sqlStr(g.poll_type)}, ${sqlStr(g.chain)}, ${sqlStr(g.start_at)}, ${sqlStr(g.end_at)}, ${gPolls.length}, ${gravityTotalComo}, ${gravityTotalVotes}, ${gravityWalletTotals.size}, ${gTop10SharePct}, ${gravityFlippedCount}, ${sqlStr(winnerSummary)}, 'apollo', ${sqlStr(g.fetched_at)}, ${sqlStr(nowIso)});`,
    );
    for (const line of pollSqlBuffer) summaryLines.push(line);
  }

  // Emit `gravity_all_time_voters` (Top 250 per artist)
  summaryLines.push("");
  for (const [artistId, voterMap] of allTimeByArtist.entries()) {
    const ranked = Array.from(voterMap.entries())
      .map(([wallet, acc]) => ({ wallet, acc }))
      .sort(
        (a, b) =>
          b.acc.totalComo - a.acc.totalComo ||
          b.acc.polls.size - a.acc.polls.size ||
          a.wallet.localeCompare(b.wallet),
      )
      .slice(0, 250);

    for (let i = 0; i < ranked.length; i++) {
      const { wallet, acc } = ranked[i]!;
      const chains = [...acc.chains].sort().join(",");
      summaryLines.push(
        `INSERT INTO gravity_all_time_voters (artist_id, wallet, nickname, rank, total_como, total_votes, polls_participated, gravities_participated, winning_poll_count, revealed_poll_count, max_single_poll_como, max_single_poll_id, chains, first_vote_at, last_vote_at, updated_at) VALUES (${sqlStr(artistId)}, ${sqlStr(wallet)}, ${sqlStr(nicknames.get(wallet) ?? null)}, ${i + 1}, ${acc.totalComo}, ${acc.totalVotes}, ${acc.polls.size}, ${acc.gravities.size}, ${acc.winningPolls}, ${acc.revealedPolls}, ${acc.maxSinglePollComo}, ${sqlNum(acc.maxSinglePollId)}, ${sqlStr(chains)}, ${sqlStr(acc.firstVoteAt)}, ${sqlStr(acc.lastVoteAt)}, ${sqlStr(nowIso)});`,
      );
    }
  }

  // Emit `gravity_member_stats`
  summaryLines.push("");
  for (const artist of curation.artists) {
    const list = artist.members.map((m) => {
      const acc = memberAccMap.get(m.id)!;
      const avgShare = acc.soloPolls > 0 ? round2(acc.soloShareSum / acc.soloPolls) : 0;
      const avgRel = acc.soloPolls > 0 ? round4(acc.soloRelIndexSum / acc.soloPolls) : 0;
      return { memberId: m.id, artistId: artist.id, acc, avgShare, avgRel };
    });

    const byComo = [...list].sort(
      (a, b) =>
        b.acc.soloComo - a.acc.soloComo ||
        b.acc.allComo - a.acc.allComo ||
        a.memberId.localeCompare(b.memberId),
    );
    const comoRankById = new Map<string, number>();
    byComo.forEach((x, idx) => comoRankById.set(x.memberId, idx + 1));

    const byRel = [...list].sort(
      (a, b) => b.avgRel - a.avgRel || b.acc.soloComo - a.acc.soloComo,
    );
    const relRankById = new Map<string, number>();
    byRel.forEach((x, idx) => relRankById.set(x.memberId, idx + 1));

    for (const item of list) {
      summaryLines.push(
        `INSERT INTO gravity_member_stats (member_id, artist_id, solo_polls_appeared, solo_polls_won, solo_total_como, solo_avg_share_pct, solo_avg_relative_index, solo_unique_voters, all_polls_appeared, all_total_como, como_rank, relative_rank, top_poll_id, top_poll_title, top_poll_como, updated_at) VALUES (${sqlStr(item.memberId)}, ${sqlStr(item.artistId)}, ${item.acc.soloPolls}, ${item.acc.soloWins}, ${item.acc.soloComo}, ${item.avgShare}, ${item.avgRel}, ${item.acc.soloVoters}, ${item.acc.allPolls.size}, ${item.acc.allComo}, ${comoRankById.get(item.memberId) ?? 1}, ${relRankById.get(item.memberId) ?? 1}, ${sqlNum(item.acc.topPollId)}, ${sqlStr(item.acc.topPollTitle)}, ${item.acc.topPollComo}, ${sqlStr(nowIso)});`,
      );
    }
  }

  // Record `abstract_gravity` sync_state head block & precomputed all-time distinct voter counts
  // so `/gravity` reads 1 PK row instead of scanning `gravity_wallet_poll_totals`.
  const lastAbsBlock = Number(store.getKv("abstract_gravity:last_block") ?? "0");
  summaryLines.push("");
  if (lastAbsBlock > 0) {
    summaryLines.push(
      `INSERT INTO sync_state (chain, last_indexed_block, last_indexed_timestamp, total_tokens_indexed, updated_at) VALUES ('abstract_gravity', ${lastAbsBlock}, ${sqlStr(nowIso)}, ${totalPollsEmitted}, ${sqlStr(nowIso)}) ON CONFLICT(chain) DO UPDATE SET last_indexed_block = excluded.last_indexed_block, last_indexed_timestamp = excluded.last_indexed_timestamp, total_tokens_indexed = excluded.total_tokens_indexed, updated_at = excluded.updated_at;`,
    );
  }
  for (const [artistId, voterMap] of allTimeByArtist.entries()) {
    summaryLines.push(
      `INSERT INTO sync_state (chain, last_indexed_block, last_indexed_timestamp, total_tokens_indexed, updated_at) VALUES (${sqlStr(`gravity_voters_${artistId}`)}, ${lastAbsBlock}, ${sqlStr(nowIso)}, ${voterMap.size}, ${sqlStr(nowIso)}) ON CONFLICT(chain) DO UPDATE SET last_indexed_block = excluded.last_indexed_block, last_indexed_timestamp = excluded.last_indexed_timestamp, total_tokens_indexed = excluded.total_tokens_indexed, updated_at = excluded.updated_at;`,
    );
  }

  mkdirSync(dirname(outDir), { recursive: true });
  mkdirSync(outDir);
  const summarySqlFile = resolve(outDir, "sync-gravity-summary.sql");
  writeFileSync(summarySqlFile, summaryLines.join("\n") + "\n", {flag:"wx"});

  // Emit multi-row INSERT shards for `gravity_wallet_poll_totals` (50 rows per INSERT, 15,000 rows per file)
  const walletSqlFiles: string[] = [];
  const ROWS_PER_FILE = 15_000;
  const ROWS_PER_INSERT = 40;
  const totalShards = Math.max(1, Math.ceil(walletSqlStmts.length / ROWS_PER_FILE));

  for (let s = 0; s < totalShards; s++) {
    const slice = walletSqlStmts.slice(s * ROWS_PER_FILE, (s + 1) * ROWS_PER_FILE);
    const lines: string[] = [
      `-- Gravity wallet × poll totals shard ${s + 1}/${totalShards} (${slice.length} rows)`,
    ];
    if (s === 0) {
      lines.push("DELETE FROM gravity_wallet_poll_totals;");
    }
    for (let i = 0; i < slice.length; i += ROWS_PER_INSERT) {
      const chunk = slice.slice(i, i + ROWS_PER_INSERT);
      lines.push(
        `INSERT OR REPLACE INTO gravity_wallet_poll_totals (wallet, cosmo_poll_id, gravity_id, artist_id, chain, total_como, vote_count, primary_candidate_id, candidates_json, voted_for_winner, first_vote_at, last_vote_at) VALUES\n${chunk.join(",\n")};`,
      );
    }
    const shardFile = resolve(
      outDir,
      `sync-gravity-wallets-${String(s + 1).padStart(3, "0")}.sql`,
    );
    writeFileSync(shardFile, lines.join("\n") + "\n", "utf8");
    walletSqlFiles.push(shardFile);
  }

  writeFileSync(resolve(outDir, "manifest.json"),JSON.stringify({
    summary:"sync-gravity-summary.sql",walletShards:walletSqlFiles.map(f=>f.slice(outDir.length+1)),
    expectedWalletRows:walletSqlStmts.length,expectedPolls:totalPollsEmitted,
    baseThrough:store.getKv("base_gravity:last_block")
  },null,2),{flag:"wx"});
  console.log(
    `[gravity-aggregate] Emitted ${summarySqlFile} (${rawGravities.length} gravities, ${totalPollsEmitted} polls, ${totalCandidatesEmitted} candidates, ${totalTimelineEmitted} timeline buckets) + ${walletSqlFiles.length} wallet shard(s) (${walletSqlStmts.length.toLocaleString()} wallet-poll rows).`,
  );

  return {
    gravitiesCount: rawGravities.length,
    pollsCount: totalPollsEmitted,
    candidatesCount: totalCandidatesEmitted,
    timelineCount: totalTimelineEmitted,
    walletPollRowsCount: walletSqlStmts.length,
    summarySqlFile,
    walletSqlFiles,
  };
}
