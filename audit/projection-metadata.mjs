// Target only IDs missed by the closed legacy/Base catalogs and opening review.
// No IndexerStore, account endpoints or wallet queries.
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { Http2CosmoPool } from "../packages/indexer/src/cosmo-metadata.ts";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { shadow } from "./custody.mjs";
import { setTimeout as wait } from "node:timers/promises";

export const format = "objekt-stats/projection-metadata/1";
const totals = (db) =>
  db
    .prepare(`SELECT source,status,count(*) AS n FROM lookups GROUP BY 1,2`)
    .all();

export function prepare(
  logs,
  comparison,
  review,
  out,
  legacy = "data/raw/indexer.sqlite",
  base = "data/raw/base-backfill.sqlite",
) {
  return shadow({ logs, comparison, review, legacy, base }, out, (db) => {
    const bounds = db
      .prepare(
        "SELECT summary->>'abstractEnd' AS a,summary->>'baseEnd' AS b FROM comparison.findings",
      )
      .get();
    if (!Number.isSafeInteger(bounds?.a) || !Number.isSafeInteger(bounds?.b))
      throw Error("Missing comparison boundaries");
    createQueue(db, bounds.a, bounds.b);
    db.exec(
      "INSERT INTO lookups(token_id,source) SELECT token_id,source FROM comparison.unresolved",
    );
    const add = db.prepare(`INSERT INTO lookups(token_id,source)
      SELECT e.token_id,e.source FROM logs.events e
      LEFT JOIN legacy.token_collections l USING(token_id) LEFT JOIN base.token_collections b USING(token_id)
      LEFT JOIN review.cards c USING(token_id)
      WHERE e.source=? AND e.kind='mint' AND e.block_number>? AND l.token_id IS NULL
        AND b.token_id IS NULL AND c.token_id IS NULL
      ON CONFLICT(token_id) DO NOTHING`);
    add.run("abstract", bounds.a);
    add.run("base", bounds.b);
    return totals(db);
  });
}

function createQueue(db, abstract, base) {
  db.exec(`
    CREATE TABLE queue_format(version TEXT PRIMARY KEY,abstract_end INTEGER,base_end INTEGER) STRICT;
    CREATE TABLE lookups(token_id INTEGER PRIMARY KEY CHECK(token_id>0),source TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','retry','unresolved','resolved')),
      attempts INTEGER NOT NULL DEFAULT 0,checked_at INTEGER,http_status INTEGER,payload TEXT,
      CHECK((status='resolved')=(payload IS NOT NULL)),
      CHECK(payload IS NULL OR (payload->>'tokenId') IS token_id)) STRICT;
  `);
  db.prepare("INSERT INTO queue_format VALUES(?,?,?)").run(
    format,
    abstract,
    base,
  );
}

// The rehearsal needs only public token IDs absent from the sealed projection.
// Reuse its existing cards for earlier sacrifices and fail on unresolved inputs.
export function prepareTail(logs, projection, out) {
  return shadow({ logs, p: projection }, out, (db) => {
    if (
      !db
        .prepare(
          "SELECT 1 FROM p.manifest WHERE stage='sealed' AND sealed_at IS NOT NULL",
        )
        .get()
    )
      throw Error("Expected a sealed projection");
    const end = db.prepare(
      "SELECT min(last_block) lo, max(last_block) hi, count(*) n FROM p.coverage WHERE source=? AND missing_blocks=0",
    );
    const through = (chain) => {
      const row = end.get(chain);
      if (row.n !== 3 || row.lo !== row.hi) throw Error("Incomplete coverage");
      return row.lo;
    };
    const base = through("base");
    createQueue(db, through("abstract"), base);
    db.prepare(
      `INSERT INTO lookups(token_id,source)
      SELECT DISTINCT e.token_id,e.source FROM logs.events e
      LEFT JOIN p.token_cards t USING(token_id)
      WHERE e.source='base' AND e.block_number>? AND e.kind IN ('mint','spin')
        AND t.token_id IS NULL`,
    ).run(base);
    return totals(db);
  });
}

export function checkQueue(db) {
  if (db.prepare("SELECT version FROM queue_format").get()?.version !== format)
    throw Error("Wrong metadata queue");
}

export async function resolveQueue(
  file,
  {
    limit = Number.MAX_SAFE_INTEGER,
    concurrency = 120,
    fetcher,
    progress = () => {},
  } = {},
) {
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    !Number.isSafeInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 240
  )
    throw Error("Invalid lookup bounds");
  const input = new DatabaseSync(":memory:");
  try {
    input.prepare("ATTACH DATABASE ? AS queue").run(frozenSource(file));
    checkQueue(input);
  } finally {
    input.close();
  }
  const db = new DatabaseSync(file);
  const pool = fetcher ? null : new Http2CosmoPool(4);
  const get = fetcher ?? ((id) => pool.fetchToken(id));
  try {
    checkQueue(db);
    const ids = db
      .prepare(
        `SELECT token_id FROM lookups WHERE status IN ('pending','retry') OR
      (status='unresolved' AND checked_at<=unixepoch()-3600)
      ORDER BY attempts,token_id LIMIT ?`,
      )
      .all(limit)
      .map((row) => row.token_id);
    const save =
      db.prepare(`UPDATE lookups SET attempts=attempts+1,status=?,checked_at=unixepoch(),
      http_status=?,payload=? WHERE token_id=? AND status<>'resolved'`);
    let cursor = 0,
      completed = 0,
      failed = 0,
      missing = 0,
      last = 0;
    const started = Date.now();
    // Keep a bounded number of public GETs outstanding. Back off on throttling
    // or a degraded endpoint. A future invocation retries unresolved IDs.
    let width = Math.min(24, concurrency);
    while (cursor < ids.length) {
      const end = Math.min(ids.length, cursor + 1024);
      let retries = 0,
        throttled = false;
      const rows = [];
      const worker = async () => {
        while (cursor < end && !throttled) {
          const id = ids[cursor++];
          const result = await get(id);
          if (result.kind === "ok") {
            const m = result.meta;
            if (
              m.tokenId !== id ||
              !m.artistId ||
              !m.collectionId ||
              !m.season ||
              !m.collectionNo ||
              !m.objektClass
            )
              throw Error("Invalid metadata for requested token");
            rows.push(["resolved", 200, JSON.stringify(m), id]);
          } else if (result.kind === "retry") {
            rows.push(["retry", result.status, null, id]);
            retries++;
            if ([403, 429].includes(result.status) || retries >= 32)
              throttled = true;
          } else if (result.kind === "missing") {
            // Pool also reports incomplete attributes or invalid JSON shape
            // as missing. Do not claim a 404 or silently exclude these IDs.
            rows.push(["unresolved", null, null, id]);
            missing++;
          } else throw Error("Unknown lookup result");
        }
      };
      await Promise.all(Array.from({ length: width }, worker));
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const row of rows) save.run(...row);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      completed += rows.length;
      failed += retries;
      if (Date.now() - last >= 30000 || throttled) {
        progress({
          completed,
          total: ids.length,
          missing,
          failed,
          width,
          perSecond: Math.round((completed * 1000) / (Date.now() - started)),
        });
        last = Date.now();
      }
      if (throttled || retries > rows.length / 20) {
        if (width <= 4)
          throw Error("Provider unavailable or throttled. Resume later.");
        width = Math.max(4, Math.floor(width / 2));
        await wait(throttled ? 15000 : 3000);
      } else if (!retries) width = Math.min(concurrency, width + 8);
    }
    return totals(db);
  } finally {
    pool?.close();
    db.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === "prepare" && [4, 6].includes(args.length))
    console.log(prepare(...args));
  else if (mode === "prepare-tail" && args.length === 3)
    console.log(prepareTail(...args));
  else if (mode === "fetch" && args.length >= 1 && args.length <= 3)
    console.log(
      await resolveQueue(args[0], {
        limit: args[1] ? Number(args[1]) : undefined,
        concurrency: args[2] ? Number(args[2]) : undefined,
        progress: console.error,
      }),
    );
  else
    throw Error(
      "Pass prepare EVENTS COMPARISON REVIEW NEW [LEGACY BASE], prepare-tail EVENTS PROJECTION NEW or fetch QUEUE [LIMIT [CONCURRENCY]]",
    );
}
