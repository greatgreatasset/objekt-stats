// Run after npm run build. This never binds the selected site as live D1.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { generation, start, end, reference } from "./worker-evidence.mjs";
import { migrate, sandbox, unavailable } from "./worker-local.mjs";
import { digest } from "./custody.mjs";
import { fingerprint } from "./site-template.mjs";
import { hex, topic, transfer } from "../apps/web/test/live-fixture.mjs";
import { BASE_ADDRESSES } from "../packages/indexer/src/constants.ts";

export const file = join(generation, "fixture.json");
assert.equal(
  await digest(file),
  "a37f7b29df69e9057633cfbba807e8f039770f63457615c8cafc5485afd6bdca",
);
const { headers, prior, events, metadata, roster } = JSON.parse(
  readFileSync(file, "utf8"),
);
const meta = new Map(metadata);
const expected = reference([...prior, ...events], meta);
const byHeight = new Map(headers.map((b) => [b.height, b]));
const iso = (t) => new Date(t * 1000).toISOString();
const logs = events.map((e) => ({
  address: e.contract,
  blockNumber: hex(e.block_number),
  blockHash: e.block_hash,
  blockTimestamp: hex(e.block_time),
  logIndex: hex(e.log_index),
  transactionHash: e.tx_hash,
  topics: [
    transfer,
    topic(BigInt(e.sender)),
    topic(BigInt(e.recipient)),
    topic(e.token_id),
  ],
}));
const fault = {};
export {
  headers,
  events,
  meta,
  expected,
  byHeight,
  iso,
  prior,
  rpc,
  fault,
  state,
  seed,
  seedCursor,
  anchor,
  upgrade,
  drain,
  verify,
  checkpoint,
};
const rpc = async (req) => {
  const url = new URL(req.url);
  if (
    url.hostname === "api.cosmo.fans" &&
    /^\/bff\/v3\/objekts\/nft-metadata\/\d+$/.test(url.pathname)
  ) {
    const id = Number(url.pathname.split("/").at(-1));
    if (fault.hold?.has(id)) return new Response(null, { status: 404 });
    if (fault.missing === id) {
      fault.missing = null;
      return new Response(null, { status: 404 });
    }
    const m = meta.get(id);
    if (!m) return unavailable();
    const attrs = {
      artist: m.artistId,
      season: m.season,
      member: m.rawMember,
      class: m.objektClass,
      collection: m.collectionNo,
    };
    return Response.json({
      attributes: Object.entries(attrs).map(([trait_type, value]) => ({
        trait_type,
        value,
      })),
    });
  }
  if (url.hostname !== "base.invalid") return unavailable();
  const { method, params } = await req.json();
  let result;
  if (method === "eth_blockNumber") result = hex(fault.head ?? end);
  else if (method === "eth_getBlockByNumber") {
    const h = byHeight.get(Number(params[0]));
    if (!h) return unavailable();
    result = {
      number: params[0],
      timestamp: hex(h.time),
      hash: fault.fork ? topic(0) : h.hash,
    };
  } else if (
    method === "eth_getLogs" &&
    params[0].address === BASE_ADDRESSES.OBJEKT &&
    params[0].topics[0] === transfer
  ) {
    const a = Number(params[0].fromBlock),
      b = Number(params[0].toBlock);
    assert(a >= start && b <= (fault.head ?? end) && a <= b);
    result = logs.filter(
      (l) => Number(l.blockNumber) >= a && Number(l.blockNumber) <= b,
    );
  } else return unavailable();
  return Response.json({ result });
};
async function seed({ db }) {
  assert.equal(await migrate(db, 16), 17);
  const writes = [];
  for (const [table, rows] of Object.entries(roster)) {
    for (const row of rows)
      writes.push(
        db
          .prepare(
            "INSERT INTO " +
              table +
              " VALUES(" +
              Object.keys(row)
                .map(() => "?")
                .join(",") +
              ")",
          )
          .bind(...Object.values(row)),
      );
  }
  await db.batch(writes);
  await seedCursor(db);
}
async function seedCursor(db) {
  const writes = [];
  const at = iso(headers[0].time);
  writes.push(
    db
      .prepare("INSERT INTO sync_state VALUES('base',?,?,0,?)")
      .bind(start, at, at),
  );
  for (const e of prior) {
    const m = meta.get(e.token_id);
    writes.push(
      db
        .prepare(
          `INSERT INTO processed_live_spins(tx_hash,log_index,wallet,token_id,spun_at,
     input_artist_id,input_season,synced_at) VALUES(?,?,?,?,?,?,?,?)`,
        )
        .bind(
          e.tx_hash,
          e.log_index,
          e.sender,
          e.token_id,
          iso(e.block_time),
          m.artistId === "idntt" ? null : m.artistId,
          m.season,
          at,
        ),
    );
  }
  await db.batch(writes);
}
async function upgrade({ db, health }) {
  assert.equal(await migrate(db), 10);
  await anchor({ db, health });
}
async function anchor({ db, health }) {
  assert.equal(
    await db.prepare("SELECT count(*) n FROM processed_live_spins").first("n"),
    prior.length,
  );
  assert.equal((await health()).liveSync.complete, null);
  // This sample ends on an empty block. Validate against the closed ledger
  // before handing off. Never manufacture a cursor on a pre-Base backup.
  const cursor = await db
    .prepare("SELECT * FROM sync_state WHERE chain='base'")
    .first();
  assert.equal(cursor.last_indexed_block, start);
  assert.equal(cursor.last_indexed_timestamp, iso(headers[0].time));
  await db
    .prepare(
      `INSERT INTO live_sync_guard(chain,owner,expires_at,block_number,block_hash,complete)
 VALUES ('base','handoff',0,?,?,0)`,
    )
    .bind(start, headers[0].hash)
    .run();
}
async function state(db) {
  return db
    .prepare(
      `SELECT s.last_indexed_block cursor,s.total_tokens_indexed resolved,g.block_hash hash,g.complete,
   (SELECT count(*) FROM live_spin_queue) spins,(SELECT count(*) FROM live_mint_events WHERE status='pending') pending,
   (SELECT count(*) FROM live_mint_events WHERE status='applied') applied FROM sync_state s JOIN live_sync_guard g USING(chain) WHERE chain='base'`,
    )
    .first();
}
async function drain({ db, tick, health }) {
  for (let n = 1; n <= 220; n++) {
    const r = await tick();
    assert.equal(r.outcome, "ok");
    const s = await state(db);
    if (n % 50 === 0 || n === 1)
      console.log("Progress", n, s.cursor, s.pending, s.spins);
    assert(s && s.hash === byHeight.get(s.cursor)?.hash);
    if (
      s.cursor === end &&
      s.complete &&
      !s.pending &&
      !s.spins &&
      !s.applied
    ) {
      assert.equal(s.resolved, expected.size);
      const h = await health();
      assert(h.liveSync.lastPublishedAt);
      assert.equal(h.liveSync.catchingUp, false);
      return n;
    }
  }
  throw Error("Queues failed to drain");
}

async function verify(db, reviewed = null, historical = null) {
  const seasonalCheck = readFileSync(
    new URL("seasonal-checks.sql", import.meta.url),
    "utf8",
  );
  // The full-population drill checks distributions and wallet keys on
  // the stopped database instead of pulling them through the D1 proxy.
  if (!historical)
    assert.deepEqual((await db.prepare(seasonalCheck).all()).results, []);
  const checks = readFileSync(
    new URL("live-reconcile.sql", import.meta.url),
    "utf8",
  )
    .split("-- Each remaining query")[1]
    .split("\n")
    .slice(1)
    .join("\n")
    .replace(/^--.*$/gm, "")
    .split(";")
    .filter((s) => s.trim());
  assert.equal(checks.length, 10);
  for (const sql of checks)
    assert.equal((await db.prepare(sql).all()).results.length, 0, sql);
  const rows = async (sql) => (await db.prepare(sql).all()).results;
  const mints = await rows(
    "SELECT * FROM live_mint_events ORDER BY block_number,log_index",
  );
  const inputs = await rows(
    "SELECT * FROM processed_live_spins ORDER BY spun_at,block_number,log_index",
  );
  const matches = new Map(
    inputs
      .filter((i) => i.status === "paired")
      .map((i) => [i.reward_token_id, i]),
  );
  const refs = events.filter((e) => e.kind === "mint");
  assert.equal(mints.length, refs.length);
  assert.equal(
    inputs.length,
    prior.length + events.filter((e) => e.kind === "spin").length,
  );
  const allSpins = new Map(
    [...prior, ...events]
      .filter((e) => e.kind === "spin")
      .map((e) => [e.tx_hash + ":" + e.log_index, e]),
  );
  for (const s of inputs) {
    const key = s.tx_hash + ":" + s.log_index,
      e = allSpins.get(key);
    assert(
      e &&
        s.wallet === e.sender &&
        s.token_id === e.token_id &&
        s.spun_at === iso(e.block_time),
    );
    assert.equal(
      s.block_number,
      e.block_number > start ? e.block_number : null,
    );
    assert.equal(s.input_season, meta.get(s.token_id).season);
    allSpins.delete(key);
  }
  assert.equal(allSpins.size, 0);
  assert.equal(
    matches.size,
    inputs.filter((i) => i.status === "paired").length,
  );
  const wallets = new Map(),
    daily = new Map();
  const extra = { unresolved: 0, physical_scan: 0, shop: 0, pass: 0 };
  const walletKey = (member, season, wallet) =>
    [member, season, wallet].join("|");
  let wrong = 0,
    changed = 0,
    tracked = 0,
    eligible = 0,
    crossBoundary = 0,
    crossSeason = 0;
  for (const [i, m] of mints.entries()) {
    const e = refs[i],
      p = expected.get(e.token_id),
      card = meta.get(e.token_id);
    assert.equal(m.token_id, e.token_id);
    assert(
      m.minter === e.recipient &&
        m.tx_hash === e.tx_hash &&
        m.log_index === e.log_index &&
        m.block_number === e.block_number &&
        m.minted_at === iso(e.block_time),
    );
    assert.equal(m.tx_wallet_mints, p.n);
    assert.equal(m.status, card.artistId === "idntt" ? "ignored" : "published");
    if (m.status === "published") {
      tracked++;
      assert.equal(m.collection_slug, card.slug);
    }
    if (m.status === "published") {
      const day = card.slug + "|" + m.minted_at.slice(0, 10);
      const d = daily.get(day) ?? { n: 0, wallets: new Set() };
      d.n++;
      d.wallets.add(m.minter);
      daily.set(day, d);
    }
    // Independent oracle for this frozen interval. Do not use the Worker's
    // classifier to decide what that same classifier should have returned.
    if (
      !p.input &&
      !card.held &&
      (card.basis === "seasonal" ||
        card.basis === "unverified" ||
        (card.basis === "physical_scan" && card.objektClass === "Double"))
    ) {
      if (card.basis === "seasonal") eligible++;
      else if (card.basis === "physical_scan") extra.physical_scan++;
      else if (!reviewed) extra.unresolved++;
      else if (reviewed.get(card.slug)?.event === "triples-pass-november-2026")
        extra.pass++;
      else {
        assert(
          ["triples-winter-hope", "artms-atom02-motion-3rd-edition"].includes(
            reviewed.get(card.slug)?.event,
          ),
        );
        extra.shop++;
      }
      if (
        card.basis !== "unverified" ||
        reviewed?.get(card.slug)?.provenance === "shop_paid"
      ) {
        const k = walletKey(card.member_id, card.season, m.minter);
        wallets.set(k, (wallets.get(k) ?? 0) + 1);
      }
    }
    const match = matches.get(m.token_id);
    assert.equal(m.spin_reward, Number(!!match));
    assert.equal(m.spin_input_season, match?.input_season ?? null);
    if (match && match.block_number === null) crossBoundary++;
    if (match && match.input_season !== card.season) crossSeason++;
    if (!!match !== !!p.input) wrong++;
    else if (
      match &&
      (match.tx_hash !== p.input[0] ||
        match.log_index !== p.input[1] ||
        m.spin_input_season !== p.input[2])
    )
      changed++;
  }
  for (const row of await rows(
    "SELECT * FROM collection_daily_mints WHERE mint_count>0",
  )) {
    const key = row.collection_slug + "|" + row.mint_date;
    const d = daily.get(key);
    assert(
      d && d.n === row.mint_count && d.wallets.size === row.unique_minters,
      "Card day mismatch",
    );
    daily.delete(key);
  }
  assert.equal(daily.size, 0);
  if (historical) historical.expectWallets(wallets);
  else
    for (const row of await rows(
      "SELECT * FROM seasonal_wallet_leaderboard WHERE objekt_count>0",
    )) {
      const key = walletKey(row.member_id, row.season, row.wallet);
      assert.equal(
        wallets.get(key),
        row.objekt_count,
        "Live cutoff wallet mismatch",
      );
      wallets.delete(key);
    }
  if (!historical) assert.equal(wallets.size, 0);
  const counts = await db
    .prepare(
      `SELECT (SELECT sum(total_mints) FROM collections) supply,
 (SELECT sum(mint_count) FROM collection_daily_mints) daily,
 (SELECT count(*) FROM processed_live_mints) markers,
 (SELECT sum(objekt_count) FROM seasonal_wallet_leaderboard) seasonal,
 (SELECT sum(objekt_total_eligible) FROM seasonal_leaderboard_cutoffs) cutoffs,
 (SELECT sum(mint_count) FROM sale_round_member_stats x JOIN sale_rounds r ON r.slug=x.round_slug
 WHERE r.objekt_class='First' AND r.on_offline='online') fco,
 (SELECT count(*) FROM pending_p2p_transfers) transfers`,
    )
    .first();
  console.log({
    tracked,
    eligible,
    paired: matches.size,
    crossBoundary,
    crossSeason,
    wrong,
    changed,
    checks: checks.length,
    ...counts,
    extra,
  });
  assert.equal(wrong + changed, 0);
  assert.equal(counts.supply, tracked);
  assert.equal(counts.daily, tracked);
  assert.equal(counts.markers, refs.length);
  assert.equal(counts.cutoffs, counts.seasonal);
  assert.equal(counts.fco, eligible);
  assert.equal(
    counts.seasonal,
    (historical?.objects ?? 0) + eligible + extra.shop + extra.physical_scan,
  );
  assert.deepEqual(
    extra,
    reviewed
      ? { unresolved: 0, physical_scan: 29, shop: 366, pass: 2 }
      : { unresolved: 368, physical_scan: 29, shop: 0, pass: 0 },
  );
  assert.equal(
    counts.transfers,
    events.filter((e) => e.kind === "other").length,
  );
  assert.equal(crossBoundary, 3);
  return checkpoint(db, historical);
}

async function checkpoint(db, historical = null) {
  // The sealed primary controls predate 0026 and stored zero in this one
  // field. Prove the real value and exact wallet set first, then reproduce
  // the old representation only for those controls. These fixtures start
  // with no historical Spin outcomes and never archive.
  const walletChecks = await db.prepare(`
    WITH inputs AS (SELECT input_artist_id artist_id,lower(wallet) wallet
      FROM processed_live_spins WHERE status IN ('paired','blank') AND input_artist_id IN ('triples','artms')),
    expected AS (SELECT artist_id,count(*) n,count(DISTINCT wallet) w FROM inputs GROUP BY artist_id)
    SELECT 1 FROM expected e FULL JOIN spin_outcome_stats s USING(artist_id)
    FULL JOIN spin_wallet_coverage c USING(artist_id)
    WHERE e.n IS NOT s.total_paired_spins OR e.n IS NOT c.outcomes OR e.w IS NOT c.wallets OR e.w IS NOT s.unique_spinners
    UNION ALL SELECT 1 FROM (SELECT * FROM inputs EXCEPT SELECT * FROM spin_wallets)
    UNION ALL SELECT 1 FROM (SELECT * FROM spin_wallets EXCEPT SELECT * FROM inputs)
    LIMIT 1`).first();
  assert.equal(walletChecks, null, "Incorrect distinct Spin wallets");
  // Compare the durable primary facts, excluding processing clocks, retry
  // counters, lease owners and other operational fields.
  const result = {};
  for (const table of [
    "live_mint_events",
    "processed_live_spins",
    "processed_live_mints",
    "live_round_buyers",
    "collections",
    "collection_daily_mints",
    "sale_rounds",
    "sale_round_collections",
    "sale_round_member_stats",
    "seasonal_wallet_leaderboard",
    "seasonal_leaderboard_cutoffs",
    "spin_outcome_stats",
    "spin_member_outcome_stats",
  ]) {
    if (historical && table === "seasonal_wallet_leaderboard") continue;
    const columns = (
      await db.prepare("PRAGMA table_info(" + table + ")").all()
    ).results
      .map((c) => c.name)
      .filter(
        (c) =>
          ![
            "updated_at",
            "synced_at",
            "attempts",
            "retry_at",
            "last_error",
          ].includes(c),
      );
    const projection = columns.map((c) =>
      table === "spin_outcome_stats" && c === "unique_spinners" ? "0 AS unique_spinners" : c);
    const rows = await db
      .prepare("SELECT " + projection.join(",") + " FROM " + table)
      .raw();
    result[table] = fingerprint(rows.map((r) => JSON.stringify(r)).sort());
  }
  return result;
}
async function expectFailure(tick) {
  const r = await tick();
  assert.equal(r.outcome, "exception");
}
// Separate partial-block legacy fixture. Keep the old marker and pick up
// the other two mints plus the Spin on the first overlapping scan.
async function overlap({ db, tick }) {
  const height = start + 6,
    at = iso(byHeight.get(height).time);
  const mints = events.filter(
    (e) => e.kind === "mint" && e.block_number === height,
  );
  assert.equal(mints.length, 3);
  const seen = [events[0], mints[0]];
  await db.batch([
    db
      .prepare(
        "UPDATE sync_state SET last_indexed_block=?,last_indexed_timestamp=?,total_tokens_indexed=2 WHERE chain='base'",
      )
      .bind(height, at),
    ...seen.map((e) =>
      db
        .prepare("INSERT INTO processed_live_mints VALUES(?,?)")
        .bind(e.token_id, at),
    ),
  ]);
  assert.equal(await migrate(db), 10);
  fault.head = height;
  try {
    for (let i = 0; i < 2; i++) {
      assert.equal((await tick()).outcome, "ok");
      const s = await state(db);
      assert.equal(s.cursor, height);
      assert.equal(s.hash, byHeight.get(height).hash);
      assert.equal(s.resolved, 4);
      const ids = await db
        .prepare("SELECT token_id FROM live_mint_events ORDER BY log_index")
        .raw();
      assert.deepEqual(
        ids,
        mints.slice(1).map((e) => [e.token_id]),
      );
      assert.equal(
        await db
          .prepare(
            "SELECT count(*) n FROM processed_live_spins WHERE block_number=?",
          )
          .bind(height)
          .first("n"),
        1,
      );
    }
  } finally {
    delete fault.head;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await sandbox(async ({ run, snapshots }) => {
    await run(null, unavailable, seed, "before");
    await run("before", rpc, overlap);
    await run("before", unavailable, upgrade, "ready");
    snapshots.set("wrong", {
      ...snapshots.get("before"),
      hash: snapshots.get("ready").hash,
    });
    await assert.rejects(
      run("wrong", unavailable, () => assert.fail("Unverified backup ran")),
      /Backup digest mismatch/,
    );
    // Stop after a committed supply change but before publication. The first
    // metadata request also fails, leaving a durable retry alongside the work.
    await run(
      "ready",
      rpc,
      async ({ db, tick, health }) => {
        fault.missing = events[0].token_id;
        await db
          .prepare(
            `CREATE TRIGGER stop_publish BEFORE UPDATE OF status ON live_mint_events
    WHEN new.status='published' BEGIN SELECT RAISE(ABORT,'drill_publish_stop'); END`,
          )
          .run();
        await expectFailure(tick);
        assert.equal(fault.missing, null);
        const s = await state(db);
        assert(s.applied > 0 && s.pending > 0 && s.spins > 0 && !s.complete);
        assert.equal((await health()).liveSync.awaitingPublication, s.applied);
        assert.equal(
          await db
            .prepare(
              "SELECT count(*) n FROM live_mint_events WHERE last_error='not_found'",
            )
            .first("n"),
          1,
        );
        await db.prepare("DROP TRIGGER stop_publish").run();
        const before = await checkpoint(db);
        fault.fork = true;
        await expectFailure(tick);
        fault.fork = false;
        assert.deepEqual(await state(db), s);
        assert.deepEqual(await checkpoint(db), before);
        console.log("Stopped at", s);
      },
      "interrupted",
    );
    const recovered = await run(
      "interrupted",
      rpc,
      async (ctx) => {
        console.log("Recovery ticks", await drain(ctx));
        return verify(ctx.db);
      },
      "drained",
    );
    await run("drained", rpc, async ({ db, tick }) => {
      assert.deepEqual(await checkpoint(db), recovered);
      const before = await state(db);
      for (const result of await Promise.all([tick(), tick()]))
        assert.equal(result.outcome, "ok");
      assert.deepEqual(await state(db), before);
      assert.deepEqual(await checkpoint(db), recovered);
    });
    // Roll back schema and state together, then take a clean forward path.
    const clean = await run("before", rpc, async (ctx) => {
      await upgrade(ctx);
      console.log("Clean ticks", await drain(ctx));
      return verify(ctx.db);
    });
    assert.deepEqual(recovered, clean);
    console.log("Matched", fingerprint(clean));
  });
