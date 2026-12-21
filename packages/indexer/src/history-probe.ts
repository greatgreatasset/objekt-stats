import { closeSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import {
  BASE_START_BLOCK,
  POLYGON_END_BLOCK,
  ZERO_TOPIC,
  topicToAddress,
} from "./constants.js";
import { fetchCosmoTokenMetadata } from "./cosmo-metadata.js";
import { checkLedger, networks, type Source } from "./history-ledger.js";
import {
  blockCall,
  header,
  historyRpc,
  quantity,
  type Rpc,
} from "./history-scan.js";

// Fixed review generation. The Abstract point lies after the last observed
// transfer and before the Base boundary. These are observations, not cutoffs.
const checkpoints: Record<Source, number> = {
  base: BASE_START_BLOCK - 1,
  abstract: 90214289,
  "polygon-triples": POLYGON_END_BLOCK,
  "polygon-artms": POLYGON_END_BLOCK,
};
const version = "objekt-stats/migration-review/1";
const word = (n: number) => n.toString(16).padStart(64, "0");
const legacyError = "ERC721: owner query for nonexistent token";
const absent =
  "0x08c379a0" +
  word(32) +
  word(legacyError.length) +
  Buffer.from(legacyError).toString("hex").padEnd(128, "0");

export function ownerResult(value: unknown, token: number) {
  if (
    typeof value === "string" &&
    /^0x0{24}[a-f0-9]{40}$/i.test(value) &&
    value !== ZERO_TOPIC
  )
    return { owner: topicToAddress(value), revert: null };
  const revert = (value as { revert?: unknown })?.revert;
  if (revert === absent || revert === "0x7e273289" + word(token))
    return { owner: null, revert };
  throw Error("Unexpected ownerOf response for token " + token);
}

function checkReview(db: DatabaseSync) {
  if (
    db.prepare("SELECT version FROM review_format").get()?.version !== version
  )
    throw Error("Unexpected migration review format");
}

export function openReview(file: string) {
  const ro = new DatabaseSync(file, { readOnly: true });
  try {
    checkReview(ro);
  } finally {
    ro.close();
  }
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout=10000");
  return db;
}

export function initializeReview(db: DatabaseSync) {
  db.exec(`
      CREATE TABLE review_format(version TEXT PRIMARY KEY);
      CREATE TABLE targets(token_id INTEGER PRIMARY KEY,cohort TEXT NOT NULL,artist TEXT NOT NULL,
        base_block INTEGER, earlier_chain TEXT,earlier_block INTEGER);
      CREATE TABLE snapshots(source TEXT PRIMARY KEY,contract TEXT NOT NULL,height INTEGER NOT NULL,
        hash TEXT NOT NULL,time INTEGER NOT NULL);
      CREATE TABLE ownership(source TEXT REFERENCES snapshots,token_id INTEGER REFERENCES targets,
        owner TEXT, revert TEXT, checked_at INTEGER NOT NULL DEFAULT(unixepoch()),
        CHECK((owner IS NULL)<>(revert IS NULL)),PRIMARY KEY(source,token_id)) WITHOUT ROWID;
      CREATE TABLE metadata(token_id INTEGER PRIMARY KEY,checked_at INTEGER,attempts INTEGER DEFAULT 0,
        status TEXT DEFAULT 'pending',payload TEXT);
    `);
  db.prepare("INSERT INTO review_format VALUES(?)").run(version);
}

export function createReview(ledger: string, lineage: string, file: string) {
  const input = new DatabaseSync(ledger, { readOnly: true });
  try {
    checkLedger(input);
  } finally {
    input.close();
  }
  closeSync(openSync(file, "wx", 0o600));
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout=10000");
    db.prepare("ATTACH DATABASE ? AS log").run(
      pathToFileURL(ledger).href + "?mode=ro",
    );
    db.prepare("ATTACH DATABASE ? AS h").run(
      pathToFileURL(lineage).href + "?mode=ro",
    );
    db.exec("BEGIN");
    initializeReview(db);
    db.exec(`
      INSERT INTO targets SELECT token_id,'prior',artist_id,block_number,prior_chain,prior_block
        FROM h.base_lineage WHERE prior_chain IS NOT NULL;
      INSERT INTO targets
        SELECT h.token_id,'late_abstract',h.artist_id,h.block_number,'abstract',e.block_number
        FROM log.events e CROSS JOIN h.base_lineage h ON h.token_id=e.token_id
        WHERE e.source='abstract' AND e.kind='mint' AND e.block_number>89684292 AND h.prior_chain IS NULL;

      -- Deterministic samples across artists, date and physical/digital strata.
      INSERT INTO targets
        SELECT token_id,'range_sample',artist_id,block_number,NULL,NULL FROM (
          SELECT *,row_number() OVER (PARTITION BY artist_id,substr(minted_at,1,10) ORDER BY token_id) AS rn
          FROM h.base_lineage WHERE evidence='within_prior_id_range'
            AND token_id NOT IN (SELECT token_id FROM targets)
        ) WHERE rn<=3;
      INSERT INTO targets
        SELECT token_id,'abstract_sample',artist_id,NULL,'abstract',block_number FROM (
          SELECT *,row_number() OVER (PARTITION BY artist_id,substr(collection_id,-1),substr(minted_at,1,7)
            ORDER BY token_id) AS rn FROM h.legacy_review
            WHERE below_boundary AND token_id NOT IN (SELECT token_id FROM targets)
        ) WHERE rn<=3;
      INSERT INTO metadata(token_id) SELECT token_id FROM h.legacy_review WHERE unresolved;
    `);
    const summary = db
      .prepare("SELECT cohort,count(*) n FROM targets GROUP BY 1")
      .all();
    db.exec("COMMIT");
    return summary;
  } finally {
    db.close();
  }
}

export async function probeOwners(
  db: DatabaseSync,
  source: Source,
  rpc: Rpc = historyRpc(networks[source].rpc),
) {
  checkReview(db);
  const { contract, id } = networks[source];
  const height = checkpoints[source];
  async function anchor() {
    const [chain, tip, block] = await rpc([
      { method: "eth_chainId", params: [] },
      blockCall("finalized"),
      blockCall(height),
    ]);
    if (quantity(chain) !== id || header(tip).height < height)
      throw Error("Wrong or unfinalized chain");
    const h = header(block, height);
    db.prepare(
      "INSERT INTO snapshots VALUES(?,?,?,?,?) ON CONFLICT(source) DO NOTHING",
    ).run(source, contract, height, h.hash, h.time);
    if (
      !db
        .prepare(
          "SELECT 1 FROM snapshots WHERE source=? AND contract=? AND height=? AND hash=? AND time=?",
        )
        .get(source, contract, height, h.hash, h.time)
    )
      throw Error("Changed owner checkpoint");
    return h;
  }
  await anchor();
  const rows = db
    .prepare(
      `SELECT token_id FROM targets
    WHERE (CASE WHEN ?='base' THEN base_block IS NOT NULL WHEN ?='abstract' THEN 1
      ELSE artist=? AND (cohort='abstract_sample' OR earlier_chain='polygon' OR token_id<9419276) END)
    AND NOT EXISTS (SELECT 1 FROM ownership o WHERE o.source=? AND o.token_id=targets.token_id)
    ORDER BY token_id`,
    )
    .all(source, source, source.slice("polygon-".length), source) as {
    token_id: number;
  }[];
  const put = db.prepare(
    "INSERT INTO ownership(source,token_id,owner,revert) VALUES(?,?,?,?)",
  );
  for (let i = 0; i < rows.length; i += 10) {
    const batch = rows.slice(i, i + 10);
    const results = await rpc(
      batch.map(({ token_id }) => ({
        method: "eth_call",
        params: [
          { to: contract, data: "0x6352211e" + word(token_id) },
          "0x" + height.toString(16),
        ],
      })),
    );
    const parsed = batch.map(({ token_id }, j) => ({
      token_id,
      ...ownerResult(results[j], token_id),
    }));
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const r of parsed) put.run(source, r.token_id, r.owner, r.revert);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  await anchor();
  return db
    .prepare(
      `SELECT cohort,count(*) n,count(owner) owners,count(revert) absent FROM ownership
    JOIN targets USING(token_id) WHERE source=? GROUP BY 1`,
    )
    .all(source);
}

export async function probeMetadata(
  db: DatabaseSync,
  fetcher = fetchCosmoTokenMetadata,
) {
  checkReview(db);
  const ids = db
    .prepare(
      `SELECT token_id FROM metadata WHERE payload IS NULL
    AND (checked_at IS NULL OR checked_at<=unixepoch()-3600) ORDER BY token_id`,
    )
    .all();
  const put = db.prepare(
    "UPDATE metadata SET checked_at=unixepoch(),attempts=attempts+1,status=?,payload=? WHERE token_id=?",
  );
  for (let i = 0; i < ids.length; i += 3) {
    const batch = await Promise.all(
      ids.slice(i, i + 3).map(async (row) => {
        const id = Number(row.token_id);
        const meta = await fetcher(id, { signal: AbortSignal.timeout(15000) });
        if (meta !== null && meta.tokenId !== id)
          throw Error("Mismatched token metadata");
        return { id, meta };
      }),
    );
    for (const { id, meta } of batch)
      put.run(
        meta ? "resolved" : "pending",
        meta ? JSON.stringify(meta) : null,
        id,
      );
  }
  return db.prepare("SELECT status,count(*) n FROM metadata GROUP BY 1").all();
}
