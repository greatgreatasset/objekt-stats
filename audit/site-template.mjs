// Build a new read model from migrations. This intermediate has no
// releases or sync checkpoints and cannot be selected for website reads.
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { loadCurationData } from "../packages/db/src/curation/loader.ts";
import { inputs } from "./pack-review.mjs";
import { digest, reject } from "./custody.mjs";
import {
  aggregate,
  aggregateHash,
  attach,
  fresh,
  version,
} from "./site-facts.mjs";
import { reviewDigest } from "./checkout-register.mjs";

export const format = "objekt-stats/website/1";
export const facts = "data/raw/shadow-site-facts-2026-12-18-v1.sqlite";
export const factsHash =
  "8c282b0ba23aac6cf57a169573b38ce5e958097497e07072f5d414de8516b0db";
export const memberReview =
  "data/raw/shadow-member-review-2026-12-18-v1.sqlite";
export const fingerprint = (body) =>
  createHash("sha256").update(JSON.stringify(body)).digest("hex");
export function migrations() {
  const dir = new URL("../packages/db/migrations/", import.meta.url);
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .slice(0, 23); // The sealed Phase 4 format uses migrations 0000–0022 only.
  if (
    files.length !== 23 ||
    files.some((f, n) => !f.startsWith(String(n).padStart(4, "0") + "_"))
  )
    throw Error("Expected migrations through 0022");
  return files.map((f) =>
    readFileSync(new URL(f, dir), "utf8").replaceAll("\r\n", "\n"),
  );
}
export function slugify(value) {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\w\s-]/g, "")
    .replace(/\s+/g, "-");
}

function seed(db, data) {
  const artist = db.prepare(
    "INSERT INTO artists(id,name,cosmo_artist_name,is_primary,accent_color,debut_date) VALUES(?,?,?,?,?,?)",
  );
  const member = db.prepare(
    "INSERT INTO members(id,artist_id,code,member_order,name,full_name,cosmo_name,hex_color,reveal_date) VALUES(?,?,?,?,?,?,?,?,?)",
  );
  const event = db.prepare(
    "INSERT INTO events(id,artist_id,event_date,end_date,category,title,summary,source_url) VALUES(?,?,?,?,?,?,?,?)",
  );
  const link = db.prepare(
    "INSERT INTO event_members(event_id,member_id) VALUES(?,?)",
  );
  for (const a of data.artists) {
    artist.run(
      a.id,
      a.name,
      a.cosmoArtistName,
      Number(a.isPrimary),
      a.accentColor,
      a.debutDate,
    );
    for (const m of a.members)
      member.run(
        m.id,
        a.id,
        m.code,
        m.memberOrder,
        m.name,
        m.fullName,
        m.cosmoName,
        m.hexColor,
        m.revealDate,
      );
    for (const e of data.eventsByArtist[a.id] ?? []) {
      event.run(
        e.id,
        a.id,
        e.eventDate,
        e.endDate ?? null,
        e.category,
        e.title,
        e.summary,
        e.sourceUrl ?? null,
      );
      for (const id of e.members) link.run(e.id, id);
    }
  }
}

export function putDays(db) {
  // Supply and Spin inputs are separate streams. A zero-mint day with
  // inputs must survive even when its card had no supply on that date.
  db.exec(`
    CREATE TEMP TABLE days(card_id INTEGER,day TEXT,n INTEGER,recipients INTEGER,inputs INTEGER,
      PRIMARY KEY(card_id,day)) WITHOUT ROWID;
    INSERT INTO days SELECT d.card_id,d.day,d.supply,d.recipients,0 FROM a.card_daily d
      CROSS JOIN site_cards c USING(card_id);
    INSERT INTO days SELECT card_id,day,0,0,n FROM f.spin_days WHERE true
      ON CONFLICT(card_id,day) DO UPDATE SET inputs=excluded.inputs;
    INSERT INTO collection_daily_mints(collection_slug,mint_date,mint_count,unique_minters,spin_count)
      SELECT c.slug,d.day,d.n,d.recipients,d.inputs FROM days d CROSS JOIN site_cards c USING(card_id);
  `);
  reject(
    db,
    `SELECT 1 FROM days d CROSS JOIN site_cards c USING(card_id)
    LEFT JOIN collection_daily_mints m ON m.collection_slug=c.slug AND m.mint_date=d.day
    WHERE (m.mint_count,m.unique_minters,m.spin_count) IS NOT (d.n,d.recipients,d.inputs) LIMIT 1`,
    "Daily copy incomplete",
  );
  db.exec("DROP TABLE temp.days");
}

export async function template(file) {
  const data = loadCurationData(),
    steps = migrations();
  const db = fresh(file);
  try {
    await attach(db, "a", aggregate, aggregateHash);
    await attach(db, "f", facts, factsHash);
    await attach(db, "m", memberReview, inputs.m[1]);
    const meta = db.prepare("SELECT * FROM f.manifest").get();
    if (
      meta.format !== version ||
      meta.stage !== "sealed" ||
      meta.aggregate_hash !== aggregateHash ||
      meta.checkout_hash !== reviewDigest
    )
      throw Error("Wrong facts");
    if (
      JSON.stringify({ artists: data.artists, rounds: data.roundsByArtist }) !==
      db.prepare("SELECT curation FROM a.policy_inputs").get().curation
    )
      throw Error("Roster or release curation changed");
    db.exec(
      "PRAGMA journal_mode=DELETE;PRAGMA cache_size=-524288; PRAGMA a.mmap_size=1073741824;PRAGMA temp_store=FILE;",
    );
    for (const step of steps) db.exec(step);
    db.exec("PRAGMA foreign_keys=ON;BEGIN");
    seed(db, data);
    db.exec(`
      CREATE TABLE site_manifest(format TEXT PRIMARY KEY,aggregate_hash TEXT,facts_hash TEXT,checkout_hash TEXT,
        migration_hash TEXT,curation_hash TEXT,stage TEXT,status TEXT CHECK(status='incomplete'),scenario TEXT,
        snapshot_at TEXT,base_height INTEGER,primary_seconds INTEGER,alternate_seconds INTEGER) STRICT;
      CREATE TABLE site_sources AS SELECT * FROM f.scope;
      CREATE TABLE site_spin_seasons AS SELECT * FROM f.spin_seasons;
      CREATE TABLE site_cards(card_id INTEGER PRIMARY KEY,slug TEXT UNIQUE NOT NULL,rid INTEGER,
        basis TEXT,curated_mechanic TEXT,curated_include INTEGER,curated_price REAL,event_id TEXT,event_slug TEXT,event_name TEXT,
        opening INTEGER,polygon INTEGER,direct INTEGER,paired INTEGER,deducted INTEGER,
        eligible INTEGER,eligible240 INTEGER,wallets INTEGER,eligible_spins INTEGER DEFAULT 0) STRICT;
    `);
    const stamp = db
      .prepare(
        "SELECT strftime('%Y-%m-%dT%H:%M:%SZ',observed_end,'unixepoch') at FROM f.scope WHERE source='base'",
      )
      .get().at;
    db.prepare(
      "INSERT INTO site_manifest VALUES(?,?,?,?,?,?,'template','incomplete',NULL,?,71790000,90,240)",
    ).run(
      format,
      aggregateHash,
      factsHash,
      reviewDigest,
      fingerprint(steps),
      fingerprint(data),
      stamp,
    );
    db.function("site_slug", { deterministic: true }, slugify);
    db.exec(`
      INSERT INTO site_cards(card_id,slug,rid,basis,curated_mechanic,curated_include,curated_price,event_id,event_slug,event_name,
        opening,polygon,direct,paired,deducted,eligible,eligible240,wallets)
      SELECT p.card_id,site_slug(c.artist_id||'-'||c.collection_id),p.rid,p.basis,p.curated_mechanic,p.curated_include,p.curated_price,
        e.event_id,e.event_slug,e.event_name,d.opening,d.polygon,d.direct,t.paired,d.deducted,t.eligible,t.eligible240,t.wallets
        FROM a.policy p JOIN a.cards c USING(card_id) JOIN f.periods d USING(card_id)
        JOIN a.card_totals t USING(card_id) LEFT JOIN m.evidence e USING(card_id) WHERE p.tracked;
      CREATE INDEX site_rid ON site_cards(rid);
      INSERT INTO collections(slug,collection_id,artist_id,member_id,raw_member_name,season,objekt_class,
        collection_no,on_offline,como_amount,total_mints,spun_count,unique_minters,first_mint_at,last_mint_at,updated_at)
      SELECT s.slug,c.collection_id,c.artist_id,p.member_id,c.member,c.season,c.objekt_class,c.collection_no,c.on_offline,
        iif(c.objekt_class IN ('Double','Premier'),2,1),t.supply,coalesce(i.n,0),t.recipients,
        strftime('%Y-%m-%dT%H:%M:%SZ',d.first_at,'unixepoch'),strftime('%Y-%m-%dT%H:%M:%SZ',d.last_at,'unixepoch'),
        (SELECT snapshot_at FROM site_manifest)
      FROM site_cards s JOIN a.cards c USING(card_id) JOIN a.policy p USING(card_id)
        JOIN a.card_totals t USING(card_id) JOIN f.periods d USING(card_id) LEFT JOIN f.spin_cards i USING(card_id);
      INSERT INTO spin_outcome_stats(artist_id,total_paired_spins,blank_count,fco_count,sco_count,premier_count,
        other_count,unique_spinners,sample_start_at,sample_end_at,updated_at)
      SELECT artist_id,n,0,fco,sco,premier,n-fco-sco-premier,wallets,
        strftime('%Y-%m-%dT%H:%M:%SZ',first_at,'unixepoch'),strftime('%Y-%m-%dT%H:%M:%SZ',last_at,'unixepoch'),
        (SELECT snapshot_at FROM site_manifest) FROM f.spin_outcomes;
      INSERT INTO spin_member_outcome_stats(member_id,artist_id,paired_sent_count,paired_pulled_count,
        paired_blank_from_count,paired_rare_pulled_count,updated_at)
      SELECT p.member_id,c.artist_id,sum(coalesce(i.paired,0)),sum(coalesce(o.n,0)),0,sum(coalesce(o.rare,0)),
        (SELECT snapshot_at FROM site_manifest)
      FROM site_cards s JOIN a.cards c USING(card_id) JOIN a.policy p USING(card_id)
        LEFT JOIN f.spin_cards i USING(card_id) LEFT JOIN f.spin_pulls o USING(card_id)
      WHERE p.member_id IS NOT NULL GROUP BY 1,2;
    `);
    reject(
      db,
      `SELECT 1 WHERE (SELECT count(*) FROM site_cards)<>14331
      OR (SELECT sum(total_mints) FROM collections)<>22370976
      OR (SELECT sum(spun_count) FROM collections)<>7661835
      OR (SELECT sum(eligible) FROM site_cards)<>8614822`,
      "Incomplete tracked catalog",
    );
    console.error("Mapping eligible supply IDs to Spin inputs");
    db.exec(`
      CREATE TEMP TABLE paid_inputs AS SELECT i.card_id,count(*) n FROM a.events i NOT INDEXED
        CROSS JOIN a.supply s INDEXED BY one_supply ON s.token_id=i.token_id
        WHERE i.role=0 AND s.eligible=1 AND s.card_id=i.card_id AND i.id>s.id GROUP BY 1;
      UPDATE site_cards SET eligible_spins=x.n FROM paid_inputs x WHERE x.card_id=site_cards.card_id;
    `);
    console.error("Building card-day and Spin tables");
    putDays(db);
    reject(db, "PRAGMA main.foreign_key_check", "Template foreign keys");
    if (db.prepare("PRAGMA main.quick_check").get().quick_check !== "ok")
      throw Error("Invalid template");
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  return digest(file);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv.length !== 3) throw Error("Pass NEW.sqlite");
  console.log(await template(process.argv[2]));
}
