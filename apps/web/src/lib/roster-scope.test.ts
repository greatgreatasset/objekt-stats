import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  expectedFullRosterSize,
  filterRoundsByRosterScope,
  fullRosterLabel,
  isFullRosterRound,
} from "./roster-scope";

describe("roster-scope", () => {
  it("resolves expected roster sizes and labels for tripleS and ARTMS", () => {
    assert.equal(expectedFullRosterSize("triples"), 24);
    assert.equal(fullRosterLabel("triples"), "OT24");
    assert.equal(expectedFullRosterSize("artms"), 5);
    assert.equal(fullRosterLabel("artms"), "OT5");
  });

  it("excludes partial-roster sub-unit rounds in full mode for tripleS", () => {
    const rounds = [
      { slug: "r1", participatingMembers: 24 },
      { slug: "r2", participatingMembers: 10 },
      { slug: "r3", participatingMembers: 2 },
      { slug: "r4", participatingMembers: 24 },
      { slug: "r5", participatingMembers: 8 },
    ];
    assert.deepEqual(
      filterRoundsByRosterScope(rounds, "triples", "full").map((r) => r.slug),
      ["r1", "r4"],
    );
    assert.deepEqual(
      filterRoundsByRosterScope(rounds, "triples", "all").map((r) => r.slug),
      ["r1", "r2", "r3", "r4", "r5"],
    );
  });

  it("falls back to all rounds if fewer than 2 full-roster rounds exist", () => {
    const rounds = [
      { slug: "r1", participatingMembers: 10 },
      { slug: "r2", participatingMembers: 10 },
      { slug: "r3", participatingMembers: 24 },
    ];
    assert.deepEqual(
      filterRoundsByRosterScope(rounds, "triples", "full").map((r) => r.slug),
      ["r1", "r2", "r3"],
    );
  });

  it("identifies full-roster ARTMS rounds (5 members) vs partial (2/4)", () => {
    assert.equal(isFullRosterRound(5, "artms"), true);
    assert.equal(isFullRosterRound(4, "artms"), false);
    assert.equal(isFullRosterRound(2, "artms"), false);
  });
});
