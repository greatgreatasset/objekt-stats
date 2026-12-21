// Local trade checkpoint only. No network calls. Preserve the chain, source,
// block and log index even when a token number is shared across contracts.
import assert from "node:assert/strict";
import {
  DEFAULT_TRADE_MAX_GAP_SECONDS as gap,
  DEFAULT_TRADE_MAX_SPAN_SECONDS as span,
  makeWalletPairKey,
} from "@objekt-stats/stats";

export const fields =
  "ts,block,idx,token,'0x'||lower(hex(hash)) AS tx,'0x'||lower(hex(sent)) AS sender,'0x'||lower(hex(received)) AS recipient,card,source,ambiguous";

export function pendingAndHeld(rows, cutoff) {
  const pending = [],
    held = [],
    active = new Map();
  function finish(g) {
    if (g.last + gap >= cutoff) pending.push(...g.items);
    else if (g.items.some((l) => l.ambiguous)) held.push(...g.items);
  }
  let prev = -1;
  for (const l of rows) {
    if (!Number.isSafeInteger(l.ts) || l.ts < prev || l.ts > cutoff)
      throw Error("Invalid event order or cutoff");
    prev = l.ts;
    const key = makeWalletPairKey(
      l.source.split("-")[0],
      l.sender,
      l.recipient,
    ).pairKey;
    let g = active.get(key);
    if (g && (l.ts > g.last + gap || l.ts > g.first + span)) {
      finish(g);
      g = null;
    }
    if (!g) {
      g = { first: l.ts, items: [] };
      active.set(key, g);
    }
    g.items.push(l);
    g.last = l.ts;
  }
  for (const g of active.values()) finish(g);
  return { pending, held };
}
export function boundary(db) {
  const streams = db.prepare("SELECT * FROM src.streams").all();
  const base = streams.find((s) => s.chain === "base");
  assert.equal(base.last_block, 71790000);
  assert.equal(base.cutoff, 1797548375);
  const baseRows = db
    .prepare(
      `SELECT ${fields} FROM src.legs WHERE chain='base' AND eligible=1 ORDER BY block,idx`,
    )
    .iterate();
  const { pending, held: unknown } = pendingAndHeld(baseRows, base.cutoff);
  assert.equal(unknown.length, 0);
  assert.equal(pending.length, 798);
  // Only pairs with duplicated IDs can be held in the pinned Polygon fixture.
  const polygonRows = db
    .prepare(
      `WITH pairs AS MATERIALIZED (
   SELECT min(sent,received) a,max(sent,received) b FROM src.legs
   WHERE chain='polygon' AND eligible=1 AND ambiguous=1)
   SELECT ${fields} FROM src.legs WHERE chain='polygon' AND eligible=1 AND
     (min(sent,received),max(sent,received)) IN (SELECT a,b FROM pairs)
   ORDER BY block,idx`,
    )
    .iterate();
  const { held, pending: open } = pendingAndHeld(
    polygonRows,
    streams.find((s) => s.chain === "polygon").cutoff,
  );
  assert.equal(held.length, 660);
  assert.equal(open.length, 0);
  assert.equal(held.filter((l) => l.ambiguous).length, 24);
  return { base, pending, held };
}
