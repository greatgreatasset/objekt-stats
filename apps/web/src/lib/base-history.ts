import {
  COSMO_SPIN_ADDRESS,
  ZERO_ADDRESS,
  type WalletTransferLog,
} from "@objekt-stats/stats";
import { jsonRpc } from "./json-rpc";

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
const BATCH = 10;
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface BaseHistory {
  address: string;
  headBlock: number;
  openingTokenIds: number[];
  logs: WalletTransferLog[];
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
  retries: number,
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
  // Short incremental scans only need one request per direction.
  const single = requests.length === 1;
  const body = JSON.stringify(single ? requests[0] : requests);
  let res: Response;
  for (let attempt = 0; ; attempt++) {
    res = await fetch(BASE_RPC, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) break;
    const hint = res.headers.get("retry-after");
    await res.body?.cancel();
    const waitMs =
      hint && !/^\d+$/.test(hint)
        ? Date.parse(hint) - Date.now()
        : Number(hint) * 1000;
    if (
      attempt >= retries ||
      waitMs > 15_000 ||
      (res.status !== 429 && res.status < 500)
    ) {
      throw new Error("Base history unavailable (HTTP " + res.status + ").");
    }
    await delay(Math.max(waitMs || 0, 1_000 * 2 ** attempt));
  }
  const payload = await res.json();
  const replies = (single ? [payload] : payload) as {
    id: number;
    result?: RawLog[];
  }[];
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
  retries = 2,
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
  // Public RPC quotas apply to each request inside a batch, including Worker traffic.
  while (ranges.length) {
    const started = Date.now();
    fresh.push(
      ...(await readBatch(
        address,
        ranges.splice(0, cached && ranges.length <= 2 ? 1 : BATCH),
        retries,
      )),
    );
    const elapsed = Date.now() - started;
    if (ranges.length && elapsed < 1_000) await delay(1_000 - elapsed);
  }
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

export async function findAbstractOwner(
  ids: number[],
  rpc: string,
): Promise<string | null> {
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
      if (!/^0x0{24}[a-f0-9]{40}$/i.test(word)) throw Error("Invalid Abstract owner.");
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
  return address;
}

export function matchesMigration(
  address: string,
  logs: WalletTransferLog[],
  ids: number[],
) {
  const contracts = new Map<number, string>();
  const held = new Set<number>();
  for (const log of logs) {
    if (log.from !== address && log.to !== address) return false;
    if (log.from === address && !held.delete(log.tokenId)) return false;
    if (log.to === address) {
      if (held.has(log.tokenId)) return false;
      held.add(log.tokenId);
    }
    if (log.chain !== "polygon") continue;
    if (!log.contract || (contracts.has(log.tokenId) && contracts.get(log.tokenId) !== log.contract)) return false;
    contracts.set(log.tokenId, log.contract);
  }
  if (!ids.length || new Set(ids).size !== ids.length) return false;
  return held.size === ids.length && ids.every((id) => held.has(id));
}
