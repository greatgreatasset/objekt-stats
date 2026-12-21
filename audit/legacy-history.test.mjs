import { test } from "node:test";
import assert from "node:assert/strict";
import { historicalGravityNote } from "../apps/web/src/lib/gravity-history.ts";
import { replay } from "./gravity-history.mjs";
import { population, replayTransfers } from "./trade-replay.mjs";
import { restore } from "./trade-restore.mjs";
import { DatabaseSync } from "node:sqlite";

test("repeated reveals consume positions without filling other gaps", () => {
  const a = { hash: "first", offset: 0, candidateIds: [0, 1] };
  const votes = [1, 2, 3, 4].map((amp) => ({ comoAmount: amp }));
  const x = replay(votes, [a, { ...a, hash: "second" }]);
  assert.deepEqual(x.executed, [2, 4]);
  assert.deepEqual(x.unique, [1, 2]);
  assert.deepEqual(x.missing, [2, 3]);
  assert.deepEqual(
    x.overlaps.map((o) => o.pos),
    [0, 1],
  );
  assert.throws(
    () => replay(votes, [a, { ...a, candidateIds: [1, 1] }]),
    /inconsistent/,
  );
  assert.throws(() => replay(votes, [{ ...a, offset: 3 }]), /out of range/);
  assert.deepEqual(
    replay(votes, [{ ...a, candidateIds: [0, 1, 0, 1] }]).missing,
    [],
  );
});
test("event explanations require matching snapshots and preserve every outcome flag", () => {
  for (const [gravityId, first, official, amounts, totalVotes] of [
    [2, 1, 10758, [2371, 1992, 2351, 4044], 1271],
    [3, 59, 57340, [6793, 5128, 5151, 8920, 6057, 7264, 18027], 3833],
  ]) {
    const group = amounts.map((totalComo, i) => ({
      chain: "polygon",
      artistId: "triples",
      gravityId,
      cosmoPollId: first + i,
      onChainPollId: gravityId === 2 ? i : first + i,
      officialTotalComo: i === 0 ? official : null,
      totalComo,
      finalized: false,
      totalVotes,
      revealedVotes: totalVotes - (gravityId === 3 ? 20 : 0),
      revealedComo: totalComo - (gravityId === 3 ? 29 : 0),
    }));
    const poll = group[0],
      before = JSON.stringify(group);
    assert.match(
      historicalGravityNote(poll, group),
      gravityId === 2 ? /four days/ : /29 COMO/,
    );
    assert.equal(historicalGravityNote(poll, group.slice(0, -1)), null);
    assert.equal(
      historicalGravityNote(
        { ...poll, officialTotalComo: poll.totalComo },
        group,
      ),
      null,
    );
    assert.equal(
      historicalGravityNote({ ...poll, chain: "base" }, group),
      null,
    );
    assert.equal(
      historicalGravityNote({ ...poll, revealedVotes: 10 }, group),
      null,
    );
    assert.equal(JSON.stringify(group), before);
  }
});

const wallet = (n) => "0x" + n.toString(16).padStart(40, "0");
const transfer = (time, id, from, to, card, paired = 0) => [
  time,
  time,
  0,
  id,
  "0x" + id.toString(16).padStart(64, "0"),
  wallet(from),
  wallet(to),
  card,
  "polygon-triples",
  paired,
];
const meta = new Map(
  [1, 2].map((i) => [
    i,
    {
      slug: "card" + i,
      memberId: "s" + i,
      season: "Atom01",
      artist: "triples",
      objektClass: "First",
      collectionNo: "101Z",
      onOffline: "online",
    },
  ]),
);
test("direct day, session day, historical scope and Base overlap remain distinct", () => {
  const p = population();
  const rows = [
    transfer(86390, 5, 1, 2, 1),
    transfer(86410, 6, 2, 1, 2),
    transfer(86411, 7, 2, 1, 2),
  ];
  const past = replayTransfers(p, "abstract", "abstract", rows, meta, 99999);
  assert.equal(past.sessions, 1);
  assert.equal(past.legs, 3);
  assert.equal(p.buckets.get("day|triples|1970-01-01").people.size, 0);
  assert.equal(p.buckets.get("day|triples|1970-01-02").people.size, 2);
  for (const scope of [
    "member-over|s1",
    "member-ed|s1",
    "card-ed|card1",
    "card-over|card1",
  ])
    assert.equal(p.buckets.get(scope).people.get(p.actors.get(wallet(2))), 8);
  replayTransfers(
    p,
    "base",
    "base",
    [transfer(90001, 8, 1, 3, 1), transfer(90002, 9, 3, 1, 2)],
    meta,
    99999,
  );
  const users = p.buckets.get("member|s1").people;
  assert.equal(users.size, 3);
  assert.equal(users.get(p.actors.get(wallet(1))), 24);
  assert.equal(users.get(p.actors.get(wallet(3))), 16);
});
test("exact cutoff, unknown metadata, duplicate contract positions and late arrivals fail closed", () => {
  const p = population(),
    rows = [transfer(10, 1, 1, 2, 1), transfer(1810, 2, 2, 1, 2)];
  assert.equal(
    replayTransfers(p, "polygon", "polygon", rows, meta, 3610).open,
    2,
  );
  assert.equal(
    replayTransfers(p, "polygon", "polygon", rows, meta, 3611).legs,
    2,
  );
  assert.equal(
    replayTransfers(
      p,
      "polygon",
      "polygon",
      [rows[0], transfer(20, 4, 2, 1, 2, 1)],
      meta,
      4000,
    ).held,
    2,
  );
  assert.equal(
    replayTransfers(
      p,
      "polygon",
      "polygon",
      [rows[0], transfer(20, 4, 2, 1, 9)],
      meta,
      4000,
    ).held,
    2,
  );
  assert.equal(
    replayTransfers(
      p,
      "base",
      "base",
      [rows[0], transfer(1811, 4, 2, 1, 2)],
      meta,
      4000,
    ).sessions,
    0,
  );
  assert.throws(
    () => replayTransfers(p, "base", "base", rows.toReversed(), meta, 4000),
    /order/,
  );
});
test("restoration rejects a different aggregate before writing", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE trade_participants(scope,bucket,wallet); ATTACH ':memory:' AS proof;
    CREATE TABLE proof.comparison(pass,expected,n,sessions_diff,legs_diff,direct_diff);
    INSERT INTO proof.comparison VALUES('archive',4,3,0,0,0)`);
    assert.throws(() => restore(db, "archive"), /Different aggregate/);
    assert.throws(() => restore(db, "base"), /Unknown generation/);
    assert.equal(
      db.prepare("SELECT count(*) n FROM trade_participants").get().n,
      0,
    );
  } finally {
    db.close();
  }
});
