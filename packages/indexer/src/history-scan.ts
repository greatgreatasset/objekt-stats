import type { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import {
  BASE_ADDRESSES,
  ERC721_TRANSFER_TOPIC,
  ZERO_TOPIC,
  addressToTopic,
  topicToAddress,
} from "./constants.js";
import {
  checkHeaders,
  kinds,
  networks,
  NeedHeaders,
  receipts,
  savePage,
  type Header,
  type Kind,
  type Page,
  type Source,
  type Span,
  type Transfer,
} from "./history-ledger.js";

const spin = addressToTopic(BASE_ADDRESSES.SPIN);
const hex = (n: number) => "0x" + n.toString(16);
export const blockCall = (n: number | "finalized") => ({
  method: "eth_getBlockByNumber",
  params: [n === "finalized" ? n : hex(n), false],
});
type Call = { method: string; params: unknown[] };
export type Rpc = (calls: Call[]) => Promise<unknown[]>;
class RangeLimit extends Error {}

export function historyRpc(url: string, send = fetch): Rpc {
  return async (calls) => {
    const body = JSON.stringify(
      calls.map((call, id) => ({ jsonrpc: "2.0", id, ...call })),
    );
    for (let attempt = 0; ; attempt++) {
      if (attempt) await delay(1000 * 2 ** (attempt - 1));
      let res: Response;
      try {
        res = await send(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
          signal: AbortSignal.timeout(45000),
        });
      } catch (error) {
        if (
          attempt < 3 &&
          (error instanceof TypeError ||
            (error instanceof Error && error.name === "TimeoutError"))
        )
          continue;
        throw error;
      }
      if (!res.ok) {
        await res.body?.cancel();
        if ((res.status === 429 || res.status >= 500) && attempt < 4) continue;
        if (res.status === 413) throw new RangeLimit("Response too large");
        throw Error("RPC HTTP " + res.status);
      }
      const batch: unknown = await res.json();
      if (!Array.isArray(batch) || batch.length !== calls.length)
        throw Error("Incomplete RPC batch");
      const results = new Map<number, unknown>();
      for (const row of batch) {
        if (
          row?.jsonrpc !== "2.0" ||
          !Number.isInteger(row.id) ||
          !calls[row.id] ||
          results.has(row.id)
        )
          throw Error("Unexpected RPC reply");
        if (row.error) {
          if (
            calls[row.id]!.method === "eth_call" &&
            row.error.code === 3 &&
            typeof row.error.data === "string" &&
            row.result === undefined
          ) {
            results.set(row.id, { revert: row.error.data });
            continue;
          }
          const message = String(row.error.message);
          const detail = message + " " + JSON.stringify(row.error.data);
          if (
            calls[row.id]!.method === "eth_getLogs" &&
            /too many|more than|response size|range .*limit|block range|too large|exceeds max|^invalid params /i.test(
              detail,
            )
          )
            throw new RangeLimit(message);
          throw Error("RPC " + calls[row.id]!.method + " failed: " + message);
        }
        if (row.result == null) throw Error("Missing RPC result");
        results.set(row.id, row.result);
      }
      return calls.map((_, id) => results.get(id));
    }
  };
}

export function quantity(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^0x[0-9a-f]+$/i.test(value) ||
    !Number.isSafeInteger(Number(value))
  )
    throw Error("Invalid RPC quantity");
  return Number(value);
}
function hash(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^0x[0-9a-f]{64}$/i.test(value) ||
    value === ZERO_TOPIC
  )
    throw Error("Invalid RPC hash");
  return value.toLowerCase();
}
export function header(value: unknown, height?: number): Header {
  const row = value as Record<string, unknown>;
  const h = {
    height: quantity(row.number),
    hash: hash(row.hash),
    time: quantity(row.timestamp),
  };
  if (
    (height !== undefined && h.height !== height) ||
    !h.time ||
    !Number.isFinite(new Date(h.time * 1000).valueOf())
  )
    throw Error("Invalid header");
  return h;
}

function parsePage(
  source: Source,
  streams: readonly Kind[],
  span: Span,
  first: Header,
  last: Header,
  result: unknown,
): Page {
  if (!Array.isArray(result) || first.time > last.time)
    throw Error("Invalid log page");
  const blocks = new Map([
    [first.height, first],
    [last.height, last],
  ]);
  const positions = new Set<string>();
  const events: Transfer[] = result.map((row) => {
    if (
      !row ||
      row.address?.toLowerCase() !== networks[source].contract ||
      (row.removed !== undefined && row.removed !== false) ||
      row.data !== "0x" ||
      !Array.isArray(row.topics) ||
      row.topics.length !== 4 ||
      row.topics.some(
        (t: unknown) => typeof t !== "string" || !/^0x[0-9a-f]{64}$/i.test(t),
      ) ||
      row.topics[0].toLowerCase() !== ERC721_TRANSFER_TOPIC ||
      !/^0x0{24}/.test(row.topics[1]) ||
      !/^0x0{24}/.test(row.topics[2])
    )
      throw Error("Invalid Transfer log");
    const height = quantity(row.blockNumber),
      index = quantity(row.logIndex);
    const id = height + "/" + index;
    if (height < first.height || height > last.height || positions.has(id))
      throw Error("Out-of-range or duplicate log");
    positions.add(id);
    const block = {
      height,
      hash: hash(row.blockHash),
      time: quantity(row.blockTimestamp),
    };
    const known = blocks.get(height);
    if (
      block.time < first.time ||
      block.time > last.time ||
      (known && (known.hash !== block.hash || known.time !== block.time))
    )
      throw Error("Conflicting event header at " + height);
    blocks.set(height, block);
    const [, from, to, token] = row.topics.map((s: string) => s.toLowerCase());
    const kind = from === ZERO_TOPIC ? "mint" : to === spin ? "spin" : "other";
    if (!streams.includes(kind)) throw Error("Wrong stream");
    return {
      block,
      index,
      tx: hash(row.transactionHash),
      kind,
      token: quantity(token),
      sender: topicToAddress(from),
      recipient: topicToAddress(to),
    };
  });
  events.sort((a, b) => a.block.height - b.block.height || a.index - b.index);
  for (let i = 1; i < events.length; i++) {
    if (events[i]!.block.time < events[i - 1]!.block.time)
      throw Error("Out-of-order block timestamps");
  }
  return { ...span, first, last, events };
}

function query(source: Source, streams: readonly Kind[], span: Span) {
  const topics: (string | null)[] = [ERC721_TRANSFER_TOPIC];
  if (streams.length === 1) {
    if (streams[0] === "mint") topics.push(ZERO_TOPIC);
    else topics.push(null, spin);
  }
  return {
    method: "eth_getLogs",
    params: [
      {
        address: networks[source].contract,
        topics,
        fromBlock: hex(span.from_block),
        toBlock: hex(span.to_block),
      },
    ],
  };
}

export async function scanHistory(
  db: DatabaseSync,
  options: {
    source: Source;
    spans: Span[];
    stream: "all" | "mint" | "spin";
    chunk: number;
    workers: number;
    rpc?: Rpc;
    replay?: boolean;
    progress?: (page: Page) => void;
  },
) {
  const { source, spans, stream, chunk, workers } = options;
  if (
    !Object.hasOwn(networks, source) ||
    !["all", "mint", "spin"].includes(stream) ||
    !Number.isSafeInteger(chunk) ||
    chunk < 1 ||
    !Number.isSafeInteger(workers) ||
    workers < 1 ||
    workers > 4 ||
    !spans.length
  )
    throw Error("Invalid scan options");
  const streams: readonly Kind[] = stream === "all" ? kinds : [stream];
  const rpc = options.rpc ?? historyRpc(networks[source].rpc);
  const [chain, tip] = await rpc([
    { method: "eth_chainId", params: [] },
    blockCall("finalized"),
  ]);
  if (quantity(chain) !== networks[source].id) throw Error("Wrong RPC chain");
  const finalized = header(tip).height;
  const pending: Span[] = [];
  const checkpoints = new Set<number>();
  for (const s of spans) {
    if (
      !Number.isSafeInteger(s.from_block) ||
      s.from_block < 0 ||
      !Number.isSafeInteger(s.to_block) ||
      s.to_block < s.from_block ||
      s.to_block > finalized
    )
      throw Error("Invalid or unfinalized scan interval");
    for (const kind of streams) {
      if (options.replay) {
        const { rows } = receipts(db, source, kind, s);
        const row = rows[0];
        if (
          spans.length !== 1 ||
          !row ||
          rows.length !== 1 ||
          row.from_block !== s.from_block ||
          row.to_block !== s.to_block ||
          s.to_block - s.from_block >= chunk ||
          row.n !==
            db
              .prepare(
                "SELECT count(*) n FROM events WHERE source=? AND block_number BETWEEN ? AND ? AND kind=?",
              )
              .get(source, s.from_block, s.to_block, kind)?.n
        )
          throw Error(
            "Replay requires exactly one complete stored page per requested stream",
          );
        // A full comparison checks both endpoints and all events atomically.
        // Only absent headers can be restored. Never replace an existing hash.
        pending.push(s);
        continue;
      }
      const { gaps } = receipts(db, source, kind, s);
      pending.push(...gaps);
      const adjacent = receipts(db, source, kind, {
        from_block: Math.max(0, s.from_block - 1),
        to_block: s.to_block + 1,
      });
      for (const r of adjacent.rows) {
        checkpoints.add(r.from_block);
        checkpoints.add(r.to_block);
        const count = db
          .prepare(
            "SELECT count(*) n FROM transfers WHERE source=? AND block_number BETWEEN ? AND ? AND kind=?",
          )
          .get(source, r.from_block, r.to_block, kind);
        if (count?.n !== r.n) throw Error("Stored event count changed");
      }
    }
  }
  const heights = [...checkpoints];
  for (let i = 0; i < heights.length; i += 10) {
    const batch = heights.slice(i, i + 10);
    const fresh = await rpc(batch.map(blockCall));
    checkHeaders(
      db,
      source,
      batch.map((h, j) => header(fresh[j], h)),
      true,
    );
  }
  // Union the gaps. A mint receipt alone can never close a Spin gap.
  const ranges: Span[] = [];
  for (const r of pending.sort((a, b) => a.from_block - b.from_block)) {
    const prev = ranges.at(-1);
    if (prev && r.from_block <= prev.to_block + 1)
      prev.to_block = Math.max(prev.to_block, r.to_block);
    else ranges.push({ ...r });
  }
  function* jobs() {
    let singles: Span[] = [];
    for (const r of ranges) {
      for (let lo = r.from_block; lo <= r.to_block; lo += chunk) {
        const span = {
          from_block: lo,
          to_block: Math.min(lo + chunk - 1, r.to_block),
        };
        if (span.from_block !== span.to_block) yield [span];
        else {
          singles.push(span);
          if (singles.length === 5) {
            yield singles;
            singles = [];
          }
        }
      }
    }
    if (singles.length) yield singles;
  }
  let failed = false,
    pages = 0;
  async function load(group: Span[]): Promise<void> {
    if (failed) return;
    const calls = group.flatMap((s) => [
      blockCall(s.from_block),
      ...(s.to_block === s.from_block ? [] : [blockCall(s.to_block)]),
      query(source, streams, s),
    ]);
    let results;
    try {
      results = await rpc(calls);
    } catch (e) {
      if (options.replay || !(e instanceof RangeLimit)) throw e;
      if (group.length > 1) {
        for (const s of group) await load([s]);
        return;
      }
      const { from_block, to_block } = group[0]!;
      if (from_block === to_block) throw e;
      const mid = Math.floor((from_block + to_block) / 2);
      await load([{ from_block, to_block: mid }]);
      await load([{ from_block: mid + 1, to_block }]);
      return;
    }
    let i = 0;
    for (const s of group) {
      const first = header(results[i++], s.from_block);
      const last =
        s.to_block === s.from_block ? first : header(results[i++], s.to_block);
      const page = parsePage(source, streams, s, first, last, results[i++]);
      checkHeaders(db, source, [first, last], false);
      const extra: Header[] = [];
      for (;;) {
        try {
          savePage(db, source, streams, page, finalized, extra);
          break;
        } catch (error) {
          if (!(error instanceof NeedHeaders)) throw error;
          for (let offset = 0; offset < error.heights.length; offset += 10) {
            const heights = error.heights.slice(offset, offset + 10);
            const values = await rpc(heights.map(blockCall));
            extra.push(
              ...heights.map((height, j) => header(values[j], height)),
            );
          }
        }
      }
      pages++;
      options.progress?.(page);
    }
  }
  const queue = jobs();
  const done = await Promise.allSettled(
    Array.from({ length: workers }, async () => {
      while (!failed) {
        const job = queue.next();
        if (job.done) return;
        try {
          await load(job.value);
        } catch (e) {
          failed = true;
          throw e;
        }
      }
    }),
  );
  for (const r of done) if (r.status === "rejected") throw r.reason;
  for (const s of spans)
    for (const kind of streams)
      if (receipts(db, source, kind, s).gaps.length)
        throw Error("Incomplete scan");
  return {
    source,
    stream,
    finalized,
    requestedIntervals: spans.length,
    pages,
    checkpoints: heights.length,
  };
}
