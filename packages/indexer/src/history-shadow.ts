import { closeSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import {
  ABSTRACT_FIRST_NATIVE_TOKEN_ID,
  ABSTRACT_START_BLOCK,
  BASE_START_BLOCK,
  POLYGON_END_BLOCK,
  POLYGON_START_BLOCK,
} from "./constants.js";

type Sources = { legacy: string; base: string };
type Range = { from_block: number; to_block: number };

// Opening IndexerStore would run schema upgrades against the inputs.
function attachSources(db: DatabaseSync, sources: Sources) {
  for (const name of ["legacy", "base"] as const) {
    const url = pathToFileURL(sources[name]);
    url.search = "?mode=ro";
    db.prepare(`ATTACH DATABASE ? AS ${name}`).run(url.href);
  }
}

const overlaps = `FROM base.raw_mints b CROSS JOIN legacy.raw_mints l
  WHERE l.token_id=b.token_id AND b.chain='base'`;

// The legacy additive exporter has no migration model. Refuse a known
// overlap before it opens a writable store or calls any metadata service.
export function rejectOverlappingExport(sources: Sources) {
  const db = new DatabaseSync(":memory:");
  try {
    attachSources(db, sources);
    if (db.prepare("SELECT 1 " + overlaps + " LIMIT 1").get())
      throw Error(
        "Base and legacy token IDs overlap. Run history-shadow and resolve migration evidence before adding totals.",
      );
  } finally {
    db.close();
  }
}

export function rangeEvidence(rows: Range[], start: number, end: number) {
  const gaps: Range[] = [];
  let next = start;
  let overlapBlocks = 0;
  for (const r of [...rows].sort((a, b) => a.from_block - b.from_block)) {
    if (
      !Number.isSafeInteger(r.from_block) ||
      !Number.isSafeInteger(r.to_block) ||
      r.from_block < 0 ||
      r.to_block < r.from_block
    )
      throw Error("Invalid scan range");
    const lo = Math.max(r.from_block, start),
      hi = Math.min(r.to_block, end);
    if (hi < lo) continue;
    if (next < lo) gaps.push({ from_block: next, to_block: lo - 1 });
    if (next > lo) overlapBlocks += Math.min(hi + 1, next) - lo;
    next = Math.max(next, hi + 1);
  }
  if (next <= end) gaps.push({ from_block: next, to_block: end });
  return { gaps, overlapBlocks };
}

const chains = [
  ["legacy", "polygon", POLYGON_START_BLOCK],
  ["legacy", "abstract", ABSTRACT_START_BLOCK],
  ["base", "base", BASE_START_BLOCK],
] as const;

type StreamStats = {
  n: number;
  firstBlock: number | null;
  lastBlock: number | null;
  firstAt: string | null;
  lastAt: string | null;
};
function summarizeStreams(db: DatabaseSync) {
  const streams: Array<
    StreamStats & {
      chain: string;
      kind: "mints" | "spins";
      start: number;
      end: number;
      claims: Range[];
    }
  > = [];
  for (const [src, chain, start] of chains) {
    for (const [kind, time] of [
      ["mints", "minted_at"],
      ["spins", "spun_at"],
    ] as const) {
      const ranges = db
        .prepare(
          `SELECT from_block,to_block FROM ${src}.synced_ranges WHERE chain=? AND kind=? ORDER BY from_block`,
        )
        .all(chain, kind) as Range[];
      // Both streams must cover at least the same observed interval.
      const data = db
        .prepare(
          `SELECT COUNT(*) n,min(block_number) firstBlock,max(block_number) lastBlock,
        min(${time}) firstAt,max(${time}) lastAt FROM ${src}.raw_${kind} NOT INDEXED WHERE chain=?`,
        )
        .get(chain) as StreamStats;
      const end = Math.max(
        start,
        chain === "polygon" ? POLYGON_END_BLOCK : 0,
        Number(data.lastBlock ?? 0),
        ranges.reduce((max, r) => Math.max(max, r.to_block), 0),
      );
      streams.push({
        chain,
        kind,
        ...data,
        start,
        end,
        claims: ranges,
      });
    }
  }
  return streams.map((s) => {
    const end = Math.max(
      ...streams
        .filter((peer) => peer.chain === s.chain)
        .map((peer) => peer.end),
    );
    return { ...s, end, ...rangeEvidence(s.claims, s.start, end) };
  });
}

// Private evidence for comparison only. One observation in each source
// can survive per token, so even matching collection IDs cannot prove how
// many earlier events were collapsed by the old indexer's conflict rule.
export function buildHistoryShadow(sources: Sources, output: string) {
  closeSync(openSync(output, "wx", 0o600));
  const db = new DatabaseSync(output);
  try {
    attachSources(db, sources);
    db.exec("BEGIN");
    // Pin both input snapshots before reading coverage and comparing events.
    db.prepare(
      "SELECT (SELECT max(token_id) FROM legacy.raw_mints),(SELECT max(token_id) FROM base.raw_mints)",
    ).get();
    if (
      db
        .prepare(
          "SELECT 1 FROM legacy.raw_mints WHERE chain NOT IN ('polygon','abstract') LIMIT 1",
        )
        .get() ||
      db
        .prepare("SELECT 1 FROM base.raw_mints WHERE chain <> 'base' LIMIT 1")
        .get()
    )
      throw Error("Unexpected chain in source");
    const streams = summarizeStreams(db);
    db.exec(`
      CREATE TABLE base_lineage AS
      SELECT b.token_id,b.tx_hash,b.block_number,b.minted_at,b.minter,
        c.artist_id,c.collection_id,l.chain AS prior_chain,l.tx_hash AS prior_tx,
        l.block_number AS prior_block,l.minted_at AS prior_at,l.minter AS prior_minter,
        old.artist_id AS prior_artist,old.collection_id AS prior_collection,
        CASE WHEN c.col_id IS NULL OR (l.token_id IS NOT NULL AND old.col_id IS NULL) THEN 'missing_metadata'
          WHEN l.token_id IS NOT NULL AND (old.collection_id<>c.collection_id OR old.artist_id<>c.artist_id) THEN 'metadata_conflict'
          WHEN l.token_id IS NOT NULL THEN 'matching_prior_card'
          WHEN b.token_id<=(SELECT max(token_id) FROM legacy.raw_mints) THEN 'within_prior_id_range'
          ELSE 'no_observed_prior' END AS evidence
      FROM base.raw_mints b
      LEFT JOIN base.token_collections t ON t.token_id=b.token_id
      LEFT JOIN base.collection_catalog c ON c.col_id=t.col_id
      LEFT JOIN legacy.raw_mints l ON l.token_id=b.token_id
      LEFT JOIN legacy.token_collections lt ON lt.token_id=l.token_id
      LEFT JOIN legacy.collection_catalog old ON old.col_id=lt.col_id;
      CREATE UNIQUE INDEX lineage_token ON base_lineage(token_id);
      CREATE TABLE legacy_review AS
      SELECT m.token_id,m.chain,m.block_number,m.minted_at,m.tx_hash,c.artist_id,c.collection_id,
        c.col_id IS NULL AS unresolved,
        m.chain='abstract' AND m.token_id<${ABSTRACT_FIRST_NATIVE_TOKEN_ID} AS below_boundary
      FROM legacy.raw_mints m NOT INDEXED
      LEFT JOIN legacy.token_collections t ON t.token_id=m.token_id
      LEFT JOIN legacy.collection_catalog c ON c.col_id=t.col_id
      WHERE c.col_id IS NULL OR (m.chain='abstract' AND m.token_id<${ABSTRACT_FIRST_NATIVE_TOKEN_ID});
      CREATE UNIQUE INDEX review_token ON legacy_review(token_id);
    `);
    const compared = Number(
      db.prepare("SELECT count(*) n FROM base_lineage").get()!.n,
    );
    if (
      !compared ||
      compared !==
        streams.find((s) => s.chain === "base" && s.kind === "mints")?.n
    )
      throw Error("Missing or duplicated Base observations");
    const hasSenders = !!db
      .prepare(
        "SELECT 1 FROM base.sqlite_schema WHERE type='table' AND name='base_spin_senders'",
      )
      .get();
    const summary = {
      status: "incomplete",
      streams,
      baseSpinsWithSender: hasSenders
        ? db
            .prepare(
              `SELECT count(*) n FROM base.raw_spins s
      JOIN base.base_spin_senders b USING(tx_hash,log_index) WHERE s.chain='base' AND length(b.wallet)=42`,
            )
            .get()!.n
        : 0,
      lineage: db
        .prepare(
          `SELECT evidence,artist_id,prior_chain,COUNT(*) n,
        SUM(CASE WHEN lower(minter)=lower(prior_minter) THEN 1 ELSE 0 END) same_recipient
        FROM base_lineage GROUP BY 1,2,3 ORDER BY 1,2,3`,
        )
        .all(),
      legacyReview: db
        .prepare(
          "SELECT chain,artist_id,unresolved,below_boundary,count(*) n FROM legacy_review GROUP BY 1,2,3,4 ORDER BY 1,2,3,4",
        )
        .all(),
    };
    db.exec("CREATE TABLE shadow_report (summary TEXT NOT NULL)");
    db.prepare("INSERT INTO shadow_report VALUES (?)").run(
      JSON.stringify(summary),
    );
    if (db.prepare("PRAGMA main.quick_check").get()?.quick_check !== "ok")
      throw Error("Shadow quick check failed");
    db.exec("COMMIT");
    return summary;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  } finally {
    db.close();
  }
}
