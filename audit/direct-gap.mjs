// Reconstruct the short snapshot without touching the historical databases.
// The fitted prefix is a diagnostic, never an issuance or eligibility rule.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  mkdtempSync,
  unlinkSync,
  rmdirSync,
  existsSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { verify, pinned } from "./legacy-sources.mjs";
import { digest } from "./custody.mjs";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { aggregateTradesAndEmitSql } from "../packages/indexer/src/aggregate.ts";
import { detectTradesFromTransfers } from "@objekt-stats/stats";
import {
  groupTokens,
  closestPrefix,
  fit,
  count,
  difference,
  alternatives,
  forceMappings,
  exchange,
} from "./direct-model.mjs";
import { tables, inserts } from "./trade-proof.mjs";

const out = process.argv[2];
if (
  out &&
  (!/^data\/raw\/direct-gap-[a-zA-Z0-9-]+\.json$/.test(out) || existsSync(out))
)
  throw Error("Expected fresh private direct-gap-*.json");
const files = await verify(["idx", "web", "comparison", "membership"]);
const db = new DatabaseSync(":memory:");
const query = (sql) => db.prepare(sql).all();
const temp = mkdtempSync(join(tmpdir(), "objekt-direct-"));
const sqlFile = join(temp, "sample.sql");
try {
  for (const [alias, path] of Object.entries(files))
    db.prepare("ATTACH DATABASE ? AS " + alias).run(frozenSource(path));
  // Every input on this replay was independently located in the Transfer ledger.
  const proof = query("SELECT * FROM comparison.sample_compare")[0];
  assert.equal(proof.old_legs, 191124);
  assert.equal(
    proof.absent + proof.conflicts + proof.time_changes + proof.excluded,
    0,
  );
  const legs =
    query(`SELECT t.tx_hash txHash,t.log_index logIndex,t.token_id tokenId,t.chain,t.block_number blockNumber,
   t.transferred_at transferredAt,t.from_addr [from],t.to_addr [to],t.slug,c.artist_id artist,
   r.block_number minted,r.chain origin,c.fetched_at catalogAt
   FROM comparison.sample t CROSS JOIN idx.collection_catalog c LEFT JOIN idx.raw_mints r USING(token_id)
   WHERE c.slug=t.slug ORDER BY t.block_number,t.log_index`);
  assert.equal(legs.length, proof.old_legs);
  const trades = detectTradesFromTransfers(legs).trades;
  const swapped = new Set(
    trades.flatMap((t) => t.allLegs.map((l) => l.tokenId)),
  );
  const tracked = legs.filter(
    (l) => l.artist === "triples" || l.artist === "artms",
  );
  const old = new Map(
    query(
      "SELECT collection_slug k,direct_transfer_count n FROM web.collection_trade_stats",
    ).map((r) => [r.k, r.n]),
  );
  const deficits = difference(
    count(tracked, (l) => l.slug),
    old,
  );
  const needed = [...deficits.values()].reduce((a, b) => a + b, 0);
  assert.equal(needed, 6957);
  assert([...deficits.values()].every((n) => n > 0));
  const min = Number(
    query(
      "SELECT value FROM idx.cursors WHERE key='abstract:backfill_min_block'",
    )[0].value,
  );
  assert.equal(min, legs[0].blockNumber);
  const knownMint = (l) => l.origin === "abstract" && l.minted >= min;
  const direct = tracked.filter((l) => !swapped.has(l.tokenId));
  const tokens = groupTokens(direct);
  const notRecent = groupTokens(direct.filter((l) => !knownMint(l)));
  const { best, omitted, exceptions, next } = fit(notRecent, deficits);
  const selected = omitted.flatMap((t) => t.rows);
  const unknown = new Set(omitted.map((t) => t.id));
  assert.equal(selected.length, needed);
  assert.equal(
    difference(
      count(selected, (l) => l.slug),
      deficits,
    ).size,
    0,
  );
  const dates = count(
    selected,
    (l) => l.artist + "|" + l.transferredAt.slice(0, 10),
  );
  const days = new Map(
    query(
      "SELECT bucket,direct_diff FROM membership.comparison WHERE scope='day' AND pass='sample' AND direct_diff<>0",
    ).map((r) => [r.bucket, r.direct_diff]),
  );
  assert.equal(difference(dates, days).size, 0);

  function forced(d) {
    const status = forceMappings(tokens, deficits, d);
    const unknowns = tokens.filter((t) => !status.has(t.id));
    const determined = tokens.filter((t) => status.get(t.id));
    for (const [id, missing] of status) assert.equal(missing, unknown.has(id));
    return {
      forcedOmissions: determined.length,
      forcedLegs: determined.reduce((s, t) => s + t.rows.length, 0),
      unknown: unknowns.length,
      ambiguousCards: new Set(unknowns.map((t) => t.slug)).size,
      remainingLegs:
        selected.length - determined.reduce((s, t) => s + t.rows.length, 0),
    };
  }
  const pairs = exchange(tokens, unknown);
  const other = new Set(unknown);
  for (const p of pairs) {
    for (const id of p.remove) other.delete(id);
    for (const id of p.add) other.add(id);
  }
  const alternate = direct.filter((l) => other.has(l.tokenId));
  assert.equal(
    difference(
      count(alternate, (l) => l.slug),
      deficits,
    ).size,
    0,
  );
  assert.equal(
    difference(
      count(alternate, (l) => l.artist + "|" + l.transferredAt.slice(0, 10)),
      days,
    ).size,
    0,
  );
  // A check independent of the transfer residuals. Compare the next new
  // catalog row's highest mapped token with the interval identified above.
  // Catalog times are collection-level only, never per-token receipts.
  const timestamp = query(
    "SELECT min(updated_at) at_time,max(updated_at) last_time FROM web.collection_trade_stats",
  )[0];
  assert.equal(timestamp.at_time, timestamp.last_time);
  const timing = query(`WITH first_later AS (
     SELECT col_id,fetched_at FROM idx.collection_catalog
     WHERE fetched_at>(SELECT max(updated_at) FROM web.collection_trade_stats)
     ORDER BY fetched_at,col_id LIMIT 1)
   SELECT c.col_id,c.fetched_at,max(t.token_id) hi FROM first_later c
   CROSS JOIN idx.token_collections t ON c.col_id=t.col_id GROUP BY 1,2`)[0];
  assert(timing.hi > best.through && timing.hi < next);
  assert.equal(pairs.length, 266);
  assert.notDeepEqual(other, unknown);
  const figures = {
    timing,
    changed: [...unknown].filter((id) => !other.has(id)).length,
    balancedPairs: pairs.length,
    cardsOnly: forced(null),
    cardsAndDays: forced(days),
    tracked: tracked.length,
    confirmedTokenIds: swapped.size,
    untradedTokens: tokens.length,
    noPriority: closestPrefix(groupTokens(tracked), deficits),
    swapsFirst: closestPrefix(tokens, deficits),
    recentFirst: closestPrefix(
      groupTokens(tracked.filter((l) => !knownMint(l))),
      deficits,
    ),
    both: best,
    next,
    knownRecentLegs: direct.filter(
      (l) => knownMint(l) && l.tokenId <= best.through,
    ).length,
    exceptions: exceptions.length,
    priorPolygon: exceptions.filter((t) => t.rows[0].origin === "polygon")
      .length,
    candidateTokens: omitted.length,
    candidateLegs: selected.length,
    repeatLegs: selected.length - omitted.length,
    exactExchanges: alternatives(tokens, unknown),
    earlyCatalog: selected.filter(
      (l) => l.catalogAt <= "2026-11-23T16:44:21.747Z",
    ).length,
    absentCard: selected.filter((l) => !old.has(l.slug)).length,
    latestMissingDate: new Date(
      Math.max(...selected.map((l) => Date.parse(l.transferredAt))),
    ).toISOString(),
  };
  console.log(figures);

  const report = {
    version: 1,
    kind: "conditional reconstruction",
    sources: Object.fromEntries(
      Object.keys(files).map((k) => [k, pinned[k][1]]),
    ),
    figures,
    pairs,
    byDay: Object.fromEntries([...dates].sort()),
    retained: exceptions.map((t) => t.id),
    positions: selected.map((l) => [l.blockNumber, l.logIndex, l.tokenId]),
  };
  // Re-execute the real short-window aggregator with only mappings varied.
  db.exec(`CREATE TABLE raw_transfers AS SELECT * FROM comparison.sample;
   CREATE TABLE masked(token_id INTEGER PRIMARY KEY);
   CREATE TABLE token_metadata AS SELECT DISTINCT c.* FROM idx.token_metadata c
     WHERE c.token_id IN (SELECT token_id FROM raw_transfers);
   CREATE UNIQUE INDEX token_key ON token_metadata(token_id)`);
  db.exec("CREATE TEMP TABLE master AS SELECT * FROM main.token_metadata");
  const execute = (ids) => {
    const put = db.prepare("INSERT INTO masked VALUES(?)");
    for (const token of ids) put.run(token);
    db.exec(
      "DELETE FROM main.token_metadata WHERE token_id IN (SELECT token_id FROM masked)",
    );
    for (const t of tables)
      db.exec("CREATE TABLE " + t + " AS SELECT * FROM web." + t + " WHERE 0");
    const generated = aggregateTradesAndEmitSql(db, {
      tradesOutFile: sqlFile,
      now: "2026-11-23T16:44:21.747Z",
    });
    assert.equal(generated.confirmedTradedObjekts, 66016);
    inserts(db, sqlFile);
    const checks = {};
    for (const table of tables) {
      const fields = query("PRAGMA main.table_info(" + table + ")").map(
        (r) => r.name,
      );
      // Keep descriptive media out of the statistical check. Compare timestamps
      // and the full recent feed separately so media drift stays visible.
      const keys = fields
        .filter(
          (s) =>
            ![
              "updated_at",
              "front_image_url",
              "background_color",
              "side_a_summary",
              "side_b_summary",
            ].includes(s),
        )
        .join(",");
      const gaps = (left, right, columns) =>
        query(
          "SELECT count(*) n FROM (SELECT " +
            columns +
            " FROM " +
            left +
            "." +
            table +
            " EXCEPT SELECT " +
            columns +
            " FROM " +
            right +
            "." +
            table +
            ")",
        )[0].n;
      assert.equal(
        query("SELECT count(*) n FROM main." + table)[0].n,
        query("SELECT count(*) n FROM web." + table)[0].n,
      );
      const r = {
        n: query("SELECT count(*) n FROM main." + table)[0].n,
        missing: gaps("web", "main", keys),
        extra: gaps("main", "web", keys),
        rawDifferences: gaps("web", "main", "*") + gaps("main", "web", "*"),
      };
      checks[table] = r;
    }
    console.table(checks);
    for (const c of Object.values(checks))
      assert.equal(c.missing + c.extra + c.rawDifferences, 0);
    return checks;
  };
  report.checks = execute(unknown);
  if (pairs.length) {
    for (const t of tables) db.exec("DROP TABLE main." + t);
    db.exec(
      "DELETE FROM main.masked; DELETE FROM main.token_metadata; INSERT INTO main.token_metadata SELECT * FROM master",
    );
    report.alternate = execute(other);
  }
  if (out) {
    writeFileSync(out, JSON.stringify(report) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
    console.log(out, await digest(out));
  }
} finally {
  db.close();
  if (existsSync(sqlFile)) unlinkSync(sqlFile);
  rmdirSync(temp);
}
