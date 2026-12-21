// Local Phase 4 evidence. One ID may be in several review groups. Only
// (source, block_number, log_index) identifies an individual Transfer.
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { digest, reject, shadow } from "./custody.mjs";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { ownerResult } from "../packages/indexer/src/history-probe.ts";
import {
  ABSTRACT_FIRST_NATIVE_TOKEN_ID,
  BASE_START_BLOCK,
  POLYGON_END_BLOCK,
  BASE_ADDRESSES,
} from "../packages/indexer/src/constants.ts";
import { seasonalFcoEdition } from "../packages/stats/src/fco.ts";

const openingEnd = BASE_START_BLOCK - 1;
const abstractReviewEnd = 7010000;

// Compute all intersections independently of the token-only legacy index.
// These flags describe observed contracts, not a chronology across chains.
function selectGroups(db) {
  db.exec(`
    CREATE TEMP TABLE footprint(
      token_id INTEGER PRIMARY KEY,triples INTEGER DEFAULT 0,artms INTEGER DEFAULT 0,
      abstract INTEGER DEFAULT 0,base INTEGER DEFAULT 0
    );
  `);
  for (const [source, column] of [
    ["abstract", "abstract"],
    ["polygon-triples", "triples"],
    ["polygon-artms", "artms"],
    ["base", "base"],
  ]) {
    db.prepare(
      `INSERT INTO footprint(token_id,${column})
      SELECT token_id,1 FROM custody.positions WHERE source=? AND mints>0
      ON CONFLICT(token_id) DO UPDATE SET ${column}=1`,
    ).run(source);
  }
  db.exec(`
    CREATE TABLE intersections AS SELECT triples,artms,abstract,base,count(*) AS ids
      FROM footprint GROUP BY 1,2,3,4;
    CREATE TABLE groups(token_id INTEGER,cohort TEXT,PRIMARY KEY(token_id,cohort)) WITHOUT ROWID;
    INSERT INTO groups SELECT token_id,'polygon_pair' FROM footprint WHERE triples AND artms;
    INSERT INTO groups SELECT f.token_id,'opening_without_prior'
      FROM footprint f CROSS JOIN custody.positions b USING(token_id)
      WHERE f.base AND NOT(f.triples OR f.artms OR f.abstract)
        AND b.source='base' AND b.first_block<=${openingEnd};
    INSERT INTO groups SELECT token_id,'pending_card' FROM comparison.unresolved;
    INSERT INTO groups SELECT token_id,'abstract_sample' FROM probes.targets WHERE cohort='abstract_sample';
    CREATE TEMP TABLE compared AS
      SELECT m.*, f.triples OR f.artms OR f.abstract AS prior
      FROM comparison.base_mints m LEFT JOIN footprint f USING(token_id);
    INSERT INTO groups SELECT token_id,CASE comparison
      WHEN 'later' THEN 'later_repeat' ELSE 'compared_repeat' END FROM compared WHERE prior;
    INSERT INTO groups SELECT token_id,'within_range' FROM compared
      WHERE NOT prior AND comparison='matched' AND token_id<=(SELECT max(token_id) FROM legacy.raw_mints);
    CREATE INDEX group_name ON groups(cohort,token_id);
  `);
  reject(
    db,
    `SELECT 1 FROM compared m
    LEFT JOIN custody.positions b ON b.source='base' AND b.token_id=m.token_id
    WHERE m.prior IS NULL OR b.mints IS NOT 1 OR b.first_block IS NOT m.block_number
      OR b.first_log IS NOT m.log_index OR b.first_recipient IS NOT m.recipient
      OR m.block_number<=${openingEnd} OR m.comparison NOT IN ('later','matched')
      OR m.prior<>EXISTS(SELECT 1 FROM comparison.earlier a WHERE a.token_id=m.token_id)
      OR (NOT m.prior AND m.comparison='matched' AND (m.evidence IS 'within_prior_id_range')
        <>EXISTS(SELECT 1 FROM groups g WHERE g.token_id=m.token_id AND g.cohort='within_range'))
    LIMIT 1`,
    "Base comparison disagrees with replay",
  );
  reject(
    db,
    `SELECT 1 WHERE (SELECT count(*) FROM compared) <>
    (SELECT count(*) FROM custody.positions WHERE source='base' AND first_block>${openingEnd})
    OR (SELECT count(*) FROM comparison.unresolved)<>(SELECT count(*) FROM probes.metadata)
    OR (SELECT count(*) FROM groups WHERE cohort='compared_repeat') <>
       (SELECT count(*) FROM probes.targets WHERE cohort IN ('prior','late_abstract'))`,
    "Incomplete comparison",
  );
  db.exec("DROP TABLE footprint; DROP TABLE compared");
}

function copyEvidence(db) {
  db.exec(`
    CREATE TABLE paths AS SELECT p.* FROM (SELECT DISTINCT token_id FROM groups) g
      CROSS JOIN custody.positions p ON p.token_id=g.token_id
      WHERE p.source IN ('abstract','base','polygon-artms','polygon-triples');
    CREATE UNIQUE INDEX paths_id ON paths(token_id,source);
    CREATE TABLE evidence AS SELECT e.* FROM (SELECT DISTINCT token_id FROM groups) g
      CROSS JOIN logs.events t INDEXED BY events_token ON t.token_id=g.token_id
      CROSS JOIN logs.transfers e ON e.source=t.source AND e.block_number=t.block_number AND e.log_index=t.log_index;
    CREATE UNIQUE INDEX evidence_event ON evidence(source,block_number,log_index);
    CREATE INDEX evidence_token ON evidence(token_id,source,block_number,log_index);
  `);
  reject(
    db,
    `SELECT 1 FROM paths p WHERE p.breaks OR p.mints<>1
    OR p.events<>(SELECT count(*) FROM evidence e WHERE e.token_id=p.token_id AND e.source=p.source)
    OR NOT EXISTS (SELECT 1 FROM evidence e WHERE e.source=p.source AND e.token_id=p.token_id
      AND e.block_number=p.first_block AND e.log_index=p.first_log AND e.kind='mint' AND e.recipient=p.first_recipient)
    OR NOT EXISTS (SELECT 1 FROM evidence e WHERE e.source=p.source AND e.token_id=p.token_id
      AND e.block_number=p.last_block AND e.log_index=p.last_log AND nullif(e.recipient,'${BASE_ADDRESSES.NULL}') IS p.holder)
    LIMIT 1`,
    "Ambiguous or inconsistent custody path",
  );
  reject(
    db,
    `SELECT 1 WHERE (SELECT sum(events) FROM paths) IS NOT (SELECT count(*) FROM evidence)
    OR EXISTS (SELECT 1 FROM groups g WHERE NOT EXISTS(SELECT 1 FROM evidence e WHERE e.token_id=g.token_id))`,
    "Incomplete event evidence",
  );
  // Compare every field in both directions. A missing probe row must not
  // silently shrink the population being checked.
  const opening = `SELECT e.* FROM groups g JOIN evidence e USING(token_id)
    WHERE cohort='opening_without_prior' AND e.source='base' AND e.kind='mint'`;
  for (const [a, b] of [
    [opening, "SELECT * FROM op.opening"],
    ["SELECT * FROM op.opening", opening],
  ])
    reject(db, a + " EXCEPT " + b + " LIMIT 1", "Opening logs changed");
  reject(
    db,
    `SELECT 1 FROM comparison.unresolved u
    LEFT JOIN evidence e USING(source,token_id,block_number,tx_hash,log_index)
    LEFT JOIN probes.metadata m USING(token_id)
    WHERE e.kind IS NOT 'mint' OR u.status IS NOT 'pending' OR m.status IS NOT 'pending'
      OR m.payload IS NOT NULL LIMIT 1`,
    "Polygon metadata review disagrees",
  );
  reject(
    db,
    `SELECT 1 FROM evidence e LEFT JOIN comparison.base_mints b USING(token_id)
    WHERE e.source='base' AND e.kind='mint' AND e.block_number>${openingEnd}
      AND (b.tx_hash IS NOT e.tx_hash OR b.block_time IS NOT e.block_time)
    LIMIT 1`,
    "Changed Base mint",
  );
  db.exec(`
    CREATE TABLE pending_transactions AS SELECT e.source,e.block_number,e.tx_hash,
      count(*) AS mints,count(u.token_id) AS pending
      FROM (SELECT DISTINCT source,block_number,tx_hash FROM comparison.unresolved) t
      CROSS JOIN logs.events e USING(source,block_number,tx_hash)
      LEFT JOIN comparison.unresolved u USING(token_id)
      WHERE e.kind='mint' GROUP BY 1,2,3;
  `);
}

function checkProbes(db) {
  db.exec(`
    CREATE TABLE anchors AS SELECT * FROM probes.snapshots;
    CREATE TABLE observations AS
      SELECT 'owners' AS origin,* FROM probes.ownership UNION ALL
      SELECT 'opening',* FROM op.ownership;
    CREATE UNIQUE INDEX observation_id ON observations(source,token_id);
  `);
  const heights = {
    abstract: 90214289,
    base: openingEnd,
    "polygon-triples": POLYGON_END_BLOCK,
    "polygon-artms": POLYGON_END_BLOCK,
  };
  for (const [source, height] of Object.entries(heights)) {
    if (
      !db
        .prepare(
          `SELECT 1 FROM anchors a JOIN logs.contracts c USING(source,contract)
      JOIN logs.blocks b ON b.chain=c.chain AND b.height=a.height AND b.hash=a.hash AND b.time=a.time
      WHERE a.source=? AND a.height=?`,
        )
        .get(source, height)
    )
      throw Error("Unanchored snapshot for " + source);
  }
  reject(
    db,
    `SELECT * FROM op.snapshots EXCEPT SELECT * FROM anchors`,
    "Wrong opening checkpoint",
  );
  reject(
    db,
    `SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM op.snapshots WHERE source='abstract')
    OR (SELECT count(*) FROM op.opening)<>(SELECT count(*) FROM groups WHERE cohort='opening_without_prior')
    OR (SELECT count(*) FROM op.ownership)<>(SELECT count(*) FROM op.opening)
    OR (SELECT count(*) FROM op.metadata)<>(SELECT count(*) FROM op.opening)
    OR EXISTS(SELECT 1 FROM op.metadata m LEFT JOIN op.opening o USING(token_id)
      WHERE o.token_id IS NULL OR m.status IS NOT 'resolved' OR (m.payload->>'tokenId') IS NOT m.token_id)
    OR EXISTS (SELECT 1 FROM groups g LEFT JOIN op.ownership a ON a.token_id=g.token_id AND a.source='abstract'
      WHERE cohort='opening_without_prior' AND (a.revert IS NULL OR a.owner IS NOT NULL))
    OR EXISTS (SELECT 1 FROM groups g LEFT JOIN probes.targets t USING(token_id)
      WHERE g.cohort='compared_repeat' AND coalesce(t.cohort,'') NOT IN ('prior','late_abstract'))
    OR EXISTS (SELECT 1 FROM probes.targets t
      LEFT JOIN probes.ownership a ON a.token_id=t.token_id AND a.source='abstract'
      LEFT JOIN probes.ownership b ON b.token_id=t.token_id AND b.source='base'
      LEFT JOIN probes.ownership p ON p.token_id=t.token_id AND p.source='polygon-'||t.artist
      WHERE a.token_id IS NULL OR (t.base_block IS NOT NULL AND b.revert IS NULL)
        OR (t.artist IN ('triples','artms') AND (t.cohort='abstract_sample'
          OR t.earlier_chain='polygon' OR t.token_id<${ABSTRACT_FIRST_NATIVE_TOKEN_ID}) AND p.token_id IS NULL))`,
    "Incomplete ownership probes",
  );
  // Replay to each snapshot, not to the ledger end. A later transfer or
  // re-mint can legitimately change or create the position.
  const rows = db.prepare(`SELECT o.*,a.height,
      (SELECT nullif(e.recipient,'${BASE_ADDRESSES.NULL}') FROM evidence e
        WHERE e.token_id=o.token_id AND e.source=o.source AND e.block_number<=a.height
        ORDER BY e.block_number DESC,e.log_index DESC LIMIT 1) AS replayed,
      EXISTS(SELECT 1 FROM groups g WHERE g.token_id=o.token_id) AS scoped
    FROM observations o LEFT JOIN anchors a USING(source)`);
  for (const r of rows.iterate()) {
    if (r.revert !== null) ownerResult({ revert: r.revert }, r.token_id);
    if (
      !r.scoped ||
      r.height !== heights[r.source] ||
      r.owner !== r.replayed ||
      (r.owner === null) === (r.revert === null)
    )
      throw Error("Conflicting ownership evidence");
  }
}

// Preserve per-source metadata. A card describes a token and cannot pick a
// canonical Polygon log by itself. Opposite contract addresses stay separate.
function cards(db) {
  db.function(
    "edition",
    { deterministic: true },
    (objektClass, onOffline, collectionNo) =>
      seasonalFcoEdition({ objektClass, onOffline, collectionNo }),
  );
  db.exec(`
    CREATE TABLE metadata(token_id INTEGER,origin TEXT,artist_id TEXT NOT NULL,collection_id TEXT NOT NULL,
      member TEXT, season TEXT NOT NULL,objekt_class TEXT NOT NULL,collection_no TEXT NOT NULL,on_offline TEXT NOT NULL,
      PRIMARY KEY(token_id,origin)) WITHOUT ROWID;
    INSERT INTO metadata SELECT token_id,'opening',payload->>'artistId',payload->>'collectionId',
      payload->>'rawMember',payload->>'season',payload->>'objektClass',payload->>'collectionNo',payload->>'onOffline'
      FROM op.metadata WHERE status='resolved' AND payload->>'tokenId'=token_id;
    ${["legacy", "base"]
      .map(
        (name) => `
    INSERT INTO metadata SELECT t.token_id,'${name}',m.artist_id,m.collection_id,m.raw_member,m.season,
      m.objekt_class,m.collection_no,m.on_offline FROM (SELECT DISTINCT token_id FROM groups) t
      CROSS JOIN ${name}.token_metadata m ON m.token_id=t.token_id;`,
      )
      .join("")}
  `);
  // The Base backfill also resolved earlier tokens sent to Spin. Require
  // the expected source and check any additional sources for agreement.
  reject(
    db,
    `SELECT 1 FROM groups g LEFT JOIN metadata m USING(token_id)
    GROUP BY g.token_id,g.cohort
    HAVING (g.cohort='pending_card')<>(count(m.origin)=0)
      OR (g.cohort='opening_without_prior' AND sum(m.origin='opening')=0)
      OR (g.cohort='within_range' AND sum(m.origin='base')=0)
      OR (g.cohort='polygon_pair' AND sum(m.origin='legacy')=0)
    LIMIT 1`,
    "Missing or unexpected card",
  );
  reject(
    db,
    `SELECT 1 FROM metadata a JOIN metadata b USING(token_id) WHERE
    (a.artist_id,a.collection_id,a.member,a.season,a.objekt_class,a.collection_no,a.on_offline)
    IS NOT (b.artist_id,b.collection_id,b.member,b.season,b.objekt_class,b.collection_no,b.on_offline)
    LIMIT 1`,
    "Conflicting card evidence",
  );
  reject(
    db,
    `SELECT 1 FROM groups g JOIN comparison.base_mints b USING(token_id)
    LEFT JOIN metadata m ON m.token_id=b.token_id AND m.origin='base'
    WHERE b.comparison='matched' AND (m.artist_id IS NOT b.artist_id OR m.collection_id IS NOT b.collection_id)
    LIMIT 1`,
    "Mismatched Base metadata",
  );
  db.exec(`
    CREATE TABLE cards AS SELECT DISTINCT token_id,artist_id,collection_id,member,season,objekt_class,
      collection_no,on_offline,edition(objekt_class,on_offline,collection_no) AS seasonal_edition
      FROM metadata;
    CREATE UNIQUE INDEX card_id ON cards(token_id);
    CREATE TABLE spin_inputs AS SELECT e.source,e.block_number,e.log_index,e.token_id,e.sender,c.season AS input_season
      FROM evidence e LEFT JOIN cards c USING(token_id) WHERE e.kind='spin';
    CREATE UNIQUE INDEX spin_id ON spin_inputs(source,block_number,log_index);
  `);
}

function polygon(db) {
  db.exec(`
    CREATE TABLE pairs AS SELECT g.token_id,
      f.source AS first_source, s.source AS second_source,
      f.recipient AS first_recipient,s.recipient AS second_recipient,
      f.recipient=s.recipient AS same_recipient,
      f.recipient IS x.holder AND s.recipient IS y.holder AS still_with_recipients,
      f.source='polygon-'||m.artist_id AS artist_first,
      f.tx_hash=l.tx_hash AND f.block_number=l.block_number AND lower(l.minter)=f.recipient
        AND f.block_time=unixepoch(l.minted_at) AS retained_first,
      a.first_recipient AS abstract_recipient,b.first_recipient AS base_recipient
    FROM groups g JOIN cards m USING(token_id)
    JOIN evidence f USING(token_id) JOIN evidence s USING(token_id)
    JOIN paths x ON x.token_id=g.token_id AND x.source=f.source
    JOIN paths y ON y.token_id=g.token_id AND y.source=s.source
    LEFT JOIN legacy.raw_mints l ON l.token_id=g.token_id AND l.chain='polygon'
    LEFT JOIN paths a ON a.token_id=g.token_id AND a.source='abstract'
    LEFT JOIN paths b ON b.token_id=g.token_id AND b.source='base'
    WHERE g.cohort='polygon_pair' AND f.chain='polygon' AND s.chain='polygon'
      AND f.kind='mint' AND s.kind='mint' AND f.source<>s.source
      AND (f.block_number,f.log_index)<(s.block_number,s.log_index);
    CREATE UNIQUE INDEX pair_id ON pairs(token_id);
  `);
  reject(
    db,
    `SELECT 1 WHERE (SELECT count(*) FROM pairs)<>(SELECT count(*) FROM groups WHERE cohort='polygon_pair')
    OR EXISTS(SELECT 1 FROM pairs WHERE retained_first IS NOT 1)`,
    "Unexpected Polygon pair or legacy row",
  );
  // For each disputed recipient, trace other cards still held on Polygon
  // into the independently observed early Abstract mint stream. Do not
  // use the disputed token, any other dual-contract ID, or a broken path
  // as its own corroboration. Retain both matching and dissenting evidence.
  db.exec(`
    CREATE TEMP TABLE recipients AS
      SELECT first_recipient AS wallet FROM pairs WHERE NOT same_recipient
      UNION SELECT second_recipient FROM pairs WHERE NOT same_recipient;
    CREATE UNIQUE INDEX recipient_id ON recipients(wallet);
    CREATE TEMP TABLE peers AS
      SELECT p.token_id,p.source,p.last_block,p.last_log,p.holder
      FROM custody.positions p CROSS JOIN recipients r ON r.wallet=p.holder
      WHERE p.source IN ('polygon-artms','polygon-triples') AND p.mints=1 AND NOT p.breaks
        AND p.holder<>'${BASE_ADDRESSES.SPIN}';
    CREATE TABLE sibling_paths AS
      SELECT p.*,a.first_block AS abstract_block,a.first_log AS abstract_log,
        a.first_recipient AS abstract_recipient
      FROM peers p LEFT JOIN custody.positions a ON a.token_id=p.token_id AND a.source='abstract'
        AND a.first_block<=${abstractReviewEnd} AND a.mints=1 AND NOT a.breaks
      WHERE NOT EXISTS(SELECT 1 FROM pairs x WHERE x.token_id=p.token_id);
    CREATE UNIQUE INDEX sibling_id ON sibling_paths(token_id);
    CREATE INDEX sibling_holder ON sibling_paths(holder,abstract_recipient);
    CREATE TABLE recipient_review AS
      WITH sides AS (
        SELECT token_id,first_source AS source,first_recipient AS recipient,1 AS is_first,
          artist_first AS artist_matches,abstract_recipient FROM pairs WHERE NOT same_recipient
        UNION ALL SELECT token_id,second_source,second_recipient,0,NOT artist_first,abstract_recipient
          FROM pairs WHERE NOT same_recipient
      )
      SELECT s.token_id,s.source,s.is_first,s.artist_matches,count(p.token_id) AS siblings,
        count(p.abstract_recipient) AS carried,
        count(*) FILTER(WHERE p.abstract_recipient=s.abstract_recipient) AS aligned,
        count(*) FILTER(WHERE p.abstract_recipient<>s.abstract_recipient) AS divergent
      FROM sides s LEFT JOIN sibling_paths p ON s.recipient=p.holder
      GROUP BY s.token_id,s.source;
    CREATE UNIQUE INDEX review_id ON recipient_review(token_id,source);
    CREATE VIEW recipient_support AS SELECT a.token_id,
      CASE WHEN NOT p.still_with_recipients OR p.abstract_recipient IS NULL THEN 'insufficient'
        WHEN a.aligned AND b.aligned THEN 'both'
        WHEN a.aligned THEN 'first' WHEN b.aligned THEN 'second'
        ELSE 'neither' END AS alignment,
      a.aligned AS first_support,b.aligned AS second_support,
      a.divergent AS first_divergent,b.divergent AS second_divergent
      FROM recipient_review a JOIN recipient_review b USING(token_id) JOIN pairs p USING(token_id)
      WHERE a.is_first AND NOT b.is_first;
  `);
}

function opening(db) {
  db.exec(`
    CREATE TEMP TABLE batch AS SELECT e.* FROM evidence e JOIN groups g USING(token_id)
      WHERE g.cohort='opening_without_prior' AND e.source='base' AND e.kind='mint';
    CREATE UNIQUE INDEX batch_id ON batch(token_id);
    CREATE TABLE opening_transactions AS
      SELECT e.block_number,e.tx_hash,e.recipient,count(*) AS mints,count(b.token_id) AS unmatched
      FROM (SELECT DISTINCT block_number,tx_hash FROM batch) t CROSS JOIN logs.events e
        ON e.source='base' AND e.block_number=t.block_number AND e.tx_hash=t.tx_hash
      LEFT JOIN batch b ON b.token_id=e.token_id
      WHERE e.kind='mint' GROUP BY 1,2,3;
    CREATE TEMP TABLE wallets AS SELECT DISTINCT recipient FROM batch;
    CREATE UNIQUE INDEX wallet_id ON wallets(recipient);
    CREATE TABLE opening_wallets AS
      SELECT w.recipient,count(*) AS mints,count(b.token_id) AS unmatched,
        count(*) FILTER(WHERE b.token_id IS NULL) AS with_prior
      FROM custody.positions p CROSS JOIN wallets w ON w.recipient=p.first_recipient
      LEFT JOIN batch b ON b.token_id=p.token_id
      WHERE p.source='base' AND p.first_block<=${openingEnd}
      GROUP BY 1;
    CREATE UNIQUE INDEX opening_wallet ON opening_wallets(recipient);
  `);
  reject(
    db,
    `SELECT 1 WHERE (SELECT count(*) FROM batch)<>coalesce((SELECT sum(unmatched) FROM opening_transactions),0)
    OR (SELECT count(*) FROM batch)<>coalesce((SELECT sum(unmatched) FROM opening_wallets),0)`,
    "Opening context count mismatch",
  );
}

function classify(db) {
  // Event roles are observations only. No row authorizes a sale, a Spin
  // reward deduction, a change of artist or a cross-chain wallet merge.
  db.exec(`
    CREATE TABLE issuance AS
      SELECT e.source,e.block_number,e.log_index,e.token_id,date(e.block_time,'unixepoch') AS utc_day,
        CASE WHEN e.chain='polygon' AND p.token_id IS NOT NULL THEN
            CASE WHEN p.first_source=e.source THEN 'polygon_pair_first' ELSE 'polygon_pair_second' END
          WHEN e.source='base' AND e.block_number<=${openingEnd} THEN
            CASE WHEN EXISTS(SELECT 1 FROM groups g WHERE g.token_id=e.token_id AND g.cohort='opening_without_prior')
              THEN 'opening_without_prior' ELSE 'opening_with_prior' END
          WHEN EXISTS(SELECT 1 FROM evidence a WHERE a.token_id=e.token_id AND a.kind='mint'
            AND a.block_time<e.block_time) THEN 'repeated_mint'
          ELSE 'first_observed' END AS role
      FROM evidence e LEFT JOIN pairs p USING(token_id) WHERE e.kind='mint';
    CREATE UNIQUE INDEX issuance_id ON issuance(source,block_number,log_index);
    CREATE INDEX issuance_token ON issuance(token_id);
    CREATE VIEW repeated_base AS
      SELECT g.cohort,g.token_id,c.artist_id,c.objekt_class,c.seasonal_edition,
        CASE WHEN a.holder='${BASE_ADDRESSES.SPIN}' THEN 'abstract_spin'
          WHEN a.holder IS NOT NULL THEN 'abstract_other'
          WHEN EXISTS(SELECT 1 FROM paths p WHERE p.token_id=g.token_id AND p.source IN
            ('polygon-triples','polygon-artms') AND p.holder='${BASE_ADDRESSES.SPIN}') THEN 'polygon_spin'
          ELSE 'review' END AS prior_custody,
        (SELECT count(*) FROM spin_inputs s WHERE s.token_id=g.token_id AND s.source<>'base') AS earlier_spins,
        EXISTS(SELECT 1 FROM observations o WHERE o.source='base' AND o.token_id=g.token_id AND o.revert IS NOT NULL)
          AS probed_absent
      FROM groups g JOIN cards c USING(token_id)
      LEFT JOIN paths a ON a.token_id=g.token_id AND a.source='abstract'
      WHERE g.cohort IN ('compared_repeat','later_repeat');
  `);
  reject(
    db,
    `SELECT 1 FROM groups g LEFT JOIN issuance i ON i.token_id=g.token_id AND i.source='base'
    WHERE g.cohort IN ('compared_repeat','later_repeat') AND i.role IS NOT 'repeated_mint'
    LIMIT 1`,
    "Missing earlier issuance",
  );
}

// Run the repository's two fixed sets of SELECTs against immutable inputs.
// The final sections contain only exception queries.
export function diagnostics(opening, issuance) {
  const results = {};
  for (const [path, script, checks] of [
    [opening, "opening-reconcile.sql", 1],
    [issuance, "issuance.sql", 6],
  ]) {
    const db = new DatabaseSync(":memory:");
    try {
      db.prepare("ATTACH DATABASE ? AS report").run(frozenSource(path));
      db.exec("PRAGMA query_only=ON");
      const queries = readFileSync(new URL(script, import.meta.url), "utf8")
        .replace(/^--.*$/gm, "")
        .split(";")
        .filter((sql) => sql.trim());
      const rows = queries.map((sql) => db.prepare(sql).all());
      if (rows.slice(-checks).some((r) => r.length))
        throw Error("Review exceptions in " + script);
      results[script] = rows;
    } finally {
      db.close();
    }
  }
  return results;
}

export async function review(
  events,
  comparison,
  custody,
  probes,
  op,
  out,
  legacy = "data/raw/indexer.sqlite",
  base = "data/raw/base-backfill.sqlite",
) {
  const files = { logs: events, comparison, custody, probes, op, legacy, base };
  const hashes = {};
  for (const [name, path] of Object.entries(files))
    hashes[name] = await digest(path);
  return shadow(files, out, (db) => {
    const inputs = db.prepare("SELECT * FROM custody.inputs").get();
    if (
      inputs?.events !== hashes.logs ||
      inputs.comparison !== hashes.comparison
    )
      throw Error("Wrong ledger or comparison for replay");
    db.exec(`PRAGMA temp.cache_size=-393216; PRAGMA custody.cache_size=-196608; PRAGMA legacy.cache_size=-65536;
      PRAGMA custody.mmap_size=2147418112; PRAGMA logs.mmap_size=2147418112;`);
    selectGroups(db);
    copyEvidence(db);
    checkProbes(db);
    cards(db);
    polygon(db);
    opening(db);
    classify(db);
    const result = {
      status: "incomplete",
      hashes,
      groups: db
        .prepare("SELECT cohort,count(*) AS n FROM groups GROUP BY cohort")
        .all(),
      roles: db
        .prepare("SELECT role,count(*) AS n FROM issuance GROUP BY role")
        .all(),
      recipients: db
        .prepare(
          "SELECT alignment,count(*) AS n FROM recipient_support GROUP BY alignment",
        )
        .all(),
    };
    db.exec("CREATE TABLE findings(summary TEXT NOT NULL)");
    db.prepare("INSERT INTO findings VALUES(?)").run(JSON.stringify(result));
    return result;
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv[2] === "--read" && process.argv.length === 5)
    console.log(
      JSON.stringify(diagnostics(process.argv[3], process.argv[4]), null, 2),
    );
  else if ([8, 10].includes(process.argv.length))
    console.log(
      JSON.stringify(await review(...process.argv.slice(2)), null, 2),
    );
  else
    throw Error(
      "Pass EVENTS COMPARISON CUSTODY OWNERS OPENING NEW [LEGACY BASE] or --read OPENING ISSUANCE",
    );
}
