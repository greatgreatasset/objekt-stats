import assert from "node:assert/strict";
import test from "node:test";
import { baseHealth, dailyActivity } from "../src/lib/server/integrity.ts";
import {
  fixture,
  hex,
  mint,
  spin,
  start,
  time,
  topic,
  transfer,
} from "./live-fixture.mjs";

function isolated(t) {
  const original = globalThis.fetch;
  const f = fixture();
  t.after(() => {
    globalThis.fetch = original;
    f.db.close();
  });
  return f;
}
const burst = (size, block = start) =>
  Array.from({ length: size }, (_, i) => mint(i + 1, block, 1 + (i % 7)));

function checkPublication(f, n) {
  assert.deepEqual(
    { ...f.totals() },
    { processed: n, mints: n, roundMints: n, spins: 0 },
  );
  const totals = f.one(`SELECT
    (SELECT count(*) FROM live_mint_events WHERE status='published') AS events,
    (SELECT total_tokens_indexed FROM sync_state WHERE chain='base') AS cursorTotal,
    (SELECT sum(mint_count) FROM collection_daily_mints) AS daily,
    (SELECT sum(mint_count) FROM sale_round_member_stats) AS members,
    (SELECT sum(mint_count) FROM live_round_buyers) AS ledger,
    (SELECT sum(objekt_count) FROM seasonal_wallet_leaderboard) AS seasonal`);
  for (const [key, count] of Object.entries(totals))
    assert.equal(count, n, key);
}

for (const boundary of [
  "INSERT INTO live_mint_events",
  "INSERT INTO sync_state",
  "INSERT INTO processed_live_mints",
  "INSERT INTO collections",
  "INSERT INTO collection_daily_mints",
  "INSERT INTO live_round_buyers",
  "INSERT INTO sale_rounds",
  "INSERT INTO sale_round_member_stats",
  "INSERT INTO seasonal_wallet_leaderboard",
  "INSERT INTO seasonal_leaderboard_cutoffs",
  "SET status = 'published'",
]) {
  for (const failure of ["fail", "failAfter"]) {
    test(`${failure} at ${boundary} converges after retry`, async (t) => {
      const f = isolated(t);
      const logs = burst(81);
      f.options[failure] = boundary;
      await assert.rejects(
        f.tick(logs),
        failure === "fail" ? /injected failure/ : /lost acknowledgement/,
      );
      assert.equal(f.totals().processed, f.totals().mints);
      if (failure === "fail" && boundary === "INSERT INTO sync_state") {
        assert.equal(f.one("SELECT count(*) AS n FROM live_mint_events").n, 0);
        assert.equal(
          f.one("SELECT * FROM sync_state WHERE chain='base'"),
          undefined,
        );
      }
      f.options[failure] = "";
      // A committed capture must recover without any RPC replay of those logs.
      await f.tick(
        f.one("SELECT * FROM sync_state WHERE chain='base'") ? [] : logs,
        start + 6,
      );
      await f.tick([], start + 7);
      checkPublication(f, 81);
      assert.equal(f.one("SELECT unique_buyers AS n FROM sale_rounds").n, 7);
    });
  }
}

test("a publication retry verifies the original block before consuming the next Spin page", async (t) => {
  const f = isolated(t);
  f.options.maxTokens = "15";
  const logs = [
    ...Array.from({ length: 16 }, (_, i) => spin(100 + i)),
    mint(1, start + 1, 2),
  ];
  f.options.fail = "SET status = 'published'";
  await assert.rejects(f.tick(logs, start + 1), /injected failure/);
  f.options.fail = "";
  assert.equal(f.totals().spins, 15);
  const next = [mint(2, start + 2, 3)];
  const recovered = await f.tick(next, start + 2);
  assert.equal(recovered.toBlock, start + 1);
  assert.equal(recovered.spinsProcessed, 0);
  assert.equal(
    f.one("SELECT count(*) n FROM live_mint_events WHERE status='published'").n,
    1,
  );
  await f.tick(next, start + 2);
  assert.equal(f.totals().spins, 16);
  assert.equal(f.totals().mints, 2);
  assert.equal(
    f.one("SELECT input_supply FROM processed_live_spins WHERE token_id=115")
      .input_supply,
    1,
  );
  assert.equal(
    f.one("SELECT accent_color FROM collections WHERE total_mints>0")
      .accent_color,
    "#09090b",
  );
});

test("concurrent ticks, duplicate RPC records and cursor rewinds preserve a single ledger", async (t) => {
  const f = isolated(t);
  const logs = burst(21);
  const results = await f.tick([...logs, logs[0]], start, true);
  assert.equal(
    results.filter((x) => x.skippedReason === "sync_in_progress").length,
    1,
  );
  await f.tick(logs, start);
  checkPublication(f, 21);
  f.db.exec("DELETE FROM processed_live_mints");
  await f.tick(logs, start);
  assert.equal(f.totals().mints, 21);
});

test("one block spanning three budgets is fully captured before moving on", async (t) => {
  const f = isolated(t);
  f.options.maxTokens = "10";
  const logs = [mint(25, start + 1), ...burst(24).reverse()];
  for (const n of [10, 20, 25]) {
    const result = await f.tick(logs, start + 2);
    assert.equal(result.partialBlock, n < 25);
    assert.equal(result.toBlock, n < 25 ? start : start + 2);
    checkPublication(f, n);
  }
});

test("legacy overlap skips the existing marker and processes new IDs in the same block", async (t) => {
  const f = isolated(t);
  f.db.exec(`INSERT INTO sync_state VALUES ('base',${start},'old',100,'old');
    INSERT INTO processed_live_mints VALUES (1,'2025-01-01')`);
  await f.tick(burst(3));
  assert.equal(f.totals().mints, 2);
  assert.equal(
    f.one("SELECT total_tokens_indexed AS n FROM sync_state WHERE chain='base'")
      .n,
    102,
  );
});

test("a single-member Welcome or Special release is visible without a paid ranking", async (t) => {
  const f = isolated(t);
  Object.assign(f.options, { card: "100Z", cls: "Welcome" });
  await f.tick([mint(1)]);
  Object.assign(f.options, { card: "201Z", cls: "Special" });
  await f.tick([mint(2, start + 6)], start + 7);
  assert.equal(f.totals().roundMints, 2);
  assert.equal(
    f.one(
      "SELECT count(*) AS n FROM sale_rounds WHERE include_in_popularity=0 AND sale_mechanic='reward'",
    ).n,
    2,
  );
});

test("repeated wallets count once per day, collection, member and round across ticks and months", async (t) => {
  const f = isolated(t);
  const old = hex(time - 60 * 86400);
  await f.tick(
    [1, 2].map((id) => ({ ...mint(id), blockTimestamp: old })),
    start,
  );
  await f.tick([{ ...mint(3, start + 1), blockTimestamp: old }], start + 1);
  await f.tick([mint(4, start + 2)], start + 2);
  assert.equal(f.one("SELECT count(*) AS n FROM collection_daily_mints").n, 3);
  for (const scope of [
    "collections",
    "collection_daily_mints",
    "sale_round_member_stats",
    "sale_rounds",
  ]) {
    const field = scope.startsWith("collection")
      ? "unique_minters"
      : "unique_buyers";
    assert.equal(f.one(`SELECT max(${field}) AS n FROM ${scope}`).n, 1, scope);
  }
  checkPublication(f, 4);
});

test("404s, errors and malformed metadata remain retryable without blocking newer mints", async (t) => {
  const f = isolated(t);
  f.options.fetch = (url) => {
    if (!String(url).includes("/nft-metadata/")) return;
    if (url.endsWith("/1")) return new Response(null, { status: 404 });
    if (url.endsWith("/2")) return Response.json({ attributes: [] });
    if (url.endsWith("/3")) return new Response(null, { status: 503 });
  };
  await f.tick(burst(4));
  assert.equal(f.totals().processed, 1);
  assert.deepEqual(
    f.db
      .prepare(
        "SELECT last_error FROM live_mint_events WHERE status='pending' ORDER BY token_id",
      )
      .all()
      .map((x) => x.last_error),
    ["not_found", "incomplete", "error"],
  );
  await f.tick([mint(5, start + 6)], start + 6);
  assert.equal(f.totals().mints, 2);
  f.options.fetch = null;
  await f.tick([], start + 7);
  assert.equal(f.totals().mints, 2);
  f.db.exec("UPDATE live_mint_events SET retry_at=1 WHERE status='pending'");
  await f.tick([], start + 8);
  checkPublication(f, 5);
});

test("out-of-scope artists are retained separately and do not inflate tracked counts", async (t) => {
  const f = isolated(t);
  f.options.fetch = (url) =>
    String(url).includes("/nft-metadata/")
      ? Response.json({
          attributes: Object.entries({
            artist: "idntt",
            member: "other",
            season: "Divine02",
            class: "First",
            collection: "101Z",
          }).map(([trait_type, value]) => ({ trait_type, value })),
        })
      : null;
  await f.tick([mint(1)]);
  assert.equal(f.totals().mints, 0);
  assert.equal(f.one("SELECT status FROM live_mint_events").status, "ignored");
});

test("missing timestamps and empty scans use the actual header, and replacement blocks halt ingestion", async (t) => {
  const f = isolated(t);
  const m = mint(1);
  delete m.blockTimestamp;
  await f.tick([m], start + 1);
  await f.tick([], start + 2);
  assert.equal(
    f.one("SELECT unixepoch(first_mint_at) AS ts FROM collections").ts,
    time,
  );
  assert.equal(
    f.one(
      "SELECT unixepoch(last_indexed_timestamp) AS ts FROM sync_state WHERE chain='base'",
    ).ts,
    time + 2,
  );
  f.options.fetch = (_, body) =>
    body?.method === "eth_getBlockByNumber"
      ? Response.json({
          result: {
            number: body.params[0],
            timestamp: hex(time + 2),
            hash: topic(999),
          },
        })
      : null;
  await assert.rejects(f.tick([], start + 3), /checkpoint changed/);
  assert.equal(
    f.one("SELECT last_indexed_block AS n FROM sync_state WHERE chain='base'")
      .n,
    start + 2,
  );
});

test("malformed logs, unknown block times and exhausted range suggestions cannot advance the cursor", async (t) => {
  const f = isolated(t);
  await assert.rejects(
    f.tick([{ ...mint(1), topics: [transfer] }]),
    /Unexpected Base/,
  );
  await assert.rejects(
    f.tick([mint(1), mint(1, start, 2)]),
    /Conflicting mint/,
  );
  f.options.fetch = (_, body) =>
    body?.method === "eth_getBlockByNumber"
      ? Response.json({ result: null })
      : null;
  await assert.rejects(f.tick([]), /Missing result/);
  let calls = 0;
  f.options.fetch = (_, body) => {
    if (body?.method !== "eth_getLogs") return;
    calls++;
    const range = body.params[0];
    return Response.json({
      error: {
        message: `too many results [${range.fromBlock}, ${hex(Number(range.toBlock) - 1)}]`,
      },
    });
  };
  await assert.rejects(f.tick([], start + 100), /log array/);
  assert.equal(calls, 16);
  assert.equal(f.one("SELECT * FROM sync_state WHERE chain='base'"), undefined);
});

test("a worker that loses its lease cannot commit stale increments or release the new lease", async (t) => {
  const f = isolated(t);
  f.options.fetch = (url) => {
    if (url.includes("/nft-metadata/"))
      f.db.exec("UPDATE live_sync_guard SET owner='other'");
  };
  await assert.rejects(f.tick(burst(2)), /constraint/i);
  assert.equal(
    f.one("SELECT owner FROM live_sync_guard WHERE expires_at>unixepoch()")
      .owner,
    "other",
  );
  assert.equal(f.totals().mints, 0);
  f.options.fetch = null;
  f.db.exec("UPDATE live_sync_guard SET expires_at=0");
  await f.tick([], start + 6);
  checkPublication(f, 2);
});

test("spins exceeding the request budget survive the cursor and a failed spin commit", async (t) => {
  const f = isolated(t);
  await f.tick(burst(2));
  const spins = Array.from({ length: 41 }, (_, i) => spin(i + 10, start + 6));
  f.options.fail = "UPDATE collections SET spun_count";
  await assert.rejects(f.tick(spins, start + 7), /injected failure/);
  assert.equal(f.totals().spins, 0);
  f.options.fail = "";
  await f.tick([], start + 8);
  assert.equal(f.totals().spins, 40);
  await f.tick([], start + 9);
  assert.equal(f.totals().spins, 41);
  assert.equal(f.one("SELECT sum(spun_count) AS n FROM collections").n, 41);
  assert.equal(f.one("SELECT count(*) AS n FROM live_spin_queue").n, 0);
});

test("mixed demand borrows only occupied slots within the combined metadata ceiling", async (t) => {
  const f = isolated(t);
  const logs = [
    ...Array.from({ length: 90 }, (_, i) => spin(1000 + i)),
    ...burst(400, start + 1),
  ];
  const first = await f.tick(logs);
  assert.equal(first.spinsProcessed, 80);
  assert.equal(first.tokensResolved, 335);
  assert.equal(first.pendingMints, 65);
  assert.equal(f.one("SELECT count(*) n FROM live_spin_queue").n, 10);
  const last = await f.tick([], start + 7);
  assert.equal(last.spinsProcessed, 10);
  assert.equal(last.pendingMints, 0);
  assert.equal(f.totals().mints, 400);
});

test("a second Spin page uses only the capacity left by ready mints and retries", async (t) => {
  const f = isolated(t);
  f.options.unavailable = true;
  await f.tick([mint(1, start, 2)], start);
  f.options.unavailable = false;
  const requests = [];
  f.options.fetch = (url) => {
    if (url.includes("/nft-metadata/"))
      requests.push(Number(url.split("/").at(-1)));
  };
  const result = await f.tick([
    ...Array.from({ length: 150 }, (_, i) => spin(1000 + i, start + 1)),
    ...Array.from({ length: 300 }, (_, i) => mint(2 + i, start + 2, 2)),
  ]);
  assert.equal(result.tokensResolved, 301);
  assert.equal(result.spinsProcessed, 114);
  assert.equal(result.pendingMints, 0);
  assert.equal(requests.length, 415);
  assert.equal(new Set(requests).size, 415);
  assert.equal(requests[0], 1);
  assert.equal(f.one("SELECT count(*) n FROM live_spin_queue").n, 36);
  assert.equal(
    f.one("SELECT count(*) n FROM processed_live_spins WHERE input_supply=1").n,
    114,
  );
  await f.tick([], start + 6);
  assert.equal(f.totals().spins, 150);
});

test("blocked outputs lend slots to two Spin pages and stay pending until the queue clears", async (t) => {
  const f = isolated(t);
  const first = await f.tick([
    ...Array.from({ length: 170 }, (_, i) => spin(1000 + i)),
    ...Array.from({ length: 400 }, (_, i) => mint(i + 1, start + 1)),
  ]);
  assert.equal(first.spinsProcessed, 160);
  assert.equal(first.pendingMints, 400);
  assert.equal(f.totals().mints, 0);
  const last = await f.tick([], start + 6);
  assert.equal(last.spinsProcessed, 10);
  assert.equal(last.tokensResolved, 400);
  assert.equal(last.spinsPaired, 170);
  assert.equal(
    f.one("SELECT sum(wallet_applied) n FROM live_mint_events").n,
    230,
  );
});

test("partial capture keeps the original mixed split until the block is complete", async (t) => {
  const f = isolated(t);
  const first = await f.tick([
    ...Array.from({ length: 120 }, (_, i) => spin(1000 + i)),
    ...Array.from({ length: 401 }, (_, i) => mint(i + 1, start + 1)),
  ]);
  assert.equal(first.partialBlock, true);
  assert.equal(first.spinsProcessed, 80);
  assert.equal(first.pendingMints, 400);
});

test("member-specific shop evidence cannot credit a sibling or a subscription", async (t) => {
  const f = isolated(t);
  f.options.card = "311Z";
  f.options.cls = "Double";
  f.db
    .exec(`INSERT INTO apollo_collection_cache(apollo_slug,drop_key,description,event_type,event_slug,fetched_at)
    VALUES('divine02-seoyeon-311z','triples|divine02|311Z','Sold on the COSMO app shop.','shop','shop-one','2026-12-17'),
          ('divine02-hyerin-311z','triples|divine02|311Z','Gifted to Pass+ subscribers','shop','subscriber','2026-12-17')`);
  await f.tick([mint(1), mint(2)]);
  assert.equal(
    f.one("SELECT sum(objekt_count) n FROM seasonal_wallet_leaderboard").n,
    1,
  );
  assert.equal(
    f.one("SELECT wallet_applied n FROM live_mint_events WHERE token_id=2").n,
    0,
  );
  f.options.card = "312Z";
  const next = await f.tick([mint(3, start + 6)], start + 7);
  assert.equal(next.seasonalUnresolved, 1);
  assert.equal(f.totals().mints, 3);
  assert.equal(
    f.one("SELECT sum(objekt_count) n FROM seasonal_wallet_leaderboard").n,
    1,
  );
});

test("a new card under a known number uses its own evidence and cannot replace the cached sample", async (t) => {
  const f = isolated(t);
  Object.assign(f.options, { card: "311Z", cls: "Double" });
  f.options.fetch = (url) => {
    if (!url.includes("/api/objekts/metadata/")) return null;
    const id = url.split("/").at(-1);
    const shop = id.includes("seoyeon");
    return Response.json({
      total: 1,
      transferable: 1,
      data: {
        collectionId: id,
        description: shop
          ? "Sold on the COSMO app shop."
          : "Gifted to Pass+ subscribers",
        event: {
          eventType: "shop",
          name: shop ? "Shop" : "Subscription",
          slug: shop ? "sale" : "pass",
        },
      },
    });
  };
  await f.tick([mint(1)]);
  await f.tick([mint(2, start + 6)], start + 7);
  assert.equal(f.one("SELECT count(*) n FROM apollo_collection_cache").n, 2);
  assert.equal(
    f.one("SELECT sample_apollo_slug s FROM apollo_drop_metadata").s,
    "divine02-seoyeon-311z",
  );
  assert.equal(
    f.one("SELECT count(*) n FROM seasonal_wallet_leaderboard").n,
    1,
  );
  assert.equal(
    f.one("SELECT sum(wallet_applied) n FROM live_mint_events").n,
    1,
  );
});

test("the first Spin outcome timestamp is independent of the page size", async (t) => {
  const f = isolated(t);
  const first = mint(3, start + 1);
  const last = mint(4, start + 4);
  await f.tick([spin(11), first, spin(12, start + 3), last]);
  const r = f.one(
    "SELECT sample_start_at,sample_end_at FROM spin_outcome_stats",
  );
  assert.equal(
    r.sample_start_at,
    new Date(Number(first.blockTimestamp) * 1000).toISOString(),
  );
  assert.equal(
    r.sample_end_at,
    new Date(Number(last.blockTimestamp) * 1000).toISOString(),
  );
});

test("a due mint updates observed supply before the next Spin page and survives an interrupted input write", async (t) => {
  const f = isolated(t);
  f.options.unavailable = true;
  await f.tick([mint(1, start, 2)], start);
  f.options.unavailable = false;
  f.options.fail = "INSERT INTO processed_live_spins";
  await assert.rejects(
    f.tick([spin(12, start + 1)], start + 2),
    /injected failure/,
  );
  assert.equal(
    f.one("SELECT status FROM live_mint_events WHERE token_id=1").status,
    "applied",
  );
  assert.equal(f.one("SELECT count(*) n FROM live_spin_queue").n, 1);
  f.options.fail = "";
  await f.tick([], start + 3);
  checkPublication(f, 1);
  await f.tick([], start + 4);
  assert.equal(
    f.one("SELECT input_supply FROM processed_live_spins").input_supply,
    1,
  );
  assert.equal(f.totals().mints, 1);
});

test("recovery after a committed pairing keeps the spin reward out of seasonal counts", async (t) => {
  const f = isolated(t);
  await f.tick(burst(2));
  f.options.failAfter = "SET spin_reward = 1";
  await assert.rejects(
    f.tick([spin(11, start + 6), mint(3, start + 7)], start + 8),
    /lost acknowledgement/,
  );
  f.options.failAfter = "";
  await f.tick([], start + 9);
  assert.equal(
    f.one(
      "SELECT count(*) AS n FROM processed_live_spins WHERE status='paired'",
    ).n,
    1,
  );
  assert.equal(
    f.one("SELECT sum(objekt_count) AS n FROM seasonal_wallet_leaderboard").n,
    2,
  );
  assert.equal(f.totals().mints, 3);
  assert.deepEqual(
    {
      ...f.one(
        "SELECT sale_mechanic, include_in_popularity, unit_price_usd FROM sale_rounds",
      ),
    },
    {
      sale_mechanic: "member_select",
      include_in_popularity: 1,
      unit_price_usd: 3.29,
    },
  );
});

test("a small provisional solo becomes a group without losing its original mints", async (t) => {
  const f = isolated(t);
  Object.assign(f.options, { card: "321Z", cls: "Double" });
  await f.tick(Array.from({ length: 9 }, (_, i) => mint(i + 10)));
  assert.equal(f.totals().roundMints, 9);
  await f.tick([mint(2, start + 6)], start + 7);
  assert.deepEqual(
    {
      ...f.one(
        "SELECT count(*) AS n, total_mints, sale_mechanic, include_in_popularity, unit_price_usd FROM sale_rounds",
      ),
    },
    {
      n: 1,
      total_mints: 10,
      sale_mechanic: "unverified",
      include_in_popularity: 0,
      unit_price_usd: null,
    },
  );
  assert.equal(
    f.one("SELECT sum(mint_count) AS n FROM sale_round_member_stats").n,
    10,
  );
});

test("late Apollo metadata reclassifies an unverified release without another sale", async (t) => {
  const f = isolated(t);
  Object.assign(f.options, { card: "321Z", cls: "Double" });
  await f.tick(burst(2));
  assert.equal(
    f.one("SELECT sale_mechanic AS mechanic FROM sale_rounds").mechanic,
    "unverified",
  );
  f.options.fetch = (url) =>
    url.includes("/api/objekts/metadata/")
      ? Response.json({
          total: 1,
          transferable: 1,
          data: {
            collectionId: url.split("/").at(-1),
            description: "COSMO Talk Pass+ monthly subscription",
            event: { slug: "pass-december-2026", name: "Pass+ December 2026" },
          },
        })
      : null;
  await f.tick([], start + 6);
  assert.deepEqual(
    {
      ...f.one(
        "SELECT sale_mechanic,include_in_popularity,unit_price_usd FROM sale_rounds",
      ),
    },
    {
      sale_mechanic: "subscription",
      include_in_popularity: 0,
      unit_price_usd: null,
    },
  );
  assert.equal(f.totals().mints, 2);
});

test("a partial wallet ledger cannot replace historical counts, a complete ledger can correct them", async (t) => {
  const f = isolated(t);
  await f.tick([mint(1), mint(2), mint(3)]);
  f.db.exec(
    "UPDATE sale_rounds SET unique_buyers=3; UPDATE sale_round_member_stats SET unique_buyers=2 WHERE member_id='s1'",
  );
  await f.tick([mint(4, start + 6)], start + 7);
  assert.equal(f.one("SELECT unique_buyers AS n FROM sale_rounds").n, 1);
  assert.equal(
    f.one(
      "SELECT unique_buyers AS n FROM sale_round_member_stats WHERE member_id='s1'",
    ).n,
    1,
  );
  f.db.exec(
    "DELETE FROM live_round_buyers; UPDATE sale_rounds SET unique_buyers=3; UPDATE sale_round_member_stats SET unique_buyers=2 WHERE member_id='s1'",
  );
  await f.tick([mint(5, start + 8)], start + 9);
  assert.equal(f.one("SELECT unique_buyers AS n FROM sale_rounds").n, 3);
  assert.equal(
    f.one(
      "SELECT unique_buyers AS n FROM sale_round_member_stats WHERE member_id='s1'",
    ).n,
    2,
  );
});

test("daily series joins disjoint dates, excludes spin-only days, and flags missing or ambiguous counts", () => {
  const jan = { mintDate: "2026-01-01", mintCount: 5, uniqueBuyers: 2 };
  const feb = { mintDate: "2026-02-01", mintCount: 3 };
  const merged = dailyActivity(
    [jan],
    [feb, { mintDate: "2026-03-01", mintCount: 0 }],
    8,
  );
  assert.deepEqual(merged, {
    dailyCurve: [jan, feb],
    chartedMints: 8,
    dailyComplete: true,
  });
  assert.equal(dailyActivity([jan], [jan, feb], 8).chartedMints, 8);
  assert.equal(dailyActivity([jan], [jan, feb], 8).dailyComplete, true);
  assert.equal(
    dailyActivity([jan], [{ ...jan, mintCount: 1 }], 6).dailyComplete,
    false,
  );
  assert.equal(dailyActivity([jan], [], 8).dailyComplete, false);
  assert.equal(dailyActivity([], [], 8).dailyComplete, false);
});

test("Base health distinguishes stale heartbeat, stale block time, partial capture and an aging queue", () => {
  const now = Date.now(),
    iso = new Date(now).toISOString(),
    stale = new Date(now - 15 * 60000).toISOString();
  const base = { chain: "base", lastIndexedTimestamp: iso, updatedAt: iso };
  const progress = {
    pendingMints: 0,
    awaitingPublication: 0,
    oldestUnpublished: null,
    pendingSpins: 0,
    oldestSpin: null,
    lastPublishedAt: null,
    complete: 1,
  };
  const check = (chains, extra = {}) =>
    baseHealth(chains, { ...progress, ...extra }, now).status;
  assert.equal(check([base]), "ok");
  assert.equal(check([{ ...base, chain: "abstract" }]), "degraded");
  assert.equal(check([{ ...base, updatedAt: stale }]), "degraded");
  assert.equal(check([{ ...base, lastIndexedTimestamp: stale }]), "degraded");
  assert.equal(check([base], { complete: 0 }), "catching_up");
  assert.equal(
    check([base], { pendingMints: 1, oldestUnpublished: iso }),
    "catching_up",
  );
  assert.equal(
    check([base], { awaitingPublication: 1, oldestUnpublished: stale }),
    "degraded",
  );
  assert.equal(
    check([base], { pendingSpins: 1, oldestSpin: stale }),
    "degraded",
  );
});

test("missing block timestamps are fetched in bounded ranges without skipping a transfer", async (t) => {
  const f = isolated(t);
  const logs = Array.from({ length: 41 }, (_, i) => mint(i + 1, start + i));
  for (const log of logs) delete log.blockTimestamp;
  assert.equal((await f.tick(logs, start + 42)).toBlock, start + 39);
  assert.equal((await f.tick(logs, start + 42)).toBlock, start + 42);
  checkPublication(f, 41);
});

test("a Unit trait stays linked to its actual pair instead of the artist name", async (t) => {
  const f = isolated(t);
  f.options.fetch = (url) =>
    url.includes("/nft-metadata/")
      ? Response.json({
          attributes: Object.entries({
            artist: "tripleS",
            unit: "S1 x S2",
            season: "Divine02",
            class: "Unit",
            collection: "601Z",
          }).map(([trait_type, value]) => ({ trait_type, value })),
        })
      : null;
  await f.tick([mint(1)]);
  assert.equal(
    f.one("SELECT raw_member_name AS name FROM collections").name,
    "S1 x S2",
  );
  assert.equal(
    f.one("SELECT count(*) AS n FROM seasonal_wallet_leaderboard").n,
    2,
  );
  assert.equal(f.totals().mints, 1);
});

test("a delayed reward protects its own spin while unrelated expired spins still settle", async (t) => {
  const f = isolated(t);
  await f.tick(burst(2));
  const other = spin(12, start + 6);
  other.topics[1] = topic(2);
  f.options.fetch = (url) =>
    url.endsWith("/nft-metadata/3")
      ? new Response(null, { status: 404 })
      : null;
  await f.tick([spin(11, start + 6), other, mint(3, start + 7)], start + 300);
  assert.equal(
    f.one("SELECT status FROM processed_live_spins WHERE token_id=11").status,
    "open",
  );
  assert.equal(
    f.one("SELECT status FROM processed_live_spins WHERE token_id=12").status,
    "blank",
  );
  f.options.fetch = null;
  await f.tick([], start + 301);
  assert.equal(
    f.one("SELECT status FROM processed_live_spins WHERE token_id=11").status,
    "paired",
  );
  assert.equal(
    f.one("SELECT sum(objekt_count) AS n FROM seasonal_wallet_leaderboard").n,
    2,
  );
});
