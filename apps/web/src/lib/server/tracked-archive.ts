import { archiveDigest } from "./ignored-archive";
import { leaseFence } from "./live-lease";

export const trackedPrefix = "mint-archive/v1/base/tracked/";
// The v1 layout also fixes mint status='published', retry_at=0 and
// last_error=NULL. Keep this list independent of SQLite column order.
export const mintFields = `e.token_id,e.tx_hash,e.log_index,e.block_number,e.minted_at,
  e.minter,e.tx_wallet_mints,e.attempts,e.collection_slug,e.spin_reward,
  e.wallet_applied,e.spin_input_season,p.synced_at`;
export const spinFields = `s.tx_hash,s.log_index,s.wallet,s.token_id,s.spun_at,
  s.input_artist_id,s.input_member_id,s.input_collection_id,s.input_member_name,
  s.input_class,s.input_season,s.input_collection_no,s.input_image_url,s.input_supply,
  s.status,s.synced_at,s.block_number,s.reward_token_id`;
export const buyerFields =
  "b.round_slug,b.member_id,b.wallet,b.mint_count,b.last_mint_at";

const published =
  "e.status='published' AND e.retry_at=0 AND e.last_error IS NULL";
const checkpoint =
  "(SELECT block_number FROM live_sync_guard WHERE chain='base' AND complete=1)";
const mintJoin = `JOIN processed_live_mints p ON e.token_id=p.token_id
  JOIN collections c ON c.slug=e.collection_slug AND c.artist_id IN ('triples','artms')`;

// Scrub one existing page per scheduled run, oldest check first. A failed
// page remains first until a verified copy is available again.
export async function checkTrackedArchive(
  db: D1Database,
  bucket: R2Bucket,
  owner: string,
) {
  const page = await db
    .prepare(
      `SELECT id,digest,bytes,verified_at FROM archive_batches
    ORDER BY verified_at,id LIMIT 1`,
    )
    .first<{
      id: number;
      digest: string;
      bytes: number;
      verified_at: string | null;
    }>();
  if (
    !page ||
    (page.verified_at && Date.parse(page.verified_at) > Date.now() - 86400000)
  )
    return;
  const now = new Date().toISOString();
  try {
    const copy = await bucket.get(trackedPrefix + page.digest + ".json");
    if (
      !copy ||
      copy.size !== page.bytes ||
      copy.size > 512 * 1024 ||
      (await archiveDigest(await copy.text())) !== page.digest
    )
      throw Error("Stored archive verification failed");
  } catch (error) {
    await db.batch([
      leaseFence(db, owner),
      db
        .prepare("UPDATE archive_batches SET failure_at=? WHERE id=?")
        .bind(now, page.id),
    ]);
    throw error;
  }
  await db.batch([
    leaseFence(db, owner),
    db
      .prepare(
        "UPDATE archive_batches SET verified_at=?,failure_at=NULL WHERE id=?",
      )
      .bind(now, page.id),
  ]);
}

// Keep input work bounded even on an empty tick. Limit *before* filtering
// late resolutions, so a new card can't cause a scan of the entire ledger.
export async function archiveTracked(
  db: D1Database,
  bucket: R2Bucket,
  owner: string,
  days?: string,
) {
  if (!days) return null;
  if (!/^[1-9]\d{0,3}$/.test(days)) throw Error("Invalid tracked retention");
  const cutoff = new Date(Date.now() - Number(days) * 86400000).toISOString();
  const guard = await db
    .prepare(
      `SELECT ${checkpoint} AS block,
    (SELECT digest FROM archive_batches ORDER BY id DESC LIMIT 1) AS previous`,
    )
    .first<{ block: number | null; previous: string | null }>();
  if (!guard?.block) return null;

  const mints = await db
    .prepare(
      `
    SELECT ${mintFields} FROM (
      SELECT * FROM live_mint_events WHERE status='published' AND retry_at=0
      ORDER BY block_number,log_index,token_id LIMIT 192
    ) e ${mintJoin}
    WHERE ${published} AND e.minted_at < ? AND p.synced_at < ? AND e.block_number < ?
    ORDER BY e.block_number,e.log_index,e.token_id
  `,
    )
    .bind(cutoff, cutoff, guard.block)
    .raw();

  // Separate index seeks protect both outcomes from starvation. Keep
  // legacy rows of unknown chain/block live for historical reconciliation.
  const settled = (status: string) =>
    db
      .prepare(
        `
    SELECT ${spinFields} FROM (
      SELECT * FROM processed_live_spins WHERE status=? AND spun_at < ? AND block_number IS NOT NULL
      ORDER BY spun_at LIMIT 48
    ) s WHERE s.synced_at < ? AND s.block_number < ?
    ORDER BY s.spun_at,s.tx_hash,s.log_index
  `,
      )
      .bind(status, cutoff, cutoff, guard.block)
      .raw();
  const spins = [...(await settled("paired")), ...(await settled("blank"))];
  if (spins.some((row) => !/^0x[a-f0-9]{64}$/.test(String(row[0]))))
    throw Error("Invalid canonical Spin transaction hash");

  // A segment is the entire accumulated count for an inactive key. Later
  // receipts for that key start a new live segment. Readers sum before MAX.
  const buyers = await db
    .prepare(
      `
    SELECT ${buyerFields} FROM live_round_buyers b
    WHERE b.last_mint_at < ? ORDER BY b.last_mint_at LIMIT 192
  `,
    )
    .bind(cutoff)
    .raw();
  if (!mints.length && !spins.length && !buyers.length) return null;

  const data = JSON.stringify({
    version: 1,
    chain: "base",
    previous: guard.previous,
    mints,
    spins,
    buyers,
  });
  const bytes = new TextEncoder().encode(data).length;
  if (bytes > 512 * 1024) throw Error("Archive page too large");
  const digest = await archiveDigest(data);
  const key = trackedPrefix + digest + ".json";
  await bucket.put(key, data, {
    onlyIf: { etagDoesNotMatch: "*" },
    sha256: digest,
  });
  const copy = await bucket.get(key);
  if (!copy || copy.size !== bytes || (await copy.text()) !== data)
    throw Error("Tracked archive verification failed");

  // Re-read every field inside the lease-fenced transaction. A count
  // mismatch forces NOT NULL failure, including if the checkpoint moved.
  const mj = JSON.stringify(mints),
    sj = JSON.stringify(spins),
    bj = JSON.stringify(buyers);
  const batch = "(SELECT id FROM archive_batches WHERE digest=?)";
  const writes = [
    leaseFence(db, owner),
    db
      .prepare(
        `
      INSERT INTO archive_batches(digest,archived_at,bytes,mints,spins,buyers,verified_at)
      SELECT CASE WHEN ${checkpoint} = ?
        AND (SELECT digest FROM archive_batches ORDER BY id DESC LIMIT 1) IS ?
        AND ?=(SELECT count(*) FROM json_each(?) j CROSS JOIN live_mint_events e ${mintJoin}
          WHERE e.token_id=j.value->>0 AND ${published} AND json_array(${mintFields})=j.value)
        AND ?=(SELECT count(*) FROM json_each(?) j CROSS JOIN processed_live_spins s
          WHERE s.tx_hash=j.value->>0 AND s.log_index=j.value->>1 AND json_array(${spinFields})=j.value)
        AND ?=(SELECT count(*) FROM json_each(?) j CROSS JOIN live_round_buyers b
          WHERE b.round_slug=j.value->>0 AND b.member_id=j.value->>1 AND b.wallet=j.value->>2
          AND json_array(${buyerFields})=j.value)
        THEN ? END,?,?,?,?,?,?
    `,
      )
      .bind(
        guard.block,
        guard.previous,
        mints.length,
        mj,
        spins.length,
        sj,
        buyers.length,
        bj,
        digest,
        new Date().toISOString(),
        bytes,
        mints.length,
        spins.length,
        buyers.length,
        new Date().toISOString(),
      ),
    db
      .prepare(
        `INSERT OR IGNORE INTO archive_wallets(wallet)
      SELECT value->>5 FROM json_each(?) UNION SELECT value->>2 FROM json_each(?)`,
      )
      .bind(mj, bj),
  ];
  if (mints.length)
    writes.push(
      db
        .prepare(
          "INSERT OR IGNORE INTO archive_cards(slug) SELECT value->>8 FROM json_each(?)",
        )
        .bind(mj),
      db
        .prepare(
          `
      INSERT INTO archived_mints(token_id,batch_id,wallet_id,card_id,mint_date,spin_reward,spin_input_season)
      SELECT value->>0,${batch},(SELECT id FROM archive_wallets WHERE wallet=value->>5),
        (SELECT id FROM archive_cards WHERE slug=value->>8),substr(value->>4,1,10),value->>9,value->>11
      FROM json_each(?)
    `,
        )
        .bind(digest, mj),
      db
        .prepare(
          "DELETE FROM live_mint_events WHERE token_id IN (SELECT value->>0 FROM json_each(?))",
        )
        .bind(mj),
      db
        .prepare(
          "DELETE FROM processed_live_mints WHERE token_id IN (SELECT value->>0 FROM json_each(?))",
        )
        .bind(mj),
    );
  if (spins.length)
    writes.push(
      db
        .prepare(
          `INSERT INTO archived_spins(tx_hash,log_index,batch_id)
      SELECT unhex(substr(value->>0,3)),value->>1,${batch} FROM json_each(?)`,
        )
        .bind(digest, sj),
      db
        .prepare(
          `DELETE FROM processed_live_spins WHERE (tx_hash,log_index) IN
      (SELECT value->>0,value->>1 FROM json_each(?))`,
        )
        .bind(sj),
    );
  if (buyers.length)
    writes.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO archive_groups(round_slug,member_id)
      SELECT value->>0,value->>1 FROM json_each(?)`,
        )
        .bind(bj),
      db
        .prepare(
          `INSERT INTO archived_buyers(group_id,wallet_id,batch_id,mint_count)
      SELECT (SELECT id FROM archive_groups WHERE round_slug=value->>0 AND member_id=value->>1),
        (SELECT id FROM archive_wallets WHERE wallet=value->>2),${batch},value->>3 FROM json_each(?)`,
        )
        .bind(digest, bj),
      db
        .prepare(
          `DELETE FROM live_round_buyers WHERE (round_slug,member_id,wallet) IN
      (SELECT value->>0,value->>1,value->>2 FROM json_each(?))`,
        )
        .bind(bj),
    );
  await db.batch(writes);
  return {
    digest,
    bytes,
    mints: mints.length,
    spins: spins.length,
    buyers: buyers.length,
  };
}
