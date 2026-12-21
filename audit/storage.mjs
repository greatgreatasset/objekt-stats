// Read-only Base source -> migrated in-memory D1 model. This is a size
// experiment, never an import. Missing Spin senders preclude actual pairing.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { loadCurationData } from "@objekt-stats/db/curation-loader";
import { fixture } from "../apps/web/test/live-fixture.mjs";
import { inferAutoRoundGroup } from "../apps/web/src/lib/server/live-sync.ts";
import {
  archiveTracked,
  trackedPrefix,
} from "../apps/web/src/lib/server/tracked-archive.ts";
import {
  archiveIgnoredMints,
  archivePrefix,
} from "../apps/web/src/lib/server/ignored-archive.ts";
import { restoreTrackedRows } from "./restore-tracked.mjs";
import { restoreIgnoredRows } from "./restore-ignored.mjs";

const { db, DB, one } = fixture();
const source = pathToFileURL(
  process.argv[2] ?? "data/raw/base-backfill.sqlite",
);
source.search = "?mode=ro";
db.prepare("ATTACH DATABASE ? AS src").run(source.href);
const objects = new Map();
const bucket = {
  async put(key, value) {
    if (!objects.has(key)) objects.set(key, Buffer.from(value));
  },
  async get(key) {
    const data = objects.get(key);
    return { size: data.length, text: async () => data.toString() };
  },
};
const measured = [
  "live_mint_events",
  "live_round_buyers",
  "processed_live_mints",
  "processed_live_spins",
  "ignored_mint_archives",
  "archive_batches",
  "archived_mints",
  "archived_spins",
  "archived_buyers",
  "archive_cards",
  "archive_groups",
  "archive_wallets",
];
function measure() {
  const pages = db
    .prepare(
      `SELECT s.tbl_name AS name,sum(d.pgsize) bytes FROM main.dbstat d
    JOIN main.sqlite_schema s ON d.name=s.name GROUP BY 1`,
    )
    .all()
    .filter((r) => measured.includes(r.name));
  return {
    byTable: Object.fromEntries(pages.map((p) => [p.name, p.bytes])),
    totalBytes: pages.reduce((s, p) => s + p.bytes, 0),
  };
}
function fingerprints() {
  const tables = {};
  for (const [table, order] of [
    ["live_mint_events", "token_id"],
    ["processed_live_mints", "token_id"],
    ["processed_live_spins", "tx_hash,log_index"],
    ["live_round_buyers", "round_slug,member_id,wallet"],
  ]) {
    const hash = createHash("sha256");
    const stmt = db.prepare("SELECT * FROM " + table + " ORDER BY " + order);
    stmt.setReturnArrays(true);
    for (const row of stmt.iterate()) hash.update(JSON.stringify(row) + "\n");
    tables[table] = hash.digest("hex");
  }
  return tables;
}
const now = Date.now;
try {
  const key = (name) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const lookup = new Map();
  db.exec("DELETE FROM members; DELETE FROM artists");
  for (const a of loadCurationData("data").artists) {
    db.prepare("INSERT INTO artists VALUES(?,?,?,?,?,?)").run(
      a.id,
      a.name,
      a.name,
      +(a.id === "triples"),
      "#fff",
      "2022-01-01",
    );
    for (const m of a.members) {
      db.prepare("INSERT INTO members VALUES(?,?,?,?,?,?,?,?,?)").run(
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
      for (const alias of [m.name, m.cosmoName])
        lookup.set(a.id + ":" + key(alias), m.id);
    }
  }
  db.function(
    "member_for",
    (artist, name) => lookup.get(artist + ":" + key(name)) ?? null,
  );
  db.function(
    "round_for",
    (a, s, c, n, o) => inferAutoRoundGroup(a, s, c, n, o).slug,
  );
  db.exec(`
    INSERT INTO live_sync_guard(chain,owner,expires_at,block_number,complete)
      SELECT 'base','size-test',unixepoch()+3600,MAX(to_block),1 FROM src.synced_ranges
      WHERE chain='base' AND kind='mints';
    INSERT INTO collections(slug,collection_id,artist_id,member_id,raw_member_name,season,objekt_class,collection_no,on_offline,updated_at)
      SELECT slug,collection_id,artist_id,member_for(artist_id,raw_member),raw_member,season,objekt_class,collection_no,on_offline,fetched_at
      FROM src.collection_catalog WHERE artist_id IN ('triples','artms');
    INSERT INTO live_mint_events(token_id,tx_hash,log_index,block_number,minted_at,minter,tx_wallet_mints,status,collection_slug,wallet_applied)
      SELECT m.token_id,tx_hash,0,block_number,minted_at,lower(minter),1,
        CASE WHEN c.slug IS NULL THEN 'ignored' ELSE 'published' END,c.slug,c.slug IS NOT NULL
      FROM src.raw_mints m JOIN src.token_collections t USING(token_id) JOIN src.collection_catalog k USING(col_id)
      LEFT JOIN collections c ON c.slug=k.slug WHERE m.chain='base';
    INSERT INTO processed_live_mints SELECT token_id,minted_at FROM live_mint_events;
    CREATE TEMP TABLE groups AS SELECT slug,round_for(artist_id,season,objekt_class,collection_no,on_offline) AS round_slug,
      member_id FROM collections WHERE member_id IS NOT NULL;
    INSERT INTO live_round_buyers
      SELECT g.round_slug,g.member_id,e.minter,count(*),max(e.minted_at) FROM groups g
      JOIN live_mint_events e ON e.collection_slug=g.slug GROUP BY 1,2,3;
    -- Preserve actual key sizes. Placeholder addresses and blank outcomes
    -- model storage only and must never be used to publish statistics.
    INSERT INTO processed_live_spins(tx_hash,log_index,wallet,token_id,spun_at,input_artist_id,
      input_member_id,input_collection_id,input_member_name,input_class,input_season,input_collection_no,
      input_image_url,status,synced_at,block_number)
      SELECT s.tx_hash,s.log_index,substr(s.tx_hash,1,42),s.token_id,s.spun_at,k.artist_id,
        c.member_id,k.collection_id,k.raw_member,k.objekt_class,k.season,k.collection_no,k.image_url,'blank',s.spun_at,s.block_number
      FROM src.raw_spins s LEFT JOIN src.token_collections t USING(token_id) LEFT JOIN src.collection_catalog k USING(col_id)
      LEFT JOIN collections c ON c.slug=k.slug WHERE s.chain='base';
  `);
  const volume = one(`SELECT count(*) mints,sum(status='published') tracked,
    (julianday(max(minted_at))-julianday(min(minted_at))) days,
    (SELECT count(*) FROM processed_live_spins) spins,(SELECT count(*) FROM live_round_buyers) buyers
    FROM live_mint_events`);
  assert.equal(
    volume.mints,
    one("SELECT count(*) n FROM src.raw_mints WHERE chain='base'").n,
  );
  db.exec("DETACH DATABASE src");
  const before = measure();
  console.log({ volume, before });
  const original = fingerprints();
  Date.now = () => Date.UTC(2099, 0, 1);
  while (await archiveTracked(DB, bucket, "size-test", "30")) {}
  console.log("Verified tracked pages", objects.size);
  while (await archiveIgnoredMints(DB, bucket, "size-test", "30")) {}
  Date.now = now;
  const after = measure();
  assert.equal(one("SELECT count(*) n FROM live_mint_events").n, 0);
  assert.equal(one("SELECT count(*) n FROM archived_mints").n, volume.tracked);
  assert.equal(one("SELECT count(*) n FROM archived_spins").n, volume.spins);
  const objectBytes = [...objects.values()].reduce((s, b) => s + b.length, 0);
  console.log({
    after,
    objects: objects.size,
    objectBytes,
    annualizedBytes: Math.round((after.totalBytes * 365) / volume.days),
  });
  const head = one(
    "SELECT digest FROM archive_batches ORDER BY id DESC LIMIT 1",
  ).digest;
  await restoreTrackedRows(
    db,
    (name) => objects.get(trackedPrefix + name).toString(),
    head,
  );
  await restoreIgnoredRows(db, (name) =>
    objects.get(archivePrefix + name).toString(),
  );
  assert.deepEqual(fingerprints(), original);
  console.log("All four source table fingerprints matched after recovery.");
} finally {
  Date.now = now;
  db.close();
}
