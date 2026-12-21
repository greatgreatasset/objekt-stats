// A fixed evidence release, never a rule for future webshop inventory.
import { closeSync, openSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { digest, reject } from "./custody.mjs";
import { identify } from "./member-evidence.mjs";
import { catalog, announcement, format } from "./pack-sources.mjs";
import { decision, pools, schedule } from "./pack-rules.mjs";

export const inputs = {
  a: [
    "aggregate",
    "83319c35e20547eceb823ef66759ed273eb2cc727ed1850adca5e5cd2f265453",
  ],
  m: [
    "member-review",
    "041024bafc9e789bcaa3d1c836ba702a2faac54b2a9b3408f489c22383bb678c",
  ],
  i: [
    "member-impact",
    "938f396671cefd71c641ed01f651c834d6b165e621c87a55717831779c4302bd",
  ],
  z: [
    "pack-sources",
    "c6ea3d84df14dddf888264b4bac6c44b4ee892c71c8e3a78558627519f8f26f0",
  ],
  f: [
    "pack-fill",
    "40b3589382ed2d7a12ef4599a3fb569871d1b83793b5f40bbef95a21374b85d9",
  ],
  logs: [
    "events",
    "d4cd810f2262f6fb9bc7427c745cf0e9c0ff4055a69da1c322cf4cf80b6ff903",
  ],
};
export const baseline = "data/raw/shadow-aggregate-2026-12-18-v1.sqlite";
export const projection = "data/raw/shadow-projection-2026-12-18-v1.sqlite";
export const reviewFormat = "objekt-stats/pack-review/1";

export function validateRoster(event, page, original, extra) {
  const roster = new Map();
  for (const c of page.cards) {
    if (
      c.artist !== event.artist_id ||
      c.season !== event.season ||
      roster.has(c.key)
    )
      throw Error("Unexpected campaign card " + c.key);
    roster.set(c.key, c.id);
  }
  for (const { key, id } of original) {
    if ((page.complete || roster.has(key)) && roster.get(key) !== id)
      throw Error("Catalog disagrees with member " + key);
    roster.set(key, id);
  }
  for (const { ref, body } of extra) {
    const json = JSON.parse(body);
    if (
      page.complete ||
      identify(ref, json) !== "matched" ||
      json.data.event?.id !== event.event_id ||
      json.data.event?.slug !== event.event_slug ||
      roster.has(ref)
    )
      throw Error("Wrong supplemental card " + ref);
    roster.set(ref, null);
  }
  if (roster.size !== page.total || original.length !== event.cards)
    throw Error("Incomplete roster for " + event.event_slug);
  return roster;
}

function rosters(db) {
  for (const schema of ["z", "f"]) {
    const b = db.prepare("SELECT * FROM " + schema + ".batch").get();
    if (
      b?.format !== format ||
      b.review_hash !== inputs.m[1] ||
      b.stage !== "closed" ||
      b.expected !==
        db
          .prepare(
            "SELECT count(*) n FROM " +
              schema +
              ".latest WHERE status=200 AND error IS NULL",
          )
          .get().n
    )
      throw Error("Incomplete campaign capture");
  }
  db.exec(`CREATE TABLE roster(card_id INTEGER PRIMARY KEY,event_id TEXT,slug TEXT,member TEXT,cls TEXT,number TEXT,
    source TEXT,reviewed INTEGER,artist TEXT,season TEXT) STRICT;
    CREATE TABLE campaigns(event_id TEXT PRIMARY KEY,slug TEXT UNIQUE,expected INTEGER,first_page INTEGER,
      reviewed INTEGER,members INTEGER,units INTEGER,notice TEXT,verified_author TEXT) STRICT;`);
  const add = db.prepare("INSERT INTO roster VALUES(?,?,?,?,?,?,?,?,?,?)");
  const campaign = db.prepare(
    "INSERT INTO campaigns VALUES(?,?,?,?,?,?,?,?,?)",
  );
  const all = new Map();
  for (const c of db
    .prepare("SELECT * FROM a.cards WHERE artist_id IN ('triples','artms')")
    .all()) {
    const key =
      c.artist_id + "|" + c.collection_id.toLowerCase().replaceAll(" ", "-");
    if (all.has(key)) throw Error("Ambiguous collection " + key);
    all.set(key, c);
  }
  const extra = Object.groupBy(
    db.prepare("SELECT ref,body FROM f.latest WHERE kind='member'").all(),
    (r) => JSON.parse(r.body).data.event.id,
  );
  const rows = db
    .prepare(
      `SELECT v.*,z.body FROM m.events v JOIN z.latest z ON z.kind='catalog' AND z.ref=v.event_slug`,
    )
    .all();
  const members =
    db.prepare(`SELECT e.apollo_slug AS key,c.collection_id AS id,e.announcement,e.card_id
    FROM m.evidence e JOIN m.cards c USING(card_id) WHERE e.event_id=?`);
  const notices = new Map(
    db
      .prepare("SELECT ref,body FROM z.latest WHERE kind='notice'")
      .all()
      .map((r) => [r.ref, announcement(r.ref, r.body)]),
  );
  for (const e of rows) {
    if (e.body.match(/event:\$R\[\d+\]=\{id:"([^"]+)"/)?.[1] !== e.event_id)
      throw Error("Wrong catalog UUID " + e.event_slug);
    const page = catalog(e.event_slug, e.body);
    const original = members.all(e.event_id);
    const keys = validateRoster(e, page, original, extra[e.event_id] ?? []);
    const byKey = new Map(original.map((c) => [c.key, c]));
    const names = new Set();
    let units = 0;
    for (const [key, id] of keys) {
      const c = all.get(e.artist_id + "|" + key),
        match = page.cards.find((x) => x.key === key);
      if (
        !c ||
        (id !== null && c.collection_id !== id) ||
        c.season !== e.season ||
        (match &&
          (match.member !== c.member ||
            match.no !== c.collection_no ||
            match.cls !== c.objekt_class)) ||
        (byKey.has(key) && byKey.get(key).card_id !== c.card_id)
      )
        throw Error("Unknown catalog entry " + key);
      if (c.objekt_class === "Unit") units++;
      else names.add(c.member);
      add.run(
        c.card_id,
        e.event_id,
        e.event_slug,
        c.member,
        c.objekt_class,
        c.collection_no,
        match ? "page" : byKey.has(key) ? "frozen_member" : "supplement",
        Number(byKey.has(key)),
        c.artist_id,
        c.season,
      );
    }
    const links = new Set(original.map((c) => c.announcement));
    if (links.size !== 1 || (e.members === 1 && (names.size !== 1 || units)))
      throw Error("Check split event " + e.event_slug);
    const url = original[0].announcement;
    const author =
      e.artist_id === "triples" ? "triplescosmos" : "official_artms";
    const verified =
      notices.has(url) && url.startsWith("https://x.com/" + author + "/");
    if (e.members === 1 && !verified) throw Error("Missing solo notice");
    campaign.run(
      e.event_id,
      e.event_slug,
      page.total,
      page.cards.length,
      e.cards,
      names.size,
      units,
      url,
      verified ? author : null,
    );
  }
  reject(
    db,
    `SELECT 1 WHERE (SELECT count(*) FROM campaigns)<>183 OR (SELECT sum(reviewed) FROM roster)<>2350
    OR (SELECT count(*) FROM roster WHERE source='supplement')<>(SELECT count(*) FROM f.latest)
    OR EXISTS(SELECT 1 FROM campaigns c LEFT JOIN roster r USING(event_id)
       GROUP BY c.event_id HAVING count(r.card_id)<>c.expected OR sum(r.reviewed)<>c.reviewed)`,
    "Roster gaps",
  );
}

function adjudicate(db) {
  db.exec(`CREATE TABLE reviewed AS SELECT d.*,p.notice,p.verified_author,p.members AS roster_members,
    CASE WHEN d.signal='shop_vs_mixed' THEN 'disputed'
      WHEN d.basis='shop_inferred' AND NOT d.sale_supported THEN 'held'
      WHEN f.event_key IS NOT NULL THEN 'flagged' END scope
    FROM i.decisions d JOIN campaigns p USING(event_id) JOIN roster r ON r.card_id=d.card_id AND r.event_id=d.event_id
    LEFT JOIN i.flagged f ON f.event_key=d.event_key;
    CREATE UNIQUE INDEX reviewed_card ON reviewed(card_id);
    CREATE TABLE findings(event_key TEXT PRIMARY KEY,scope TEXT,slug TEXT,number TEXT,old_slug TEXT,
      cards INTEGER,supply INTEGER,eligible INTEGER,notice TEXT,basis TEXT,note TEXT,reference TEXT,hold INTEGER) STRICT;
    CREATE TABLE assignments(card_id INTEGER PRIMARY KEY,code INTEGER,pool INTEGER,start_at INTEGER) STRICT;`);
  const add = db.prepare(
    "INSERT INTO findings VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  const assign = db.prepare("INSERT INTO assignments VALUES(?,?,?,?)");
  const codes = new Map(
    db
      .prepare(
        `SELECT t.value->>'id' id,substr(t.value->>'code',2) code
    FROM a.policy_inputs p,json_each(p.curation,'$.artists') a,json_each(a.value,'$.members') t
    WHERE a.value->>'id'='triples'`,
      )
      .all()
      .map((r) => [r.id, Number(r.code)]),
  );
  for (const [key, rows] of Object.entries(
    Object.groupBy(
      db.prepare("SELECT * FROM reviewed WHERE scope IS NOT NULL").all(),
      (r) => r.event_key,
    ),
  )) {
    const c = rows[0],
      d = decision(c.event_slug, c.collection_no, c.scope);
    if (
      rows.some(
        (r) =>
          !r.verified_author ||
          r.event_id !== c.event_id ||
          r.scope !== c.scope ||
          r.rid !== c.rid ||
          r.collection_no !== c.collection_no,
      )
    )
      throw Error("Unbound ruling " + key);
    const sum = (field) => rows.reduce((n, r) => n + r[field], 0);
    add.run(
      key,
      c.scope,
      c.event_slug,
      c.collection_no,
      c.old_slug,
      rows.length,
      sum("supply"),
      sum("eligible"),
      c.notice,
      d.basis,
      d.note,
      d.link,
      Number(c.scope !== "disputed" && d.basis !== "unresolved"),
    );
    for (const r of rows) {
      const code = codes.get(r.member_id) ?? null;
      const group = pools[d.basis]?.findIndex((g) => g.includes(code)) ?? -1;
      if (group < 0 && pools[d.basis] && d.basis !== "partial_pool")
        throw Error("Missing pool");
      assign.run(
        r.card_id,
        code,
        group >= 0 ? group : null,
        schedule(c.event_slug, code),
      );
    }
  }
  reject(
    db,
    `SELECT 1 WHERE (SELECT count(*) FROM reviewed)<>2350 OR
    (SELECT count(*) FROM findings WHERE scope='flagged')<>78 OR
    (SELECT count(*) FROM findings WHERE scope='held')<>12 OR
    (SELECT count(*) FROM findings WHERE scope='disputed')<>1 OR
    (SELECT sum(eligible) FROM findings WHERE scope='flagged')<>675563 OR
    (SELECT sum(eligible) FROM findings WHERE scope='held')<>118791 OR
    (SELECT count(*) FROM campaigns WHERE members=1)<>69 OR
    (SELECT count(DISTINCT event_key) FROM reviewed WHERE roster_members=1)<>74`,
    "Unexpected comparison scope",
  );
}

export async function build(out) {
  const files = {},
    hashes = {};
  for (const [name, [key, expected]] of Object.entries(inputs)) {
    const file =
      name === "logs"
        ? "data/raw/shadow-events-2026-12-17-v2.sqlite"
        : "data/raw/shadow-" + key + "-2026-12-18-v1.sqlite";
    files[name] = frozenSource(file);
    hashes[name] = await digest(file);
    if (hashes[name] !== expected) throw Error("Unexpected generation " + key);
  }
  for (const key of [
    "pack-review.mjs",
    "pack-rules.mjs",
    "pack-sources.mjs",
    "pack-checks.sql",
  ])
    hashes[key] = await digest(new URL(key, import.meta.url));
  closeSync(openSync(out, "wx", 0o600));
  const db = new DatabaseSync(out);
  try {
    for (const [name, uri] of Object.entries(files))
      db.prepare("ATTACH DATABASE ? AS " + name).run(uri);
    db.exec(
      "PRAGMA temp_store=MEMORY; PRAGMA a.mmap_size=2147418112; PRAGMA m.mmap_size=536870912; BEGIN",
    );
    rosters(db);
    adjudicate(db);
    db.exec(readFileSync(new URL("pack-checks.sql", import.meta.url), "utf8"));
    reject(
      db,
      `SELECT 1 FROM findings f JOIN reviewed r USING(event_key)
      LEFT JOIN (SELECT event_key,sum(batches) n,sum(mixed) mixed FROM sizes GROUP BY 1) s USING(event_key)
      LEFT JOIN i.bundles b USING(event_key)
      WHERE f.scope='flagged' AND (s.n,s.mixed) IS NOT (b.batches,b.mixed)
      UNION ALL SELECT 1 FROM findings f LEFT JOIN profile p USING(event_key) WHERE p.n IS NOT f.supply
      UNION ALL SELECT 1 WHERE (SELECT count(*) FROM slots)<>28 OR (SELECT count(*) FROM custody)<>2
      OR (SELECT count(*) FROM cup)<>7 LIMIT 1`,
      "Pack accounting failed",
    );
    db.exec(
      "CREATE TABLE manifest(format TEXT,hashes TEXT,stage TEXT,status TEXT)",
    );
    db.prepare("INSERT INTO manifest VALUES(?,?,'sealed','incomplete')").run(
      reviewFormat,
      JSON.stringify(hashes),
    );
    if (db.prepare("PRAGMA main.quick_check").get().quick_check !== "ok")
      throw Error("Invalid review");
    db.exec("COMMIT");
    return db
      .prepare(
        "SELECT scope,basis,count(*) groups,sum(eligible) n FROM findings GROUP BY 1,2",
      )
      .all();
  } finally {
    db.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv.length !== 3) throw Error("Pass NEW");
  console.table(await build(process.argv[2]));
}
