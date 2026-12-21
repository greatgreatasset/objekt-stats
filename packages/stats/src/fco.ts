export const BASE_SPIN_WINDOW_SECONDS = 90;

/** Standard seasonal digital editions use member selection even before Apollo
 * has an event. Individual tokens can still be distributed as rewards. */
export function seasonalFcoEdition(card: {
  objektClass: string;
  onOffline: string;
  collectionNo: string;
}): 1 | 2 | 3 | null {
  if (
    card.objektClass.toLowerCase() !== "first" ||
    card.onOffline.toLowerCase() !== "online" ||
    !/^1(?:0[1-9]|1[0-9]|20)z$/i.test(card.collectionNo)
  )
    return null;
  const number = Number(card.collectionNo.slice(0, 3));
  return number <= 108 ? 1 : number <= 116 ? 2 : 3;
}

/** Keep physical and digital edition slugs stable in live and offline imports. */
export function fcoRoundLabel(card: Parameters<typeof seasonalFcoEdition>[0]) {
  const digital = card.onOffline === "online";
  const number = Number.parseInt(card.collectionNo, 10);
  const edition = digital
    ? seasonalFcoEdition(card)
    : number >= 101 && number <= 120
      ? number <= 108
        ? 1
        : number <= 116
          ? 2
          : 3
      : null;
  if (!edition)
    return {
      editionKey: card.collectionNo.toLowerCase(),
      editionLabel: card.collectionNo,
    };
  const [ordinal, range] = {
    1: ["1st", "101–108"],
    2: ["2nd", "109–116"],
    3: ["3rd", "117–120"],
  }[edition];
  return {
    editionKey: `fco-ed${edition}-${digital ? "digital" : "physical"}`,
    editionLabel: `${ordinal} Edition FCO (${range}${digital ? "Z" : "A"})`,
  };
}

export function isSpinOutput(card: Parameters<typeof seasonalFcoEdition>[0]) {
  return (
    card.onOffline === "online" &&
    (seasonalFcoEdition(card) !== null ||
      card.objektClass === "Special" ||
      card.objektClass === "Premier")
  );
}
