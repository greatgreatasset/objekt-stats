// Offline replay of one closed, complete ledger. The original Transfer logs
// remain authoritative. Position pointers are relative to its exact digest.
import { createHash } from "node:crypto";
import { closeSync, createReadStream, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import {
  checkLedger,
  kinds,
  networks,
  receipts,
} from "../packages/indexer/src/history-ledger.ts";
import {
  ABSTRACT_START_BLOCK,
  BASE_ADDRESSES,
  POLYGON_ARTMS_START_BLOCK,
  POLYGON_END_BLOCK,
  POLYGON_START_BLOCK,
} from "../packages/indexer/src/constants.ts";

const windows = {
  "polygon-triples": [POLYGON_START_BLOCK, POLYGON_END_BLOCK],
  "polygon-artms": [POLYGON_ARTMS_START_BLOCK, POLYGON_END_BLOCK],
  abstract: [ABSTRACT_START_BLOCK, 90339000],
  base: [62393121, 71790000],
};

export async function digest(file) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file, {
    highWaterMark: 4 * 1024 * 1024,
  }))
    hash.update(bytes);
  return hash.digest("hex");
}

export function reject(db, sql, reason) {
  if (db.prepare(sql).get()) throw Error(reason);
}

// All inputs are stopped and immutable, including SQLite sidecars. A failed
// run may leave an empty file. A rerun always needs a fresh destination.
export function shadow(inputs, out, run) {
  const uris = Object.entries(inputs).map(([name, path]) => [
    name,
    frozenSource(path),
  ]);
  closeSync(openSync(out, "wx", 0o600));
  const db = new DatabaseSync(out);
  try {
    for (const [name, uri] of uris)
      db.prepare("ATTACH DATABASE ? AS " + name).run(uri);
    db.exec("PRAGMA cache_size=-786432; PRAGMA logs.cache_size=-131072; BEGIN");
    const result = run(db);
    if (db.prepare("PRAGMA main.quick_check").get().quick_check !== "ok")
      throw Error("Failed shadow check");
    db.exec("COMMIT");
    return result;
  } finally {
    db.close();
  }
}

function verifyWindows(events, db) {
  const input = new DatabaseSync(":memory:");
  try {
    input.prepare("ATTACH DATABASE ? AS ledger").run(frozenSource(events));
    checkLedger(input);
    const rows = db.prepare("SELECT * FROM comparison.coverage").all();
    if (rows.length !== Object.keys(windows).length * kinds.length)
      throw Error("Unexpected coverage");
    for (const [source, [from_block, to_block]] of Object.entries(windows)) {
      for (const kind of kinds) {
        const { rows: pages, gaps } = receipts(input, source, kind, {
          from_block,
          to_block,
        });
        const row = rows.find((r) => r.source === source && r.kind === kind);
        if (
          gaps.length ||
          row?.first_block !== from_block ||
          row.last_block !== to_block ||
          row.pages !== pages.length ||
          row.missing_blocks !== 0 ||
          row.gaps !== "[]"
        )
          throw Error(
            "Incomplete or mismatched coverage for " + source + " " + kind,
          );
      }
    }
  } finally {
    input.close();
  }
  reject(
    db,
    `SELECT 1 FROM logs.scans s LEFT JOIN logs.contracts c USING(source)
    LEFT JOIN logs.blocks a ON a.chain=c.chain AND a.height=s.from_block
    LEFT JOIN logs.blocks b ON b.chain=c.chain AND b.height=s.to_block
    WHERE a.hash IS NULL OR b.hash IS NULL OR b.time<a.time OR s.to_block>s.finalized_height OR
      s.n<>(SELECT count(*) FROM logs.events e WHERE e.source=s.source AND e.kind=s.kind
            AND e.block_number BETWEEN s.from_block AND s.to_block) LIMIT 1`,
    "Invalid scan receipt",
  );
}

export async function replay(events, comparison, out, progress = () => {}) {
  const hashes = {
    events: await digest(events),
    comparison: await digest(comparison),
  };
  return shadow({ logs: events, comparison }, out, (db) => {
    verifyWindows(events, db);
    progress("Checked scan receipts");
    db.exec(`
      CREATE TABLE inputs(events TEXT NOT NULL,comparison TEXT NOT NULL);
      CREATE TABLE coverage AS SELECT * FROM comparison.coverage;
      CREATE TABLE contracts AS SELECT * FROM logs.contracts;
      CREATE TABLE positions(
        source TEXT,token_id INTEGER,first_block INTEGER,first_log INTEGER,first_recipient TEXT,
        first_sender TEXT,last_block INTEGER,last_log INTEGER,holder TEXT,
        events INTEGER,mints INTEGER,spins INTEGER,breaks INTEGER,valid INTEGER CHECK(valid=1),
        PRIMARY KEY(source,token_id)
      ) STRICT, WITHOUT ROWID;
    `);
    db.prepare("INSERT INTO inputs VALUES(?,?)").run(
      hashes.events,
      hashes.comparison,
    );
    // SQLite consumes each stream in block and log order. At insert time
    // excluded.first_sender is the incoming event's sender. NULL denotes the
    // zero address on either side, including a burn followed by a new mint.
    // Never repair a broken chain by replacing the earlier evidence.
    for (const [source, [start, end]] of Object.entries(windows)) {
      const { NULL: zero, SPIN: spin } = BASE_ADDRESSES;
      db.prepare(
        `
        INSERT INTO positions
        SELECT source,token_id,block_number,log_index,recipient,nullif(sender,?),
          block_number,log_index,nullif(recipient,?),1,kind='mint',kind='spin',kind<>'mint',
          b.hash IS NOT NULL AND kind=CASE WHEN sender=? THEN 'mint' WHEN recipient=? THEN 'spin' ELSE 'other' END
        FROM logs.events e LEFT JOIN logs.blocks b ON b.chain=? AND b.height=e.block_number
        WHERE e.source=? AND e.block_number BETWEEN ? AND ? ORDER BY e.block_number,e.log_index
        ON CONFLICT(source,token_id) DO UPDATE SET
          last_block=excluded.last_block,last_log=excluded.last_log,holder=excluded.holder,
          events=events+1,mints=mints+excluded.mints,spins=spins+excluded.spins,
          breaks=breaks+(holder IS NOT excluded.first_sender),
          valid=excluded.valid AND (last_block,last_log)<(excluded.last_block,excluded.last_log)
      `,
      ).run(zero, zero, zero, spin, networks[source].chain, source, start, end);
      progress("Replayed " + source);
    }
    const result = db
      .prepare(
        `SELECT source,count(*) AS tokens,sum(events) AS events,
      sum(mints) AS mints,sum(spins) AS spins,sum(holder IS NULL) AS burned,
      sum(mints<>1) AS atypical_mints,sum(breaks>0) AS broken_paths
      FROM positions GROUP BY source`,
      )
      .all();
    const count = result.reduce((n, row) => n + row.events, 0);
    if (
      count !== db.prepare("SELECT count(*) AS n FROM logs.events").get().n ||
      count !== db.prepare("SELECT sum(n) AS n FROM logs.scans").get().n
    )
      throw Error("Unclaimed or out-of-window events");
    return { ...hashes, streams: result };
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv.length !== 5) throw Error("Pass EVENTS COMPARISON NEW");
  console.log(
    JSON.stringify(
      await replay(...process.argv.slice(2), console.error),
      null,
      2,
    ),
  );
}
