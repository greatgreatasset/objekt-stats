// Run from the repository root. All databases are immutable or in memory.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { verify, pinned } from "./legacy-sources.mjs";
import { digest } from "./custody.mjs";
import { reconstruct } from "./artms-spin-evidence.mjs";
import {
  candidates,
  compare,
  omissionCheck,
  pairWindow,
  summarize,
} from "./artms-spin-model.mjs";

const output = process.argv[2];
if (
  !/^data\/raw\/artms-spin-[A-Za-z0-9-]+\.json$/.test(output) ||
  existsSync(output)
)
  throw Error("Pass a fresh private data/raw/artms-spin-*.json path");
const files = await verify([
  "logs",
  "projection",
  "idx",
  "spinLookup",
  "spinBase",
  "spinExport",
]);
const { spins, mints, cards, expected, proof } = reconstruct(files);
const paired = pairWindow(spins, mints);
const active = paired.filter(
  (p) => cards.get(p.spin.tokenId).artist === "artms",
);
const all = summarize(active, cards, "artms");
const baseline = compare(all, expected.artms);
assert.deepEqual(baseline, {
  summary: [0, 0, -1, 1, 0, 0, 0, 0, 0, 0],
  members: { "artms-choerry": [0, 1, 0, 0], "artms-heejin": [0, 0, -1, 0] },
  feed: true,
  match: false,
});
assert.equal(all.wallets, proof.artms.wallets);
assert(compare(summarize(paired, cards, "triples"), expected.triples).match);

// Enumerate the inferred member-to-member path, then check each possible
// fallback miss against both artists, including the entire ordered feeds.
const options = candidates(paired, cards);
const fallback = options.filter((c) => !c.cached);
const fits = [];
for (const { pair, reused } of fallback) {
  const id = pair.rewardMint.tokenId;
  const variant = summarize(paired, cards, "artms", id);
  const match = compare(variant, expected.artms).match;
  if (reused) {
    assert(
      variant.summary[1] < all.summary[1] && !match,
      "Missing input not detected",
    );
    continue;
  }
  if (!match) continue;
  assert(
    compare(summarize(paired, cards, "triples", id), expected.triples).match,
  );
  assert.equal(variant.wallets, proof.artms.wallets);
  const overlapping = spins.filter(
    (s) =>
      s.spinner === pair.spin.spinner &&
      s.blockNumber > pair.spin.blockNumber &&
      s.blockNumber < pair.rewardMint.blockNumber,
  );
  fits.push({
    input: cards.get(pair.spin.tokenId).name,
    inputBlock: pair.spin.blockNumber,
    output: cards.get(id).name,
    outputBlock: pair.rewardMint.blockNumber,
    outputToken: id,
    delaySeconds: pair.delaySeconds,
    interveningInputs: overlapping.length,
    outputBatchSize: mints.filter((m) => m.txHash === pair.rewardMint.txHash)
      .length,
  });
}
assert.deepEqual(
  [options.length, fallback.length, fallback.filter((c) => c.reused).length],
  [22, 6, 4],
);
assert.deepEqual(
  fits.map((f) => f.outputToken),
  [31257567, 31277935],
);

// Every candidate in the historical detector belongs to one address.
// Keep the other artists' inputs for those addresses to preserve ordering.
const addresses = new Set(active.map((p) => p.spin.spinner));
const inputs = spins.filter((s) => addresses.has(s.spinner)),
  outputs = mints.filter((m) => addresses.has(m.recipient));
const windowCheck = { summaryOnly: [], full: [] };
for (let sec = 0; sec <= 240; sec++) {
  const r = summarize(pairWindow(inputs, outputs, sec), cards, "artms");
  const comparison = compare(r, expected.artms);
  assert.equal(r.wallets, proof.artms.wallets);
  if (comparison.match) windowCheck.full.push(sec);
  else if (!comparison.summary.some(Boolean)) windowCheck.summaryOnly.push(sec);
  if (sec === 90) windowCheck.seconds90 = r.summary.slice(2, 7);
  if (sec === 240) assert.deepEqual(r, all);
}
assert.deepEqual(windowCheck.full, []);
assert.deepEqual(
  windowCheck.summaryOnly,
  Array.from({ length: 31 }, (_, i) => 206 + i),
);
const omissions = omissionCheck(spins, mints, paired, cards, expected);
assert.deepEqual(
  [omissions.tested, omissions.changed, omissions.fits.length],
  [1810, 983, 15],
);
const report = {
  format: "objekt-stats/artms-spin/1",
  withheld: true,
  sources: Object.fromEntries(Object.keys(files).map((k) => [k, pinned[k][1]])),
  observedInputBlocks: [89569369, 89719351],
  proof,
  recorded: expected.artms.summary,
  replayed: all.summary,
  baseline,
  singleMissingMapping: {
    memberPath: options.length,
    cached: options.length - fallback.length,
    reused: fallback.filter((c) => c.reused).length,
    fits,
  },
  windowCheck,
  omissions,
};
writeFileSync(output, JSON.stringify(report, null, 2) + "\n", {
  flag: "wx",
  mode: 0o600,
});
console.log("ARTMS input evidence", proof.artms);
console.log(
  "Compatible missing mappings",
  fits.length,
  "compatible mint omissions",
  omissions.fits.length,
);
console.log("Historical membership import withheld");
console.log(output, await digest(output));
