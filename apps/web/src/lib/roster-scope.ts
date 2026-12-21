export type RosterScope = "full" | "all";

/**
 * Expected full-group roster size for an artist (OT24 for tripleS, OT5 for ARTMS).
 * Used to keep ordinal #1..#N rank averages apples-to-apples without 2–10 member
 * sub-unit drops artificially pulling bottom-half ranks upward.
 */
export function expectedFullRosterSize(artistId: string): number {
  return artistId === "artms" ? 5 : 24;
}

export function fullRosterLabel(artistId: string): string {
  return artistId === "artms" ? "OT5" : "OT24";
}

export function isFullRosterRound(
  participatingMembers: number,
  artistId: string,
): boolean {
  return participatingMembers >= expectedFullRosterSize(artistId);
}

export function filterRoundsByRosterScope<
  T extends { participatingMembers: number },
>(rounds: T[], artistId: string, scope: RosterScope): T[] {
  if (scope === "all") return rounds;
  const full = rounds.filter((r) =>
    isFullRosterRound(r.participatingMembers, artistId),
  );
  return full.length >= 2 ? full : rounds;
}
