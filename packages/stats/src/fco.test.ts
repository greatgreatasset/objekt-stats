import { describe, expect, it } from "vitest";
import { seasonalFcoEdition, isSpinOutput } from "./fco.js";

const online = {
  objektClass: "First",
  onOffline: "online",
  collectionNo: "101Z",
};

describe("seasonal FCO boundaries", () => {
  it("classifies all 20 numbers into their exact digital editions", () => {
    for (let n = 101; n <= 120; n++) {
      const card = { ...online, collectionNo: n + (n % 2 ? "Z" : "z") };
      expect(seasonalFcoEdition(card)).toBe(n <= 108 ? 1 : n <= 116 ? 2 : 3);
      expect(isSpinOutput(card)).toBe(true);
    }
  });
  it.each([
    "100Z",
    "121Z",
    "101A",
    "101",
    "101ZZ",
    "0101Z",
    "101Z2",
    "201Z",
    "",
  ])("does not accept %s as a seasonal FCO", (collectionNo) => {
    expect(seasonalFcoEdition({ ...online, collectionNo })).toBeNull();
  });
  it("requires digital First Class and preserves eligible special and premier outputs", () => {
    expect(seasonalFcoEdition({ ...online, onOffline: "offline" })).toBeNull();
    for (const objektClass of [
      "Welcome",
      "Double",
      "Zero",
      "Unit",
      "Motion",
      "Premier",
      "Special",
    ]) {
      expect(seasonalFcoEdition({ ...online, objektClass })).toBeNull();
    }
    expect(isSpinOutput({ ...online, objektClass: "Double" })).toBe(false);
    expect(
      isSpinOutput({ ...online, objektClass: "Special", collectionNo: "201Z" }),
    ).toBe(true);
    expect(
      isSpinOutput({ ...online, objektClass: "Premier", collectionNo: "401Z" }),
    ).toBe(true);
    expect(
      isSpinOutput({
        ...online,
        objektClass: "Special",
        onOffline: "offline",
        collectionNo: "201A",
      }),
    ).toBe(false);
  });
});
