import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  mint,
  start,
  time,
  hex,
  topic,
  transfer,
} from "../apps/web/test/live-fixture.mjs";
import {
  detectLegacyPolygonAddress,
  fetchAbstractWalletLogs,
} from "../apps/web/src/lib/server/wallet-service.ts";
import { matchesMigration } from "../apps/web/src/lib/base-history.ts";
import { GRAVITY_SELECTORS, computePollAnalytics } from "@objekt-stats/stats";
import { word, gravityLogs } from "./secondary-fixture.mjs";
import { loadCurationData } from "@objekt-stats/db/curation-loader";
import {
  GravityIndexerStore,
  syncGravityVotesBase,
  aggregateGravityAndEmitSql,
} from "../packages/indexer/src/gravity-indexer.ts";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, dirname } from "node:path";
import {
  DEFAULT_PRICING_CONFIG,
  estimateMintUnitPrice,
  GRAVITY_CONTRACTS,
} from "@objekt-stats/stats";
import { loadArtistEarningsAggregates } from "../apps/web/src/lib/server/release-accounting.ts";
import { cardPrices } from "../apps/web/src/lib/server/apollo-service.ts";
import {
  walletLimit,
  walletBody,
} from "../apps/web/src/lib/server/wallet-requests.ts";
import { IndexerStore } from "../packages/indexer/src/store.ts";
import { turboSyncTransfersRpc } from "../packages/indexer/src/trades-backfill.ts";
import { BASE_ADDRESSES } from "../packages/indexer/src/constants.ts";

test("Gravity rotates 16 missing reveals, retries metadata, rolls back failed publication and reconciles", async (t) => {
  const { tick, one, options, db } = sandbox(t);
  const logs = gravityLogs();
  await tick(logs);
  assert.equal(options.revealReads, 15);
  assert.equal(
    one("SELECT count(*) n FROM gravity_reveals WHERE resolved=0").n,
    16,
  );
  assert.equal(one("SELECT dirty FROM gravity_coverage").dirty, 1);
  options.fetch = (_url, b) => {
    if (b?.method !== "eth_getTransactionByHash") return;
    const i = Number(b.params[0]) - 101;
    return Response.json({
      result: {
        hash: b.params[0],
        input:
          GRAVITY_SELECTORS.ABSTRACT_REVEAL +
          [1, 42, 128, i, 1, i < 10 ? 0 : 1, 0].map(word).join(""),
      },
    });
  };
  await tick([], start + 6);
  assert.equal(
    one("SELECT count(*) n FROM gravity_reveals WHERE resolved=0").n,
    1,
  );
  const date = new Date(time * 1000).toISOString();
  db.exec(`INSERT INTO gravities(cosmo_id,artist_id,title,chain,start_at,end_at,fetched_at,updated_at)
      VALUES(1,'triples','Test','base','2026-12-01','2026-12-22','${date}','${date}');
    INSERT INTO gravity_polls(cosmo_poll_id,gravity_id,artist_id,chain,on_chain_poll_id,title,start_at,end_at,official_total_como,updated_at)
      VALUES(42,1,'triples','base',42,'Test','2026-12-01','2026-12-22',31,'${date}');
    INSERT INTO gravity_poll_candidates(cosmo_poll_id,candidate_id,title,member_id)
      VALUES(42,0,'First','s1'),(42,1,'Second','s2')`);
  options.fail = "INSERT INTO gravity_member_stats";
  await tick([], start + 7);
  assert.equal(one("SELECT count(*) n FROM gravity_wallet_poll_totals").n, 0);
  assert.equal(one("SELECT dirty FROM gravity_coverage").dirty, 1);
  options.fail = "";
  await tick([], start + 8);
  assert.equal(
    one("SELECT state FROM gravity_coverage").state,
    "total mismatch",
  );
  assert.equal(one("SELECT finalized FROM gravity_polls").finalized, 0);
  db.exec(
    "UPDATE gravity_polls SET official_total_como=32; UPDATE gravity_coverage SET dirty=1",
  );
  await tick([], start + 9);
  assert.equal(one("SELECT state FROM gravity_coverage").state, "complete");
  assert.equal(one("SELECT finalized FROM gravity_polls").finalized, 1);
  assert.equal(
    one("SELECT count(*) n FROM gravity_all_time_voters WHERE chains='base'").n,
    16,
  );
  assert.equal(
    one(
      "SELECT solo_total_como n FROM gravity_member_stats WHERE member_id='s1'",
    ).n,
    20,
  );
  assert.equal(one("SELECT count(*) n FROM gravity_live_votes").n, 16);
});
test("tied supporters have no sole leader and no inferred reversal", () => {
  const result = computePollAnalytics({
    votes: [1, 2].map((comoAmount, i) => ({
      voter: "a",
      txHash: topic(i),
      logIndex: i,
      blockNumber: start,
      votedAt: "2026-12-01T12:00:00Z",
      candidateId: i,
      comoAmount,
    })),
    candidates: [],
    startAt: "2026-12-01",
    endAt: "2026-12-02",
  });
  assert.equal(result.voterWinnerCandidateId, null);
  assert.equal(result.comoWinnerCandidateId, 1);
  assert.equal(result.flippedByWhales, false);
});

test("Base backfill rejects missing evidence, then emits a full generation with wallet shards", async (t) => {
  const { db, one } = sandbox(t);
  const g = new GravityIndexerStore(":memory:");
  t.after(() => g.close());
  const logs = gravityLogs()
    .map((l) => ({ ...l, address: GRAVITY_CONTRACTS.BASE_GRAVITY }))
    .reverse();
  let missing = true;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    const reply = ({ id, method, params }) => {
      if (method === "eth_blockNumber") return { id, result: hex(start + 105) };
      if (method === "eth_getLogs") {
        assert.equal(Number(params[0].fromBlock), start);
        return { id, result: logs };
      }
      assert.equal(method, "eth_getTransactionByHash");
      const i = Number(params[0]) - 101;
      return {
        id,
        result:
          missing && !i
            ? null
            : {
                hash: params[0],
                input:
                  GRAVITY_SELECTORS.ABSTRACT_REVEAL +
                  [1, 42, 128, i, 1, i < 10 ? 0 : 1, 0].map(word).join(""),
              },
      };
    };
    return Response.json(
      Array.isArray(body) ? body.map(reply).reverse() : reply(body),
    );
  };
  const load = () =>
    syncGravityVotesBase(g, { rpcUrl: "https://mock.invalid" });
  await assert.rejects(load(), /Missing metadata/);
  g.db
    .exec(`INSERT INTO raw_gravities(cosmo_id,artist_id,title,gravity_type,poll_type,chain,start_at,end_at,fetched_at)
    VALUES(1,'triples','Test','event-gravity','single-poll','base','2026-12-08','2026-12-22','2026-12-23');
    INSERT INTO raw_polls(cosmo_poll_id,gravity_id,artist_id,chain,como_token_id,on_chain_poll_id,index_in_gravity,
      title,poll_type,start_at,end_at,official_total_como,choices_json) VALUES
      (42,1,'triples','base',1,42,1,'Test','single-poll','2026-12-08','2026-12-22',32,
        '[{"candidateId":0,"title":"First"},{"candidateId":1,"title":"Second"}]')`);
  await assert.rejects(load(), /invalid Base reveal/);
  assert.equal(g.getKv("base_gravity:last_block"), null);
  missing = false;
  g.db.exec(
    "CREATE TRIGGER interrupt_base BEFORE INSERT ON gravity_kv BEGIN SELECT RAISE(ABORT,'interrupt_base'); END;",
  );
  await assert.rejects(load(), /interrupt_base/);
  assert.equal(g.db.prepare("SELECT count(*) n FROM raw_votes").get().n, 0);
  g.db.exec("DROP TRIGGER interrupt_base");
  await load();
  await load();
  logs.length = 0;
  await assert.rejects(load(), /lost previously indexed votes/);
  assert.equal(g.db.prepare("SELECT count(*) n FROM raw_votes").get().n, 16);
  const dir = mkdtempSync(resolve(tmpdir(), "objekt-gravity-"));
  t.after(() => {
    if (dirname(dir) === resolve(tmpdir())) rmSync(dir, { recursive: true });
  });
  const out = resolve(dir, "generation");
  const result = aggregateGravityAndEmitSql(g, resolve("data"), out);
  const m = JSON.parse(readFileSync(resolve(out, "manifest.json"), "utf8"));
  assert.equal(m.expectedWalletRows, 16);
  assert.equal(result.walletSqlFiles.length, m.walletShards.length);
  db.exec("DELETE FROM members");
  for (const a of loadCurationData(resolve("data")).artists) {
    db.prepare("INSERT OR IGNORE INTO artists VALUES(?,?,?,?,?,?)").run(
      a.id,
      a.name,
      a.name,
      0,
      "#fff",
      "2022-01-01",
    );
    for (const r of a.members)
      db.prepare(
        "INSERT INTO members(id,artist_id,code,member_order,name,full_name,cosmo_name,hex_color,reveal_date) VALUES(?,?,?,?,?,?,?,?,?)",
      ).run(
        r.id,
        a.id,
        r.code,
        r.memberOrder,
        r.name,
        r.fullName,
        r.cosmoName,
        r.hexColor,
        r.revealDate,
      );
  }
  for (const file of [m.summary, ...m.walletShards])
    db.exec(readFileSync(resolve(out, file), "utf8"));
  assert.equal(
    one("SELECT count(*) n FROM gravity_wallet_poll_totals WHERE chain='base'")
      .n,
    16,
  );
  assert.equal(one("SELECT finalized FROM gravity_polls").finalized, 1);
  assert.equal(one("SELECT state FROM gravity_coverage").state, "complete");
  assert.throws(
    () => aggregateGravityAndEmitSql(g, resolve("data"), out),
    /EEXIST/,
  );
});

test("card medians have equal weight, missing price ages remain unknown", () => {
  const row = (medianPriceUsd, listingCount, priceUpdatedAt) => ({
    medianPriceUsd,
    listingCount,
    priceUpdatedAt,
    fetchedAt: "2026-12-02",
  });
  const even = cardPrices([
    row(1, 100, "2026-12-01"),
    row(9, 1, "2026-11-09"),
    row(null, 0, null),
  ]);
  assert.equal(even.medianMarketPriceUsd, 5);
  assert.equal(even.pricedCards, 2);
  assert.equal(even.oldestPriceAt, "2026-11-09T00:00:00.000Z");
  const odd = cardPrices([row(2), row(5), row(1)]);
  assert.equal(odd.medianMarketPriceUsd, 2);
  assert.equal(odd.oldestPriceAt, null);
  assert.equal(cardPrices([]).medianMarketPriceUsd, null);
});
test("unknown mints and mixed gifts are excluded from wallet spend and earnings with unassigned supply separate", async (t) => {
  const { db, DB, tick, options } = sandbox(t);
  Object.assign(options, { cls: "Double", card: "341Z" });
  await tick([mint(1), mint(2)]);
  db.exec(
    "UPDATE sale_rounds SET sale_mechanic='dual_distribution',unit_price_usd=3; UPDATE collections SET member_id=NULL WHERE member_id='s1'",
  );
  const read = () => loadArtistEarningsAggregates(DB, "triples");
  const summary = await read();
  assert.equal(summary.rows.length, 0);
  assert.equal(
    summary.accounting.reduce((s, r) => s + r.unmapped, 0),
    1,
  );
  assert.equal(
    summary.accounting.reduce((s, r) => s + r.unverified, 0),
    1,
  );
  db.exec("UPDATE sale_rounds SET sale_mechanic='member_select'");
  const paid = await read();
  assert.equal(
    paid.accounting.reduce((s, r) => s + r.listUsd, 0),
    3,
  );
  for (const meta of [
    null,
    { objektClass: "Double", onOffline: "online", collectionNo: "341Z" },
  ]) {
    const price = estimateMintUnitPrice(
      meta,
      "2026-12-01",
      1,
      DEFAULT_PRICING_CONFIG,
      undefined,
      { provenanceClass: "dual_distribution" },
    );
    assert.equal(price.category, "unpriced");
    assert.equal(price.usd, 0);
  }
});

test("local wallet burst bounds reset independently and reject oversized JSON", async () => {
  const request = (ip) =>
    new Request("https://local.invalid/api/wallet/lookup", {
      headers: { "CF-Connecting-IP": ip },
    });
  for (let n = 0; n < 12; n++)
    assert.equal(walletLimit(request("192.0.2.1"), 0), null);
  assert.equal(walletLimit(request("192.0.2.1"), 1000).status, 429);
  assert.equal(walletLimit(request("192.0.2.2"), 1000), null);
  assert.equal(walletLimit(request("192.0.2.1"), 60000), null);
  const body = await walletBody(
    new Request("https://local.invalid", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "x".repeat(2049),
    }),
  );
  assert.equal(body.status, 413);
});

function sandbox(t) {
  const orig = globalThis.fetch,
    f = fixture();
  t.after(() => {
    globalThis.fetch = orig;
    f.db.close();
  });
  return f;
}
function swap(n, block = start, age = 2100, offset = 0) {
  const a = topic(123456),
    b = topic(654321);
  return Array.from({ length: n }, (_, i) => ({
    ...mint(i + 10 + offset, block),
    blockTimestamp: hex(time - age),
    topics: [
      transfer,
      i < n / 2 ? a : b,
      i < n / 2 ? b : a,
      topic(i + 10 + offset),
    ],
  }));
}
test("Base trade recovery uses the Base contract and records its own resumable range", async (t) => {
  const store = new IndexerStore(":memory:");
  t.after(() => store.close());
  let calls = 0;
  const fetchImpl = async (_url, init) => {
    const b = JSON.parse(init.body);
    assert.equal(b.method, "eth_getLogs");
    assert.equal(b.params[0].address, BASE_ADDRESSES.OBJEKT);
    calls++;
    return Response.json({
      result: swap(2).map((l) => ({ ...l, address: BASE_ADDRESSES.OBJEKT })),
    });
  };
  const run = () =>
    turboSyncTransfersRpc(store, {
      chain: "base",
      fromBlock: start,
      toBlock: start,
      fetchImpl,
    });
  assert.equal((await run()).totalTransfers, 2);
  assert.equal((await run()).totalTransfers, 0);
  assert.equal(calls, 1);
  assert.equal(
    store.db
      .prepare("SELECT count(*) n FROM raw_transfers WHERE chain='base'")
      .get().n,
    2,
  );
});

test("one pair spanning more than 2000 open legs settles in full", async (t) => {
  const { db, tick, one } = sandbox(t);
  await tick(swap(2));
  const sample = one(
    "SELECT metadata FROM trade_token_evidence LIMIT 1",
  ).metadata;
  const put = db.prepare(
    "INSERT INTO trade_token_evidence(token_id,metadata) VALUES(?,?)",
  );
  const leg = db.prepare(
    "INSERT INTO pending_p2p_transfers(tx_hash,log_index,chain,block_number,transferred_at,from_addr,to_addr,pair_key,token_id) VALUES(?,?,'base',?,?,?,?,?,?)",
  );
  for (const [idx, l] of swap(2002, start + 1, 2050, 100).entries()) {
    const id = Number(l.topics[3]),
      address = (i) => "0x" + l.topics[i].slice(-40);
    put.run(id, sample);
    leg.run(
      l.transactionHash,
      idx,
      start + 1,
      new Date((time - 2050) * 1000).toISOString(),
      address(1),
      address(2),
      "test",
      id,
    );
  }
  await tick([], start + 6);
  assert.equal(
    one("SELECT count(*) n FROM pending_p2p_transfers WHERE status='open'").n,
    0,
  );
  assert.equal(
    one("SELECT traded_count n FROM collection_trade_stats").n,
    2004,
  );
  assert.equal(one("SELECT trade_sessions n FROM collection_trade_stats").n, 2);
});

test("large exchange survives missing metadata and an interrupted settlement with exact wallet counts", async (t) => {
  const { tick, options, one } = sandbox(t);
  const logs = swap(26);
  const open = () =>
    one("SELECT count(*) n FROM pending_p2p_transfers WHERE status='open'").n;
  await tick(logs);
  assert.equal(open(), 26);
  assert.equal(
    one(
      "SELECT count(*) n FROM trade_token_evidence WHERE metadata IS NOT NULL",
    ).n,
    25,
  );
  options.unavailable = true;
  await tick(logs, start + 6);
  assert.equal(open(), 26);
  options.unavailable = false;
  options.fail = "INSERT INTO member_trade_stats";
  await tick(logs, start + 7);
  assert.equal(open(), 26);
  assert.equal(one("SELECT count(*) n FROM collection_trade_stats").n, 0);
  options.fail = "";
  await tick(logs, start + 8);
  assert.equal(open(), 0);
  await tick(swap(2, start + 9, 2070, 100), start + 10);
  for (const table of ["collection", "member", "daily"]) {
    const r = one("SELECT * FROM " + table + "_trade_stats");
    assert.equal(r.unique_traders, 2);
    assert.equal(r.traded_count ?? r.traded_objekts, 28);
    assert.equal(r.trade_sessions, 2);
  }
});
test("one-way gifts count as transfers without creating traders or swaps", async (t) => {
  const { tick, one } = sandbox(t);
  await tick(swap(1));
  for (const table of ["collection", "member", "daily"]) {
    const r = one("SELECT * FROM " + table + "_trade_stats");
    assert.equal(r.unique_traders, 0);
    assert.equal(r.direct_transfer_count ?? r.direct_transfers, 1);
    assert.equal(r.trade_sessions, 0);
  }
});
test("use a closed event-time window even when the first two legs are reciprocal", async (t) => {
  const { tick, one } = sandbox(t);
  await tick(swap(2, start, 600));
  assert.equal(one("SELECT count(*) n FROM recent_trades").n, 0);
  await tick(swap(2, start + 6, 10, 50), start + 7);
  await tick([], start + 1900);
  assert.equal(one("SELECT traded_count n FROM collection_trade_stats").n, 4);
});
test("candidate evidence fails closed across Polygon contracts, missing replies and incomplete sets", async (t) => {
  sandbox(t);
  const absent = {
    error: { code: 3, message: "ERC721: owner query for nonexistent token" },
  };
  for (const [responses, expected] of [
    [[{ result: topic(33) }, absent, { result: topic(34) }, absent], false],
    [[{ result: topic(33) }, absent, { result: null }, absent], false],
    [[{ result: topic(33) }, { result: topic(33) }], false],
    [[{ result: topic(33) }, absent, { result: topic(33) }, absent], true],
  ]) {
    globalThis.fetch = async () => Response.json(responses.shift());
    assert.equal(!!(await detectLegacyPolygonAddress([1, 2])), expected);
  }
  const logs = [1, 2].map((tokenId) => ({
    chain: "polygon",
    contract: "a",
    to: "owner",
    tokenId,
  }));
  assert.equal(matchesMigration("owner", logs, [1, 2]), true);
  assert.equal(matchesMigration("owner", logs, [1]), false);
  assert.equal(
    matchesMigration("owner", [...logs, { ...logs[0], contract: "b" }], [1, 2]),
    false,
  );
});
test("Abstract uses the historical header or rejects a missing date", async (t) => {
  sandbox(t);
  let available = true;
  globalThis.fetch = async (_url, init) => {
    const {
      method,
      params: [p],
    } = JSON.parse(init.body);
    const log = mint(1);
    delete log.blockTimestamp;
    return Response.json({
      result:
        method === "eth_blockNumber"
          ? hex(start)
          : method === "eth_getBlockByNumber"
            ? available
              ? { number: p, timestamp: hex(1750000000) }
              : null
            : p.topics[2]
              ? [{ ...log, address: p.address }]
              : [],
    });
  };
  const load = () => fetchAbstractWalletLogs("0x" + topic(1).slice(-40));
  assert.equal(
    (await load()).logs[0].timestamp,
    new Date(1750000000000).toISOString(),
  );
  available = false;
  await assert.rejects(load(), /header/);
});
