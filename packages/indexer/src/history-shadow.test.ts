import { expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  buildHistoryShadow,
  rangeEvidence,
  rejectOverlappingExport,
} from "./history-shadow.js";
import { BASE_START_BLOCK as start } from "./constants.js";

it("measures holes and repeated claims without equating a high cursor with coverage", () => {
  const r = (from_block: number, to_block: number) => ({
    from_block,
    to_block,
  });
  expect(rangeEvidence([r(5, 9), r(2, 5), r(4, 4), r(11, 12)], 1, 13)).toEqual({
    gaps: [r(1, 1), r(10, 10), r(13, 13)],
    overlapBlocks: 2,
  });
  expect(rangeEvidence([r(2, 4), r(5, 6)], 2, 6)).toEqual({
    gaps: [],
    overlapBlocks: 0,
  });
  expect(() => rangeEvidence([r(5, 3)], 2, 8)).toThrow(/Invalid/);
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "objekt-lineage-"));
  const sources = {
    legacy: join(dir, "legacy.sqlite"),
    base: join(dir, "base.sqlite"),
  };
  for (const [name, path] of Object.entries(sources)) {
    const db = new DatabaseSync(path);
    db.exec(`
      CREATE TABLE raw_mints(token_id INTEGER PRIMARY KEY,chain TEXT,block_number INTEGER,minted_at TEXT,tx_hash TEXT,minter TEXT);
      CREATE TABLE raw_spins(tx_hash TEXT,log_index INTEGER,chain TEXT,block_number INTEGER,spun_at TEXT);
      CREATE TABLE token_collections(token_id INTEGER PRIMARY KEY,col_id INTEGER);
      CREATE TABLE collection_catalog(col_id INTEGER PRIMARY KEY,artist_id TEXT,collection_id TEXT);
      CREATE TABLE synced_ranges(chain TEXT,kind TEXT,from_block INTEGER,to_block INTEGER);
      INSERT INTO collection_catalog VALUES(1,'triples','A'),(2,'artms','B');
      INSERT INTO token_collections VALUES(1,1),(2,2),(3,1),(6,1);
    `);
    if (name === "legacy")
      db.exec(`
      INSERT INTO raw_mints VALUES (1,'polygon',30000000,'2023','old-tx','old'),
        (2,'abstract',7000000,'2025','a2','wallet'),
        (4,'abstract',8000000,'2025','a4','wallet'),
        (5,'abstract',8000000,'2025','a5','wallet');
    `);
    else
      db.exec(`
      INSERT INTO raw_mints VALUES (1,'base',${start},'2026','new-tx','new'),
        (2,'base',${start},'2026','new-tx','other'),
        (3,'base',${start},'2026','a3','new'),
        (4,'base',${start},'2026','a4','new'),
        (6,'base',${start + 2},'2026','a6','new');
      UPDATE token_collections SET col_id=1 WHERE token_id=2;
      INSERT INTO synced_ranges VALUES ('base','mints',${start},${start + 2});
      INSERT INTO raw_spins VALUES('a',1,'base',${start + 3},'2026');
    `);
    db.close();
  }
  return {
    sources,
    out: join(dir, "out.sqlite"),
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}

it("keeps both observations and distinguishes ID overlaps, contradictions and unknowns without changing either input", () => {
  const f = setup();
  try {
    const originals = Object.values(f.sources).map((file) =>
      readFileSync(file),
    );
    expect(() => rejectOverlappingExport(f.sources)).toThrow(/overlap/);
    const summary = buildHistoryShadow(f.sources, f.out);
    expect(summary.status).toBe("incomplete");
    expect(summary.baseSpinsWithSender).toBe(0);
    expect(
      summary.streams.find((s) => s.chain === "base" && s.kind === "spins")
        ?.gaps,
    ).toEqual([{ from_block: start, to_block: start + 3 }]);
    expect(
      summary.streams.find((s) => s.chain === "base" && s.kind === "mints")
        ?.gaps,
    ).toEqual([{ from_block: start + 3, to_block: start + 3 }]);
    const db = new DatabaseSync(f.out, { readOnly: true });
    try {
      expect(
        db
          .prepare(
            "SELECT tx_hash,prior_tx,minter,prior_minter FROM base_lineage WHERE token_id=1",
          )
          .get(),
      ).toEqual({
        tx_hash: "new-tx",
        prior_tx: "old-tx",
        minter: "new",
        prior_minter: "old",
      });
      expect(
        db
          .prepare("SELECT evidence FROM base_lineage ORDER BY token_id")
          .all()
          .map((r) => r.evidence),
      ).toEqual([
        "matching_prior_card",
        "metadata_conflict",
        "within_prior_id_range",
        "missing_metadata",
        "no_observed_prior",
      ]);
      expect(db.prepare("SELECT count(*) n FROM legacy_review").get()?.n).toBe(
        3,
      );
    } finally {
      db.close();
    }
    expect(() => buildHistoryShadow(f.sources, f.out)).toThrow(/EEXIST/);
    expect(() => buildHistoryShadow(f.sources, f.sources.legacy)).toThrow(
      /EEXIST/,
    );
    Object.values(f.sources).forEach((file, i) =>
      expect(readFileSync(file).equals(originals[i]!)).toBe(true),
    );
  } finally {
    f.close();
  }
});

it("rolls back a shadow if either source is malformed", () => {
  const f = setup();
  try {
    const source = new DatabaseSync(f.sources.base);
    source.exec("DROP TABLE collection_catalog");
    source.close();
    expect(() => buildHistoryShadow(f.sources, f.out)).toThrow(
      /collection_catalog/,
    );
    const output = new DatabaseSync(f.out, { readOnly: true });
    try {
      expect(
        output.prepare("SELECT count(*) n FROM sqlite_schema").get()?.n,
      ).toBe(0);
    } finally {
      output.close();
    }
  } finally {
    f.close();
  }
});
