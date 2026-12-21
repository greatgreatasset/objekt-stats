import { closeSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  ABSTRACT_ADDRESSES,
  ABSTRACT_CHAIN_ID,
  BASE_ADDRESSES,
  BASE_CHAIN_ID,
  POLYGON_ADDRESSES,
  POLYGON_CHAIN_ID,
  DEFAULT_ENDPOINTS,
} from "./constants.js";
import { rangeEvidence } from "./history-shadow.js";

export const networks = {
  base: {
    chain: "base",
    id: BASE_CHAIN_ID,
    contract: BASE_ADDRESSES.OBJEKT,
    rpc: DEFAULT_ENDPOINTS.baseRpc,
  },
  abstract: {
    chain: "abstract",
    id: ABSTRACT_CHAIN_ID,
    contract: ABSTRACT_ADDRESSES.OBJEKT,
    rpc: DEFAULT_ENDPOINTS.abstractRpc,
  },
  "polygon-triples": {
    chain: "polygon",
    id: POLYGON_CHAIN_ID,
    contract: POLYGON_ADDRESSES.OBJEKT,
    rpc: DEFAULT_ENDPOINTS.polygonRpc,
  },
  "polygon-artms": {
    chain: "polygon",
    id: POLYGON_CHAIN_ID,
    contract: POLYGON_ADDRESSES.OBJEKT_ARTMS,
    rpc: DEFAULT_ENDPOINTS.polygonRpc,
  },
} as const;
export type Source = keyof typeof networks;
export const kinds = ["mint", "spin", "other"] as const;
export type Kind = (typeof kinds)[number];
export type Span = { from_block: number; to_block: number };
export type Header = { height: number; hash: string; time: number };
export type Transfer = {
  block: Header;
  tx: string;
  index: number;
  sender: string;
  recipient: string;
  token: number;
  kind: Kind;
};
export type Page = Span & { first: Header; last: Header; events: Transfer[] };
type Receipt = Span & { kind: Kind; n: number };

const format = "objekt-stats/transfer-ledger/1";

function initialize(db: DatabaseSync) {
  db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE ledger_format(version TEXT PRIMARY KEY) STRICT;
    CREATE TABLE contracts(source TEXT PRIMARY KEY,chain TEXT NOT NULL,chain_id INTEGER NOT NULL,
      contract TEXT NOT NULL,UNIQUE(chain,contract)) STRICT;
    CREATE TABLE blocks(chain TEXT NOT NULL,height INTEGER NOT NULL,hash TEXT NOT NULL,time INTEGER NOT NULL,
      PRIMARY KEY(chain,height)) STRICT, WITHOUT ROWID;
    CREATE TABLE events(source TEXT REFERENCES contracts,block_number INTEGER,log_index INTEGER,
      kind TEXT NOT NULL CHECK(kind IN ('mint','spin','other')),tx_hash TEXT NOT NULL,
      sender TEXT NOT NULL,recipient TEXT NOT NULL,token_id INTEGER NOT NULL,
      PRIMARY KEY(source,block_number,log_index), UNIQUE(source,tx_hash,log_index)) STRICT, WITHOUT ROWID;
    CREATE INDEX events_token ON events(token_id);
    CREATE VIEW transfers AS
      SELECT e.*,c.chain,c.contract,b.hash AS block_hash,b.time AS block_time
      FROM events e JOIN contracts c USING(source)
      JOIN blocks b ON b.chain=c.chain AND b.height=e.block_number;
    CREATE TABLE scans(source TEXT REFERENCES contracts,kind TEXT CHECK(kind IN ('mint','spin','other')),
      from_block INTEGER CHECK(from_block>=0),to_block INTEGER NOT NULL CHECK(to_block>=from_block),
      n INTEGER NOT NULL CHECK(n>=0), finalized_height INTEGER NOT NULL CHECK(finalized_height>=to_block),
      scanned_at INTEGER NOT NULL DEFAULT(unixepoch()),
      PRIMARY KEY(source,kind,from_block)) STRICT, WITHOUT ROWID;
    CREATE TRIGGER disjoint BEFORE INSERT ON scans WHEN EXISTS (
      SELECT 1 FROM scans WHERE source=new.source AND kind=new.kind
        AND from_block<=new.to_block AND to_block>=new.from_block
    ) BEGIN SELECT RAISE(ABORT,'Overlapping scan'); END;
  `);
  db.prepare("INSERT INTO ledger_format VALUES(?)").run(format);
  for (const [name, c] of Object.entries(networks))
    db.prepare("INSERT INTO contracts VALUES(?,?,?,?)").run(
      name,
      c.chain,
      c.id,
      c.contract,
    );
  db.exec("COMMIT");
}

export function checkLedger(db: DatabaseSync) {
  if (db.prepare("SELECT version FROM ledger_format").get()?.version !== format)
    throw Error("Wrong history ledger format");
  for (const [name, c] of Object.entries(networks))
    if (
      !db
        .prepare(
          "SELECT 1 FROM contracts WHERE source=? AND chain=? AND chain_id=? AND contract=?",
        )
        .get(name, c.chain, c.id, c.contract)
    )
      throw Error("Wrong history contract: " + name);
}

export function openLedger(file: string, resume = false) {
  // Reject arbitrary databases before even opening a writable connection.
  if (resume) {
    const input = new DatabaseSync(file, { readOnly: true });
    try {
      input.exec("PRAGMA busy_timeout=10000");
      checkLedger(input);
    } finally {
      input.close();
    }
  } else closeSync(openSync(file, "wx", 0o600));
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout=10000; PRAGMA cache_size=-65536");
    if (!resume) initialize(db);
    checkLedger(db);
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}

export function receipts(
  db: DatabaseSync,
  source: Source,
  kind: Kind,
  span: Span,
) {
  const rows = db
    .prepare(
      `SELECT kind,from_block,to_block,n FROM scans
    WHERE source=? AND kind=? AND to_block>=? AND from_block<=? ORDER BY from_block`,
    )
    .all(source, kind, span.from_block, span.to_block) as Receipt[];
  const evidence = rangeEvidence(rows, span.from_block, span.to_block);
  if (evidence.overlapBlocks) throw Error("Overlapping stored ranges");
  return { rows, gaps: evidence.gaps };
}

export function checkHeaders(
  db: DatabaseSync,
  source: Source,
  headers: Header[],
  required: boolean,
) {
  const get = db.prepare(
    "SELECT hash,time FROM blocks WHERE chain=? AND height=?",
  );
  for (const h of headers) {
    const row = get.get(networks[source].chain, h.height);
    if (
      (!row && required) ||
      (row && (row.hash !== h.hash || row.time !== h.time))
    )
      throw Error("Missing or changed checkpoint at " + h.height);
  }
}

export class NeedHeaders extends Error {
  constructor(readonly heights: number[]) {
    super("Missing split range headers");
  }
}

// A page is one complete RPC response. A writer racing us can have filled
// part of the range. Compare every overlapping event, including omissions,
// and reserve only disjoint gaps in the same transaction as their events.
export function savePage(
  db: DatabaseSync,
  source: Source,
  streams: readonly Kind[],
  page: Page,
  finalized: number,
  extra: Header[] = [],
) {
  const { first, last, events } = page;
  const chain = networks[source].chain;
  if (
    first.height !== page.from_block ||
    last.height !== page.to_block ||
    first.height > last.height ||
    events.some(
      (e) =>
        e.block.height < first.height ||
        e.block.height > last.height ||
        !streams.includes(e.kind),
    )
  )
    throw Error("Transfer or header outside page");
  db.exec("BEGIN IMMEDIATE");
  try {
    // Endpoints of a gap can move inside an already fetched page. Even
    // blocks with zero events need independently fetched hash checkpoints.
    const plans = streams.map((kind) => ({
      kind,
      ...receipts(db, source, kind, page),
    }));
    const required = new Set(
      plans.flatMap((p) => p.gaps.flatMap((g) => [g.from_block, g.to_block])),
    );
    for (const h of [first, last, ...extra]) required.delete(h.height);
    if (required.size) throw new NeedHeaders([...required]);
    const putBlock = db.prepare(
      "INSERT INTO blocks VALUES(?,?,?,?) ON CONFLICT(chain,height) DO NOTHING",
    );
    const stored = db.prepare(
      "SELECT hash,time FROM blocks WHERE chain=? AND height=?",
    );
    const put = db.prepare("INSERT INTO events VALUES(?,?,?,?,?,?,?,?)");
    const save = (h: Header) => {
      if (putBlock.run(chain, h.height, h.hash, h.time).changes) return;
      const prior = stored.get(chain, h.height);
      if (prior?.hash !== h.hash || prior.time !== h.time)
        throw Error("Changed block at " + h.height);
    };
    save(first);
    save(last);
    for (const h of extra) save(h);
    const scan = db.prepare(
      "INSERT INTO scans(source,kind,from_block,to_block,n,finalized_height) VALUES(?,?,?,?,?,?)",
    );
    const previous =
      db.prepare(`SELECT block_number,log_index,tx_hash,sender,recipient,token_id FROM events
      WHERE source=? AND block_number BETWEEN ? AND ? AND kind=? ORDER BY block_number,log_index`);
    const blocks = new Set<number>();
    for (const { kind, rows, gaps } of plans) {
      const selected = events.filter((e) => e.kind === kind);
      for (const r of rows) {
        const lo = Math.max(r.from_block, page.from_block),
          hi = Math.min(r.to_block, page.to_block);
        const old = previous.all(source, lo, hi, kind);
        const fresh = selected.filter(
          (e) => e.block.height >= lo && e.block.height <= hi,
        );
        if (
          old.length !== fresh.length ||
          old.some((o, i) => {
            const e = fresh[i]!;
            save(e.block);
            return (
              o.block_number !== e.block.height ||
              o.log_index !== e.index ||
              o.tx_hash !== e.tx ||
              o.sender !== e.sender ||
              o.recipient !== e.recipient ||
              o.token_id !== e.token
            );
          })
        )
          throw Error("Conflicting replay");
      }
      for (const gap of gaps) {
        let n = 0;
        for (const e of selected) {
          const height = e.block.height;
          if (height < gap.from_block || height > gap.to_block) continue;
          if (!blocks.has(height)) {
            save(e.block);
            blocks.add(height);
          }
          put.run(
            source,
            height,
            e.index,
            e.kind,
            e.tx,
            e.sender,
            e.recipient,
            e.token,
          );
          n++;
        }
        scan.run(source, kind, gap.from_block, gap.to_block, n, finalized);
      }
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
