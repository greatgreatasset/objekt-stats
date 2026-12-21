import test from "node:test";
import assert from "node:assert/strict";
import { parseRun, checkPages, lookupPlan } from "./spin-log.mjs";

// Small fabricated stdout. Tests run without private logs or databases.
const text = [
  "Syncing paired Abstract spin outcomes: blocks 1,000 → 1,100 (100 blocks)...",
  ...[1001, 1010, 1020, 1030, 1040, 1100, 1400].map(
    (height, i) =>
      `fetched through block ${height} | spins=${i < 2 ? 1 : 2} mints=${i === 6 ? 2 : 1}`,
  ),
  "Paired 2 spin events.",
  "Metadata cache hits: 1/3 (2 to fetch from COSMO v3)...",
  "=== TRIPLES PAIRED SPINS === total=1 blank=0 (0%) fco=1 (100%) sco=0 premier=0 other=0 spinners=1",
  "=== ARTMS PAIRED SPINS === total=1 blank=1 (100%) fco=0 (0%) sco=0 premier=0 other=0 spinners=1",
  "✓ Wrote local/sync-spins.sql",
].join("\r\n");
const events = (...blocks) => blocks.map((blockNumber) => ({ blockNumber }));

test("Spin log distinguishes the input cutoff from the mint tail", () => {
  const run = parseRun(text);
  assert.deepEqual([run.first, run.last, run.tail], [1000, 1100, 1400]);
  checkPages(run, events(1000, 1020), events(1001, 1400));
  assert.throws(
    () => checkPages(run, events(1000, 1101), events(1001, 1400)),
    /outside/,
  );
  assert.throws(
    () => checkPages(run, events(1000, 1020), events(1001)),
    /1400/,
  );
  assert.throws(
    () => checkPages(run, events(1000, 1020), events(1002, 1400)),
    /1001/,
  );
});

test("a failed, truncated or concatenated run cannot establish the historical totals", () => {
  assert.throws(() => parseRun("fetch failed"));
  assert.throws(() => parseRun(text.split("✓")[0]), /Incomplete/);
  assert.throws(() => parseRun(text + "\n" + text), /ambiguous/);
  assert.throws(() => parseRun(text.replace("1/3", "2/3")));
  assert.throws(() => parseRun(text.replace("Paired 2", "Paired 3")));
});

test("cache totals count distinct lookup targets before individual results", () => {
  const pairs = [
    { spin: { tokenId: 11 }, rewardMint: { tokenId: 12 } },
    { spin: { tokenId: 12 }, rewardMint: { tokenId: 13 } },
  ];
  const cards = new Map([
    [11, { cached: true }],
    [12, { cached: false }],
    [13, { cached: false }],
  ]);
  const plan = lookupPlan(pairs, cards);
  assert.deepEqual(plan.counts, parseRun(text).cache);
  assert.deepEqual(plan.uncached, [12, 13]);
  cards.get(13).cached = true;
  assert.notDeepEqual(lookupPlan(pairs, cards).counts, plan.counts);
});
