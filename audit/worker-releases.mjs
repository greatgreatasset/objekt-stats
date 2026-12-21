// Run after building. Only synthetic transfers, disposable D1 and R2, and
// intercepted requests. No credentials, production bindings or source DB.
import assert from "node:assert/strict";
import { sandbox, migrate, unavailable } from "./worker-local.mjs";
import { fingerprint } from "./site-template.mjs";
import {
  hex,
  mint,
  seed,
  start,
  topic,
  transfer,
} from "../apps/web/test/live-fixture.mjs";
import { toApolloSlug } from "../packages/stats/src/apollo.ts";

const names = ["SeoYeon", "HyeRin", "JiWoo", "ChaeYeon", "YooYeon", "SooMin"];
const cards = new Map(),
  logs = [];
const timestamp = 1797552000;
function add(member, collection, block, wallet, cls = "Double") {
  const id = logs.length + 1;
  cards.set(id, {
    artist: "tripleS",
    season: "Replay",
    member,
    collection,
    class: cls,
  });
  logs.push({
    ...mint(id, start + block, wallet),
    logIndex: hex(id),
    blockTimestamp: hex(timestamp + block),
  });
}
// A later 150-wallet release has the opposite winner. Its first comparison
// must be created on promotion of 311Z, and removed on demotion.
add(names[0], "101Z", 0, 900, "First");
for (let i = 0; i < 150; i++)
  add(names[i < 55 ? 0 : 1 + (i % 5)], "311Z", 1, i + 1);
for (let i = 0; i < 150; i++)
  add(names[i < 55 ? 1 : [0, 2, 3, 4, 5][i % 5]], "312Z", 2, i + 1);
for (const no of ["331Z", "332Z", "333Z"]) add(names[0], no, 3, 17);
add(names[1], "331Z", 3, 18);
add("S1 x S2", "601Z", 3, 500, "Unit");
add("tripleS", "390Z", 3, 501, "Group");
add(names[0], "340Z", 4, 503);
add(names[0], "341Z", 4, 504);
const head = start + 5;
const responses = new Map();
const slug = (name, no) => toApolloSlug("Replay", name, no);
const group = "triples-replay-dco-311z";
const next = "triples-replay-dco-312z";
const solo = "triples-replay-solo-seoyeon-release";
const old = "triples-replay-solo-seoyeon-332z";
const shop = "Sold on the COSMO app shop. Select your member.";
function configure(phase) {
  responses.clear();
  for (const { member, collection } of cards.values()) {
    const id = slug(member, collection);
    let event = "sale-" + collection.toLowerCase(),
      description = shop;
    if (collection === "311Z" && phase === "pass")
      description = "Gifted to COSMO Talk Pass+ subscribers";
    if (["331Z", "332Z", "333Z"].includes(collection))
      event = member.toLowerCase() + "-release";
    if (collection === "340Z")
      description = "Gifted to COSMO Talk Pass+ subscribers";
    if (collection === "341Z") description = "Sold on the COSMO app shop.";
    if (phase === "unknown" && collection !== "312Z") continue;
    responses.set(id, {
      total: 150,
      transferable: 150,
      data: {
        collectionId: id,
        description,
        event: { slug: event, name: event, eventType: "shop" },
      },
    });
  }
}
let requests = 0;
async function outbound(req) {
  const url = new URL(req.url);
  const id = url.pathname.split("/").at(-1);
  if (
    url.hostname === "api.cosmo.fans" &&
    url.pathname.includes("/nft-metadata/")
  ) {
    const attrs = cards.get(Number(id));
    if (!attrs) return unavailable();
    return Response.json({
      attributes: Object.entries(attrs).map(([trait_type, value]) => ({
        trait_type,
        value,
      })),
    });
  }
  if (
    url.hostname === "apollo.cafe" &&
    url.pathname.includes("/api/objekts/metadata/")
  ) {
    requests++;
    const payload = responses.get(id);
    return payload
      ? Response.json(payload)
      : new Response(null, { status: 404 });
  }
  if (url.hostname !== "base.invalid") return unavailable();
  const { method, params } = await req.json();
  if (method === "eth_blockNumber") return Response.json({ result: hex(head) });
  if (method === "eth_getBlockByNumber") {
    const n = Number(params[0]);
    return Response.json({
      result: {
        number: hex(n),
        timestamp: hex(timestamp + n - start),
        hash: topic(n),
      },
    });
  }
  if (method === "eth_getLogs" && params[0].topics[0] === transfer)
    return Response.json({
      result: logs.filter(
        (l) =>
          Number(l.blockNumber) >= Number(params[0].fromBlock) &&
          Number(l.blockNumber) <= Number(params[0].toBlock),
      ),
    });
  return unavailable();
}
const value = async (db, sql, ...args) =>
  (
    await db
      .prepare(sql)
      .bind(...args)
      .raw()
  )[0]?.[0];
async function setup({ db }) {
  await migrate(db);
  await db.batch(
    seed
      .split(";")
      .filter((s) => s.trim())
      .map((s) => db.prepare(s)),
  );
  for (let i = 2; i < names.length; i++)
    await db
      .prepare("INSERT INTO members VALUES(?,?,?,?,?,?,?,?,?)")
      .bind(
        "s" + (i + 1),
        "triples",
        "S" + (i + 1),
        i + 1,
        names[i],
        names[i],
        names[i],
        "#ffffff",
        "2022-05-01",
      )
      .run();
}
async function step(ctx, outcome = "ok") {
  requests = 0;
  const result = await ctx.tick();
  assert.equal(result.outcome, outcome);
  assert(requests <= 5);
}
async function drain(ctx) {
  for (let i = 0; i < 16; i++) {
    await step(ctx);
    const n = await value(
      ctx.db,
      `SELECT count(*) FROM release_reviews
      WHERE dirty OR credit_pending OR retry_at<=unixepoch()`,
    );
    if (!n) return;
  }
  assert.fail("Release queue did not drain");
}
async function digest(db) {
  const tables = {};
  for (const name of [
    "sale_rounds",
    "sale_round_collections",
    "sale_round_member_stats",
    "collections",
    "collection_daily_mints",
    "live_mint_events",
    "live_round_buyers",
    "seasonal_wallet_leaderboard",
    "seasonal_leaderboard_cutoffs",
  ]) {
    const fields = (
      await db.prepare("PRAGMA table_info(" + name + ")").all()
    ).results
      .map((c) => c.name)
      .filter((k) => k !== "updated_at");
    const rows = await db
      .prepare("SELECT " + fields.join(",") + " FROM " + name)
      .raw();
    tables[name] = fingerprint(rows.map((r) => JSON.stringify(r)).sort());
  }
  return tables;
}
async function verify(ctx, phase) {
  const { db } = ctx;
  const count = (sql, ...args) => value(db, sql, ...args);
  assert.equal(
    await count("SELECT sum(total_mints) FROM sale_rounds"),
    logs.length,
  );
  assert.equal(
    await count("SELECT sum(mint_count) FROM collection_daily_mints"),
    logs.length,
  );
  assert.equal(
    await count("SELECT count(*) FROM collections"),
    await count("SELECT count(*) FROM sale_round_collections"),
  );
  assert.equal(
    await count(
      "SELECT count(*) FROM (SELECT collection_slug FROM sale_round_collections GROUP BY 1 HAVING count(*)<>1)",
    ),
    0,
  );
  assert.equal(
    await count(
      "SELECT count(*) FROM sale_rounds WHERE participating_members=0 AND include_in_popularity=0",
    ),
    2,
  );
  assert.equal(await count("SELECT count(*) FROM pragma_foreign_key_check"), 0);
  assert.equal(
    await count(
      "SELECT count(*) FROM release_reviews WHERE dirty OR credit_pending",
    ),
    0,
  );
  const distribution = await count(
    "SELECT sale_mechanic FROM sale_rounds WHERE slug=?",
    group,
  );
  assert.equal(
    distribution,
    { unknown: "unverified", shop: "member_select", pass: "subscription" }[
      phase
    ],
  );
  assert.equal(
    await count(
      "SELECT include_in_popularity FROM sale_rounds WHERE slug=?",
      group,
    ),
    Number(phase === "shop"),
  );
  assert.equal(
    await count(
      "SELECT count(*) FROM sale_round_member_stats WHERE round_slug=? AND rank_delta_prev IS NOT NULL",
      next,
    ),
    phase === "shop" ? 6 : 0,
  );
  assert.equal(
    await count(
      "SELECT sum(wallet_applied) FROM live_mint_events WHERE collection_slug LIKE '%-311z'",
    ),
    phase === "shop" ? 150 : 0,
  );
  assert.equal(
    await count("SELECT sum(objekt_count) FROM seasonal_wallet_leaderboard"),
    await count("SELECT sum(wallet_applied)+1 FROM live_mint_events"),
  );
  assert.equal(
    await count(
      "SELECT sum(objekt_total_eligible) FROM seasonal_leaderboard_cutoffs",
    ),
    await count("SELECT sum(objekt_count) FROM seasonal_wallet_leaderboard"),
  );
  if (phase !== "unknown") {
    assert.equal(
      await count("SELECT total_mints FROM sale_rounds WHERE slug=?", solo),
      3,
    );
    assert.equal(
      await count("SELECT unique_buyers FROM sale_rounds WHERE slug=?", solo),
      1,
    );
    assert.equal(
      await count(
        "SELECT count(*) FROM sale_rounds WHERE slug LIKE '%-solo-%-release'",
      ),
      2,
    );
    assert.equal(
      await count(
        "SELECT count(*) FROM sale_rounds r JOIN sale_round_collections x ON r.slug=x.round_slug WHERE sale_mechanic='subscription' AND x.collection_slug LIKE '%-340z'",
      ),
      1,
    );
  }
  return digest(db);
}
await sandbox(async ({ run }) => {
  await run(null, unavailable, setup, "empty");
  configure("unknown");
  // A mismatched ID and malformed JSON fields cannot promote a card.
  responses.set(slug(names[0], "311Z"), {
    data: { collectionId: "other", description: shop },
  });
  responses.set(slug(names[1], "311Z"), {
    data: { collectionId: slug(names[1], "311Z"), description: 123 },
  });
  const initial = await run(
    "empty",
    outbound,
    async (ctx) => {
      await drain(ctx);
      assert(
        (await value(
          ctx.db,
          "SELECT count(*) FROM release_reviews WHERE attempts>=2",
        )) > 5,
      );
      return verify(ctx, "unknown");
    },
    "unknown",
  );
  configure("shop");
  await run(
    "unknown",
    outbound,
    async (ctx) => {
      const { db } = ctx;
      await db
        .prepare("UPDATE release_reviews SET retry_at=0 WHERE attempts>0")
        .run();
      await db
        .prepare(
          `CREATE TRIGGER stop_release BEFORE INSERT ON sale_rounds
      BEGIN SELECT RAISE(ABORT,'drill_release_stop'); END`,
        )
        .run();
      await step(ctx, "exception");
      assert.deepEqual(await digest(db), initial);
      assert(
        (await value(db, "SELECT count(*) FROM release_reviews WHERE dirty")) >
          0,
      );
      await db.prepare("DROP TRIGGER stop_release").run();
    },
    "stopped",
  );
  const paid = await run(
    "stopped",
    outbound,
    async (ctx) => {
      await drain(ctx);
      const published = await verify(ctx, "shop");
      await step(ctx);
      assert.deepEqual(await digest(ctx.db), published);
      assert.equal(
        await value(
          ctx.db,
          `SELECT x.round_slug FROM release_aliases a
      JOIN sale_round_collections x USING(collection_slug) WHERE a.slug=?`,
          old,
        ),
        solo,
      );
      const res = await ctx.fetch("/rounds/" + old);
      assert(
        [301, 302, 307, 308].includes(res.status),
        "Old slug response " + res.status,
      );
      assert.equal(
        new URL(res.headers.get("location"), "http://localhost").pathname,
        "/rounds/" + solo,
      );
      const split = await ctx.fetch("/rounds/triples-replay-dco-331z");
      assert.equal(split.status, 200);
      const html = await split.text();
      assert.match(html, /This release was split/);
      assert(
        html.includes(solo) &&
          html.includes("triples-replay-solo-hyerin-release"),
      );
      const unit = await ctx.fetch("/rounds/triples-replay-unit-601z");
      assert.equal(unit.status, 200);
      assert.match(await unit.text(), /Card Breakdown/);
      return published;
    },
    "paid",
  );
  // A clean replay with all evidence available from the outset must match
  // the interrupted path, including exact wallet overlaps and rolling stats.
  await run("empty", outbound, async (ctx) => {
    await drain(ctx);
    assert.deepEqual(await verify(ctx, "shop"), paid);
  });
  configure("pass");
  await run(
    "paid",
    outbound,
    async (ctx) => {
      const { db } = ctx;
      await db
        .prepare(
          "UPDATE release_reviews SET retry_at=0 WHERE collection_slug LIKE '%-311z'",
        )
        .run();
      await db
        .prepare(
          `CREATE TRIGGER stop_reversal BEFORE UPDATE OF wallet_applied ON live_mint_events
      WHEN new.wallet_applied=0 BEGIN SELECT RAISE(ABORT,'drill_reversal_stop'); END`,
        )
        .run();
      await step(ctx, "exception");
      const stopped = await digest(db);
      for (const t of [
        "live_mint_events",
        "seasonal_wallet_leaderboard",
        "seasonal_leaderboard_cutoffs",
      ])
        assert.equal(stopped[t], paid[t]);
      assert(
        (await value(
          db,
          "SELECT count(*) FROM release_reviews WHERE credit_pending",
        )) > 0,
      );
      await db.prepare("DROP TRIGGER stop_reversal").run();
    },
    "reversing",
  );
  const changed = await run("reversing", outbound, async (ctx) => {
    await drain(ctx);
    return verify(ctx, "pass");
  });
  await run("empty", outbound, async (ctx) => {
    await drain(ctx);
    assert.deepEqual(await verify(ctx, "pass"), changed);
  });
  // Restore to separate bindings and check both prior states before and after restart.
  for (const [backup, expected] of [
    ["unknown", initial],
    ["paid", paid],
  ]) {
    responses.clear();
    await run(backup, outbound, async (ctx) => {
      assert.deepEqual(await digest(ctx.db), expected);
      await step(ctx);
      assert.deepEqual(await digest(ctx.db), expected);
    });
  }
  assert.equal(
    fingerprint(paid),
    "805b13806baae40bcd20ad98254c1b287153d1455476848f0e1aec30b73dac0c",
  );
  assert.equal(
    fingerprint(changed),
    "d8cb6ac4bde55be9c260fecba96a83ac3e45c57523235b5d7072de0b8febf354",
  );
  console.log(
    "Release replay and rollback matched",
    logs.length,
    fingerprint(paid),
    fingerprint(changed),
  );
});
