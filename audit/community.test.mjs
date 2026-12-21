// Uses the same migration chain and D1 statements as the scheduled Worker.
import test from "node:test";
import assert from "node:assert/strict";
import { createDb } from "@objekt-stats/db";
import { fixture } from "../apps/web/test/live-fixture.mjs";
import {
  parseApolloEventsHtml,
  classifyDropSchedule,
  correlateEventsForMemberRound,
} from "@objekt-stats/stats";
import { catalogSearch, releaseType } from "../apps/web/src/lib/catalog.ts";
import { readCatalog } from "../apps/web/src/lib/server/catalog-query.ts";
import {
  refreshDropScheduleInD1,
  refreshDropScheduleIfStale,
  getArtistDropSchedule,
  linkDropToRound,
} from "../apps/web/src/lib/server/drop-schedule-service.ts";

function setup(t) {
  const original = globalThis.fetch;
  const f = fixture();
  f.db.exec(
    "INSERT INTO live_sync_guard(chain,owner,expires_at) VALUES('base','test',unixepoch()+600)",
  );
  t.after(() => {
    globalThis.fetch = original;
    f.db.close();
  });
  return f;
}
const entry = {
  artist: "tripleS",
  eventType: "shop",
  slug: "moon",
  name: "Winter, {Moon}",
  startDate: "2026-12-01T00:00:00.000Z",
  endDate: "2027-01-01T00:00:00.000Z",
};
test("schedule extraction accepts reordered serialized fields and JSON, and fails closed on invalid dates or conflicting copies", () => {
  const original = JSON.stringify({ events: [entry] });
  const [json] = parseApolloEventsHtml(original);
  const [html] = parseApolloEventsHtml(
    `<script>let x={ extra: 3, slug: "moon", eventType:"shop",name:"Winter, {Moon}",endDate:new Date("2027-01-01T00:00:00.000Z"),artist:"tripleS",startDate: $R[23]=new Date("2026-12-01T00:00:00.000Z"),twitterUrl:"javascript:bad" };</script>`,
  );
  assert.deepEqual(html, json);
  assert.equal(html.twitterUrl, null);
  for (const invalid of [
    { ...entry, startDate: "broken" },
    { ...entry, endDate: "2020-01-01" },
    { ...entry, endDate: null },
  ])
    assert.deepEqual(
      parseApolloEventsHtml(JSON.stringify([entry, invalid])),
      [],
    );
  assert.deepEqual(parseApolloEventsHtml(original, "artms"), []);
  assert.equal(
    classifyDropSchedule([json], Date.parse(entry.startDate)).active.length,
    1,
  );
  assert.equal(
    classifyDropSchedule([json], Date.parse(entry.endDate)).past.length,
    1,
  );
});
test("schedule links require one explicit identity, including random packs", () => {
  const random = {
    slug: "pack",
    apolloEventSlug: "moon",
    saleMechanic: "random_pack",
  };
  const nearby = {
    slug: "other",
    title: "Winter, {Moon}",
    startAt: entry.startDate,
    includeInPopularity: true,
  };
  assert.equal(linkDropToRound("moon", [nearby]), undefined);
  assert.equal(linkDropToRound("moon", [nearby, random]), random);
  assert.equal(
    linkDropToRound("moon", [random, { ...random, slug: "second" }]),
    undefined,
  );
});
test("failed feeds retain evidence, valid removals are distinct from cancellations, and manual rows survive even on a slug conflict", async (t) => {
  const f = setup(t);
  f.db.exec(
    "INSERT INTO drop_schedule(slug,artist_id,name,event_type,source,fetched_at) VALUES('manual','triples','Keep','shop','manual','2020-01-01')",
  );
  let requests = 0,
    body = [entry, { ...entry, slug: "manual", name: "wrong" }];
  globalThis.fetch = async () => {
    requests++;
    return Response.json(body);
  };
  const refresh = () => refreshDropScheduleInD1(f.DB, "triples", "test");
  await refresh();
  const saved = f.one("SELECT * FROM drop_schedule WHERE slug='moon'");
  assert.equal(
    f.one("SELECT name FROM drop_schedule WHERE slug='manual'").name,
    "Keep",
  );
  await refreshDropScheduleIfStale(createDb(f.DB), f.DB, "test");
  assert.equal(requests, 1);
  body = [];
  await refresh();
  const read = () => getArtistDropSchedule(createDb(f.DB), f.DB, "triples", []);
  const stale = await read();
  assert.equal(requests, 2);
  assert(stale.failed);
  assert.equal(stale.lastSyncedAt, saved.fetched_at);
  assert.deepEqual(
    f.one("SELECT * FROM drop_schedule WHERE slug='moon'"),
    saved,
  );
  body = [{ ...entry, slug: "replacement", endDate: null }];
  // Make the disappearance test independent of the wall clock.
  f.db.exec("UPDATE drop_schedule SET end_at=NULL WHERE slug='moon'");
  await refresh();
  assert.deepEqual((await read()).changes, [
    { name: entry.name, cancelled: false },
  ]);
  body = [
    { ...entry, status: "cancelled" },
    { ...entry, slug: "replacement", endDate: null },
  ];
  await refresh();
  assert.deepEqual((await read()).changes, [
    { name: entry.name, cancelled: true },
  ]);
  assert.equal((await read()).failed, false);
  body = [entry];
  f.db.exec("UPDATE live_sync_guard SET expires_at=0");
  await assert.rejects(refresh());
  assert.equal(
    f.one("SELECT source FROM drop_schedule WHERE slug='moon'").source,
    "apollo_cancelled",
  );
});
test("member-aware reciprocal event window uses the closest day of a multi-day event", () => {
  const round = "2026-12-18";
  const e = {
    artistId: "triples",
    members: ["s1"],
    eventDate: "2026-11-01",
    endDate: "2026-12-04",
  };
  const matched = (members, events) =>
    correlateEventsForMemberRound(round, "triples", members, events);
  assert.equal(matched(["s2"], [e]).length, 0);
  const events = [
    e,
    { ...e, members: [], eventDate: "2026-12-25", endDate: null },
    { ...e, endDate: "2026-12-03" },
    { ...e, eventDate: "2026-12-26", endDate: null },
  ];
  assert.deepEqual(
    matched(["s1", "s2"], events).map((m) => m.dayOffset),
    [7, -14],
  );
});
test("catalog searches the full history with member and number on one component, literal input, artist isolation and deterministic pages", async (t) => {
  const f = setup(t);
  f.db
    .exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<1234)
    INSERT INTO sale_rounds(slug,artist_id,season,title,objekt_class,sale_mechanic,start_at,total_mints,unique_buyers,participating_members,include_in_popularity)
    SELECT printf('release-%04d',i),'triples','Divine02','Edition','Double','member_select',printf('%04d-01-01',i+700),i,3,2,1 FROM n;
    INSERT INTO collections(slug,collection_id,artist_id,member_id,raw_member_name,season,objekt_class,collection_no,on_offline,total_mints,updated_at)
    VALUES('one','first','triples','s1','SeoYeon','Divine02','Double','309Z','online',2,'2026-12-01'),
          ('two','other','triples','s2','HyeRin','Divine02','Double','310Z','online',3,'2026-12-02');
    INSERT INTO sale_round_collections VALUES('release-0001','one'),('release-0001','two');
    UPDATE sale_rounds SET apollo_event_name='Winter Festival' WHERE slug='release-0001';`);
  const search = (raw) => readCatalog(f.DB, catalogSearch(raw));
  const first = await search({});
  assert.equal(first.total, 1234);
  assert.equal(first.releases.length, 30);
  assert.equal(first.releases[0].slug, "release-1234");
  const end = await search({ page: 1e5 });
  assert.equal(end.page, 42);
  assert.equal(end.releases.at(-1).slug, "release-0001");
  for (const q of [
    "s1 309z",
    "Seo Yeon 309",
    "S2 DCO 310Z",
    "Winter Festival",
    "Divine02 309Z",
    "Jeong HyeRin 310",
    309,
  ])
    assert.equal((await search({ q })).total, 1, String(q));
  for (const q of ["s2 309Z", "S1 310Z", "S10", "%", "_' OR 1=1 --"])
    assert.equal((await search({ q })).total, 0, q);
  assert.equal((await search({ artist: "artms" })).total, 0);
  assert.equal((await search({ filter: "random" })).total, 0);
  assert.equal(
    (await search({ filter: "__proto__", sort: "constructor", page: -1 }))
      .total,
    1234,
  );
  assert.equal(releaseType("solo_select"), "Solo drop");
  assert.equal(releaseType("new_distribution"), "Under review");
});

test("compact trend series retain missing rounds, exact indices, anomalies and ties", async () => {
  const { packHistory, unpackHistory } =
    await import("../apps/web/src/lib/trend-history.ts");
  const dictionary = [{ slug: "first" }, { slug: "absent" }, { slug: "last" }];
  const indices = new Map(dictionary.map(({ slug }, i) => [slug, i]));
  const p = {
    roundSlug: "first",
    rank: 3,
    uniqueBuyersRank: 1,
    relativeIndex: 0.9341,
    uniqueBuyersRelativeIndex: 1.1049,
    mintCount: 352,
    uniqueBuyers: 220,
    sharePct: 5.4421,
    isAnomaly: false,
    anomalyDirection: null,
  };
  const series = [
    p,
    { ...p, roundSlug: "last", isAnomaly: true, anomalyDirection: "surge" },
  ];
  const compact = JSON.parse(JSON.stringify(packHistory(series, indices)));
  assert.deepEqual(unpackHistory(compact, dictionary), series);
  assert.throws(
    () => unpackHistory(compact, dictionary.slice(0, 1)),
    /Invalid trend/,
  );
  assert.throws(() => packHistory(series, new Map()), /Missing trend/);
});
