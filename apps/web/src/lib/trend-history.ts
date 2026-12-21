// One release dictionary per page. Keep exact values for the full series,
// including gaps in participation and ties. Do not round the index on load.
type Point = {
  roundSlug: string;
  rank: number;
  uniqueBuyersRank: number;
  relativeIndex: number;
  uniqueBuyersRelativeIndex: number;
  mintCount: number;
  uniqueBuyers: number;
  sharePct: number;
  isAnomaly: boolean;
  anomalyDirection: string | null;
};
type Row = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  boolean,
  string | null,
];

export function packHistory(
  points: readonly Point[],
  indices: Map<string, number>,
): Row[] {
  return points.map((p) => {
    const i = indices.get(p.roundSlug);
    if (i === undefined) throw new Error("Missing trend release");
    return [
      i,
      p.rank,
      p.uniqueBuyersRank,
      p.relativeIndex,
      p.uniqueBuyersRelativeIndex,
      p.mintCount,
      p.uniqueBuyers,
      p.sharePct,
      p.isAnomaly,
      p.anomalyDirection,
    ];
  });
}

export function unpackHistory(
  rows: readonly Row[],
  rounds: readonly { slug: string }[],
): Point[] {
  return rows.map(
    ([
      i,
      rank,
      uniqueBuyersRank,
      relativeIndex,
      uniqueBuyersRelativeIndex,
      mintCount,
      uniqueBuyers,
      sharePct,
      isAnomaly,
      anomalyDirection,
    ]) => {
      const r = rounds[i];
      if (!r) throw new Error("Invalid trend reference");
      return {
        roundSlug: r.slug,
        rank,
        uniqueBuyersRank,
        relativeIndex,
        uniqueBuyersRelativeIndex,
        mintCount,
        uniqueBuyers,
        sharePct,
        isAnomaly,
        anomalyDirection,
      };
    },
  );
}
