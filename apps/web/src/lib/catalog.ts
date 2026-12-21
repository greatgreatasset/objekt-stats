export const catalogFilters = {
  all: "All releases",
  popularity: "Member choice",
  solo: "Solo drops",
  First: "First · FCO",
  Double: "Double · DCO",
  Special: "Special · SCO",
  Motion: "Motion · MCO",
  Premier: "Premier · PCO",
  Unit: "Unit cards",
  random: "Random & mixed packs",
  physical: "Physical scans",
  reward: "Rewards",
  subscription: "Pass+",
  unverified: "Under review",
} as const;
export const catalogSorts = {
  date: "Newest first",
  oldest: "Oldest first",
  buyers: "Most wallets",
  mints: "Most mints",
  members: "Most members",
} as const;
export type CatalogSearch = {
  evidence?: "confirmed";
  artist?: "artms";
  q?: string;
  season?: string;
  filter?: keyof typeof catalogFilters;
  sort?: keyof typeof catalogSorts;
  page?: number;
};

export function catalogSearch(raw: Record<string, unknown>): CatalogSearch {
  const query =
    typeof raw.q === "string" || typeof raw.q === "number"
      ? String(raw.q).trim().slice(0, 100)
      : "";
  const page = Number(raw.page);
  return {
    ...(raw.evidence === "confirmed" ? { evidence: "confirmed" as const } : {}),
    artist: raw.artist === "artms" ? "artms" : undefined,
    q: query || undefined,
    season:
      typeof raw.season === "string"
        ? raw.season.trim().slice(0, 64) || undefined
        : undefined,
    filter:
      typeof raw.filter === "string" &&
      Object.hasOwn(catalogFilters, raw.filter) &&
      raw.filter !== "all"
        ? (raw.filter as keyof typeof catalogFilters)
        : undefined,
    sort:
      typeof raw.sort === "string" &&
      Object.hasOwn(catalogSorts, raw.sort) &&
      raw.sort !== "date"
        ? (raw.sort as keyof typeof catalogSorts)
        : undefined,
    page:
      Number.isSafeInteger(page) && page > 1
        ? Math.min(page, 1_000_000)
        : undefined,
  };
}

const mechanics: Record<string, string> = {
  member_select: "Member choice",
  unit_select: "Unit choice",
  solo_select: "Solo drop",
  random_pack: "Random pack",
  unit_random: "Random unit",
  physical_scan: "Physical scan",
  reward: "Reward",
  subscription: "Pass+",
  unverified: "Under review",
  dual_distribution: "Shop & giveaway",
  mixed: "Mixed distribution",
};
export function releaseType(
  value: string,
  confidence?: "confirmed" | "probable",
) {
  if (confidence)
    return confidence === "probable" ? "Probable choice" : "Confirmed choice";
  return Object.hasOwn(mechanics, value) ? mechanics[value] : "Under review";
}

export const cardClasses: Record<string, string> = {
  First: "FCO",
  Double: "DCO",
  Motion: "MCO",
  Special: "SCO",
  Premier: "PCO",
  Unit: "Unit",
  Welcome: "Welcome",
  Zero: "Zero",
  Group: "Group",
};
export function classLabel(value: string) {
  return Object.hasOwn(cardClasses, value) ? cardClasses[value]! : value;
}
