// Original npm stdout versus the sealed Abstract ledger. No network calls
// and no import of wallet membership. Only digest-pinned inputs are used.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { reconstruct } from "./artms-spin-evidence.mjs";
import { compare, pairWindow, summarize } from "./artms-spin-model.mjs";
import { digest } from "./custody.mjs";
import { pinned, verify } from "./legacy-sources.mjs";

const number = (s) => Number(s.replaceAll(",", ""));

export function parseRun(text) {
  const lines = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const one = (pattern) => {
    const found = lines.map((s) => s.match(pattern)).filter(Boolean);
    assert.equal(found.length, 1, "Missing or ambiguous run record");
    return found[0].slice(1).map(number);
  };
  const [first, last, span] = one(
    /^Syncing paired Abstract spin outcomes: blocks ([\d,]+) → ([\d,]+) \(([\d,]+) blocks\)\.\.\.$/,
  );
  const [paired] = one(/^Paired ([\d,]+) spin events\.$/);
  const [hits, needed, fetches] = one(
    /^Metadata cache hits: ([\d,]+)\/([\d,]+) \(([\d,]+) to fetch from COSMO v3\)\.\.\.$/,
  );
  assert.equal(last - first, span);
  assert.equal(hits + fetches, needed);
  const checkpoints = lines
    .filter((s) => s.startsWith("fetched through block"))
    .map((line) => {
      const m = line.match(
        /^fetched through block ([\d,]+) \| spins=([\d,]+) mints=([\d,]+)$/,
      );
      assert(m, "Malformed checkpoint");
      const [block, spins, mints] = m.slice(1).map(number);
      return { block, spins, mints };
    });
  assert.equal(checkpoints.length, 7);
  const tail = checkpoints.at(-1).block;
  assert.equal(tail, last + 300);
  assert.equal(checkpoints.at(-1).spins, paired);
  const summaries = {};
  for (const artist of ["triples", "artms"]) {
    const matches = lines.filter((l) =>
      l.startsWith("=== " + artist.toUpperCase() + " PAIRED SPINS ==="),
    );
    assert.equal(matches.length, 1, "Missing or ambiguous artist summary");
    const stats = matches[0].match(
      /^=== (?:TRIPLES|ARTMS) PAIRED SPINS === total=([\d,]+) blank=([\d,]+) \([\d.]+%\) fco=([\d,]+) \([\d.]+%\) sco=(\d+) premier=(\d+) other=(\d+) spinners=([\d,]+)$/,
    );
    assert(stats, "Missing artist summary");
    summaries[artist] = stats.slice(1).map(number);
  }
  assert(
    lines.at(-1).startsWith("✓ Wrote ") &&
      lines.at(-1).endsWith("sync-spins.sql"),
    "Incomplete run",
  );
  return {
    first,
    last,
    tail,
    paired,
    checkpoints,
    cache: { hits, needed, fetches },
    summaries,
  };
}

export function checkPages(run, spins, mints) {
  for (const [events, end] of [
    [spins, run.last],
    [mints, run.tail],
  ])
    assert(
      events.every((r) => r.blockNumber >= run.first && r.blockNumber <= end),
      "Event outside logged range",
    );
  let prior = run.first - 1;
  for (const row of run.checkpoints) {
    assert(row.block > prior && row.block <= run.tail, "Checkpoint order");
    const count = (rows) =>
      rows.filter((r) => r.blockNumber <= row.block).length;
    assert.deepEqual(
      [count(spins), count(mints)],
      [row.spins, row.mints],
      "Transfer totals at " + row.block,
    );
    prior = row.block;
  }
  assert.equal(run.paired, spins.length);
  assert.equal(run.checkpoints.at(-1).mints, mints.length);
}

// The exporter builds this list before any fallible metadata fetch.
// Count repeated tokens once, even if a reward becomes a later input.
export function lookupPlan(pairs, cards) {
  const needed = new Set();
  for (const { spin, rewardMint } of pairs) {
    needed.add(spin.tokenId);
    if (rewardMint) needed.add(rewardMint.tokenId);
  }
  const uncached = [...needed].filter((id) => !cards.get(id).cached);
  return {
    uncached,
    counts: {
      needed: needed.size,
      hits: needed.size - uncached.length,
      fetches: uncached.length,
    },
  };
}

async function main(output) {
  if (
    !/^data\/raw\/artms-log-[A-Za-z0-9-]+\.json$/.test(output) ||
    existsSync(output)
  )
    throw Error("Pass a fresh private data/raw/artms-log-*.json path");
  const files = await verify([
    "spinLog",
    "spinReview",
    "spinExport",
    "logs",
    "projection",
    "idx",
    "spinLookup",
    "spinBase",
  ]);
  const previous = JSON.parse(readFileSync(files.spinReview, "utf8"));
  const run = parseRun(readFileSync(files.spinLog, "utf8"));
  const { spins, mints, cards, expected, proof } = reconstruct(files, run);
  checkPages(run, spins, mints);
  assert.deepEqual(proof, previous.proof, "Changed input membership");
  for (const artist of ["artms", "triples"])
    assert.deepEqual(
      run.summaries[artist],
      expected[artist].summary.slice(1, 8),
    );
  const pairs = pairWindow(spins, mints);
  assert.equal(pairs.length, run.paired);
  const { uncached, counts } = lookupPlan(pairs, cards);
  assert.deepEqual(counts, run.cache);
  assert.deepEqual(
    compare(summarize(pairs, cards, "artms"), expected.artms),
    previous.baseline,
  );
  const possible = [];
  for (const { outputToken } of previous.singleMissingMapping.fits) {
    assert(uncached.includes(outputToken), "Expected an uncached output");
    for (const artist of ["artms", "triples"]) {
      const result = summarize(pairs, cards, artist, outputToken);
      assert(compare(result, expected[artist]).match);
      assert.equal(result.wallets, proof[artist].wallets);
    }
    possible.push(outputToken);
  }
  // Each of the old single-log models must also reproduce the cumulative
  // page counts. An omission with an offsetting change is a different model.
  const rejectedAt = {};
  for (const id of previous.omissions.fits) {
    const removed = mints.filter((m) => m.tokenId === id);
    assert.equal(removed.length, 1);
    const firstMismatch = run.checkpoints.find(
      (c) => c.block >= removed[0].blockNumber,
    );
    assert(firstMismatch);
    assert.equal(
      mints.filter(
        (m) => m !== removed[0] && m.blockNumber <= firstMismatch.block,
      ).length,
      firstMismatch.mints - 1,
    );
    rejectedAt[firstMismatch.block] =
      (rejectedAt[firstMismatch.block] ?? 0) + 1;
  }
  const control90 = lookupPlan(pairWindow(spins, mints, 90), cards).counts;
  assert.notDeepEqual(control90, run.cache);
  const report = {
    format: "objekt-stats/artms-log/1",
    withheld: true,
    sources: Object.fromEntries(
      Object.keys(files).map((k) => [k, pinned[k][1]]),
    ),
    run,
    control90,
    proof,
    possible,
    rejectedAt,
  };
  writeFileSync(output, JSON.stringify(report, null, 2) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  console.log({
    counts,
    control90,
    rejectedAt,
    possible: possible.length,
    withheld: report.withheld,
  });
  console.log(output, await digest(output));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main(process.argv[2]);
