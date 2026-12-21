// Link Apollo responses to individual cards and measure only their own
// historical rows. The sealed aggregation remains immutable.
import { closeSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { digest, reject } from "./custody.mjs";
import { format as aggregateFormat } from "./aggregate-pairs.mjs";
import { format as evidenceFormat, identify } from "./member-evidence.mjs";
import {
  toApolloSlug,
  classifyApolloProvenance,
} from "../packages/stats/src/apollo.ts";

export const format = "objekt-stats/member-review/1";

// Evidence of distribution is weaker than evidence of individual member
// choice. A sale and a giveaway can coexist. A gift conditional on buying
// another card is not a sale of the gift.
export function assess(c, data) {
  const e = data?.event,
    d = data?.description?.trim() ?? "";
  const common = e?.description ?? "";
  if (!data) return { signal: "missing", classifier: "unknown" };
  const { provenanceClass: classifier } = classifyApolloProvenance({
    artistId: c.artist_id,
    collectionNo: c.collection_no,
    onOffline: c.on_offline,
    objektClass: c.objekt_class,
    description: d,
    eventName: e?.name,
    eventType: e?.eventType,
    eventSlug: e?.slug,
    eventDescription: common,
  });
  let signal;
  const gift = /\b(?:gifted|given away|awarded to|rewarded|airdropped)\b/i.test(
    d,
  );
  const sale = /\bsold\b/i.test(d) && !/\b(?:not|never) sold\b/i.test(d);
  if (classifier === "pass_plus") signal = "subscription";
  else if (e?.eventType === "offline" && /lucky draw/i.test(d + " " + common))
    signal = "offline_draw";
  else if ((gift && sale) || classifier === "dual_distribution")
    signal = "mixed";
  else if (gift || classifier === "free_reward") signal = "gift";
  else if (
    /\b(?:random(?:ly)? (?:distributed|drawn|pack|objekt)|blind (?:dco|pack|objekt))\b/i.test(
      d + " " + common,
    )
  )
    signal = "random";
  else if (
    /\b(?:also given away|also gifted to|gifted to (?:participants|everyone))\b/i.test(
      common,
    )
  )
    signal = "event_mixed";
  else if (sale && classifier === "shop_paid" && e?.eventType === "shop") {
    if (c.known_mechanic === "dual_distribution") signal = "shop_vs_mixed";
    else signal = /member by member/i.test(d) ? "member_sale" : "shop_sale";
  } else signal = "channel_only";
  return { signal, classifier };
}

function memberRows(db) {
  const source = db
    .prepare(
      `SELECT c.*,p.rid,p.member_id,p.known_mechanic,p.event_name,p.drop_key,p.basis,
      p.provenance,p.curated_mechanic,t.slug,t.artist,t.season AS requested_season,t.member AS requested_member,
      t.number,t.basis AS requested_basis,t.drop_key AS requested_drop,l.status,l.http_status,l.payload,l.checked_at
    FROM a.policy p JOIN a.cards c USING(card_id) LEFT JOIN raw.targets t USING(card_id)
      LEFT JOIN raw.latest l ON l.card_id=p.card_id WHERE p.basis IN ('conflict','shop_inferred') ORDER BY c.card_id`,
    )
    .all();
  if (
    !source.length ||
    source.length !== db.prepare("SELECT count(*) n FROM raw.targets").get().n
  )
    throw Error("Wrong target coverage");
  db.exec(`
    CREATE TABLE evidence(card_id INTEGER PRIMARY KEY,apollo_slug TEXT NOT NULL UNIQUE,status TEXT NOT NULL,
      checked_at INTEGER,collection_key INTEGER UNIQUE,event_id TEXT,event_slug TEXT,event_name TEXT,event_type TEXT,
      description TEXT,event_description TEXT,announcement TEXT,reported_supply INTEGER,
      classifier TEXT NOT NULL,signal TEXT NOT NULL,changed_event INTEGER,cache_match INTEGER) STRICT;
  `);
  const put = db.prepare(
    "INSERT INTO evidence VALUES(" + Array(17).fill("?").join(",") + ")",
  );
  const cached = db.prepare(
    "SELECT * FROM snap.apollo_collection_cache WHERE apollo_slug=? AND drop_key=?",
  );
  for (const c of source) {
    if (
      c.slug !== toApolloSlug(c.season, c.member, c.collection_no) ||
      c.artist !== c.artist_id ||
      c.season !== c.requested_season ||
      c.member !== c.requested_member ||
      c.number !== c.collection_no ||
      c.requested_drop !== c.drop_key ||
      c.requested_basis !== c.basis ||
      !c.member_id
    )
      throw Error("Wrong member or key");
    const json = c.payload ? JSON.parse(c.payload) : null;
    if (
      c.status === "matched" &&
      (c.http_status !== 200 || identify(c.slug, json) !== "matched")
    )
      throw Error("Unverified member response");
    const data = c.status === "matched" ? json.data : null;
    const { signal, classifier } = assess(c, data);
    const event = data?.event,
      old = cached.get(c.slug, c.drop_key);
    const same =
      old && data
        ? Number(
            (old.description ?? "") === (data.description ?? "") &&
              old.event_slug === (event?.slug ?? null) &&
              old.event_type === (event?.eventType ?? null),
          )
        : null;
    put.run(
      c.card_id,
      c.slug,
      c.status ?? "pending",
      c.checked_at,
      data?.id ?? null,
      event?.id ?? null,
      event?.slug ?? null,
      event?.name ?? null,
      event?.eventType ?? null,
      data?.description ?? null,
      event?.description ?? null,
      event?.twitterUrl ?? null,
      data && Number.isSafeInteger(json.total) ? json.total : null,
      classifier,
      signal,
      event ? Number(event.name !== c.event_name) : null,
      same,
    );
  }
  reject(
    db,
    `SELECT 1 FROM evidence WHERE event_id IS NOT NULL GROUP BY event_id
    HAVING count(DISTINCT event_slug)<>1 OR count(DISTINCT event_type)<>1
    UNION ALL SELECT 1 FROM evidence WHERE event_slug IS NOT NULL GROUP BY event_slug
    HAVING count(DISTINCT event_id)<>1 LIMIT 1`,
    "Inconsistent event identity",
  );
}

function observations(db) {
  db.exec(`
    CREATE TABLE cards AS
      SELECT c.card_id,c.artist_id,c.member,c.collection_id,c.season,c.objekt_class,c.collection_no,p.rid,
        p.member_id,p.drop_key,p.basis,p.provenance,p.event_name AS old_name,p.known_mechanic,p.curated_mechanic,
        r.slug AS old_slug,t.supply,t.eligible,t.paired,t.recipients
      FROM a.cards c JOIN a.policy p USING(card_id) JOIN a.releases r USING(rid)
      JOIN a.card_totals t USING(card_id)
      WHERE p.basis IN ('conflict','shop_inferred','curated_select','random_pack','unit_random');
    CREATE UNIQUE INDEX cards_key ON cards(card_id);
    CREATE INDEX cards_release ON cards(rid);
    -- Control groups use the existing known random/curated policy only.
    -- tx_id is a chain-local grouping pointer unique in this aggregation.
    CREATE TABLE observations(id INTEGER PRIMARY KEY,card_id INTEGER,src INTEGER,at INTEGER,day TEXT,
      wallet_id INTEGER,tx_id INTEGER,wallet_mints INTEGER,role INTEGER,eligible INTEGER,paired INTEGER) STRICT;
    INSERT INTO observations SELECT s.id,s.card_id,s.src,e.at,s.day,s.wallet_id,e.tx_id,e.wallet_mints,
      e.role,s.eligible,s.paired FROM a.supply s CROSS JOIN cards c ON c.card_id=s.card_id
      CROSS JOIN a.events e ON e.id=s.id;
    CREATE INDEX by_card ON observations(card_id,wallet_id);
    CREATE TABLE batches AS
      SELECT c.rid,o.tx_id,o.wallet_id,count(*) AS n,count(DISTINCT c.member_id) AS members,
        max(o.wallet_mints) AS wallet_mints,min(o.at) AS at
      FROM observations o CROSS JOIN cards c USING(card_id)
      WHERE o.role=1 AND NOT o.paired GROUP BY 1,2,3;
    CREATE TABLE patterns AS SELECT rid,count(*) AS wallet_batches,sum(n>1) AS multi_copy,
      sum(members>1) AS multi_member,
      sum(n>1 AND n=wallet_mints) AS isolated_multi,sum(members>1 AND n=wallet_mints) AS isolated_mixed,
      min(at) AS first_at,max(at) AS last_at
      FROM batches GROUP BY rid;
    CREATE UNIQUE INDEX pattern_key ON patterns(rid);
    CREATE TABLE daily AS SELECT c.rid,o.card_id,o.day,count(*) AS n,count(DISTINCT o.wallet_id) AS recipients
      FROM observations o JOIN cards c USING(card_id) GROUP BY 1,2,3;
    CREATE TABLE releases AS SELECT c.rid,c.old_slug,c.artist_id,c.basis,c.drop_key,c.old_name,
      count(*) cards,count(e.collection_key) matched,count(DISTINCT e.event_id) event_count,
      count(DISTINCT c.member_id) members,sum(c.supply) supply,sum(c.eligible) eligible,
      count(DISTINCT e.signal) signals,group_concat(DISTINCT e.signal) signal_list
      FROM cards c LEFT JOIN evidence e USING(card_id) GROUP BY 1;
    CREATE UNIQUE INDEX release_key ON releases(rid);
    CREATE TABLE events AS SELECT c.artist_id,c.season,e.event_id,e.event_slug,e.event_name,e.event_type,
      count(*) cards,count(DISTINCT c.member_id) members,count(DISTINCT c.rid) numbers,
      sum(c.supply) supply,sum(c.eligible) eligible
      FROM evidence e JOIN cards c USING(card_id) WHERE e.event_id IS NOT NULL GROUP BY 1,2,3;
    CREATE UNIQUE INDEX identity ON events(artist_id,season,event_id);
  `);
  reject(
    db,
    `WITH observed AS (SELECT card_id,count(*) n,sum(eligible) eligible,sum(paired) paired,
      count(DISTINCT wallet_id) recipients FROM observations GROUP BY 1)
    SELECT 1 FROM cards c LEFT JOIN observed o USING(card_id)
    WHERE (c.supply,c.eligible,c.paired,c.recipients) IS NOT (o.n,o.eligible,o.paired,o.recipients)
    UNION ALL SELECT 1 FROM evidence e LEFT JOIN cards c USING(card_id) WHERE c.card_id IS NULL
    LIMIT 1`,
    "Lost or duplicated observations",
  );
}

export async function build(aggregation, raw, snap, out) {
  const files = { a: aggregation, raw, snap };
  const hashes = {};
  for (const [name, file] of Object.entries(files)) {
    frozenSource(file);
    hashes[name] = await digest(file);
  }
  closeSync(openSync(out, "wx", 0o600));
  const db = new DatabaseSync(out);
  try {
    for (const [name, file] of Object.entries(files))
      db.prepare("ATTACH DATABASE ? AS " + name).run(frozenSource(file));
    db.exec(
      "PRAGMA temp_store=MEMORY;PRAGMA a.cache_size=-327680; PRAGMA a.mmap_size=2147418112; BEGIN",
    );
    const batch = db.prepare("SELECT * FROM raw.batch").get();
    const g = db.prepare("SELECT * FROM a.generation").get();
    if (
      batch?.format !== evidenceFormat ||
      g?.format !== aggregateFormat ||
      g.stage !== "sealed" ||
      batch.aggregation_hash !== hashes.a ||
      batch.policy_hash !==
        db.prepare("SELECT hash FROM a.policy_inputs").get().hash
    )
      throw Error("Wrong member evidence generation");
    memberRows(db);
    observations(db);
    db.exec(
      "CREATE TABLE review(format TEXT PRIMARY KEY,hashes TEXT,status TEXT)",
    );
    db.prepare("INSERT INTO review VALUES(?,?,'incomplete')").run(
      format,
      JSON.stringify(hashes),
    );
    if (db.prepare("PRAGMA main.quick_check").get().quick_check !== "ok")
      throw Error("Review integrity failure");
    db.exec("COMMIT");
    return db
      .prepare(
        `SELECT c.basis,e.signal,count(*) cards,count(distinct rid) keys_count,sum(c.supply) supply,
      sum(c.eligible) eligible FROM cards c JOIN evidence e USING(card_id) GROUP BY 1,2`,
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
  if (process.argv.length !== 6)
    throw Error("Pass AGGREGATION EVIDENCE LOCAL_SNAPSHOT NEW");
  console.log(JSON.stringify(await build(...process.argv.slice(2))));
}
