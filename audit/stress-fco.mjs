// Synthetic regression at edition scale. Only the in-memory fixture is written.
import assert from "node:assert/strict";
import { createDb, saleRounds } from "@objekt-stats/db";
import { fixture, mint, start, spin } from "../apps/web/test/live-fixture.mjs";
import { archiveTracked } from "../apps/web/src/lib/server/tracked-archive.ts";
import { withSyncLease } from "../apps/web/src/lib/server/live-lease.ts";
import { recomputeSaleRoundsInD1 } from "../apps/web/src/lib/server/live-sync.ts";
import { roundCoverage } from "../apps/web/src/lib/server/retained-ledger.ts";
import {
  estimatedGross,
  readMemberTotals,
} from "../apps/web/src/lib/server/release-accounting.ts";

const f = fixture();
const original = globalThis.fetch;
try {
  await f.tick([mint(1, start, 2), mint(2, start, 3)]);
  f.db.exec(`
    BEGIN;
    INSERT INTO live_mint_events
      (token_id,tx_hash,log_index,block_number,minted_at,minter,tx_wallet_mints,status,collection_slug,spin_reward,wallet_applied,spin_input_season)
    WITH RECURSIVE n(i) AS (VALUES(3) UNION ALL SELECT i+1 FROM n WHERE i<394000)
    SELECT i,printf('0x%064x',i),0,${start},'2026-12-10T01:00:00.000Z',
        printf('0x%040x',2+((i*17)%25000)),1,'published',
        (SELECT slug FROM collections WHERE member_id=CASE WHEN (i%7)<4 THEN 's1' ELSE 's2' END),
        i%4=0,1,CASE WHEN i%4=0 THEN 'Divine02' END FROM n;
    UPDATE collections SET
      total_mints=(SELECT count(*) FROM live_mint_events WHERE collection_slug=collections.slug),
      unique_minters=(SELECT count(DISTINCT minter) FROM live_mint_events WHERE collection_slug=collections.slug);
    INSERT OR REPLACE INTO live_round_buyers
      SELECT (SELECT slug FROM sale_rounds),c.member_id,e.minter,count(*),max(e.minted_at)
      FROM live_mint_events e JOIN collections c ON c.slug=e.collection_slug GROUP BY c.member_id,e.minter;
    COMMIT;
  `);
  const t = performance.now();
  await f.tick([spin(500001, start + 6), mint(500002, start + 7)], start + 8);
  const elapsedMs = Math.round(performance.now() - t);
  const round = f.one("SELECT * FROM sale_rounds");
  const check =
    f.one(`SELECT count(*) AS supply, count(DISTINCT minter) AS recipients,
    SUM(1-spin_reward) AS eligible, count(DISTINCT CASE WHEN spin_reward=0 THEN minter END) AS buyers,
    SUM(spin_reward) AS rewards FROM live_mint_events`);
  assert.equal(check.supply, 394001);
  assert.equal(check.rewards, 98501);
  assert.equal(check.eligible, 295500);
  assert.equal(round.sale_mechanic, "member_select");
  assert.equal(round.include_in_popularity, 1);
  assert.equal(round.total_mints, check.supply);
  assert.equal(round.unique_buyers, check.buyers);
  const paid = await readMemberTotals(f.DB, "triples");
  assert.equal(
    paid.results.reduce((s, r) => s + r.paid_mints, 0),
    check.eligible,
  );
  const [price] = await createDb(f.DB)
    .select({ gross: estimatedGross })
    .from(saleRounds);
  assert.equal(price.gross, check.eligible * 3.29);
  const ranks = f.db
    .prepare(
      `SELECT member_id,rank() OVER(ORDER BY COUNT(*) DESC) AS mint_rank,
      rank() OVER(ORDER BY COUNT(DISTINCT minter) DESC) AS buyer_rank
    FROM live_mint_events e JOIN collections c ON e.collection_slug=c.slug
    WHERE e.spin_reward=0 GROUP BY member_id`,
    )
    .all();
  const stats = f.db.prepare("SELECT * FROM sale_round_member_stats").all();
  assert.equal(stats.length, 2);
  for (const stat of stats) {
    const rank = ranks.find((r) => r.member_id === stat.member_id);
    assert.equal(stat.rank, rank.mint_rank);
    assert.equal(stat.unique_buyers_rank, rank.buyer_rank);
    const oracle = f.db
      .prepare(
        `SELECT SUM(qty) AS mints,COUNT(*) AS buyers,MAX(qty) AS top FROM (
        SELECT minter,COUNT(*) AS qty FROM live_mint_events e JOIN collections c ON c.slug=e.collection_slug
        WHERE c.member_id=? AND spin_reward=0 GROUP BY minter
    )`,
      )
      .get(stat.member_id);
    assert.equal(stat.mint_count, oracle.mints);
    assert.equal(stat.unique_buyers, oracle.buyers);
    assert.ok(
      Math.abs(stat.top_buyer_share_pct - (100 * oracle.top) / oracle.mints) <
        0.01,
    );
  }
  console.log({ ...check, elapsedMs });
  if (process.argv.includes("--archive")) {
    f.db.exec(
      "INSERT INTO processed_live_mints SELECT token_id,minted_at FROM live_mint_events WHERE token_id BETWEEN 3 AND 394000",
    );
    const now = Date.now;
    let page;
    const bucket = {
      async put(key, data) {
        page = data;
      },
      async get() {
        return { size: Buffer.byteLength(page), text: async () => page };
      },
    };
    try {
      Date.now = () => Date.UTC(2099, 0, 1);
      await withSyncLease(f.DB, async (owner) => {
        while (await archiveTracked(f.DB, bucket, owner, "30")) {}
      });
    } finally {
      Date.now = now;
    }
    assert.equal(
      f.one("SELECT count(*) n FROM archived_mints").n,
      check.supply,
    );
    assert.equal(f.one("SELECT count(*) n FROM live_round_buyers").n, 0);
    const recomputeStart = performance.now();
    await recomputeSaleRoundsInD1(createDb(f.DB), f.DB);
    const rebuildMs = Math.round(performance.now() - recomputeStart);
    assert.deepEqual(f.one("SELECT * FROM sale_rounds"), round);
    assert.deepEqual(
      f.db.prepare("SELECT * FROM sale_round_member_stats").all(),
      stats,
    );
    assert.deepEqual(
      (await readMemberTotals(f.DB, "triples")).results,
      paid.results,
    );
    const { n, recipients, buyers, rewards } = f.db
      .prepare(roundCoverage)
      .get(round.slug);
    assert.deepEqual(
      { n, recipients, buyers, rewards },
      {
        n: check.supply,
        recipients: check.recipients,
        buyers: check.buyers,
        rewards: check.rewards,
      },
    );
    console.log({
      archived: n,
      rebuildMs,
      verified: "edition, members, earnings inputs and wallets",
    });
  }
} finally {
  globalThis.fetch = original;
  f.db.close();
}
