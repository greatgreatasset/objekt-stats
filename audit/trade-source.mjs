// Build a private, event-keyed comparison between the independently replayed
// Transfer ledger, the November full trade index and the short web sample.
import { DEFAULT_EXCLUDED_TRADE_ADDRESSES } from "@objekt-stats/stats";
import { shadow, digest, reject } from "./custody.mjs";
import { pinned, verify } from "./legacy-sources.mjs";
const out = process.argv[2];
if (!/^data\/raw\/trade-source-[a-zA-Z0-9-]+\.sqlite$/.test(out))
  throw Error("Use a fresh private trade-source-*.sqlite");
const files = await verify(["logs", "projection", "idx", "trades"]);
const excluded = [...DEFAULT_EXCLUDED_TRADE_ADDRESSES]
  .map((s) => "'" + s + "'")
  .join(",");
shadow(files, out, (db) => {
  db.exec(`PRAGMA projection.cache_size=-512000; PRAGMA idx.cache_size=-256000;
 CREATE TABLE provenance(name TEXT PRIMARY KEY,sha TEXT NOT NULL);
 CREATE TABLE streams AS SELECT c.source,c.chain,c.contract,k.first_block,k.last_block,b.time cutoff,
   (SELECT sum(n) FROM logs.scans s WHERE s.source=c.source AND s.kind='other') raw_count
 FROM projection.coverage k JOIN logs.contracts c USING(source)
 JOIN logs.blocks b ON b.chain=c.chain AND b.height=k.last_block
 WHERE k.kind='other' AND k.missing_blocks=0;
 CREATE TABLE old_ranges AS SELECT * FROM trades.synced_ranges WHERE kind='transfers';
 CREATE TEMP TABLE aliases AS SELECT slug,artist_id,collection_id FROM idx.collection_catalog;
 CREATE UNIQUE INDEX temp.alias ON aliases(artist_id,collection_id);
 CREATE TABLE cards AS SELECT c.*,k.slug FROM projection.cards c LEFT JOIN aliases k
   ON k.artist_id=c.artist_id AND k.collection_id=c.collection_id;
 CREATE UNIQUE INDEX card_key ON cards(card_id);
 CREATE TABLE historical(chain TEXT,block INTEGER,idx INTEGER,token INTEGER NOT NULL,
   hash BLOB NOT NULL CHECK(length(hash)=32),sent BLOB NOT NULL CHECK(length(sent)=20),
   received BLOB NOT NULL CHECK(length(received)=20),ts INTEGER NOT NULL,
   PRIMARY KEY(chain,block,idx)) STRICT, WITHOUT ROWID;
 CREATE TABLE sample AS SELECT t.*,k.slug FROM idx.raw_transfers t
 LEFT JOIN idx.token_collections m USING(token_id) LEFT JOIN idx.collection_catalog k USING(col_id);
 CREATE UNIQUE INDEX sample_key ON sample(chain,block_number,log_index);
 CREATE TABLE legs(chain TEXT,block INTEGER,idx INTEGER,source TEXT NOT NULL,ts INTEGER NOT NULL,
   token INTEGER NOT NULL,hash BLOB NOT NULL CHECK(length(hash)=32),
   sent BLOB NOT NULL CHECK(length(sent)=20),received BLOB NOT NULL CHECK(length(received)=20),
   card INTEGER,ambiguous INTEGER NOT NULL,eligible INTEGER NOT NULL,
   PRIMARY KEY(chain,block,idx)) STRICT, WITHOUT ROWID;`);
  if (db.prepare("SELECT count(*) n FROM streams").get().n !== 4)
    throw Error("Incomplete coverage");
  for (const k of Object.keys(files))
    db.prepare("INSERT INTO provenance VALUES(?,?)").run(k, pinned[k][1]);
  console.log("Copying comparison positions");
  db.exec(`INSERT INTO historical SELECT chain,block_number,log_index,token_id,
   unhex(substr(tx_hash,3)),unhex(substr(from_addr,3)),unhex(substr(to_addr,3)),unixepoch(transferred_at)
   FROM trades.raw_transfers INDEXED BY idx_raw_transfers_chain_block;`);
  const insert = db.prepare(`INSERT INTO legs
   SELECT ?,e.block_number,e.log_index,e.source,b.time,e.token_id,unhex(substr(e.tx_hash,3)),
    unhex(substr(e.sender,3)),unhex(substr(e.recipient,3)),m.card_id,
    CASE WHEN ?='polygon' AND r.token_id IS NOT NULL THEN 1 ELSE 0 END,
    e.sender<>e.recipient AND e.sender NOT IN (${excluded}) AND e.recipient NOT IN (${excluded})
   FROM logs.events e CROSS JOIN logs.blocks b
   LEFT JOIN projection.token_cards m ON m.token_id=e.token_id
   LEFT JOIN projection.pair_review r ON r.token_id=e.token_id
   WHERE e.source=? AND e.kind='other' AND b.chain=? AND b.height=e.block_number`);
  for (const s of db.prepare("SELECT * FROM streams ORDER BY source").all()) {
    const { changes } = insert.run(s.chain, s.chain, s.source, s.chain);
    console.log(s.source, changes);
    if (changes !== s.raw_count) throw Error("Event count mismatch");
  }
  db.exec(`CREATE TABLE compare AS
 SELECT h.chain, count(*) AS old_legs,sum(l.idx IS NULL) AS absent,
 sum(l.idx IS NOT NULL AND (h.token,h.hash,h.sent,h.received) IS NOT (l.token,l.hash,l.sent,l.received)) AS conflicts,
 sum(l.idx IS NOT NULL AND h.ts<>l.ts) AS time_changes,
 sum(l.eligible=0) AS excluded
 FROM historical h LEFT JOIN legs l USING(chain,block,idx) GROUP BY 1;
 CREATE TABLE sample_compare AS SELECT count(*) old_legs,sum(l.idx IS NULL) absent,
 sum(l.idx IS NOT NULL AND (s.token_id,s.tx_hash,s.from_addr,s.to_addr) IS NOT
   (l.token,'0x'||lower(hex(l.hash)),'0x'||lower(hex(l.sent)),'0x'||lower(hex(l.received)))) conflicts,
 sum(l.idx IS NOT NULL AND unixepoch(s.transferred_at)<>l.ts) time_changes,sum(l.eligible=0) excluded
 FROM sample s LEFT JOIN legs l ON s.chain=l.chain AND s.block_number=l.block AND s.log_index=l.idx;
 CREATE TABLE inventory AS SELECT l.source, count(*) n,sum(eligible) eligible,
 sum(eligible AND l.block BETWEEN r.from_block AND r.to_block AND h.idx IS NULL) missing_in_old_range,
 sum(eligible AND (r.to_block IS NULL OR l.block>r.to_block)) extension,
 sum(eligible AND ambiguous) ambiguous,sum(eligible AND card IS NULL) unresolved
 FROM legs l LEFT JOIN old_ranges r ON r.chain=l.chain LEFT JOIN historical h ON h.chain=l.chain AND h.block=l.block AND h.idx=l.idx GROUP BY 1;`);
  reject(
    db,
    "SELECT 1 FROM inventory i JOIN streams s USING(source) WHERE i.n<>s.raw_count",
    "Inconsistent inventory",
  );
  for (const t of ["compare", "sample_compare", "inventory"])
    console.table(db.prepare("SELECT * FROM " + t).all());
});
console.log(out, await digest(out));
