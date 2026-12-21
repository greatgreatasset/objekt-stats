// Synthetic only. Never advance a historical checkpoint with generated logs.
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import {
  hex,
  seed,
  start,
  topic,
  transfer,
} from "../apps/web/test/live-fixture.mjs";
import { digest } from "./custody.mjs";
import { fingerprint } from "./site-template.mjs";
import { observe, sessionsFor } from "./trade-backlog.mjs";
import { cursorSQL, tables } from "./trade-proof.mjs";
import { migrate, sandbox, unavailable } from "./worker-local.mjs";

const output = process.argv[2];
if (
  !/^data\/raw\/trade-sustained-[a-zA-Z0-9-]+\.json$/.test(output) ||
  existsSync(output)
)
  throw Error("Pass a fresh private trade-sustained-*.json");

// Each five cold IDs give two distinct 1:1 swaps and a one-way transfer.
// A minute's logs arrive together and first qualify 31 calls later.
// Repeat the at-capacity rate with a backlog. Keep injecting fresh logs
// throughout recovery and for 29 more calls after the queue catches up.
const rates = [
  [60, 20],
  [60, 25],
  [60, 35],
  [30, 25],
  [120, 15],
].flatMap(([length, rate]) => Array(length).fill(rate));
const epoch = 1797552000;
const height = (minute) => start + minute * 300;
const time = (minute) => epoch + minute * 60;
const address = (n) => "0x" + topic(n).slice(-40);
const logs = [],
  rows = [],
  wallets = new Set();
for (const [i, rate] of rates.entries()) {
  const block = height(i + 1),
    ts = time(i + 1);
  for (let idx = 0; idx < rate; idx++) {
    const token = rows.length + 1,
      tx = topic(token);
    const reverse = idx % 5 === 1 || idx % 5 === 3;
    const a = 1000000 + 2 * (reverse ? token - 1 : token);
    const from = reverse ? a + 1 : a,
      to = reverse ? a : a + 1;
    if (reverse) wallets.add(address(from)).add(address(to));
    rows.push({
      token,
      tx,
      idx,
      ts,
      block,
      sender: address(from),
      recipient: address(to),
    });
    logs.push({
      transactionHash: tx,
      logIndex: hex(idx),
      blockNumber: hex(block),
      blockHash: topic(block),
      blockTimestamp: hex(ts),
      topics: [transfer, topic(from), topic(to), topic(token)],
    });
  }
}
const sessions = sessionsFor(rows);
const attributes = Object.entries({
  artist: "tripleS",
  member: "SeoYeon",
  class: "First",
  season: "Divine02",
  collection: "101Z",
}).map(([trait_type, value]) => ({ trait_type, value }));

let call, outage, requests;
async function service(req) {
  const url = new URL(req.url);
  if (
    url.hostname === "api.cosmo.fans" &&
    url.pathname.includes("/nft-metadata/")
  ) {
    requests.push(Number(url.pathname.split("/").at(-1)));
    return outage
      ? new Response(null, { status: 404 })
      : Response.json({ attributes });
  }
  if (url.hostname !== "base.invalid") return unavailable();
  const {
    method,
    params: [q],
  } = await req.json();
  const reply = (result) => Response.json({ result });
  if (method === "eth_blockNumber") return reply(hex(height(call)));
  if (method === "eth_getBlockByNumber")
    return reply({
      number: q,
      hash: topic(Number(q)),
      timestamp: hex(time((Number(q) - start) / 300)),
    });
  if (method === "eth_getLogs")
    return reply(
      q.topics[0] === transfer
        ? logs.filter(
            (l) =>
              Number(l.blockNumber) >= Number(q.fromBlock) &&
              Number(l.blockNumber) <= Number(q.toBlock),
          )
        : [],
    );
  return unavailable();
}

async function setup(db) {
  await migrate(db);
  await db.batch(
    seed
      .split(";")
      .filter((s) => s.trim())
      .map((s) => db.prepare(s)),
  );
}

// Compare what survived a late batch failure, including failed attempts.
// Capture runs independently so newly arrived open legs must be excluded.
async function published(db) {
  const data = [];
  for (const query of [
    ...tables.map((table) => "SELECT * FROM " + table),
    "SELECT * FROM trade_token_evidence",
    "SELECT * FROM trade_participants",
    "SELECT * FROM pending_p2p_transfers WHERE status!='open'",
  ])
    data.push(
      (await db.prepare(query).raw()).map((r) => JSON.stringify(r)).sort(),
    );
  return fingerprint(data);
}

async function advance({ db, tick }, trial, through) {
  const { timeline, interrupted } = trial;
  for (call = timeline.length + 1; call <= through; call++) {
    const minute = call - 31;
    outage = interrupted && minute >= 6 && minute <= 11;
    const rollback = interrupted && minute === 12;
    if (rollback) {
      trial.saved = await published(db);
      await db
        .prepare(
          `CREATE TRIGGER abort_rank BEFORE UPDATE OF trade_rank ON member_trade_stats
        BEGIN SELECT RAISE(ABORT,'drill_trade_rank'); END`,
        )
        .run();
    }
    requests = [];
    const startMs = performance.now();
    assert.equal((await tick()).outcome, "ok");
    const ms = Math.round(performance.now() - startMs);
    const cursor = await db.prepare(cursorSQL).first();
    assert.equal(cursor.block, height(call));
    assert.equal(cursor.height, cursor.block);
    assert.equal(cursor.complete, 1);
    assert.equal(cursor.hash, topic(cursor.block));
    assert.equal(Date.parse(cursor.stamp), time(call) * 1000);
    if (rollback) {
      await db.prepare("DROP TRIGGER abort_rank").run();
      assert.equal(
        await published(db),
        trial.saved,
        "Partial trade publication",
      );
    }
    const previous = timeline.at(-1);
    const r = await observe(
      db,
      sessions,
      { height: cursor.block, time: time(call) },
      previous,
    );
    assert.equal(r.incoming, rates[minute - 1] ?? 0);
    assert.equal(
      new Set(requests).size,
      requests.length,
      "Repeated request in a call",
    );
    assert(
      requests.every((id) => id > 0 && id <= r.closed),
      "Early metadata request",
    );
    const demand = (previous?.missing ?? 0) + r.incoming;
    assert.equal(requests.length, Math.min(25, demand));
    assert.equal(r.lookups, rollback ? 0 : requests.length);
    assert.equal(r.missing, demand - (outage ? 0 : r.lookups));
    if (!r.missing) assert.equal(r.waiting, 0);
    if (outage || rollback) assert.equal(r.settled, 0);
    timeline.push({
      call,
      ms,
      requests: requests.length,
      outage,
      rollback,
      ...r,
    });
    if ((minute > 0 && minute % 30 === 0) || rollback)
      console.log("Sustained", {
        interrupted,
        call,
        missing: r.missing,
        waiting: r.waiting,
      });
  }
}

function finish(db, trial) {
  const rowsTraded = (rows.length * 4) / 5;
  const at = (call) => trial.timeline[call - 1];
  if (trial.interrupted) {
    assert.equal(at(43).waiting, 140);
    assert.equal(at(70).waiting, 5);
    assert.equal(at(71).waiting, 0);
  }
  for (let call = 211; call <= 241; call++) assert.equal(at(call).waiting, 600);
  assert.equal(at(300).waiting, 10);
  assert.equal(at(301).waiting, 0);
  assert.equal(trial.timeline.at(-1).captured, rows.length);
  assert.equal(trial.timeline.at(-1).active + trial.timeline.at(-1).waiting, 0);
  assert.equal(
    db
      .prepare(
        `SELECT count(*) n FROM pending_p2p_transfers
    WHERE status<>CASE WHEN token_id%5=0 THEN 'expired' ELSE 'traded' END`,
      )
      .get().n,
    0,
  );
  const facts = {};
  for (const table of [
    ...tables,
    "pending_p2p_transfers",
    "trade_token_evidence",
    "trade_participants",
  ]) {
    const records = db.prepare("SELECT * FROM " + table).all();
    facts[table] = fingerprint(
      records.map(({ updated_at, attempts, last_attempt, ...r }) => JSON.stringify(r)).sort(),
    );
    if (table === "recent_trades") assert.equal(records.length, rowsTraded / 2);
    else if (tables.includes(table)) {
      assert.equal(records.length, 1);
      const [r] = records;
      assert.equal(r.traded_count ?? r.traded_objekts, rowsTraded);
      assert.equal(r.direct_transfer_count ?? r.direct_transfers, rows.length);
      assert.equal(r.trade_sessions, rowsTraded / 2);
      assert.equal(r.unique_traders, wallets.size);
    }
    if (table === "trade_participants") {
      assert.equal(records.length, wallets.size * 3);
      for (const scope of ["card", "member", "day"])
        assert.deepEqual(
          new Set(
            records.filter((r) => r.scope === scope).map((r) => r.wallet),
          ),
          wallets,
        );
    }
  }
  trial.digest = fingerprint(facts);
  console.log("Verified", trial.interrupted, trial.digest);
}

const report = { format: "objekt-stats/trade-sustained/3", trials: [] };
await sandbox(async ({ run }) => {
  for (const interrupted of [false, true]) {
    const trial = { interrupted, timeline: [] };
    const end = rates.length + 31;
    if (interrupted) {
      await run(
        null,
        service,
        async (ctx) => {
          await setup(ctx.db);
          await advance(ctx, trial, 43);
        },
        "queued",
      );
    }
    await run(
      interrupted ? "queued" : null,
      service,
      async (ctx) => {
        if (interrupted)
          assert.equal(
            await published(ctx.db),
            trial.saved,
            "Changed on restore",
          );
        else await setup(ctx.db);
        await advance(ctx, trial, end);
        return trial;
      },
      null,
      finish,
    );
    report.trials.push(trial);
  }
});
assert.equal(report.trials[0].digest, report.trials[1].digest);
writeFileSync(output, JSON.stringify(report, null, 2) + "\n", {
  flag: "wx",
  mode: 0o600,
});
console.log(output, await digest(output));
