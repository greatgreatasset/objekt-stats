type Chain = {
  chain: string;
  lastIndexedTimestamp: string | null;
  updatedAt: string;
};
type Progress = {
  pendingMints: number;
  awaitingPublication: number;
  oldestUnpublished: string | null;
  pendingSpins: number;
  oldestSpin: string | null;
  lastPublishedAt: string | null;
  complete: number | null;
};

export function baseHealth(chains: Chain[], progress: Progress, now: number) {
  const base = chains.find((s) => s.chain === "base");
  function age(timestamp?: string | null) {
    if (!timestamp) return null;
    const ms = now - Date.parse(timestamp);
    return !Number.isFinite(ms) || ms < -60_000
      ? null
      : Math.max(0, Math.floor(ms / 60_000));
  }
  const lagMinutes = age(base?.lastIndexedTimestamp);
  const heartbeatMinutes = age(base?.updatedAt);
  const queueAgeMinutes = age(progress.oldestUnpublished);
  const spinAgeMinutes = age(progress.oldestSpin);
  const unpublished = progress.pendingMints + progress.awaitingPublication;
  const stalled =
    progress.complete === null ||
    lagMinutes === null ||
    lagMinutes >= 15 ||
    heartbeatMinutes === null ||
    heartbeatMinutes >= 15 ||
    (unpublished > 0 && (queueAgeMinutes === null || queueAgeMinutes >= 15)) ||
    (progress.pendingSpins > 0 &&
      (spinAgeMinutes === null || spinAgeMinutes >= 15));
  const catchingUp =
    !progress.complete || unpublished > 0 || progress.pendingSpins > 0;
  return {
    ...progress,
    lagMinutes,
    heartbeatMinutes,
    queueAgeMinutes,
    spinAgeMinutes,
    stalled,
    catchingUp,
    status: stalled ? "degraded" : catchingUp ? "catching_up" : "ok",
  };
}

export async function readBaseHealth(db: D1Database, chains: Chain[]) {
  const progress = await db
    .prepare(
      `SELECT
       (SELECT count(*) FROM live_mint_events WHERE status = 'pending') AS pendingMints,
       (SELECT count(*) FROM live_mint_events WHERE status = 'applied') AS awaitingPublication,
       (SELECT min(minted_at) FROM live_mint_events WHERE status IN ('pending', 'applied')) AS oldestUnpublished,
       (SELECT count(*) FROM live_spin_queue) AS pendingSpins,
       (SELECT min(spun_at) FROM live_spin_queue) AS oldestSpin,
       (SELECT published_at FROM live_sync_guard WHERE chain = 'base') AS lastPublishedAt,
       (SELECT complete FROM live_sync_guard WHERE chain = 'base' AND block_hash IS NOT NULL) AS complete`,
    )
    .first<Progress>();
  if (!progress) throw new Error("Unable to read Base publication progress");
  return baseHealth(chains, progress, Date.now());
}

type Day = {
  mintDate: string;
  mintCount: number;
  uniqueBuyers?: number | null;
};

// The legacy import stores round totals. Live capture stores card totals.
// Without event IDs for the legacy part we cannot safely add overlapping days.
export function dailyActivity(history: Day[], cards: Day[], total: number) {
  const days = new Map<string, Day>();
  const counts = (rows: Day[]) => rows.reduce((sum, d) => sum + d.mintCount, 0);
  const fullCards = counts(cards) === total;
  const primary = fullCards ? cards : history;
  const secondary = fullCards ? history : cards;
  let conflict = false;
  for (const row of [...primary, ...secondary]) {
    if (row.mintCount <= 0) continue;
    const prior = days.get(row.mintDate);
    if (prior && row.mintCount !== prior.mintCount) conflict = true;
    if (
      !prior ||
      (row.mintCount === prior.mintCount && row.uniqueBuyers != null)
    ) {
      days.set(row.mintDate, row);
    }
  }
  const dailyCurve = Array.from(days.values()).sort((a, b) =>
    a.mintDate.localeCompare(b.mintDate),
  );
  const chartedMints = counts(dailyCurve);
  return {
    dailyCurve,
    chartedMints,
    dailyComplete: !conflict && chartedMints === total,
  };
}
