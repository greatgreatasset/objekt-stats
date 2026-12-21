import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createDb } from "@objekt-stats/db";
import { loadCurationData } from "@objekt-stats/db/curation-loader";
import {
  resolveReleases,
  makeApolloDropKey,
  toApolloSlug,
} from "@objekt-stats/stats";
import {
  heldReleaseKeys,
  reviewedDistributions,
} from "../packages/stats/src/release-holds.ts";
import { fixture, mint, start } from "../apps/web/test/live-fixture.mjs";
import { recomputeSaleRoundsInD1 } from "../apps/web/src/lib/server/live-sync.ts";
import { readMemberTotals } from "../apps/web/src/lib/server/release-accounting.ts";

const card = (member, no = "381Z", season = "Future") => ({
  slug: [season, member, no].join("-"),
  artistId: "triples",
  season,
  collectionNo: no,
  memberId: member,
  rawMemberName: member,
  onOffline: "online",
  objektClass: "Double",
  totalMints: 1,
  uniqueMinters: 1,
  firstMintAt: "2026-12-15",
  lastMintAt: "2026-12-17",
  updatedAt: "2026-12-17",
});
const a = card("Sally"),
  b = card("Kelly");
const approval = (
  c,
  ev = "drop",
  description = "Sold on the COSMO app shop. Select your member.",
) => ({
  sampleApolloSlug: toApolloSlug(c.season, c.rawMemberName, c.collectionNo),
  dropKey: makeApolloDropKey(c.artistId, c.season, c.collectionNo),
  eventSlug: ev,
  eventName: ev,
  description,
  eventType: "shop",
  provenanceClass: "shop_paid",
  isFreeDistribution: false,
});
const plan = (cards, evidence = [], rules = []) =>
  resolveReleases(cards, {
    rules: new Map([["triples", rules]]),
    memberNames: new Map(),
    evidence: new Map(evidence),
  });
test("reviewed historical decisions cover all registered holds, including generated YAML conflicts", () => {
  const curation = loadCurationData();
  const register = readFileSync(
    new URL("CHECKOUT-REGISTER.md", import.meta.url),
    "utf8",
  )
    .split("## Open · ARTMS")[1]
    .split("## Moonshot")[0];
  const packs = readFileSync(
    new URL("PACK-REGISTER.md", import.meta.url),
    "utf8",
  );
  const expected = new Set(
    [
      ...register.matchAll(/^\| \[([a-z0-9-]+)\]/gm),
      ...packs.matchAll(/^\| ([a-z0-9-]+) \| .*?\| Hold \|/gm),
    ].map((m) => m[1]),
  );
  assert.equal(expected.size, 90);
  assert.deepEqual(heldReleaseKeys, expected);
  assert.equal(reviewedDistributions.size, 18);
  for (const slug of [...expected, ...reviewedDistributions.keys()]) {
    const [artistId, s, cls, n] = slug.split("-");
    const season = s[0].toUpperCase() + s.slice(1);
    const rules = curation.roundsByArtist[artistId];
    const curated = rules.find((rule) => rule.slug === slug);
    const testCards = [a, b].map((c) => ({
      ...c,
      artistId,
      season,
      firstMintAt: curated?.startAt ?? c.firstMintAt,
      collectionNo: n.toUpperCase(),
      objektClass: cls === "mco" ? "Motion" : "Double",
    }));
    const r = resolveReleases(testCards, {
      memberNames: new Map(),
      rules: new Map([[artistId, rules]]),
      evidence: new Map(testCards.map((c) => [c.slug, approval(c)])),
    }).rounds.get(slug);
    assert.ok(r, slug);
    assert.equal(r.includeInPopularity, false, slug);
    assert.equal(r.totalMints, 2);
    assert.equal(
      r.saleMechanic,
      reviewedDistributions.get(slug) ?? "unverified",
    );
    assert(!r.unitPriceUsd);
  }
});
test("shop, member choice, partial evidence and conflicting member distributions stay distinct", () => {
  const key = "triples-future-dco-381z";
  const run = (one, two) =>
    plan(
      [a, b],
      [
        [a.slug, one],
        [b.slug, two],
      ],
    ).rounds.get(key);
  for (const r of [
    run(approval(a), approval(a)),
    run(approval(a), undefined),
    run(approval(a), { ...approval(b), provenanceClass: "pass_plus" }),
    run(
      approval(a, "drop", "Sold on the COSMO app shop."),
      approval(b, "drop", "Sold on the COSMO app shop."),
    ),
  ]) {
    assert.equal(r.saleMechanic, "unverified");
    assert.equal(r.unitPriceUsd, null);
    assert(!r.includeInPopularity);
  }
  assert(run(approval(a), approval(b)).includeInPopularity);
  const evidence = [
    [a.slug, approval(a, "one")],
    [b.slug, approval(b, "two")],
  ];
  assert.deepEqual(
    plan([b, a], evidence).rounds,
    plan([a, b], evidence).rounds,
  );
  assert.equal(plan([a, b], evidence).rounds.size, 2);
});
test("curation applies to the member, class, channel and first supply date, never a sibling", () => {
  const rule = {
    slug: "manual",
    title: "Reviewed",
    saleMechanic: "subscription",
    season: a.season,
    objektClass: a.objektClass,
    onOffline: "online",
    startAt: "2026-12-15",
    endAt: "2026-12-15",
    collectionMatchers: {
      seasons: [a.season],
      collectionNos: [a.collectionNo],
      memberIds: [a.memberId],
    },
  };
  const r = plan([a, b], [[a.slug, approval(a)]], [rule]).rounds;
  assert.equal(r.get("manual").saleMechanic, "subscription");
  assert.deepEqual(r.get("manual").collectionSlugs, [a.slug]);
  assert.equal(r.size, 2);
  for (const c of [
    { ...a, firstMintAt: "2026-12-16" },
    { ...a, onOffline: "offline" },
    { ...a, objektClass: "Unit" },
  ])
    assert(!plan([c], [], [rule]).rounds.has("manual"));
  assert.throws(
    () => plan([a], [], [rule, { ...rule, slug: "other" }]),
    /Overlapping/,
  );
});
function setup(t) {
  const f = fixture(),
    original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
    f.db.close();
  });
  Object.assign(f.options, { card: "381Z", cls: "Double" });
  return f;
}
const shop = (url) =>
  url.includes("/api/objekts/metadata/")
    ? Response.json({
        data: {
          collectionId: url.split("/").at(-1),
          description: "Sold on the COSMO app shop. Select your member.",
          event: { slug: "offering", name: "Offering", eventType: "shop" },
        },
      })
    : null;
test("late evidence repairs more than one credit page, survives a lost acknowledgement, and can be withdrawn", async (t) => {
  const f = setup(t);
  const logs = Array.from({ length: 252 }, (_, i) => mint(i + 1, start, i + 1));
  await f.tick(logs);
  f.options.fetch = shop;
  f.options.failAfter = "UPDATE live_mint_events SET wallet_applied = 1";
  await assert.rejects(f.tick([]), /lost acknowledgement/);
  f.options.failAfter = "";
  assert(f.one("SELECT sum(wallet_applied) n FROM live_mint_events").n <= 200);
  for (let i = 0; i < 3; i++) await f.tick([]);
  const balance = () =>
    f.one(
      "SELECT coalesce(sum(objekt_count),0) n FROM seasonal_wallet_leaderboard",
    ).n;
  assert.equal(balance(), 252);
  assert.equal(
    f.one("SELECT sum(wallet_applied) n FROM live_mint_events").n,
    252,
  );
  f.db.exec("UPDATE release_reviews SET retry_at=0");
  f.options.fetch = (url) =>
    url.includes("/api/objekts/metadata/")
      ? Response.json({
          data: {
            collectionId: url.split("/").at(-1),
            description: "Gifted to Pass+ subscribers.",
            event: { slug: "gift", name: "Gift" },
          },
        })
      : null;
  await f.tick([]);
  assert.equal(balance(), 52);
  await f.tick([]);
  assert.equal(balance(), 0);
  assert.equal(
    f.one("SELECT count(*) n FROM seasonal_wallet_leaderboard").n,
    0,
  );
  assert.equal(
    f.one("SELECT count(*) n FROM seasonal_leaderboard_cutoffs").n,
    0,
  );
  assert.equal(
    f.one("SELECT sum(wallet_applied) n FROM live_mint_events").n,
    0,
  );
  assert.equal(f.one("SELECT sum(total_mints) n FROM sale_rounds").n, 252);
  assert.equal(f.one("SELECT sum(credit_pending) n FROM release_reviews").n, 0);
  assert(
    (await readMemberTotals(f.DB, "triples")).results.every(
      (r) => !r.paid_mints,
    ),
  );
});
test("curation insertion and withdrawal republish without transfers and agree with a complete rebuild", async (t) => {
  const f = setup(t);
  f.options.fetch = shop;
  await f.tick([mint(1), mint(2)]);
  const before = f.db.prepare("SELECT * FROM sale_rounds").all();
  const r = {
    slug: "reviewed",
    title: "Reviewed",
    season: "Divine02",
    objektClass: "Double",
    onOffline: "online",
    saleMechanic: "subscription",
    startAt: "2020-01-01",
    collectionMatchers: { seasons: ["Divine02"], collectionNos: ["381Z"] },
  };
  f.db
    .prepare("INSERT INTO release_curation VALUES('triples',1,'revision-a',?)")
    .run(JSON.stringify([r]));
  await f.tick([]);
  assert.equal(
    f.one("SELECT sale_mechanic FROM sale_rounds WHERE slug='reviewed'")
      .sale_mechanic,
    "subscription",
  );
  assert.equal(
    f.one("SELECT sum(wallet_applied) n FROM live_mint_events").n,
    0,
  );
  f.db.exec("UPDATE release_curation SET rules='[]',revision='revision-b'");
  await f.tick([]);
  assert.equal(
    f.one("SELECT sum(wallet_applied) n FROM live_mint_events").n,
    2,
  );
  assert.deepEqual(f.db.prepare("SELECT * FROM sale_rounds").all(), before);
  await recomputeSaleRoundsInD1(createDb(f.DB), f.DB);
  assert.deepEqual(f.db.prepare("SELECT * FROM sale_rounds").all(), before);
});

test("a reversal contracts the live cutoff dates and retains unrelated wallet and grid balances", async (t) => {
  const f = setup(t);
  f.options.fetch = shop;
  await f.tick([mint(1), mint(2)], start);
  Object.assign(f.options, { card: "101Z", cls: "First" });
  await f.tick([mint(3, start + 1)], start + 1);
  f.db.exec(
    "UPDATE release_reviews SET retry_at=0 WHERE collection_slug LIKE '%-381z'",
  );
  f.options.fetch = (url) =>
    url.includes("/api/objekts/metadata/")
      ? Response.json({
          data: {
            collectionId: url.split("/").at(-1),
            description: "Gifted to Pass+ subscribers.",
          },
        })
      : null;
  await f.tick([], start + 2);
  assert.equal(
    f.one("SELECT count(*) n FROM seasonal_wallet_leaderboard").n,
    1,
  );
  const row = f.one("SELECT * FROM seasonal_leaderboard_cutoffs");
  assert.equal(row.objekt_total_eligible, 1);
  assert.equal(
    row.season_start_at,
    f.one("SELECT minted_at FROM live_mint_events WHERE token_id=3").minted_at,
  );
  assert.equal(row.season_end_at, row.season_start_at);
});

test("an incomplete legacy curve prevents destructive regrouping until card days reconcile", async (t) => {
  const f = setup(t);
  await f.tick([mint(1)]);
  const old = f.one("SELECT slug FROM sale_rounds").slug;
  f.db
    .exec(`INSERT INTO round_daily_mints SELECT '${old}',mint_date,mint_count,unique_minters FROM collection_daily_mints;
     DELETE FROM collection_daily_mints;`);
  f.options.fetch = shop;
  await assert.rejects(f.tick([]), /complete historical card days/);
  assert.equal(f.one("SELECT slug FROM sale_rounds").slug, old);
  assert.equal(f.one("SELECT count(*) AS n FROM round_daily_mints").n, 1);
  assert.equal(f.one("SELECT dirty FROM release_reviews").dirty, 1);
  f.db.exec(
    "INSERT INTO collection_daily_mints SELECT collection_slug,substr(minted_at,1,10),1,1,0 FROM live_mint_events",
  );
  await f.tick([]);
  assert.notEqual(f.one("SELECT slug FROM sale_rounds").slug, old);
  assert.equal(f.one("SELECT count(*) AS n FROM collection_daily_mints").n, 1);
});

test("a second member of another number retires a provisional solo identity, in either arrival order", async (t) => {
  const f = setup(t);
  f.options.fetch = shop;
  await f.tick([mint(1)], start);
  const temporary = f.one("SELECT slug FROM sale_rounds").slug;
  f.options.card = "382Z";
  await f.tick([mint(2, start + 1)], start + 1);
  const select = () =>
    f.db
      .prepare("SELECT slug,total_mints FROM sale_rounds ORDER BY slug")
      .all();
  const incremental = select();
  assert.equal(incremental.length, 2);
  assert(!incremental.some((r) => r.slug === temporary));
  await recomputeSaleRoundsInD1(createDb(f.DB), f.DB);
  assert.deepEqual(select(), incremental);
  const other = setup(t);
  other.options.fetch = shop;
  other.options.card = "382Z";
  await other.tick([mint(2)], start);
  other.options.card = "381Z";
  await other.tick([mint(1, start + 1)], start + 1);
  assert.deepEqual(
    other.db
      .prepare("SELECT slug,total_mints FROM sale_rounds ORDER BY slug")
      .all(),
    incremental,
  );
});

test("the versioned curation seed loads all YAML rules and a repeat leaves the queue unchanged", (t) => {
  const f = setup(t);
  const seed = execFileSync(
    process.execPath,
    ["--import", "tsx", "packages/db/src/seed-sql.ts", "--stdout"],
    { encoding: "utf8" },
  );
  f.db.exec("DELETE FROM members; DELETE FROM artists;");
  f.db.exec(seed);
  const data = loadCurationData();
  const rows = f.db.prepare("SELECT * FROM release_curation").all();
  assert.equal(rows.length, 2);
  for (const r of rows) {
    assert.equal(r.version, 1);
    assert.equal(r.revision.length, 64);
    assert.deepEqual(JSON.parse(r.rules), data.roundsByArtist[r.artist_id]);
  }
  f.db
    .exec(`INSERT INTO collections(slug,collection_id,artist_id,raw_member_name,season,objekt_class,collection_no,on_offline,total_mints,updated_at)
    VALUES ('card','card','triples','group','Test','Group','330Z','online',1,'2026-12-12');
    UPDATE release_reviews SET dirty=0;`);
  f.db.exec(seed);
  assert.equal(f.one("SELECT dirty FROM release_reviews").dirty, 0);
});
