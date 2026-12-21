// These two legacy pages repeat the event total inside one poll result.
// See audit/HISTORICAL-SECONDARY.md. Presentation only. Never manufacture a
// poll-level official total or change eligibility for rankings and win rates.
type Poll = {
  artistId: string;
  chain: string;
  gravityId: number;
  cosmoPollId: number;
  onChainPollId: number;
  totalComo: number;
  revealedComo: number;
  totalVotes: number;
  revealedVotes: number;
  officialTotalComo: number | null;
};

export function historicalGravityNote(p: Poll, siblings: Poll[]) {
  if (p.chain !== "polygon" || p.artistId !== "triples") return null;
  const first =
    p.gravityId === 2 && p.cosmoPollId === 1 && p.onChainPollId === 0;
  const song =
    p.gravityId === 3 && p.cosmoPollId === 59 && p.onChainPollId === 59;
  if (!first && !song) return null;
  const ids = first ? [1, 2, 3, 4] : [59, 60, 61, 62, 63, 64, 65];
  if (
    siblings.length !== ids.length ||
    !ids.every((id) =>
      siblings.some(
        (s) =>
          s.gravityId === p.gravityId &&
          s.artistId === p.artistId &&
          s.chain === p.chain &&
          s.cosmoPollId === id,
      ),
    ) ||
    siblings.reduce((sum, s) => sum + s.totalComo, 0) !== p.officialTotalComo
  )
    return null;
  if (
    first &&
    p.officialTotalComo === 10758 &&
    p.totalComo === 2371 &&
    p.revealedComo === 2371 &&
    p.totalVotes === 1271 &&
    p.revealedVotes === 1271
  )
    return "The event total covers all four days. Day 1’s two candidate counts match the Polygon tally. A separate official Day 1 total is unavailable.";
  if (
    song &&
    p.officialTotalComo === 57340 &&
    p.totalComo === 6793 &&
    p.revealedComo === 6764 &&
    p.totalVotes === 3833 &&
    p.revealedVotes === 3813
  )
    return "The event total covers seven polls. Two transactions revealed the same 20 votes. The last 20 votes (29 COMO) have no recorded choice. Standings count each revealed position once. The contract and Apollo report different splits.";
  return null;
}
