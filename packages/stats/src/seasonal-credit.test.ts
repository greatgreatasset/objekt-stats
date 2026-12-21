import { describe, expect, it } from "vitest";
import { seasonalCredit } from "./seasonal-credit.js";

const card = {
  artistId: "triples",
  season: "Divine02",
  objektClass: "Double",
  collectionNo: "311Z",
  onOffline: "online",
};
const shop = {
  provenanceClass: "shop_paid",
  isFreeDistribution: false,
  eventType: "shop",
} as const;

describe("seasonal cutoff credits", () => {
  it("keeps an unverified distribution outside the cutoff and honors the exact shop channel", () => {
    expect(seasonalCredit(card, 1, false)).toBe("unresolved");
    expect(seasonalCredit(card, 1, false, shop)).toBe("shop");
    expect(
      seasonalCredit(
        { ...card, objektClass: "Motion", collectionNo: "503Z" },
        1,
        false,
        { ...shop, eventType: "seasonal" },
      ),
    ).toBe("shop");
    expect(seasonalCredit(card, 1, false, { ...shop, eventType: null })).toBe(
      "unresolved",
    );
  });
  it.each(["free_reward", "pass_plus", "dual_distribution"] as const)(
    "rejects %s despite a shop event",
    (provenanceClass) => {
      expect(seasonalCredit(card, 1, false, { ...shop, provenanceClass })).toBe(
        "excluded",
      );
    },
  );
  it("keeps all 20 seasonal FCOs except paired outputs and curated exceptions", () => {
    for (let n = 101; n <= 120; n++) {
      const first = { ...card, objektClass: "First", collectionNo: n + "Z" };
      expect(seasonalCredit(first, 1, false)).toBe("seasonal");
      expect(seasonalCredit(first, 1, true, shop)).toBe("excluded");
      expect(
        seasonalCredit(first, 1, false, shop, {
          saleMechanic: "random_pack",
          unitPriceUsd: 2.5,
          includeInPopularity: false,
        }),
      ).toBe("excluded");
    }
  });
  it("distinguishes scans, paired Units, leaderboard gifts and grid rewards", () => {
    expect(
      seasonalCredit(
        { ...card, onOffline: "offline", collectionNo: "301A" },
        1,
        false,
      ),
    ).toBe("physical");
    const unit = { ...card, objektClass: "Unit", collectionNo: "601Z" };
    expect(seasonalCredit(unit, 2, false)).toBe("unit");
    expect(seasonalCredit(unit, 1, false)).toBe("unresolved");
    expect(
      seasonalCredit({ ...unit, collectionNo: "602Z" }, 2, false, shop),
    ).toBe("excluded");
    const grid = { ...card, objektClass: "Special", collectionNo: "201Z" };
    expect(seasonalCredit(grid, 1, false)).toBe("grid");
    expect(seasonalCredit(grid, 1, true)).toBe("excluded");
    expect(seasonalCredit({ ...grid, collectionNo: "250Z" }, 1, false)).toBe(
      "excluded",
    );
  });
});
