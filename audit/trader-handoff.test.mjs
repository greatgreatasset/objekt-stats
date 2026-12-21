import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import {
  fixture,
  mint,
  topic,
  start,
  hex,
  transfer,
  time,
} from "../apps/web/test/live-fixture.mjs";
import { fit, forceMappings, exchange, groupTokens } from "./direct-model.mjs";
import { assertBoundary, queueRow } from "./trade-proof.mjs";
import { verifyMembers } from "./trade-compare.mjs";
import { iso } from "./trade-extension.mjs";

const make = (tokenId, slug = "card", day = "01") => ({
  tokenId,
  slug,
  artist: "triples",
  transferredAt: "2026-11-" + day + "T12:00:00Z",
});
test("the prefix fit cannot split a token or choose arbitrarily between equally plausible prior mappings", () => {
  const tokens = groupTokens([
    make(4),
    make(2),
    make(2),
    make(1),
    make(3, "other"),
  ]);
  const result = fit(
    tokens,
    new Map([
      ["card", 2],
      ["other", 1],
    ]),
  );
  assert.deepEqual(
    result.exceptions.map((t) => t.id),
    [1],
  );
  assert.deepEqual(
    result.omitted.map((t) => t.id),
    [2, 3],
  );
  assert.equal(result.next, 4);
  assert.throws(
    () =>
      fit(
        groupTokens([make(1), make(2), make(3, "other"), make(3, "other")]),
        new Map([
          ["card", 1],
          ["other", 2],
        ]),
      ),
    /Indistinguishable/,
  );
});
test("token weights and UTC date constraints imply assignments without a token cutoff", () => {
  const tokens = groupTokens([
    make(1),
    make(1),
    make(2),
    make(3, "b", "02"),
    make(4, "b", "03"),
  ]);
  const counts = new Map([
    ["card", 2],
    ["b", 1],
  ]);
  const only = forceMappings(tokens, counts);
  assert.equal(only.get(1), true);
  assert.equal(only.get(2), false);
  assert.equal(only.has(3), false);
  const all = forceMappings(
    tokens,
    counts,
    new Map([
      ["triples|2026-11-01", 2],
      ["triples|2026-11-03", 1],
    ]),
  );
  assert.equal(all.get(3), false);
  assert.equal(all.get(4), true);
  assert.throws(
    () => forceMappings(tokens, new Map([["card", 4]])),
    /Inconsistent/,
  );
  const pair = exchange(
    groupTokens([
      make(1),
      make(2, "card", "02"),
      make(3, "b", "02"),
      make(4, "b"),
    ]),
    new Set([1, 3]),
  );
  assert.equal(pair.length, 1);
  assert.deepEqual(pair[0].remove.sort(), [1, 3]);
  assert.deepEqual(pair[0].add.sort(), [2, 4]);
});
test("handoff rejects a shifted time, partial or wrong block, missing leg and altered counterparty", () => {
  const h = { height: 123, time, hash: topic(44) },
    cursor = {
      block: 123,
      height: 123,
      stamp: iso(time),
      hash: h.hash,
      complete: 1,
    };
  const l = {
    idx: 1,
    tx: topic(2),
    sender: "a",
    recipient: "b",
    token: 3,
    ts: time - 10,
    block: 101,
  };
  assertBoundary(cursor, h, [queueRow(l)], [l]);
  for (const change of [
    { height: 122 },
    { block: 124 },
    { hash: topic(45) },
    { complete: 0 },
    { stamp: iso(time + 1) },
  ]) {
    assert.throws(() =>
      assertBoundary({ ...cursor, ...change }, h, [queueRow(l)], [l]),
    );
  }
  assert.throws(() => assertBoundary(cursor, h, [], [l]), /Inconsistent/);
  assert.throws(
    () => assertBoundary(cursor, h, [queueRow({ ...l, sender: "other" })], [l]),
    /Inconsistent/,
  );
});
test("a same-size substitution cannot pass membership verification", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE trade_participants(scope,bucket,wallet)");
    const a = "0x" + "1".repeat(40);
    db.prepare("INSERT INTO trade_participants VALUES('card','c',?)").run(a);
    const model = {
      expected: new Map([
        [
          "card|c",
          { n: 1, digest: createHash("sha256").update(a).digest("hex") },
        ],
      ]),
      summary: { after: 1 },
    };
    verifyMembers(db, model);
    db.prepare("UPDATE trade_participants SET wallet=?").run(
      "0x" + "2".repeat(40),
    );
    assert.throws(() => verifyMembers(db, model), /Wallet set changed/);
  } finally {
    db.close();
  }
});
function local(t) {
  const f = fixture(),
    old = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = old;
    f.db.close();
  });
  return f;
}
function leg(i, age, reverse = false) {
  const a = topic(1111),
    b = topic(2222),
    id = 100 + i;
  return {
    ...mint(id, start + i),
    blockTimestamp: hex(time - age),
    topics: [transfer, reverse ? b : a, reverse ? a : b, topic(id)],
  };
}
test("a new exchange cannot keep the previous closed session open, including after a failed batch", async (t) => {
  const { tick, options, one } = local(t);
  const logs = [leg(0, 2500), leg(1, 2490, true), leg(2, 30), leg(3, 20, true)];
  options.fail = "INSERT INTO daily_trade_stats";
  await tick(logs, start + 6);
  const count = () =>
    one("SELECT count(*) n FROM pending_p2p_transfers WHERE status='open'").n;
  assert.equal(count(), 4);
  options.fail = "";
  await tick([], start + 7);
  assert.equal(count(), 2);
  assert.equal(one("SELECT traded_count n FROM collection_trade_stats").n, 2);
  assert.equal(
    one("SELECT count(*) n FROM trade_token_evidence WHERE token_id>=102").n,
    0,
  );
  await tick([], start + 1801);
  assert.equal(count(), 0);
  assert.equal(one("SELECT unique_traders n FROM collection_trade_stats").n, 2);
  assert.equal(one("SELECT trade_sessions n FROM collection_trade_stats").n, 2);
});
test("the one-hour span is inclusive and an exact 30-minute gap is not a split", async (t) => {
  const { tick, one } = local(t);
  const logs = [
    leg(0, 5400),
    leg(1, 3600, true),
    leg(2, 1800),
    leg(3, 1799, true),
  ];
  await tick(logs, start + 5);
  assert.equal(
    one("SELECT count(*) n FROM pending_p2p_transfers WHERE status='open'").n,
    1,
  );
  assert.equal(one("SELECT traded_count n FROM collection_trade_stats").n, 3);
  await tick([], start + 6);
  assert.equal(
    one("SELECT direct_transfer_count n FROM collection_trade_stats").n,
    4,
  );
});
test("weighted exchange rates keep per-leg precision across settlements", async (t) => {
  const { tick, one } = local(t);
  await tick(
    [leg(0, 6000), leg(1, 5999, true), leg(2, 5998, true), leg(3, 5997, true)],
    start + 5,
  );
  await tick([leg(6, 2000), leg(7, 1999, true)], start + 8);
  for (const table of ["collection", "member"]) {
    const r = one("SELECT * FROM " + table + "_trade_stats");
    assert.equal(r.traded_count, 6);
    assert.equal(r.trade_sessions, 2);
    const expected = (3 + 3 * 0.3333 + 2) / 6;
    assert(Math.abs(r.avg_exchange_rate - expected) < 1e-10);
    assert(Math.abs(r.same_class_avg_rate - expected) < 1e-10);
  }
});

test("direct-only rows retain the neutral rate when a later gift arrives", async (t) => {
  const { tick, one } = local(t);
  await tick([leg(0, 6000), leg(1, 2000)], start + 5);
  await tick([], start + 6);
  for (const table of ["member", "collection"]) {
    const row = one("SELECT * FROM " + table + "_trade_stats");
    assert.equal(row.direct_transfer_count, 2);
    assert.equal(row.traded_count, 0);
    assert.equal(row.avg_exchange_rate, 1);
  }
});
