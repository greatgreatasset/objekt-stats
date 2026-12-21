import assert from "node:assert/strict";
import test from "node:test";
import {
  createDb,
  saleRounds,
  members,
  collections,
  saleRoundMemberStats,
} from "@objekt-stats/db";
import { computeMemberEarnings } from "@objekt-stats/stats";
import {
  readRoundAccounting,
  readMemberTotals,
  estimatedGross,
  loadArtistEarningsAggregates,
} from "../src/lib/server/release-accounting.ts";
import { fixture, mint, spin, start, topic } from "./live-fixture.mjs";

function setup(t) {
  const original = globalThis.fetch;
  const f = fixture();
  t.after(() => {
    globalThis.fetch = original;
    f.db.close();
  });
  return f;
}
function metadata(overrides) {
  const attrs = {
    artist: "tripleS",
    member: "SeoYeon",
    season: "Divine02",
    class: "First",
    collection: "101Z",
    ...overrides,
  };
  return Response.json({
    attributes: Object.entries(attrs).map(([trait_type, value]) => ({
      trait_type,
      value,
    })),
  });
}
const info = (f) => ({
  ...f.one(
    "SELECT sale_mechanic, unit_price_usd, include_in_popularity, total_mints, unique_buyers, participating_members FROM sale_rounds",
  ),
});
const shop = {
  sale_mechanic: "member_select",
  unit_price_usd: 3.29,
  include_in_popularity: 1,
};
const asWallet = (log, id) => {
  log.topics[1] = topic(id);
  return log;
};

async function detail(f) {
  const db = createDb(f.DB);
  const [round] = await db.select().from(saleRounds);
  return readRoundAccounting(
    f.DB,
    round,
    await db.select().from(collections),
    await db.select().from(saleRoundMemberStats),
  );
}

for (const source of ["no Apollo", "shop", "Pass+ description"]) {
  test(`160 wallets and a Spin-only recipient keep the edition ranked with ${source}`, async (t) => {
    const f = setup(t);
    if (source !== "no Apollo")
      f.options.fetch = (url) =>
        url.includes("/api/objekts/metadata/")
          ? Response.json({
              total: 160,
              transferable: 160,
              data:
                source === "shop"
                  ? {
                      collectionId: url.split("/").at(-1),
                      description: "Sold on the COSMO app shop.",
                      event: {
                        eventType: "shop",
                        slug: "divine02-shop",
                        name: "Divine02 shop",
                      },
                    }
                  : {
                      collectionId: url.split("/").at(-1),
                      description: "COSMO Talk Pass+ monthly subscription",
                      event: {
                        slug: "pass-december-2026",
                        name: "Pass+ December 2026",
                      },
                    },
            })
          : null;
    await f.tick(
      Array.from({ length: 160 }, (_, i) => mint(i + 1, start, i + 2)),
    );
    if (source === "Pass+ description")
      assert.equal(
        f.one("SELECT provenance_class FROM apollo_drop_metadata")
          ?.provenance_class,
        "pass_plus",
      );
    const before = {
      ...shop,
      total_mints: 160,
      unique_buyers: 160,
      participating_members: 2,
    };
    assert.deepEqual(info(f), before);
    const stats = () =>
      f.db
        .prepare("SELECT * FROM sale_round_member_stats ORDER BY member_id")
        .all();
    const original = stats();
    await f.tick([spin(201, start + 6), mint(202, start + 7)], start + 8);
    assert.deepEqual(info(f), { ...before, total_mints: 161 });
    assert.deepEqual(stats(), original);
    assert.deepEqual(await detail(f), {
      totalsMatch: true,
      walletsVerified: true,
      eligibleMints: 160,
      pairedRewards: 1,
      recipientWallets: 161,
    });
    assert.equal(
      f.one("SELECT sum(mint_count) n FROM collection_daily_mints").n,
      161,
    );
    assert.equal(
      f.one("SELECT sum(objekt_count) n FROM seasonal_wallet_leaderboard").n,
      160,
    );
    const { results } = await readMemberTotals(f.DB, "triples");
    assert.equal(
      results.reduce((s, r) => s + r.paid_mints, 0),
      160,
    );
    assert.equal(
      results.reduce((s, r) => s + r.all_time_mints, 0),
      161,
    );
    assert.equal(
      results.reduce((s, r) => s + r.paid_spun, 0),
      1,
    );
    const db = createDb(f.DB);
    const [overview] = await db
      .select({ gross: estimatedGross })
      .from(saleRounds);
    assert.equal(overview.gross, 160 * 3.29);
    const dataset = await loadArtistEarningsAggregates(f.DB, "triples");
    assert.equal(dataset.seasons[0].pairedSpinInputs, 1);
    const roster = await db.select().from(members);
    for (const deductSpinMints of [true, false]) {
      const result = computeMemberEarnings({
        ...dataset,
        members: roster,
        artistId: "triples",
        config: { deductSpinMints },
      });
      assert.equal(result.totals.rawFcoMints, 161);
      assert.equal(result.totals.paidFcoMints, 160);
      assert.equal(result.totals.estSpinFcoMints, 1);
    }
    await f.tick([mint(203, start + 9, 207)], start + 10);
    assert.deepEqual(info(f), {
      ...before,
      total_mints: 162,
      unique_buyers: 161,
    });
    assert.equal((await detail(f)).walletsVerified, true);
  });
}

test("one wallet across members, two cards and two rewards has only its purchases ranked", async (t) => {
  const f = setup(t);
  await f.tick([mint(1), mint(2), mint(3, start, 2)]);
  f.options.fetch = (url) =>
    url.includes("nft-metadata/") &&
    !url.endsWith("/11") &&
    !url.endsWith("/12")
      ? metadata({ collection: "108Z" })
      : null;
  await f.tick(
    [
      spin(11, start + 6),
      mint(4, start + 7),
      mint(5, start + 8),
      spin(12, start + 9),
      mint(6, start + 10),
    ],
    start + 12,
  );
  assert.deepEqual(info(f), {
    ...shop,
    total_mints: 6,
    unique_buyers: 2,
    participating_members: 2,
  });
  const first = f.one(
    "SELECT * FROM sale_round_member_stats WHERE member_id='s1'",
  );
  assert.equal(first.mint_count, 3);
  assert.equal(first.unique_buyers, 2);
  assert.equal(first.mints_per_buyer, 1.5);
  assert.ok(Math.abs(first.top_buyer_share_pct - 200 / 3) < 0.01);
  assert.equal(first.share_pct, 75);
  assert.equal((await detail(f)).pairedRewards, 2);
  assert.equal(
    f.one("SELECT SUM(mint_count) AS n FROM live_round_buyers").n,
    6,
  );
});

test("an auto edition previously excluded as mixed repairs on an idle tick without Apollo", async (t) => {
  const f = setup(t);
  await f.tick([mint(1, start, 2), mint(2, start, 3)]);
  await f.tick([spin(11, start + 6), mint(3, start + 7)], start + 10);
  f.db.exec(
    "UPDATE sale_rounds SET sale_mechanic='mixed', unit_price_usd=NULL, include_in_popularity=0, unique_buyers=3",
  );
  assert.equal((await f.tick([], start + 12)).roundsUpdated, 1);
  assert.deepEqual(info(f), {
    ...shop,
    total_mints: 3,
    unique_buyers: 2,
    participating_members: 2,
  });
  assert.equal((await f.tick([], start + 13)).roundsUpdated, 0);
  assert.equal((await detail(f)).walletsVerified, true);
});

test("a reward-only edition stays in supply, gains its first ranking on a later sale", async (t) => {
  const f = setup(t);
  await f.tick([mint(1, start, 2)]);
  f.options.fetch = (url) =>
    url.endsWith("/2")
      ? metadata({ collection: "109Z", member: "HyeRin" })
      : null;
  await f.tick([spin(11, start + 6), mint(2, start + 7)], start + 8);
  const second = () => ({
    ...f.one(
      "SELECT total_mints, unique_buyers, participating_members,include_in_popularity FROM sale_rounds WHERE slug LIKE '%ed2-digital'",
    ),
  });
  assert.deepEqual(second(), {
    total_mints: 1,
    unique_buyers: 0,
    participating_members: 0,
    include_in_popularity: 0,
  });
  assert.equal(
    f.one(
      "SELECT COUNT(*) n FROM sale_round_member_stats WHERE round_slug LIKE '%ed2-digital'",
    ).n,
    0,
  );
  f.options.card = "116Z";
  await f.tick([mint(3, start + 10, 3)], start + 12);
  assert.deepEqual(second(), {
    total_mints: 2,
    unique_buyers: 1,
    participating_members: 1,
    include_in_popularity: 1,
  });
  assert.equal(
    f.one(
      "SELECT member_id FROM sale_round_member_stats WHERE round_slug LIKE '%ed2-digital'",
    ).member_id,
    "s1",
  );
});

test("queued Spin metadata delays its possible output while another wallet publishes", async (t) => {
  const f = setup(t);
  await f.tick([mint(1, start, 2)]);
  f.options.fetch = (url) =>
    url.endsWith("/11") ? new Response(null, { status: 404 }) : null;
  const res = await f.tick(
    [spin(11, start + 6), mint(3, start + 7), mint(4, start + 8, 3)],
    start + 10,
  );
  assert.equal(res.pendingMints, 1);
  assert.equal(
    f.one("SELECT status FROM live_mint_events WHERE token_id=3").status,
    "pending",
  );
  assert.equal(info(f).unique_buyers, 2);
  f.options.fetch = null;
  await f.tick([], start + 300);
  assert.deepEqual(await detail(f), {
    totalsMatch: true,
    walletsVerified: true,
    pairedRewards: 1,
    eligibleMints: 2,
    recipientWallets: 3,
  });
});

test("an older season's input and the new season's output are reconciled separately", async (t) => {
  const f = setup(t);
  f.options.fetch = (url) =>
    url.includes("/nft-metadata/") &&
    (url.endsWith("/1") || url.endsWith("/11"))
      ? metadata({ season: "Binary02" })
      : null;
  await f.tick([mint(1, start, 2), mint(2, start, 3)]);
  await f.tick([spin(11, start + 6), mint(3, start + 7)], start + 10);
  const { seasons, rows } = await loadArtistEarningsAggregates(f.DB, "triples");
  assert.equal(
    seasons.find((s) => s.season === "Binary02").pairedSpinInputs,
    1,
  );
  assert.equal(
    seasons.find((s) => s.season === "Divine02").pairedSpinInputs,
    0,
  );
  assert.equal(
    rows.find((r) => r.season === "Divine02" && r.memberId === "s1")
      .pairedFcoMints,
    1,
  );
});

test("only eligible singles within 90s from the same artist are paired", async (t) => {
  const f = setup(t);
  f.db.exec(
    "INSERT INTO artists (id,name,cosmo_artist_name,is_primary,accent_color,debut_date) VALUES ('artms','ARTMS','ARTMS',0,'#fff','2024-01-01')",
  );
  await f.tick([mint(1, start, 10)]);
  f.options.fetch = (url) =>
    url.endsWith("/3")
      ? metadata({ artist: "ARTMS" })
      : url.endsWith("/4")
        ? metadata({ collection: "101A" })
        : url.endsWith("/5")
          ? metadata({ collection: "121Z" })
          : null;
  const pack = mint(6, start + 10);
  const second = {
    ...mint(7, start + 10),
    transactionHash: pack.transactionHash,
    logIndex: "0x1",
  };
  await f.tick(
    [
      spin(21, start + 6),
      asWallet(spin(22, start + 6), 2),
      mint(3, start + 7),
      mint(4, start + 8),
      mint(5, start + 9),
      pack,
      second,
      mint(8, start + 96),
      mint(9, start + 97, 2),
    ],
    start + 100,
  );
  assert.deepEqual(
    f.db
      .prepare("SELECT token_id FROM live_mint_events WHERE spin_reward=1")
      .all()
      .map((r) => r.token_id),
    [8],
  );
});

test("same-second Spin pairing follows chain position, including inside a block", async (t) => {
  const f = setup(t);
  const first = { ...mint(3), logIndex: "0x1" };
  const input = { ...spin(11), logIndex: "0x2" };
  const output = { ...mint(4), logIndex: "0x3" };
  await f.tick([output, input, first]);
  assert.equal(
    f.one("SELECT reward_token_id FROM processed_live_spins").reward_token_id,
    4,
  );
  assert.equal(
    f.one("SELECT spin_reward FROM live_mint_events WHERE token_id=3")
      .spin_reward,
    0,
  );
});

test("a Spin cannot pair backwards across blocks with the same timestamp", async (t) => {
  const f = setup(t);
  const first = mint(3);
  const input = {
    ...spin(11, start + 1),
    blockTimestamp: first.blockTimestamp,
  };
  await f.tick([first, input]);
  assert.equal(f.one("SELECT status FROM processed_live_spins").status, "open");
  await f.tick([mint(4, start + 6)], start + 7);
  assert.equal(
    f.one("SELECT reward_token_id FROM processed_live_spins").reward_token_id,
    4,
  );
});

test("curated prices and exclusions survive live FCO recomputation", async (t) => {
  const f = setup(t);
  await f.tick([mint(1, start, 2)]);
  f.db.exec(
    "UPDATE sale_rounds SET is_auto_detected=0, unit_price_usd=2.5, include_in_popularity=0, sale_mechanic='random_pack'",
  );
  await f.tick([spin(11, start + 6), mint(2, start + 7)], start + 10);
  assert.deepEqual(info(f), {
    sale_mechanic: "random_pack",
    unit_price_usd: 2.5,
    include_in_popularity: 0,
    total_mints: 2,
    unique_buyers: 1,
    participating_members: 1,
  });
});

test("an input outside mint history creates no supply and the reward cannot cross the buyer threshold", async (t) => {
  const f = setup(t);
  f.options.fetch = (url) =>
    url.endsWith("/900")
      ? metadata({ collection: "303Z", class: "Double" })
      : null;
  await f.tick([
    spin(900),
    mint(901, start + 1),
    ...Array.from({ length: 149 }, (_, i) => mint(i + 1, start + 2, i + 2)),
  ]);
  assert.equal(f.totals().mints, 150);
  assert.deepEqual(
    {
      ...f.one(
        "SELECT total_mints,spun_count FROM collections WHERE collection_no='303Z'",
      ),
    },
    { total_mints: 0, spun_count: 1 },
  );
  assert.deepEqual(info(f), {
    ...shop,
    total_mints: 150,
    unique_buyers: 149,
    participating_members: 2,
  });
  assert.equal(
    f.one(
      "SELECT count(*) n FROM sale_rounds WHERE include_in_popularity=1 AND unique_buyers>=150",
    ).n,
    0,
  );
  await f.tick([mint(902, start + 7)], start + 10);
  assert.equal(info(f).unique_buyers, 150);
  assert.equal((await detail(f)).eligibleMints, 150);
});

test("the Spin queue budget never turns overflow inputs into purchases", async (t) => {
  const f = setup(t);
  f.options.maxTokens = "15";
  const logs = [];
  for (let i = 1; i <= 34; i++) {
    logs.push(asWallet(spin(100 + i), i), mint(200 + i, start + 1, i));
  }
  await f.tick(logs);
  assert.equal(info(f).unique_buyers, 0);
  assert.equal(f.totals().mints, 15);
  await f.tick(logs, start + 10);
  await f.tick(logs, start + 12);
  assert.equal(f.totals().mints, 34);
  assert.equal(f.one("SELECT SUM(spin_reward) n FROM live_mint_events").n, 34);
  assert.equal(info(f).unique_buyers, 0);
  assert.equal((await detail(f)).walletsVerified, true);
});

test("the 3 editions stay distinct across a roster's first observed member", async (t) => {
  const f = setup(t);
  const numbers = [
    "101Z",
    "108Z",
    "109Z",
    "116Z",
    "117Z",
    "120z",
    "121Z",
    "100Z",
    "101A",
  ];
  f.options.fetch = (url) =>
    url.includes("/nft-metadata/")
      ? metadata({ collection: numbers[Number(url.split("/").at(-1)) - 1] })
      : null;
  await f.tick(numbers.map((_, i) => mint(i + 1)));
  const rounds = f.db.prepare("SELECT * FROM sale_rounds ORDER BY slug").all();
  assert.equal(rounds.length, 6);
  for (const edition of [1, 2, 3]) {
    const row = rounds.find((r) =>
      r.slug.endsWith("ed" + edition + "-digital"),
    );
    assert.equal(row.sale_mechanic, "member_select");
    assert.equal(row.total_mints, 2);
    assert.equal(row.include_in_popularity, 1);
  }
  assert.equal(
    rounds.find((r) => r.slug.endsWith("121z")).sale_mechanic,
    "unverified",
  );
  assert.equal(
    rounds.find((r) => r.slug.endsWith("100z")).sale_mechanic,
    "reward",
  );
  assert.equal(
    rounds.find((r) => r.slug.endsWith("physical")).sale_mechanic,
    "physical_scan",
  );
});
