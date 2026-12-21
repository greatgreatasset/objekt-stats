// Private, bounded Worker fixture. Keep all source positions, including
// transfers never used for rankings. There is no path to publish this file.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { aggregate, aggregateHash, attach } from "./site-facts.mjs";
import { projection } from "./pack-review.mjs";
import { migrations, fingerprint } from "./site-template.mjs";
import { walk } from "./aggregate-pairs.mjs";
import { isSpinOutput } from "../packages/stats/src/fco.ts";
import { BASE_ADDRESSES } from "../packages/indexer/src/constants.ts";
import { digest } from "./custody.mjs";

export const start = 71790000,
  end = 71814000;
export const generation = "data/raw/phase4-worker-2026-12-18-1797622320554";
export const site = "data/raw/shadow-sites-2026-12-18-v1/exclude65.sqlite";
const hashes = {
  logs: "21cbcf7c4ca55ae20136cd7e7b7d4b1e7706da24c1a0fa2fb5c4a99f7341423f",
  meta: "13abc54c76bd05a25e8089182c70fe3e9ece5987dffae6da4ec9b7358a54b8ca",
  p: "8db269664da7ee7a1415ee1c8f5d84e09afbd1b7bd47eabdcb4ef35dc968fa12",
  a: aggregateHash,
  s: "f221e32d5d0bc7a9697832c1980d6a2c2b20c5b0f70f1f1a9cf63e0ff5318be4",
};
export function checkCoverage(rows, first, last) {
  for (const kind of ["mint", "spin", "other"]) {
    let next = first;
    for (const row of rows.filter((r) => r.kind === kind)) {
      assert.equal(row.from_block, next, "Gap or overlapping receipt");
      assert(row.to_block >= next && row.to_block <= row.finalized_height);
      assert.equal(row.n, row.actual);
      next = row.to_block + 1;
    }
    assert.equal(next, last + 1, "Incomplete " + kind);
  }
}
export function reference(events, meta) {
  const cards = new Map(),
    wallets = new Map(),
    pairs = new Map();
  const rows = events
    .filter((e) => e.kind !== "other")
    .map((e) => {
      const m = meta.get(e.token_id);
      assert(m, "Missing card");
      cards.set(e.token_id, { artist: m.artistId, output: isSpinOutput(m) });
      const spin = e.kind === "spin";
      return [
        e.block_number,
        e.log_index,
        e.block_time,
        e.token_id,
        e.token_id,
        4,
        spin ? "spin" : "first_observed",
        e.tx_hash,
        spin ? e.sender : e.recipient,
      ];
    });
  walk(
    rows,
    cards,
    (w) => {
      if (!wallets.has(w)) wallets.set(w, wallets.size + 1);
      return wallets.get(w);
    },
    0,
    (
      _id,
      _src,
      _height,
      _index,
      _at,
      token,
      _card,
      _wallet,
      role,
      _tx,
      n,
      input,
    ) => {
      if (role === 0) return;
      assert(
        !pairs.has(token),
        "Repeated mint cannot enter this Worker fixture",
      );
      const row = input ? rows[input - 1] : null;
      pairs.set(token, {
        n,
        input: row ? [row[7], row[1], meta.get(row[3]).season] : null,
      });
    },
  );
  return pairs;
}

async function prepare() {
  const db = new DatabaseSync(":memory:");
  try {
    for (const [alias, path] of Object.entries({
      logs: join(generation, "events.sqlite"),
      meta: join(generation, "metadata.sqlite"),
      p: projection,
      a: aggregate,
      s: site,
    }))
      await attach(db, alias, path, hashes[alias]);
    await attach(
      db,
      "comparison",
      join(generation, "comparison.sqlite"),
      "f5f3826bdc865ca03b3f51e3822b45cdb8812947798bc174f5282649760f4692",
    );
    db.exec("PRAGMA query_only=ON");
    const one = (sql) => db.prepare(sql).get();
    const all = (sql) => db.prepare(sql).all();
    const manifest = one("SELECT * FROM s.site_manifest");
    const checks = readFileSync(
      new URL("chain-reconcile.sql", import.meta.url),
      "utf8",
    )
      .split("-- Investigate any non-empty results")[1]
      .split("\n")
      .slice(1)
      .join("\n")
      .split(";")
      .filter((s) => s.trim());
    assert.equal(checks.length, 4);
    for (const sql of checks) assert(!one(sql), "Chain comparison exception");
    assert.equal(
      one(`SELECT count(*) n FROM comparison.coverage WHERE missing_blocks=0 AND gaps='[]'
     AND (source<>'base' OR last_block=${end})`).n,
      12,
    );
    assert.equal(manifest.scenario, "exclude65");
    assert.equal(manifest.stage, "sealed");
    assert.equal(manifest.status, "incomplete");
    assert.equal(manifest.aggregate_hash, hashes.a);
    assert.equal(manifest.primary_seconds, 90);
    assert.equal(manifest.base_height, start);
    assert.equal(manifest.migration_hash, fingerprint(migrations()));
    assert.equal(
      one("SELECT projection_sha256 FROM a.generation").projection_sha256,
      hashes.p,
    );
    assert.equal(one("SELECT base_end FROM meta.queue_format").base_end, start);
    assert.equal(
      one("SELECT contract FROM logs.contracts WHERE source='base'").contract,
      BASE_ADDRESSES.OBJEKT,
    );
    const pages =
      all(`SELECT *, (SELECT count(*) FROM logs.events e WHERE e.source='base' AND e.kind=r.kind
     AND e.block_number BETWEEN r.from_block AND r.to_block) actual FROM logs.scans r
     WHERE source='base' AND to_block>${start} ORDER BY from_block`);
    checkCoverage(pages, start + 1, end);
    const headers = all(
      `SELECT height,time,hash FROM logs.blocks WHERE chain='base' AND height BETWEEN ${start} AND ${end} ORDER BY height`,
    );
    assert.equal(headers[0].height, start);
    assert.equal(headers.at(-1).height, end);
    const events = all(
      `SELECT * FROM logs.transfers WHERE source='base' AND block_number BETWEEN ${start} AND ${end} ORDER BY block_number,log_index`,
    );
    assert.equal(
      events.length,
      pages.reduce((n, p) => n + p.n, 0),
    );
    assert.equal(events.length, 8630);
    assert(
      events[0].block_number > start,
      "Boundary has logs. Reconcile prior markers first",
    );
    // Refuse the token-keyed live path if this bounded sample contains ANY
    // earlier issuance, even on another chain. Never discard a transaction.
    const mints = events.filter((e) => e.kind === "mint");
    assert.equal(new Set(mints.map((e) => e.token_id)).size, mints.length);
    assert.equal(
      one(`SELECT count(*) n FROM comparison.issuance_review WHERE block_number>${start}
     AND issuance='unresolved_origin' AND comparison='later'`).n,
      mints.length,
    );
    assert(
      !one(`SELECT 1 FROM logs.events e JOIN p.token_cards t USING(token_id)
     WHERE e.source='base' AND e.block_number>${start} AND e.kind='mint' LIMIT 1`),
    );
    assert(
      !one(`SELECT 1 FROM logs.events e WHERE e.source='base' AND e.block_number>${start} AND e.kind='mint'
     AND EXISTS(SELECT 1 FROM logs.events x WHERE x.token_id=e.token_id AND x.kind='mint'
       AND (x.source!='base' OR x.block_number<=${start})) LIMIT 1`),
    );
    // Seed just the unmatched 90-second queue from the pinned historical
    // comparison. Walk backwards by event ID to avoid a full ledger scan.
    const cutoff = headers[0].time - 90;
    const prior = [];
    let complete = false;
    for (const r of db
      .prepare("SELECT * FROM a.events ORDER BY id DESC")
      .iterate()) {
      if (r.at < cutoff) {
        complete = true;
        break;
      }
      assert.equal(r.src, 4);
      if (
        r.role !== 0 ||
        db.prepare("SELECT 1 FROM a.events WHERE input90=?").get(r.id)
      )
        continue;
      const e = db
        .prepare(
          "SELECT * FROM logs.transfers WHERE source='base' AND block_number=? AND log_index=?",
        )
        .get(r.block_number, r.log_index);
      assert.equal(e.kind, "spin");
      assert.equal(e.token_id, r.token_id);
      assert.equal(e.block_time, r.at);
      assert.equal(
        e.sender,
        db
          .prepare("SELECT address FROM a.wallets WHERE wallet_id=?")
          .get(r.wallet_id).address,
      );
      prior.unshift(e);
    }
    assert(complete);
    const metadata = new Map();
    const lookup = db.prepare("SELECT * FROM p.card_evidence WHERE token_id=?");
    const classify =
      db.prepare(`SELECT c.basis,r.held,k.member_id FROM s.site_cards c
     JOIN s.collections k USING(slug) LEFT JOIN s.site_releases r USING(rid) WHERE c.slug=?`);
    for (const { token_id, payload, status } of all(
      "SELECT * FROM meta.lookups ORDER BY token_id",
    )) {
      assert.equal(status, "resolved");
      const m = JSON.parse(payload);
      assert.equal(token_id, m.tokenId);
      const policy = classify.get(m.slug);
      if (["triples", "artms"].includes(m.artistId))
        assert(policy, "Unreviewed new card");
      metadata.set(token_id, { ...m, ...policy });
    }
    assert.equal(metadata.size, mints.length);
    for (const e of [...prior, ...events]) {
      if (e.kind === "other" || metadata.has(e.token_id)) continue;
      assert.equal(e.kind, "spin");
      const c = lookup.get(e.token_id);
      assert(c?.card_id);
      metadata.set(e.token_id, {
        artistId: c.artist_id,
        season: c.season,
        rawMember: c.member,
        objektClass: c.objekt_class,
        collectionNo: c.collection_no,
        onOffline: c.on_offline,
      });
    }
    const roster = {
      artists: all("SELECT * FROM s.artists ORDER BY id"),
      members: all("SELECT * FROM s.members ORDER BY id"),
    };
    return { hashes, headers, prior, events, metadata: [...metadata], roster };
  } finally {
    db.close();
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const file = process.argv[2];
  if (!file?.endsWith(".json")) throw Error("Pass NEW private fixture.json");
  const fixture = await prepare();
  const expected = reference(
    [...fixture.prior, ...fixture.events],
    new Map(fixture.metadata),
  );
  writeFileSync(file, JSON.stringify(fixture), { flag: "wx", mode: 0o600 });
  console.log({
    mints: expected.size,
    prior: fixture.prior.length,
    paired: [...expected.values()].filter((p) => p.input).length,
    digest: await digest(file),
  });
}
