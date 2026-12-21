// Sensitivity checks for the two short historical sequences only.
// Do not use them to change classifications in the Worker or the exporter.
import assert from "node:assert/strict";
import { isSpinOutput } from "@objekt-stats/stats";

const seconds = (e) => Date.parse(e.timestampIso) / 1000;
const order = (a, b) =>
  a.blockNumber - b.blockNumber || a.logIndex - b.logIndex;

// Collect the entire local sequence, including inputs that later expired.
// At a gap > 240s no legal edge connects either side of that gap.
export function sequence({ spins, mints, cards }, candidate) {
  const wallet = candidate.recipient;
  const received = mints.filter((e) => e.recipient === wallet);
  const counts = new Map();
  for (const e of received)
    counts.set(e.txHash, (counts.get(e.txHash) ?? 0) + 1);
  const eligible = received.filter((e) => {
    const c = cards.get(e.tokenId);
    return (
      counts.get(e.txHash) === 1 &&
      isSpinOutput({
        objektClass: c.cls,
        collectionNo: c.number,
        onOffline: c.number.endsWith("Z") ? "online" : "offline",
      })
    );
  });
  const rows = [...spins.filter((e) => e.spinner === wallet), ...eligible]
    .filter(
      (e) => e.chain === "abstract" && cards.get(e.tokenId).artist === "artms",
    )
    .sort(order);
  const index = rows.indexOf(candidate);
  assert(index >= 0, "Missing eligible mint");
  let start = index,
    end = index;
  while (start > 0 && seconds(rows[start]) - seconds(rows[start - 1]) <= 240)
    start--;
  while (
    end + 1 < rows.length &&
    seconds(rows[end + 1]) - seconds(rows[end]) <= 240
  )
    end++;
  return rows.slice(start, end + 1);
}

// Enumerate every way to account for all observed eligible mints,
// conditional on each being a reward. Each sacrifice can be used once.
// This deliberately leaves the choice of blank inputs open.
export function assignments(events, window, ordered = true) {
  const inputs = events.filter((e) => e.spinner),
    outputs = events.filter((e) => e.recipient);
  assert(inputs.length <= 8 && outputs.length <= 8, "Unexpected sequence size");
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    assert(Number.isSafeInteger(seconds(e)) && e.chain === "abstract");
    assert(Boolean(e.spinner) !== Boolean(e.recipient));
    assert.equal(
      e.spinner ?? e.recipient,
      events[0].spinner ?? events[0].recipient,
    );
    if (i)
      assert(
        order(events[i - 1], e) < 0 && seconds(events[i - 1]) <= seconds(e),
        "Bad log order",
      );
  }
  const results = [];
  function place(used) {
    const out = outputs[used.length];
    if (!out) {
      results.push({
        inputs: used.map((i) => inputs[i].tokenId),
        delays: used.map((i, k) => seconds(outputs[k]) - seconds(inputs[i])),
        unpaired: inputs
          .filter((_, i) => !used.includes(i))
          .map((e) => e.tokenId),
      });
      return;
    }
    inputs.forEach((e, i) => {
      if (
        order(e, out) >= 0 ||
        seconds(out) - seconds(e) > window ||
        used.includes(i)
      )
        return;
      if (ordered && used.length && i < used.at(-1)) return;
      place([...used, i]);
    });
  }
  place([]);
  return results;
}

// Do not merge re-mints across chains. Follow every transfer of each
// position, checking the expected sender even on a later Spin.
export function custody(events, source, spinAddress) {
  const zero = "0x" + "0".repeat(40);
  assert(events.length && events[0].kind === "mint", "No opening mint");
  let owner = zero;
  for (const [i, e] of events.entries()) {
    assert.equal(e.source, source);
    assert.equal(e.tokenId, events[0].tokenId);
    if (i)
      assert(
        order(events[i - 1], e) < 0 && e.kind !== "mint",
        "Bad position order",
      );
    assert.equal(e.sender, owner, "Custody break");
    if (e.kind === "spin") assert.equal(e.recipient, spinAddress);
    owner = e.recipient;
  }
  return owner;
}

// Check matching stability outside the export and exclude both wallets.
// Agreement measures sensitivity to the window, not reward correctness.
export function stability(rows, excluded, lo, hi) {
  const counts = {
    neither: 0,
    shortOnly: 0,
    longOnly: 0,
    same: 0,
    different: 0,
  };
  const wallets = new Set();
  for (const row of rows) {
    if (row.at < lo || row.at >= hi || excluded.has(row.wallet_id)) continue;
    wallets.add(row.wallet_id);
    if (row.input90 === null)
      counts[row.input240 === null ? "neither" : "longOnly"]++;
    else if (row.input240 === null) counts.shortOnly++;
    else counts[row.input90 === row.input240 ? "same" : "different"]++;
  }
  return {
    wallets: wallets.size,
    mints: Object.values(counts).reduce((n, c) => n + c, 0),
    ...counts,
  };
}

// Under fixed pairings a missing input can only lower the input count.
// Losing a mapped same-artist output can only move it to the blank bucket.
// Classify all requested IDs without conditioning on a member name.
export function lookupRoles(pairs, cards, requested) {
  const inputs = new Set(),
    outputs = new Set();
  for (const { spin, rewardMint } of pairs) {
    const artist = cards.get(spin.tokenId).artist;
    if (artist !== "artms" && artist !== "triples") continue;
    inputs.add(spin.tokenId);
    if (rewardMint && cards.get(rewardMint.tokenId).artist === artist)
      outputs.add(rewardMint.tokenId);
  }
  return requested.map((token) => ({
    token,
    role: inputs.has(token)
      ? "input"
      : outputs.has(token)
        ? "output"
        : "unobserved",
    artist: cards.get(token).artist,
  }));
}
