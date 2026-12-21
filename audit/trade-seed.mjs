// Local Worker fixture only. No open of an existing writable database.
import { constants, copyFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { sandbox, unavailable } from "./worker-local.mjs";
import { seed, upgrade } from "./worker-handoff.mjs";
import { verify } from "./legacy-sources.mjs";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { digest } from "./custody.mjs";
import assert from "node:assert/strict";
import { extension } from "./trade-extension.mjs";
import {
  inserts,
  assertMatched,
  assertBoundary,
  openSQL,
  cursorSQL,
  queueRow,
  arrays,
} from "./trade-proof.mjs";
const file = process.argv[2];
if (!/^data\/raw\/trade-seed-[a-zA-Z0-9-]+\.sqlite$/.test(file))
  throw Error("Use a new private trade-seed-*.sqlite path");
const f = await verify([
  "membership",
  "comparison",
  "projection",
  "stage",
  "tradeStart",
  "fixture",
  "logs",
]);
await sandbox(async ({ run, snapshots }) => {
  await run(
    null,
    unavailable,
    async (ctx) => {
      await seed(ctx);
      await upgrade(ctx);
    },
    "template",
  );
  const tmp = snapshots.get("template");
  copyFileSync(tmp.path, file, constants.COPYFILE_EXCL);
  assert.equal(await digest(file), tmp.hash);
});
const db = new DatabaseSync(file);
try {
  for (const [alias, k] of Object.entries({
    src: "comparison",
    proof: "membership",
    stage: "stage",
    projection: "projection",
    ledger: "logs",
  }))
    db.prepare("ATTACH DATABASE ? AS " + alias).run(frozenSource(f[k]));
  const x = extension(db, f.fixture);
  const anchor = db
    .prepare(
      "SELECT height,time,hash FROM ledger.blocks WHERE chain='base' AND height=?",
    )
    .get(x.first.height);
  assert.deepEqual({ ...anchor }, x.first);
  assert(
    !db
      .prepare(
        "SELECT 1 FROM ledger.events WHERE source='base' AND block_number=?",
      )
      .get(anchor.height),
  );
  db.exec("PRAGMA cache_size=-524288; BEGIN IMMEDIATE");
  inserts(db, f.tradeStart);
  const keys = assertMatched(db);
  const put = db.prepare(`INSERT INTO pending_p2p_transfers
 (tx_hash,log_index,chain,block_number,transferred_at,from_addr,to_addr,pair_key,token_id) VALUES(?,?,?,?,?,?,?,?,?)`);
  for (const l of x.previous) put.run(...queueRow(l));
  db.exec("UPDATE live_sync_guard SET complete=1 WHERE chain='base'");
  assertBoundary(
    db.prepare(cursorSQL).get(),
    anchor,
    arrays(db, openSQL),
    x.previous,
  );
  console.log("Validated aggregate keys", keys);
  const n = db
    .prepare(
      `INSERT INTO trade_participants(scope,bucket,wallet)
   SELECT b.scope,b.bucket,'0x'||lower(hex(a.address))
   FROM proof.membership m CROSS JOIN proof.buckets b CROSS JOIN proof.actors a
   WHERE m.bits & 28 AND m.bucket_id=b.id AND m.actor=a.id`,
    )
    .run().changes;
  assert.equal(n, 7435218);
  assert(
    !db
      .prepare(
        `WITH counts AS (SELECT scope,bucket,count(*) n FROM trade_participants GROUP BY 1,2)
   SELECT 1 FROM counts c LEFT JOIN proof.buckets b USING(scope,bucket)
   LEFT JOIN proof.cardinality k ON k.bucket_id=b.id WHERE c.n IS NOT k.combined LIMIT 1`,
      )
      .get(),
  );
  assert.equal(db.prepare("PRAGMA main.quick_check").get().quick_check, "ok");
  assert.deepEqual(db.prepare("PRAGMA main.foreign_key_check").all(), []);
  db.exec("COMMIT");
  console.log("Validated memberships", n);
} finally {
  db.close();
}
console.log(file, await digest(file));
