// Decimal bytes give an early warning even when a provider measures GiB.
// This is an operator budget, not a billing or free-page estimate.
export function capacity(
  bytes: number | null,
  budget: string | undefined,
  baseline: { day: string; bytes: number } | undefined,
  now = Date.now(),
) {
  const limit = Number(budget ?? 10_000_000_000);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10_000_000_000)
    throw Error("Invalid D1 storage budget");
  const days = baseline
    ? Math.floor((now - Date.parse(baseline.day)) / 86400000)
    : 0;
  const growth =
    bytes !== null && baseline && days >= 7
      ? Math.round((bytes - baseline.bytes) / days)
      : null;
  const remaining = bytes === null ? null : Math.max(0, limit - bytes);
  const runway =
    remaining !== null && growth !== null && growth > 0
      ? Math.floor(remaining / growth)
      : null;
  const status =
    bytes === null
      ? "unknown"
      : bytes >= limit * 0.85 || (runway !== null && runway <= 30)
        ? "critical"
        : bytes >= limit * 0.7 || (runway !== null && runway <= 90)
          ? "warning"
          : "ok";
  return {
    databaseBytes: bytes,
    budgetBytes: limit,
    remainingBytes: remaining,
    growthBytesPerDay: growth,
    estimatedDaysRemaining: runway,
    capacityStatus: status,
  };
}

export async function measureStorage(
  db: D1Database,
  budget?: string,
  record = false,
) {
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const result = await db
    .prepare(
      `SELECT day,bytes FROM storage_samples WHERE day>=date(?,'-30 days') AND day<=?
    ORDER BY day`,
    )
    .bind(day, day)
    .all<{ day: string; bytes: number }>();
  const size = result.meta.size_after;
  const stats = capacity(
    typeof size === "number" && size > 0 ? size : null,
    budget,
    result.results[0],
    now.getTime(),
  );
  if (
    record &&
    stats.databaseBytes !== null &&
    result.results.at(-1)?.day !== day
  ) {
    await db
      .prepare("INSERT OR IGNORE INTO storage_samples(day,bytes) VALUES (?,?)")
      .bind(day, stats.databaseBytes)
      .run();
  }
  return stats;
}

export async function readArchiveHealth(db: D1Database, budget?: string) {
  const summary = await db
    .prepare(
      `
    SELECT (SELECT COUNT(*) FROM processed_live_mints)+COALESCE(SUM(mints),0) AS replayKeys,
      (SELECT COALESCE(SUM(event_count),0) FROM ignored_mint_archives) AS archivedIgnoredMints,
      (SELECT MAX(archived_at) FROM ignored_mint_archives) AS lastIgnoredArchiveAt,
      (SELECT minted_at FROM live_mint_events WHERE status='published' AND retry_at=0
        ORDER BY block_number,log_index LIMIT 1) AS oldestRetainedMintAt,
      (SELECT last_mint_at FROM live_round_buyers ORDER BY last_mint_at LIMIT 1) AS oldestBuyerSegmentAt,
      (SELECT spun_at FROM processed_live_spins WHERE status='paired' AND block_number IS NOT NULL ORDER BY spun_at LIMIT 1) AS oldestPairedSpinAt,
      (SELECT spun_at FROM processed_live_spins WHERE status='blank' AND block_number IS NOT NULL ORDER BY spun_at LIMIT 1) AS oldestBlankSpinAt,
      MAX(archived_at) AS lastTrackedArchiveAt,COALESCE(SUM(mints),0) AS archivedTrackedMints,
      MIN(verified_at) AS oldestArchiveCheckAt,MAX(failure_at) AS archiveFailureAt,
      COALESCE(SUM(spins),0) AS archivedSpins,COALESCE(SUM(buyers),0) AS archivedBuyerSegments,
      COALESCE(SUM(bytes),0) AS trackedArchiveBytes FROM archive_batches
  `,
    )
    .first<{
      replayKeys: number;
      archiveFailureAt: string | null;
      archivedTrackedMints: number;
      lastIgnoredArchiveAt: string | null;
      lastTrackedArchiveAt: string | null;
    }>();
  if (!summary) throw Error("Missing storage summary");
  return {
    ...(await measureStorage(db, budget)),
    ...summary,
    lastArchiveAt:
      [summary.lastIgnoredArchiveAt, summary.lastTrackedArchiveAt]
        .filter(Boolean)
        .sort()
        .at(-1) ?? null,
  };
}
