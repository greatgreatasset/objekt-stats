import {
  BASE_ADDRESSES,
  DEFAULT_ENDPOINTS,
  ERC721_TRANSFER_TOPIC,
  ZERO_TOPIC,
  addressToTopic,
  topicToAddress,
} from "../constants.js";
import type { IndexerStore, RawMintRow, RawSpinRow } from "../store.js";

interface RpcLog {
  blockNumber: string;
  transactionHash: string;
  logIndex: string;
  topics: string[];
  blockTimestamp?: string;
  removed?: boolean;
}

function getRpcPool(customRpc?: string): string[] {
  return Array.from(
    new Set(
      [
        customRpc,
        DEFAULT_ENDPOINTS.baseRpc,
        ...DEFAULT_ENDPOINTS.baseFallbackRpcs,
      ].filter((u): u is string => Boolean(u)),
    ),
  );
}

let rpcRoundRobin = 0;

async function rpcCall<T>(
  rpcPool: readonly string[],
  method: string,
  params: unknown[],
): Promise<T> {
  let lastErr: Error | null = null;
  for (let attempt = 1; attempt <= 6; attempt++) {
    const rpcUrl = rpcPool[rpcRoundRobin++ % rpcPool.length]!;
    try {
      const res = await fetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
        signal: AbortSignal.timeout(20_000),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          result?: T;
          error?: { code: number; message: string };
        };
        if (json.error) {
          const msg = `RPC ${method} error ${json.error.code}: ${json.error.message}`;
          if (
            /more than \d+ results|limit exceeded|too many|response size|block range|10000/i.test(
              msg,
            )
          ) {
            throw new Error(msg);
          }
          lastErr = new Error(msg);
          await new Promise((r) => setTimeout(r, 400 * attempt));
          continue;
        }
        return json.result as T;
      }
      lastErr = new Error(`RPC HTTP ${res.status} on ${method} (${rpcUrl})`);
      await new Promise((r) => setTimeout(r, 500 * attempt));
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      if (
        /more than \d+ results|limit exceeded|too many|response size|block range|10000/i.test(
          e.message,
        )
      ) {
        throw e;
      }
      lastErr = e;
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
  throw lastErr ?? new Error(`Base RPC ${method} exhausted retries`);
}

export async function getBaseHeadBlock(rpcUrl?: string): Promise<number> {
  const hex = await rpcCall<string>(getRpcPool(rpcUrl), "eth_blockNumber", []);
  return Number(BigInt(hex));
}

async function fetchBaseRangeLogsRecursive(
  rpcPool: readonly string[],
  fromBlock: number,
  toBlock: number,
  topics: Array<string | null>,
): Promise<RpcLog[]> {
  try {
    return await rpcCall<RpcLog[]>(rpcPool, "eth_getLogs", [
      {
        address: BASE_ADDRESSES.OBJEKT,
        topics,
        fromBlock: "0x" + fromBlock.toString(16),
        toBlock: "0x" + toBlock.toString(16),
      },
    ]);
  } catch (err) {
    const span = toBlock - fromBlock + 1;
    if (span <= 1) throw err;
    const mid = Math.floor((fromBlock + toBlock) / 2);
    const left = await fetchBaseRangeLogsRecursive(
      rpcPool,
      fromBlock,
      mid,
      topics,
    );
    const right = await fetchBaseRangeLogsRecursive(
      rpcPool,
      mid + 1,
      toBlock,
      topics,
    );
    for (const item of right) left.push(item);
    return left;
  }
}

async function fetchMissingTimestamps(
  rpcPool: readonly string[],
  blocks: number[],
  cache: Map<number, string>,
): Promise<void> {
  const missing = blocks.filter((b) => !cache.has(b));
  for (let i = 0; i < missing.length; i += 20) {
    const slice = missing.slice(i, i + 20);
    await Promise.all(
      slice.map(async (bn) => {
        const blk = await rpcCall<{ timestamp: string }>(
          rpcPool,
          "eth_getBlockByNumber",
          ["0x" + bn.toString(16), false],
        );
        if (!blk?.timestamp || !Number(blk.timestamp))
          throw new Error(`Missing Base timestamp at ${bn}`);
        cache.set(
          bn,
          new Date(Number(BigInt(blk.timestamp)) * 1000).toISOString(),
        );
      }),
    );
  }
}

export interface TurboSyncBaseOptions {
  fromBlock: number;
  toBlock: number;
  chunkSize?: number;
  parallelism?: number;
  includeSpins?: boolean;
  rpcUrl?: string;
  direction?: "newest-first" | "oldest-first";
  onProgress?: (info: {
    doneChunks: number;
    totalChunks: number;
    blocksSynced: number;
    totalBlocks: number;
    mintsAdded: number;
    spinsAdded: number;
    blocksPerSec: number;
  }) => void;
}

export async function turboSyncBaseLogs(
  store: IndexerStore,
  options: TurboSyncBaseOptions,
): Promise<{
  totalMints: number;
  totalSpins: number;
  blocksSynced: number;
}> {
  const rpcPool = getRpcPool(options.rpcUrl);
  const chunkSize = options.chunkSize ?? 30_000;
  const parallelism = options.parallelism ?? 6;
  const includeSpins = options.includeSpins ?? true;
  const direction = options.direction ?? "oldest-first";
  const spinTopic = addressToTopic(BASE_ADDRESSES.SPIN);

  if (
    !Number.isSafeInteger(chunkSize) ||
    chunkSize < 1 ||
    !Number.isSafeInteger(parallelism) ||
    parallelism < 1
  ) {
    throw new Error("Invalid Base chunk size or parallelism");
  }
  // A mint-only run must not certify spin coverage. Repairing an old spin
  // hole rereads its mints, which are deduplicated by token ID in raw_mints.
  const gaps = store.getMissingRanges(
    "base",
    "mints",
    options.fromBlock,
    options.toBlock,
  );
  if (includeSpins)
    gaps.push(
      ...store.getMissingRanges(
        "base",
        "spins",
        options.fromBlock,
        options.toBlock,
      ),
    );
  const missingRanges: typeof gaps = [];
  for (const range of gaps.sort((a, b) => a.fromBlock - b.fromBlock)) {
    const last = missingRanges.at(-1);
    if (last && range.fromBlock <= last.toBlock + 1)
      last.toBlock = Math.max(last.toBlock, range.toBlock);
    else missingRanges.push(range);
  }
  const jobs: Array<{ fromBlock: number; toBlock: number }> = [];
  for (const r of missingRanges) {
    for (let b = r.fromBlock; b <= r.toBlock; b += chunkSize) {
      jobs.push({
        fromBlock: b,
        toBlock: Math.min(b + chunkSize - 1, r.toBlock),
      });
    }
  }
  if (direction === "newest-first") jobs.reverse();

  const totalBlocks = jobs.reduce(
    (s, j) => s + (j.toBlock - j.fromBlock + 1),
    0,
  );
  if (jobs.length === 0) {
    return { totalMints: 0, totalSpins: 0, blocksSynced: 0 };
  }

  let nextIdx = 0;
  let doneChunks = 0;
  let blocksSynced = 0;
  let totalMints = 0;
  let totalSpins = 0;
  const startedAt = Date.now();
  const blockTsCache = new Map<number, string>();

  await Promise.all(
    Array.from({ length: parallelism }, async () => {
      while (nextIdx < jobs.length) {
        const job = jobs[nextIdx++]!;
        const mintLogs = await fetchBaseRangeLogsRecursive(
          rpcPool,
          job.fromBlock,
          job.toBlock,
          [ERC721_TRANSFER_TOPIC, ZERO_TOPIC],
        );
        const spinLogs = includeSpins
          ? await fetchBaseRangeLogsRecursive(
              rpcPool,
              job.fromBlock,
              job.toBlock,
              [ERC721_TRANSFER_TOPIC, null, spinTopic],
            )
          : [];

        const missingTsBlocks = new Set<number>();
        if (!Array.isArray(mintLogs) || !Array.isArray(spinLogs))
          throw new Error("Missing Base logs");
        for (const [logs, isMint] of [
          [mintLogs, true],
          [spinLogs, false],
        ] as const) {
          for (const log of logs) {
            const block = Number(log.blockNumber);
            if (
              log.removed ||
              !Number.isSafeInteger(block) ||
              block < job.fromBlock ||
              block > job.toBlock ||
              !Array.isArray(log.topics) ||
              log.topics.length !== 4 ||
              ![...log.topics, log.transactionHash].every((x) =>
                /^0x[0-9a-f]{64}$/i.test(x),
              ) ||
              log.topics[0]!.toLowerCase() !== ERC721_TRANSFER_TOPIC ||
              !Number.isSafeInteger(Number(log.topics[3])) ||
              !Number.isSafeInteger(Number(log.logIndex)) ||
              (isMint
                ? log.topics[1]!.toLowerCase() !== ZERO_TOPIC
                : log.topics[2]!.toLowerCase() !== spinTopic)
            ) {
              throw new Error("Malformed Base transfer");
            }
          }
        }
        for (const log of [...mintLogs, ...spinLogs]) {
          const bn = Number(BigInt(log.blockNumber));
          if (log.blockTimestamp) {
            blockTsCache.set(
              bn,
              new Date(Number(BigInt(log.blockTimestamp)) * 1000).toISOString(),
            );
          } else if (!blockTsCache.has(bn)) {
            missingTsBlocks.add(bn);
          }
        }
        if (missingTsBlocks.size > 0) {
          await fetchMissingTimestamps(
            rpcPool,
            Array.from(missingTsBlocks).sort((a, b) => a - b),
            blockTsCache,
          );
        }

        function timestamp(block: number) {
          const iso = blockTsCache.get(block);
          if (!iso) throw new Error(`Missing Base timestamp at ${block}`);
          return iso;
        }
        const mintRows: RawMintRow[] = [];
        for (const log of mintLogs) {
          const bn = Number(BigInt(log.blockNumber));
          mintRows.push({
            tokenId: Number(BigInt(log.topics[3]!)),
            chain: "base",
            blockNumber: bn,
            mintedAt: timestamp(bn),
            minter: topicToAddress(log.topics[2]!),
            txHash: log.transactionHash.toLowerCase(),
          });
        }

        const spinRows: RawSpinRow[] = [];
        for (const log of spinLogs) {
          const bn = Number(BigInt(log.blockNumber));
          spinRows.push({
            txHash: log.transactionHash.toLowerCase(),
            logIndex: Number(BigInt(log.logIndex)),
            tokenId: Number(BigInt(log.topics[3]!)),
            chain: "base",
            blockNumber: bn,
            spunAt: timestamp(bn),
            wallet: topicToAddress(log.topics[1]!),
          });
        }

        store.insertMintsSpinsAndRange(
          "base",
          job.fromBlock,
          job.toBlock,
          mintRows,
          spinRows,
          includeSpins,
        );

        doneChunks++;
        blocksSynced += job.toBlock - job.fromBlock + 1;
        totalMints += mintRows.length;
        totalSpins += spinRows.length;

        if (blockTsCache.size > 50_000) blockTsCache.clear();

        if (doneChunks % 10 === 0 || doneChunks === jobs.length) {
          const elapsed = Math.max(0.1, (Date.now() - startedAt) / 1000);
          options.onProgress?.({
            doneChunks,
            totalChunks: jobs.length,
            blocksSynced,
            totalBlocks,
            mintsAdded: totalMints,
            spinsAdded: totalSpins,
            blocksPerSec: Math.round(blocksSynced / elapsed),
          });
        }
      }
    }),
  );

  store.compactSyncedRanges("base", "mints");
  if (includeSpins) store.compactSyncedRanges("base", "spins");
  const maxRow = store.db
    .prepare(
      "SELECT MAX(block_number) AS max_b FROM raw_mints WHERE chain = 'base'",
    )
    .get() as { max_b: number | null };
  if (maxRow.max_b) {
    store.setCursor("base:last_block", String(maxRow.max_b));
  }

  return { totalMints, totalSpins, blocksSynced };
}
