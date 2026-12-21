import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  openLedger,
  savePage,
} from "../packages/indexer/src/history-ledger.ts";
import { createReview } from "../packages/indexer/src/history-probe.ts";
import { buildHistoryShadow } from "../packages/indexer/src/history-shadow.ts";
import {
  BASE_ADDRESSES,
  BASE_START_BLOCK,
} from "../packages/indexer/src/constants.ts";
import { reconcile } from "./chain-reconcile.mjs";

test("preserves mixed transactions, sparse evidence, re-mints and unresolved origins across two generations", () => {
  const dir = mkdtempSync(join(tmpdir(), "objekt-report-"));
  try {
    const [events, h, p, first, second, legacy, base] = [
      "events",
      "h",
      "p",
      "first",
      "second",
      "legacy",
      "base",
    ].map((s) => join(dir, s + ".sqlite"));
    const start = BASE_START_BLOCK;
    for (const path of [legacy, base]) {
      const db = new DatabaseSync(path);
      db.exec(`CREATE TABLE raw_mints(token_id INTEGER PRIMARY KEY,chain,block_number,minted_at,tx_hash,minter);
        CREATE TABLE raw_spins(tx_hash,log_index,chain,block_number,spun_at,token_id);
        CREATE TABLE token_collections(token_id INTEGER PRIMARY KEY,col_id);
        CREATE TABLE collection_catalog(col_id INTEGER PRIMARY KEY,artist_id,collection_id);
        CREATE TABLE synced_ranges(chain,kind,from_block,to_block);
        INSERT INTO collection_catalog VALUES(1,'triples','Edition');
        INSERT INTO token_collections VALUES(1,1),(2,1),(3,1);`);
      if (path === legacy)
        db.exec(`
        INSERT INTO raw_mints VALUES(1,'abstract',7000000,'2025-04-18T12:00:00Z','earlier','old');
        INSERT INTO synced_ranges VALUES('abstract','mints',6363806,89684292);`);
      else
        db.exec(`
        INSERT INTO raw_mints VALUES(1,'base',${start},'2026-12-08T12:00:00Z','mixed','new'),
          (2,'base',${start},'2026-12-08T12:00:00Z','mixed','other'),
          (3,'base',${start},'2026-12-08T12:00:00Z','mixed','other');
        INSERT INTO synced_ranges VALUES('base','mints',${start},${start});
        INSERT INTO raw_spins VALUES('spin',3,'base',${start},'2026-12-08T12:00:00Z',3);`);
      db.close();
    }
    buildHistoryShadow({ legacy, base }, h);
    const db = openLedger(events);
    const page = (source, height, day, tx, tokens) => {
      const block = {
        height,
        hash: "hash" + height,
        time: Date.parse(day + "T12:00:00Z") / 1000,
      };
      const events = tokens.map(([token, recipient], index) => ({
        token,
        index,
        block,
        tx,
        kind: "mint",
        sender: BASE_ADDRESSES.NULL,
        recipient,
      }));
      if (source === "base")
        events.push({
          token: 3,
          index: 3,
          block,
          tx: "spin",
          kind: "spin",
          sender: "other",
          recipient: BASE_ADDRESSES.SPIN,
        });
      savePage(
        db,
        source,
        ["mint", "spin", "other"],
        {
          from_block: height,
          to_block: height,
          first: block,
          last: block,
          events,
        },
        height,
      );
    };
    page("abstract", 7000000, "2025-04-18", "earlier", [[1, "old"]]);
    page("abstract", 89684293, "2026-12-01", "late", [[3, "prior"]]);
    page("base", start, "2026-12-08", "mixed", [
      [1, "new"],
      [2, "other"],
      [3, "other"],
    ]);
    db.close();
    createReview(events, h, p);
    const run = (out) => reconcile(events, h, p, out, legacy, base);
    const a = run(first);
    assert.equal(a.status, "incomplete");
    assert.equal(a.spins[0].senders, 1);
    assert.equal(a.spins[0].comparison, "matched");
    assert.equal(
      a.prior.reduce((n, r) => n + r.earlier_matches, 0),
      2,
    );
    assert.deepEqual(
      a.issuance.map((r) => [r.issuance, r.n]),
      [
        ["repeated_mint", 2],
        ["unresolved_origin", 1],
      ],
    );
    assert.ok(a.coverage.every((r) => r.missing_blocks > 0));
    assert.deepEqual(a, run(second));
    assert.throws(() => run(first), /EEXIST/);
    const broken = openLedger(events, true);
    const block = { height: 71790001, hash: "later", time: 1797600000 };
    savePage(
      broken,
      "base",
      ["mint"],
      {
        from_block: block.height,
        to_block: block.height,
        first: block,
        last: block,
        events: [],
      },
      block.height,
    );
    const next = run(join(dir, "extended.sqlite"));
    for (const row of next.coverage.filter((r) => r.source === "base")) {
      const old = a.coverage.find(
        (r) => r.source === "base" && r.kind === row.kind,
      );
      assert.equal(
        row.missing_blocks,
        old.missing_blocks + Number(row.kind !== "mint"),
      );
    }
    broken.exec("DELETE FROM blocks WHERE chain='base'");
    broken.close();
    assert.throws(() => run(join(dir, "broken.sqlite")), /receipt/);
    const prior = new DatabaseSync(first, { readOnly: true });
    assert.equal(prior.prepare("SELECT count(*) n FROM base_mints").get().n, 3);
    prior.close();
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
