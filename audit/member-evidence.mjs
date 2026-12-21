// Public Apollo collection-level evidence. Only public slugs leave the machine.
// Never use the drop sample or a sibling's description as a card's answer.
import { closeSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import {
  APOLLO_BASE_URL,
  toApolloSlug,
  makeApolloDropKey,
} from "../packages/stats/src/apollo.ts";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { digest } from "./custody.mjs";
import { format as aggregateFormat } from "./aggregate-pairs.mjs";

export const format = "objekt-stats/member-evidence/1";

export async function prepare(
  aggregation,
  out,
  select = (r) => ["conflict", "shop_inferred"].includes(r.basis),
) {
  const uri = frozenSource(aggregation);
  const sha = await digest(aggregation);
  closeSync(openSync(out, "wx", 0o600));
  const db = new DatabaseSync(out);
  try {
    db.prepare("ATTACH DATABASE ? AS a").run(uri);
    const g = db.prepare("SELECT * FROM a.generation").get();
    if (g?.format !== aggregateFormat || g.stage !== "sealed")
      throw Error("Expected sealed aggregation");
    db.exec(`BEGIN;
      CREATE TABLE batch(format TEXT PRIMARY KEY,aggregation_hash TEXT,policy_hash TEXT,created INTEGER);
      CREATE TABLE targets(card_id INTEGER PRIMARY KEY,slug TEXT NOT NULL UNIQUE,artist TEXT NOT NULL,
        season TEXT NOT NULL,member TEXT NOT NULL,number TEXT NOT NULL,basis TEXT NOT NULL,drop_key TEXT NOT NULL) STRICT;
      CREATE TABLE attempts(card_id INTEGER REFERENCES targets,attempt INTEGER,checked_at INTEGER NOT NULL,
        status TEXT NOT NULL,http_status INTEGER,payload TEXT,PRIMARY KEY(card_id,attempt)) STRICT, WITHOUT ROWID;
      CREATE VIEW latest AS SELECT a.* FROM attempts a
        WHERE a.attempt=(SELECT max(b.attempt) FROM attempts b WHERE b.card_id=a.card_id);`);
    db.prepare(
      "INSERT INTO batch SELECT ?,?,hash,unixepoch() FROM a.policy_inputs",
    ).run(format, sha);
    const add = db.prepare("INSERT INTO targets VALUES(?,?,?,?,?,?,?,?)");
    const names = new Map();
    const rows = db
      .prepare(
        `SELECT c.*,p.basis,p.drop_key,p.member_id FROM a.cards c JOIN a.policy p USING(card_id)`,
      )
      .all();
    for (const c of rows) {
      const slug = toApolloSlug(c.season, c.member, c.collection_no);
      names.set(slug, (names.get(slug) ?? 0) + 1);
    }
    for (const c of rows.filter(select)) {
      const slug = toApolloSlug(c.season, c.member, c.collection_no);
      if (names.get(slug) !== 1 || !valid(c, slug))
        throw Error("Ambiguous collection target " + slug);
      add.run(
        c.card_id,
        slug,
        c.artist_id,
        c.season,
        c.member,
        c.collection_no,
        c.basis,
        c.drop_key,
      );
    }
    const counts = db
      .prepare(
        "SELECT basis,count(*) cards,count(DISTINCT drop_key) drops FROM targets GROUP BY basis",
      )
      .all();
    if (!counts.length) throw Error("Empty review");
    db.exec("COMMIT");
    return counts;
  } finally {
    db.close();
  }
}

function valid(c, slug) {
  return (
    ["triples", "artms"].includes(c.artist_id) &&
    /^[a-z0-9]+-[a-z0-9]+-[a-z0-9]+$/.test(slug) &&
    makeApolloDropKey(c.artist_id, c.season, c.collection_no) === c.drop_key &&
    toApolloSlug(c.season, c.member, c.collection_no) === slug
  );
}

const event = z.object({
  id: z.string().min(1),
  slug: z.string().min(1),
  name: z.string().min(1),
  eventType: z.string().min(1),
  description: z.string().nullish(),
  twitterUrl: z.string().nullish(),
});
const card = z.object({
  id: z.number().int(),
  collectionId: z.string().min(1),
  description: z.string().nullish(),
  event: event.nullish(),
});

export function identify(slug, json) {
  if (json?.data === null) return "empty";
  const m = card.safeParse(json?.data);
  if (!m.success) return "invalid";
  if (m.data.collectionId !== slug) return "mismatch";
  return m.data.event || m.data.description?.trim() ? "matched" : "empty";
}

export async function request(slug, send) {
  try {
    const res = await send(
      APOLLO_BASE_URL + "/api/objekts/metadata/" + encodeURIComponent(slug),
      {
        redirect: "error",
        headers: {
          "user-agent": "objekt-stats/1.0 (+https://objektstats.com)",
          accept: "application/json",
        },
        signal: AbortSignal.timeout(15000),
      },
    );
    if (res.status !== 200) {
      await res.body?.cancel();
      return [res.status === 404 ? "missing" : "retry", res.status, null];
    }
    const body = await res.json();
    return [identify(slug, body), res.status, JSON.stringify(body)];
  } catch {
    return ["retry", null, null];
  }
}

export async function collect(
  file,
  { send = fetch, limit = 10000, progress = () => {} } = {},
) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw Error("Invalid limit");
  const inspect = new DatabaseSync(":memory:");
  try {
    inspect.prepare("ATTACH DATABASE ? AS q").run(frozenSource(file));
    if (inspect.prepare("SELECT format FROM q.batch").get()?.format !== format)
      throw Error("Wrong collection queue");
  } finally {
    inspect.close();
  }
  const db = new DatabaseSync(file);
  try {
    if (db.prepare("SELECT format FROM batch").get()?.format !== format)
      throw Error("Wrong collection queue");
    const todo = db
      .prepare(
        `SELECT t.*,coalesce(a.attempt,0)+1 n FROM targets t LEFT JOIN latest a USING(card_id)
      WHERE a.card_id IS NULL OR a.status='retry'
      ORDER BY t.basis,t.card_id LIMIT ?`,
      )
      .all(limit);
    const put = db.prepare(
      "INSERT INTO attempts VALUES(?,?,unixepoch(),?,?,?)",
    );
    let failures = 0;
    for (let i = 0; i < todo.length; i += 4) {
      const group = todo.slice(i, i + 4);
      if (
        group.some(
          (c) =>
            !valid(
              { ...c, artist_id: c.artist, collection_no: c.number },
              c.slug,
            ),
        )
      )
        throw Error("Invalid stored slug");
      const results = await Promise.all(
        group.map((c) => request(c.slug, send)),
      );
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const [j, c] of group.entries())
          put.run(c.card_id, c.n, ...results[j]);
        db.exec("COMMIT");
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
      if ((i + 4) % 200 === 0)
        progress({ attempted: i + 4, total: todo.length });
      if (results.some((r) => [401, 403, 429].includes(r[1])))
        throw Error(
          "Provider refused or throttled the batch; stop and resume later",
        );
      failures = results.every((r) => r[0] === "retry") ? failures + 1 : 0;
      if (failures >= 3) throw Error("Provider unavailable; resume later");
      if (i + 4 < todo.length) await pause(failures ? 2000 : 140);
    }
    return db
      .prepare(
        `SELECT basis,status,count(*) AS cards FROM targets LEFT JOIN latest USING(card_id)
      GROUP BY 1,2`,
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
  const [mode, ...args] = process.argv.slice(2);
  if (mode === "prepare" && args.length === 2)
    console.log(await prepare(...args));
  else if (mode === "fetch" && [1, 2].includes(args.length))
    console.log(
      await collect(args[0], {
        limit: args[1] ? Number(args[1]) : undefined,
        progress: console.error,
      }),
    );
  else throw Error("Pass prepare AGGREGATION NEW or fetch QUEUE [LIMIT]");
}
