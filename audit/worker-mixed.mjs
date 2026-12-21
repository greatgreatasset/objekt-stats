// Run after npm run build. Only use generated inputs on fresh local stores.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { digest } from "./custody.mjs";
import { fingerprint } from "./site-template.mjs";
import { sandbox } from "./worker-local.mjs";
import { duration, generate } from "./mixed-fixture.mjs";
import { clear, recovery, replay } from "./mixed-play.mjs";
import { check } from "./mixed-check.mjs";

const output = process.argv[2];
if (
  !/^data\/raw\/mixed-load-[a-zA-Z0-9-]+\.json$/.test(output) ||
  existsSync(output)
)
  throw Error("Pass a fresh private mixed-load-*.json");

const fixture = generate();
const report = {
  format: "objekt-stats/mixed-load/3",
  synthetic: true,
  inputs: fingerprint([
    fixture.frames,
    [...fixture.tokens],
    [...fixture.bodies],
  ]),
  trials: [],
};

function summarize(trial) {
  const { timeline: t, scenario } = trial;
  const max = (fn) => Math.max(...t.map(fn));
  const atEnd = t.find((r) => r.minute === duration);
  const caughtUp = (predicate) => recovery(t, scenario, predicate);
  const peak = {};
  for (const field of [
    "mintsDue",
    "spinsDue",
    "rewardsDue",
    "blanksDue",
    "tradesDue",
    "revealsDue",
    "pollsDue",
    "gravityLag",
    "oldestPollMinutes",
    "captureLag",
    "dirty",
  ])
    peak[field] = max((r) => r[field]);
  peak.tradeAgeSeconds = max((r) => r.trade.age);
  peak.metadata = max((r) => r.reads.mint + r.reads.spin + r.reads.trade);
  peak.bodies = max((r) => r.reads.bodies);
  peak.pollUpdates = max((r) => r.publishedPolls);
  const metadata = (r) =>
    r.reads.mint && r.reads.spin && r.reads.trade && r.reads.bodies;
  const simultaneous = t.filter(metadata).length;
  assert(
    simultaneous > 80 &&
      peak.metadata === 415 &&
      peak.bodies === 15 &&
      peak.pollUpdates === 4,
  );
  const p95ms = t.map((r) => r.ms).sort((a, b) => a - b)[
    Math.ceil(t.length * 0.95) - 1
  ];
  return {
    calls: t.length,
    simultaneous,
    partial: t.filter((r) => r.partial).length,
    p95ms,
    stationary: t.length - atEnd.call,
    peak,
    primaryClear: caughtUp(
      (r) =>
        !r.partial &&
        !r.captureLag &&
        !r.mintsDue &&
        !r.spinsDue &&
        !r.rewardsDue &&
        !r.blanksDue,
    ),
    gravityClear: caughtUp(
      (r) => !r.gravityLag && !r.revealsDue && !r.pollsDue && !r.dirty,
    ),
    tradesClear: caughtUp((r) => !r.tradesDue),
    allClear: caughtUp(clear),
  };
}

let baseline;
await sandbox(async (local) => {
  for (const scenario of ["clean", "restart", "fast"]) {
    const trial = await replay(local, fixture, scenario, (db, trial) => {
      const { supply, notable, ...facts } = check(db, fixture);
      baseline ??= supply;
      report.control ??= facts;
      assert.deepEqual(
        facts,
        report.control,
        "Mixed results changed across schedules",
      );
      trial.changedSupply = supply.filter((n, i) => n !== baseline[i]).length;
      trial.supplyHash = fingerprint(supply);
      trial.notable = notable;
      trial.digest = fingerprint(facts.hashes);
    });
    trial.summary = summarize(trial);
    console.log(scenario, trial.summary, trial.digest, trial.changedSupply, trial.notable);
    if (scenario === "restart") {
      // The v2 replay left retried transfers waiting for 96 minutes
      // past closure and polls for 60 minutes. Bound both while the
      // same arrival stream still drains on time.
      assert(trial.summary.peak.tradeAgeSeconds <= 30 * 60);
      assert(trial.summary.peak.oldestPollMinutes <= 20);
      assert(trial.summary.gravityClear.call <= 107);
      assert(trial.summary.allClear.call <= 142);
      assert.equal(trial.summary.stationary, 2);
    }
    report.trials.push(trial);
  }
});
report.spinnerDiscrepancies = report.control.primary.spinnerCounts.filter(
  (r) => r.distinct !== r.stored,
);
assert.deepEqual(report.spinnerDiscrepancies, []);
writeFileSync(output, JSON.stringify(report, null, 2) + "\n", {
  flag: "wx",
  mode: 0o600,
});
console.log(output, await digest(output));
