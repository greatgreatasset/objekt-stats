import {
  COSMO_SPIN_ADDRESS,
  ZERO_ADDRESS,
  type WalletTransferLog,
} from "@objekt-stats/stats";
import {
  fetchAbstractWalletLogs,
  jsonRpc,
  type CosmoIdentity,
} from "./wallet-service";

export const BASE_RPC = "https://base-rpc.publicnode.com";
export const BASE_COMO = "0x15dce03f0e2e8bdb6f3b0e737cf7c38f7fea7f5b";
const OBJEKT = "0xfff1b07ea8439d571c35dd36e942c66e3f63f56c";
const ABSTRACT_OBJEKT = "0x99bb83ae9bb0c0a6be865cacf67760947f91cb70";
const TRANSFER =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
// Start before the Dec 7 maintenance window. Apollo's first post-remint block:
// https://github.com/teamreflex/cosmo-web/commit/c60a604f5438df61e30cb71dd605acce463294ad
const START = 67_000_000;
export const FIRST_NATIVE_BASE_BLOCK = 67_373_256;
const RANGE = 50_000;
const BATCH = 16;

interface BaseHistory {
  address: string;
  headBlock: number;
  openingTokenIds: number[];
  logs: WalletTransferLog[];
}

type AbstractHistory = Awaited<ReturnType<typeof fetchAbstractWalletLogs>> & {
  address: string;
};
interface History {
  base: BaseHistory | null;
  abstract: AbstractHistory | null;
}

interface RawLog {
  address: string;
  blockNumber: string;
  blockTimestamp: string;
  transactionHash: string;
  logIndex: string;
  topics: string[];
  removed?: boolean;
}
interface Range {
  from: number;
  to: number;
  incoming: boolean;
}

const hex = (n: number) => "0x" + n.toString(16);
const addressOf = (word: string) => "0x" + word.slice(-40).toLowerCase();

async function readBatch(
  address: string,
  ranges: Range[],
): Promise<WalletTransferLog[]> {
  const topic = "0x" + address.slice(2).padStart(64, "0");
  const requests = ranges.map(({ from, to, incoming }, id) => ({
    jsonrpc: "2.0",
    id,
    method: "eth_getLogs",
    params: [
      {
        address: OBJEKT,
        fromBlock: hex(from),
        toBlock: hex(to),
        topics: incoming ? [TRANSFER, null, topic] : [TRANSFER, topic],
      },
    ],
  }));
  const res = await fetch(BASE_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(requests),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok)
    throw new Error("Base history unavailable (HTTP " + res.status + ").");
  const replies = (await res.json()) as { id: number; result?: RawLog[] }[];
  const seen = new Set<number>();
  if (!Array.isArray(replies) || replies.length !== ranges.length) {
    throw new Error("Incomplete Base batch.");
  }
  return replies.flatMap(({ id, result }) => {
    const range = ranges[id];
    if (!range || seen.has(id) || !Array.isArray(result))
      throw new Error("Missing Base range.");
    seen.add(id);
    return result.map((log): WalletTransferLog => {
      const blockNumber = Number(log.blockNumber);
      const [event, sender, recipient, token] = log.topics;
      const tokenId = Number(token);
      if (
        log.removed ||
        log.address.toLowerCase() !== OBJEKT ||
        event !== TRANSFER ||
        !sender ||
        !recipient ||
        (range.incoming ? recipient : sender).toLowerCase() !== topic ||
        !Number.isSafeInteger(tokenId) ||
        !Number.isSafeInteger(blockNumber) ||
        blockNumber < range.from ||
        blockNumber > range.to ||
        !log.blockTimestamp
      ) {
        throw new Error("Invalid Base transfer.");
      }
      return {
        chain: "base",
        tokenId,
        blockNumber,
        from: addressOf(sender),
        to: addressOf(recipient),
        timestamp: new Date(Number(log.blockTimestamp) * 1000).toISOString(),
        txHash: log.transactionHash.toLowerCase(),
        logIndex: Number(log.logIndex),
      };
    });
  });
}

function holdings(
  address: string,
  logs: WalletTransferLog[],
  opening: number[] = [],
) {
  const held = new Set(opening);
  for (const log of logs) {
    if (log.from === address) held.delete(log.tokenId);
    if (log.to === address) held.add(log.tokenId);
  }
  return held;
}

export async function fetchBaseHistory(
  address: string,
  cached?: BaseHistory | null,
): Promise<BaseHistory> {
  // Leave a short buffer for replicas to agree. Each lookup only scans past the saved cursor.
  const headBlock =
    Number(await jsonRpc<string>(BASE_RPC, "eth_blockNumber", [])) - 100;
  if (!Number.isSafeInteger(headBlock) || headBlock < FIRST_NATIVE_BASE_BLOCK) {
    throw new Error("Base block height unavailable.");
  }
  if (cached && cached.headBlock >= headBlock) return cached;
  const balance = async (block: number) =>
    Number(
      await jsonRpc<string>(BASE_RPC, "eth_call", [
        { to: OBJEKT, data: "0x70a08231" + address.slice(2).padStart(64, "0") },
        hex(block),
      ]),
    );
  const ranges: Range[] = [];
  for (
    let from = cached ? cached.headBlock + 1 : START;
    from <= headBlock;
    from += RANGE
  ) {
    const to = Math.min(from + RANGE - 1, headBlock);
    ranges.push({ from, to, incoming: true });
    if (to >= FIRST_NATIVE_BASE_BLOCK)
      ranges.push({ from, to, incoming: false });
  }
  const fresh: WalletTransferLog[] = [];
  const worker = async () => {
    while (ranges.length) {
      const batch = ranges.splice(0, BATCH);
      try {
        fresh.push(...(await readBatch(address, batch)));
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 600));
        fresh.push(...(await readBatch(address, batch)));
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  fresh.sort(
    (a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex,
  );
  // The initial bulk re-mint is a snapshot of holdings, never a sale or a grid reward.
  const opening = new Set(cached?.openingTokenIds);
  const logs = [...(cached?.logs ?? [])];
  for (const log of fresh) {
    if (log.from === log.to) continue;
    if (log.blockNumber < FIRST_NATIVE_BASE_BLOCK) {
      if (log.from !== ZERO_ADDRESS)
        throw new Error("Unexpected transfer during Base migration.");
      opening.add(log.tokenId);
    } else {
      logs.push(log);
    }
  }
  const openingTokenIds = [...opening];
  if (
    (!cached &&
      opening.size !== (await balance(FIRST_NATIVE_BASE_BLOCK - 1))) ||
    holdings(address, logs, openingTokenIds).size !== (await balance(headBlock))
  ) {
    throw new Error("Incomplete Base history. Please retry.");
  }
  return { address, headBlock, openingTokenIds, logs };
}

async function linkAbstract(
  ids: number[],
  rpc: string,
): Promise<AbstractHistory | null> {
  const samples = [
    ...new Set([ids[0]!, ids[Math.floor(ids.length / 2)]!, ids.at(-1)!]),
  ];
  const owners = await Promise.all(
    samples.map(async (id) => {
      const word = await jsonRpc<string>(rpc, "eth_call", [
        {
          to: ABSTRACT_OBJEKT,
          data: "0x6352211e" + id.toString(16).padStart(64, "0"),
        },
        "latest",
      ]);
      return addressOf(word);
    }),
  );
  const address = owners[0]!;
  if (
    !/^0x[0-9a-f]{40}$/.test(address) ||
    address === ZERO_ADDRESS ||
    address === COSMO_SPIN_ADDRESS ||
    owners.some((owner) => owner !== address)
  )
    return null;
  const result = await fetchAbstractWalletLogs(address, rpc);
  const held = holdings(address, result.logs);
  if (held.size !== ids.length || !ids.every((id) => held.has(id))) return null;
  return { address, ...result };
}

export async function loadWalletHistory(
  identity: CosmoIdentity,
  rpc: string,
  snapshots: R2Bucket,
): Promise<History> {
  const { address } = identity;
  const key = "wallet-history/v1/" + address + ".json";
  const cached = await snapshots
    .get(key)
    .then((r) => r?.json<History>())
    .catch(() => null);
  // An explicitly pasted historical address still works without a Base scan.
  let abstractUnavailable = false;
  if (identity.inputType === "address" && !cached?.base) {
    const direct = await fetchAbstractWalletLogs(address, rpc).catch(
      () => null,
    );
    abstractUnavailable = !direct;
    if (direct?.logs.length)
      return { abstract: { address, ...direct }, base: null };
  }
  let base: BaseHistory;
  try {
    base = await fetchBaseHistory(address, cached?.base);
  } catch (err) {
    console.error("Base lookup failed", err);
    throw new Error(
      "Could not verify Base transfers. Please retry the lookup.",
    );
  }
  if (
    !base.openingTokenIds.length &&
    !base.logs.length &&
    identity.inputType === "address"
  ) {
    if (abstractUnavailable)
      throw new Error("Could not check the Abstract archive. Please retry.");
    return { abstract: null, base: null };
  }
  const abstract =
    cached?.abstract ??
    (base.openingTokenIds.length
      ? await linkAbstract(base.openingTokenIds, rpc).catch(() => null)
      : null);
  const history = { base, abstract };
  if (
    (base.logs.length || base.openingTokenIds.length) &&
    (base !== cached?.base || abstract !== cached?.abstract)
  ) {
    await snapshots.put(key, JSON.stringify(history)).catch(() => {});
  }
  return history;
}
