import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../apps/web/test/live-fixture.mjs";
import { readCatalog } from "../apps/web/src/lib/server/catalog-query.ts";
import { reviewedCampaigns } from "../apps/web/src/lib/server/reviewed-drops.ts";
import {
  artistRequest,
  matchReview,
  rankingScope,
  rankedHistory,
  historyFields,
} from "../apps/web/src/lib/server/popularity.ts";
import { catalogSearch } from "../apps/web/src/lib/catalog.ts";

test("the closed 112-release review restores only 96 matching releases", () => {
  const slugs = new Set();
  const total = { triples: 0, artms: 0, confirmed: 0 };
  for (const c of reviewedCampaigns) {
    for (const n of c.numbers) {
      const slug = [c.artist, c.season, "dco", n.toLowerCase()].join("-");
      slugs.add(slug);
      const rows = c.cards.map((card) => ({
        ...card,
        slug,
        event: c.event,
        valid: 1,
        members: card.members.replaceAll(" ", ","),
      }));
      assert.equal(matchReview(slug, rows), c.confidence, slug);
      for (const change of [
        { event: "other" },
        { description: "Shop" },
        { detail: "Mixed" },
        { valid: 0 },
        { members: "" },
        { members: rows[0].members + ",other" },
      ]) {
        assert.equal(
          matchReview(slug, [{ ...rows[0], ...change }, ...rows.slice(1)]),
          undefined,
        );
      }
      assert.equal(matchReview(slug, rows.concat(rows)), undefined);
      total[c.artist]++;
      if (c.confidence === "confirmed") total.confirmed++;
    }
  }
  assert.equal(slugs.size, 96);
  assert.deepEqual(total, { triples: 42, artms: 54, confirmed: 5 });
  for (const slug of [
    "artms-divine01-dco-347z",
    "artms-binary01-dco-320z",
    "triples-binary02-dco-353z",
    "triples-cream02-dco-364z",
  ])
    assert.ok(!slugs.has(slug));
  assert.equal(artistRequest("artms").confirmedOnly, false);
  assert.equal(
    artistRequest(catalogSearch({ evidence: "confirmed" })).confirmedOnly,
    true,
  );
  assert.equal(
    artistRequest(catalogSearch({ evidence: "all" })).confirmedOnly,
    false,
  );
});

function sample(t) {
  const f = fixture(),
    { db } = f;
  t.after(() => db.close());
  db.exec(`INSERT INTO artists(id,name,cosmo_artist_name,is_primary,accent_color,debut_date)
    VALUES('artms','ARTMS','ARTMS',0,'#fff','2023-01-01')`);
  for (const [i, [event, n]] of [
    ["artms-birth", "342Z"],
    ["artms-bunny", "316Z"],
    ["artms-bunny", "317Z"],
  ].entries()) {
    const c = reviewedCampaigns.find((a) => a.event === event);
    const card = c.cards[0],
      slug = "artms-" + c.season + "-dco-" + n.toLowerCase();
    db.prepare(
      `INSERT INTO sale_rounds(slug,artist_id,season,title,objekt_class,sale_mechanic,start_at,total_mints,unique_buyers,participating_members,include_in_popularity,on_offline,is_auto_detected,apollo_event_type,apollo_event_slug)
          VALUES(?,'artms',?,?,'Double','unverified',?,510,350,5,0,'online',1,'shop',?)`,
    ).run(slug, c.season, event, "2024-03-0" + (i + 1), event);
    for (const [j, name] of card.members.split(" ").entries()) {
      const id = "artms-" + name,
        artistSlug = c.season + "-" + name + "-" + n.toLowerCase(),
        key = "artms-" + artistSlug;
      if (!i)
        db.prepare(
          `INSERT INTO members (id,artist_id,code,member_order,name,full_name,cosmo_name,hex_color,reveal_date)
       VALUES(?,'artms',?,?,?,?,?,'#fff','2023-01-01')`,
        ).run(id, "A" + j, j, name, name, name);
      db.prepare(
        `INSERT INTO collections(slug,collection_id,artist_id,member_id,raw_member_name,season,objekt_class,collection_no,on_offline,total_mints,updated_at)
        VALUES(?,?,'artms',?,?,?,'Double',?,'online',?,'2024-03-04')`,
      ).run(key, key, id, name, c.season, n, 100 + j);
      db.prepare("INSERT INTO sale_round_collections VALUES(?,?)").run(
        slug,
        key,
      );
      db.prepare(
        `INSERT INTO sale_round_member_stats(round_slug,member_id,mint_count,unique_buyers,rank,share_pct,relative_index,z_score)
          VALUES(?,?,?,?,?,20,1,0)`,
      ).run(slug, id, 100 + j, 90 + (i === 1 ? -j : j), 5 - j);
      db.prepare(
        `INSERT INTO apollo_collection_cache(apollo_slug,drop_key,fetched_at,event_slug,event_type,description,event_description)
          VALUES(?,?,'2024-03-04',?,'shop',?,?)`,
      ).run(
        artistSlug,
        "artms|" + c.season + "|" + n,
        event,
        card.description,
        card.detail,
      );
    }
  }
  return f;
}

test("catalog and rolling comparisons follow the selected sample without changing accounting", async (t) => {
  const { db, DB } = sample(t);
  db.exec("PRAGMA query_only=ON");
  for (const strict of [false, true]) {
    const scope = await rankingScope(DB, "artms", strict);
    const catalog = await readCatalog(DB, {
      artist: "artms",
      filter: "popularity",
      evidence: strict ? "confirmed" : undefined,
    });
    assert.equal(catalog.total, strict ? 1 : 3);
    assert.equal(catalog.counts.popularity, catalog.total);
    assert.equal(catalog.counts.all, 3);
    assert.equal(scope.levels.size, 3);
    assert.equal(scope.added.size, catalog.total);
    assert.ok(
      catalog.releases.every(
        (r) => r.ranked && r.saleMechanic === "unverified",
      ),
    );
    const history = await rankedHistory(DB, "artms", scope);
    assert.equal(history.stats.size, catalog.total);
    const prev = historyFields(
      history,
      "artms-ever01-dco-317z",
      "artms-choerry",
    );
    if (strict) assert.deepEqual(prev, {});
    else {
      assert.equal(prev.rankDeltaPrev, -4);
      assert.equal(prev.rolling5Rank, 3.67); // wallet ranks 5, 1, 5
    }
  }
  assert.equal(
    db.prepare("SELECT sum(include_in_popularity) n FROM sale_rounds").get().n,
    0,
  );
});

test("changed terms, missing members, conflicting mechanics and reward evidence close the affected release", async (t) => {
  const { db, DB } = sample(t);
  const slug = "artms-ever01-dco-316z";
  for (const change of [
    "UPDATE apollo_collection_cache SET description='other' WHERE apollo_slug='ever01-choerry-316z'",
    "DELETE FROM sale_round_member_stats WHERE round_slug='" +
      slug +
      "' AND member_id='artms-choerry'",
    "UPDATE sale_rounds SET sale_mechanic='random_pack' WHERE slug='" +
      slug +
      "'",
    "UPDATE sale_rounds SET participating_members=4 WHERE slug='" + slug + "'",
    "INSERT INTO live_mint_events(token_id,tx_hash,log_index,block_number,minted_at,minter,tx_wallet_mints,collection_slug,spin_reward) VALUES(100,'tx',1,1,'2024-03-02','wallet',1,'artms-ever01-choerry-316z',1)",
  ]) {
    db.exec("SAVEPOINT change");
    db.exec(change);
    const scope = await rankingScope(DB, "artms", false);
    assert.equal(scope.added.size, 2, change);
    assert.ok(!scope.levels.has(slug));
    db.exec("ROLLBACK TO change; RELEASE change");
  }
});
