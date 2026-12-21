// A private seasonal-only database for the local Worker. Never update a
// published seed or convert a website read model into an ingestion source.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { seasonalCredit } from "../packages/stats/src/seasonal-credit.ts";
import {
  classifyApolloProvenance,
  toApolloSlug,
} from "../packages/stats/src/apollo.ts";
import { resolveLiveCollectionMemberIds } from "../apps/web/src/lib/server/live-leaderboards-spins.ts";
import { aggregate, aggregateHash, attach, fresh } from "./site-facts.mjs";
import { migrations, fingerprint, memberReview } from "./site-template.mjs";
import { inputs } from "./pack-review.mjs";
import { site, start } from "./worker-evidence.mjs";
import { frozenReview } from "./seasonal-evidence.mjs";
import { needsEvidence } from "./broad-evidence.mjs";
import { identify } from "./member-evidence.mjs";
import { digest } from "./custody.mjs";

const sql = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const format = "objekt-stats/broad-cutoffs/1";
const paths = {
  a: aggregate,
  s: site,
  m: memberReview,
  e: "data/raw/shadow-broad-evidence-2026-12-19-v1.sqlite",
};
const hashes = {
  a: aggregateHash,
  s: "f221e32d5d0bc7a9697832c1980d6a2c2b20c5b0f70f1f1a9cf63e0ff5318be4",
  m: inputs.m[1],
  e: "200897c210ba0f42f7c782c645f52d7618d33491d248686b650f02adef09086a",
};
const frozen =
  "a38dfb9f1c1b75895cf289beae498cb81d849705ca2461e4d3e762e742372b43";
export function lineage(mode) {
  assert(["before", "reviewed"].includes(mode));
  return fingerprint({
    format,
    mode,
    start,
    hashes,
    supplement: mode === "reviewed" ? frozen : null,
    migrations: fingerprint(migrations()),
    policy: fingerprint(
      [
        "broad-seed.mjs",
        "broad-wallets.sql",
        "../packages/stats/src/seasonal-credit.ts",
        "../packages/stats/src/apollo.ts",
        "../packages/stats/src/grids.ts",
        "../packages/stats/src/fco.ts",
      ].map((n) => sql(n).replaceAll("\r\n", "\n")),
    ),
  });
}

export function decide(c, ids, evidence) {
  if (c.held || c.basis.startsWith("hold_") || c.basis === "conflict")
    return "held";
  if (["subscription", "dual_distribution"].includes(c.basis))
    return "excluded";
  if (c.basis === "reward" && c.objekt_class !== "Special") return "excluded";
  if (!ids.length) return "unmapped";
  const curated = c.curated_mechanic
    ? {
        saleMechanic: c.curated_mechanic,
        unitPriceUsd: c.curated_price,
        includeInPopularity: !!c.curated_include,
      }
    : undefined;
  return seasonalCredit(
    {
      artistId: c.artist_id,
      season: c.season,
      collectionNo: c.collection_no,
      objektClass: c.objekt_class,
      onOffline: c.on_offline,
    },
    ids.length,
    false,
    evidence,
    curated,
  );
}

function provenance(c, data) {
  const event = data.event;
  return {
    ...classifyApolloProvenance({
      artistId: c.artist_id,
      season: c.season,
      collectionNo: c.collection_no,
      objektClass: c.objekt_class,
      onOffline: c.on_offline,
      description: data.description,
      eventName: event?.name,
      eventSlug: event?.slug,
      eventType: event?.eventType,
      eventDescription: event?.description,
    }),
    eventType: event?.eventType ?? null,
  };
}
function plan(db, mode, supplement) {
  const codes = new Map(
    db
      .prepare("SELECT * FROM main.members")
      .all()
      .map((r) => [r.artist_id + ":" + r.code.toUpperCase(), r.id]),
  );
  const checks = db
    .prepare(
      `SELECT h.*,r.held,c.artist_id,c.season,c.objekt_class,c.collection_no,c.member,c.on_offline,
  p.member_id,p.drop_key,k.total_mints, v.apollo_slug,v.collection_key,v.classifier,v.event_type,v.status,
  t.slug target,t.drop_key target_key,l.payload,l.status lookup,l.http_status
  FROM s.site_cards h JOIN a.cards c USING(card_id) JOIN a.policy p USING(card_id)
  JOIN s.collections k ON k.slug=h.slug LEFT JOIN s.site_releases r ON r.rid=h.rid
  LEFT JOIN m.evidence v USING(card_id) LEFT JOIN e.targets t USING(card_id) LEFT JOIN e.latest l USING(card_id)
  ORDER BY h.card_id`,
    )
    .all();
  assert.equal(checks.length, 14331);
  const insert = db.prepare(
    "INSERT INTO broad_cards VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  const seen = new Set();
  let extra = 0,
    known = 0,
    legacy = 0;
  for (const c of checks) {
    const slug = toApolloSlug(c.season, c.member, c.collection_no);
    const ids =
      c.objekt_class === "Unit"
        ? resolveLiveCollectionMemberIds(
            c.artist_id,
            c.member,
            new Map(),
            codes,
          )
        : c.member_id
          ? [c.member_id]
          : [];
    if (c.objekt_class === "Unit")
      assert.equal(ids.length, 2, "Incomplete Unit");
    const card = supplement.get(c.slug);
    let method = "policy",
      evidence = null,
      key = null;
    if (card) {
      assert.equal(card.slug, slug);
      known++;
      if (mode === "reviewed") {
        method = "supplement";
        key = card.payload.data.id;
        evidence = provenance(c, card.payload.data);
      } else method = "withheld";
    } else if (c.target) {
      assert(
        needsEvidence(c) &&
          c.target === slug &&
          c.target_key === c.drop_key &&
          c.http_status === 200,
      );
      const body = JSON.parse(c.payload);
      assert.equal(identify(slug, body), c.lookup);
      if (c.lookup === "matched") {
        method = "collection";
        key = body.data.id;
        evidence = provenance(c, body.data);
      } else {
        assert(
          c.objekt_class === "Unit" &&
            c.collection_no === "601Z" &&
            c.lookup === "invalid" &&
            !body.data,
        );
        method = "unit_no_record";
      }
      extra++;
    } else if (c.apollo_slug) {
      assert.equal(c.apollo_slug, slug);
      assert.equal(c.status, "matched");
      method = "member";
      key = c.collection_key;
      legacy++;
      evidence = {
        provenanceClass: c.classifier,
        isFreeDistribution: c.classifier === "free_reward",
        eventType: c.event_type,
      };
    } else assert(!needsEvidence(c), "Missing collection evidence");
    if (key !== null) {
      assert(!seen.has(key), "Duplicate Apollo response");
      seen.add(key);
    }
    const credit = decide(c, ids, evidence);
    const net = c.total_mints - c.paired - c.opening - c.polygon - c.direct;
    assert(net >= 0);
    if (c.eligible > 0)
      assert(
        ["shop", "seasonal", "curated"].includes(credit) && net === c.eligible,
        "Lost historical candidate " + c.slug,
      );
    insert.run(
      c.card_id,
      c.slug,
      c.artist_id,
      c.season,
      ids[0] ?? null,
      ids[1] ?? null,
      c.basis,
      method,
      key,
      evidence?.provenanceClass ?? null,
      credit,
      net,
      c.eligible,
    );
  }
  assert.deepEqual([extra, known, legacy], [1376, 36, 2350]);
}
export function summarize(db) {
  return db
    .prepare(
      `SELECT count(*) rows,count(distinct wallet) wallets,sum(objekt_count) objects,sum(grid_count) grids,
 sum(objekt_count>0) object_rows,sum(grid_count>0) grid_rows FROM seasonal_wallet_leaderboard`,
    )
    .get();
}
export function checkTotals(db) {
  const totals = summarize(db);
  const expected = db
    .prepare(
      `SELECT sum(CASE WHEN credit='unit' THEN 2*net WHEN credit IN ('shop','physical','seasonal','curated') THEN net ELSE 0 END) objects,
 sum(iif(credit='grid',net,0)) grids,sum(candidates) candidates FROM broad_cards`,
    )
    .get();
  assert.equal(totals.objects, expected.objects);
  assert.equal(totals.grids, expected.grids);
  assert.equal(expected.grids, 531643);
  assert.equal(expected.candidates, 8178726);
  assert.equal(
    db.prepare("SELECT count(*) n FROM seasonal_leaderboard_cutoffs").get().n,
    224,
  );
  assert(!db.prepare(sql("seasonal-checks.sql")).get(), "Seed cutoff mismatch");
  assert(!db.prepare("PRAGMA foreign_key_check").get());
  return totals;
}

async function build(mode, file) {
  const binding = lineage(mode);
  const supplement = await frozenReview();
  const db = fresh(file);
  try {
    for (const [name, path] of Object.entries(paths))
      await attach(db, name, path, hashes[name]);
    const manifest = db.prepare("SELECT * FROM s.site_manifest").get();
    assert(
      manifest.scenario === "exclude65" &&
        manifest.stage === "sealed" &&
        manifest.status === "incomplete" &&
        manifest.base_height === start &&
        manifest.primary_seconds === 90 &&
        manifest.aggregate_hash === aggregateHash,
    );
    assert.equal(manifest.migration_hash, fingerprint(migrations()));
    assert.equal(
      db.prepare("SELECT aggregation_hash FROM e.batch").get().aggregation_hash,
      aggregateHash,
    );
    db.exec(
      "PRAGMA cache_size=-524288;PRAGMA temp_store=FILE;PRAGMA a.mmap_size=2147418112;",
    );
    for (const step of migrations()) db.exec(step);
    db.exec(`PRAGMA foreign_keys=ON; BEGIN IMMEDIATE;
     INSERT INTO main.artists SELECT * FROM s.artists;
     INSERT INTO main.members SELECT * FROM s.members;
     CREATE TABLE broad_cards(card_id INTEGER PRIMARY KEY,slug TEXT UNIQUE,artist_id TEXT,season TEXT,
       member_id TEXT,second_member TEXT,basis TEXT,source TEXT,apollo_id INTEGER UNIQUE,provenance TEXT,
       credit TEXT,net INTEGER,candidates INTEGER) STRICT;
     CREATE TABLE broad_manifest(format TEXT PRIMARY KEY,mode TEXT,binding TEXT,through INTEGER,stage TEXT,
       status TEXT CHECK(status='incomplete'),totals TEXT) STRICT;`);
    plan(db, mode, supplement);
    console.log("Mapped", mode);
    const indexes = db
      .prepare(
        "SELECT name,sql FROM main.sqlite_schema WHERE tbl_name='seasonal_wallet_leaderboard' AND type='index' AND sql IS NOT NULL",
      )
      .all();
    assert.deepEqual(indexes.map((i) => i.name).sort(), [
      "idx_swl_grd",
      "idx_swl_obj",
    ]);
    for (const i of indexes) db.exec("DROP INDEX main." + i.name);
    db.exec(sql("broad-wallets.sql"));
    console.log("Loaded balances", mode);
    for (const i of indexes) db.exec(i.sql);
    const totals = checkTotals(db);
    // Four additional member-seasons have shop-associated random packs,
    // but no member-choice observations. Verify both sides of the roster.
    assert(
      !db
        .prepare(
          `SELECT artist_id,season,member_id FROM s.seasonal_leaderboard_cutoffs
      EXCEPT SELECT artist_id,season,member_id FROM main.seasonal_leaderboard_cutoffs`,
        )
        .get(),
    );
    assert.deepEqual(
      db
        .prepare(
          `SELECT artist_id,season,member_id FROM main.seasonal_leaderboard_cutoffs
      EXCEPT SELECT artist_id,season,member_id FROM s.seasonal_leaderboard_cutoffs ORDER BY 3`,
        )
        .all()
        .map((r) => [r.artist_id, r.season, r.member_id]),
      ["chaewon", "jiyeon", "seoah", "sullin"].map((m) => [
        "triples",
        "Cream01",
        "triples-" + m,
      ]),
    );
    db.prepare(
      "INSERT INTO broad_manifest VALUES(?,?,?,?,'sealed','incomplete',?)",
    ).run(format, mode, binding, start, JSON.stringify(totals));
    db.exec("COMMIT");
    console.log(totals);
  } finally {
    db.close();
  }
  console.log("Seed SHA-256", await digest(file));
}

export function checkBinding(db, mode) {
  const m = db.prepare("SELECT * FROM broad_manifest").get();
  assert(
    m?.format === format &&
      m.binding === lineage(mode) &&
      m.mode === mode &&
      m.through === start &&
      m.stage === "sealed" &&
      m.status === "incomplete",
    "Wrong seed generation",
  );
  assert.equal(db.prepare("SELECT count(*) n FROM sync_state").get().n, 0);
  return JSON.parse(m.totals);
}
export async function checkSeed(file, hash, mode) {
  const db = new DatabaseSync(":memory:");
  try {
    await attach(db, "b", file, hash);
    db.exec("PRAGMA query_only=ON; PRAGMA b.cache_size=-262144");
    assert(!db.prepare("PRAGMA b.foreign_key_check").get());
    const expected = checkBinding(db, mode);
    assert.equal(db.prepare("PRAGMA b.quick_check").get().quick_check, "ok");
    assert.deepEqual({ ...checkTotals(db) }, expected);
    console.log(expected);
  } finally {
    db.close();
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [command, mode, file, hash] = process.argv.slice(2);
  if (command === "build" && !hash) await build(mode, file);
  else if (command === "check" && hash) await checkSeed(file, hash, mode);
  else throw Error("Pass build MODE NEW.sqlite or check MODE SEED SHA256");
}
