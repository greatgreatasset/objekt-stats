// A new private, read-only-after-build input for the real streaming
// aggregator. Exclude exactly the unresolved and open sessions at this cut.
import { DatabaseSync } from "node:sqlite";
import { openSync, closeSync } from "node:fs";
import assert from "node:assert/strict";
import { verify, pinned } from "./legacy-sources.mjs";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { digest } from "./custody.mjs";
import { boundary } from "./trade-boundary.mjs";
import { slugifyCollection } from "../packages/indexer/src/constants.ts";
const file = process.argv[2];
if (!/^data\/raw\/trade-stage-[a-zA-Z0-9-]+\.sqlite$/.test(file))
  throw Error("Pass a fresh private trade-stage-*.sqlite path");
const files = await verify(["comparison", "membership", "idx"]);
closeSync(openSync(file, "wx", 0o600));
const db = new DatabaseSync(file);
try {
  for (const [alias, key] of [
    ["src", "comparison"],
    ["proof", "membership"],
    ["idx", "idx"],
  ])
    db.prepare("ATTACH DATABASE ? AS " + alias).run(frozenSource(files[key]));
  db.exec("PRAGMA cache_size=-524288;BEGIN");
  const { base, pending, held } = boundary(db);
  console.log("Boundary", base.last_block, pending.length, held.length);
  db.exec(`CREATE TABLE sources(name TEXT PRIMARY KEY,sha TEXT);
 CREATE TABLE deferred(chain TEXT,block INTEGER,idx INTEGER,reason TEXT,PRIMARY KEY(chain,block,idx)) WITHOUT ROWID;
 CREATE TABLE collection_catalog(col_id INTEGER PRIMARY KEY,slug TEXT UNIQUE,collection_id TEXT,artist_id TEXT,raw_member TEXT,season TEXT,objekt_class TEXT,collection_no TEXT,on_offline TEXT,image_url TEXT,background_color TEXT);
 CREATE TABLE closed(transferred_at TEXT,block_number INTEGER,log_index INTEGER,chain TEXT,token_id INTEGER NOT NULL,
  col_id INTEGER NOT NULL,tx BLOB,sender BLOB,recipient BLOB,PRIMARY KEY(transferred_at,block_number,log_index,chain)) STRICT,WITHOUT ROWID;
 CREATE VIEW raw_transfers AS SELECT '0x'||lower(hex(tx)) tx_hash,log_index,token_id,chain,block_number,transferred_at,
  '0x'||lower(hex(sender)) from_addr,'0x'||lower(hex(recipient)) to_addr FROM closed;
 CREATE TABLE token_collections(token_id INTEGER PRIMARY KEY,col_id INTEGER NOT NULL);`);
  for (const k in files)
    db.prepare("INSERT INTO sources VALUES(?,?)").run(k, pinned[k][1]);
  const mark = db.prepare("INSERT INTO deferred VALUES(?,?,?,?)");
  for (const l of pending) mark.run("base", l.block, l.idx, "open");
  for (const l of held) mark.run("polygon", l.block, l.idx, "held");
  const insert = db.prepare(
    "INSERT INTO collection_catalog VALUES(?,?,?,?,?,?,?,?,?,?,?)",
  );
  for (const c of db
    .prepare(
      "SELECT s.*,c.image_url,c.background_color FROM src.cards s LEFT JOIN idx.collection_catalog c ON c.slug=s.slug",
    )
    .iterate()) {
    insert.run(
      c.card_id,
      c.slug ?? slugifyCollection(c.artist_id + "-" + c.collection_id),
      c.collection_id,
      c.artist_id,
      c.member,
      c.season,
      c.objekt_class,
      c.collection_no,
      c.on_offline,
      c.image_url ?? "",
      c.background_color ?? "",
    );
  }
  // Synthetic numeric keys are injective in (contract,token) for this adapter.
  // They are never used for metadata lookups outside the staging file.
  const copy =
    db.prepare(`INSERT INTO closed SELECT strftime('%Y-%m-%dT%H:%M:%fZ',l.ts,'unixepoch'),l.block,l.idx,l.chain,
 l.token*4+CASE l.source WHEN 'polygon-triples' THEN 0 WHEN 'polygon-artms' THEN 1 WHEN 'abstract' THEN 2 WHEN 'base' THEN 3 END,
 l.card,l.hash,l.sent,l.received FROM src.legs l LEFT JOIN deferred d USING(chain,block,idx)
 WHERE l.chain=? AND l.eligible=1 AND l.ambiguous=0 AND d.idx IS NULL`);
  for (const chain of ["polygon", "abstract", "base"]) {
    const r = copy.run(chain);
    const stats = JSON.parse(
      db.prepare("SELECT metrics FROM proof.runs WHERE pass=?").get(chain)
        .metrics,
    );
    assert.equal(
      r.changes,
      stats.raw - stats.ineligible - stats.held - stats.open,
    );
    console.log(chain, r.changes);
  }
  db.exec(`INSERT INTO token_collections SELECT token_id,col_id FROM closed WHERE 1
   ON CONFLICT(token_id) DO UPDATE SET col_id=NULL WHERE excluded.col_id<>token_collections.col_id`);
  assert.equal(db.prepare("PRAGMA main.quick_check").get().quick_check, "ok");
  db.exec("COMMIT");
} finally {
  db.close();
}
console.log(file, await digest(file));
