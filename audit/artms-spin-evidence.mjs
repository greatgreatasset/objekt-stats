// Re-read the raw Abstract stream and the separate, frozen mapping sources.
// The projection is a comparison target, not the source of sender addresses.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { loadCurationData } from "@objekt-stats/db/curation-loader";
import { normalizeMemberLookupKey } from "../packages/indexer/src/aggregate.ts";
import { inspect } from "./legacy-sources.mjs";
import { eventKey, walletProof } from "./artms-spin-model.mjs";

// Preserve the original observed-input replay. The recovered command
// transcript supplies separate request boundaries for the log comparison.
const observedWindow = { first: 89569369, last: 89719351, tail: 89719851 };
const walletDigest = {
  artms: "8b3f90bd2f1c711c2eeb7473da91ff5ea5f2a0bc72487070d260709a39873169",
  triples: "a2a276af193ef4254e5324dc669f662587bec7df33ae0c727be46557200253d8",
};

// Only use with the pinned export and fresh local tables. In particular,
// never execute the export's DELETE or replace an existing row.
export function reviewedSpinInserts(path) {
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .filter((line) =>
      /^INSERT OR REPLACE INTO (spin_outcome_stats|spin_member_outcome_stats|recent_notable_spins) /.test(
        line,
      ),
    )
    .map((line) => line.replace("INSERT OR REPLACE", "INSERT"));
}

export function savedExport(path) {
  const db = new DatabaseSync(":memory:"),
    members = new Map();
  try {
    db.exec(
      "CREATE TABLE artists(id TEXT PRIMARY KEY); CREATE TABLE members(id TEXT PRIMARY KEY)",
    );
    db.exec(
      readFileSync("packages/db/migrations/0010_purple_callisto.sql", "utf8"),
    );
    for (const artist of loadCurationData("data").artists) {
      db.prepare("INSERT INTO artists VALUES(?)").run(artist.id);
      for (const m of artist.members) {
        db.prepare("INSERT INTO members VALUES(?)").run(m.id);
        for (const name of [m.name, m.cosmoName, m.fullName])
          members.set(artist.id + "|" + normalizeMemberLookupKey(name), m.id);
      }
    }
    for (const sql of reviewedSpinInserts(path)) db.prepare(sql).run();
    const read = (sql, artist) => {
      const stmt = db.prepare(sql);
      stmt.setReturnArrays(true);
      return stmt.all(artist);
    };
    const expected = {};
    for (const artist of Object.keys(walletDigest)) {
      const summary = read(
        `SELECT artist_id,total_paired_spins,blank_count,fco_count,sco_count,premier_count,
        other_count,unique_spinners,sample_start_at,sample_end_at FROM spin_outcome_stats WHERE artist_id=?`,
        artist,
      );
      const group = read(
        `SELECT member_id,paired_sent_count,paired_pulled_count,paired_blank_from_count,paired_rare_pulled_count
        FROM spin_member_outcome_stats WHERE artist_id=? ORDER BY member_id`,
        artist,
      );
      const feed = read(
        "SELECT * FROM recent_notable_spins WHERE artist_id=? ORDER BY rowid",
        artist,
      );
      assert.deepEqual(
        [summary.length, group.length, feed.length],
        [1, artist === "artms" ? 5 : 24, 40],
      );
      expected[artist] = { summary: summary[0], members: group, feed };
    }
    return { expected, members };
  } finally {
    db.close();
  }
}

export function reconstruct(files, { first, last, tail } = observedWindow) {
  const { expected, members } = savedExport(files.spinExport);
  return inspect(
    {
      ledger: files.logs,
      p: files.projection,
      old: files.idx,
      base: files.spinBase,
      q: files.spinLookup,
    },
    (db) => {
      assert.equal(
        db
          .prepare(
            `SELECT count(*) n FROM p.coverage WHERE source='abstract' AND first_block<=?
      AND last_block>=? AND missing_blocks=0`,
          )
          .get(first, tail).n,
        3,
      );
      const cards = new Map(),
        spins = [],
        mints = [],
        supplies = new Map();
      const supply = db.prepare(
        "SELECT count(*) n FROM old.token_collections WHERE col_id=?",
      );
      const cached =
        db.prepare(`SELECT c.col_id,c.artist_id artist,c.raw_member member,c.collection_id name,
      c.season,c.objekt_class cls,c.collection_no number,c.image_url image
      FROM old.token_collections t JOIN old.collection_catalog c USING(col_id) WHERE t.token_id=?`);
      const base =
        db.prepare(`SELECT c.artist_id artist,c.raw_member member,c.collection_id name,
      c.season,c.objekt_class cls,c.collection_no number,c.image_url image
      FROM base.token_collections t JOIN base.collection_catalog c USING(col_id) WHERE t.token_id=?`);
      const later = db.prepare(
        "SELECT payload FROM q.lookups WHERE token_id=? AND status='resolved'",
      );
      function resolve(token) {
        if (cards.has(token)) return cards.get(token);
        let c = cached.get(token);
        if (c) {
          if (!supplies.has(c.col_id))
            supplies.set(c.col_id, supply.get(c.col_id).n);
          c.supply = supplies.get(c.col_id);
          c.source = "cached";
        } else {
          c = base.get(token);
          if (c) c.source = "base";
          else {
            const m = JSON.parse(later.get(token)?.payload ?? "null");
            assert.equal(m?.tokenId, token, "Missing later mapping");
            c = {
              artist: m.artistId,
              member: m.rawMember,
              name: m.collectionId,
              cls: m.objektClass,
              season: m.season,
              number: m.collectionNo,
              image: m.imageUrl,
              source: "lookup",
            };
          }
          // Only a hit in the exporter's local catalog carried a supply.
          c.supply = null;
        }
        c.cached = c.source === "cached";
        c.image ||= null;
        c.mid = members.get(
          c.artist + "|" + normalizeMemberLookupKey(c.member),
        );
        cards.set(token, c);
        return c;
      }
      const projected = { artms: [], triples: [] };
      const stream =
        db.prepare(`SELECT l.block_number bn,l.log_index idx,l.kind,l.tx_hash tx,l.sender,l.recipient,
      l.token_id token,h.time ts,h.hash hash,p.block_time,p.token_id,p.is_spin,
      '0x'||lower(hex(p.wallet)) wallet,'0x'||lower(hex(p.tx_hash)) tx_hash,'0x'||lower(hex(p.block_hash)) block_hash,
      c.artist_id,c.collection_id,c.member,c.season,c.objekt_class,c.collection_no
      FROM ledger.events l LEFT JOIN ledger.blocks h ON h.chain='abstract' AND h.height=l.block_number
      LEFT JOIN p.events p ON p.source=l.source AND p.block_number=l.block_number AND p.log_index=l.log_index
      LEFT JOIN p.token_cards k ON k.token_id=p.token_id LEFT JOIN p.cards c ON c.card_id=k.card_id
      WHERE l.source='abstract' AND l.block_number BETWEEN ? AND ? AND l.kind IN ('spin','mint')
      ORDER BY l.block_number,l.log_index`);
      let observed = 0;
      for (const r of stream.iterate(first, tail)) {
        observed++;
        const spin = r.kind === "spin";
        assert(
          r.ts &&
            r.ts === r.block_time &&
            r.hash === r.block_hash &&
            r.token === r.token_id &&
            r.tx === r.tx_hash &&
            Number(spin) === r.is_spin &&
            (spin ? r.sender : r.recipient) === r.wallet,
          "Ledger and projection disagree",
        );
        const c = resolve(r.token);
        assert(
          c.artist === r.artist_id &&
            c.name === r.collection_id &&
            c.member === r.member &&
            c.cls === r.objekt_class &&
            c.season === r.season &&
            c.number === r.collection_no,
          "Conflicting card evidence",
        );
        const event = {
          chain: "abstract",
          tokenId: r.token,
          txHash: r.tx,
          blockNumber: r.bn,
          logIndex: r.idx,
          timestampIso: new Date(r.ts * 1000).toISOString(),
        };
        if (spin) {
          if (r.bn <= last) {
            spins.push({ ...event, spinner: r.sender });
            projected[r.artist_id]?.push({
              key: r.tx_hash + ":" + r.idx,
              wallet: r.wallet,
            });
          }
        } else mints.push({ ...event, recipient: r.recipient });
      }
      assert.equal(
        observed,
        db
          .prepare(
            `SELECT count(*) n FROM p.events WHERE source='abstract'
      AND block_number BETWEEN ? AND ?`,
          )
          .get(first, tail).n,
        "Unexpected projection rows",
      );
      assert.equal(spins.length, 34640);
      assert(Date.parse(mints.at(-1).timestampIso) > 1000 * (1795523657 + 240));
      const proof = {};
      for (const artist of Object.keys(walletDigest)) {
        const inputs = spins.filter(
          (s) => cards.get(s.tokenId).artist === artist,
        );
        const raw = inputs.map((s) => ({
          key: eventKey(s),
          wallet: s.spinner,
        }));
        const result = walletProof(
          raw,
          projected[artist],
          walletDigest[artist],
        );
        const s = expected[artist].summary;
        assert.deepEqual(
          [
            result.inputs,
            result.distinct,
            inputs[0].timestampIso,
            inputs.at(-1).timestampIso,
          ],
          [s[1], s[7], s[8], s[9]],
        );
        const source = {};
        for (const name of ["cached", "lookup", "base"]) {
          const group = inputs.filter(
            (l) => cards.get(l.tokenId).source === name,
          );
          source[name] = {
            inputs: group.length,
            wallets: new Set(group.map((l) => l.spinner)).size,
          };
        }
        proof[artist] = { ...result, source };
      }
      return { spins, mints, cards, expected, proof };
    },
  );
}
