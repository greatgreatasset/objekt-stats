import test from "node:test";
import assert from "node:assert/strict";
import {
  assignments,
  custody,
  lookupRoles,
  sequence,
  stability,
} from "./spin-candidate-model.mjs";

function event(tokenId, at, kind = "spin", wallet = "one") {
  return {
    tokenId,
    chain: "abstract",
    blockNumber: 1000 + at,
    logIndex: tokenId,
    txHash: "tx" + tokenId,
    timestampIso: new Date(at * 1000).toISOString(),
    ...(kind === "spin" ? { spinner: wallet } : { recipient: wallet }),
  };
}

test("fallback screening keeps later inputs out of output-only trials without needing member names", () => {
  const cards = new Map(
    [1, 2, 3, 4, 5].map((id) => [
      id,
      { artist: id === 4 ? "triples" : id === 5 ? "idntt" : "artms" },
    ]),
  );
  const pairs = [
    { spin: { tokenId: 1 }, rewardMint: { tokenId: 2 } },
    { spin: { tokenId: 2 }, rewardMint: { tokenId: 3 } },
    { spin: { tokenId: 5 }, rewardMint: { tokenId: 4 } },
  ];
  assert.deepEqual(
    lookupRoles(pairs, cards, [5, 2, 3, 4, 1]).map((r) => r.role),
    ["unobserved", "input", "output", "unobserved", "input"],
  );
});

test("an earlier reward can be a new input, and a relay mint to another wallet is independent", () => {
  const spins = [event(1, 0), event(3, 44), event(2, 86), event(10, 344)];
  const candidate = event(5, 103, "mint");
  const mints = [
    event(2, 26, "mint"),
    event(4, 66, "mint"),
    candidate,
    { ...event(6, 103, "mint", "two"), txHash: candidate.txHash },
  ];
  const cards = new Map(
    [...spins, ...mints].map((e) => [
      e.tokenId,
      { artist: "artms", cls: "First", number: "111Z" },
    ]),
  );
  const local = sequence({ spins, mints, cards }, candidate);
  assert.equal(local.length, 6);
  assert.deepEqual(assignments(local, 90), [
    { inputs: [1, 3, 2], delays: [26, 22, 17], unpaired: [] },
  ]);
  assert.deepEqual(assignments(local, 240, false), assignments(local, 90));
  mints.at(-1).recipient = "one";
  assert.throws(
    () => sequence({ spins, mints, cards }, candidate),
    /eligible mint/,
  );
});

test("the overlapping sequence has three ordered explanations, including a different short-window pairing", () => {
  const rows = [
    event(1, 0),
    event(2, 88),
    event(4, 107, "mint"),
    event(3, 133),
    event(5, 146, "mint"),
  ];
  assert.deepEqual(
    assignments(rows, 240).map((r) => r.delays),
    [
      [107, 58],
      [107, 13],
      [19, 13],
    ],
  );
  assert.equal(assignments(rows, 240, false).length, 4);
  assert.deepEqual(assignments(rows, 90), [
    { inputs: [2, 3], delays: [19, 13], unpaired: [1] },
  ]);
  assert.equal(
    assignments(rows, 240).filter((r) => r.unpaired.includes(3)).length,
    1,
  );
});

test("pairing observes strict position order, the inclusive time limit and single use", () => {
  assert.equal(
    assignments([event(1, 0), event(2, 240, "mint")], 240).length,
    1,
  );
  assert.equal(
    assignments([event(1, 0), event(2, 241, "mint")], 240).length,
    0,
  );
  assert.equal(assignments([event(1, 0, "mint"), event(2, 0)], 240).length, 0);
  assert.equal(
    assignments([event(1, 0), event(2, 1, "mint"), event(3, 2, "mint")], 240)
      .length,
    0,
  );
  assert.throws(
    () => assignments([event(2, 0), event(1, 0, "mint")], 90),
    /order/,
  );
  assert.throws(() =>
    assignments([event(1, 0), event(2, 10, "mint", "two")], 90),
  );
});

test("custody rejects broken sender chains, duplicate mints and cross-chain merges", () => {
  const start = {
    tokenId: 1,
    source: "abstract",
    blockNumber: 1,
    logIndex: 1,
    sender: "0x" + "0".repeat(40),
    recipient: "a",
    kind: "mint",
  };
  const end = {
    ...start,
    logIndex: 2,
    kind: "spin",
    sender: "a",
    recipient: "pool",
  };
  assert.equal(custody([start, end], "abstract", "pool"), "pool");
  assert.throws(
    () => custody([start, { ...end, sender: "b" }], "abstract", "pool"),
    /Custody break/,
  );
  assert.throws(
    () => custody([start, { ...end, kind: "mint" }], "abstract", "pool"),
    /position/,
  );
  assert.throws(() =>
    custody([start, { ...end, source: "base" }], "abstract", "pool"),
  );
});

test("comparison windows exclude both study wallets and separate agreement from missing links", () => {
  const rows = [
    [1, 1],
    [2, 3],
    [null, 4],
    [null, null],
    [5, null],
    [6, 6],
    [7, 7],
  ].map(([input90, input240], i) => ({
    wallet_id: i,
    at: 10 + i,
    input90,
    input240,
  }));
  assert.deepEqual(stability(rows, new Set([0, 5]), 10, 16), {
    wallets: 4,
    mints: 4,
    same: 0,
    different: 1,
    longOnly: 1,
    shortOnly: 1,
    neither: 1,
  });
});
