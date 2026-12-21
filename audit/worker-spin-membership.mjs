// Local Worker only. Preserve the original November outcomes in two identical
// fixtures. The only difference before new activity is ARTMS address coverage.
import assert from "node:assert/strict";
import {
  hex,
  mint,
  spin,
  start,
  topic,
  transfer,
} from "../apps/web/test/live-fixture.mjs";
import { fingerprint } from "./site-template.mjs";
import { novemberSample, seedMembership } from "./spin-membership.mjs";
import { migrate, sandbox, unavailable } from "./worker-local.mjs";

const sample = await novemberSample();
const returning = sample.wallets[0];
const fresh = "0x" + topic(987654321).slice(-40);
assert(!sample.wallets.includes(fresh));

// Use unrelated synthetic tokens and another member so the disputed HeeJin
// and Choerry rows must stay exactly as recorded, even after the restart.
const stamp = 1797552000;
let head = start + 10;
const logs = [
  spin(101, start),
  mint(102, start + 1, BigInt(returning)),
  spin(103, start + 2),
  spin(104, start + 3),
];
for (const [i, log] of logs.entries()) {
  log.blockTimestamp = hex(stamp + i);
  if (i !== 1) log.topics[1] = topic(BigInt(i === 0 ? returning : fresh));
}
async function outbound(req) {
  const url = new URL(req.url);
  if (url.pathname.includes("/nft-metadata/")) {
    const attrs = {
      artist: "ARTMS",
      member: "HaSeul",
      class: "First",
      collection: "101Z",
      season: url.pathname.endsWith("/102") ? "Binary01" : "Divine02",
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
  } = await req.json();
  const reply = (result) => Response.json({ result });
  if (method === "eth_blockNumber") return reply(hex(head));
  if (method === "eth_getBlockByNumber")
    return reply({
      number: q,
      hash: topic(Number(q)),
      timestamp: hex(stamp + Number(q) - start),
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

async function setup({ db }) {
  await migrate(db, 25);
  const writes = [];
  for (const table of ["artists", "members"]) {
    for (const row of sample.roster[table]) {
      const values = Object.values(row);
      writes.push(
        db
          .prepare(
            `INSERT INTO ${table} VALUES(${values.map(() => "?").join(",")})`,
          )
          .bind(...values),
      );
    }
  }
  await db.batch([...writes, ...sample.inserts.map((sql) => db.prepare(sql))]);
  assert.equal(await migrate(db), 1);
}

async function savedRows(db) {
  const rows = await Promise.all([
    db.prepare("SELECT * FROM spin_outcome_stats ORDER BY artist_id").raw(),
    db
      .prepare("SELECT * FROM spin_member_outcome_stats ORDER BY member_id")
      .raw(),
    db.prepare("SELECT * FROM recent_notable_spins ORDER BY spin_key").raw(),
  ]);
  assert.deepEqual(
    rows.map((r) => r.length),
    [2, 29, 80],
  );
  const [summaries, members, feed] = rows;
  return { summaries, members, feed };
}

async function check({ db, fetch }, seeded, settled) {
  const final = settled === 3;
  const known = new Set(seeded ? sample.wallets : []);
  if (settled) known.add(returning);
  if (final) known.add(fresh);
  const stored = await db
    .prepare(
      "SELECT wallet FROM spin_wallets WHERE artist_id='artms' ORDER BY wallet",
    )
    .raw();
  assert.equal(fingerprint(stored.flat()), fingerprint([...known].sort()));
  const reported = seeded && final ? 333 : 332;
  const counts = await db
    .prepare(
      `SELECT artist_id,total_paired_spins,blank_count,fco_count,
    sco_count,premier_count,other_count,unique_spinners,outcomes,wallets
    FROM spin_outcome_stats JOIN spin_wallet_coverage USING(artist_id) ORDER BY artist_id`,
    )
    .raw();
  assert.deepEqual(counts, [
    [
      "artms",
      830 + settled,
      final ? 122 : 120,
      settled ? 705 : 704,
      6,
      0,
      0,
      reported,
      (seeded ? 830 : 0) + settled,
      known.size,
    ],
    ["triples", 30705, 2915, 27663, 89, 23, 15, 11033, 0, 0],
  ]);
  const response = await fetch("/spins?artist=artms");
  assert.equal(response.status, 200);
  const page = (await response.text()).replaceAll("<!-- -->", "");
  const label = `${830 + settled} settled Spins · ${seeded ? "" : "at least "}${reported} distinct wallet addresses`;
  assert(page.includes(label), "Missing page label: " + label);
  assert.equal(
    page.includes("Some earlier outcomes lack wallet records"),
    !seeded,
  );
  const lower = page.toLowerCase();
  assert(
    ![...sample.wallets, fresh].some((address) => lower.includes(address)),
    "Full address in page",
  );
  const status = final ? "blank" : "open";
  assert.deepEqual(
    await db
      .prepare(
        `SELECT token_id,status,reward_token_id
    FROM processed_live_spins ORDER BY token_id`,
      )
      .raw(),
    settled
      ? [
          [101, "paired", 102],
          [103, status, null],
          [104, status, null],
        ]
      : [],
  );
  assert.deepEqual(
    await db
      .prepare(
        "SELECT token_id,spin_reward,spin_input_season FROM live_mint_events",
      )
      .raw(),
    settled ? [[102, 1, "Divine02"]] : [],
  );
}

async function arrive(ctx, seeded) {
  head = start + 10;
  assert.equal((await ctx.tick()).outcome, "ok");
  await check(ctx, seeded, 1);
  head = start + 300;
}

async function finish(ctx, seeded, original) {
  for (let i = 0; i < 2; i++) {
    assert.equal((await ctx.tick()).outcome, "ok");
    await check(ctx, seeded, 3);
  }
  const { summaries, members, feed } = await savedRows(ctx.db);
  assert.deepEqual(summaries[1], original.summaries[1]);
  assert.deepEqual(feed, original.feed);
  for (const [i, row] of members.entries()) {
    const prior = original.members[i];
    if (prior[0] !== "artms-haseul") assert.deepEqual(row, prior);
    else
      assert.deepEqual(row.slice(2, 6), [
        prior[2] + 3,
        prior[3] + 1,
        prior[4] + 2,
        prior[5],
      ]);
  }
}

await sandbox(async ({ run }) => {
  const original = await run(
    null,
    outbound,
    async (ctx) => {
      await setup(ctx);
      await check(ctx, false, 0);
      return savedRows(ctx.db);
    },
    "november",
  );
  await run("november", outbound, async (ctx) => {
    await arrive(ctx, false);
    await finish(ctx, false, original);
  });
  await run(
    "november",
    outbound,
    async (ctx) => {
      const { db } = ctx;
      await seedMembership(db, sample);
      assert.deepEqual(await savedRows(db), original);
      await check(ctx, true, 0);
      await arrive(ctx, true);
      await db
        .prepare(
          `CREATE TRIGGER stop_wallet BEFORE INSERT ON spin_wallets
      BEGIN SELECT RAISE(ABORT,'drill_wallet_stop'); END`,
        )
        .run();
      assert.equal((await ctx.tick()).outcome, "exception");
      await check(ctx, true, 1);
      await db.prepare("DROP TRIGGER stop_wallet").run();
    },
    "interrupted",
  );
  await run("interrupted", outbound, async (ctx) => {
    await check(ctx, true, 1);
    await finish(ctx, true, original);
  });
  console.log(
    "ARTMS membership only: 830 inputs, 332 addresses. November reward held.",
  );
  console.log(
    "After three synthetic Spins and restart: 833 inputs, 333 addresses. Control: at least 332.",
  );
});
