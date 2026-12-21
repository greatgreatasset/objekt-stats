// Offline reference for the end checkpoint, using a copy of the closed
// history. Recompute all advanced fields from the underlying transfers.
import { constants, copyFileSync, mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { verify, inspect } from "./legacy-sources.mjs";
import { digest } from "./custody.mjs";
import { extension, iso } from "./trade-extension.mjs";
import assert from "node:assert/strict";
import { aggregateTradesStreaming } from "../packages/indexer/src/trades-backfill.ts";
const dir = process.argv[2];
if (!/^data\/raw\/trade-control-[a-zA-Z0-9-]+$/.test(dir))
  throw Error("Use a fresh private trade-control-* directory");
const {
  stage,
  comparison: src,
  projection,
  fixture,
} = await verify(["stage", "comparison", "projection", "fixture"]);
const x = inspect({ stage, src, projection }, (db) => extension(db, fixture));
mkdirSync(dir);
const copy = dir + "/final.sqlite",
  tradesOutFile = dir + "/replay.sql";
copyFileSync(stage, copy, constants.COPYFILE_EXCL);
assert.equal(await digest(copy), await digest(stage));
const db = new DatabaseSync(copy);
try {
  db.exec("BEGIN");
  for (const card of x.appended)
    db.prepare(
      "INSERT INTO collection_catalog VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    ).run(...Object.values(card));
  const insert = db.prepare(
    "INSERT INTO closed VALUES(?,?,?,'base',?,?,?,?,?)",
  );
  const mapping = db.prepare(
    "INSERT INTO token_collections VALUES(?,?) ON CONFLICT(token_id) DO UPDATE SET col_id=NULL WHERE excluded.col_id<>token_collections.col_id",
  );
  const bytes = (str) => Buffer.from(str.slice(2), "hex");
  for (const l of x.settled) {
    const token = l.token * 4 + 3;
    mapping.run(token, l.card);
    insert.run(
      iso(l.ts),
      l.block,
      l.idx,
      token,
      l.card,
      bytes(l.tx),
      bytes(l.sender),
      bytes(l.recipient),
    );
  }
  db.exec("DELETE FROM deferred WHERE reason='open'");
  for (const l of x.pending)
    db.prepare("INSERT INTO deferred VALUES('base',?,?,'open')").run(
      l.block,
      l.idx,
    );
  db.exec("COMMIT;PRAGMA query_only=ON;PRAGMA cache_size=-262144");
  console.log(
    aggregateTradesStreaming(db, {
      tradesOutFile,
      now: iso(x.last.time),
      onProgress: (r) => {
        if (r.windowIndex % 60 === 0) console.log("At", r.windowIndex);
      },
    }),
  );
} finally {
  db.close();
}
console.log("SQL", await digest(tradesOutFile), "stage", await digest(copy));
