// Independent read-only comparison. Walk the compact projection in source
// order and look up each event by position, including its original header.
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { BASE_ADDRESSES } from "../packages/indexer/src/constants.ts";
import { digest, reject } from "./custody.mjs";

export async function verifyProjection(projection, logs, progress = () => {}) {
  const db = new DatabaseSync(":memory:");
  try {
    db.prepare("ATTACH DATABASE ? AS history").run(frozenSource(projection));
    db.prepare("ATTACH DATABASE ? AS logs").run(frozenSource(logs));
    db.exec(`PRAGMA query_only=ON; PRAGMA logs.cache_size=-327680; PRAGMA history.cache_size=-131072;
      PRAGMA history.mmap_size=2147418112; PRAGMA logs.mmap_size=2147418112`);
    if (
      db.prepare("SELECT hashes->>'logs' AS hash FROM history.manifest").get()
        ?.hash !== (await digest(logs))
    )
      throw Error("Wrong source ledger");
    reject(
      db,
      `SELECT 1 WHERE EXISTS(SELECT * FROM logs.contracts EXCEPT SELECT * FROM history.contracts)
      OR EXISTS(SELECT * FROM history.contracts EXCEPT SELECT * FROM logs.contracts)
      OR EXISTS(SELECT 1 FROM history.events WHERE source NOT IN (SELECT source FROM logs.contracts) LIMIT 1)`,
      "Unexpected contract",
    );
    const rows = [];
    for (const { source, chain } of db
      .prepare("SELECT source,chain FROM logs.contracts ORDER BY source")
      .all()) {
      const counts = db
        .prepare(
          `
        SELECT count(*) AS n,coalesce(sum(p.is_spin),0) AS spins,
          count(*) FILTER(WHERE NOT p.is_spin AND e.recipient=?) AS direct_to_spin,
          count(*) FILTER(WHERE e.token_id IS NOT p.token_id OR
            e.kind IS NOT CASE WHEN p.is_spin THEN 'spin' ELSE 'mint' END OR
            p.block_time IS NOT b.time OR p.block_hash IS NOT unhex(substr(b.hash,3)) OR
            p.tx_hash IS NOT unhex(substr(e.tx_hash,3)) OR
            (p.is_spin AND (e.recipient<>? OR p.wallet IS NOT unhex(substr(e.sender,3)))) OR
            (NOT p.is_spin AND (e.sender<>? OR p.wallet IS NOT unhex(substr(e.recipient,3)))))
            AS discrepancies
        FROM history.events p LEFT JOIN logs.events e USING(source,block_number,log_index)
        LEFT JOIN logs.blocks b ON b.chain=? AND b.height=p.block_number
        WHERE p.source=?`,
        )
        .get(
          BASE_ADDRESSES.SPIN,
          BASE_ADDRESSES.SPIN,
          BASE_ADDRESSES.NULL,
          chain,
          source,
        );
      const receipts = db
        .prepare(
          `SELECT sum(n) AS n,sum(n) FILTER(WHERE kind='spin') AS spins
        FROM logs.scans WHERE source=? AND kind IN ('mint','spin')`,
        )
        .get(source);
      if (
        counts.discrepancies ||
        counts.n !== receipts.n ||
        counts.spins !== receipts.spins
      )
        throw Error("Event evidence mismatch: " + source);
      rows.push({ source, ...counts });
      progress(rows.at(-1));
    }
    return rows;
  } finally {
    db.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv.length !== 4) throw Error("Pass PROJECTION EVENTS");
  await verifyProjection(...process.argv.slice(2), console.log);
}
