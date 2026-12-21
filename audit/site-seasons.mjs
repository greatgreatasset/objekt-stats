// Offline member-choice cutoffs, not official COSMO eligibility rules.
// Recompute each season from recipients across all its component releases.
import { pathToFileURL } from "node:url";
import { classifyGridRewardSco } from "../packages/stats/src/grids.ts";
import { parseCosmoSeasonRank } from "../packages/stats/src/seasons.ts";
import {
  aggregate,
  aggregateHash,
  attach,
  fresh,
  scenarios,
} from "./site-facts.mjs";
import { facts, factsHash } from "./site-template.mjs";
import { digest, reject } from "./custody.mjs";

export function summarize(db, scenario, field) {
  if (!scenarios.includes(scenario) || !["objects", "grids"].includes(field))
    throw Error("Bad season scope");
  const value =
    field === "grids"
      ? "grids"
      : { baseline: "n", exclude65: "n-held", joint: "n-held-sibling" }[
          scenario
        ];
  db.prepare(
    `
    WITH ranked AS (
      SELECT member_id,season,${value} qty,
        row_number() OVER(PARTITION BY member_id,season ORDER BY (${value}) DESC) pos
        FROM quantities WHERE (${value})>0
    )
    INSERT INTO buckets SELECT ?,?,member_id,season,count(*),sum(qty),max(qty),
      coalesce(max(qty) FILTER(WHERE pos=3),0),coalesce(max(qty) FILTER(WHERE pos=10),0),
      coalesce(max(qty) FILTER(WHERE pos=25),0),coalesce(max(qty) FILTER(WHERE pos=50),0),
      sum(qty) FILTER(WHERE pos<=10),round(100.0*sum(qty) FILTER(WHERE pos<=10)/sum(qty),2)
      FROM ranked GROUP BY member_id,season`,
  ).run(scenario, field);
}

async function build(out) {
  const db = fresh(out);
  try {
    await attach(db, "a", aggregate, aggregateHash);
    await attach(db, "f", facts, factsHash);
    db.exec(
      "PRAGMA temp_store=FILE;PRAGMA cache_size=-131072;PRAGMA a.mmap_size=1073741824;BEGIN",
    );
    db.function(
      "is_grid",
      { deterministic: true },
      (artist, season, cls, num, channel) =>
        Number(!!classifyGridRewardSco(artist, season, cls, num, channel)),
    );
    db.function("season_order", { deterministic: true }, (s) =>
      parseCosmoSeasonRank(s),
    );
    db.exec(`
      CREATE TEMP TABLE mapping AS SELECT c.card_id,c.artist_id,c.season,p.member_id,x.cohort,
        is_grid(c.artist_id,c.season,c.objekt_class,c.collection_no,c.on_offline) grid
        FROM a.cards c JOIN a.policy p USING(card_id) LEFT JOIN f.exclusions x USING(rid)
        WHERE p.tracked AND p.member_id IS NOT NULL;
      CREATE UNIQUE INDEX temp.map_card ON mapping(card_id);
      CREATE TABLE grid_cards AS SELECT g.card_id,t.supply-t.paired-d.opening-d.polygon-d.direct n
        FROM mapping g JOIN a.card_totals t USING(card_id) JOIN f.periods d USING(card_id)
        WHERE grid;
      CREATE TABLE spans AS SELECT artist_id,season,season_order(season) season_order,
        min(first_at) first_at,max(last_at) last_at
        FROM mapping JOIN f.periods USING(card_id) GROUP BY 1,2;
      CREATE TEMP TABLE quantities AS SELECT p.member_id,p.season,s.wallet_id,sum(s.eligible) n,
        sum(CASE WHEN p.cohort='open' THEN s.eligible ELSE 0 END) held,
        sum(CASE WHEN p.cohort='companion' THEN s.eligible ELSE 0 END) sibling,
        sum(p.grid) grids
        FROM a.supply s CROSS JOIN mapping p USING(card_id)
        WHERE s.eligible OR (p.grid AND s.reason='reward' AND NOT s.paired) GROUP BY 1,2,3;
      CREATE TABLE buckets(scenario TEXT,kind TEXT,member_id TEXT,season TEXT,wallets INTEGER,total INTEGER,
        top1 INTEGER,top3 INTEGER,top10 INTEGER,top25 INTEGER,top50 INTEGER,ten_sum INTEGER,share REAL,
        PRIMARY KEY(scenario,kind,member_id,season)) WITHOUT ROWID;
    `);
    summarize(db, "baseline", "grids");
    for (const scenario of scenarios) {
      console.error("Ranking seasonal candidate counts", scenario);
      summarize(db, scenario, "objects");
    }
    reject(
      db,
      `SELECT 1 FROM f.balances b LEFT JOIN (
      SELECT scenario,member_id,sum(total) n FROM buckets WHERE kind='objects' GROUP BY 1,2
    ) u USING(scenario,member_id)
    WHERE b.member_id<>'' AND b.eligible<>coalesce(u.n,0)
    UNION ALL SELECT 1 WHERE (SELECT sum(n) FROM grid_cards) IS NOT (SELECT sum(total) FROM buckets WHERE kind='grids')
      OR EXISTS(SELECT 1 FROM spans WHERE season_order IS NULL) LIMIT 1`,
      "Season totals mismatch",
    );
    db.exec(
      "CREATE TABLE manifest(facts_hash TEXT,aggregate_hash TEXT,stage TEXT,status TEXT)",
    );
    db.prepare("INSERT INTO manifest VALUES(?,?,'sealed','incomplete')").run(
      factsHash,
      aggregateHash,
    );
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  return digest(out);
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv.length !== 3) throw Error("Pass NEW.sqlite");
  console.log(await build(process.argv[2]));
}
