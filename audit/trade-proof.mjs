import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { makeWalletPairKey } from "@objekt-stats/stats";
import { iso } from "./trade-extension.mjs";

export const tables = [
  "collection_trade_stats",
  "daily_trade_stats",
  "member_trade_stats",
  "recent_trades",
];

// Generated exports are destructive by default. Use only the INSERT rows
// from the selected digest in a new, empty audit target.
export function inserts(db, file) {
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  for (const table of tables) {
    if (db.prepare("SELECT 1 FROM main." + table + " LIMIT 1").get())
      throw Error("Nonempty " + table);
    const commands = lines.filter((l) =>
      l.startsWith("INSERT OR REPLACE INTO " + table + " "),
    );
    assert(commands.length, "Missing " + table);
    for (const line of commands)
      db.exec(line.replace("INSERT OR REPLACE", "INSERT"));
  }
}
export function queueRow(l) {
  return [
    l.tx,
    l.idx,
    "base",
    l.block,
    iso(l.ts),
    l.sender,
    l.recipient,
    makeWalletPairKey("base", l.sender, l.recipient).pairKey,
    l.token,
  ];
}
export function queueDigest(rows) {
  return createHash("sha256")
    .update(JSON.stringify(rows.map((r) => JSON.stringify(r)).sort()))
    .digest("hex");
}
export const openSQL = `SELECT tx_hash,log_index,chain,block_number,transferred_at,from_addr,to_addr,pair_key,token_id FROM pending_p2p_transfers WHERE status='open'`;
export const cursorSQL = `SELECT s.last_indexed_block block,s.last_indexed_timestamp stamp,g.block_number height,g.block_hash hash,g.complete
 FROM sync_state s JOIN live_sync_guard g USING(chain) WHERE s.chain='base'`;
export function arrays(db, sql, ...args) {
  const q = db.prepare(sql);
  q.setReturnArrays(true);
  return q.all(...args);
}
export function assertBoundary(cursor, header, pending, expected) {
  assert.equal(cursor.block, header.height, "Different cursor");
  assert.equal(cursor.height, header.height, "Stale guard");
  assert.equal(cursor.stamp, iso(header.time), "Different observation time");
  assert.equal(cursor.hash, header.hash, "Different block hash");
  assert.equal(cursor.complete, 1, "Partial checkpoint");
  assert.equal(
    queueDigest(pending),
    queueDigest(expected.map(queueRow)),
    "Inconsistent pending transfers",
  );
}
export function assertMatched(db) {
  // Count every bucket including ones with no wallet rows or no trades.
  const metrics = db
    .prepare(
      `
 WITH totals AS (SELECT bucket_id,sum(legs) legs,sum(direct) direct,sum(sessions) sessions FROM proof.counts
 WHERE pass IN ('polygon','abstract','base') GROUP BY bucket_id)
 SELECT b.scope,b.bucket,coalesce(c.combined,0) people,coalesce(t.legs,0) legs,
   coalesce(t.direct,0) direct,coalesce(t.sessions,0) sessions
 FROM proof.buckets b LEFT JOIN proof.cardinality c ON b.id=c.bucket_id LEFT JOIN totals t ON t.bucket_id=b.id`,
    )
    .all();
  const expected = new Map(metrics.map((r) => [r.scope + "|" + r.bucket, r]));
  const seen = new Set();
  function compare(scope, bucket, people, legs, direct, sessions) {
    const k = scope + "|" + bucket,
      r = expected.get(k);
    assert(!seen.has(k), "Duplicate bucket");
    seen.add(k);
    assert.deepEqual(
      [people, legs, direct, sessions],
      [r?.people ?? 0, r?.legs ?? 0, r?.direct ?? 0, r?.sessions ?? 0],
      k,
    );
  }
  for (const table of tables.slice(0, 3))
    for (const r of db.prepare("SELECT * FROM " + table).iterate()) {
      const scope = r.trade_date
        ? "day"
        : r.collection_slug
          ? "card"
          : "member";
      const k =
        r.collection_slug ?? r.member_id ?? r.artist_id + "|" + r.trade_date;
      compare(
        scope,
        k,
        r.unique_traders,
        r.traded_count ?? r.traded_objekts,
        r.direct_transfer_count ?? r.direct_transfers,
        r.trade_sessions,
      );
      if (scope !== "day") {
        compare(
          scope + "-over",
          k,
          r.unique_overpayers,
          0,
          0,
          r.clean_solo_2x_count,
        );
        compare(
          scope + "-ed",
          k,
          r.same_edition_overpayers,
          0,
          0,
          r.same_edition_2x_count,
        );
      }
    }
  for (const [k, r] of expected)
    if (r.people || r.legs || r.direct || r.sessions)
      assert(seen.has(k), "Missing " + k);
  return seen.size;
}
