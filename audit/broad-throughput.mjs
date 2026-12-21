// Restore the bounded queue checkpoint onto a fresh copy of each complete
// wallet population. Never append an extension to the historical source.
import assert from "node:assert/strict";
import { writeFileSync, existsSync } from "node:fs";
import { versions, oracle } from "./broad-oracle.mjs";
import { sandbox, upgradeFrozenSeed } from "./worker-local.mjs";
import { replay, schedules, timeline } from "./worker-throughput.mjs";
import { seedCursor, anchor } from "./worker-handoff.mjs";
import { frozenReview, prime } from "./seasonal-evidence.mjs";
import { digest } from "./custody.mjs";

const [mode, out] = process.argv.slice(2);
if (
  !Object.hasOwn(versions, mode) ||
  !out?.endsWith(".json") ||
  existsSync(out)
)
  throw Error("Pass before|reviewed NEW.json");
const cards = mode === "reviewed" ? await frozenReview() : null;
const historical = await oracle(mode);
const report = {
  format: "objekt-stats/broad-replay/1",
  status: "incomplete",
  mode,
  source: versions[mode].hash,
  trials: [],
};

await sandbox(async ({ run, snapshots }) => {
  snapshots.set("origin", versions[mode]);
  async function initialize(ctx) {
    await upgradeFrozenSeed(ctx.db);
    await seedCursor(ctx.db);
    await anchor(ctx);
    if (cards) await prime(ctx.db, cards);
  }
  let control;
  for (const scenario of mode === "before"
    ? ["normal"]
    : Object.keys(schedules)) {
    const trial = await replay(
      run,
      "origin",
      scenario,
      cards,
      historical,
      initialize,
    );
    assert.equal(
      trial.summary.digest,
      mode === "before"
        ? "9d306c5698208b087ef781ec407b9b5ee402b794967d7f2ec27bd163d5cb4c19"
        : "b43cf343bfbb09a0fe00015d00bc469cb2c6dd864a405014f1c2c6fbcdb4f817",
      "Primary results changed from the frozen baseline",
    );
    control ??= trial;
    assert.deepEqual(trial.result, control.result, "Schedules diverged");
    const differentSupply = trial.supply.filter(
      (n, i) => control.supply[i] !== n,
    ).length;
    const maxMs = Math.max(...timeline.map((r) => r.ms));
    console.log({ scenario, differentSupply, maxMs });
    report.trials.push({
      scenario,
      differentSupply,
      maxMs,
      ...trial.summary,
      timeline: [...timeline],
    });
  }
});
writeFileSync(out, JSON.stringify(report, null, 2) + "\n", {
  mode: 0o600,
  flag: "wx",
});
console.log("Report SHA-256", await digest(out));
