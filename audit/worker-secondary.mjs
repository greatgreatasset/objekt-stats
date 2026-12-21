// Synthetic exchanges and votes. Persist the pending state, restart with
// a clean Worker and compare to uninterrupted processing at the same head.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sandbox, migrate, unavailable } from "./worker-local.mjs";
import {
  seed,
  start,
  hex,
  topic,
  transfer,
  mint,
} from "../apps/web/test/live-fixture.mjs";
import { GRAVITY_CONTRACTS, GRAVITY_SELECTORS } from "@objekt-stats/stats";
import { gravityLogs, word } from "./secondary-fixture.mjs";
const stamp = 1797552000;
const votes = gravityLogs().map((l) => ({
  ...l,
  blockTimestamp: hex(stamp),
  address: GRAVITY_CONTRACTS.BASE_GRAVITY,
}));
const swaps = Array.from({ length: 26 }, (_, i) => ({
  ...mint(600 + i),
  logIndex: hex(i + 40),
  blockTimestamp: hex(stamp),
  topics: [
    transfer,
    topic(i < 13 ? 123456 : 654321),
    topic(i < 13 ? 654321 : 123456),
    topic(600 + i),
  ],
}));
let interrupted = false;
async function service(req) {
  const url = new URL(req.url);
  if (url.pathname.includes("/nft-metadata/")) {
    const attrs = {
      artist: "tripleS",
      member: "SeoYeon",
      class: "First",
      season: "Divine02",
      collection: "101Z",
    };
    return Response.json({
      attributes: Object.entries(attrs).map(([trait_type, value]) => ({
        trait_type,
        value,
      })),
    });
  }
  if (url.hostname !== "base.invalid") return unavailable();
  const {
      method,
      params: [q],
    } = await req.json(),
    reply = (result) => Response.json({ result });
  if (method === "eth_blockNumber") return reply(hex(start + 2100));
  if (method === "eth_getBlockByNumber")
    return reply({
      number: q,
      hash: topic(Number(q)),
      timestamp: hex(stamp + Number(q) - start),
    });
  if (method === "eth_getLogs")
    return reply(
      Number(q.fromBlock) > start
        ? []
        : q.topics[0] === transfer
          ? swaps
          : votes,
    );
  if (method === "eth_getTransactionByHash") {
    const i = Number(q) - 101;
    return reply(
      interrupted
        ? null
        : {
            hash: q,
            to: GRAVITY_CONTRACTS.BASE_GRAVITY,
            blockNumber: hex(start),
            input:
              GRAVITY_SELECTORS.ABSTRACT_REVEAL +
              [1, 42, 128, i, 1, i < 10 ? 0 : 1, 0].map(word).join(""),
          },
    );
  }
  return unavailable();
}
async function setup(db) {
  await migrate(db);
  await db.batch(
    (
      seed +
      `
    INSERT INTO gravities(cosmo_id,artist_id,title,chain,start_at,end_at,fetched_at,updated_at)
    VALUES(1,'triples','Synthetic','base','2026-12-10','2026-12-18','2026-12-19','2026-12-19');
    INSERT INTO gravity_polls(cosmo_poll_id,gravity_id,artist_id,chain,on_chain_poll_id,title,start_at,end_at,official_total_como,updated_at)
    VALUES(42,1,'triples','base',42,'Synthetic','2026-12-10','2026-12-18',32,'2026-12-19');
    INSERT INTO gravity_poll_candidates(cosmo_poll_id,candidate_id,title,member_id)
    VALUES(42,0,'First','s1'),(42,1,'Second','s2');
  `
    )
      .split(";")
      .filter((s) => s.trim())
      .map((s) => db.prepare(s)),
  );
}
async function finish({ db, tick, health, fetch }) {
  interrupted = false;
  await tick();
  await tick();
  const status = (await health()).secondary;
  assert.equal(status.openBaseTransfers, 0);
  assert.equal(status.missingReveals, 0);
  assert.equal(status.incompletePolls, 0);
  const wallet = "0x" + topic(1).slice(-40);
  const summary = await (
    await fetch("/api/wallet/gravity?base=" + wallet)
  ).json();
  assert.equal(summary.summary.baseComoSpent, 2);
  assert.equal(summary.summary.abstractComoSpent, 0);
  const counts = await db
    .prepare(
      `SELECT
    (SELECT count(*) FROM gravity_live_votes) votes,
    (SELECT count(*) FROM gravity_wallet_poll_totals) histories,
    (SELECT count(*) FROM gravity_all_time_voters) people,
    (SELECT solo_total_como FROM gravity_member_stats WHERE member_id='s1') backing,
    (SELECT unique_traders FROM collection_trade_stats) traders,
    (SELECT traded_count FROM member_trade_stats) cards,
    (SELECT trade_sessions FROM daily_trade_stats) swaps`,
    )
    .first();
  assert.deepEqual(counts, {
    votes: 16,
    histories: 16,
    people: 16,
    backing: 20,
    traders: 2,
    cards: 26,
    swaps: 1,
  });
  const checks = readFileSync(
    new URL("secondary-reconcile.sql", import.meta.url),
    "utf8",
  )
    .replace(/^--.*$/gm, "")
    .split(";")
    .filter((q) => q.trim());
  assert.equal(checks.length, 9);
  for (const query of checks.slice(4))
    assert.deepEqual(await db.prepare(query).raw(), []);
  return counts;
}
await sandbox(async ({ run }) => {
  await run(
    null,
    service,
    async ({ db, tick, health }) => {
      await setup(db);
      interrupted = true;
      await tick();
      const status = (await health()).secondary;
      assert.equal(status.openBaseTransfers, 26);
      assert.equal(status.missingReveals, 16);
      assert.equal(status.incompletePolls, 1);
      assert.equal(
        await db
          .prepare("SELECT finalized FROM gravity_polls")
          .first("finalized"),
        0,
      );
    },
    "queued",
  );
  const restored = await run("queued", service, finish);
  const clean = await run(null, service, async (ctx) => {
    await setup(ctx.db);
    return finish(ctx);
  });
  assert.deepEqual(restored, clean);
  console.log("Restored and clean secondary results match", clean);
});
