import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { fixture, mint } from "./live-fixture.mjs";
import { createDb } from "@objekt-stats/db";
import { getRoundApolloSupply } from "../src/lib/server/apollo-service.ts";

// Substitute only the Worker environment. Exercise the actual route handlers.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return specifier === "cloudflare:workers"
      ? {
          url: "data:text/javascript,export const env = {}",
          shortCircuit: true,
        }
      : next(specifier, context);
  },
});
const { env } = await import("cloudflare:workers");
const gravity = (await import("../src/routes/api/wallet/gravity.ts")).Route
  .options.server.handlers.GET;
const enrich = (await import("../src/routes/api/wallet/apollo-enrich.ts")).Route
  .options.server.handlers.POST;
const resolve = (await import("../src/routes/api/wallet/resolve-tokens.ts"))
  .Route.options.server.handlers.POST;
hooks.deregister();

function setup(t) {
  const f = fixture();
  const original = globalThis.fetch;
  env.DB = f.DB;
  t.after(() => {
    globalThis.fetch = original;
    f.db.close();
    delete env.DB;
  });
  return f;
}
const post = (handler, body, content = "application/json") =>
  handler({
    request: new Request("https://local.invalid/", {
      method: "POST",
      headers: { "content-type": content },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  });
const token = () =>
  Response.json({
    attributes: Object.entries({
      artist: "tripleS",
      member: "SeoYeon",
      season: "Divine02",
      collection: "101Z",
      class: "First",
    }).map(([trait_type, value]) => ({ trait_type, value })),
  });
const apollo = () =>
  Response.json({
    total: 14,
    transferable: 14,
    data: {
      collectionId: "divine02-seoyeon-101z",
      description: "Sold on the COSMO app shop.",
      event: {
        eventType: "shop",
        slug: "divine02-shop",
        name: "Divine02 shop",
      },
    },
  });

test("Gravity requests cannot add or replace a leaderboard identity", async (t) => {
  const f = setup(t);
  const wallet = "0x" + "1".repeat(40);
  f.db
    .prepare(
      "INSERT INTO gravity_wallet_nicknames VALUES (?, 'From index', 'date')",
    )
    .run(wallet);
  globalThis.fetch = async () => Response.json({ result: "0x0" });
  for (const address of [wallet, "0x" + "2".repeat(40)]) {
    const res = await gravity({
      request: new Request(
        "https://local.invalid/?abstract=" + address + "&nickname=FromQuery",
      ),
    });
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).history, []);
  }
  assert.equal(f.one("SELECT count(*) n FROM gravity_wallet_nicknames").n, 1);
  assert.equal(
    f.one("SELECT nickname FROM gravity_wallet_nicknames").nickname,
    "From index",
  );
});

test("wallet Gravity separates the three chains and only searches a wallet on its own chain", async (t) => {
  const f = setup(t);
  globalThis.fetch = async () => Response.json({ result: "0x0" });
  const base = "0x" + "1".repeat(40),
    old = "0x" + "2".repeat(40);
  const ins = f.db.prepare(`INSERT INTO gravity_wallet_poll_totals
    (wallet,cosmo_poll_id,gravity_id,artist_id,chain,total_como,vote_count,voted_for_winner,first_vote_at,last_vote_at)
    VALUES(?,?,1,'triples',?,?,1,1,'2026-12-01','2026-12-02')`);
  ins.run(base, 1, "base", 7);
  ins.run(base, 2, "abstract", 100);
  ins.run(old, 3, "abstract", 5);
  ins.run(old, 4, "polygon", 3);
  const res = await gravity({
    request: new Request(
      "https://local.invalid/?base=" +
        base +
        "&abstract=" +
        old +
        "&polygon=" +
        old,
    ),
  });
  const data = await res.json();
  assert.equal(data.summary.baseComoSpent, 7);
  assert.equal(data.summary.abstractComoSpent, 5);
  assert.equal(data.summary.polygonComoSpent, 3);
  assert.equal(data.summary.totalComoSpent, 15);
  assert.equal(data.summary.winningPolls, 0);
});

test("wallet routes reject invalid shapes and oversized requests before any upstream call", async (t) => {
  setup(t);
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return apollo();
  };
  for (const handler of [enrich, resolve]) {
    for (const input of [
      "{",
      "null",
      { targets: [{ apolloSlug: "example", dropKey: "wrong" }] },
      { tokenIds: [1], artistId: "other" },
      { tokenIds: [0] },
      { tokenIds: [-1] },
      { tokenIds: [1.5] },
      { tokenIds: ["1"] },
      { tokenIds: [Number.MAX_SAFE_INTEGER + 1] },
    ]) {
      assert.equal((await post(handler, input)).status, 400);
    }
    assert.equal(
      (await post(handler, { tokenIds: [1] }, "text/plain")).status,
      415,
    );
    assert.equal((await post(handler, " ".repeat(2049))).status, 413);
    assert.equal(
      (
        await post(handler, {
          tokenIds: Array(handler === enrich ? 16 : 61).fill(1),
        })
      ).status,
      413,
    );
  }
  assert.equal(calls, 0);
});

test("wallet lookups use COSMO identities and return fresh Apollo data without publishing either mapping", async (t) => {
  const f = setup(t);
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(url);
    return url.includes("/nft-metadata/") ? token() : apollo();
  };
  const missing = await post(enrich, { tokenIds: [99] });
  assert.deepEqual(await missing.json(), {
    collections: {},
    newDrops: {},
    remainingSlugs: [],
  });
  assert.equal(calls.length, 0);
  const resolved = await post(resolve, { tokenIds: [42, 42] });
  assert.equal((await resolved.json()).resolved[42].artistId, "triples");
  const response = await post(enrich, { tokenIds: [42, 42, 99] });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(calls.length, 2);
  assert.ok(calls[1].endsWith("/divine02-seoyeon-101z"));
  assert.equal(result.collections["divine02-seoyeon-101z"].totalCopies, 14);
  assert.equal(result.newDrops["triples|divine02|101Z"].artistId, "triples");
  assert.equal(f.one("SELECT COUNT(*) n FROM apollo_collection_cache").n, 0);
  assert.equal(f.one("SELECT COUNT(*) n FROM apollo_drop_metadata").n, 0);
  const round = await getRoundApolloSupply(createDb(f.DB), f.DB, [
    {
      slug: "card",
      artistId: "triples",
      season: "Divine02",
      rawMemberName: "SeoYeon",
      objektClass: "First",
      collectionNo: "101Z",
      onOffline: "online",
    },
  ]);
  assert.equal(round.totalCopies, 14);
  assert.equal(f.one("SELECT COUNT(*) n FROM apollo_collection_cache").n, 1);
  assert.equal(f.one("SELECT COUNT(*) n FROM apollo_drop_metadata").n, 0);
  const cached = await post(enrich, { tokenIds: [42] });
  assert.equal(
    (await cached.json()).collections["divine02-seoyeon-101z"].totalCopies,
    14,
  );
  assert.equal(calls.length, 3);
  f.options.fetch = (url) =>
    url.includes("/api/objekts/metadata/") ? apollo() : null;
  await f.tick([mint(1)]);
  assert.equal(
    f.one("SELECT drop_key FROM apollo_drop_metadata").drop_key,
    "triples|divine02|101Z",
  );
});

test("live sync can still publish verified drop metadata", async (t) => {
  const f = setup(t);
  f.options.fetch = (url) =>
    url.includes("/api/objekts/metadata/") ? apollo() : null;
  await f.tick([mint(1)]);
  assert.equal(
    f.one("SELECT drop_key FROM apollo_drop_metadata").drop_key,
    "triples|divine02|101Z",
  );
});

test("a missing token cannot reserve a cache entry and legacy misses can resolve again", async (t) => {
  const f = setup(t);
  globalThis.fetch = async () => new Response(null, { status: 404 });
  const miss = await post(resolve, { tokenIds: [42] });
  assert.deepEqual((await miss.json()).missingIds, [42]);
  assert.equal(f.one("SELECT COUNT(*) n FROM token_metadata_cache").n, 0);
  f.db.exec(
    "INSERT INTO token_metadata_cache VALUES (43,'','','','','','','','','online',NULL,NULL,1,'2020-01-01')",
  );
  globalThis.fetch = async () => token();
  const good = await post(resolve, { tokenIds: [42, 43] });
  assert.deepEqual(Object.keys((await good.json()).resolved), ["42", "43"]);
  assert.equal(
    f.one("SELECT COUNT(*) n FROM token_metadata_cache WHERE is_missing=0").n,
    2,
  );
});
