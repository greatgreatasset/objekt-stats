// Compare two stopped ledgers against the gaps in the older report.
// Run chain-reconcile.mjs separately for event counts, anchors and lineage.
import { isDeepStrictEqual } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import {
  checkLedger,
  kinds,
  networks,
} from "../packages/indexer/src/history-ledger.ts";
import { rangeEvidence } from "../packages/indexer/src/history-shadow.ts";

// Walk the parent in primary key order. Avoid constructing a temporary copy
// of tens of millions of transfers with EXCEPT.
function checkRows(db, parent, table, key, values) {
  const join = key.map((k) => `a.${k}=b.${k}`).join(" AND ");
  const changed = values.map((k) => `a.${k} IS NOT b.${k}`).join(" OR ");
  if (
    db
      .prepare(
        `SELECT 1 FROM ${parent}.${table} a LEFT JOIN current.${table} b
    ON ${join} WHERE b.${key[0]} IS NULL OR ${changed} LIMIT 1`,
      )
      .get()
  )
    throw Error(`Missing or changed ${parent}.${table}`);
}

export function verifyCoverage(before, after, report, peer) {
  const db = new DatabaseSync(":memory:");
  try {
    for (const [name, path] of Object.entries({
      prior: before,
      current: after,
      report,
      ...(peer ? { peer } : {}),
    })) {
      const url = frozenSource(path);
      if (name !== "report") {
        const input = new DatabaseSync(":memory:");
        try {
          input.prepare("ATTACH DATABASE ? AS ledger").run(url);
          checkLedger(input);
        } finally {
          input.close();
        }
      }
      db.prepare(`ATTACH DATABASE ? AS ${name}`).run(url);
    }
    db.exec("PRAGMA query_only=ON; PRAGMA current.cache_size=-131072");
    for (const table of ["ledger_format", "contracts"]) {
      for (const [a, b] of [
        ["prior", "current"],
        ["current", "prior"],
      ]) {
        if (
          db
            .prepare(
              `SELECT * FROM ${a}.${table} EXCEPT SELECT * FROM ${b}.${table} LIMIT 1`,
            )
            .get()
        )
          throw Error("Changed " + table);
      }
    }
    checkRows(
      db,
      "prior",
      "scans",
      ["source", "kind", "from_block"],
      ["to_block", "n", "finalized_height", "scanned_at"],
    );
    const windows = db.prepare("SELECT * FROM report.coverage").all();
    const additions = db
      .prepare(
        `SELECT s.source,s.kind,s.from_block,s.to_block,s.n
      FROM current.scans s LEFT JOIN prior.scans p USING(source,kind,from_block)
      WHERE p.source IS NULL ORDER BY 1,2,3`,
      )
      .all();
    const result = [];
    let accounted = 0;
    for (const source of Object.keys(networks)) {
      for (const kind of kinds) {
        const w = windows.find((r) => r.source === source && r.kind === kind);
        if (
          !w ||
          !Number.isSafeInteger(w.first_block) ||
          !Number.isSafeInteger(w.last_block) ||
          w.first_block < 0 ||
          w.last_block < w.first_block
        )
          throw Error("Invalid report window");
        const prior = db
          .prepare(
            `SELECT from_block,to_block FROM prior.scans
          WHERE source=? AND kind=? AND to_block>=? AND from_block<=?`,
          )
          .all(source, kind, w.first_block, w.last_block);
        const evidence = (pages) =>
          rangeEvidence(pages, w.first_block, w.last_block);
        const old = evidence(prior);
        if (
          old.overlapBlocks ||
          prior.length !== w.pages ||
          !isDeepStrictEqual(old.gaps, JSON.parse(w.gaps))
        )
          throw Error(`Wrong prior report for ${source} ${kind}`);
        const added = additions.filter(
          (r) => r.source === source && r.kind === kind,
        );
        const blocks = added.reduce(
          (n, r) => n + r.to_block - r.from_block + 1,
          0,
        );
        const filled = evidence([...prior, ...added]);
        if (
          filled.overlapBlocks ||
          filled.gaps.length ||
          blocks !== w.missing_blocks ||
          added.some(
            (r) => r.from_block < w.first_block || r.to_block > w.last_block,
          )
        )
          throw Error(
            `Incomplete or unexpected coverage for ${source} ${kind}`,
          );
        accounted += added.length;
        result.push({
          source,
          kind,
          blocks,
          pages: added.length,
          events: added.reduce((n, r) => n + r.n, 0),
        });
      }
    }
    if (accounted !== additions.length || result.length !== windows.length)
      throw Error("Unexpected contract or stream");
    for (const name of peer ? ["prior", "peer"] : ["prior"]) {
      checkRows(db, name, "blocks", ["chain", "height"], ["hash", "time"]);
      checkRows(
        db,
        name,
        "events",
        ["source", "block_number", "log_index"],
        ["kind", "tx_hash", "sender", "recipient", "token_id"],
      );
    }
    const counts = db
      .prepare(
        `SELECT (SELECT count(*) FROM prior.events) AS original,
      (SELECT count(*) FROM current.events) AS total`,
      )
      .get();
    if (
      counts.original + result.reduce((n, r) => n + r.events, 0) !==
      counts.total
    )
      throw Error("Unexpected event delta");
    return { ...counts, additions: result };
  } finally {
    db.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv.length < 5 || process.argv.length > 6)
    throw Error("Pass PRIOR CURRENT PRIOR_REPORT [POLYGON_PAIRS]");
  console.log(
    JSON.stringify(verifyCoverage(...process.argv.slice(2)), null, 2),
  );
}
