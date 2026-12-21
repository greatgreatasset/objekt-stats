import { leaseFence } from "./live-lease";
import {
  BASE_OBJEKT_CONTRACT,
  isEligibleP2PTransfer,
  makeWalletPairKey,
} from "@objekt-stats/stats";
import {
  COSMO_SPIN_ADDRESS,
  type LiveSpinLog,
} from "./live-leaderboards-spins";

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
function topicToAddress(topic: string): string {
  return "0x" + topic.slice(-40).toLowerCase();
}

interface RpcLog {
  blockNumber: string;
  transactionHash: string;
  logIndex: string;
  topics: string[];
  blockTimestamp?: string;
  address?: string;
  removed?: boolean;
  blockHash?: string;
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
      if (json.result == null) throw new Error(`Missing result for ${method}`);
      return json.result;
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

export function mintBudget(config?: string) {
  const value = Number(config);
  return Number.isSafeInteger(value) && value > 0
    ? Math.min(800, Math.max(10, value))
    : 400;
}

function quantity(value: unknown): number {
  if (
    typeof value !== "string" ||
    !/^0x[0-9a-f]+$/i.test(value) ||
    !Number.isSafeInteger(Number(value))
  )
    throw new Error("Malformed Base RPC quantity");
  return Number(value);
}

const hash = /^0x[0-9a-f]{64}$/i;
const hex = (n: number) => "0x" + n.toString(16);

export async function captureTransfers(
  env: Env,
  owner: string,
  maxTokens: number,
  recovering = false,
) {
  const db = env.DB;
  const baseRpcUrls = Array.from(
    new Set([env.BASE_RPC_URL, ...BASE_FALLBACK_RPCS].filter(Boolean)),
  );
  const headBlock = quantity(await rpc(baseRpcUrls, "eth_blockNumber", []));
  const state = await db
    .prepare(
      `SELECT s.last_indexed_block AS cursor, g.block_number, g.block_hash, g.complete
     FROM live_sync_guard g LEFT JOIN sync_state s ON s.chain = g.chain WHERE g.chain = 'base'`,
    )
    .first<{
      cursor: number | null;
      block_number: number | null;
      block_hash: string | null;
      complete: number;
    }>();
  if (!state) throw new Error("Missing Base lease");
  const cursor = Math.max(BASE_FIRST_NATIVE_BLOCK, state.cursor ?? 0);
  if (headBlock < cursor) throw new Error("RPC head is behind the Base cursor");
  const headers = new Map<number, { iso: string; hash: string }>();
  async function header(block: number) {
    const cached = headers.get(block);
    if (cached) return cached;
    const h = await rpc<{ number: string; timestamp: string; hash: string }>(
      baseRpcUrls,
      "eth_getBlockByNumber",
      [hex(block), false],
    );
    if (
      quantity(h.number) !== block ||
      !hash.test(h.hash) ||
      !quantity(h.timestamp)
    ) {
      throw new Error(`Invalid Base header at ${block}`);
    }
    const value = {
      iso: new Date(quantity(h.timestamp) * 1000).toISOString(),
      hash: h.hash.toLowerCase(),
    };
    headers.set(block, value);
    return value;
  }
  if (
    state.block_hash &&
    (state.block_number !== cursor ||
      (await header(cursor)).hash !== state.block_hash)
  ) {
    throw new Error(
      `Base checkpoint changed at ${cursor}. Reconcile before continuing.`,
    );
  }
  if (recovering) {
    // Finish publication at the original checkpoint. Scanning another page
    // first would change the pending window and Spin observations on retry.
    if (!state.block_hash) throw new Error("Missing Base recovery checkpoint");
    return {
      baseRpcUrls,
      headBlock,
      fromBlock: cursor,
      toBlock: cursor,
      partial: !state.complete,
      latestLogIso: (await header(cursor)).iso,
      p2pTransfersBuffered: 0,
    };
  }
  // The first run overlaps the legacy cursor. A partial block is revisited
  // until every token in it has a durable queue entry.
  const fromBlock = state.complete && cursor < headBlock ? cursor + 1 : cursor;
  let toBlock = Math.min(headBlock, fromBlock + 15_000);
  let allTransferLogs: RpcLog[] | undefined;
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
  if (!Array.isArray(allTransferLogs))
    throw new Error("Base range did not return a log array");
  const parsedMintLogs: Array<{
    txHash: string;
    logIndex: number;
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

  // Providers that omit timestamps can require a header lookup per block.
  // Bound those calls without skipping the first unscanned block.
  const missingTimes = new Set<number>();
  for (const log of allTransferLogs) {
    const number = quantity(log.blockNumber);
    if (number < fromBlock || number > toBlock)
      throw new Error("Out-of-range Base transfer");
    if (!log.blockTimestamp) missingTimes.add(number);
  }
  const firstDeferred = Array.from(missingTimes).sort((a, b) => a - b)[40];
  if (firstDeferred !== undefined) {
    toBlock = firstDeferred - 1;
    allTransferLogs = allTransferLogs.filter(
      (l) => quantity(l.blockNumber) <= toBlock,
    );
  }

  const seen = new Map<number, string>();
  const blockTimes = new Map<number, string>();
  const blockHashes = new Map<number, string>();
  for (const l of allTransferLogs) {
    const blockNumber = quantity(l.blockNumber);
    if (
      l.removed ||
      blockNumber < fromBlock ||
      blockNumber > toBlock ||
      !Array.isArray(l.topics) ||
      l.topics.length !== 4 ||
      !l.topics.every((topic) => hash.test(topic)) ||
      l.topics[0]!.toLowerCase() !== ERC721_TRANSFER_TOPIC ||
      !hash.test(l.transactionHash) ||
      l.blockTimestamp === "0x0" ||
      !/^0x0{24}/i.test(l.topics[1]!) ||
      !/^0x0{24}/i.test(l.topics[2]!) ||
      (l.address && l.address.toLowerCase() !== BASE_OBJEKT.toLowerCase())
    ) {
      throw new Error("Unexpected Base transfer log");
    }
    if (l.blockHash) {
      const h = l.blockHash.toLowerCase();
      if (
        !hash.test(h) ||
        (blockHashes.has(blockNumber) && blockHashes.get(blockNumber) !== h)
      ) {
        throw new Error("Inconsistent Base block hashes");
      }
      blockHashes.set(blockNumber, h);
    }
    const fromTopic = l.topics[1]!.toLowerCase();
    const toTopic = l.topics[2]!.toLowerCase();
    const txHash = l.transactionHash.toLowerCase();
    const logIndex = quantity(l.logIndex);
    const tokenId = quantity(l.topics[3]);
    const timestampIso = l.blockTimestamp
      ? new Date(quantity(l.blockTimestamp) * 1000).toISOString()
      : (await header(blockNumber)).iso;
    if (
      blockTimes.has(blockNumber) &&
      blockTimes.get(blockNumber) !== timestampIso
    ) {
      throw new Error("Conflicting Base block timestamps");
    }
    blockTimes.set(blockNumber, timestampIso);
    if (fromTopic === ZERO_TOPIC) {
      const identity = [txHash, logIndex, blockNumber, toTopic].join("|");
      if (seen.has(tokenId)) {
        if (seen.get(tokenId) !== identity)
          throw new Error("Conflicting mint logs for Base token");
        continue;
      }
      seen.set(tokenId, identity);
      parsedMintLogs.push({
        txHash,
        logIndex,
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
    (a, b) =>
      a.blockNumber - b.blockNumber ||
      a.logIndex - b.logIndex ||
      a.tokenId - b.tokenId,
  );
  const txWalletMintCounts = new Map<string, number>();
  for (const l of parsedMintLogs) {
    const k = `${l.txHash}|${l.minter}`;
    txWalletMintCounts.set(k, (txWalletMintCounts.get(k) ?? 0) + 1);
  }
  const pending: typeof parsedMintLogs = [];
  for (
    let i = 0;
    i < parsedMintLogs.length && pending.length <= maxTokens;
    i += 400
  ) {
    const slice = parsedMintLogs.slice(i, i + 400);
    const rows = await db
      .prepare(
        `SELECT value AS token FROM json_each(?)
       WHERE NOT EXISTS (SELECT 1 FROM processed_live_mints WHERE token_id = value)
         AND NOT EXISTS (SELECT 1 FROM archived_mints WHERE token_id = value)
         AND NOT EXISTS (SELECT 1 FROM live_mint_events WHERE token_id = value)`,
      )
      .bind(JSON.stringify(slice.map((s) => s.tokenId)))
      .all<{ token: number }>();
    const fresh = new Set(rows.results.map((r) => r.token));
    pending.push(...slice.filter((s) => fresh.has(s.tokenId)));
  }
  const partial = pending.length > maxTokens;
  const batch = pending.slice(0, maxTokens);
  if (partial) toBlock = batch[batch.length - 1]!.blockNumber;
  const checkpoint = await header(toBlock);
  for (const [block, h] of headers) {
    if (
      (blockHashes.has(block) && blockHashes.get(block) !== h.hash) ||
      (blockTimes.has(block) && blockTimes.get(block) !== h.iso)
    ) {
      throw new Error(`Inconsistent Base header and logs for block ${block}`);
    }
  }

  const writes = [leaseFence(db, owner)];
  // Keep each JSON parameter bounded. Each input, its spin and trade siblings,
  // and the scan checkpoint are committed in a single D1 transaction.
  function appendRows(rows: unknown[][], sql: string) {
    for (let offset = 0; offset < rows.length; offset += 100) {
      writes.push(
        db.prepare(sql).bind(JSON.stringify(rows.slice(offset, offset + 100))),
      );
    }
  }
  appendRows(
    batch.map((m) => [
      m.tokenId,
      m.txHash,
      m.logIndex,
      m.blockNumber,
      m.timestampIso,
      m.minter,
      txWalletMintCounts.get(`${m.txHash}|${m.minter}`),
    ]),
    `INSERT INTO live_mint_events
      (token_id, tx_hash, log_index, block_number, minted_at, minter, tx_wallet_mints)
      SELECT value->>0, value->>1, value->>2, value->>3, value->>4, value->>5, value->>6 FROM json_each(?)`,
  );
  appendRows(
    parsedSpinLogs
      .filter((s) => s.blockNumber <= toBlock)
      .map((s) => [
        s.txHash,
        s.logIndex,
        s.blockNumber,
        s.spunAt,
        s.wallet,
        s.tokenId,
      ]),
    `INSERT INTO live_spin_queue (tx_hash, log_index, block_number, spun_at, wallet, token_id)
     SELECT value->>0, value->>1, value->>2, value->>3, value->>4, value->>5 FROM json_each(?)
     WHERE NOT EXISTS (SELECT 1 FROM processed_live_spins WHERE tx_hash = value->>0 AND log_index = value->>1)
       AND NOT EXISTS (SELECT 1 FROM archived_spins WHERE tx_hash = unhex(substr(value->>0,3)) AND log_index = value->>1)
     ON CONFLICT(tx_hash, log_index) DO NOTHING`,
  );
  const trades = parsedP2PLogs.filter((p) => p.blockNumber <= toBlock);
  appendRows(
    trades.map((p) => [
      p.txHash,
      p.logIndex,
      p.blockNumber,
      p.transferredAt,
      p.fromAddr,
      p.toAddr,
      p.pairKey,
      p.tokenId,
    ]),
    `INSERT OR IGNORE INTO pending_p2p_transfers
      (tx_hash, log_index, chain, block_number, transferred_at, from_addr, to_addr, pair_key, token_id, status)
     SELECT value->>0, value->>1, 'base', value->>2, value->>3, value->>4, value->>5, value->>6, value->>7, 'open'
     FROM json_each(?)`,
  );
  writes.push(
    db
      .prepare(
        `INSERT INTO sync_state (chain, last_indexed_block, last_indexed_timestamp, total_tokens_indexed, updated_at)
       VALUES ('base', ?, ?, 0, ?)
       ON CONFLICT(chain) DO UPDATE SET last_indexed_block = excluded.last_indexed_block,
         last_indexed_timestamp = excluded.last_indexed_timestamp, updated_at = excluded.updated_at`,
      )
      .bind(toBlock, checkpoint.iso, new Date().toISOString()),
    db
      .prepare(
        `UPDATE live_sync_guard SET block_number = ?, block_hash = ?, complete = ? WHERE chain = 'base'`,
      )
      .bind(toBlock, checkpoint.hash, partial ? 0 : 1),
  );
  await db.batch(writes);
  return {
    baseRpcUrls,
    headBlock,
    fromBlock,
    toBlock,
    partial,
    latestLogIso: checkpoint.iso,
    p2pTransfersBuffered: trades.length,
  };
}
