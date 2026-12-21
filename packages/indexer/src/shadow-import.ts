import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BASE_START_BLOCK } from "./constants.js";
import type { IndexerStore } from "./store.js";

export function prepareExportDirectory(dir: string): void {
  if (existsSync(dir) && readdirSync(dir).length !== 0) {
    throw new Error(
      "Base export needs a new or empty directory. Existing files were left untouched.",
    );
  }
  mkdirSync(dir, { recursive: true });
}

export function verifyBaseCoverage(store: IndexerStore) {
  const ranges = store.getMergedSyncedRanges("base", "mints");
  const range = ranges[0];
  if (
    ranges.length !== 1 ||
    !range ||
    range.fromBlock !== BASE_START_BLOCK ||
    range.toBlock < BASE_START_BLOCK
  ) {
    throw new Error(
      `Expected contiguous Base mint coverage starting at ${BASE_START_BLOCK}`,
    );
  }
  const stats = store.db
    .prepare(
      `SELECT COUNT(*) AS cnt, MIN(rm.block_number) AS first, MAX(rm.block_number) AS last,
            MAX(rm.minted_at) AS latest, COUNT(cc.col_id) AS resolved
     FROM raw_mints rm
     LEFT JOIN token_collections tc ON tc.token_id = rm.token_id
     LEFT JOIN collection_catalog cc ON cc.col_id = tc.col_id
     WHERE rm.chain = 'base'`,
    )
    .get() as {
    cnt: number;
    first: number;
    last: number;
    latest: string;
    resolved: number;
  };
  if (
    !stats.cnt ||
    stats.first < range.fromBlock ||
    stats.last > range.toBlock
  ) {
    throw new Error("Base mints are absent or outside the verified range");
  }
  if (stats.cnt !== stats.resolved) {
    throw new Error(
      `Base export has ${stats.cnt - stats.resolved} unresolved mints`,
    );
  }
  return {
    syncedToBlock: range.toBlock,
    syncedMaxTs: stats.latest,
    count: stats.cnt,
  };
}

export function verifyBaseSpins(store: IndexerStore, toBlock: number) {
  const gaps = store.getMissingRanges(
    "base",
    "spins",
    BASE_START_BLOCK,
    toBlock,
  );
  if (gaps.length)
    throw new Error(
      "Incomplete Base spin coverage. Rescan the range with spins enabled.",
    );
  const unresolved = store.db
    .prepare(
      `SELECT 1 FROM raw_spins s
     LEFT JOIN base_spin_senders b USING (tx_hash, log_index)
     LEFT JOIN token_collections t ON t.token_id = s.token_id
     LEFT JOIN collection_catalog c ON c.col_id = t.col_id
     WHERE s.chain = 'base' AND (b.wallet IS NULL OR c.col_id IS NULL OR s.block_number NOT BETWEEN ? AND ?) LIMIT 1`,
    )
    .get(BASE_START_BLOCK, toBlock);
  if (unresolved) throw new Error("Unresolved or out-of-range Base spins");
}

// A part is reserved before any additive SQL. Even with a non-transactional
// importer, interruption leaves it incomplete and blocks replay and later parts.
// Only run on a fresh shadow copy with an importer that stops on SQL errors.
export function shadowPart(
  kind: "legacy" | "base",
  runId: string,
  part: number,
  lines: string[],
) {
  if (
    !/^[a-zA-Z0-9.:_-]+$/.test(runId) ||
    !Number.isSafeInteger(part) ||
    part < 1
  ) {
    throw new Error("Invalid shadow import identifier");
  }
  return [
    "-- SHADOW DATABASE ONLY. Stop on any SQL error and discard the copy.",
    `CREATE TABLE IF NOT EXISTS shadow_imports (
      kind TEXT NOT NULL, part INTEGER NOT NULL, run_id TEXT NOT NULL,
      complete INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (kind, part)
    );`,
    `INSERT INTO shadow_imports (kind, part, run_id)
     SELECT '${kind}', ${part}, CASE WHEN
       NOT EXISTS (SELECT 1 FROM sync_state WHERE chain = 'base')
       AND NOT EXISTS (SELECT 1 FROM processed_live_mints)
       AND NOT EXISTS (SELECT 1 FROM archive_batches)
       AND NOT EXISTS (SELECT 1 FROM shadow_imports WHERE kind = 'base' AND '${kind}' = 'legacy')
       AND NOT EXISTS (SELECT 1 FROM shadow_imports WHERE complete = 0)
       AND (${part} = 1 OR EXISTS (
         SELECT 1 FROM shadow_imports WHERE kind = '${kind}' AND part = ${part - 1}
         AND run_id = '${runId}' AND complete = 1
       ))
     THEN '${runId}' END;`,
    ...lines,
    `UPDATE shadow_imports SET complete = 1 WHERE kind = '${kind}' AND part = ${part};`,
  ];
}

export function writeBasePart(
  dir: string,
  name: string,
  runId: string,
  part: number,
  lines: string[],
) {
  const path = join(dir, String(part).padStart(5, "0") + "-" + name + ".sql");
  const sql = shadowPart("base", runId, part, lines);
  writeFileSync(path, sql.join("\n") + "\n", { encoding: "utf8", flag: "wx" });
  return path;
}
