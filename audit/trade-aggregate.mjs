// Produce an isolated SQL control, never write into packages/db/generated.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import assert from "node:assert/strict";
import { verify, pinned } from "./legacy-sources.mjs";
import { digest } from "./custody.mjs";
import { aggregateTradesStreaming } from "../packages/indexer/src/trades-backfill.ts";
const dir = process.argv[2];
if (!/^data\/raw\/trade-aggregate-[a-zA-Z0-9-]+$/.test(dir))
  throw Error("Expected new private trade-aggregate-* directory");
const { stage } = await verify(["stage"], { stage: process.argv[3] });
const db = new DatabaseSync(stage, { readOnly: true });
const tradesOutFile = dir + "/replay.sql";
try {
  db.exec("PRAGMA query_only=ON;PRAGMA cache_size=-262144");
  for (const { name, sha } of db.prepare("SELECT * FROM sources").all())
    assert.equal(sha, pinned[name][1]);
  mkdirSync(dir);
  const result = aggregateTradesStreaming(db, {
    tradesOutFile,
    preserveRatePrecision: true,
    now: new Date(1797548375000).toISOString(),
    onProgress: (r) => {
      if (r.windowIndex % 40 === 0)
        console.log("Replayed", r.windowIndex, r.totalWindows);
    },
  });
  console.log(result);
} finally {
  db.close();
}
console.log(tradesOutFile, await digest(tradesOutFile));
