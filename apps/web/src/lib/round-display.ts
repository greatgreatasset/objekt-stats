export function isSoloDrop(round: {
  participatingMembers: number;
  saleMechanic: string;
  slug: string;
}) {
  return (
    round.participatingMembers === 1 &&
    (round.saleMechanic === "solo_select" || round.slug.includes("-solo-"))
  );
}
