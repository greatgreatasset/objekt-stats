// Verify a late classification by rebuilding from the same historical
// boundary in two different generations. No update or merge path.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { attach, aggregate, aggregateHash } from "./site-facts.mjs";
import { checkBinding } from "./broad-seed.mjs";
import { versions, walletDigest } from "./broad-oracle.mjs";
import { frozenReview } from "./seasonal-evidence.mjs";

async function compare() {
  const db = new DatabaseSync(":memory:");
  const next = new DatabaseSync(":memory:");
  try {
    const cards = await frozenReview();
    for (const [mode, d] of [
      ["before", db],
      ["reviewed", next],
    ]) {
      const { path, hash } = versions[mode];
      await attach(d, "seed", path, hash);
      console.log(mode, checkBinding(d, mode));
      d.exec("PRAGMA seed.cache_size=-196608; PRAGMA query_only=ON");
    }
    await attach(db, "a", aggregate, aggregateHash);
    const plan = next.prepare("SELECT * FROM broad_cards WHERE card_id=?");
    const changes = new Map();
    const buckets = {};
    for (const old of db.prepare("SELECT * FROM broad_cards").iterate()) {
      const now = plan.get(old.card_id);
      assert(now && old.slug === now.slug);
      if (old.source !== "withheld") {
        assert.deepEqual(now, old);
        continue;
      }
      const c = cards.get(now.slug);
      assert(
        c && now.source === "supplement" && c.payload.data.id === now.apollo_id,
      );
      assert.equal(old.net, now.net);
      if (old.credit === now.credit) {
        assert.equal(old.credit, "physical");
        continue;
      }
      assert.equal(old.credit, "unresolved");
      if (c.provenance === "pass_plus") {
        assert.equal(now.credit, "excluded");
        continue;
      }
      assert.equal(c.provenance, "shop_paid");
      assert.equal(now.credit, "shop");
      changes.set(now.card_id, now);
      buckets[c.event] = (buckets[c.event] ?? 0) + now.net;
    }
    assert.equal(changes.size, 21);
    assert.deepEqual(buckets, {
      "triples-winter-hope": 22110,
      "artms-atom02-motion-3rd-edition": 582,
    });
    // Independently recount observed additions by address and season.
    const deltas = new Map();
    let added = 0;
    const query =
      db.prepare(`SELECT s.card_id,s.wallet_id,count(*) n FROM a.supply s
      WHERE s.card_id IN (SELECT value FROM json_each(?)) AND s.reason='unverified' AND s.paired=0
      GROUP BY s.card_id,s.wallet_id`);
    const address = db.prepare(
      "SELECT address FROM a.wallets WHERE wallet_id=?",
    );
    for (const r of query.iterate(JSON.stringify([...changes.keys()]))) {
      const c = changes.get(r.card_id);
      const k = c.member_id + "|" + c.season;
      const w = address.get(r.wallet_id).address;
      const map = deltas.get(k) ?? new Map();
      map.set(w, [(map.get(w)?.[0] ?? 0) + r.n, 0]);
      deltas.set(k, map);
      added += r.n;
    }
    assert.equal(added, 22692);
    const expected = walletDigest(db, deltas),
      actual = walletDigest(next);
    assert.equal(
      expected.digest,
      actual.digest,
      "Late replay changed unrelated balances",
    );
    const get = next.prepare(
      "SELECT * FROM seasonal_leaderboard_cutoffs WHERE member_id=? AND season=?",
    );
    const counts = {};
    for (const row of db
      .prepare("SELECT * FROM seasonal_leaderboard_cutoffs")
      .iterate()) {
      const fresh = get.get(row.member_id, row.season);
      for (const [k, v] of Object.entries(row)) {
        if (fresh[k] === v) continue;
        assert(k.startsWith("objekt_"), "Grid or identity changed");
        counts[k] = (counts[k] ?? 0) + 1;
      }
    }
    console.log({ added, buckets, expected, counts });
  } finally {
    db.close();
    next.close();
  }
}
await compare();
