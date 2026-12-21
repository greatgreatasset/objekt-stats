// Reconstruct the addresses for the November export only. No writes to
// files and no import into a live or historical website database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pairSpinOutcomes, classifySpinOutputClass } from "@objekt-stats/stats";
import { fixture, spin, start, topic } from "../apps/web/test/live-fixture.mjs";
import { verify, inspect } from "./legacy-sources.mjs";
import { fingerprint } from "./site-template.mjs";

const files = await verify(["web", "projection", "logs", "spinExport"]);
// First and last observed input timestamps from the pinned export, located
// in the independent header ledger. Keep an extra reward window for pairing.
const first = 89569369,
  last = 89719351;
const { spins, mints, metadata } = inspect(
  { p: files.projection, ledger: files.logs, web: files.web },
  (db) => {
    assert.equal(
      db.prepare("SELECT count(*) n FROM web.spin_outcome_stats").get().n,
      0,
    );
    assert.equal(
      db.prepare("SELECT count(*) n FROM web.processed_live_spins").get().n,
      0,
    );
    assert.equal(
      db
        .prepare(
          `SELECT count(*) n FROM p.coverage WHERE source='abstract' AND missing_blocks=0
    AND first_block<=? AND last_block>=?`,
        )
        .get(first, last + 500).n,
      3,
    );
    const rows = db
      .prepare(
        `SELECT e.block_number,e.log_index,e.block_time,e.token_id,e.is_spin,
    '0x'||lower(hex(e.wallet)) wallet,'0x'||lower(hex(e.tx_hash)) tx,
    c.artist_id,c.objekt_class,c.collection_no
    FROM p.events e LEFT JOIN p.token_cards t ON t.token_id=e.token_id LEFT JOIN p.cards c ON c.card_id=t.card_id
    WHERE e.source='abstract' AND e.block_number BETWEEN ? AND ? ORDER BY e.block_number,e.log_index`,
      )
      .all(first, last + 500);
    assert(rows.at(-1).block_time > 1795523657 + 240);
    const inputs = new Map(
      db
        .prepare(
          `SELECT * FROM ledger.events WHERE source='abstract'
    AND kind='spin' AND block_number BETWEEN ? AND ?`,
        )
        .all(first, last)
        .map((r) => [r.block_number + "|" + r.log_index, r]),
    );
    const spins = [],
      mints = [],
      metadata = new Map(),
      counts = new Map();
    for (const row of rows) {
      const event = {
        chain: "abstract",
        blockNumber: row.block_number,
        logIndex: row.log_index,
        timestampIso: new Date(row.block_time * 1000).toISOString(),
        txHash: row.tx,
        tokenId: row.token_id,
      };
      if (row.is_spin && row.block_number > last) continue;
      assert(row.artist_id, "Missing metadata");
      metadata.set(row.token_id, row);
      if (row.is_spin) {
        const k = row.block_number + "|" + row.log_index;
        const log = inputs.get(k);
        assert(
          log &&
            log.tx_hash === row.tx &&
            log.token_id === row.token_id &&
            log.sender === row.wallet,
        );
        inputs.delete(k);
        spins.push({ ...event, spinner: row.wallet });
      } else {
        mints.push({ ...event, recipient: row.wallet });
        const k = row.tx + "|" + row.wallet;
        counts.set(k, (counts.get(k) ?? 0) + 1);
      }
    }
    assert.equal(inputs.size, 0);
    for (const m of mints)
      m.walletMintCountInTx = counts.get(m.txHash + "|" + m.recipient);
    return { spins, mints, metadata };
  },
);

const pairs = pairSpinOutcomes(spins, mints, 240);
const { db, tick } = fixture();
const originalFetch = globalThis.fetch;
try {
  db.exec(
    "INSERT INTO artists(id,name,cosmo_artist_name,is_primary,accent_color,debut_date) VALUES('artms','ARTMS','ARTMS',0,'#fff','2024-05-31')",
  );
  const lines = readFileSync(files.spinExport, "utf8")
    .split(/\r?\n/)
    .filter((s) => s.startsWith("INSERT OR REPLACE INTO spin_outcome_stats "));
  assert.equal(lines.length, 2);
  for (const line of lines)
    db.exec(line.replace("INSERT OR REPLACE", "INSERT"));
  const add = db.prepare(
    "INSERT INTO spin_wallets(artist_id,wallet) VALUES(?,?)",
  );
  for (const artist of ["triples", "artms"]) {
    const expected = db
      .prepare("SELECT * FROM spin_outcome_stats WHERE artist_id=?")
      .get(artist);
    const sample = pairs.filter(
      (p) => metadata.get(p.spin.tokenId).artist_id === artist,
    );
    const wallets = [...new Set(sample.map((p) => p.spin.spinner))].sort();
    const counts = { blank: 0, fco: 0, sco: 0, premier: 0, other: 0 };
    for (const p of sample) {
      const card = p.rewardMint && metadata.get(p.rewardMint.tokenId);
      const outcome =
        card?.artist_id === artist
          ? classifySpinOutputClass(card.objekt_class, card.collection_no)
          : "blank";
      counts[outcome]++;
    }
    assert.deepEqual(
      [
        sample.length,
        wallets.length,
        sample[0].spin.timestampIso,
        sample.at(-1).spin.timestampIso,
      ],
      [
        expected.total_paired_spins,
        expected.unique_spinners,
        expected.sample_start_at,
        expected.sample_end_at,
      ],
    );
    const delta = Object.fromEntries(
      Object.entries(counts).map(([kind, n]) => [
        kind,
        n - expected[kind + "_count"],
      ]),
    );
    // With later metadata ARTMS has one additional probable FCO. Verify
    // this discrepancy explicitly and withhold its membership import.
    assert.deepEqual(delta, {
      blank: artist === "artms" ? -1 : 0,
      fco: artist === "artms" ? 1 : 0,
      sco: 0,
      premier: 0,
      other: 0,
    });
    const digest = fingerprint(wallets);
    assert.equal(
      digest,
      artist === "triples"
        ? "a2a276af193ef4254e5324dc669f662587bec7df33ae0c727be46557200253d8"
        : "8b3f90bd2f1c711c2eeb7473da91ff5ea5f2a0bc72487070d260709a39873169",
    );
    if (Object.values(delta).some(Boolean)) {
      console.log({
        artist,
        outcomes: sample.length,
        wallets: wallets.length,
        counts,
        digest,
        delta,
        withheld: true,
      });
      assert.equal(
        db
          .prepare("SELECT count(*) n FROM spin_wallets WHERE artist_id=?")
          .get(artist).n,
        0,
      );
      continue;
    }
    for (const wallet of wallets) add.run(artist, wallet);
    db.prepare("INSERT INTO spin_wallet_coverage VALUES(?,?,?)").run(
      artist,
      sample.length,
      wallets.length,
    );
    const stored = db
      .prepare(
        "SELECT wallet FROM spin_wallets WHERE artist_id=? ORDER BY wallet",
      )
      .all(artist)
      .map((r) => r.wallet);
    assert.equal(fingerprint(stored), fingerprint(wallets));
    // On this disposable, matched set only, two more outcomes must add
    // exactly one address. Use a generated address and one returning key.
    const returning = spin(100, start),
      fresh = spin(101, start + 1);
    returning.topics[1] = topic(BigInt(wallets[0]));
    fresh.topics[1] = topic(987654321);
    assert(!wallets.includes("0x" + fresh.topics[1].slice(-40)));
    await tick([returning, fresh], start + 300);
    await tick([], start + 301);
    const after = db
      .prepare("SELECT * FROM spin_outcome_stats WHERE artist_id=?")
      .get(artist);
    assert.equal(after.total_paired_spins, sample.length + 2);
    assert.equal(after.unique_spinners, wallets.length + 1);
    console.log({
      artist,
      outcomes: sample.length,
      wallets: wallets.length,
      counts,
      digest,
      withheld: false,
    });
  }
} finally {
  globalThis.fetch = originalFetch;
  db.close();
}
