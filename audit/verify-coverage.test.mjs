import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  kinds,
  networks,
  openLedger,
  savePage,
} from "../packages/indexer/src/history-ledger.ts";
import { verifyCoverage } from "./verify-coverage.mjs";

test("fills only old gaps, retaining sparse observations and empty receipts", () => {
  const dir = mkdtempSync(join(tmpdir(), "coverage-"));
  const [prior, current, report] = ["prior", "current", "report"].map((s) =>
    join(dir, s + ".sqlite"),
  );
  const verify = () => verifyCoverage(prior, current, report);
  const page = (db, source, height, streams = kinds) => {
    const block = { height, hash: "block" + height, time: height };
    savePage(
      db,
      source,
      streams,
      {
        from_block: height,
        to_block: height,
        first: block,
        last: block,
        events: streams.includes("mint")
          ? [
              {
                block,
                tx: "tx" + height,
                index: 1,
                sender: "zero",
                recipient: "owner",
                token: 7,
                kind: "mint",
              },
            ]
          : [],
      },
      10,
    );
  };
  try {
    const original = openLedger(prior);
    const old = new DatabaseSync(report);
    old.exec(
      "CREATE TABLE coverage(source,kind,first_block,last_block,pages,missing_blocks,gaps)",
    );
    for (const source of Object.keys(networks)) {
      const sparse = source === "abstract";
      page(original, source, 2);
      for (const kind of kinds)
        old
          .prepare("INSERT INTO coverage VALUES(?,?,?,?,?,?,?)")
          .run(
            source,
            kind,
            sparse ? 1 : 2,
            sparse ? 3 : 2,
            1,
            sparse ? 2 : 0,
            sparse
              ? '[{"from_block":1,"to_block":1},{"from_block":3,"to_block":3}]'
              : "[]",
          );
    }
    old.close();
    original.close();
    copyFileSync(prior, current);
    const change = (fn) => {
      const db = openLedger(current, true);
      try {
        fn(db);
      } finally {
        db.close();
      }
    };
    change((db) => {
      page(db, "abstract", 3);
      page(db, "abstract", 1, ["mint", "other"]);
    });
    assert.throws(verify, /Incomplete .*abstract spin/);
    change((db) => page(db, "abstract", 1, ["spin"]));
    assert.equal(verify().total, 6);
    assert.equal(verifyCoverage(prior, current, report, prior).original, 4);
    const extra = join(dir, "extra.sqlite");
    copyFileSync(current, extra);
    const outside = openLedger(extra, true);
    try {
      page(outside, "base", 3);
    } finally {
      outside.close();
    }
    assert.throws(
      () => verifyCoverage(prior, extra, report),
      /unexpected coverage for base mint/,
    );
    assert.throws(
      () => verifyCoverage(prior, current, report, extra),
      /peer.blocks/,
    );
    change((db) =>
      db.exec("UPDATE events SET recipient='wrong' WHERE block_number=2"),
    );
    assert.throws(verify, /prior.events/);
    change((db) =>
      db.exec(
        "UPDATE events SET recipient='owner'; UPDATE blocks SET hash='wrong' WHERE height=2",
      ),
    );
    assert.throws(verify, /prior.blocks/);
    change((db) =>
      db.exec(
        "UPDATE blocks SET hash='block2' WHERE height=2; UPDATE scans SET scanned_at=0 WHERE from_block=2",
      ),
    );
    assert.throws(verify, /prior.scans/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
