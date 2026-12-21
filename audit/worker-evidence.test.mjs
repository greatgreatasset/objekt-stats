import { test } from "node:test";
import assert from "node:assert/strict";
import { checkCoverage, reference } from "./worker-evidence.mjs";
import { prepareTail } from "./projection-metadata.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";

test("each transfer stream needs contiguous, finalized receipts including empty pages", () => {
  const pages = ["mint", "other", "spin"].flatMap((kind) =>
    [10, 12].map((from_block) => ({
      kind,
      from_block,
      to_block: from_block + 1,
      finalized_height: 13,
      n: 0,
      actual: 0,
    })),
  );
  checkCoverage(pages, 10, 13);
  assert.throws(
    () => checkCoverage(pages.slice(0, -1), 10, 13),
    /Incomplete spin/,
  );
  for (const change of [
    { from_block: 11 },
    { from_block: 13 },
    { actual: 1 },
    { finalized_height: 12 },
  ]) {
    assert.throws(() =>
      checkCoverage(
        [...pages.slice(0, -1), { ...pages.at(-1), ...change }],
        10,
        13,
      ),
    );
  }
});
test("the 90-second reference retains the input season, rejects repeated mints and counts full transactions", () => {
  const input = {
    block_number: 1,
    log_index: 0,
    block_time: 1,
    token_id: 1,
    kind: "spin",
    tx_hash: "input",
    sender: "wallet",
  };
  const output = {
    block_number: 2,
    log_index: 1,
    block_time: 91,
    token_id: 2,
    kind: "mint",
    tx_hash: "out",
    recipient: "wallet",
  };
  const m = {
    artistId: "triples",
    objektClass: "First",
    onOffline: "online",
    collectionNo: "101Z",
  };
  const cards = new Map([
    [1, { ...m, season: "old" }],
    [2, { ...m, season: "new" }],
    [3, { ...m, season: "new" }],
  ]);
  assert.deepEqual(reference([input, output], cards).get(2), {
    n: 1,
    input: ["input", 0, "old"],
  });
  const other = { ...output, log_index: 2, token_id: 3 };
  assert.deepEqual(reference([input, output, other], cards).get(2), {
    n: 2,
    input: null,
  });
  assert.throws(
    () => reference([input, output, { ...other, token_id: 2 }], cards),
    /Repeated mint/,
  );
  assert.throws(() => reference([input, output], new Map()), /Missing card/);
});

test("the tail queue omits known cards and transfers, and refuses to reuse its output", () => {
  const dir = mkdtempSync(join(tmpdir(), "worker-tail-"));
  try {
    const [logs, p, out] = ["events", "projection", "out"].map((n) =>
      join(dir, n + ".sqlite"),
    );
    const db = new DatabaseSync(logs);
    db.exec(`CREATE TABLE events(source,block_number,kind,token_id);
    INSERT INTO events VALUES ('base',7,'mint',1),('base',8,'spin',2),('base',8,'other',3),
    ('base',8,'mint',4),('base',9,'spin',4),('abstract',10,'mint',5);`);
    db.close();
    const closed = new DatabaseSync(p);
    closed.exec(`CREATE TABLE manifest(stage,sealed_at); INSERT INTO manifest VALUES('sealed',1);
    CREATE TABLE token_cards(token_id INTEGER PRIMARY KEY); INSERT INTO token_cards VALUES(2);
    CREATE TABLE coverage(source,last_block,missing_blocks);
    INSERT INTO coverage VALUES ('base',7,0),('base',7,0),('base',7,0),
    ('abstract',6,0),('abstract',6,0),('abstract',6,0);`);
    closed.close();
    prepareTail(logs, p, out);
    assert.throws(() => prepareTail(logs, p, out), /EEXIST/);
    const queue = new DatabaseSync(out, { readOnly: true });
    try {
      assert.deepEqual(
        queue
          .prepare("SELECT token_id FROM lookups")
          .all()
          .map((r) => r.token_id),
        [4],
      );
    } finally {
      queue.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
