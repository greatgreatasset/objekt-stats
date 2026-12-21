import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { format } from "./aggregate-pairs.mjs";
import { prepare, collect, identify } from "./member-evidence.mjs";
import { assess, build } from "./member-review.mjs";
import { impact, diagnostics } from "./member-impact.mjs";
import { campaigns, compare } from "./member-holdings.mjs";
import { computeArtistSeriesStats } from "../packages/stats/src/metrics.ts";

const event = (id, type = "shop") => ({
  id,
  slug: id,
  name: id,
  eventType: type,
});
const example = {
  artist_id: "triples",
  objekt_class: "Double",
  collection_no: "301Z",
  on_offline: "online",
};
test("member text distinguishes same-event gifts, sale-plus-gift and absence of sale evidence", () => {
  const rule = (description, ev = event("launch"), c = example) =>
    assess(c, { description, event: ev }).signal;
  assert.equal(rule("Gifted to holders of 301Z."), "gift");
  assert.equal(
    rule("Gifted to everyone who purchased 301Z from the COSMO app shop."),
    "gift",
  );
  assert.equal(rule("Gifted to winners and sold in shop later."), "mixed");
  assert.equal(
    rule("Sold on the COSMO app shop. Gifted to participants."),
    "mixed",
  );
  assert.equal(
    rule("Sold at a lucky draw.", event("draw", "offline")),
    "offline_draw",
  );
  assert.equal(
    rule("Sold on the COSMO app shop.", event("launch"), {
      ...example,
      known_mechanic: "dual_distribution",
    }),
    "shop_vs_mixed",
  );
  assert.equal(
    rule("Sold on the COSMO app shop.", {
      ...event("launch"),
      description: "Set owners received a bonus.",
    }),
    "shop_sale",
  );
  assert.equal(
    rule("Sold member by member on the COSMO app shop."),
    "member_sale",
  );
  assert.equal(
    rule("Christmas", { ...event("shop"), description: "Also given away." }),
    "event_mixed",
  );
  assert.equal(rule("An event."), "channel_only");
  assert.equal(assess(example, null).signal, "missing");
  const data = { id: 1, collectionId: "old-a-301z", event: event("ok") };
  assert.equal(identify("old-b-301z", { data }), "mismatch");
  assert.equal(
    identify("old-a-301z", { data: { ...data, event: { id: "incomplete" } } }),
    "invalid",
  );
  assert.equal(identify("old-a-301z", { data: null }), "empty");
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "member-evidence-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = (name) => join(dir, name + ".sqlite");
  const [agg, raw, snap, review] = ["agg", "raw", "snap", "review"].map(path);
  const db = new DatabaseSync(agg);
  db.exec(`CREATE TABLE generation(format,stage);
    INSERT INTO generation VALUES('${format}','sealed');
    CREATE TABLE policy_inputs(hash); INSERT INTO policy_inputs VALUES('test');
    CREATE TABLE cards(card_id INTEGER PRIMARY KEY,artist_id,season,member,collection_id,objekt_class,collection_no,on_offline);
    CREATE TABLE policy(card_id INTEGER PRIMARY KEY,member_id,rid,basis,drop_key,provenance,known_mechanic,curated_mechanic,event_name);
    CREATE TABLE releases(rid INTEGER PRIMARY KEY,slug,artist_id);
    INSERT INTO releases VALUES(1,'shop','triples'),(2,'held','triples'),(3,'bonus','triples');
    CREATE TABLE supply(id INTEGER PRIMARY KEY,src,day,card_id,wallet_id,eligible,paired);
    CREATE TABLE events(id INTEGER PRIMARY KEY,card_id,tx_id,at,wallet_mints,role);
    CREATE TABLE all_time(artist_id,eligible,wallets);INSERT INTO all_time VALUES('triples',3,2);
    CREATE TABLE artist_wallets(artist_id,wallet_id,eligible);
    INSERT INTO artist_wallets VALUES('triples',1,2),('triples',2,1);
    CREATE TABLE release_totals(rid,slug,artist_id,eligible,wallets,members,first_day);
    INSERT INTO release_totals VALUES(1,'shop','triples',2,2,2,'2026-01-01'),
      (3,'bonus','triples',1,1,1,'2026-01-01');
    CREATE TABLE release_members(rid,member_id,eligible,wallets,top_wallet);
    INSERT INTO release_members VALUES(1,'a',1,1,1),(1,'b',1,1,1),(3,'a',1,1,1);
    CREATE TABLE rankings(scenario,rid,member_id,details);`);
  for (const [id, rid, member, number, wallet] of [
    [1, 1, "a", "301Z", 1],
    [2, 1, "b", "301Z", 2],
    [3, 2, "a", "302Z", 1],
    [4, 3, "a", "303Z", 1],
  ]) {
    db.prepare(
      "INSERT INTO cards VALUES(?,'triples','Old',?,?,'Double',?,'online')",
    ).run(id, member, "Old " + member + " " + number, number);
    db.prepare(
      "INSERT INTO policy VALUES(?,?,?,?,?,'shop_paid',NULL,NULL,'old-label')",
    ).run(
      id,
      member,
      rid,
      rid === 2 ? "conflict" : "shop_inferred",
      "triples|old|" + number,
    );
    db.prepare("INSERT INTO supply VALUES(?,1,'2026-01-01',?,?,?,0)").run(
      id,
      id,
      wallet,
      Number(rid !== 2),
    );
    db.prepare("INSERT INTO events VALUES(?,?,?,100,1,1)").run(id, id, id);
  }
  db.exec(
    "CREATE TABLE card_totals AS SELECT card_id,1 AS supply,eligible,paired,1 AS recipients FROM supply",
  );
  const series = computeArtistSeriesStats([
    {
      artistId: "triples",
      slug: "shop",
      startAt: "2026-01-01",
      includeInPopularity: true,
      uniqueBuyers: 2,
      memberMints: ["a", "b"].map((memberId) => ({
        memberId,
        mintCount: 1,
        uniqueBuyers: 1,
        topBuyerMints: 1,
      })),
    },
  ]);
  for (const row of series.get("shop"))
    db.prepare("INSERT INTO rankings VALUES('primary',1,?,?)").run(
      row.memberId,
      JSON.stringify(row),
    );
  db.close();
  const cache = new DatabaseSync(snap);
  cache.exec(
    "CREATE TABLE apollo_collection_cache(apollo_slug,drop_key,description,event_slug,event_type)",
  );
  cache.close();
  return { agg, raw, snap, review, path };
}

test("immutable pipeline verifies card IDs, retries transport errors, splits reused keys and re-counts overlapping wallets", async (t) => {
  const { agg, raw, snap, review, path } = fixture(t);
  await prepare(agg, raw);
  await assert.rejects(prepare(agg, raw), /EEXIST/);
  let calls = 0;
  const slugs = ["old-a-301z", "old-b-301z", "old-a-302z", "old-a-303z"];
  const send = async (url) => {
    const slug = url.split("/").at(-1);
    const id = slugs.indexOf(slug) + 1;
    if (++calls === 1) return new Response(null, { status: 502 });
    return Response.json({
      total: 1,
      data: {
        id,
        collectionId: slug,
        event: event("event-" + id),
        description:
          id > 2 ? "Gifted to 301Z holders." : "Sold on the COSMO app shop.",
      },
    });
  };
  await collect(raw, { send });
  await build(agg, raw, snap, path("partial"));
  await assert.rejects(
    impact(agg, path("partial"), path("bad")),
    /Incomplete coverage/,
  );
  await collect(raw, { send });
  await collect(raw, { send });
  assert.equal(calls, 5);
  await build(agg, raw, snap, review);
  const out = path("impact");
  const [s] = await impact(agg, review, out);
  assert.equal((await diagnostics(review, out))[4][0].verified, 4);
  assert.equal(s.text_only, 2);
  assert.equal(s.text_wallets, 2);
  const db = new DatabaseSync(out, { readOnly: true });
  try {
    assert.equal(
      db
        .prepare(
          "SELECT count(*) n FROM releases WHERE scenario='events' AND members=1",
        )
        .get().n,
      2,
    );
    assert.equal(
      db
        .prepare("SELECT count(*) n FROM rankings WHERE scenario='events'")
        .get().n,
      0,
    );
  } finally {
    db.close();
  }
  const wrong = new DatabaseSync(agg);
  wrong.exec("UPDATE generation SET stage='changed'");
  wrong.close();
  await assert.rejects(
    build(agg, raw, snap, path("wrong")),
    /Wrong member evidence/,
  );
});

test("holder comparison uses transfers before the first bonus log and caps matches by quantity and member", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`ATTACH ':memory:' AS a;ATTACH ':memory:' AS m;ATTACH ':memory:' AS logs;
      CREATE TABLE a.wallets(wallet_id,address); INSERT INTO a.wallets VALUES(1,'first'),(2,'next');
      CREATE TABLE a.sources(src,source);
      CREATE TABLE a.events(id,card_id,token_id,wallet_id,block_number,log_index,at,src);
      CREATE TABLE m.cards(card_id,member_id,drop_key,supply);
      CREATE TABLE m.observations(id,card_id);
      CREATE TABLE logs.events(token_id,source,block_number,log_index,recipient);
      CREATE INDEX logs.events_token ON events(token_id,source,block_number,log_index);`);
    campaigns.forEach(([gift, prerequisite, source], i) => {
      db.prepare("INSERT INTO a.sources VALUES(?,?)").run(i, source);
      const token = i * 10 + 1;
      db.prepare(
        "INSERT INTO m.cards VALUES(?,'a',?,1),(?,'a',?,2),(?,'b',?,1)",
      ).run(token, prerequisite, token + 1, gift, token + 2, gift);
      for (let j = 0; j < 4; j++) {
        const card = token + [0, 1, 1, 2][j];
        db.prepare("INSERT INTO m.observations VALUES(?,?)").run(
          token + j,
          card,
        );
        db.prepare("INSERT INTO a.events VALUES(?,?,?,?,?,?,0,?)").run(
          token + j,
          card,
          token + j,
          j ? 2 : 1,
          j ? 2 : 1,
          j + 1,
          i,
        );
      }
      db.prepare(
        "INSERT INTO logs.events VALUES(?,?,1,1,'first'),(?,?,2,1,'next'),(?,?,2,4,'first')",
      ).run(token, source, token, source, token, source);
    });
    for (const row of compare(db)) {
      assert.equal(row.gifts, 3);
      assert.equal(row.original_same_member_units, 0);
      assert.equal(row.held_same_member_units, 1);
      assert.equal(row.has_same_member, 2);
      assert.equal(row.has_any_member, 3);
    }
  } finally {
    db.close();
  }
});
