import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  hex,
  mint,
  start,
  time,
  topic,
  transfer,
} from "../apps/web/test/live-fixture.mjs";
import { key } from "./trade-extension.mjs";
import { backlog, observe, sessionsFor } from "./trade-backlog.mjs";

function leg(i, ts, token = i, sender = 401, recipient = 402) {
  return {
    tx: topic(1000 + i),
    idx: i,
    block: start + i,
    ts,
    token,
    sender: topic(sender),
    recipient: topic(recipient),
  };
}
const open = (rows) => new Map(rows.map((l) => [key(l), "open"]));
const head = (time) => ({ height: start + 999, time });

test("the oracle waits through the exact gap and span, then counts the earlier session only", () => {
  const rows = [
    leg(1, 0),
    leg(2, 1800, 2, 402, 401),
    leg(3, 3600),
    leg(4, 3601),
  ];
  const sessions = sessionsFor(rows);
  const before = backlog(sessions, head(5400), open(rows), new Set());
  assert.equal(before.active, 4);
  assert.equal(before.waiting, 0);
  const after = backlog(sessions, head(5401), open(rows), new Set([1]));
  assert.deepEqual(after, {
    captured: 4,
    active: 1,
    closed: 3,
    waiting: 3,
    groups: 1,
    age: 1,
    distinct: 3,
    missing: 2,
  });
});

test("the oracle rejects duplicate, missing, out-of-order, early and partially settled transfers", () => {
  const a = leg(1, 0),
    b = leg(2, 10);
  const sessions = sessionsFor([a, b]),
    ready = new Set([1, 2]);
  assert.throws(() => sessionsFor([a, a]), /Duplicate/);
  assert.throws(() => sessionsFor([b, a]), /order/);
  assert.throws(
    () => backlog(sessions, head(1900), open([a]), ready),
    /Missing/,
  );
  const statuses = open([a, b]).set(key(a), "expired");
  assert.throws(() => backlog(sessions, head(1900), statuses, ready), /Split/);
  statuses.set(key(b), "expired");
  assert.throws(() => backlog(sessions, head(1810), statuses, ready), /Early/);
  assert.throws(
    () => backlog(sessions, head(1811), statuses, new Set([1])),
    /without evidence/,
  );
});

function local(t) {
  const f = fixture(),
    previous = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previous;
    f.db.close();
  });
  return f;
}

function log(l) {
  return {
    ...mint(l.token, l.block),
    transactionHash: l.tx,
    logIndex: hex(l.idx),
    blockTimestamp: hex(l.ts),
    topics: [transfer, l.sender, l.recipient, topic(l.token)],
  };
}

test("65 pairs moving the same token exhaust a pair page with only one lookup", async (t) => {
  const { tick, DB, one } = local(t);
  const rows = Array.from({ length: 65 }, (_, i) =>
    leg(i, time - 2000, 88, 400 + i, 401 + i),
  );
  const sessions = sessionsFor(rows);
  await tick(rows.map(log), start + 70);
  const first = await observe(DB, sessions, head(time + 70));
  assert.deepEqual(
    [first.lookups, first.settled, first.missing, first.waiting],
    [1, 64, 0, 1],
  );
  await tick([], start + 70);
  const last = await observe(DB, sessions, head(time + 70), first);
  assert.deepEqual([last.lookups, last.settled, last.waiting], [0, 1, 0]);
  assert.equal(
    one("SELECT direct_transfer_count n FROM collection_trade_stats").n,
    65,
  );
});

test("101 distinct tokens on one pair make progress without publishing a partial session", async (t) => {
  const { tick, DB, one, options } = local(t);
  const rows = Array.from({ length: 101 }, (_, i) =>
    leg(i, time - 2000, i + 101),
  );
  const sessions = sessionsFor(rows);
  let prior;
  for (const missing of [76, 51, 26, 1, 0, 0]) {
    if (missing === 0 && prior.missing === 1)
      options.failAfter = "INSERT INTO member_trade_stats";
    await tick(prior ? [] : rows.map(log), start + 101);
    prior = await observe(DB, sessions, head(time + 101), prior);
    assert.equal(prior.missing, missing);
    assert.equal(prior.minimumMissing, missing);
    assert.equal(prior.waiting, missing ? 101 : 0);
    assert.equal(
      one("SELECT count(*) n FROM collection_trade_stats").n,
      missing ? 0 : 1,
    );
  }
  assert.equal(prior.attempts, 101);
  assert.equal(
    one("SELECT direct_transfer_count n FROM collection_trade_stats").n,
    101,
  );
});
