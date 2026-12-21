// Same bounded extension and matched controls as worker-trades.mjs. Observe
// every scheduled call, including those with no eligible trade work.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { inspect, verify } from "./legacy-sources.mjs";
import { digest } from "./custody.mjs";
import { fingerprint } from "./site-template.mjs";
import { extension } from "./trade-extension.mjs";
import {
  expectedMembers,
  verifyAggregates,
  verifyMembers,
} from "./trade-compare.mjs";
import {
  assertBoundary,
  cursorSQL,
  openSQL,
  queueDigest,
  queueRow,
} from "./trade-proof.mjs";
import {
  byHeight,
  checkpoint,
  fault,
  headers,
  meta,
  rpc,
  state,
} from "./worker-handoff.mjs";
import { migrate, sandbox } from "./worker-local.mjs";
import { observe, sessionsFor } from "./trade-backlog.mjs";

const output = process.argv[2];
if (
  !/^data\/raw\/trade-load-[a-zA-Z0-9-]+\.json$/.test(output) ||
  existsSync(output)
)
  throw Error("Pass a fresh private trade-load-*.json");
const f = await verify([
  "stage",
  "comparison",
  "projection",
  "fixture",
  "tradeSeed",
  "membership",
  "tradeEnd",
  "matchedDrill",
]);
const reference = JSON.parse(readFileSync(f.matchedDrill, "utf8"));
const control = reference.scenarios.find((s) => s.name === "minute");
const x = inspect(
  { stage: f.stage, src: f.comparison, projection: f.projection },
  (db) => extension(db, f.fixture),
);
for (const [id, m] of x.meta) meta.set(id, m);
const sessions = sessionsFor(x.all);
const model = expectedMembers(f, x);
assert.deepEqual(model.summary, reference.membership);
const report = {
  format: "objekt-stats/trade-load/3",
  seed: reference.seed,
  control: await digest(f.matchedDrill),
  trials: [],
};

// Hold one ID on the first large pair while other closed sessions continue.
const large = sessions
  .filter((s) => s.legs.length === 101 && s.first === x.first.time - 3984)
  .sort((a, b) => queueRow(a.legs[0])[7].localeCompare(queueRow(b.legs[0])[7]));
assert.equal(large.length, 6);
const withheld = large[0].legs[0].token;
assert.equal(x.all.filter((l) => l.token === withheld).length, 1);
let requests, misses;
function service(req) {
  if (req.url.includes("/nft-metadata/")) {
    requests++;
    if (fault.hold?.has(Number(req.url.split("/").at(-1)))) misses++;
  }
  return rpc(req);
}
async function progress(db) {
  return fingerprint([
    await db.prepare(cursorSQL).first(),
    queueDigest(await db.prepare(openSQL).raw()),
    await db
      .prepare("SELECT * FROM trade_token_evidence ORDER BY token_id")
      .raw(),
  ]);
}

let baselineSupply;
async function play({ db, tick }, trial, stop) {
  await migrate(db);
  const { speed, interrupted, timeline } = trial;
  if (timeline.length) assert.equal(await progress(db), trial.saved);
  else
    assertBoundary(
      await db.prepare(cursorSQL).first(),
      x.first,
      await db.prepare(openSQL).raw(),
      x.previous,
    );
  const spinCount = () =>
    db.prepare("SELECT count(*) n FROM processed_live_spins").first("n");
  let previousSpins = await spinCount(),
    previousMints = (await state(db)).resolved;
  let primaryCalls;
  try {
    for (let call = timeline.length + 1; call <= 160; call++) {
      const minute = Math.min(80, call * speed);
      const at = x.first.time + minute * 60;
      const head = headers.findLast((h) => h.time <= at);
      assert(at - head.time <= 3);
      fault.head = head.height;
      if (interrupted && call >= 24 && call <= 54)
        fault.hold = new Set([withheld]);
      else delete fault.hold;
      requests = misses = 0;
      const start = performance.now();
      assert.equal((await tick()).outcome, "ok");
      const ms = Math.round(performance.now() - start);
      const s = await state(db);
      const h = byHeight.get(s.cursor);
      assert(h.height <= head.height && s.hash === h.hash);
      const r = await observe(db, sessions, h, timeline.at(-1));
      if (!s.complete)
        assert.equal(r.lookups, 0, "Partial capture consumed trade slots");
      const spins = await spinCount();
      const mintReads = s.resolved - previousMints,
        spinReads = spins - previousSpins;
      previousSpins = spins;
      previousMints = s.resolved;
      assert.equal(
        requests,
        mintReads + spinReads + r.lookups,
        "Unaccounted metadata request",
      );
      assert(requests <= 415);
      trial.failed += misses;
      assert.equal(
        r.distinct - r.missing,
        r.attempts - trial.failed,
        "Unexplained retry",
      );
      timeline.push({
        call,
        minute,
        block: s.cursor,
        lag: head.time - h.time,
        ms,
        requests,
        mintReads,
        spinReads,
        misses,
        ...r,
      });
      if (call === stop) {
        assert.equal(trial.failed, 4, "Held ID did not receive the retry reservation");
        trial.saved = await progress(db);
        return;
      }
      if (
        s.cursor === x.last.height &&
        s.complete &&
        !s.pending &&
        !s.spins &&
        !s.applied
      )
        primaryCalls ??= call;
      if (primaryCalls && !r.waiting) break;
    }
  } finally {
    delete fault.head;
    delete fault.hold;
  }
  assert(primaryCalls);
  assert.equal(timeline.at(-1).waiting, 0, "Settlement stalled");
  const extra = timeline.length - primaryCalls;
  if (speed === 1) {
    assert.equal(primaryCalls, control.calls);
    assert.equal(extra, control.attempts);
    assert.deepEqual(
      timeline.slice(primaryCalls).map((r) => r.lookups),
      [25, 25, 25, 25, 25, 25, 5],
    );
    assert.equal(timeline[primaryCalls - 1].minimumMissing, 155);
    if (interrupted) {
      const held = timeline[53];
      assert.deepEqual([held.groups, held.waiting, held.missing], [4, 105, 5]);
      assert.equal(trial.failed, 31);
      assert.equal(held.misses, 1);
      assert.equal(timeline[54].waiting, 0);
    }
  }
  const rows = await db.prepare(openSQL).raw();
  assertBoundary(await db.prepare(cursorSQL).first(), x.last, rows, x.pending);
  assert.equal(queueDigest(rows), control.pendingDigest);
  assert.deepEqual(
    (
      await db
        .prepare(
          "SELECT status,count(*) n FROM pending_p2p_transfers GROUP BY status ORDER BY status",
        )
        .all()
    ).results,
    control.statuses,
  );
  const facts = await checkpoint(db);
  const primary = fingerprint(facts);
  if (speed === 1) assert.equal(primary, control.primary);
  const spins = (
    await db
      .prepare("SELECT * FROM processed_live_spins ORDER BY tx_hash,log_index")
      .all()
  ).results;
  facts.processed_live_spins = fingerprint(
    spins.map(({ input_supply, synced_at, ...fields }) => fields),
  );
  const comparable = fingerprint(facts);
  assert.equal(comparable, control.comparable);
  baselineSupply ??= spins.map((r) => r.input_supply);
  const changedSupply = spins.filter(
    (r, i) => r.input_supply !== baselineSupply[i],
  ).length;
  const peak = (field) => Math.max(...timeline.map((r) => r[field]));
  const summary = {
    speed,
    interrupted,
    primaryCalls,
    extra,
    peakWaiting: peak("waiting"),
    peakMissing: peak("missing"),
    peakAgeSeconds: peak("age"),
    peakLagSeconds: peak("lag"),
    peakMs: peak("ms"),
    peakRequests: peak("requests"),
    changedSupply,
    primary,
    comparable,
    pendingDigest: queueDigest(rows),
  };
  console.log("Settlement", summary, timeline[primaryCalls - 1]);
  return { ...trial, ...summary };
}

await sandbox(async ({ run, snapshots }) => {
  snapshots.set("seed", { path: f.tradeSeed, hash: report.seed });
  for (const [speed, interrupted] of [
    [1, false],
    [1, true],
    [2, false],
    [3, false],
  ]) {
    const input = { speed, interrupted, timeline: [], failed: 0 };
    if (interrupted)
      await run("seed", service, (ctx) => play(ctx, input, 27), "paused");
    const trial = await run(
      interrupted ? "paused" : "seed",
      service,
      (ctx) => play(ctx, input),
      null,
      (db, result) => {
        result.aggregates = verifyAggregates(db, f.tradeEnd, f.tradeSeed);
        assert.deepEqual(result.aggregates, control.aggregates);
        result.participantDigest = verifyMembers(db, model);
        assert.equal(result.participantDigest, control.participantDigest);
      },
    );
    report.trials.push(trial);
  }
});
writeFileSync(output, JSON.stringify(report, null, 2) + "\n", {
  flag: "wx",
  mode: 0o600,
});
console.log(output, await digest(output));
