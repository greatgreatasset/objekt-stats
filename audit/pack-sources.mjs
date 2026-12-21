// Public campaign listings and independently authored announcement text.
// Keep the captured source material private. Never run page scripts.
import { closeSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { digest } from "./custody.mjs";
import { format as reviewFormat } from "./member-review.mjs";
import { identify } from "./member-evidence.mjs";
import { toApolloSlug } from "../packages/stats/src/apollo.ts";

export const format = "objekt-stats/pack-sources/1";
const post =
  /^https:\/\/x\.com\/(official_artms|triplescosmos)\/status\/(\d{18,20})$/;
export function endpoint(kind, key) {
  if (kind === "catalog" && /^[a-z0-9-]+$/.test(key))
    return "https://apollo.cafe/events/" + key;
  if (kind === "member" && /^[a-z0-9-]+$/.test(key))
    return "https://apollo.cafe/api/objekts/metadata/" + key;
  if (kind === "notice" && post.test(key))
    return key.replace("https://x.com/", "https://api.fxtwitter.com/");
  throw Error("Invalid public reference");
}

export function announcement(url, body) {
  const [, account, id] = url.match(post) ?? [];
  const { code, tweet: t } = JSON.parse(body);
  if (
    !id ||
    code !== 200 ||
    t?.id !== id ||
    t.author?.screen_name !== account ||
    t.url !== url ||
    typeof t.text !== "string" ||
    !t.text.trim()
  )
    throw Error("Wrong announcement");
  return t.text;
}

export function catalog(slug, body) {
  const pages = [...body.matchAll(/hasNext:!([01]),total:(\d+),objekts:/g)];
  if (
    pages.length !== 1 ||
    !body.includes('slug:"' + slug + '"') ||
    !body.includes("$_TSR.e()")
  )
    throw Error("Missing campaign page");
  const [, more, total] = pages[0];
  const cards = [
    ...body.matchAll(
      /slug:"([^"]+)",collectionId:"([^"]+)",season:"([^"]+)",member:"([^"]+)",members:[^}]*?,artist:"([^"]+)",collectionNo:"([^"]+)",class:"([^"]+)"/g,
    ),
  ].map(([, key, id, season, member, artist, no, cls]) => ({
    key,
    id,
    season,
    member,
    artist,
    no,
    cls,
  }));
  if (
    !cards.length ||
    new Set(cards.map((c) => c.key)).size !== cards.length ||
    cards.length !== body.split("collectionId:").length - 1 ||
    (more === "1"
      ? cards.length !== Number(total)
      : cards.length >= Number(total))
  )
    throw Error("Inconsistent campaign card list");
  return { cards, total: Number(total), complete: more === "1" };
}

// Use the old drop name only to discover possible missing page entries.
// Each positive match still requires the exact event UUID and card.
export async function missing(review, aggregation, sources) {
  const db = new DatabaseSync(":memory:");
  try {
    for (const [name, file] of Object.entries({
      m: review,
      a: aggregation,
      z: sources,
    }))
      db.prepare("ATTACH DATABASE ? AS " + name).run(frozenSource(file));
    db.exec("PRAGMA query_only=ON");
    if (
      db.prepare("SELECT hashes->>'a' h FROM m.review").get().h !==
        (await digest(aggregation)) ||
      db.prepare("SELECT review_hash FROM z.batch WHERE stage='closed'").get()
        ?.review_hash !== (await digest(review))
    )
      throw Error("Mismatched source");
    const keys = [];
    const candidates =
      db.prepare(`SELECT c.* FROM a.policy p JOIN a.cards c USING(card_id)
      WHERE p.event_name=? AND c.artist_id=? AND c.season=?
        AND NOT EXISTS (SELECT 1 FROM m.evidence e WHERE e.card_id=c.card_id)`);
    for (const e of db
      .prepare(
        "SELECT v.*,body FROM m.events v JOIN z.latest z ON z.ref=v.event_slug WHERE kind='catalog'",
      )
      .all()) {
      const page = catalog(e.event_slug, e.body);
      if (page.complete) continue;
      const seen = new Set(page.cards.map((c) => c.key));
      for (const c of candidates.all(e.event_name, e.artist_id, e.season)) {
        const key = toApolloSlug(c.season, c.member, c.collection_no);
        if (!seen.has(key)) keys.push(key);
      }
    }
    return [...new Set(keys)].sort();
  } finally {
    db.close();
  }
}

export async function capture(review, out, extra = [], supplement = null) {
  const src = new DatabaseSync(":memory:");
  let refs;
  try {
    src.prepare("ATTACH DATABASE ? AS m").run(frozenSource(review));
    src.exec("PRAGMA query_only=ON");
    if (
      src.prepare("SELECT format FROM m.review").get()?.format !== reviewFormat
    )
      throw Error("Expected member review");
    refs = src
      .prepare(
        "SELECT DISTINCT event_slug,announcement FROM m.evidence ORDER BY event_slug",
      )
      .all();
  } finally {
    src.close();
  }
  const tasks = supplement
    ? supplement.map((s) => ["member", s])
    : [
        ...[...new Set(refs.map((r) => r.event_slug))].map((s) => [
          "catalog",
          s,
        ]),
        ...[
          ...new Set([
            ...refs.map((r) => r.announcement).filter((s) => post.test(s)),
            ...extra,
          ]),
        ].map((s) => ["notice", s]),
      ];
  for (const args of tasks) endpoint(...args);
  const hash = await digest(review);
  closeSync(openSync(out, "wx", 0o600));
  const db = new DatabaseSync(out);
  try {
    db.exec(`CREATE TABLE batch(format TEXT,review_hash TEXT,expected INTEGER,stage TEXT) STRICT;
      CREATE TABLE responses(kind TEXT,ref TEXT,attempt INTEGER,checked_at TEXT,status INTEGER,
        error TEXT,body TEXT,PRIMARY KEY(kind,ref,attempt)) WITHOUT ROWID;
      CREATE VIEW latest AS SELECT * FROM responses r WHERE attempt=(
        SELECT max(attempt) FROM responses x WHERE x.kind=r.kind AND x.ref=r.ref);`);
    db.prepare("INSERT INTO batch VALUES(?,?,?,'working')").run(
      format,
      hash,
      tasks.length,
    );
    const put = db.prepare(
      "INSERT INTO responses VALUES(?,?,?,datetime('now'),?,?,?)",
    );
    async function load([kind, ref]) {
      for (let i = 1; i <= 3; i++) {
        let status = null,
          body = null;
        try {
          const r = await fetch(endpoint(kind, ref), {
            redirect: "error",
            signal: AbortSignal.timeout(20000),
          });
          status = r.status;
          if (!r.ok) throw Error("HTTP " + status);
          body = await r.text();
          if (kind === "member") {
            if (identify(ref, JSON.parse(body)) !== "matched")
              throw Error("Wrong member response");
          } else (kind === "catalog" ? catalog : announcement)(ref, body);
          put.run(kind, ref, i, status, null, body);
          return;
        } catch (err) {
          put.run(kind, ref, i, status, err.message, body);
          if (status === 200 || status === 404 || i === 3) return;
          await pause(i * 2500);
        }
      }
    }
    for (let n = 0; n < tasks.length; n += 3) {
      await Promise.all(tasks.slice(n, n + 3).map(load));
      if (n % 30 === 0) console.error(n, tasks.length);
      await pause(350);
    }
    db.exec("UPDATE batch SET stage='closed'");
    return db
      .prepare("SELECT kind,status,error,count(*) n FROM latest GROUP BY 1,2,3")
      .all();
  } finally {
    db.close();
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [, , review, out, ...extra] = process.argv;
  if (!review || !out)
    throw Error("Pass MEMBER_REVIEW NEW [additional official post URLs]");
  if (review === "fill") {
    const [aggregation, sources, destination] = extra;
    console.log(
      await capture(
        out,
        destination,
        [],
        await missing(out, aggregation, sources),
      ),
    );
  } else console.log(await capture(review, out, extra));
}
