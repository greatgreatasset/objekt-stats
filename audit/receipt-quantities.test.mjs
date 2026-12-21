import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../apps/web/test/live-fixture.mjs";
import { liveBuyerSummary } from "../apps/web/src/lib/server/retained-ledger.ts";

test("indexed receipt bins preserve distinct wallets across members and remove rewards before the maximum", (t) => {
  const { db } = fixture();
  t.after(() => db.close());
  db.exec(`
    INSERT INTO live_round_buyers VALUES
      ('a','s1','both',1,'today'),('a','s2','both',2,'today'),
      ('a','s1','only',1,'today'),('a','s1','former',5,'today'),
      ('a','s1','leader',4,'today'),('b','s1','both',1,'today'),
      ('c','s1','only',1,'today');
  `);
  const insert = db.prepare(`INSERT INTO live_mint_events
    (token_id,tx_hash,log_index,block_number,minted_at,minter,tx_wallet_mints,collection_slug,spin_reward)
    VALUES(?,'tx',?,1,'today',?,1,?,1)`);
  for (const [i, [wallet, card]] of [
    ["both", "one"],
    ["only", "one"],
    ["former", "one"],
    ["former", "two"],
    ["former", "two"],
    ["only", "three"],
  ].entries())
    insert.run(i + 1, i, wallet, card);
  const query = db.prepare(liveBuyerSummary);
  query.setReturnArrays(true);
  const rows = query.all(
    JSON.stringify(["a", "b", "c"]),
    JSON.stringify([
      ["one", "a", "s1"],
      ["two", "a", "s1"],
      ["three", "c", "s1"],
    ]),
  );
  assert.deepEqual(
    rows.sort(),
    [
      ["a", "s1", 2, 6, 4],
      ["a", "s2", 1, 2, 2],
      ["a", null, 3, 8, 0],
      ["b", "s1", 1, 1, 1],
      ["b", null, 1, 1, 0],
      ["c", null, 0, 0, 0],
    ].sort(),
  );
});
