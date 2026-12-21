import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import {
  BASE_OBJEKT_CONTRACT,
  GRAVITY_CONTRACTS,
  decodeAbstractRevealCalldata,
} from "@objekt-stats/stats";
import { hex, transfer } from "../apps/web/test/live-fixture.mjs";
import { duration, generate, height, provider } from "./mixed-fixture.mjs";
import { clear, offeredMinute, recovery } from "./mixed-play.mjs";
import { sessionsFor } from "./trade-backlog.mjs";

const fixture = generate();

test("the surge overlaps two large, complete swaps, a partial mint block and both Gravity limits", () => {
  const { frames, trades } = fixture;
  const delta = (name) => frames[51][name] - frames[50][name];
  assert.deepEqual(
    ["mints", "spins", "polls", "reveals"].map(delta),
    [440, 161, 5, 20],
  );
  const big = sessionsFor(trades).filter((s) => s.legs.length > 2);
  assert.equal(big.length, 2);
  for (const s of big) {
    assert.equal(s.legs.length, 60);
    assert.equal(new Set(s.legs.map((l) => l.mid + "|" + l.number)).size, 16);
    assert.equal(
      s.legs.filter((l) => l.sender === s.legs[0].sender).length,
      30,
    );
    assert.equal(s.legs[0].minute + 31, 51);
  }
  assert.equal(frames[duration].legs - frames[duration - 31].legs, 465);
});

test("the provider keeps contract ranges separate and restores the withheld reveal at its actual offset", async () => {
  const run = { minute: 35, reads: { bodies: 0 }, fail: { reveal: true } };
  const service = provider(fixture, run);
  const rpc = async (method, q) =>
    (
      await (
        await service(
          new Request("https://base.invalid", {
            method: "POST",
            body: JSON.stringify({ method, params: [q] }),
          }),
        )
      ).json()
    ).result;
  const range = { fromBlock: hex(height(34) + 1), toBlock: hex(height(35)) };
  const transfers = await rpc("eth_getLogs", {
    ...range,
    address: BASE_OBJEKT_CONTRACT,
    topics: [transfer],
  });
  assert.deepEqual(transfers, fixture.frames[35].transfers);
  const gravity = await rpc("eth_getLogs", {
    ...range,
    address: GRAVITY_CONTRACTS.BASE_GRAVITY,
    topics: [],
  });
  assert.deepEqual(gravity, fixture.frames[35].gravity);
  const last = gravity.at(-2).transactionHash;
  assert.equal(await rpc("eth_getTransactionByHash", last), null);
  run.fail.reveal = false;
  const decoded = decodeAbstractRevealCalldata(
    (await rpc("eth_getTransactionByHash", last)).input,
  );
  assert.equal(decoded.offset, 288);
  assert.deepEqual(
    decoded.candidateIds,
    fixture.polls[34].votes.slice(288).map((v) => v.choice),
  );
  assert.equal(run.reads.bodies, 2);
  assert.equal(
    (await service(new Request("https://unrecorded.invalid"))).status,
    503,
  );
});

test("recovery uses the last outstanding item in each queue and isolates the second outage", () => {
  const t = Array.from({ length: 181 }, (_, i) => ({
    call: i + 1,
    minute: offeredMinute(i + 1, "restart"),
    mintsDue: 0,
    pollsDue: 0,
    tradesDue: 0,
  }));
  t[55].mintsDue = 1;
  t[65].pollsDue = 1;
  t[74].tradesDue = 1;
  t[178].pollsDue = 1;
  t[179].tradesDue = 1;
  assert.equal(recovery(t, "restart", (r) => !r.mintsDue).call, 57);
  assert.equal(recovery(t, "restart", clear).call, 76);
  assert.equal(recovery(t, "clean", clear).call, 181);
  assert.throws(() => recovery(t.slice(0, 180), "clean", clear), /recovery/);
  assert.equal(offeredMinute(50, "fast"), 100);
  assert.equal(offeredMinute(51, "fast"), 101);
  assert.equal(offeredMinute(131, "fast"), 180);
  for (const field of [
    "blanksDue",
    "rewardsDue",
    "dirty",
    "revealsDue",
    "gravityLag",
    "spinsDue",
    "partial",
  ])
    assert.equal(clear({ [field]: 1 }), false);
});

test("the wallet check counts a retained address once per artist and excludes unresolved inputs", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE spin_outcome_stats(artist_id,total_paired_spins,unique_spinners);
    CREATE TABLE processed_live_spins(input_artist_id,status,wallet);
    INSERT INTO spin_outcome_stats VALUES('triples',10,1),('artms',1,0);
    INSERT INTO processed_live_spins VALUES
      ('triples','paired','0xAB'),('triples','blank','0xab'),('triples','open','0xcd'),
      ('artms','paired','0xab'),(NULL,'blank','0x11');`);
  const query = db.prepare(
    readFileSync(new URL("spin-wallets.sql", import.meta.url), "utf8"),
  );
  query.setReturnArrays(true);
  assert.deepEqual(query.all(), [
    ["artms", 1, 1, 1, 0],
    ["triples", 2, 1, 10, 1],
  ]);
});
