// Run against a stopped, closed main ledger and the original frozen index.
// Keep the small independent recheck in its own file for reproducibility.
import { DatabaseSync } from "node:sqlite";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import {
  openLedger,
  checkLedger,
} from "../packages/indexer/src/history-ledger.ts";
import { scanHistory } from "../packages/indexer/src/history-scan.ts";

const [ledger, legacy, mode, extra] = process.argv.slice(2);
if (
  !ledger ||
  !legacy ||
  !extra ||
  !["--out", "--resume", "--read"].includes(mode)
)
  throw Error(
    "Pass EVENTS LEGACY --out NEW or --resume RECHECK or --read RECHECK",
  );
const db = new DatabaseSync(":memory:");
try {
  db.prepare("ATTACH DATABASE ? AS logs").run(frozenSource(ledger));
  db.prepare("ATTACH DATABASE ? AS legacy").run(frozenSource(legacy));
  db.exec(`CREATE TEMP TABLE candidates AS
    SELECT e.token_id,e.block_number AS artms_block,e.tx_hash AS artms_tx,e.log_index AS artms_log,
      e.recipient AS artms_recipient,l.block_number,l.minter,l.minted_at,l.tx_hash
    FROM logs.events e CROSS JOIN legacy.raw_mints l USING(token_id)
    WHERE e.source='polygon-artms' AND e.kind='mint' AND l.chain='polygon'
      AND (e.block_number<>l.block_number OR e.tx_hash<>l.tx_hash OR e.recipient<>lower(l.minter))`);
  const spans = db
    .prepare(
      "SELECT DISTINCT block_number AS from_block,block_number AS to_block FROM candidates",
    )
    .all();
  if (!spans.length) throw Error("No candidate blocks found");
  if (mode !== "--read") {
    const dest = openLedger(extra, mode === "--resume");
    try {
      console.log(
        await scanHistory(dest, {
          source: "polygon-triples",
          spans,
          workers: 1,
          stream: "all",
          chunk: 100,
        }),
      );
    } finally {
      dest.close();
    }
  }
  const input = new DatabaseSync(extra, { readOnly: true });
  try {
    checkLedger(input);
  } finally {
    input.close();
  }
  db.prepare("ATTACH DATABASE ? AS peer").run(frozenSource(extra));
  console.log(
    db
      .prepare(
        `
    SELECT c.artist_id, count(*) AS candidates,count(DISTINCT r.token_id) AS ids,
      sum(r.block_number<r.artms_block) AS earlier,
      count(b.hash) AS exact_triples_logs,
      sum(e.recipient=r.artms_recipient) AS same_recipient,
      min(r.block_number) AS first_block,max(r.artms_block) AS last_block
    FROM candidates r
    LEFT JOIN peer.events e ON e.source='polygon-triples' AND e.block_number=r.block_number
      AND e.tx_hash=r.tx_hash AND e.token_id=r.token_id AND e.recipient=lower(r.minter) AND e.kind='mint'
    LEFT JOIN peer.blocks b ON b.chain='polygon' AND b.height=e.block_number AND b.time=unixepoch(r.minted_at)
    LEFT JOIN legacy.token_collections t ON t.token_id=r.token_id
    LEFT JOIN legacy.collection_catalog c ON c.col_id=t.col_id
    GROUP BY 1`,
      )
      .all(),
  );
} finally {
  db.close();
}
