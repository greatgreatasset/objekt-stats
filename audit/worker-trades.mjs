// Offline only: every request goes to the pinned extension fixture.
import assert from "node:assert/strict";
import { writeFileSync, existsSync } from "node:fs";
import { verify, inspect } from "./legacy-sources.mjs";
import {
  expectedMembers,
  verifyMembers,
  verifyAggregates,
} from "./trade-compare.mjs";
import { extension, key } from "./trade-extension.mjs";
import {
  assertBoundary,
  cursorSQL,
  openSQL,
  queueDigest,
  queueRow,
} from "./trade-proof.mjs";
import { migrate, sandbox } from "./worker-local.mjs";
import {
  checkpoint,
  drain,
  meta,
  rpc,
  fault,
  headers,
} from "./worker-handoff.mjs";
import { digest } from "./custody.mjs";
import { fingerprint } from "./site-template.mjs";
const diagnose = process.argv.includes("--diagnose");
const output = process.argv[2];
if (
  !/^data\/raw\/trade-drill-[a-zA-Z0-9-]+\.json$/.test(output) ||
  existsSync(output)
)
  throw Error("Pass fresh private trade-drill-*.json");
const f = await verify([
  "stage",
  "comparison",
  "projection",
  "fixture",
  "tradeSeed",
  "membership",
  "tradeEnd",
]);
const x = inspect(
  { stage: f.stage, src: f.comparison, projection: f.projection },
  (db) => extension(db, f.fixture),
);
const withheld = x.settled.find(
  (l) => !meta.has(l.token) && l.ts <= x.first.time,
);
assert(withheld);
for (const [id, m] of x.meta) meta.set(id, m);
const report = {
  version: 3,
  diagnose,
  seed: await digest(f.tradeSeed),
  scenarios: [],
};
const runs = report.scenarios;
const model = expectedMembers(f, x);
report.membership = model.summary;
console.log(model.summary);
function compare(db, stats) {
  stats.aggregates = verifyAggregates(db, f.tradeEnd, f.tradeSeed);
  console.log("Aggregate comparison", JSON.stringify(stats.aggregates));
  stats.participantDigest = verifyMembers(db, model);
  console.log("Member sets verified", stats.participantDigest);
  if (!diagnose) {
    for (const [table, r] of Object.entries(stats.aggregates)) {
      assert.equal(r.missing, 0, table);
      if (table !== "recent_trades") assert.equal(r.extra, 0, table);
      assert.deepEqual(r.diffs, {}, table);
    }
  }
}
async function pending(db) {
  return db.prepare(openSQL).raw();
}
async function begin(db) {
  await migrate(db);
  assertBoundary(
    await db.prepare(cursorSQL).first(),
    x.first,
    await pending(db),
    x.previous,
  );
}
async function finish(ctx, name) {
  const { db, tick } = ctx;
  const calls = await drain(ctx);
  let last = "",
    idle = 0,
    attempts = 0;
  for (; attempts < 150; attempts++) {
    const now = await db
      .prepare(
        `SELECT (SELECT count(*) FROM pending_p2p_transfers WHERE status='open') n,
       (SELECT count(*) FROM trade_token_evidence WHERE metadata IS NOT NULL) ready`,
      )
      .first();
    if (now.n === x.pending.length) break;
    const next = JSON.stringify(now);
    if (next === last) idle++;
    else idle = 0;
    if (idle >= 4) break;
    last = next;
    assert.equal((await tick()).outcome, "ok");
  }
  const before = await pending(db);
  for (const r of await Promise.all([tick(), tick()]))
    assert.equal(r.outcome, "ok");
  const rows = await pending(db);
  assert.equal(
    queueDigest(rows),
    queueDigest(before),
    "Replay changed the queue",
  );
  const expected = new Set(x.pending.map(key));
  const facts = await checkpoint(db);
  const primary = fingerprint(facts);
  const spins = (
    await db
      .prepare("SELECT * FROM processed_live_spins ORDER BY tx_hash,log_index")
      .all()
  ).results;
  facts.processed_live_spins = fingerprint(
    spins.map(({ input_supply, synced_at, ...fields }) => fields),
  );
  const comparable = fingerprint(facts);
  const stats = {
    name,
    calls,
    attempts,
    primary,
    comparable,
    open: rows.length,
    extra: rows.filter((r) => !expected.has(r[0] + ":" + r[1])).length,
    pendingDigest: queueDigest(rows),
    expectedDigest: queueDigest(x.pending.map(queueRow)),
    statuses: (
      await db
        .prepare(
          "SELECT status,count(*) n FROM pending_p2p_transfers GROUP BY status ORDER BY status",
        )
        .all()
    ).results,
  };
  runs.push(stats);
  console.log(stats);
  if (!diagnose) {
    assertBoundary(
      await db.prepare(cursorSQL).first(),
      x.last,
      rows,
      x.pending,
    );
    if (name !== "minute")
      assert.equal(
        primary,
        "efb1828f4b727dcac649d892c564113a4ed092281cf3dc598d94bc8c0a7513bd",
      );
  }
  return stats;
}
await sandbox(async ({ run, snapshots }) => {
  snapshots.set("seed", { path: f.tradeSeed, hash: report.seed });
  const clean = await run(
    "seed",
    rpc,
    async (ctx) => {
      await begin(ctx.db);
      return finish(ctx, "uninterrupted");
    },
    null,
    compare,
  );
  if (diagnose) return;
  // Validate the checkpoint before any writes. A replacement header must stop
  // capture rather than letting settlement consume unmatched inputs.
  await run(
    "seed",
    rpc,
    async (ctx) => {
      const { db, tick } = ctx;
      await begin(db);
      fault.fork = true;
      try {
        assert.equal((await tick()).outcome, "exception");
      } finally {
        delete fault.fork;
      }
      await begin(db);
      await db
        .prepare(
          `CREATE TRIGGER stop_trade_settlement BEFORE UPDATE OF status ON pending_p2p_transfers
     WHEN OLD.status='open' AND NEW.status<>'open' BEGIN SELECT RAISE(ABORT,'drill_trade_stop'); END`,
        )
        .run();
      const calls = await drain(ctx);
      assert.equal((await tick()).outcome, "ok");
      assertBoundary(
        await db.prepare(cursorSQL).first(),
        x.last,
        await pending(db),
        x.all,
      );
      assert.equal(
        await db
          .prepare("SELECT count(*) n FROM trade_participants")
          .first("n"),
        model.summary.before,
      );
      await db.prepare("DROP TRIGGER stop_trade_settlement").run();
      fault.hold = new Set([withheld.token]);
      let waiting = 0;
      try {
        for (let i = 0; i < 100; i++) {
          assert.equal((await tick()).outcome, "ok");
          const n = await db
            .prepare(
              "SELECT attempts FROM trade_token_evidence WHERE token_id=? AND metadata IS NULL",
            )
            .bind(withheld.token)
            .first("attempts");
          if (n > 0) break;
        }
        const attempts = await db
          .prepare(
            "SELECT attempts FROM trade_token_evidence WHERE token_id=? AND metadata IS NULL",
          )
          .bind(withheld.token)
          .first("attempts");
        assert(attempts > 0);
        const rows = await pending(db);
        assert(rows.some((r) => r[0] === withheld.tx && r[1] === withheld.idx));
        waiting = rows.length;
      } finally {
        delete fault.hold;
      }
      report.recovery = { calls, blocked: x.all.length, waiting };
      console.log("Stopped after temporary metadata miss", report.recovery);
    },
    "interrupted",
  );
  const saved = snapshots.get("interrupted");
  snapshots.set("mismatch", { path: saved.path, hash: report.seed });
  await assert.rejects(
    run("mismatch", rpc, () => assert.fail("Ran mismatched generation")),
    /Backup digest mismatch/,
  );
  const recovered = await run(
    "interrupted",
    rpc,
    (ctx) => finish(ctx, "recovered"),
    null,
    compare,
  );
  assert.equal(recovered.primary, clean.primary, "Bulk primary mismatch");
  const gradual = await run(
    "seed",
    rpc,
    async (ctx) => {
      await begin(ctx.db);
      try {
        for (let minute = 1; minute < 80; minute++) {
          const at = x.first.time + 60 * minute;
          const h = headers.findLast((r) => r.time <= at);
          assert(at - h.time <= 3);
          fault.head = h.height;
          assert.equal((await ctx.tick()).outcome, "ok");
          const state = await ctx.db.prepare(cursorSQL).first();
          assert.equal(state.hash, h.hash);
          assert.equal(state.block, h.height);
        }
      } finally {
        delete fault.head;
      }
      const result = await finish(ctx, "minute");
      result.calls += 79;
      return result;
    },
    null,
    compare,
  );
  for (const scenario of [recovered, gradual])
    for (const k of [
      "participantDigest",
      "aggregates",
      "statuses",
      "comparable",
      "pendingDigest",
    ])
      assert.deepEqual(scenario[k], clean[k], "Schedule drift in " + k);
});
writeFileSync(output, JSON.stringify(report, null, 2) + "\n", {
  flag: "wx",
  mode: 0o600,
});
console.log(output, await digest(output));
