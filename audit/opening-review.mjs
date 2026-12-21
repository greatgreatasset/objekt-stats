// Collect only Base opening IDs absent from both the old token index and
// the recovered Abstract tail. Probe this new file with history-probe.
import { closeSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import {
  checkLedger,
  receipts,
} from "../packages/indexer/src/history-ledger.ts";
import { initializeReview } from "../packages/indexer/src/history-probe.ts";
import { BASE_START_BLOCK } from "../packages/indexer/src/constants.ts";

const [ledger, legacy, out] = process.argv.slice(2);
if (!ledger || !legacy || !out) throw Error("Pass EVENTS LEGACY NEW");
const log = new DatabaseSync(ledger, { readOnly: true });
try {
  checkLedger(log);
  for (const [source, start, end] of [
    ["base", 62393121, BASE_START_BLOCK - 1],
    ["abstract", 89684293, 90339000],
  ]) {
    if (
      receipts(log, source, "mint", { from_block: start, to_block: end }).gaps
        .length
    )
      throw Error("Incomplete opening or tail interval");
  }
} finally {
  log.close();
}
closeSync(openSync(out, "wx", 0o600));
const db = new DatabaseSync(out);
try {
  db.prepare("ATTACH DATABASE ? AS log").run(frozenSource(ledger));
  db.prepare("ATTACH DATABASE ? AS legacy").run(frozenSource(legacy));
  db.exec("BEGIN");
  initializeReview(db);
  db.exec(`
    CREATE TEMP TABLE tail(token_id INTEGER PRIMARY KEY);
    INSERT INTO tail SELECT DISTINCT token_id FROM log.events
      WHERE source='abstract' AND block_number>89684292 AND kind='mint';
    CREATE TEMP TABLE unmatched AS
      SELECT b.token_id,b.block_number,b.log_index FROM log.events b INDEXED BY events_token
      LEFT JOIN legacy.raw_mints l USING(token_id)
      WHERE b.source='base' AND b.block_number<${BASE_START_BLOCK} AND l.token_id IS NULL
        AND NOT EXISTS(SELECT 1 FROM tail t WHERE t.token_id=b.token_id);
    CREATE TABLE opening AS SELECT e.* FROM unmatched u CROSS JOIN log.transfers e
      ON e.source='base' AND e.block_number=u.block_number AND e.log_index=u.log_index
      WHERE e.kind='mint';
    INSERT INTO targets SELECT token_id,'opening','unknown',min(block_number),NULL,NULL
      FROM opening GROUP BY token_id;
    INSERT INTO metadata(token_id) SELECT token_id FROM targets;
  `);
  console.log(
    db
      .prepare(
        "SELECT count(*) events,count(distinct token_id) tokens,count(distinct recipient) recipients,count(distinct tx_hash) transactions FROM opening",
      )
      .get(),
  );
  db.exec("COMMIT");
} finally {
  db.close();
}
