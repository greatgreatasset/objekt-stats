// Drive a simulated minute at a time. The head is always a recorded header.
// All times for backlog measurements are relative to the source, not the PC.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import {
  headers,
  events,
  meta,
  byHeight,
  prior,
  rpc,
  fault,
  seed,
  upgrade,
  verify,
  state,
  expected,
} from "./worker-handoff.mjs";
import { frozenReview, prime } from "./seasonal-evidence.mjs";
import { sandbox, unavailable } from "./worker-local.mjs";
import { end } from "./worker-evidence.mjs";
import { fingerprint } from "./site-template.mjs";

const startTime = headers[0].time;
const minutes = (headers.at(-1).time - startTime) / 60;
assert.equal(minutes, 80);
const arrivals = Array.from({ length: minutes }, (_, i) => {
  const time = startTime + (i + 1) * 60;
  const h = headers.findLast((h) => h.time <= time);
  assert(time - h.time <= 3);
  return h.height;
});
assert.equal(arrivals.at(-1), end);
assert.equal(new Set(arrivals).size, minutes);
let requests = 0;
async function outbound(req) {
  if (req.url.includes("/nft-metadata/")) requests++;
  return rpc(req);
}
async function sample(db, minute, duration) {
  const s = await state(db);
  const h = byHeight.get(s.cursor);
  assert(s.cursor <= fault.head && s.hash === h.hash);
  const observed = events.filter((e) => e.block_number <= fault.head);
  const stats = await db
    .prepare(
      `SELECT
   (SELECT count(*) FROM processed_live_spins) done,
   (SELECT count(*) FROM live_mint_events) captured,
   (SELECT min(unixepoch(minted_at)) FROM live_mint_events WHERE status IN ('pending','applied')) oldestMint,
   (SELECT min(unixepoch(spun_at)) FROM live_spin_queue) oldestSpin`,
    )
    .first();
  const mints = observed.filter((e) => e.kind === "mint").length;
  const spins = observed.filter((e) => e.kind === "spin").length;
  assert.equal(s.resolved + s.pending, stats.captured);
  assert(stats.captured <= mints);
  assert(stats.done - prior.length + s.spins <= spins);
  if (s.complete && s.cursor === fault.head) {
    assert.equal(stats.captured, mints);
    assert.equal(stats.done - prior.length + s.spins, spins);
  }
  const backlog = observed.find(
    (e) => e.kind !== "other" && e.block_number > s.cursor,
  );
  const oldest = Math.min(
    ...[stats.oldestMint, stats.oldestSpin, backlog?.block_time].filter(
      (t) => t != null,
    ),
  );
  return {
    minute,
    cursor: s.cursor,
    complete: s.complete,
    unpublished: mints - s.resolved + s.applied,
    unprocessed: spins - stats.done + prior.length,
    pending: s.pending,
    spinQueue: s.spins,
    applied: s.applied,
    lag: byHeight.get(fault.head).time - h.time,
    age: Number.isFinite(oldest) ? startTime + 60 * minute - oldest : 0,
    ms: Math.round(duration),
    requests,
  };
}
const quiet = (r) =>
  r.complete === 1 &&
  !r.unpublished &&
  !r.unprocessed &&
  !r.lag &&
  !r.pending &&
  !r.spinQueue &&
  !r.applied;
const timeline = [];
const firstOutput = events.find((e) => {
  if (
    e.kind !== "mint" ||
    e.block_time <= startTime + 360 ||
    e.block_time > startTime + 600
  )
    return false;
  const input = expected.get(e.token_id).input;
  if (!input) return false;
  return events.some(
    (s) =>
      s.tx_hash === input[0] &&
      s.log_index === input[1] &&
      s.block_time > startTime + 300,
  );
});
assert(firstOutput);
const [tx, index] = expected.get(firstOutput.token_id).input;
const delayed = events.find((e) => e.tx_hash === tx && e.log_index === index);
// Preserve the fourfold comparison. The larger burst must still exercise
// the 15-minute alarm even when two lookup pages fit in a call.
const bursts = {
  overload: { burst: 14, rate: 4, stop: 11 },
  surge: { burst: 9, rate: 6, stop: 7 },
};
export const schedules = {
  normal: { speed: 1 },
  restart: { speed: 1, stop: 36 },
  double: { speed: 2 },
  triple: { speed: 3 },
  tripleRestart: { speed: 3, stop: 7 },
  overload: { speed: "overload", stop: bursts.overload.stop },
  surge: { speed: "surge", stop: bursts.surge.stop },
};
export function arrivalMinute(n, speed) {
  const burst = bursts[speed];
  if (burst) return n + Math.min(n, burst.burst) * (burst.rate - 1);
  return (
    Math.min(n * speed, minutes) + Math.max(0, n - Math.ceil(minutes / speed))
  );
}

// Fail a tracked mint once so its reserved retry commits just before the
// next Spin transaction. Choose a wallet outside the Spin cohort.
const retryTick = schedules.tripleRestart.stop - 1;
const retryHeight = (tick) =>
  arrivals[arrivalMinute(tick, schedules.tripleRestart.speed) - 1];
const retryMint = events.find(
  (e) =>
    e.kind === "mint" &&
    e.block_number > retryHeight(retryTick - 1) &&
    e.block_number <= retryHeight(retryTick) &&
    meta.get(e.token_id).basis === "seasonal" &&
    !expected.get(e.token_id).input &&
    !events.some(
      (s) =>
        s.kind === "spin" &&
        (s.sender === e.recipient || s.token_id === e.token_id),
    ),
);
assert(retryMint);

async function runMinutes(ctx, first, last, scenario) {
  const { speed, stop } = schedules[scenario];
  const stress = scenario === "restart";
  const tripleRestart = scenario === "tripleRestart";
  for (let n = first; n <= last; n++) {
    const minute = arrivalMinute(n, speed);
    fault.head = arrivals[minute - 1] ?? end;
    requests = 0;
    const interrupt = Boolean(bursts[speed]) && n === stop;
    const stopSpins = tripleRestart && n === stop;
    const retryStatus = () =>
      ctx.db
        .prepare(
          "SELECT status,attempts,wallet_applied FROM live_mint_events WHERE token_id=?",
        )
        .bind(retryMint.token_id)
        .first();
    if (tripleRestart && n === stop - 1) fault.missing = retryMint.token_id;
    let beforeSpins;
    if (stopSpins) {
      assert.equal(fault.missing, null);
      assert.deepEqual(await retryStatus(), {
        status: "pending",
        attempts: 1,
        wallet_applied: 0,
      });
      beforeSpins = await ctx.db
        .prepare("SELECT count(*) n FROM processed_live_spins")
        .first("n");
      await ctx.db
        .prepare(
          `CREATE TRIGGER stop_spins BEFORE INSERT ON processed_live_spins
         WHEN (SELECT count(*) FROM processed_live_spins) = ${beforeSpins + 80}
         BEGIN SELECT RAISE(ABORT,'drill_spin_page_stop'); END`,
        )
        .run();
    }
    const walletTotals = () =>
      ctx.db
        .prepare(
          "SELECT sum(objekt_count) o,sum(grid_count) g FROM seasonal_wallet_leaderboard",
        )
        .first();
    let totals;
    if (interrupt) {
      totals = await walletTotals();
      await ctx.db
        .prepare(
          `CREATE TRIGGER stop_cutoff BEFORE INSERT ON seasonal_leaderboard_cutoffs
        BEGIN SELECT RAISE(ABORT,'drill_overload_cutoff_stop'); END`,
        )
        .run();
    }
    const before = performance.now();
    if (stress && n === 1) fault.hold = new Set([delayed.token_id]);
    if (stress && n === 15) delete fault.hold;
    if (stress && n === 14) {
      const pending = await ctx.db
        .prepare(
          "SELECT status,spin_reward FROM live_mint_events WHERE token_id=?",
        )
        .bind(firstOutput.token_id)
        .first();
      assert.deepEqual(pending, { status: "pending", spin_reward: 0 });
      assert(
        (await ctx.db
          .prepare("SELECT attempts FROM live_spin_queue WHERE token_id=?")
          .bind(delayed.token_id)
          .first("attempts")) > 0,
      );
    }
    if (!(stress && n >= 31 && n <= 35)) {
      if (stress && n === stop)
        await ctx.db
          .prepare(
            `CREATE TRIGGER stop_drain BEFORE UPDATE OF status ON live_mint_events
       WHEN new.status='published' BEGIN SELECT RAISE(ABORT,'drill_catchup_stop'); END`,
          )
          .run();
      const r = await ctx.tick();
      if (interrupt || stopSpins) {
        assert.equal(r.outcome, "exception");
      } else if (stress && n === stop) {
        assert.equal(r.outcome, "exception");
        await ctx.db.prepare("DROP TRIGGER stop_drain").run();
        assert((await state(ctx.db)).applied > 0);
      } else assert.equal(r.outcome, "ok");
    }
    const point = await sample(ctx.db, minute, performance.now() - before);
    assert(requests <= 415, "Exceeded the fixture metadata budget");
    if (stopSpins) {
      await ctx.db.prepare("DROP TRIGGER stop_spins").run();
      assert.equal(point.applied, 1);
      assert.deepEqual(await retryStatus(), {
        status: "applied",
        attempts: 1,
        wallet_applied: 0,
      });
      assert.equal(
        await ctx.db
          .prepare("SELECT count(*) n FROM processed_live_spins")
          .first("n"),
        beforeSpins,
      );
      assert(point.spinQueue > 80 && point.pending > 0);
      assert.equal(point.requests, point.spinQueue + 1);
      assert.equal((await ctx.health()).liveSync.awaitingPublication, 1);
    }
    if (interrupt) {
      await ctx.db.prepare("DROP TRIGGER stop_cutoff").run();
      assert(point.applied > 0);
      if (speed === "surge") assert(point.spinQueue > 0 && point.pending > 0);
      assert.equal(
        await ctx.db
          .prepare(
            "SELECT count(*) n FROM live_mint_events WHERE status='applied' AND wallet_applied=1",
          )
          .first("n"),
        0,
      );
      assert.deepEqual(await walletTotals(), totals);
      assert.equal((await ctx.health()).liveSync.catchingUp, true);
    }
    if (stop && n === stop + 1) {
      assert.equal(point.cursor, timeline.at(-1).cursor);
      assert.equal(point.complete, timeline.at(-1).complete);
      assert.equal(point.requests, 0);
      assert.equal(point.applied, 0);
      assert.equal(point.spinQueue, timeline.at(-1).spinQueue);
      assert.equal(point.pending, timeline.at(-1).pending);
      if (tripleRestart)
        assert.deepEqual(await retryStatus(), {
          status: "published",
          attempts: 1,
          wallet_applied: 1,
        });
    }
    timeline.push(point);
    if (minute >= minutes && quiet(point)) break;
  }
}
function report(scenario) {
  const { speed, stop } = schedules[scenario];
  const during = timeline.filter((r) => r.minute <= minutes);
  const peak = (field) => Math.max(...during.map((r) => r[field]));
  const p95 = [...during.map((r) => r.ms)].sort((a, b) => a - b)[
    Math.ceil(during.length * 0.95) - 1
  ];
  const last = during.at(-1);
  const result = {
    minutes,
    speed,
    stress: scenario === "restart" || scenario === "tripleRestart",
    ticks: during.length,
    drain: timeline.length - during.length,
    ending: [last.unpublished, last.unprocessed],
    peak: [peak("unpublished"), peak("unprocessed")],
    maxLag: peak("lag"),
    oldestSeconds: peak("age"),
    expired: during.filter((r) => r.age >= 900).length,
    clear: during.filter(quiet).length,
    maxMetadata: peak("requests"),
    p95ms: p95,
    firstClearAfterRestart: stop
      ? (timeline.find((r, idx) => idx >= stop && quiet(r))?.minute ?? null)
      : null,
  };
  console.log("Window", result);
  return result;
}
export { timeline };
export async function replay(
  run,
  origin,
  scenario,
  cards,
  historical,
  initialize,
) {
  const { stop } = schedules[scenario];
  timeline.length = 0;
  const paused = "paused-" + scenario;
  if (stop)
    await run(
      origin,
      outbound,
      async (ctx) => {
        await initialize?.(ctx);
        await runMinutes(ctx, 1, stop, scenario);
      },
      paused,
    );
  return run(
    stop ? paused : origin,
    outbound,
    async (ctx) => {
      if (!stop) await initialize?.(ctx);
      return finish(ctx, scenario, cards, historical);
    },
    null,
    historical?.inspect,
  );
}
// The old Phase 4 hashes include the assumed prices of four shop groups
// and provisional event URLs. Verify the facts independently before
// pinning the Phase 5 read model. The no-evidence control is unchanged.
async function verifyReleases(db) {
  const rows = await db
    .prepare(
      `SELECT slug,total_mints,sale_mechanic,unit_price_usd,include_in_popularity
    FROM sale_rounds WHERE apollo_event_slug IN ('triples-winter-hope','artms-atom02-motion-3rd-edition')
    ORDER BY slug`,
    )
    .raw();
  assert.deepEqual(rows, [
    ["artms-atom02-mco-503z", 65, "unverified", null, 0],
    ["triples-divine02-dco-311z", 95, "unverified", null, 0],
    ["triples-divine02-dco-312z", 106, "unverified", null, 0],
    ["triples-divine02-dco-313z", 100, "unverified", null, 0],
  ]);
  const stale = await db
    .prepare(
      `SELECT slug FROM sale_rounds
    WHERE slug='artms-atom02-solo-art-of-blue-blood-world-tour-physical'`,
    )
    .first();
  assert.equal(
    stale,
    null,
    "a second member on a different number must retire the provisional event URL",
  );
  const assignments = await db
    .prepare(
      `SELECT c.slug FROM collections c
    LEFT JOIN sale_round_collections x ON c.slug=x.collection_slug
    WHERE c.total_mints>0 GROUP BY 1 HAVING count(x.round_slug)<>1`,
    )
    .raw();
  assert.deepEqual(assignments, []);
}
async function finish(ctx, scenario, cards, historical = null) {
  const { speed, stop = 0 } = schedules[scenario];
  await runMinutes(ctx, stop + 1, minutes + 180, scenario);
  const summary = report(scenario);
  assert(quiet(timeline.at(-1)));
  assert.equal(summary.drain, 0);
  // This primary fixture lacks full P2P metadata. It must still exercise
  // settlement, which otherwise catches a missing 0025 and defers every call.
  assert(
    await ctx.db
      .prepare("SELECT 1 FROM trade_token_evidence WHERE attempts>0 LIMIT 1")
      .first(),
    "No trade metadata attempts in the recorded interval",
  );
  if (stop) {
    assert(
      summary.peak[0] > 0 && summary.peak[1] > 0,
      "Both queues must have unfinished work",
    );
    assert(
      summary.firstClearAfterRestart !== null &&
        summary.firstClearAfterRestart < minutes,
      "Failed to recover during arrivals",
    );
    if (speed === "surge")
      assert(summary.expired > 0, "Overload not exercised");
    else assert.equal(summary.expired, 0);
    if (scenario === "restart") assert(summary.firstClearAfterRestart <= 45);
  } else {
    assert.equal(summary.ticks, Math.ceil(minutes / speed));
    assert.equal(summary.clear, summary.ticks);
    assert.equal(summary.expired, 0);
  }
  assert.equal((await ctx.health()).liveSync.catchingUp, false);
  const result = await verify(ctx.db, cards, historical);
  // Supply at input processing is a contemporaneous observation. It can
  // vary with batching. Check every other field, including linkage.
  const inputs = (
    await ctx.db
      .prepare("SELECT * FROM processed_live_spins ORDER BY tx_hash,log_index")
      .all()
  ).results;
  const supply = inputs.map((i) => i.input_supply);
  result.processed_live_spins = fingerprint(
    inputs.map(({ input_supply, synced_at, ...fields }) => fields),
  );
  if (cards) await verifyReleases(ctx.db);
  if (!historical) {
    const digest = fingerprint(result);
    assert.equal(
      digest,
      "4700735fc07d2a7cd59b16dbbfdcca5675215155817dbe52e7d6f45d6b8d530e",
      "Primary results changed from the frozen baseline",
    );
    console.log("Primary results", digest);
  }
  return { result, supply, summary };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const cards = await frozenReview();
  await sandbox(async ({ run }) => {
    await run(
      null,
      unavailable,
      async (ctx) => {
        await seed(ctx);
        await upgrade(ctx);
        await prime(ctx.db, cards);
      },
      "ready",
    );
    const normal = await replay(run, "ready", "normal", cards);
    function compare(trial) {
      console.log(
        "Changed input supply observations",
        trial.supply.filter((n, i) => normal.supply[i] !== n).length,
      );
      const changed = Object.keys(normal.result).filter(
        (k) => normal.result[k] !== trial.result[k],
      );
      assert.deepEqual(changed, []);
    }
    for (const scenario of ["restart", "double", "triple", "tripleRestart"])
      compare(await replay(run, "ready", scenario, cards));
  });
}
