import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { turboSyncBaseLogs } from "./chains/base.js";
import { findBaseSpinRewards } from "./base-d1-backfill.js";
import {
  BASE_ADDRESSES,
  addressToTopic,
  ERC721_TRANSFER_TOPIC,
  ZERO_TOPIC,
  BASE_START_BLOCK as start,
} from "./constants.js";
import { IndexerStore } from "./store.js";
import {
  prepareExportDirectory,
  shadowPart,
  verifyBaseCoverage,
  verifyBaseSpins,
  writeBasePart,
} from "./shadow-import.js";

it("never deletes existing output or overwrites a file created after preflight", () => {
  const dir = mkdtempSync(join(tmpdir(), "objekt-export-"));
  try {
    prepareExportDirectory(dir);
    const path = join(dir, "00001-base-core.sql");
    writeFileSync(path, "keep");
    expect(() => prepareExportDirectory(dir)).toThrow(/empty directory/);
    expect(() => writeBasePart(dir, "base-core", "test", 1, [])).toThrow();
    expect(readFileSync(path, "utf8")).toBe("keep");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("rejects holes, missing metadata and out-of-range events before export", () => {
  const store = new IndexerStore(":memory:");
  try {
    const range = (offset: number) =>
      store.db.exec(
        `INSERT INTO synced_ranges VALUES ('base','mints',${start + offset},${start + offset},'date')`,
      );
    range(0);
    range(2);
    expect(() => verifyBaseCoverage(store)).toThrow(/contiguous/);
    range(1);
    store.db.exec(
      `INSERT INTO raw_mints VALUES (1,'base',${start},'date','wallet','tx')`,
    );
    expect(() => verifyBaseCoverage(store)).toThrow(/unresolved/);
    store.db.exec(`INSERT INTO collection_catalog VALUES
      (1,'slug','id','triples','tripleS','SeoYeon','Divine02','First','101Z','online','','','date');
      INSERT INTO token_collections VALUES (1,1)`);
    expect(verifyBaseCoverage(store)).toEqual({
      syncedToBlock: start + 2,
      syncedMaxTs: "date",
      count: 1,
    });
    store.db.exec(`UPDATE raw_mints SET block_number = ${start + 3}`);
    expect(() => verifyBaseCoverage(store)).toThrow(/outside/);
  } finally {
    store.close();
  }
});

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE sync_state (chain TEXT);
           CREATE TABLE processed_live_mints (token_id INTEGER);
           CREATE TABLE archive_batches (id INTEGER);
           CREATE TABLE counts (n INTEGER);
           INSERT INTO counts VALUES (0)`);
  const run = (
    part: number,
    id = "a",
    kind: "base" | "legacy" = "base",
    extra: string[] = [],
  ) =>
    db.exec(
      shadowPart(kind, id, part, [
        "UPDATE counts SET n = n + 1;",
        ...extra,
      ]).join("\n"),
    );
  return { db, run, total: () => db.prepare("SELECT n FROM counts").get()?.n };
}

it("allows only ordered parts from one export and blocks a legacy overwrite", () => {
  const { db, run, total } = fixture();
  try {
    expect(() => run(2)).toThrow();
    run(1);
    expect(() => run(1)).toThrow();
    expect(() => run(2, "b")).toThrow();
    expect(() => run(1, "c", "legacy")).toThrow();
    run(2);
    expect(() => run(2)).toThrow();
    expect(total()).toBe(2);
  } finally {
    db.close();
  }
});

it("blocks continuation after a partially committed file", () => {
  const { db, run, total } = fixture();
  try {
    expect(() =>
      run(1, "a", "base", ["INSERT INTO nonexistent VALUES (1);"]),
    ).toThrow();
    expect(() => run(1)).toThrow();
    expect(() => run(2)).toThrow();
    expect(total()).toBe(1);
  } finally {
    db.close();
  }
});

it.each([
  "INSERT INTO sync_state VALUES ('base')",
  "INSERT INTO processed_live_mints VALUES (42)",
  "INSERT INTO archive_batches VALUES (1)",
])("refuses both publishers with live data (%s)", (seed) => {
  const { db, run, total } = fixture();
  try {
    db.exec(seed);
    expect(() => run(1, "a", "legacy")).toThrow();
    expect(() => run(1)).toThrow();
    expect(total()).toBe(0);
  } finally {
    db.close();
  }
});

it("keeps temporary metadata misses visible and retries after the cooldown", () => {
  const store = new IndexerStore(":memory:");
  try {
    store.db.exec(
      `INSERT INTO raw_mints VALUES (1,'base',${start},'date','wallet','tx')`,
    );
    store.markMissingMetadata([1]);
    expect(store.countUnresolvedMints("base")).toBe(1);
    expect(store.getUnresolvedTokenIds(1, "oldest", "base")).toEqual([]);
    expect(store.getUnresolvedTokenIdsFromList([1])).toEqual([]);
    store.db.exec(
      "UPDATE missing_metadata SET checked_at = datetime('now','-2 hours')",
    );
    expect(store.getUnresolvedTokenIds(1, "oldest", "base")).toEqual([1]);
    expect(store.getUnresolvedTokenIdsFromList([1])).toEqual([1]);
    store.upsertMetadataBatch([
      {
        tokenId: 1,
        slug: "triples-divine02-seoyeon-101z",
        collectionId: "Divine02 SeoYeon 101Z",
        artistId: "triples",
        rawArtist: "tripleS",
        rawMember: "SeoYeon",
        season: "Divine02",
        objektClass: "First",
        collectionNo: "101Z",
        onOffline: "online",
        imageUrl: "",
        backgroundColor: "#fff",
      },
    ]);
    expect(store.countUnresolvedMints("base")).toBe(0);
    expect(
      store.db.prepare("SELECT * FROM missing_metadata").get(),
    ).toBeUndefined();
  } finally {
    store.close();
  }
});
it("rescans spin gaps separately, retains senders and never credits the same reward twice", async () => {
  const store = new IndexerStore(":memory:");
  const original = globalThis.fetch;
  try {
    const topic = (n: number) => "0x" + n.toString(16).padStart(64, "0");
    const spin = addressToTopic(BASE_ADDRESSES.SPIN);
    let calls = 0;
    globalThis.fetch = async (_, init) => {
      calls++;
      const filter = JSON.parse(String(init?.body)).params[0];
      const log = (id: number, input = false) => ({
        topics: [
          ERC721_TRANSFER_TOPIC,
          input ? topic(1) : ZERO_TOPIC,
          input ? spin : topic(1),
          topic(id),
        ],
        blockTimestamp: "0x67500000",
        blockNumber: "0x" + start.toString(16),
        transactionHash: topic(id),
        logIndex: "0x" + id,
      });
      return Response.json({
        result: filter.topics[2] === spin ? [log(3, true)] : [log(1), log(2)],
      });
    };
    const opts = { fromBlock: start, toBlock: start, parallelism: 1 };
    await turboSyncBaseLogs(store, { ...opts, includeSpins: false });
    expect(() => verifyBaseSpins(store, start)).toThrow(/spin coverage/);
    await turboSyncBaseLogs(store, opts);
    expect(() => verifyBaseSpins(store, start)).toThrow(/Unresolved/);
    store.db.exec(`INSERT INTO collection_catalog VALUES
      (1,'slug','id','triples','tripleS','SeoYeon','Divine02','First','101Z','online','','','date');
      INSERT INTO token_collections VALUES (1,1),(2,1),(3,1)`);
    verifyBaseSpins(store, start);
    expect(verifyBaseCoverage(store).count).toBe(2);
    expect([...findBaseSpinRewards(store.db)]).toEqual([1]);
    await turboSyncBaseLogs(store, opts);
    expect(calls).toBe(3);
    store.db.exec("UPDATE raw_mints SET tx_hash='same'");
    expect(findBaseSpinRewards(store.db).size).toBe(0);
    store.db.exec(
      "UPDATE raw_mints SET tx_hash=token_id, minted_at='2026-01-01T00:00:00Z'",
    );
    expect(findBaseSpinRewards(store.db).size).toBe(0);
  } finally {
    globalThis.fetch = original;
    store.close();
  }
});

it("refuses malformed log responses without recording coverage", async () => {
  const store = new IndexerStore(":memory:");
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      Response.json({ result: [{ blockNumber: start, topics: [] }] });
    await expect(
      turboSyncBaseLogs(store, { fromBlock: start, toBlock: start }),
    ).rejects.toThrow(/Malformed/);
    expect(store.getMergedSyncedRanges("base", "mints")).toEqual([]);
    expect(store.getMergedSyncedRanges("base", "spins")).toEqual([]);
  } finally {
    globalThis.fetch = original;
    store.close();
  }
});
