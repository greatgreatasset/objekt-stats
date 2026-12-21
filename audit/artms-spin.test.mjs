import test from "node:test";
import assert from "node:assert/strict";
import {
  candidates,
  compare,
  omissionCheck,
  pairWindow,
  summarize,
  walletProof,
} from "./artms-spin-model.mjs";
import { fingerprint } from "./site-template.mjs";

const a = "0x" + "a".repeat(40),
  b = "0x" + "b".repeat(40),
  c = "0x" + "c".repeat(40);
const event = (tokenId, seconds) => ({
  chain: "abstract",
  blockNumber: 1000 + seconds,
  logIndex: tokenId,
  txHash: "tx" + tokenId,
  tokenId,
  timestampIso: new Date(seconds * 1000).toISOString(),
});
const spin = (id, seconds, wallet = a) => ({
  ...event(id, seconds),
  spinner: wallet,
});
const mint = (id, seconds, wallet = a) => ({
  ...event(id, seconds),
  recipient: wallet,
});
function card(member, changes = {}) {
  return {
    mid: "artms-" + member.toLowerCase(),
    artist: "artms",
    member,
    cls: "First",
    season: "Divine01",
    name: "Divine01 " + member + " 101Z",
    number: "101Z",
    image: null,
    cached: false,
    supply: null,
    ...changes,
  };
}

test("equal counts cannot substitute a different wallet or swap the senders of two inputs", () => {
  const ledger = [
    { key: "x:0", wallet: a },
    { key: "x:1", wallet: b },
    { key: "y:0", wallet: a },
  ];
  const pin = fingerprint([a, b]);
  const proof = walletProof(ledger, [...ledger].reverse(), pin);
  assert.deepEqual([proof.inputs, proof.distinct], [3, 2]);
  const other = ledger.map((r) => (r.wallet === b ? { ...r, wallet: c } : r));
  assert.throws(() => walletProof(ledger, other, pin), /membership/);
  assert.throws(() => walletProof(other, other, pin), /wallet set/);
  const swapped = [
    { key: "x:0", wallet: b },
    { key: "x:1", wallet: a },
    ledger[2],
  ];
  assert.throws(() => walletProof(ledger, swapped, pin), /membership/);
  assert.throws(
    () => walletProof(ledger, [...ledger, ledger[0]], pin),
    /Repeated/,
  );
});

test("one missing mapping removes a later input of the same token", () => {
  const cards = new Map([
    [1, card("HeeJin")],
    [2, card("Choerry")],
    [3, card("Choerry")],
  ]);
  const pairs = pairWindow(
    [spin(1, 0), spin(2, 50)],
    [mint(2, 17), mint(3, 60)],
  );
  assert.equal(candidates(pairs, cards)[0].reused, true);
  assert.equal(summarize(pairs, cards, "artms").summary[1], 2);
  assert.equal(summarize(pairs, cards, "artms", 2).summary[1], 1);
  cards.get(2).cached = true;
  assert.equal(candidates(pairs, cards)[0].cached, true);
});

test("two different output misses can match the same ordered feed and member totals", () => {
  const cards = new Map([
    [1, card("HeeJin")],
    [2, card("Choerry")],
    [3, card("HeeJin")],
    [4, card("Choerry")],
  ]);
  const inputs = [spin(1, 0), spin(3, 10, b)],
    outputs = [mint(2, 17), mint(4, 117, b)];
  for (let i = 0; i < 40; i++) {
    inputs.push(spin(5 + i, 200 + i, c));
    cards.set(5 + i, card("HeeJin", { supply: 100 }));
  }
  const pairs = pairWindow(inputs, outputs);
  const one = summarize(pairs, cards, "artms", 2),
    two = summarize(pairs, cards, "artms", 4);
  assert.equal(one.feed.length, 40);
  assert.deepEqual(one, two);
  assert.equal(compare(summarize(pairs, cards, "artms"), one).match, false);
  // Reclassification can surface a new entry even when totals still fit.
  cards.get(1).supply = 100;
  cards.get(1).cls = "Premier";
  const fewer = pairs.slice(0, -1);
  const left = summarize(fewer, cards, "artms", 2),
    right = summarize(fewer, cards, "artms", 4);
  assert.deepEqual(left.summary, right.summary);
  assert.equal(compare(left, right).feed, false);
});

test("missing metadata consumes the mint slot while an omitted log changes subsequent pairing", () => {
  const inputs = [spin(1, 0), spin(2, 88), spin(3, 133)];
  const outputs = [mint(4, 107), mint(5, 146)];
  const cards = new Map([
    [1, card("HeeJin")],
    [2, card("JinSoul")],
    [3, card("HeeJin")],
    [4, card("Choerry")],
    [5, card("Choerry")],
  ]);
  const pairs = pairWindow(inputs, outputs);
  const expected = {
    artms: summarize(pairs, cards, "artms", 4),
    triples: summarize(pairs, cards, "triples"),
  };
  assert.equal(expected.artms.summary[2], 2);
  assert.deepEqual(
    omissionCheck(inputs, outputs, pairs, cards, expected).fits,
    [],
  );
  assert.deepEqual(
    pairWindow(inputs, outputs, 90).map((p) => p.rewardMint?.tokenId),
    [undefined, 4, 5],
  );
});

test("a relay batch is sized per recipient and must be recounted after a missing log", () => {
  const inputs = [spin(1, 0), spin(2, 0, b)];
  const outputs = [mint(3, 20), mint(4, 20), mint(5, 20, b)].map((m) => ({
    ...m,
    txHash: "batch",
  }));
  const ids = (logs) =>
    pairWindow(inputs, logs).map((p) => p.rewardMint?.tokenId);
  assert.deepEqual(ids(outputs), [undefined, 5]);
  assert.deepEqual(ids(outputs.slice(1)), [4, 5]);
});
