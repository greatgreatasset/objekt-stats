import {
  copyFileSync,
  constants,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { loadCurationData } from "../packages/db/src/curation/loader.ts";
import { digest, reject } from "./custody.mjs";
import { inputs } from "./pack-review.mjs";
import { reviewDigest } from "./checkout-register.mjs";
import {
  aggregate,
  aggregateHash,
  attach,
  impact,
  scenarios,
} from "./site-facts.mjs";
import {
  facts,
  factsHash,
  fingerprint,
  format,
  migrations,
} from "./site-template.mjs";
import { releasePlan, releaseRows, stats } from "./site-releases.mjs";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";

const template = "data/raw/shadow-site-template-2026-12-18-v1.sqlite";
const templateHash =
  "7a761938cb6b07499eb2af598a16e30b57a03aa3c66543d44c81685d87643447";
const seasons = "data/raw/shadow-site-seasons-2026-12-18-v1.sqlite";
const seasonsHash =
  "ca7e8008f4ca2b2852520e26a60431e6845fb6dbab129cdeb3394c8491eb98a7";
export const bindings = {
  format,
  templateHash,
  seasonsHash,
  aggregateHash,
  factsHash,
  reviewDigest,
  impact: inputs.i[1],
};

function cutoffs(db, scenario) {
  db.prepare(
    `CREATE TABLE site_balances AS SELECT * FROM f.balances WHERE scenario=?`,
  ).run(scenario);
  db.exec(`
    CREATE TABLE site_grid_cards AS SELECT * FROM y.grid_cards;
    CREATE UNIQUE INDEX site_grid ON site_grid_cards(card_id);
    INSERT INTO artist_all_time_stats(artist_id,unique_paid_buyers,unique_all_minters,snapshot_block,snapshot_at,updated_at)
      SELECT artist_id,wallets,recipients,base_height,snapshot_at,snapshot_at
      FROM site_balances,site_manifest WHERE member_id='';
    INSERT INTO member_all_time_stats(member_id,artist_id,unique_paid_buyers,unique_all_minters,snapshot_block,snapshot_at,updated_at)
      SELECT member_id,artist_id,wallets,recipients,base_height,snapshot_at,snapshot_at
      FROM site_balances,site_manifest WHERE member_id<>'';
  `);
  db.prepare(
    `WITH counts AS (
     SELECT member_id,season FROM y.buckets WHERE kind='grids' OR scenario=?
     GROUP BY 1,2
   ), summary AS (
     SELECT c.*,m.artist_id,s.season_order,s.first_at,s.last_at,
       coalesce(o.top1,0) a,coalesce(o.top3,0) b,coalesce(o.top10,0) d,coalesce(o.top25,0) e,coalesce(o.top50,0) f,
       coalesce(o.ten_sum,0) ten,coalesce(o.total,0) total,coalesce(o.wallets,0) qty,coalesce(o.share,0) share,
       coalesce(g.top1,0) ga,coalesce(g.top3,0) gb,coalesce(g.top10,0) gd,coalesce(g.top25,0) ge,coalesce(g.top50,0) gf,
       coalesce(g.total,0) grids,coalesce(g.wallets,0) gqty,coalesce(g.share,0) gshare
       FROM counts c JOIN members m ON c.member_id=m.id JOIN y.spans s ON s.season=c.season AND s.artist_id=m.artist_id
       LEFT JOIN y.buckets o ON o.member_id=c.member_id AND o.season=c.season AND o.kind='objects' AND o.scenario=?
       LEFT JOIN y.buckets g ON g.member_id=c.member_id AND g.season=c.season AND g.kind='grids'
   )
   INSERT INTO seasonal_leaderboard_cutoffs(artist_id,season,season_order,member_id,season_start_at,season_end_at,
     objekt_top1,objekt_top3,objekt_top10,objekt_top25,objekt_top50,objekt_top10_sum,objekt_total_eligible,
     objekt_unique_collectors,objekt_top10_share_pct,objekt_top10_est_usd,objekt_cutoff_rank,objekt_buyers_rank,
     grid_top1,grid_top3,grid_top10,grid_top25,grid_top50,grid_total_completed,grid_unique_gridders,grid_top10_share_pct,
     grid_cutoff_rank,updated_at)
    SELECT artist_id,season,season_order,member_id,strftime('%Y-%m-%dT%H:%M:%SZ',first_at,'unixepoch'),
     strftime('%Y-%m-%dT%H:%M:%SZ',last_at,'unixepoch'),a,b,d,e,f,ten,total,qty,share,round(d*3.29,2),
     rank() OVER(PARTITION BY artist_id,season ORDER BY d DESC),
     rank() OVER(PARTITION BY artist_id,season ORDER BY qty DESC),
     ga,gb,gd,ge,gf,grids,gqty,gshare,rank() OVER(PARTITION BY artist_id,season ORDER BY gd DESC),
     (SELECT snapshot_at FROM site_manifest) FROM summary`,
  ).run(scenario, scenario);
}
export function checkSite(db) {
  const sql = readFileSync(
    new URL("./site-checks.sql", import.meta.url),
    "utf8",
  );
  for (const statement of sql
    .replace(/^--.*$/gm, "")
    .split(";")
    .filter((q) => q.trim())) {
    const row = db.prepare(statement).get();
    if (row)
      throw Error(
        "Site discrepancy " +
          JSON.stringify(row) +
          " " +
          statement.trim().slice(0, 55),
      );
  }
  if (db.prepare("PRAGMA main.quick_check").get().quick_check !== "ok")
    throw Error("Site integrity");
}

export async function buildSite(file, scenario) {
  if (!scenarios.includes(scenario)) throw Error("Unknown site scenario");
  frozenSource(template);
  copyFileSync(template, file, constants.COPYFILE_EXCL);
  if ((await digest(file)) !== templateHash)
    throw Error("Unexpected template digest");
  const db = new DatabaseSync(file);
  try {
    await attach(db, "a", aggregate, aggregateHash);
    await attach(db, "i", impact, inputs.i[1]);
    await attach(db, "f", facts, factsHash);
    await attach(db, "y", seasons, seasonsHash);
    const meta = db.prepare("SELECT * FROM site_manifest").get(),
      curation = loadCurationData();
    if (
      meta?.format !== format ||
      meta.stage !== "template" ||
      meta.status !== "incomplete" ||
      meta.aggregate_hash !== aggregateHash ||
      meta.checkout_hash !== reviewDigest ||
      meta.facts_hash !== factsHash ||
      meta.curation_hash !== fingerprint(curation) ||
      meta.migration_hash !== fingerprint(migrations())
    )
      throw Error("Wrong website template");
    db.exec(
      "PRAGMA foreign_keys=ON; PRAGMA cache_size=-262144; PRAGMA temp_store=MEMORY; BEGIN",
    );
    const list = releasePlan(db, scenario);
    releaseRows(db, list, curation);
    stats(db, list, scenario);
    cutoffs(db, scenario);
    db.prepare("UPDATE site_manifest SET stage='sealed',scenario=?").run(
      scenario,
    );
    checkSite(db);
    const counts = db
      .prepare(
        `SELECT sum(eligible) eligible,sum(eligible240) extended,sum(held) held,
       sum(r.include_in_popularity) ranked,(SELECT sum(is_anomaly) FROM sale_round_member_stats) flags
       FROM site_releases JOIN sale_rounds r USING(slug)`,
      )
      .get();
    const expected = {
      baseline: [8614822, 8529970, 0, 221, 88],
      exclude65: [8178726, 8093874, 65, 156, 76],
      joint: [8175546, 8090694, 66, 155],
    }[scenario];
    if (expected.some((v, i) => v !== Object.values(counts)[i]))
      throw Error("Unexpected totals " + JSON.stringify(counts));
    db.exec("COMMIT");
    return counts;
  } finally {
    db.close();
  }
}

export async function build(dir) {
  mkdirSync(dir, { mode: 0o700 });
  const builds = {};
  for (const scenario of scenarios) {
    const file = join(dir, scenario + ".sqlite");
    const counts = await buildSite(file, scenario);
    builds[scenario] = { ...counts, hash: await digest(file) };
    console.log(scenario, builds[scenario]);
  }
  // The manifest is the final step. A partial directory is never selectable.
  writeFileSync(
    join(dir, "bundle.json"),
    JSON.stringify({ bindings, builds }, null, 2) + "\n",
    { flag: "wx", mode: 0o600 },
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv.length !== 3) throw Error("Pass NEW_DIRECTORY");
  await build(process.argv[2]);
}
