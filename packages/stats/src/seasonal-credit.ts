import { seasonalFcoEdition } from "./fco.js";
import { classifyGridRewardSco } from "./grids.js";
import type { ProvenanceClass } from "./apollo.js";

type Card = {
  artistId: string;
  season: string;
  collectionNo: string;
  objektClass: string;
  onOffline: string;
};
type Evidence = {
  provenanceClass: ProvenanceClass;
  isFreeDistribution: boolean;
  eventType: string | null;
};
type Curation = {
  saleMechanic: string;
  unitPriceUsd: number | null;
  includeInPopularity: boolean;
};

// A seasonal cutoff estimates quantities held by collectors. Scans and
// paired Units can contribute without being digital member-choice purchases.
// Callers must supply evidence for this card, never a sibling's shop listing.
export function seasonalCredit(
  card: Card,
  memberCount: number,
  paired: boolean,
  evidence?: Evidence,
  curated?: Curation,
) {
  if (!memberCount || paired) return "excluded";
  const number = card.collectionNo.toUpperCase();
  if (card.objektClass === "Special")
    return memberCount === 1 &&
      classifyGridRewardSco(
        card.artistId,
        card.season,
        card.objektClass,
        number,
        card.onOffline,
      )
      ? "grid"
      : "excluded";
  if (
    ["Welcome", "Zero"].includes(card.objektClass) ||
    number === "402Z" ||
    number === "602Z"
  )
    return "excluded";
  if (
    curated &&
    (curated.unitPriceUsd === 0 ||
      [
        "reward",
        "subscription",
        "dual_distribution",
        "mixed",
        "unverified",
      ].includes(curated.saleMechanic))
  )
    return "excluded";
  if (seasonalFcoEdition(card) !== null) {
    if (
      curated &&
      (!curated.includeInPopularity || curated.saleMechanic !== "member_select")
    )
      return "excluded";
    return "seasonal";
  }
  if (
    evidence?.isFreeDistribution ||
    ["free_reward", "pass_plus", "dual_distribution"].includes(
      evidence?.provenanceClass ?? "",
    )
  )
    return "excluded";
  if (card.objektClass === "Unit")
    return memberCount === 2 ? "unit" : "unresolved";
  if (card.onOffline === "offline") return "physical";
  if (
    curated &&
    ["member_select", "solo_select"].includes(curated.saleMechanic)
  )
    return "curated";
  if (
    evidence?.provenanceClass === "shop_paid" &&
    (evidence.eventType === "shop" || evidence.eventType === "seasonal")
  )
    return "shop";
  return "unresolved";
}
