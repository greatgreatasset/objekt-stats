export async function withSyncLease<T>(
  db: D1Database,
  work: (owner: string) => Promise<T>,
) {
  const owner = crypto.randomUUID();
  const lease = await db
    .prepare(
      `INSERT INTO live_sync_guard (chain, owner, expires_at) VALUES ('base', ?, unixepoch() + 1200)
     ON CONFLICT(chain) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at
     WHERE live_sync_guard.expires_at <= unixepoch() RETURNING owner`,
    )
    .bind(owner)
    .first();
  if (!lease) return null;
  try {
    return await work(owner);
  } finally {
    await db
      .prepare(
        "UPDATE live_sync_guard SET expires_at = 0 WHERE chain = 'base' AND owner = ?",
      )
      .bind(owner)
      .run();
  }
}

// If a stalled task outlives its lease, force a NOT NULL violation inside
// the same D1 transaction before any writes from the obsolete task can run.
export function leaseFence(db: D1Database, owner: string) {
  return db
    .prepare(
      `INSERT INTO live_sync_guard (chain, owner, expires_at)
     SELECT 'base', NULL, 0 WHERE NOT EXISTS (
       SELECT 1 FROM live_sync_guard WHERE chain = 'base' AND owner = ? AND expires_at > unixepoch()
     )`,
    )
    .bind(owner);
}
