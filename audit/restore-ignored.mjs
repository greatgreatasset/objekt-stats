// Offline recovery drill. The source snapshot is opened read-only. The
// destination must be new. Never pass a production database as the destination.
import { DatabaseSync, backup } from "node:sqlite";
import { openSync, closeSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { archiveDigest } from "../apps/web/src/lib/server/ignored-archive.ts";

export async function restoreIgnoredRows(copy, readObject) {
  const receipts = copy
    .prepare(
      "SELECT digest,event_count FROM ignored_mint_archives ORDER BY archived_at,digest",
    )
    .all();
  const insert = copy.prepare(`
    INSERT INTO live_mint_events(token_id,tx_hash,log_index,block_number,minted_at,
      minter,tx_wallet_mints,attempts,status)
    SELECT ?,?,?,?,?,?,?,?,'ignored'
    WHERE EXISTS (SELECT 1 FROM processed_live_mints WHERE token_id=? AND synced_at=?)
  `);
  const read = copy.prepare(`
    SELECT e.token_id,e.tx_hash,e.log_index,e.block_number,e.minted_at,
           e.minter,e.tx_wallet_mints,e.attempts,p.synced_at
    FROM live_mint_events e JOIN processed_live_mints p USING(token_id)
    WHERE e.token_id=? AND e.status='ignored' AND e.retry_at=0 AND e.last_error IS NULL
      AND e.collection_slug IS NULL AND e.wallet_applied=0 AND e.spin_reward=0 AND e.spin_input_season IS NULL
  `);
  read.setReturnArrays(true);
  let count = 0;
  copy.exec("BEGIN IMMEDIATE");
  try {
    for (const receipt of receipts) {
      const { digest, event_count } = receipt;
      if (!/^[a-f0-9]{64}$/.test(digest)) throw Error("Invalid receipt");
      const data = await readObject(digest + ".json");
      if ((await archiveDigest(data)) !== digest)
        throw Error("Archive checksum mismatch");
      const payload = JSON.parse(data);
      if (
        payload.version !== 1 ||
        payload.chain !== "base" ||
        payload.status !== "ignored" ||
        !Array.isArray(payload.rows) ||
        payload.rows.length !== event_count
      )
        throw Error("Archive receipt mismatch");
      for (const row of payload.rows) {
        if (!Array.isArray(row) || row.length !== 9)
          throw Error("Unknown archive layout");
        const result = insert.run(...row.slice(0, 8), row[0], row[8]);
        if (
          result.changes !== 1 ||
          JSON.stringify(read.get(row[0])) !== JSON.stringify(row)
        ) {
          throw Error(
            "Archive restoration differs from the recorded event or deduplication marker",
          );
        }
        count++;
      }
    }
    if (copy.prepare("PRAGMA quick_check").get().quick_check !== "ok")
      throw Error("SQLite quick check failed");
    copy.exec("COMMIT");
    return { receipts: receipts.length, restored: count };
  } catch (err) {
    if (copy.isTransaction) copy.exec("ROLLBACK");
    throw err;
  }
}

export async function restoreSnapshot(source, directory, output) {
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    closeSync(openSync(output, "wx", 0o600));
    await backup(db, output);
  } finally {
    db.close();
  }
  const copy = new DatabaseSync(output);
  try {
    return await restoreIgnoredRows(copy, (filename) =>
      readFileSync(resolve(directory, filename), "utf8"),
    );
  } finally {
    copy.close();
  }
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const [source, directory, output] = process.argv.slice(2);
  if (!source || !directory || !output)
    throw Error(
      "Expected source.sqlite, archive directory and new destination.sqlite",
    );
  console.log(await restoreSnapshot(source, directory, output));
}
