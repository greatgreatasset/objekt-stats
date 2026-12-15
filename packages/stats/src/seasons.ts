const SEASON_PHASE_ORDER: Record<string, number> = {
  atom: 1,
  binary: 2,
  cream: 3,
  divine: 4,
  ever: 5,
};

/**
 * Parses standard COSMO season labels (Atom01 -> 11, ..., Ever01 -> 15, Atom02 -> 21, ...).
 * Returns null for non-standard season names.
 */
export function parseCosmoSeasonRank(season: string): number | null {
  const m = /^(Atom|Binary|Cream|Divine|Ever)(\d+)$/i.exec(season.trim());
  if (!m) return null;
  const cycle = Number(m[2]);
  const phase = SEASON_PHASE_ORDER[m[1]!.toLowerCase()];
  if (!phase || Number.isNaN(cycle)) return null;
  return cycle * 10 + phase;
}

/**
 * Comparator that sorts COSMO seasons newest-first
 * (e.g. Divine02, Cream02, Binary02, Atom02, Ever01, Divine01, Cream01, Binary01, Atom01).
 * Falls back to ISO timestamps when supplied, then reverse lexicographical order.
 */
export function compareSeasonsDesc(
  a: string,
  b: string,
  fallbackIsoA = "",
  fallbackIsoB = "",
): number {
  const rankA = parseCosmoSeasonRank(a);
  const rankB = parseCosmoSeasonRank(b);
  if (rankA !== null && rankB !== null && rankA !== rankB) {
    return rankB - rankA;
  }
  if (fallbackIsoA && fallbackIsoB && fallbackIsoA !== fallbackIsoB) {
    return fallbackIsoB.localeCompare(fallbackIsoA);
  }
  if (rankA !== null && rankB === null) return -1;
  if (rankA === null && rankB !== null) return 1;
  return b.localeCompare(a);
}
