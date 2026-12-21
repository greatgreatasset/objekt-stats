import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  openLedger,
  savePage,
  kinds,
  networks,
} from "../packages/indexer/src/history-ledger.ts";
import { BASE_ADDRESSES } from "../packages/indexer/src/constants.ts";
import { replay } from "./custody.mjs";

const { NULL: zero, SPIN: spin } = BASE_ADDRESSES;
const a = "0x" + "a".repeat(40),
  b = "0x" + "b".repeat(40);
const triples = "polygon-triples",
  artms = "polygon-artms";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "objekt-custody-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = (name) => join(dir, name + ".sqlite");
  const events = path("events"),
    comparison = path("comparison");
  const db = openLedger(events);
  const report = new DatabaseSync(comparison);
  report.exec(
    "CREATE TABLE coverage(source,kind,first_block,last_block,pages,missing_blocks,gaps)",
  );
  function page(source, start, end, time, rows) {
    const header = (height, at) => ({
      height,
      time: at,
      hash: networks[source].chain + height,
    });
    const first = header(start, time),
      last = header(end, time + 1000);
    const records = rows.map(
      ([height, index, token, sender, recipient, tx], i) => ({
        block: header(
          height,
          time + Math.floor(((height - start) * 1000) / (end - start)),
        ),
        index,
        token,
        sender,
        recipient,
        tx: tx ?? source + "-" + i,
        kind: sender === zero ? "mint" : recipient === spin ? "spin" : "other",
      }),
    );
    savePage(
      db,
      source,
      kinds,
      { from_block: start, to_block: end, first, last, events: records },
      end,
    );
    for (const kind of kinds)
      report
        .prepare("INSERT INTO coverage VALUES(?,?,?,?,1,0,'[]')")
        .run(source, kind, start, end);
  }
  page(triples, 29388703, 71000000, 1000, [
    [30000000, 0, 1, zero, a],
    [30000000, 1, 1, a, b],
    [30000000, 2, 2, zero, spin],
    [30000000, 3, 3, zero, b],
    [30000000, 4, 4, zero, a],
    [30000000, 5, 4, a, zero],
    [30000000, 6, 4, zero, b],
    [30000000, 7, 5, zero, a],
    [46000000, 0, 12, zero, a],
  ]);
  page(artms, 44048396, 71000000, 1000, [
    [45000000, 0, 1, zero, a],
    [45000000, 1, 5, zero, b],
    [45000000, 2, 6, zero, b],
    [45000000, 3, 12, zero, b],
  ]);
  page("abstract", 6363806, 90339000, 3000, [
    [6900000, 0, 1, zero, b],
    [6900000, 1, 3, zero, b],
    [6900000, 2, 5, zero, a],
    [6900000, 3, 6, zero, a],
    [6900000, 4, 12, zero, a],
    [8000000, 0, 7, zero, b],
    [8000000, 1, 7, b, spin],
    [8000000, 2, 8, zero, a],
  ]);
  page("base", 62393121, 71790000, 5000, [
    [67000000, 0, 9, zero, a, "mixed"],
    [67000000, 1, 1, zero, b, "mixed"],
    [67373256, 0, 7, zero, a],
    [67373256, 1, 9, a, spin],
    [67373256, 2, 10, zero, b],
    [68000000, 0, 8, zero, b],
  ]);
  db.exec(
    `INSERT INTO blocks VALUES ('abstract',90214289,'abs',3999),('base',67373255,'base',5500)`,
  );
  db.close();
  report.close();
  return { path, events, comparison };
}

test("contract replay tracks burns, reissues, same-block order, direct mints to Spin and sender gaps", async (t) => {
  const { events, comparison, path } = fixture(t);
  const edit = new DatabaseSync(events);
  edit.exec(
    "UPDATE events SET sender='unexpected' WHERE source='base' AND kind='spin'",
  );
  edit.close();
  const out = path("custody");
  const result = await replay(events, comparison, out);
  assert.equal(result.streams.find((r) => r.source === "base").broken_paths, 1);
  const read = new DatabaseSync(out, { readOnly: true });
  try {
    const row = (token) =>
      read
        .prepare("SELECT * FROM positions WHERE source=? AND token_id=?")
        .get(triples, token);
    assert.equal(row(1).holder, b);
    assert.equal(row(1).last_log, 1);
    assert.equal(row(2).spins, 0);
    assert.equal(row(2).holder, spin);
    assert.equal(row(4).mints, 2);
    assert.equal(row(4).breaks, 0);
    assert.equal(
      read.prepare("SELECT count(*) n FROM positions WHERE token_id=1").get().n,
      4,
    );
  } finally {
    read.close();
  }
  await assert.rejects(replay(events, comparison, out), /EEXIST/);
  const broken = new DatabaseSync(events);
  broken.exec("DELETE FROM events WHERE source='abstract'");
  broken.close();
  await assert.rejects(replay(events, comparison, path("bad")), /receipt/);
});

test("partial coverage cannot be used for custody", async (t) => {
  const { events, comparison, path } = fixture(t);
  const db = new DatabaseSync(events);
  db.exec("DELETE FROM scans WHERE source='polygon-artms' AND kind='other'");
  db.close();
  await assert.rejects(replay(events, comparison, path("bad")), /coverage/);
});

function addReview({ events, comparison, path }) {
  const [probes, op, legacy, base] = ["probes", "op", "legacy", "base"].map(
    path,
  );
  const db = new DatabaseSync(comparison);
  for (const [name, file] of Object.entries({
    logs: events,
    probes,
    op,
    legacy,
    base,
  }))
    db.prepare("ATTACH DATABASE ? AS " + name).run(file);
  const revert = (token) => "0x7e273289" + token.toString(16).padStart(64, "0");
  db.exec(`
    CREATE TABLE unresolved AS SELECT source,token_id,block_number,log_index,tx_hash,'pending' AS status
      FROM logs.events WHERE token_id=2;
    CREATE TABLE base_mints AS SELECT t.*,
      CASE WHEN token_id=10 THEN 'within_prior_id_range' ELSE 'matching_prior_card' END AS evidence,
      CASE WHEN token_id=8 THEN 'later' ELSE 'matched' END AS comparison,
      'triples' AS artist_id,'Card' AS collection_id FROM logs.transfers t
      WHERE t.source='base' AND kind='mint' AND block_number>=67373256;
    CREATE TABLE earlier(token_id INTEGER PRIMARY KEY);
    INSERT INTO earlier VALUES(7),(8);
    CREATE TABLE probes.snapshots AS SELECT source,contract,height,hash,time FROM logs.contracts
      JOIN logs.blocks USING(chain) WHERE height IN (71000000,90214289,67373255);
    CREATE TABLE probes.ownership(source,token_id,owner,revert);
    INSERT INTO probes.ownership VALUES('abstract',7,'${spin}',NULL),('base',7,NULL,'${revert(7)}');
    CREATE TABLE probes.targets(token_id,cohort,base_block,artist,earlier_chain);
    INSERT INTO probes.targets VALUES(7,'prior',67373256,'other','abstract');
    CREATE TABLE probes.metadata(token_id,status,payload);
    INSERT INTO probes.metadata VALUES(2,'pending',NULL);
    CREATE TABLE op.snapshots AS SELECT * FROM probes.snapshots WHERE source='abstract';
    CREATE TABLE op.ownership(source,token_id,owner,revert);
    INSERT INTO op.ownership VALUES('abstract',9,NULL,'${revert(9)}');
    CREATE TABLE op.opening AS SELECT * FROM logs.transfers WHERE token_id=9 AND kind='mint';
    CREATE TABLE op.targets AS SELECT token_id FROM op.opening;
    CREATE TABLE op.metadata(token_id,status,payload,checked_at);
    INSERT INTO op.metadata VALUES(9,'resolved','{"tokenId":9,"artistId":"artms","collectionId":"Other","season":"Next","objektClass":"First","collectionNo":"120Z","onOffline":"online"}',6000);
    CREATE TABLE legacy.raw_mints AS SELECT token_id,chain,block_number,tx_hash,recipient AS minter,
      datetime(block_time,'unixepoch') AS minted_at FROM logs.transfers WHERE kind='mint'
        AND source=CASE WHEN token_id=12 THEN 'polygon-artms' ELSE 'polygon-triples' END;
    INSERT INTO legacy.raw_mints(token_id,chain) VALUES(11,'abstract');
    CREATE TABLE legacy.token_metadata AS SELECT DISTINCT token_id,'triples' AS artist_id,'Card' AS collection_id,
      'Example' AS raw_member,'Older' AS season,'First' AS objekt_class,'101Z' AS collection_no,'online' AS on_offline
      FROM logs.events WHERE token_id IN (1,5,7,8,12);
    UPDATE legacy.token_metadata SET artist_id='artms' WHERE token_id IN (5,12);
    CREATE TABLE base.token_metadata AS SELECT * FROM legacy.token_metadata WHERE token_id=7;
    INSERT INTO base.token_metadata VALUES(10,'triples','Card','Example','Early','Double','301A','offline');
    INSERT INTO base.token_metadata VALUES(9,'artms','Other',NULL,'Next','First','120Z','online');
  `);
  db.close();
  return { probes, op, legacy, base };
}

test("reconciles both contracts, independent sibling paths, opening batches and delayed re-mints in isolation", async (t) => {
  const { review, diagnostics } = await import("./issuance.mjs");
  const setup = fixture(t);
  const { events, comparison, path } = setup;
  const { probes, op, legacy, base } = addReview(setup);
  const custody = path("custody");
  await replay(events, comparison, custody);
  const run = (name) =>
    review(events, comparison, custody, probes, op, path(name), legacy, base);
  const summary = await run("first");
  assert.equal(summary.status, "incomplete");
  assert.deepEqual(await run("second"), summary);
  assert.equal(
    diagnostics(op, path("first"))["opening-reconcile.sql"][1][0].resolved,
    1,
  );
  await assert.rejects(run("first"), /EEXIST/);
  const edit = (file, sql) => {
    const db = new DatabaseSync(file);
    db.exec(sql);
    db.close();
  };
  edit(base, "UPDATE token_metadata SET season='conflict' WHERE token_id=9");
  await assert.rejects(run("card"), /Conflicting card evidence/);
  edit(base, "UPDATE token_metadata SET season='Next' WHERE token_id=9");
  edit(op, "UPDATE ownership SET owner='wrong',revert=NULL");
  await assert.rejects(run("owner"), /ownership/);
  edit(op, "UPDATE opening SET block_hash='wrong'");
  await assert.rejects(run("log"), /Opening logs/);
  edit(events, "DELETE FROM events WHERE token_id=1");
  await assert.rejects(run("changed"), /Wrong ledger/);
  const db = new DatabaseSync(path("first"), { readOnly: true });
  try {
    const value = (sql) => Object.values(db.prepare(sql).get())[0];
    assert.equal(value("SELECT count(*) FROM pairs"), 3);
    assert.equal(
      value("SELECT first_source FROM pairs WHERE token_id=12"),
      artms,
    );
    assert.equal(
      value("SELECT alignment FROM recipient_support WHERE token_id=12"),
      "first",
    );
    assert.equal(value("SELECT count(*) FROM metadata WHERE token_id=9"), 2);
    assert.equal(value("SELECT count(*) FROM cards WHERE token_id=9"), 1);
    assert.equal(
      value("SELECT count(*) FROM evidence WHERE token_id=1 AND kind='mint'"),
      4,
    );
    assert.equal(
      value("SELECT count(*) FROM sibling_paths WHERE token_id IN (1,5,12)"),
      0,
    );
    assert.equal(
      value("SELECT alignment FROM recipient_support WHERE token_id=5"),
      "second",
    );
    assert.equal(
      value("SELECT second_divergent FROM recipient_support WHERE token_id=5"),
      1,
    );
    assert.equal(value("SELECT count(*) FROM opening_transactions"), 2);
    assert.equal(value("SELECT sum(unmatched) FROM opening_transactions"), 1);
    assert.equal(
      value("SELECT seasonal_edition FROM cards WHERE token_id=9"),
      3,
    );
    assert.equal(
      value("SELECT role FROM issuance WHERE token_id=9"),
      "opening_without_prior",
    );
    assert.equal(
      value("SELECT cohort FROM groups WHERE token_id=10"),
      "within_range",
    );
    assert.equal(
      value("SELECT cohort FROM groups WHERE token_id=8"),
      "later_repeat",
    );
    assert.equal(
      value("SELECT role FROM issuance WHERE token_id=8 AND source='base'"),
      "repeated_mint",
    );
    assert.equal(value("SELECT count(*) FROM spin_inputs"), 2);
    assert.equal(
      value("SELECT input_season FROM spin_inputs WHERE token_id=7"),
      "Older",
    );
    assert.equal(
      value("SELECT input_season FROM spin_inputs WHERE token_id=9"),
      "Next",
    );
    assert.equal(value("SELECT count(*) FROM cards WHERE token_id=2"), 0);
    assert.equal(
      value("SELECT prior_custody FROM repeated_base WHERE token_id=7"),
      "abstract_spin",
    );
  } finally {
    db.close();
  }
});
