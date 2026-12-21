// Offline shadow replay. The caller supplies a read-only local Base index.
// The Worker receives reconstructed mint logs, cached attributes and no live network access.
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { loadCurationData } from "@objekt-stats/db/curation-loader";
import {
  fixture,
  hex,
  topic,
  transfer,
} from "../apps/web/test/live-fixture.mjs";

const index = new DatabaseSync(
  process.argv[2] ?? "data/raw/base-backfill.sqlite",
  { readOnly: true },
);
const original = globalThis.fetch;
const { db, tick, options, one } = fixture();
try {
  const peak = index
    .prepare(
      `SELECT min(block_number) AS first, max(block_number) AS last,
          substr(minted_at,1,16) AS minute, COUNT(*) AS n FROM raw_mints WHERE chain='base'
          GROUP BY 3 ORDER BY n DESC, first LIMIT 1`,
    )
    .get();
  assert.ok(peak, "No Base events in the index");
  const rows = index
    .prepare(
      `SELECT m.*,c.* FROM raw_mints m LEFT JOIN token_collections t USING(token_id)
         LEFT JOIN collection_catalog c USING(col_id) WHERE m.chain='base' AND m.block_number BETWEEN ? AND ?
         ORDER BY block_number,token_id`,
    )
    .all(peak.first, peak.last);
  assert.equal(rows.length, peak.n);
  const byId = new Map(rows.map((r) => [r.token_id, r]));
  const logs = rows.map((r, i) => ({
    transactionHash: r.tx_hash,
    logIndex: hex(i),
    blockNumber: hex(r.block_number),
    blockTimestamp: hex(Math.floor(Date.parse(r.minted_at) / 1000)),
    topics: [transfer, topic(0), topic(BigInt(r.minter)), topic(r.token_id)],
  }));
  options.fetch = (url) => {
    if (!String(url).includes("/nft-metadata/")) return;
    const r = byId.get(Number(url.split("/").at(-1)));
    if (!r?.slug) return new Response(null, { status: 404 });
    const attrs = {
      artist: r.raw_artist,
      member: r.raw_member,
      season: r.season,
      class: r.objekt_class,
      collection: r.collection_no,
    };
    return Response.json({
      attributes: Object.entries(attrs).map(([trait_type, value]) => ({
        trait_type,
        value,
      })),
    });
  };
  // The fixture database is always :memory: and separate from the input.
  db.exec("DELETE FROM members; DELETE FROM artists");
  for (const a of loadCurationData("data").artists) {
    db.prepare("INSERT INTO artists VALUES(?,?,?,?,?,?)").run(
      a.id,
      a.name,
      a.name,
      a.id === "triples" ? 1 : 0,
      "#fff",
      "2022-01-01",
    );
    for (const m of a.members)
      db.prepare("INSERT INTO members VALUES(?,?,?,?,?,?,?,?,?)").run(
        m.id,
        a.id,
        m.code,
        m.memberOrder,
        m.name,
        m.fullName,
        m.cosmoName,
        m.hexColor,
        m.revealDate,
      );
  }
  db.prepare("INSERT INTO sync_state VALUES ('base',?,NULL,0,'initial')").run(
    peak.first,
  );
  const ticks = Math.ceil(rows.length / 400);
  for (let i = 0; i < ticks; i++) await tick(logs, peak.last);
  const retry = await tick(logs, peak.last);
  assert.equal(retry.trackedMintsAdded, 0);
  const expected = index
    .prepare(
      `SELECT slug, COUNT(*) AS n, COUNT(DISTINCT lower(minter)) AS wallets
    FROM raw_mints JOIN token_collections USING(token_id) JOIN collection_catalog USING(col_id)
    WHERE chain='base' AND block_number BETWEEN ? AND ? AND artist_id IN ('triples','artms')
    GROUP BY slug ORDER BY slug`,
    )
    .all(peak.first, peak.last);
  const actual = db
    .prepare(
      "SELECT slug,total_mints AS n,unique_minters AS wallets FROM collections ORDER BY slug",
    )
    .all();
  const published = one(
    "SELECT count(*) AS n FROM live_mint_events WHERE status='published'",
  ).n;
  const pending = one(
    "SELECT count(*) AS n FROM live_mint_events WHERE status='pending'",
  ).n;
  const roundMints = one("SELECT SUM(total_mints) AS n FROM sale_rounds").n;
  const unitMints = one(
    "SELECT coalesce(sum(total_mints),0) AS n FROM collections WHERE member_id IS NULL AND objekt_class='Unit'",
  ).n;
  const ignored = one(
    "SELECT count(*) AS n FROM live_mint_events WHERE status='ignored'",
  ).n;
  console.log({
    ...peak,
    ticks,
    published,
    ignored,
    pending,
    roundMints,
    unitMints,
    cards: actual.length,
    expectedCards: expected.length,
  });
  assert.equal(roundMints + unitMints, published);
  assert.equal(published + ignored, peak.n);
  assert.equal(
    one(`SELECT COUNT(*) AS n FROM (
    SELECT collection_slug FROM sale_round_collections GROUP BY 1 HAVING count(*) > 1
  )`).n,
    0,
  );
  assert.equal(
    one(`SELECT count(*) AS n FROM (
    SELECT r.slug FROM sale_rounds r JOIN sale_round_collections x ON x.round_slug=r.slug
    JOIN live_mint_events e ON e.collection_slug=x.collection_slug GROUP BY r.slug
    HAVING r.unique_buyers <> count(DISTINCT e.minter) OR r.total_mints <> count(*)
  )`).n,
    0,
  );
  assert.equal(pending, 0);
  assert.equal(
    one("SELECT COUNT(*) AS n FROM live_mint_events").n,
    rows.length,
  );
  assert.deepEqual(actual, expected);
  const daily = db
    .prepare(
      `SELECT collection_slug AS slug, mint_count AS n, unique_minters AS wallets
                         FROM collection_daily_mints ORDER BY slug`,
    )
    .all();
  assert.deepEqual(daily, expected);
  console.log(
    "Card supply, daily activity and distinct wallets agree with the local raw mint index.",
  );
} finally {
  globalThis.fetch = original;
  db.close();
  index.close();
}
