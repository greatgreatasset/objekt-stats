// Reconstruct the selected historical member-choice wallet set only. Wallet
// IDs are private references into the pinned aggregation, never D1 addresses.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { aggregate, aggregateHash, attach, fresh } from "./site-facts.mjs";
import { site, start } from "./worker-evidence.mjs";
import { digest } from "./custody.mjs";

const siteHash =
  "f221e32d5d0bc7a9697832c1980d6a2c2b20c5b0f70f1f1a9cf63e0ff5318be4";
const format = "objekt-stats/seasonal-seed/1";
export function verifySeed(db) {
  const manifest = db.prepare("SELECT * FROM seed_manifest").get();
  assert(
    manifest?.format === format &&
      manifest.through === start &&
      manifest.aggregate_hash === aggregateHash &&
      manifest.site_hash === siteHash &&
      manifest.status === "incomplete",
  );
  const totals = db
    .prepare(
      `SELECT count(*) rows,count(distinct wallet_id) wallets,sum(objects) objects,sum(grids) grids,
    sum(objects>0) objectKeys,sum(grids>0) gridKeys,sum(objects>0 AND grids>0) both FROM quantities`,
    )
    .get();
  for (const [col, prefix] of [
    ["objects", "objekt"],
    ["grids", "grid"],
  ]) {
    const total =
      col === "objects" ? "objekt_total_eligible" : "grid_total_completed";
    const mismatch = db
      .prepare(
        `WITH ordered AS (
      SELECT member_id,season,${col} n, row_number() OVER(PARTITION BY member_id,season ORDER BY ${col} DESC) pos
      FROM quantities WHERE ${col}>0
    ), stats AS (
      SELECT member_id,season,count(*) w,sum(n) n,sum(n) FILTER(WHERE pos<=10) topSum,
       ${[1, 3, 10, 25, 50].map((i) => "max(n) FILTER(WHERE pos=" + i + ") t" + i).join(",")}
      FROM ordered GROUP BY 1,2
    ), ranked AS (
      SELECT c.*,s.w,s.n,s.topSum,s.t1,s.t3,s.t10,s.t25,s.t50,
       rank() OVER(PARTITION BY c.artist_id,c.season ORDER BY coalesce(t10,0) DESC) cutoff,
       rank() OVER(PARTITION BY c.artist_id,c.season ORDER BY coalesce(w,0) DESC) collectors
      FROM s.seasonal_leaderboard_cutoffs c LEFT JOIN stats s USING(member_id,season)
    ) SELECT count(*) n FROM ranked WHERE ${total}<>coalesce(n,0)
     OR ${prefix}_unique_${col === "objects" ? "collectors" : "gridders"}<>coalesce(w,0)
     OR ${[1, 3, 10, 25, 50].map((i) => prefix + "_top" + i + "<>coalesce(t" + i + ",0)").join(" OR ")}
     OR ${prefix}_top10_share_pct<>coalesce(round(100.0*topSum/n,2),0)
     OR ${prefix}_cutoff_rank<>cutoff
     ${col === "objects" ? "OR objekt_top10_sum<>coalesce(topSum,0) OR objekt_buyers_rank<>collectors" : ""}`,
      )
      .get();
    assert.equal(mismatch.n, 0, col + " seed mismatches");
  }
  assert.equal(
    db.prepare("SELECT count(*) n FROM s.seasonal_leaderboard_cutoffs").get().n,
    220,
  );
  assert.equal(
    db.prepare("SELECT count(*) n FROM s.seasonal_wallet_leaderboard").get().n,
    0,
  );
  assert.equal(totals.objects, 8178726);
  assert.equal(totals.grids, 531643);
  assert.equal(db.prepare("PRAGMA seed.quick_check").get().quick_check, "ok");
  return totals;
}

async function build(file) {
  const db = fresh(file);
  try {
    await attach(db, "a", aggregate, aggregateHash);
    await attach(db, "s", site, siteHash);
    const manifest = db.prepare("SELECT * FROM s.site_manifest").get();
    assert(
      manifest?.aggregate_hash === aggregateHash &&
        manifest.base_height === start &&
        manifest.scenario === "exclude65" &&
        manifest.stage === "sealed" &&
        manifest.status === "incomplete",
    );
    db.exec(`PRAGMA cache_size=-196608; PRAGMA temp_store=FILE; BEGIN;
   CREATE TEMP TABLE eligible_cards AS
    SELECT h.card_id,c.member_id,c.season,coalesce(r.held,0) held,g.card_id IS NOT NULL grid
    FROM s.site_cards h JOIN s.collections c USING(slug)
    LEFT JOIN s.site_releases r USING(rid) LEFT JOIN s.site_grid_cards g ON g.card_id=h.card_id
    WHERE c.member_id IS NOT NULL;
   CREATE UNIQUE INDEX temp.card ON eligible_cards(card_id);
   CREATE TABLE quantities(member_id TEXT,season TEXT,wallet_id INTEGER,objects INTEGER NOT NULL,grids INTEGER NOT NULL,
    PRIMARY KEY(member_id,season,wallet_id),CHECK(objects>=0 AND grids>=0 AND objects+grids>0)) STRICT, WITHOUT ROWID;
   INSERT INTO quantities SELECT c.member_id,c.season,x.wallet_id,sum(x.eligible AND NOT c.held),sum(c.grid AND x.reason='reward' AND NOT x.paired)
    FROM a.supply x CROSS JOIN eligible_cards c USING(card_id)
    WHERE (x.eligible AND NOT c.held) OR (x.reason='reward' AND NOT x.paired AND c.grid) GROUP BY 1,2,3;
   CREATE TABLE seed_manifest(format TEXT PRIMARY KEY,through INTEGER,aggregate_hash TEXT,site_hash TEXT,status TEXT CHECK(status='incomplete')) STRICT;`);
    db.prepare("INSERT INTO seed_manifest VALUES(?,?,?,?,'incomplete')").run(
      format,
      start,
      aggregateHash,
      siteHash,
    );
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}
async function check(file, hash) {
  const db = new DatabaseSync(":memory:");
  try {
    await attach(db, "s", site, siteHash);
    await attach(db, "seed", file, hash);
    db.exec("PRAGMA query_only=ON");
    console.log(verifySeed(db), hash);
  } finally {
    db.close();
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [mode, file, hash] = process.argv.slice(2);
  if (mode === "build" && file && !hash) {
    await build(file);
    await check(file, await digest(file));
  } else if (mode === "check" && file && hash) await check(file, hash);
  else throw Error("Pass build NEW.sqlite or check SEED.sqlite SHA256");
}
