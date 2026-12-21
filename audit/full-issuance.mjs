// A new offline generation. Build the event history once, then bind card
// evidence in a second transaction after the public lookup queue is closed.
import { closeSync, openSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import {
  checkLedger,
  networks,
} from "../packages/indexer/src/history-ledger.ts";
import {
  BASE_ADDRESSES,
  BASE_START_BLOCK,
} from "../packages/indexer/src/constants.ts";
import { digest, reject } from "./custody.mjs";
import { addCards } from "./projection-cards.mjs";

const version = "objekt-stats/full-issuance/1";
const { NULL: zero, SPIN: spin } = BASE_ADDRESSES;

function attach(db, name, path) {
  db.prepare("ATTACH DATABASE ? AS " + name).run(frozenSource(path));
}
const value = (db, sql) => Object.values(db.prepare(sql).get())[0];

async function identify(files) {
  const hashes = {};
  for (const [key, path] of Object.entries(files)) {
    frozenSource(path);
    hashes[key] = await digest(path);
  }
  return hashes;
}

function inputs(db, hashes) {
  checkLedger(db);
  const current = db.prepare("SELECT * FROM custody.inputs").get();
  const previous = JSON.parse(value(db, "SELECT summary FROM review.findings"));
  if (
    current?.events !== hashes.logs ||
    current.comparison !== previous.hashes.comparison ||
    previous.hashes.logs !== hashes.logs ||
    previous.hashes.custody !== hashes.custody
  )
    throw Error("Ledger, custody and review are from different generations");
  reject(
    db,
    `SELECT 1 WHERE (SELECT count(*) FROM custody.coverage)<>12
    OR EXISTS(SELECT 1 FROM custody.coverage WHERE missing_blocks<>0 OR gaps<>'[]')
    OR EXISTS(SELECT * FROM logs.contracts EXCEPT SELECT * FROM custody.contracts)
    OR EXISTS(SELECT * FROM custody.contracts EXCEPT SELECT * FROM logs.contracts)`,
    "Unverified replay",
  );
  db.exec(`
    CREATE TABLE manifest(format TEXT PRIMARY KEY,stage TEXT NOT NULL,hashes TEXT NOT NULL,
      built_at INTEGER NOT NULL,sealed_at INTEGER,status TEXT NOT NULL CHECK(status='incomplete')) STRICT;
    CREATE TABLE contracts AS SELECT * FROM logs.contracts;
    CREATE UNIQUE INDEX by_source ON contracts(source);
    CREATE TABLE coverage AS SELECT * FROM custody.coverage;
    CREATE TABLE pair_review AS SELECT * FROM review.pairs;
    CREATE UNIQUE INDEX pair_token ON pair_review(token_id);
    CREATE TABLE recipient_support AS SELECT * FROM review.recipient_support;
    CREATE TABLE review_groups AS SELECT * FROM review.groups;
    CREATE UNIQUE INDEX group_token ON review_groups(token_id,cohort);
    CREATE TABLE stream_counts(source TEXT PRIMARY KEY,mints INTEGER,spins INTEGER,others INTEGER,
        burned INTEGER,positions INTEGER) STRICT;
    -- Only presence and ordering evidence is aggregated per numeric ID.
    CREATE TABLE lineage(token_id INTEGER PRIMARY KEY,triples INTEGER,artms INTEGER,abstract INTEGER,base INTEGER,
      earliest INTEGER NOT NULL,tied INTEGER NOT NULL) STRICT;
    -- Store the variable address: mint recipient or Spin sender. The other
    -- address is checked before insertion and reconstructed by the view.
    CREATE TABLE events(source TEXT,block_number INTEGER,log_index INTEGER,token_id INTEGER NOT NULL,
      block_time INTEGER NOT NULL,block_hash BLOB NOT NULL CHECK(length(block_hash)=32),
      tx_hash BLOB NOT NULL CHECK(length(tx_hash)=32),is_spin INTEGER NOT NULL CHECK(is_spin IN (0,1)),
      wallet BLOB NOT NULL CHECK(length(wallet)=20),last_block INTEGER,last_log INTEGER,
      PRIMARY KEY(source,block_number,log_index)) STRICT, WITHOUT ROWID;
  `);
  db.prepare(
    "INSERT INTO manifest VALUES(?, 'building',?,unixepoch(),NULL,'incomplete')",
  ).run(version, JSON.stringify({ ...previous.hashes, ...hashes }));
}

// Read each contract in event order. A temporary lookup avoids random reads
// against the multi-GB custody file. A missing header or bad pointer fails
// the entire generation. The original ledger retains ordinary transfers.
function projectSource(db, source) {
  const chain = networks[source].chain;
  const counts = db
    .prepare(
      `SELECT sum(n) FILTER(WHERE kind='mint') AS mints,
    sum(n) FILTER(WHERE kind='spin') AS spins,sum(n) FILTER(WHERE kind='other') AS others
    FROM logs.scans WHERE source=?`,
    )
    .get(source);
  db.exec(`CREATE TABLE work.expected(token_id INTEGER PRIMARY KEY,first_block INTEGER,first_log INTEGER,
      recipient TEXT,last_block INTEGER,last_log INTEGER,spins INTEGER,events INTEGER,burned INTEGER,
      valid INTEGER CHECK(valid=1)) STRICT`);
  db.prepare(
    `INSERT INTO work.expected SELECT token_id,first_block,first_log,first_recipient,
    last_block,last_log,spins,events,holder IS NULL,mints=1 AND breaks=0 AND valid=1
    FROM custody.positions WHERE source=?`,
  ).run(source);
  const actual = db
    .prepare(
      `SELECT count(*) AS positions,coalesce(sum(spins),0) AS spins,
    coalesce(sum(events),0) AS events,coalesce(sum(burned),0) AS burned FROM work.expected`,
    )
    .get();
  if (
    actual.positions !== counts.mints ||
    actual.spins !== counts.spins ||
    actual.events !== counts.mints + counts.spins + counts.others
  )
    throw Error("Position or receipt total mismatch: " + source);
  db.prepare("INSERT INTO stream_counts VALUES(?,?,?,?,?,?)").run(
    source,
    counts.mints,
    counts.spins,
    counts.others,
    actual.burned,
    actual.positions,
  );
  const n = db
    .prepare(
      `INSERT INTO events
    SELECT e.source,e.block_number,e.log_index,e.token_id,b.time,unhex(substr(b.hash,3)),unhex(substr(e.tx_hash,3)),
      e.kind='spin',unhex(substr(CASE WHEN e.kind='spin' THEN e.sender ELSE e.recipient END,3)),
      CASE WHEN e.kind='mint' THEN p.last_block END,CASE WHEN e.kind='mint' THEN p.last_log END
    FROM logs.events e CROSS JOIN logs.blocks b ON b.chain=? AND b.height=e.block_number
      CROSS JOIN work.expected p ON p.token_id=e.token_id
    WHERE e.source=? AND e.kind IN ('mint','spin') AND (
      (e.kind='mint' AND e.sender=? AND e.recipient=p.recipient AND e.block_number=p.first_block AND e.log_index=p.first_log)
      OR (e.kind='spin' AND e.sender<>? AND e.recipient=?))
    ORDER BY e.block_number,e.log_index`,
    )
    .run(chain, source, zero, zero, spin).changes;
  if (n !== counts.mints + counts.spins)
    throw Error("Missing mint pointer, Spin or header: " + source);
  db.prepare(
    `INSERT INTO lineage
    SELECT p.token_id,?='polygon-triples',?='polygon-artms',?='abstract',?='base',b.time,1
    FROM work.expected p LEFT JOIN logs.blocks b ON b.chain=? AND b.height=p.first_block
    WHERE true ON CONFLICT(token_id) DO UPDATE SET
      triples=triples+excluded.triples,artms=artms+excluded.artms,
      abstract=abstract+excluded.abstract,base=base+excluded.base,
      tied=CASE WHEN excluded.earliest<earliest THEN 1 WHEN excluded.earliest=earliest THEN tied+1 ELSE tied END,
      earliest=min(earliest,excluded.earliest)`,
  ).run(source, source, source, source, chain);
  db.exec("DROP TABLE work.expected");
}

function observations(db) {
  db.exec(`
    CREATE INDEX event_token ON events(token_id);
    CREATE VIEW evidence AS SELECT e.source,c.chain,c.chain_id,c.contract,e.token_id,e.block_number,e.log_index,
      '0x'||lower(hex(e.block_hash)) AS block_hash,e.block_time,'0x'||lower(hex(e.tx_hash)) AS tx_hash,
      CASE WHEN e.is_spin THEN 'spin' ELSE 'mint' END AS kind,
      CASE WHEN e.is_spin THEN '0x'||lower(hex(e.wallet)) ELSE '${zero}' END AS sender,
      CASE WHEN e.is_spin THEN '${spin}' ELSE '0x'||lower(hex(e.wallet)) END AS recipient,
      e.last_block,e.last_log
    FROM events e JOIN contracts c USING(source);
    -- Role describes a zero-address event. Ambiguous pairs keep both logs.
    -- No role asserts payment, identity, original issuance or Spin rewards.
    CREATE VIEW mint_roles AS SELECT e.source,e.block_number,e.log_index,e.token_id,e.block_time,
      CASE WHEN e.source IN ('polygon-triples','polygon-artms') AND l.triples AND l.artms
          THEN CASE WHEN e.source=p.first_source THEN 'polygon_pair_first' ELSE 'polygon_pair_second' END
        WHEN e.source='base' AND e.block_number<${BASE_START_BLOCK}
          THEN CASE WHEN l.triples+l.artms+l.abstract=0 THEN 'opening_without_prior'
            WHEN l.earliest<e.block_time THEN 'opening_with_prior' ELSE 'ambiguous_order' END
        WHEN l.earliest<e.block_time THEN 'repeated_mint'
        WHEN l.tied>1 THEN 'ambiguous_order'
        ELSE 'first_observed' END AS role
      FROM events e JOIN lineage l USING(token_id) LEFT JOIN pair_review p USING(token_id)
      WHERE NOT e.is_spin;
    CREATE TABLE intersections AS SELECT triples,artms,abstract,base,count(*) AS ids
      FROM lineage GROUP BY 1,2,3,4;
    CREATE TABLE role_counts AS SELECT source,role,count(*) AS n FROM mint_roles GROUP BY 1,2;
  `);
  reject(
    db,
    `SELECT 1 WHERE EXISTS (SELECT * FROM intersections EXCEPT SELECT * FROM review.intersections)
    OR EXISTS (SELECT * FROM review.intersections EXCEPT SELECT * FROM intersections)
    OR (SELECT sum(n) FROM role_counts) IS NOT (SELECT sum(mints) FROM stream_counts)
    OR (SELECT coalesce(sum(ids),0) FROM intersections WHERE triples AND artms) IS NOT (SELECT count(*) FROM pair_review)
    OR (SELECT coalesce(sum(n),0) FROM role_counts WHERE role='opening_without_prior')
      IS NOT (SELECT count(*) FROM review_groups WHERE cohort='opening_without_prior')`,
    "Contract intersections or review populations changed",
  );
  reject(
    db,
    `SELECT 1 FROM review.evidence r WHERE r.kind IN ('mint','spin') AND NOT EXISTS(
      SELECT 1 FROM evidence e WHERE e.source=r.source AND e.block_number=r.block_number AND e.log_index=r.log_index AND
      (e.token_id,e.kind,e.chain,e.contract,e.block_time,e.block_hash,e.tx_hash,e.sender,e.recipient)
        IS (r.token_id,r.kind,r.chain,r.contract,r.block_time,r.block_hash,r.tx_hash,r.sender,r.recipient)) LIMIT 1`,
    "Scoped log mismatch",
  );
  reject(
    db,
    `SELECT 1 FROM review.issuance r WHERE NOT EXISTS(SELECT 1 FROM mint_roles m WHERE
      m.source=r.source AND m.block_number=r.block_number AND m.log_index=r.log_index
      AND m.token_id=r.token_id AND m.role=r.role) LIMIT 1`,
    "Scoped role mismatch",
  );
}

export async function build(logs, custody, review, out, progress = () => {}) {
  const files = { logs, custody, review };
  const hashes = await identify(files);
  closeSync(openSync(out, "wx", 0o600));
  const db = new DatabaseSync(out);
  try {
    db.exec(
      "PRAGMA page_size=16384; PRAGMA cache_size=-1048576; PRAGMA temp_store=FILE;",
    );
    for (const [name, path] of Object.entries(files)) attach(db, name, path);
    db.exec(`ATTACH DATABASE ':memory:' AS work;
      PRAGMA logs.cache_size=-983040; PRAGMA logs.mmap_size=2147418112;
      PRAGMA custody.mmap_size=2147418112; PRAGMA temp.cache_size=-131072; BEGIN`);
    inputs(db, hashes);
    for (const source of Object.keys(networks)) {
      projectSource(db, source);
      progress("Projected " + source);
    }
    observations(db);
    progress("Matched historical review");
    if (value(db, "PRAGMA main.quick_check") !== "ok")
      throw Error("Failed event integrity check");
    db.exec("UPDATE manifest SET stage='awaiting_metadata'; COMMIT");
    return db.prepare("SELECT * FROM role_counts").all();
  } finally {
    db.close();
  }
}

function pending(db) {
  const manifest = db.prepare("SELECT * FROM manifest").get();
  if (
    manifest?.format !== version ||
    manifest.stage !== "awaiting_metadata" ||
    manifest.sealed_at !== null
  )
    throw Error("Expected an unsealed event projection");
  return JSON.parse(manifest.hashes);
}

// Only transition a projection created above, once. The queue must be
// stopped. No closed generation can be reopened to refresh its metadata.
export async function seal(
  projection,
  review,
  queue,
  legacy = "data/raw/indexer.sqlite",
  base = "data/raw/base-backfill.sqlite",
) {
  const input = new DatabaseSync(":memory:");
  let expected;
  try {
    attach(input, "draft", projection);
    expected = pending(input);
  } finally {
    input.close();
  }
  const files = { review, queue, legacy, base };
  const hashes = await identify(files);
  for (const name of ["review", "legacy", "base"])
    if (hashes[name] !== expected[name])
      throw Error("Wrong " + name + " for this projection");
  const db = new DatabaseSync(projection);
  try {
    for (const [name, path] of Object.entries(files)) attach(db, name, path);
    db.exec(`PRAGMA cache_size=-1048576; PRAGMA temp.cache_size=-131072; PRAGMA legacy.mmap_size=2147418112;
      PRAGMA base.mmap_size=2147418112; PRAGMA queue.mmap_size=2147418112; BEGIN IMMEDIATE`);
    if (JSON.stringify(pending(db)) !== JSON.stringify(expected))
      throw Error("Changed projection");
    addCards(db);
    db.prepare(
      "UPDATE manifest SET stage='sealed',sealed_at=unixepoch(),hashes=?",
    ).run(JSON.stringify({ ...expected, ...hashes }));
    const summary = {
      status: "incomplete",
      cards: value(db, "SELECT count(*) FROM cards"),
      records: db.prepare("SELECT * FROM card_counts").all(),
      lookups: db.prepare("SELECT * FROM lookup_counts").all(),
    };
    db.exec("COMMIT");
    return summary;
  } finally {
    db.close();
  }
}

export function diagnostics(projection) {
  const db = new DatabaseSync(":memory:");
  try {
    attach(db, "sealed", projection);
    db.exec(
      "PRAGMA query_only=ON; PRAGMA sealed.mmap_size=2147418112; PRAGMA sealed.cache_size=-196608",
    );
    const state = db.prepare("SELECT * FROM manifest").get();
    if (state?.format !== version || state.stage !== "sealed")
      throw Error("Unsealed projection");
    const sql = readFileSync(
      new URL("./full-issuance.sql", import.meta.url),
      "utf8",
    );
    const [reports, checks] = sql.split("-- Exceptions:");
    const run = (part) =>
      part
        .replace(/^--.*$/gm, "")
        .split(";")
        .filter((x) => x.trim())
        .map((x) => db.prepare(x).all());
    const rows = run(reports);
    const errors = run("--" + checks).flat();
    if (errors.length)
      throw Error("Projection exceptions: " + JSON.stringify(errors));
    return rows;
  } finally {
    db.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === "build" && args.length === 4)
    console.log(await build(...args, console.error));
  else if (mode === "seal" && [3, 5].includes(args.length))
    console.log(JSON.stringify(await seal(...args), null, 2));
  else if (mode === "read" && args.length === 1)
    console.log(JSON.stringify(diagnostics(args[0]), null, 2));
  else
    throw Error(
      "Pass build EVENTS CUSTODY REVIEW NEW, seal PROJECTION REVIEW QUEUE [LEGACY BASE], or read PROJECTION",
    );
}
