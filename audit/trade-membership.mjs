// Reproduce the two old aggregates and independently rebuild exact address
// sets from the sealed chain window. Only the new, private shadow is written.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { digest, shadow, reject } from "./custody.mjs";
import { pinned, verify } from "./legacy-sources.mjs";
import { catalog, population, replayTransfers } from "./trade-replay.mjs";

const path = process.argv[2];
if (!/^data\/raw\/trade-membership-[a-zA-Z0-9-]+\.sqlite$/.test(path))
  throw Error("Use a fresh private trade-membership-*.sqlite");
const { comparison, idx, web, published } = await verify(
  ["comparison", "idx", "web", "published"],
  { comparison: process.argv[3] },
);
function run(db, label, chain, sql, params, meta, cutoff) {
  const rows = db.prepare(sql);
  rows.setReturnArrays(true);
  const result = replayTransfers(
    pop,
    label,
    chain,
    rows.iterate(...params),
    meta,
    cutoff,
  );
  console.log(result);
  db.prepare("INSERT INTO runs VALUES(?,?,?)").run(
    label,
    chain,
    JSON.stringify(result),
  );
}
const pop = population();
// The digest-pinned generated file is a comparison source. Only its three
// aggregate INSERTs go to an isolated in-memory database with no attachments.
function snapshot(db) {
  const memory = new DatabaseSync(":memory:");
  try {
    const sql = readFileSync(published, "utf8");
    for (const table of [
      "collection_trade_stats",
      "daily_trade_stats",
      "member_trade_stats",
    ]) {
      const fields = db
        .prepare("PRAGMA web.table_info(" + table + ")")
        .all()
        .map((c) => c.name);
      memory.exec("CREATE TABLE " + table + "(" + fields.join(",") + ")");
      for (const m of sql.matchAll(
        new RegExp(
          "INSERT OR REPLACE INTO " + table + " [\\s\\S]*?;(?=\\r?\\n)",
          "g",
        ),
      ))
        memory.exec(m[0]);
      const rows = memory.prepare("SELECT * FROM " + table).all();
      assert(rows.length > 0);
      for (const r of rows) add("archive", table, r);
      for (const r of db.prepare("SELECT * FROM web." + table).iterate())
        add("sample", table, r);
    }
  } finally {
    memory.close();
  }
  function add(pass, table, r) {
    const scope =
      table === "daily_trade_stats"
        ? "day"
        : table === "collection_trade_stats"
          ? "card"
          : "member";
    const key =
      r.collection_slug ?? r.member_id ?? r.artist_id + "|" + r.trade_date;
    const put = (scope, people, legs = 0, sessions = 0, direct = 0) =>
      db
        .prepare("INSERT INTO expected VALUES(?,?,?,?,?,?,?)")
        .run(
          pass,
          pop.bucket(scope, key, r.artist_id).id,
          people,
          legs,
          sessions,
          direct,
          r.artist_id,
        );
    put(
      scope,
      r.unique_traders,
      r.traded_count ?? r.traded_objekts,
      r.trade_sessions,
      r.direct_transfer_count ?? r.direct_transfers,
    );
    if (scope !== "day") {
      put(scope + "-over", r.unique_overpayers, 0, r.clean_solo_2x_count);
      put(scope + "-ed", r.same_edition_overpayers, 0, r.same_edition_2x_count);
    }
  }
}
shadow({ logs: comparison, idx, web }, path, (db) => {
  db.exec(`PRAGMA idx.cache_size=-512000;
 CREATE TABLE sources(name TEXT PRIMARY KEY,sha TEXT NOT NULL);
 CREATE TABLE runs(pass TEXT,chain TEXT,metrics TEXT,PRIMARY KEY(pass,chain));
 CREATE TABLE buckets(id INTEGER PRIMARY KEY,scope TEXT,bucket TEXT,artist TEXT,UNIQUE(scope,bucket));
 CREATE TABLE actors(id INTEGER PRIMARY KEY,address BLOB NOT NULL CHECK(length(address)=20));
 CREATE TABLE membership(bucket_id INTEGER REFERENCES buckets,actor INTEGER REFERENCES actors,bits INTEGER NOT NULL CHECK(bits BETWEEN 1 AND 31),PRIMARY KEY(bucket_id,actor)) WITHOUT ROWID;
 CREATE TABLE counts(pass TEXT,bucket_id INTEGER REFERENCES buckets,legs INTEGER,sessions INTEGER,direct INTEGER,PRIMARY KEY(pass,bucket_id)) WITHOUT ROWID;
 CREATE TABLE expected(pass TEXT,bucket_id INTEGER,people INTEGER,legs INTEGER,sessions INTEGER,direct INTEGER,artist TEXT,PRIMARY KEY(pass,bucket_id)) WITHOUT ROWID;
 CREATE TABLE streams AS SELECT * FROM logs.streams;
 CREATE TABLE inventory AS SELECT * FROM logs.inventory;`);
  for (const k of ["comparison", "idx", "web", "published"])
    db.prepare("INSERT INTO sources VALUES(?,?)").run(k, pinned[k][1]);
  for (const table of ["sample_compare", "compare"])
    reject(
      db,
      "SELECT 1 FROM logs." +
        table +
        " WHERE absent+conflicts+time_changes+excluded<>0",
      "Incomplete legacy match",
    );
  reject(
    db,
    "SELECT 1 FROM inventory WHERE missing_in_old_range>0",
    "Holes in independent comparison",
  );
  snapshot(db);
  const members = db.prepare("SELECT * FROM web.members").all();
  const historical = catalog(
    db
      .prepare(
        "SELECT *,raw_member member,col_id card_id FROM idx.collection_catalog",
      )
      .all(),
    members,
  );
  const current = catalog(
    db.prepare("SELECT * FROM logs.cards").all(),
    members,
  );
  const keys = new Map();
  for (const [id, m] of current) {
    if (keys.has(m.slug)) throw Error("Conflicting metadata slug " + m.slug);
    keys.set(m.slug, id);
  }
  run(
    db,
    "sample",
    "abstract",
    `SELECT unixepoch(s.transferred_at),s.block_number,s.log_index,s.token_id,s.tx_hash,s.from_addr,s.to_addr,t.col_id
   FROM logs.sample s LEFT JOIN idx.token_collections t USING(token_id) ORDER BY s.block_number,s.log_index`,
    [],
    historical,
  );
  const fields =
    "ts,block,idx,token,'0x'||lower(hex(hash)),'0x'||lower(hex(sent)),'0x'||lower(hex(received))";
  for (const chain of ["polygon", "abstract", "base"]) {
    if (chain !== "base")
      run(
        db,
        "archive",
        chain,
        `SELECT ${fields},m.col_id FROM logs.historical h
     LEFT JOIN idx.token_collections m ON m.token_id=h.token WHERE chain=? ORDER BY block,idx`,
        [chain],
        historical,
      );
    const end = db
      .prepare("SELECT min(cutoff) ts FROM streams WHERE chain=?")
      .get(chain).ts;
    run(
      db,
      chain,
      chain,
      `SELECT ${fields},card,source,ambiguous FROM logs.legs WHERE chain=? ORDER BY block,idx`,
      [chain],
      current,
      end,
    );
  }
  const wallet = db.prepare("INSERT INTO actors VALUES(?,?)");
  for (const [address, id] of pop.actors)
    wallet.run(id, Buffer.from(address.slice(2), "hex"));
  const save = db.prepare("INSERT INTO membership VALUES(?,?,?)");
  const bucket = db.prepare("INSERT INTO buckets VALUES(?,?,?,?)");
  const count = db.prepare("INSERT INTO counts VALUES(?,?,?,?,?)");
  for (const b of pop.buckets.values()) {
    bucket.run(b.id, b.scope, b.key, b.artist);
    for (const [pass, c] of b.counts)
      count.run(pass, b.id, c.legs, c.sessions, c.direct);
    for (const [id, bits] of [...b.people].sort((a, b) => a[0] - b[0]))
      save.run(b.id, id, bits);
    b.people.clear();
  }
  db.exec(`CREATE TABLE cardinality AS SELECT bucket_id,
   sum(bits&1<>0) sample,sum(bits&2<>0) archive,sum(bits&4<>0) polygon,sum(bits&8<>0) abstract,sum(bits&16<>0) base,
   sum(bits&12<>0) legacy,sum(bits&28<>0) combined,sum((bits&12<>0) AND (bits&16<>0)) shared,
   sum(bits&1<>0 AND bits&2=0) short_only,sum(bits&2<>0 AND bits&12=0) old_only,
   sum(bits&2=0 AND bits&12<>0) new_only FROM membership GROUP BY bucket_id;
   CREATE UNIQUE INDEX cardinality_key ON cardinality(bucket_id);
   CREATE VIEW comparison AS WITH keys AS (
      SELECT pass,bucket_id FROM expected UNION SELECT pass,bucket_id FROM counts WHERE pass IN ('sample','archive'))
   SELECT k.pass,b.scope,b.bucket,b.artist,e.people expected,
     coalesce(CASE k.pass WHEN 'sample' THEN a.sample ELSE a.archive END,0) n,
     coalesce(c.legs,0)-coalesce(e.legs,0) legs_diff,coalesce(c.direct,0)-coalesce(e.direct,0) direct_diff,
     coalesce(c.sessions,0)-coalesce(e.sessions,0) sessions_diff
     FROM keys k JOIN buckets b ON b.id=k.bucket_id
     LEFT JOIN expected e USING(pass,bucket_id) LEFT JOIN counts c USING(pass,bucket_id)
     LEFT JOIN cardinality a USING(bucket_id);`);
  console.table(
    db
      .prepare(
        `SELECT pass,scope,count(*) buckets,sum(n) n,sum(coalesce(expected,0)<>n) different,
   sum(legs_diff<>0 OR sessions_diff<>0 OR direct_diff<>0) volume_diffs FROM comparison GROUP BY 1,2`,
      )
      .all(),
  );
});
console.log(path, await digest(path));
