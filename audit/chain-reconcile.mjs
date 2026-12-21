// Private, local-only evidence report. Run after stopping all ledger writers.
// node --import tsx audit/chain-reconcile.mjs EVENTS LINEAGE OWNERS NEW [LEGACY BASE]
import { closeSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import {
  checkLedger,
  kinds,
  receipts,
} from "../packages/indexer/src/history-ledger.ts";
import {
  BASE_START_BLOCK,
  BASE_ADDRESSES,
  ABSTRACT_START_BLOCK,
  POLYGON_START_BLOCK,
  POLYGON_ARTMS_START_BLOCK,
  POLYGON_END_BLOCK,
} from "../packages/indexer/src/constants.ts";

function coverage(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    checkLedger(db);
    const rows = [];
    // base_mints and base_spins below include extensions. Report gaps in
    // every stream up to the furthest receipt, even a single-stream scan.
    const baseThrough = db
      .prepare("SELECT max(to_block) AS height FROM scans WHERE source='base'")
      .get().height;
    for (const [source, start, end] of [
      ["polygon-triples", POLYGON_START_BLOCK, POLYGON_END_BLOCK],
      ["polygon-artms", POLYGON_ARTMS_START_BLOCK, POLYGON_END_BLOCK],
      ["abstract", ABSTRACT_START_BLOCK, 90339000],
      ["base", 62393121, Math.max(71790000, baseThrough ?? 0)],
    ]) {
      for (const kind of kinds) {
        const { rows: pages, gaps } = receipts(db, source, kind, {
          from_block: start,
          to_block: end,
        });
        rows.push({
          source,
          kind,
          start,
          end,
          pages: pages.length,
          gaps,
          missingBlocks: gaps.reduce(
            (n, g) => n + g.to_block - g.from_block + 1,
            0,
          ),
        });
      }
    }
    return rows;
  } finally {
    db.close();
  }
}

export function reconcile(
  events,
  lineage,
  owners,
  out,
  legacy = "data/raw/indexer.sqlite",
  base = "data/raw/base-backfill.sqlite",
) {
  const windows = coverage(events);
  closeSync(openSync(out, "wx", 0o600));
  const db = new DatabaseSync(out);
  try {
    for (const [schema, path] of Object.entries({
      log: events,
      h: lineage,
      p: owners,
      legacy,
      base,
    })) {
      db.prepare("ATTACH DATABASE ? AS " + schema).run(frozenSource(path));
    }
    db.exec(
      "PRAGMA cache_size=-128000; PRAGMA log.cache_size=-192000; PRAGMA legacy.cache_size=-128000; BEGIN",
    );
    function check(sql, message) {
      if (db.prepare(sql).get()) throw Error(message);
    }
    function report(sql) {
      return db.prepare(sql).all();
    }
    check(
      `SELECT 1 FROM log.scans r JOIN log.contracts c USING(source)
      LEFT JOIN log.blocks a ON a.chain=c.chain AND a.height=r.from_block
      LEFT JOIN log.blocks b ON b.chain=c.chain AND b.height=r.to_block
      WHERE a.hash IS NULL OR b.hash IS NULL OR b.time<a.time OR r.to_block>r.finalized_height OR
      r.n<>(SELECT count(*) FROM log.events e WHERE e.source=r.source AND e.kind=r.kind
        AND e.block_number BETWEEN r.from_block AND r.to_block) LIMIT 1`,
      "Invalid scan receipt",
    );
    check(
      `SELECT 1 WHERE (SELECT sum(n) FROM log.scans) IS NOT (SELECT count(*) FROM log.events)`,
      "Unclaimed events",
    );
    check(
      `SELECT 1 FROM log.events e NOT INDEXED LEFT JOIN log.contracts c USING(source)
      LEFT JOIN log.blocks b ON b.chain=c.chain AND b.height=e.block_number
      WHERE b.hash IS NULL LIMIT 1`,
      "Event without a block",
    );
    check(
      `SELECT 1 FROM p.snapshots s JOIN log.contracts c USING(source)
      LEFT JOIN log.blocks b ON b.chain=c.chain AND b.height=s.height
      WHERE c.contract<>s.contract OR b.hash IS NOT s.hash OR b.time IS NOT s.time LIMIT 1`,
      "Unanchored owner snapshot",
    );
    check(
      `SELECT 1 WHERE (SELECT count(*) FROM h.base_lineage) IS NOT (SELECT count(*) FROM base.raw_mints)
      OR EXISTS (SELECT 1 FROM h.base_lineage h LEFT JOIN base.raw_mints b USING(token_id)
        WHERE h.tx_hash IS NOT b.tx_hash OR h.minter IS NOT b.minter OR h.block_number IS NOT b.block_number
          OR h.minted_at IS NOT b.minted_at OR b.chain IS NOT 'base')`,
      "Wrong Base input",
    );
    const baseEnd = db
      .prepare(
        "SELECT max(to_block) n FROM base.synced_ranges WHERE chain='base' AND kind='mints'",
      )
      .get().n;
    const abstractEnd = db
      .prepare(
        "SELECT max(to_block) n FROM legacy.synced_ranges WHERE chain='abstract' AND kind='mints'",
      )
      .get().n;
    if (
      !Number.isSafeInteger(baseEnd) ||
      !Number.isSafeInteger(abstractEnd) ||
      baseEnd < BASE_START_BLOCK ||
      abstractEnd < ABSTRACT_START_BLOCK
    )
      throw Error("Invalid input ranges");
    db.exec(`
      CREATE TABLE coverage(source TEXT,kind TEXT,first_block INTEGER,last_block INTEGER,pages INTEGER,missing_blocks INTEGER,gaps TEXT,PRIMARY KEY(source,kind));
      CREATE TABLE findings(summary TEXT NOT NULL);
      CREATE TABLE checkpoints AS SELECT * FROM p.snapshots;
      CREATE TABLE migration_windows AS
        SELECT e.source,count(*) AS events,count(*) FILTER (WHERE l.chain='polygon') AS retained_polygon,
          count(*) FILTER (WHERE l.chain='abstract') AS retained_abstract,
          count(*) FILTER (WHERE l.token_id IS NULL) AS no_legacy_row
        FROM log.events e LEFT JOIN legacy.raw_mints l USING(token_id)
        WHERE e.kind='mint' AND e.source IN ('abstract','base') AND e.block_number BETWEEN
          CASE e.source WHEN 'abstract' THEN ${ABSTRACT_START_BLOCK} ELSE 62393121 END AND
          CASE e.source WHEN 'abstract' THEN 7010000 ELSE ${BASE_START_BLOCK - 1} END
        GROUP BY e.source;
      CREATE TABLE unresolved AS SELECT r.token_id,e.source,e.log_index,e.block_number,e.tx_hash,m.status
        FROM h.legacy_review r LEFT JOIN log.events e INDEXED BY events_token ON e.token_id=r.token_id AND e.tx_hash=r.tx_hash
          AND e.block_number=r.block_number AND e.source IN ('polygon-triples','polygon-artms') AND e.kind='mint'
        LEFT JOIN p.metadata m ON m.token_id=r.token_id WHERE r.unresolved;
      CREATE UNIQUE INDEX unresolved_id ON unresolved(token_id);

      -- Find incomplete observations on both sides. Preserve re-mints even when
      -- they share a transaction, recipient or token with a different event.
      CREATE TABLE base_mints AS SELECT e.token_id,e.block_number,e.block_time,e.tx_hash,e.log_index,e.recipient,
        h.artist_id,h.collection_id,h.evidence,
        CASE WHEN e.block_number>${baseEnd} THEN 'later'
          WHEN h.token_id IS NULL THEN 'extra'
          WHEN h.tx_hash=e.tx_hash AND lower(h.minter)=e.recipient AND h.block_number=e.block_number
            AND unixepoch(h.minted_at)=e.block_time THEN 'matched' ELSE 'conflict' END AS comparison
        FROM log.transfers e LEFT JOIN h.base_lineage h USING(token_id)
        WHERE e.source='base' AND e.kind='mint' AND e.block_number>=${BASE_START_BLOCK};
      CREATE UNIQUE INDEX base_pos ON base_mints(block_number,log_index);
      CREATE INDEX base_id ON base_mints(token_id);
      CREATE TABLE base_spins AS SELECT e.token_id,e.block_number,e.block_time,e.tx_hash,e.log_index,e.sender,
        CASE WHEN e.block_number>${baseEnd} THEN 'later'
          WHEN s.tx_hash IS NULL THEN 'extra'
          WHEN s.token_id=e.token_id AND s.block_number=e.block_number AND unixepoch(s.spun_at)=e.block_time
            AND s.chain='base' THEN 'matched' ELSE 'conflict' END AS comparison
        FROM log.transfers e LEFT JOIN base.raw_spins s USING(tx_hash,log_index)
        WHERE e.source='base' AND e.kind='spin' AND e.block_number>=${BASE_START_BLOCK};
      CREATE UNIQUE INDEX spin_pos ON base_spins(tx_hash,log_index);

      -- Preserve one-to-many links. A collapsed legacy record is not a
      -- substitute for an earlier Transfer with an independently verified log.
      CREATE TABLE earlier AS
        SELECT e.source,e.block_number,e.log_index,e.tx_hash,e.token_id,e.recipient,e.block_time,
          CASE WHEN e.source='abstract' AND e.block_number>${abstractEnd} THEN 'late_abstract'
            WHEN e.source='base' THEN 'opening_base'
            WHEN l.token_id IS NOT NULL AND l.tx_hash=e.tx_hash AND e.block_number=l.block_number
              AND lower(l.minter)=e.recipient AND l.chain=e.chain AND unixepoch(l.minted_at)=e.block_time THEN 'legacy'
            ELSE 'additional' END AS observation
        FROM (SELECT DISTINCT token_id FROM base_mints) m
        CROSS JOIN log.transfers e ON e.token_id=m.token_id
        LEFT JOIN legacy.raw_mints l ON l.token_id=m.token_id
        WHERE e.kind='mint' AND (e.source<>'base' OR e.block_number<${BASE_START_BLOCK});
      CREATE INDEX earlier_id ON earlier(token_id,observation);
      -- Only a positive earlier event establishes repetition. No previous
      -- match is not proof of first issuance, member choice or payment.
      CREATE VIEW issuance_review AS
        SELECT b.*, CASE
          WHEN EXISTS (SELECT 1 FROM earlier a WHERE a.token_id=b.token_id AND a.block_time<b.block_time)
            THEN 'repeated_mint'
          WHEN EXISTS (SELECT 1 FROM base_mints m WHERE m.token_id=b.token_id AND
            (m.block_number,m.log_index)<(b.block_number,b.log_index)) THEN 'repeated_mint'
          WHEN b.evidence='matching_prior_card' THEN 'unconfirmed_prior'
          ELSE 'unresolved_origin' END AS issuance
        FROM base_mints b;
      CREATE TABLE token_review AS
        SELECT t.*,h.evidence,h.collection_id,
          EXISTS(SELECT 1 FROM base_mints b WHERE b.token_id=t.token_id AND b.comparison='matched') AS exact_base,
          EXISTS(SELECT 1 FROM earlier e WHERE e.token_id=t.token_id AND e.block_number=t.earlier_block AND
            ((t.cohort='late_abstract' AND e.observation='late_abstract') OR
            (e.observation='legacy' AND e.tx_hash=h.prior_tx AND e.recipient=lower(h.prior_minter)
            AND e.source=CASE h.prior_chain WHEN 'abstract' THEN 'abstract' ELSE 'polygon-'||h.artist_id END))) AS exact_earlier,
          a.owner AS abstract_owner,a.revert IS NOT NULL AS absent_abstract,
          b.owner AS base_owner,b.revert IS NOT NULL AS absent_base,
          p.owner AS polygon_owner,p.revert IS NOT NULL AS absent_polygon
        FROM p.targets t LEFT JOIN h.base_lineage h USING(token_id)
        LEFT JOIN p.ownership a ON a.token_id=t.token_id AND a.source='abstract'
        LEFT JOIN p.ownership b ON b.token_id=t.token_id AND b.source='base'
        LEFT JOIN p.ownership p ON p.token_id=t.token_id AND p.source='polygon-'||t.artist;
      CREATE UNIQUE INDEX review_id ON token_review(token_id);
      CREATE TABLE earlier_spins AS
        SELECT t.token_id,s.chain,s.block_number,s.tx_hash,s.log_index,
          CASE WHEN b.time=unixepoch(s.spun_at) THEN e.sender END AS sender
        FROM token_review t CROSS JOIN legacy.raw_spins s ON s.token_id=t.token_id
        LEFT JOIN log.events e ON e.source=CASE s.chain WHEN 'abstract' THEN 'abstract' ELSE 'polygon-'||t.artist END
          AND e.block_number=s.block_number AND e.log_index=s.log_index
          AND e.token_id=s.token_id AND e.tx_hash=s.tx_hash AND e.kind='spin'
        LEFT JOIN log.blocks b ON b.chain=s.chain AND b.height=e.block_number;
    `);
    const insert = db.prepare("INSERT INTO coverage VALUES(?,?,?,?,?,?,?)");
    for (const w of windows)
      insert.run(
        w.source,
        w.kind,
        w.start,
        w.end,
        w.pages,
        w.missingBlocks,
        JSON.stringify(w.gaps),
      );
    const summary = {
      status: "incomplete",
      baseEnd,
      abstractEnd,
      coverage: report("SELECT source,kind,pages,missing_blocks FROM coverage"),
      migrationWindows: report("SELECT * FROM migration_windows ORDER BY 1,2"),
      mints: report(
        "SELECT comparison,count(*) n,count(distinct token_id) ids FROM base_mints GROUP BY 1",
      ),
      spins: report(
        "SELECT comparison,count(*) n,count(sender) senders FROM base_spins GROUP BY 1",
      ),
      missing:
        report(`SELECT (SELECT count(*) FROM h.base_lineage h WHERE NOT EXISTS (
        SELECT 1 FROM base_mints b WHERE b.token_id=h.token_id AND b.comparison='matched')) AS mints,
        (SELECT count(*) FROM base.raw_spins s WHERE NOT EXISTS (
        SELECT 1 FROM base_spins b WHERE b.tx_hash=s.tx_hash AND b.log_index=s.log_index AND b.comparison='matched')) AS spins`),
      prior:
        report(`SELECT cohort,earlier_chain,count(*) n,sum(exact_base) base_matches,sum(exact_earlier) earlier_matches,
        count(abstract_owner) abstract_owners,sum(abstract_owner='${BASE_ADDRESSES.SPIN}') abstract_spin,
        sum(absent_abstract) absent_abstract,sum(absent_base) absent_base,count(polygon_owner) polygon_owners,
        sum(absent_polygon) absent_polygon FROM token_review GROUP BY 1,2`),
      earlierSpins: report(
        "SELECT cohort,chain,count(*) n,count(sender) matched FROM earlier_spins JOIN token_review USING(token_id) GROUP BY 1,2",
      ),
      additional:
        report(`SELECT b.comparison,e.observation,b.evidence,count(distinct b.token_id) tokens
        FROM earlier e JOIN base_mints b USING(token_id) GROUP BY 1,2,3`),
      issuance: report(
        "SELECT comparison,issuance,count(*) n FROM issuance_review GROUP BY 1,2",
      ),
      metadata: report(
        "SELECT source,status,count(*) n FROM unresolved GROUP BY 1,2",
      ),
      sample:
        report(`SELECT t.artist,count(*) n,count(b.hash) exact_logs FROM token_review t
        JOIN h.legacy_review r USING(token_id) LEFT JOIN log.events e INDEXED BY events_token ON e.source='abstract'
          AND e.kind='mint' AND e.token_id=t.token_id AND e.block_number=r.block_number AND e.tx_hash=r.tx_hash
        LEFT JOIN log.blocks b ON b.chain='abstract' AND b.height=e.block_number AND b.time=unixepoch(r.minted_at)
        WHERE t.cohort='abstract_sample' GROUP BY 1`),
    };
    db.prepare("INSERT INTO findings VALUES(?)").run(JSON.stringify(summary));
    if (db.prepare("PRAGMA main.quick_check").get().quick_check !== "ok")
      throw Error("Failed shadow check");
    db.exec("COMMIT");
    return summary;
  } finally {
    db.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  if (process.argv.length < 6 || process.argv.length > 8)
    throw Error("Pass EVENTS LINEAGE OWNERS NEW [LEGACY BASE]");
  console.log(JSON.stringify(reconcile(...process.argv.slice(2)), null, 2));
}
