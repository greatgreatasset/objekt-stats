import { leaseFence } from "./live-lease";

// Version 1 stores every varying column plus the original deduplication
// timestamp. All constant columns are checked again before eviction.
const fields = `e.token_id, e.tx_hash, e.log_index, e.block_number, e.minted_at,
  e.minter, e.tx_wallet_mints, e.attempts, p.synced_at`;
const eligible = `e.status = 'ignored' AND e.retry_at = 0 AND e.last_error IS NULL
  AND e.collection_slug IS NULL AND e.wallet_applied = 0 AND e.spin_reward = 0
  AND e.spin_input_season IS NULL`;
const batchSize = 256;
export const archivePrefix = "mint-archive/v1/base/ignored/";

export async function archiveDigest(text: string) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(hash), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}

export async function archiveIgnoredMints(
  db: D1Database,
  bucket: R2Bucket,
  owner: string,
  retainDays: string | undefined,
) {
  if (!retainDays) return 0;
  if (!/^[1-9]\d{0,3}$/.test(retainDays))
    throw new Error("Invalid ignored mint retention");
  const cutoff = new Date(
    Date.now() - Number(retainDays) * 86400000,
  ).toISOString();
  // Read one bounded page even when no events are old enough. The queue
  // index supplies the oldest completed blocks first.
  const rows = await db
    .prepare(
      `
    SELECT ${fields} FROM (
      SELECT * FROM live_mint_events WHERE status='ignored' AND retry_at=0
      ORDER BY block_number, log_index LIMIT ${batchSize}
    ) e JOIN processed_live_mints p USING(token_id)
    WHERE ${eligible} AND e.minted_at < ? AND p.synced_at < ?
      AND e.block_number < (SELECT block_number FROM live_sync_guard WHERE chain='base' AND complete=1)
    ORDER BY e.block_number, e.log_index, e.token_id
  `,
    )
    .bind(cutoff, cutoff)
    .raw();
  if (!rows.length) return 0;

  const data = JSON.stringify({
    version: 1,
    chain: "base",
    status: "ignored",
    rows,
  });
  const digest = await archiveDigest(data);
  const key = archivePrefix + digest + ".json";
  await bucket.put(key, data, { onlyIf: { etagDoesNotMatch: "*" } });
  const copy = await bucket.get(key);
  if (!copy || (await copy.text()) !== data)
    throw new Error("Ignored mint archive verification failed");

  // A changed row, missing marker, duplicate receipt, or expired lease must
  // abort the entire batch. No aggregate or processed token ID is removed.
  const json = JSON.stringify(rows);
  await db.batch([
    leaseFence(db, owner),
    db
      .prepare(
        `
      INSERT INTO ignored_mint_archives(digest,event_count,archived_at)
      SELECT ?, CASE WHEN COUNT(*) = ? THEN COUNT(*) ELSE NULL END, ?
      FROM json_each(?) j
      CROSS JOIN live_mint_events e CROSS JOIN processed_live_mints p
      WHERE e.token_id = j.value->>0 AND p.token_id = e.token_id
        AND e.block_number < (SELECT block_number FROM live_sync_guard WHERE chain='base' AND complete=1)
        AND ${eligible} AND json_array(${fields}) = j.value
    `,
      )
      .bind(digest, rows.length, new Date().toISOString(), json),
    db
      .prepare(
        `DELETE FROM live_mint_events
      WHERE token_id IN (SELECT value->>0 FROM json_each(?))`,
      )
      .bind(json),
  ]);
  return rows.length;
}
