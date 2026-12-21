// Finalize a fresh pairing run exactly once. All counts are provisional.
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { BASE_ADDRESSES } from "../packages/indexer/src/constants.ts";
import { computeArtistSeriesStats } from "../packages/stats/src/metrics.ts";
import { digest, reject } from "./custody.mjs";
import { format } from "./aggregate-pairs.mjs";
import { loadPolicy, policyInputs } from "./purchase-policy.mjs";

function verifyPairs(db, seconds) {
  const pair = "input" + seconds,
    choices = "choices" + seconds;
  reject(
    db,
    `SELECT 1 FROM events o NOT INDEXED
    LEFT JOIN events i ON o.${pair}=i.id
    LEFT JOIN cards a ON a.card_id=i.card_id LEFT JOIN cards b ON b.card_id=o.card_id
    LEFT JOIN sources si ON si.src=i.src LEFT JOIN sources so ON so.src=o.src
    LEFT JOIN policy p ON p.card_id=o.card_id
    WHERE o.${pair} IS NOT NULL AND (i.role IS NOT 0 OR o.role<>1 OR p.spin_output IS NOT 1
      OR i.wallet_id<>o.wallet_id OR a.artist_id IS NOT b.artist_id OR si.chain<>so.chain
      OR o.wallet_mints<>1 OR (o.block_number,o.log_index)<=(i.block_number,i.log_index)
      OR o.at-i.at NOT BETWEEN 0 AND ${seconds} OR o.${choices}<1) LIMIT 1`,
    "Invalid Spin pair for " + seconds + " seconds",
  );
}

function classify(db) {
  const spin = db
    .prepare("SELECT wallet_id FROM wallets WHERE address=?")
    .get(BASE_ADDRESSES.SPIN).wallet_id;
  // The earlier Polygon log represents the ID once in observed supply.
  // Neither side of a pair nor an unmatched opening balance is a default
  // purchase. The alternate assignments below measure their sensitivity.
  db.exec(`
    CREATE VIEW mint_decisions AS
      SELECT e.id,e.src,e.block_number,e.log_index,e.at,e.token_id,e.card_id,e.wallet_id,e.tx_id,e.wallet_mints,
        r.role,p.basis,e.input90,e.input240,
        r.role IN ('first_observed','opening_without_prior','polygon_pair_first') AS supply,
        (e.role=1 AND e.wallet_id<>${spin} AND coalesce(p.eligible,0)) AS candidate,
        CASE WHEN r.role IN ('opening_with_prior','repeated_mint','ambiguous_order','polygon_pair_second') THEN r.role
          WHEN e.wallet_id=${spin} THEN 'direct_to_spin'
          WHEN e.role<>1 THEN r.role
          WHEN e.card_id IS NULL THEN 'pending_card'
          WHEN e.input90 IS NOT NULL THEN 'probable_spin'
          ELSE p.basis END AS reason
      FROM events e JOIN roles r ON r.code=e.role LEFT JOIN policy p USING(card_id)
      WHERE e.role<>0;
    CREATE TABLE supply(
      id INTEGER PRIMARY KEY,token_id INTEGER NOT NULL,src INTEGER NOT NULL,day TEXT NOT NULL,card_id INTEGER,
      wallet_id INTEGER NOT NULL,reason TEXT NOT NULL,candidate INTEGER NOT NULL,paired INTEGER NOT NULL,
      eligible INTEGER NOT NULL,eligible240 INTEGER NOT NULL) STRICT;
    INSERT INTO supply SELECT id,token_id,src,date(at,'unixepoch'),card_id,wallet_id,reason,candidate,
      input90 IS NOT NULL,candidate AND input90 IS NULL,candidate AND input240 IS NULL
      FROM mint_decisions WHERE supply;
    CREATE UNIQUE INDEX one_supply ON supply(token_id);
    CREATE TABLE outcomes AS SELECT src,reason,count(*) AS tokens,sum(candidate) AS before_pairing,
      sum(paired) AS paired,sum(eligible) AS eligible,sum(eligible240) AS eligible240
      FROM supply GROUP BY 1,2;
    CREATE TABLE scenarios AS
      SELECT r.role,count(*) AS logs,sum(p.eligible AND e.wallet_id<>${spin}) AS possible,
        count(DISTINCT CASE WHEN p.eligible AND e.wallet_id<>${spin} THEN e.wallet_id END) AS wallets
      FROM events e JOIN roles r ON r.code=e.role LEFT JOIN policy p USING(card_id)
      WHERE e.role IN (2,3,4) GROUP BY 1;
    CREATE TABLE polygon_alternatives AS
      SELECT c.artist_id,count(*) AS ids,sum(p.eligible) AS selectable,
        sum(NOT x.artist_first) AS alternative_log,
        sum(NOT x.artist_first AND NOT x.same_recipient) AS alternative_recipient,
        sum(NOT x.artist_first AND NOT x.same_recipient AND p.eligible) AS alternative_selectable_recipient
      FROM pair_review x CROSS JOIN supply s ON s.token_id=x.token_id
        JOIN cards c ON c.card_id=s.card_id JOIN policy p ON p.card_id=s.card_id GROUP BY 1;
    CREATE TABLE conflicts AS SELECT p.rid,p.provenance,p.known_mechanic,count(*) AS supply,
      count(*) FILTER(WHERE e.role=1 AND e.wallet_id<>${spin} AND e.input90 IS NULL) AS if_curated,
      count(DISTINCT CASE WHEN e.role=1 AND e.wallet_id<>${spin} AND e.input90 IS NULL THEN e.wallet_id END) AS wallets
      FROM supply s JOIN policy p USING(card_id) JOIN events e ON e.id=s.id WHERE p.basis='conflict' GROUP BY 1,2,3;
  `);
  reject(
    db,
    `SELECT 1 WHERE (SELECT count(*) FROM supply)<>(SELECT count(*) FROM p.lineage)
    OR (SELECT count(*) FROM supply WHERE paired)<>(SELECT count(*) FROM events WHERE input90 IS NOT NULL)
    OR EXISTS(SELECT 1 FROM supply WHERE eligible AND (paired OR NOT candidate))
    OR (SELECT count(*) FROM pair_review)<>(SELECT coalesce(sum(ids),0) FROM polygon_alternatives)`,
    "Inconsistent supply or duplicate deduction",
  );
}

function spinSummary(db) {
  db.exec(`
    CREATE TABLE spin_daily AS
      SELECT i.src,i.card_id,date(i.at,'unixepoch') AS day,count(*) AS inputs,
        count(o.id) AS paired,count(*) FILTER(WHERE o.id IS NULL AND i.at+90>s.observed_end) AS near_end
      FROM events i NOT INDEXED CROSS JOIN sources s ON i.src=s.src
        LEFT JOIN events o ON o.input90=i.id AND o.input90 IS NOT NULL
      WHERE i.role=0 GROUP BY 1,2,3;
    CREATE TABLE spin_seasons AS
      SELECT input_source,output_source,artist_id,input_season,output_season,output_class,
        count(*) pairs,sum(candidates>1) multiple_inputs,sum(delay_seconds=0) same_second,
        sum(delay_seconds) delay_sum,max(delay_seconds) max_delay
      FROM spin_pairs GROUP BY 1,2,3,4,5,6;
    CREATE TABLE window_comparison AS SELECT src,
      count(input90) AS pairs90,count(input240) AS pairs240,
      count(*) FILTER(WHERE input90 IS NULL AND input240 IS NOT NULL) AS extra_rewards,
      count(*) FILTER(WHERE input90 IS NOT NULL AND input240 IS NULL) AS displaced_rewards,
      count(*) FILTER(WHERE input90 IS NOT NULL AND input240 IS NOT NULL AND input90<>input240) AS changed_input
      FROM events WHERE input90 IS NOT NULL OR input240 IS NOT NULL GROUP BY 1;
  `);
  reject(
    db,
    `SELECT 1 WHERE coalesce((SELECT sum(inputs) FROM spin_daily),0)<>(SELECT sum(spins) FROM stream_counts)
    OR (SELECT coalesce(sum(paired),0) FROM spin_daily)<>(SELECT coalesce(sum(pairs),0) FROM spin_seasons)`,
    "Spin inputs do not reconcile",
  );
}

// Retain sets, not sums of daily distinct counts. A wallet is the exact
// address. No attempt is made to link different addresses across migrations.
function totals(db) {
  db.exec(`
    CREATE TABLE card_daily AS
      SELECT card_id,day,count(*) AS supply,count(DISTINCT wallet_id) recipients,sum(paired) AS paired,
        sum(candidate) AS before_pairing,sum(eligible) eligible,sum(eligible240) eligible240,
        count(DISTINCT CASE WHEN eligible THEN wallet_id END) AS wallets
      FROM supply GROUP BY 1,2;
    CREATE TABLE card_totals AS
      SELECT card_id,count(*) AS supply,count(DISTINCT wallet_id) recipients,sum(paired) AS paired,
        sum(candidate) AS before_pairing,sum(eligible) eligible,sum(eligible240) eligible240,
        count(DISTINCT CASE WHEN eligible THEN wallet_id END) AS wallets
      FROM supply GROUP BY 1;
    CREATE TABLE release_daily AS
      SELECT p.rid,s.day,count(*) AS supply,sum(s.paired) AS paired,sum(s.eligible) AS eligible,
        count(DISTINCT CASE WHEN s.eligible THEN s.wallet_id END) AS wallets
      FROM supply s CROSS JOIN policy p USING(card_id) GROUP BY 1,2;
    CREATE TABLE release_supply AS
      SELECT p.rid,count(*) AS supply,sum(s.paired) AS paired,min(s.day) AS first_day,max(s.day) AS last_day,
        count(DISTINCT s.wallet_id) AS recipients
      FROM supply s CROSS JOIN policy p USING(card_id) GROUP BY 1;
    CREATE TABLE purchase_wallets AS
      SELECT p.rid,p.member_id,s.wallet_id,count(*) AS before_pairing,sum(s.eligible) AS eligible,
        sum(s.eligible240) AS eligible240
      FROM supply s CROSS JOIN policy p USING(card_id) WHERE s.candidate GROUP BY 1,2,3;
    CREATE UNIQUE INDEX per_member ON purchase_wallets(rid,member_id,wallet_id);
    CREATE TABLE release_wallets AS SELECT rid,wallet_id,sum(before_pairing) AS before_pairing,
      sum(eligible) AS eligible,sum(eligible240) AS eligible240 FROM purchase_wallets GROUP BY 1,2;
    CREATE UNIQUE INDEX per_release ON release_wallets(rid,wallet_id);
    CREATE TABLE artist_wallets AS SELECT r.artist_id,w.wallet_id,sum(w.before_pairing) AS before_pairing,
      sum(w.eligible) AS eligible,sum(w.eligible240) AS eligible240
      FROM release_wallets w CROSS JOIN releases r USING(rid) GROUP BY 1,2;
    CREATE TABLE member_wallets AS SELECT member_id,wallet_id,sum(before_pairing) AS before_pairing,
      sum(eligible) AS eligible,sum(eligible240) AS eligible240 FROM purchase_wallets GROUP BY 1,2;
    CREATE TABLE all_time AS SELECT artist_id,sum(before_pairing) AS before_pairing,count(*) AS wallets_before,
      sum(eligible) AS eligible,sum(eligible>0) AS wallets,sum(eligible240) AS eligible240,
      sum(eligible240>0) AS wallets240 FROM artist_wallets GROUP BY 1;
    CREATE TABLE member_all_time AS SELECT member_id,sum(before_pairing) AS before_pairing,count(*) AS wallets_before,
      sum(eligible) AS eligible,sum(eligible>0) AS wallets,sum(eligible240) AS eligible240,
      sum(eligible240>0) AS wallets240 FROM member_wallets GROUP BY 1;
    CREATE TABLE release_members AS SELECT rid,member_id,sum(before_pairing) AS before_pairing,
      count(*) AS wallets_before,max(before_pairing) AS top_before,sum(eligible) AS eligible,
      sum(eligible>0) AS wallets,max(eligible) AS top_wallet,sum(eligible240) AS eligible240,
      sum(eligible240>0) AS wallets240,max(eligible240) AS top240 FROM purchase_wallets GROUP BY 1,2;
    CREATE TABLE release_totals AS
      WITH stats AS (
        SELECT rid,sum(before_pairing) AS n,count(*) AS wallets_before,sum(eligible) AS eligible,
          sum(eligible>0) AS wallets,sum(eligible240) AS eligible240,sum(eligible240>0) AS wallets240
        FROM release_wallets GROUP BY 1
      ), rosters AS (
        SELECT rid,count(*) AS before_members,sum(eligible>0) AS members,sum(eligible240>0) AS members240
        FROM release_members GROUP BY 1
      )
      SELECT r.*,s.supply,s.paired,s.recipients,s.first_day,s.last_day,
        coalesce(t.n,0) AS before_pairing,coalesce(t.wallets_before,0) AS wallets_before,
        coalesce(t.eligible,0) AS eligible,coalesce(t.wallets,0) AS wallets,
        coalesce(t.eligible240,0) AS eligible240,coalesce(t.wallets240,0) AS wallets240,
        coalesce(m.before_members,0) AS before_members,coalesce(m.members,0) AS members,coalesce(m.members240,0) AS members240
      FROM release_supply s JOIN releases r USING(rid) LEFT JOIN stats t USING(rid) LEFT JOIN rosters m USING(rid);
  `);
}

const scenarios = [
  ["unadjusted", "before_pairing", "wallets_before", "top_before"],
  ["primary", "eligible", "wallets", "top_wallet"],
  ["extended", "eligible240", "wallets240", "top240"],
];

function rankings(db) {
  db.exec(`CREATE TABLE rankings(scenario TEXT,rid INTEGER,member_id TEXT,mints INTEGER,wallets INTEGER,
    mint_rank INTEGER,wallet_rank INTEGER,relative_index REAL,wallet_index REAL,previous_delta INTEGER,
    rolling5 REAL,rolling10 REAL,anomaly INTEGER,details TEXT,PRIMARY KEY(scenario,rid,member_id)) WITHOUT ROWID`);
  const add = db.prepare(
    "INSERT INTO rankings VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  const groups = Object.groupBy(
    db.prepare("SELECT * FROM release_members").all(),
    (r) => r.rid,
  );
  const releases = db
    .prepare("SELECT * FROM release_totals ORDER BY first_day,slug")
    .all();
  const ids = new Map(releases.map((r) => [r.slug, r.rid]));
  for (const [scenario, n, w, top] of scenarios) {
    for (const artistId of ["triples", "artms"]) {
      const series = [];
      for (const r of releases) {
        if (r.artist_id !== artistId || !r[n]) continue;
        const memberMints = groups[r.rid]
          .filter((m) => m[n] > 0)
          .map((m) => ({
            memberId: m.member_id,
            mintCount: m[n],
            uniqueBuyers: m[w],
            topBuyerMints: m[top],
          }));
        if (memberMints.length < 2) continue;
        series.push({
          artistId,
          slug: r.slug,
          startAt: r.first_day,
          includeInPopularity: true,
          uniqueBuyers: r[w],
          memberMints,
        });
      }
      for (const [slug, stats] of computeArtistSeriesStats(series)) {
        for (const m of stats)
          add.run(
            scenario,
            ids.get(slug),
            m.memberId,
            m.mintCount,
            m.uniqueBuyers,
            m.rank,
            m.uniqueBuyersRank,
            m.relativeIndex,
            m.uniqueBuyersRelativeIndex,
            m.rankDeltaPrev,
            m.rolling5Rank,
            m.rolling10Rank,
            Number(m.isAnomaly),
            JSON.stringify(m),
          );
      }
    }
  }
}

function generation(db, stage) {
  const g = db.prepare("SELECT * FROM generation").get();
  if (
    g?.format !== format ||
    g.stage !== stage ||
    g.primary_seconds !== 90 ||
    g.alternate_seconds !== 240
  )
    throw Error("Expected " + stage + " aggregation");
  return g;
}

function checks(db) {
  const sql = readFileSync(
    new URL("./aggregation.sql", import.meta.url),
    "utf8",
  );
  const [reports, exceptions] = sql.split("-- Exceptions below");
  const run = (part) =>
    part
      .replace(/^--.*$/gm, "")
      .split(";")
      .filter((s) => s.trim())
      .map((s) => db.prepare(s).all());
  const errors = run(exceptions).flat();
  if (errors.length)
    throw Error("Aggregation discrepancies: " + JSON.stringify(errors));
  return run(reports);
}

export function read(file) {
  const db = new DatabaseSync(":memory:");
  try {
    db.prepare("ATTACH DATABASE ? AS agg").run(frozenSource(file));
    db.exec(
      "PRAGMA query_only=ON; PRAGMA agg.mmap_size=2147418112; PRAGMA agg.cache_size=-131072",
    );
    generation(db, "sealed");
    return checks(db);
  } finally {
    db.close();
  }
}

export async function aggregate(
  file,
  projection,
  inputs = policyInputs(),
  progress = () => {},
  applyReview = null,
) {
  const input = new DatabaseSync(":memory:");
  let g;
  try {
    input.prepare("ATTACH DATABASE ? AS agg").run(frozenSource(file));
    g = generation(input, "paired");
  } finally {
    input.close();
  }
  const uri = frozenSource(projection);
  if (g.projection_sha256 !== (await digest(projection)))
    throw Error("Wrong projection digest");
  const db = new DatabaseSync(file);
  try {
    db.prepare("ATTACH DATABASE ? AS p").run(uri);
    db.exec(
      "PRAGMA cache_size=-1572864; PRAGMA temp_store=MEMORY; PRAGMA p.mmap_size=2147418112; BEGIN IMMEDIATE",
    );
    if (generation(db, "paired").projection_sha256 !== g.projection_sha256)
      throw Error("Changed input");
    const policy = loadPolicy(db, inputs);
    // Optional offline review runs inside the sealing transaction. The
    // default path and the original policy fingerprint remain unchanged.
    if (applyReview) applyReview(db, policy);
    for (const seconds of [90, 240]) verifyPairs(db, seconds);
    progress("Verified both pairing windows");
    classify(db);
    progress("Reconciled mint decisions");
    spinSummary(db);
    progress("Computed Spin input and reward summaries");
    totals(db);
    progress("Rebuilt wallet sets");
    rankings(db);
    db.exec("UPDATE generation SET stage='sealed'");
    const results = checks(db);
    if (db.prepare("PRAGMA main.quick_check").get().quick_check !== "ok")
      throw Error("Failed shadow integrity check");
    db.exec("COMMIT");
    return { policy, results };
  } finally {
    db.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === "seal" && args.length === 2)
    console.log(
      JSON.stringify(await aggregate(...args, policyInputs(), console.error)),
    );
  else if (mode === "read" && args.length === 1)
    console.log(JSON.stringify(read(args[0])));
  else throw Error("Pass seal PAIRED PROJECTION or read SEALED");
}
