import { expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  BASE_ADDRESSES,
  ERC721_TRANSFER_TOPIC,
  ZERO_TOPIC,
  addressToTopic,
} from "./constants.js";
import {
  networks,
  openLedger,
  receipts,
  type Source,
} from "./history-ledger.js";
import { historyRpc, scanHistory } from "./history-scan.js";

const hex = (n: number) => "0x" + n.toString(16);
const word = (n: number) => "0x" + n.toString(16).padStart(64, "0");
const span = (from_block: number, to_block: number) => ({
  from_block,
  to_block,
});
function setup() {
  const path = mkdtempSync(join(tmpdir(), "objekt-events-"));
  const file = join(path, "history.sqlite");
  let db = openLedger(file);
  let source: Source = "base";
  const changed = new Set<number>();
  const state = {
    failAt: 0,
    limit: 10000,
    badBatch: false,
    chain: 0,
    empty: false,
    alter: (row: Record<string, unknown>) => {},
  };
  const rpc = historyRpc("https://unused", async (_, opts) => {
    const calls = JSON.parse(opts!.body as string);
    const results = calls.map(
      ({
        id,
        method,
        params,
      }: {
        id: number;
        method: string;
        params: any[];
      }) => {
        const base = { id, jsonrpc: "2.0" };
        if (method === "eth_chainId")
          return { ...base, result: hex(state.chain || networks[source].id) };
        if (method === "eth_getBlockByNumber") {
          const h = params[0] === "finalized" ? 100 : Number(params[0]);
          return {
            ...base,
            result: {
              number: hex(h),
              timestamp: hex(1000 + h),
              hash: word(h + (changed.has(h) ? 500 : 0)),
            },
          };
        }
        const { fromBlock, toBlock, topics, address } = params[0];
        if (Number(fromBlock) === state.failAt) throw Error("interrupted");
        if (Number(toBlock) - Number(fromBlock) >= state.limit)
          return { ...base, error: { message: "too many results" } };
        const result = [];
        for (
          let h = Number(fromBlock);
          h <= Number(toBlock) && !state.empty;
          h++
        ) {
          for (const [index, from, to] of [
            [0, ZERO_TOPIC, word(3)],
            [1, word(3), addressToTopic(BASE_ADDRESSES.SPIN)],
            [2, word(3), word(4)],
          ] as const) {
            if (
              (topics[1] && topics[1] !== from) ||
              (topics[2] && topics[2] !== to)
            )
              continue;
            const row = {
              blockNumber: hex(h),
              address,
              blockTimestamp: hex(1000 + h),
              blockHash: word(h),
              transactionHash: word(h + 300),
              logIndex: hex(index),
              data: "0x",
              topics: [ERC721_TRANSFER_TOPIC, from, to, word(7)],
            };
            state.alter(row);
            result.push(row);
          }
        }
        return { ...base, result };
      },
    );
    if (state.badBatch) results.pop();
    return Response.json(results.reverse());
  });
  return {
    state,
    changed,
    file,
    get db() {
      return db;
    },
    reopen() {
      db.close();
      db = openLedger(file, true);
    },
    run(
      from: number,
      to: number,
      stream: "all" | "mint" | "spin" = "all",
      s: Source = "base",
      replay = false,
    ) {
      source = s;
      return scanHistory(db, {
        source,
        spans: [span(from, to)],
        stream,
        replay,
        chunk: 4,
        workers: 1,
        rpc,
      });
    },
    close() {
      db.close();
      rmSync(path, { recursive: true, force: true });
    },
  };
}

it("anchors interior empty endpoints when another scan has already filled part of a page", async () => {
  const f = setup();
  try {
    f.state.empty = true;
    await f.run(3, 3, "mint");
    await f.run(1, 4);
    expect(
      f.db
        .prepare("SELECT height FROM blocks ORDER BY height")
        .all()
        .map((r) => r.height),
    ).toEqual([1, 2, 3, 4]);
    expect((await f.run(1, 4)).pages).toBe(0);
  } finally {
    f.close();
  }
});

it("restores a missing endpoint only on an exact complete replay, never a conflict", async () => {
  const f = setup();
  try {
    f.state.empty = true;
    await f.run(1, 4);
    f.db.exec("DELETE FROM blocks WHERE height=4");
    await expect(f.run(1, 4)).rejects.toThrow(/checkpoint/);
    await expect(f.run(2, 4, "all", "base", true)).rejects.toThrow(/complete/);
    f.state.empty = false;
    await expect(f.run(1, 4, "all", "base", true)).rejects.toThrow(
      /Conflicting replay/,
    );
    expect(
      f.db.prepare("SELECT height FROM blocks WHERE height=4").get(),
    ).toBeUndefined();
    f.state.empty = true;
    await f.run(1, 4, "all", "base", true);
    expect((await f.run(1, 4)).pages).toBe(0);
    f.changed.add(4);
    await expect(f.run(1, 4, "all", "base", true)).rejects.toThrow(
      /checkpoint/,
    );
  } finally {
    f.close();
  }
});

it("keeps contract, kind and token histories independent across gaps, exact replay and overlapping scans", async () => {
  const f = setup();
  try {
    await f.run(3, 5, "mint");
    await f.run(8, 9, "mint");
    expect(receipts(f.db, "base", "mint", span(3, 10)).gaps).toEqual([
      span(6, 7),
      span(10, 10),
    ]);
    expect(receipts(f.db, "base", "spin", span(3, 10)).gaps).toEqual([
      span(3, 10),
    ]);
    await f.run(3, 10);
    await f.run(2, 6);
    expect((await f.run(2, 10)).pages).toBe(0);
    for (const src of ["abstract", "polygon-triples", "polygon-artms"] as const)
      await f.run(3, 3, "mint", src);
    expect(
      f.db.prepare("SELECT count(*) n FROM transfers WHERE token_id=7").get()
        ?.n,
    ).toBe(30);
    expect(
      f.db
        .prepare(
          "SELECT sender,block_time,block_hash,contract FROM transfers WHERE kind='spin' AND block_number=3",
        )
        .get(),
    ).toEqual({
      sender: "0x" + word(3).slice(-40),
      block_time: 1003,
      block_hash: word(3),
      contract: BASE_ADDRESSES.OBJEKT,
    });
    f.changed.add(5);
    await expect(f.run(3, 5, "mint")).rejects.toThrow(/checkpoint/);
    await expect(f.run(6, 8, "mint")).rejects.toThrow(/checkpoint/);
  } finally {
    f.close();
  }
});

it("resumes after a network interruption, handles empty blocks and splits only explicit range limits", async () => {
  const f = setup();
  try {
    f.state.failAt = 5;
    await expect(f.run(1, 10)).rejects.toThrow(/interrupted/);
    f.reopen();
    expect(receipts(f.db, "base", "mint", span(1, 10)).gaps).toEqual([
      span(5, 10),
    ]);
    f.state.failAt = 0;
    f.state.limit = 2;
    await f.run(1, 10);
    f.state.empty = true;
    await f.run(11, 15);
    expect(f.db.prepare("SELECT count(*) n FROM transfers").get()?.n).toBe(30);
    f.changed.add(15);
    await expect(f.run(16, 20)).rejects.toThrow(/checkpoint/);
  } finally {
    f.close();
  }
});

it("retains Spin-only coverage and detects missing interior headers independently of mint checkpoints", async () => {
  const f = setup();
  try {
    await f.run(20, 23, "spin");
    expect(receipts(f.db, "base", "mint", span(20, 23)).gaps).toEqual([
      span(20, 23),
    ]);
    expect(
      f.db.prepare("SELECT count(*) n FROM events WHERE kind='spin'").get()?.n,
    ).toBe(4);
    await f.run(20, 23, "mint");
    expect(receipts(f.db, "base", "other", span(20, 23)).gaps).toEqual([
      span(20, 23),
    ]);
    await f.run(20, 23);
    expect(f.db.prepare("SELECT count(*) n FROM events").get()?.n).toBe(12);
    f.db.exec("DELETE FROM blocks WHERE height=21");
    await expect(f.run(20, 23, "spin")).rejects.toThrow(/count changed/);
  } finally {
    f.close();
  }
});

it("rejects a duplicated batch ID and an error disguised as a successful empty range", async () => {
  const request = { method: "eth_getLogs", params: [] };
  const reply = { id: 0, jsonrpc: "2.0", result: [] };
  const bad = historyRpc("unused", async () => Response.json([reply, reply]));
  await expect(bad([request, request])).rejects.toThrow(/Unexpected/);
  const error = historyRpc("unused", async () =>
    Response.json([
      { ...reply, error: { code: -1, message: "no logs available" } },
    ]),
  );
  await expect(error([request])).rejects.toThrow(/failed/);
});

it("rolls back events, headers and receipts on failure after inserts and rejects a conflicting overlap", async () => {
  const f = setup();
  try {
    f.db.exec(
      "CREATE TRIGGER fail BEFORE INSERT ON scans WHEN new.kind='spin' BEGIN SELECT RAISE(ABORT,'injected'); END",
    );
    await expect(f.run(1, 4)).rejects.toThrow(/injected/);
    for (const table of ["scans", "events", "blocks"])
      expect(f.db.prepare("SELECT count(*) n FROM " + table).get()?.n).toBe(0);
    f.db.exec("DROP TRIGGER fail");
    await f.run(1, 4, "mint");
    f.state.empty = true;
    await expect(f.run(1, 4)).rejects.toThrow(/Conflicting replay/);
    f.db.exec("DELETE FROM events WHERE block_number=2");
    await expect(f.run(1, 4)).rejects.toThrow(/count changed/);
  } finally {
    f.close();
  }
});

it("fails closed on wrong chain, future intervals, malformed logs and incomplete batches", async () => {
  const f = setup();
  try {
    for (const [lo, hi] of [
      [-1, 1],
      [4, 3],
      [1, 101],
      [2.1, 3],
    ] as const)
      await expect(f.run(lo, hi)).rejects.toThrow(/interval/);
    f.state.chain = 137;
    await expect(f.run(1, 4)).rejects.toThrow(/chain/);
    f.state.chain = 0;
    f.state.badBatch = true;
    await expect(f.run(1, 4)).rejects.toThrow(/batch/);
    f.state.badBatch = false;
    for (const patch of [
      { blockHash: word(99) },
      { address: BASE_ADDRESSES.COMO },
      { blockNumber: "0x9" },
      { blockTimestamp: null },
      { removed: true },
      { logIndex: "0x0" },
      { transactionHash: "0x" },
    ]) {
      f.state.alter = (row) => Object.assign(row, patch);
      await expect(f.run(1, 4)).rejects.toThrow();
    }
    expect(f.db.prepare("SELECT count(*) n FROM scans").get()?.n).toBe(0);
    const db = new DatabaseSync(f.file + ".old");
    db.exec("CREATE TABLE raw_mints(token_id INTEGER)");
    db.close();
    const before = readFileSync(f.file + ".old");
    expect(() => openLedger(f.file + ".old")).toThrow(/EEXIST/);
    expect(() => openLedger(f.file + ".old", true)).toThrow(/ledger_format/);
    expect(readFileSync(f.file + ".old")).toEqual(before);
  } finally {
    f.close();
  }
});
