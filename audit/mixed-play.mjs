// Advance four pipelines together. Measure due work against the offered
// head as well as the two captured cursors, including failed invocations.
import assert from "node:assert/strict";
import { topic } from "../apps/web/test/live-fixture.mjs";
import {
  duration,
  height,
  provider,
  setup,
  timestamp,
} from "./mixed-fixture.mjs";
import { sessionsFor, observe } from "./trade-backlog.mjs";
import { cursorSQL, tables } from "./trade-proof.mjs";
import { fingerprint } from "./site-template.mjs";

const statusSQL = `SELECT
 (SELECT count(*) FROM live_mint_events) mints,
 (SELECT count(*) FROM live_mint_events WHERE status='published') published,
 (SELECT count(*) FROM live_mint_events WHERE status='applied') applied,
 (SELECT count(*) FROM live_spin_queue) queued,
 (SELECT count(*) FROM processed_live_spins) inputs,
 (SELECT count(*) FROM processed_live_spins WHERE status='paired') paired,
 (SELECT count(*) FROM processed_live_spins WHERE status='blank') blanks,
 (SELECT last_indexed_block FROM sync_state WHERE chain='base_gravity_capture') gravityHead,
 (SELECT count(*) FROM gravity_live_votes) votes,
 (SELECT count(*) FROM gravity_reveals) bodies,
 (SELECT count(*) FROM gravity_reveals WHERE resolved=1) decoded,
 (SELECT count(*) FROM gravity_coverage) polls,
 (SELECT count(*) FROM gravity_coverage WHERE dirty=1) dirty,
 (SELECT count(*) FROM gravity_coverage WHERE state='complete') complete,
 (SELECT min(finalized_block) FROM gravity_coverage WHERE state<>'complete') firstPoll,
 (SELECT n FROM local_publications) publications,
 (SELECT count(*) FROM gravity_polls p JOIN gravity_coverage c ON c.poll_id=p.cosmo_poll_id
  WHERE p.finalized<>(c.state='complete') OR
  (c.state<>'complete' AND (p.como_winner_candidate_id IS NOT NULL OR p.voter_winner_candidate_id IS NOT NULL))) unsafe`;

// Include the expensive derived views in the rollback check. Newly captured
// queue rows and retry counters have their own, earlier commits.
async function results(db) {
  const out = [];
  for (const table of [
    ...tables,
    "trade_token_evidence",
    "trade_participants",
    "gravity_wallet_poll_totals",
    "gravity_poll_candidates",
    "gravity_poll_timeline",
    "gravity_poll_top_votes",
    "gravity_poll_top_voters",
    "gravities",
    "gravity_polls",
    "gravity_all_time_voters",
    "gravity_member_stats",
  ])
    out.push(
      fingerprint(
        (await db.prepare("SELECT * FROM " + table).raw())
          .map((r) => JSON.stringify(r))
          .sort(),
      ),
    );
  return fingerprint(out);
}
async function savedState(db) {
  const parts = [
    await results(db),
    await db.prepare(cursorSQL).first(),
    await db.prepare(statusSQL).first(),
  ];
  for (const table of [
    "live_mint_events",
    "live_spin_queue",
    "processed_live_spins",
    "pending_p2p_transfers",
    "gravity_reveals",
    "gravity_live_votes",
    "gravity_coverage",
    "seasonal_wallet_leaderboard",
  ])
    parts.push(
      fingerprint(
        (await db.prepare("SELECT * FROM " + table).raw())
          .map((r) => JSON.stringify(r))
          .sort(),
      ),
    );
  return fingerprint(parts);
}

export const clear = (r) =>
  !r.partial &&
  !r.captureLag &&
  !r.mintsDue &&
  !r.spinsDue &&
  !r.rewardsDue &&
  !r.blanksDue &&
  !r.tradesDue &&
  !r.gravityLag &&
  !r.revealsDue &&
  !r.dirty &&
  !r.pollsDue;

// The last two minutes of the restart schedule are a separate outage.
// Measure each pipeline's own recovery from the main burst, even if that
// happens while a different pipeline is still receiving excess work.
export function recovery(timeline, scenario, predicate) {
  const phase =
    scenario === "restart" ? timeline.filter((r) => r.minute < 179) : timeline;
  const last = phase.findLastIndex((r) => !predicate(r));
  const point = phase[last + 1];
  assert(last >= 0 && point && point.minute >= 51, "Missing burst or recovery");
  return { call: point.call, minute: point.minute };
}

export function offeredMinute(call, scenario) {
  return Math.min(
    duration,
    call + (scenario === "fast" ? Math.min(call, 50) : 0),
  );
}

async function measure(db, fixture, sessions, run, previous) {
  const { minute, reads } = run;
  const c = await db.prepare(cursorSQL).first(),
    s = await db.prepare(statusSQL).first();
  const at = (block) => (block - height(0)) / 300;
  const captured = at(c.block),
    gravity = at(s.gravityHead);
  assert(Number.isInteger(captured) && captured <= minute && captured >= 1);
  assert(Number.isInteger(gravity) && gravity <= minute && gravity >= 1);
  assert.equal(c.hash, topic(c.block));
  assert.equal(c.height, c.block);
  assert.equal(Date.parse(c.stamp), timestamp(captured) * 1000);
  const target = fixture.frames[minute],
    primary = fixture.frames[captured],
    votes = fixture.frames[gravity];
  if (c.complete) assert.equal(s.mints, primary.mints);
  else assert(s.mints < primary.mints);
  assert.equal(s.inputs + s.queued, primary.spins);
  assert.deepEqual(
    [s.votes, s.bodies, s.polls],
    [votes.votes, votes.reveals, votes.polls],
  );
  assert.equal(s.unsafe, 0, "Premature Gravity result");
  const trade = await observe(
    db,
    sessions,
    { height: c.block, time: timestamp(captured) },
    previous?.trade,
  );
  assert.equal(trade.captured, primary.legs);
  const publications = s.publications - (previous?.publications ?? 0);
  assert(publications >= 0 && publications <= 4);
  assert(
    reads.mint + reads.spin + reads.trade <= 415 &&
      reads.spin <= 160 &&
      reads.trade <= 25 &&
      reads.bodies <= 15,
  );
  if (!c.complete || s.applied) {
    assert.equal(reads.trade + reads.bodies + publications, 0);
    assert.equal(gravity, previous.gravity);
  }
  if (!c.complete)
    assert(reads.spin <= 80, "Partial block borrowed Spin slots");
  const due = fixture.frames[Math.max(0, minute - 31)].legs;
  const aged = fixture.frames[Math.max(0, minute - 4)];
  const rewardsDue = target.rewards - s.paired,
    blanksDue = aged.spins - aged.rewards - s.blanks;
  assert(rewardsDue >= 0 && blanksDue >= 0, "Early Spin outcome");
  return {
    captured,
    gravity,
    partial: !c.complete,
    captureLag: minute - captured,
    gravityLag: minute - gravity,
    mintsDue: target.mints - s.published,
    pending: s.mints - s.published - s.applied,
    applied: s.applied,
    spinsDue: target.spins - s.inputs,
    queued: s.queued,
    paired: s.paired,
    blanks: s.blanks,
    rewardsDue,
    blanksDue,
    tradesDue: due - (trade.closed - trade.waiting),
    trade,
    revealsDue: target.reveals - s.decoded,
    unresolved: s.bodies - s.decoded,
    pollsDue: target.polls - s.complete,
    dirty: s.dirty,
    publications: s.publications,
    publishedPolls: publications,
    votes: s.votes,
    oldestPollMinutes:
      minute -
      Math.min(
        minute,
        s.firstPoll === null ? minute : at(s.firstPoll),
        gravity + 1,
      ),
  };
}

async function failBatch(db, name, condition) {
  await db
    .prepare(
      `CREATE TRIGGER ${name} BEFORE ${condition} BEGIN SELECT RAISE(ABORT,'${name}'); END`,
    )
    .run();
}

export async function replay(sandbox, fixture, scenario, inspect) {
  const interrupted = scenario === "restart";
  const trial = { scenario, timeline: [] },
    timeline = trial.timeline;
  const sessions = sessionsFor(fixture.trades);
  const run = {};
  const service = provider(fixture, run);
  async function advance({ db, tick }, until) {
    if (!timeline.length) {
      await setup(db, fixture);
      await db.prepare("CREATE TABLE local_publications(n INTEGER)").run();
      await db.prepare("INSERT INTO local_publications VALUES(0)").run();
      await db
        .prepare(
          `CREATE TRIGGER count_polls AFTER UPDATE OF dirty ON gravity_coverage
        WHEN OLD.dirty=1 AND NEW.dirty=0 BEGIN UPDATE local_publications SET n=n+1; END`,
        )
        .run();
    } else
      assert.equal(
        await savedState(db),
        trial.saved,
        "Restored queue or result changed",
      );
    for (let call = timeline.length + 1; call <= until; call++) {
      const minute = offeredMinute(call, scenario);
      const outage =
        interrupted &&
        ((call >= 46 && call <= 48) || call === 179 || call === 180);
      const stopSecondary = interrupted && call === 49;
      const stopPrimary = interrupted && call === 50;
      const fail = { trade: outage, reveal: outage };
      if (interrupted && (call === 50 || call === 180)) {
        fail.mint = fixture.mints.find((m) => m.minute === minute).token;
        fail.spin = fixture.spins.find((m) => m.minute === minute).token;
      }
      let before;
      if (stopSecondary) {
        before = await results(db);
        await failBatch(
          db,
          "mixed_trade_stop",
          "UPDATE OF trade_rank ON member_trade_stats",
        );
        await failBatch(
          db,
          "mixed_poll_stop",
          "INSERT ON gravity_member_stats",
        );
      }
      if (stopPrimary)
        await failBatch(
          db,
          "mixed_publish_stop",
          "UPDATE OF status ON live_mint_events WHEN NEW.status='published'",
        );
      const reads = { mint: 0, spin: 0, trade: 0, bodies: 0, unavailable: 0 };
      Object.assign(run, { minute, reads, fail });
      const start = performance.now();
      const result = await tick();
      const ms = Math.round(performance.now() - start);
      assert.equal(result.outcome, stopPrimary ? "exception" : "ok");
      const previous = timeline.at(-1);
      const r = await measure(db, fixture, sessions, run, previous);
      if (stopSecondary) {
        await db.prepare("DROP TRIGGER mixed_trade_stop").run();
        await db.prepare("DROP TRIGGER mixed_poll_stop").run();
        assert(reads.trade > 0 && reads.bodies > 0 && r.dirty > 0);
        assert.equal(r.trade.lookups + r.trade.settled + r.publishedPolls, 0);
        assert.equal(await results(db), before, "Secondary publication leaked");
      } else assert.equal(reads.trade, r.trade.lookups);
      if (stopPrimary) {
        await db.prepare("DROP TRIGGER mixed_publish_stop").run();
        assert(
          r.applied > 0 &&
            r.pending > 0 &&
            r.queued > 0 &&
            r.tradesDue > 0 &&
            r.pollsDue > 0,
        );
      }
      if (interrupted && call === 51) {
        assert.equal(r.captured, previous.captured);
        assert.equal(r.applied, 0);
        assert.equal(reads.mint + reads.spin + reads.trade + reads.bodies, 0);
      }
      timeline.push({ call, minute, ms, reads, ...r });
      if (call % 20 === 0 || stopPrimary || stopSecondary || call > duration)
        console.log(
          "Mixed",
          scenario,
          call,
          r.mintsDue,
          r.spinsDue,
          r.tradesDue,
          r.revealsDue,
          r.pollsDue,
        );
      if (minute === duration && clear(r)) break;
    }
    if (until === 50) trial.saved = await savedState(db);
    return trial;
  }
  if (interrupted)
    await sandbox.run(null, service, (ctx) => advance(ctx, 50), "mixed");
  await sandbox.run(
    interrupted ? "mixed" : null,
    service,
    (ctx) => advance(ctx, duration + 40),
    null,
    inspect,
  );
  assert(clear(timeline.at(-1)), "Stationary head did not drain");
  assert(
    timeline.some(
      (r) => r.partial && r.mintsDue && r.spinsDue && r.tradesDue && r.pollsDue,
    ),
  );
  if (scenario !== "fast")
    assert(
      timeline.some((r) => r.minute > 66 && r.minute < duration && clear(r)),
      "No catch-up during arrivals",
    );
  if (interrupted) {
    assert(!clear(timeline[duration - 1]));
    assert.equal(timeline[duration - 1].reads.unavailable, 27);
  }
  return trial;
}
