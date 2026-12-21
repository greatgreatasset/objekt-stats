// Offline oracle for a bounded Base replay. Only count work that has closed
// at the captured header. Use the chronological stream, not the Worker's
// oldest-session SQL or the age of the oldest open transfer.
import assert from "node:assert/strict";
import {
  DEFAULT_TRADE_MAX_GAP_SECONDS as gap,
  DEFAULT_TRADE_MAX_SPAN_SECONDS as span,
  makeWalletPairKey,
} from "@objekt-stats/stats";
import { key } from "./trade-extension.mjs";

export function sessionsFor(rows) {
  const active = new Map(),
    seen = new Set(),
    sessions = [];
  let prev;
  for (const l of rows) {
    assert(!seen.has(key(l)), "Duplicate transfer");
    seen.add(key(l));
    if (prev)
      assert(
        l.ts >= prev.ts &&
          (l.block > prev.block ||
            (l.block === prev.block && l.ts === prev.ts && l.idx > prev.idx)),
        "Invalid chain order",
      );
    prev = l;
    const pair = makeWalletPairKey("base", l.sender, l.recipient).pairKey;
    let s = active.get(pair);
    if (!s || l.ts > s.deadline || l.ts > s.first + span) {
      s = { first: l.ts, legs: [] };
      active.set(pair, s);
      sessions.push(s);
    }
    s.deadline = l.ts + gap;
    s.legs.push(l);
  }
  return sessions;
}

// All observations fit inside the 24h retention window. Count a token only
// once even if it has several transfers. A resolved leg can still be waiting
// for the rest of its session, or for an earlier session on the same pair.
export function backlog(sessions, header, statuses, ready) {
  const due = new Set(),
    missing = new Set();
  let captured = 0,
    active = 0,
    closed = 0,
    waiting = 0,
    groups = 0,
    age = 0;
  for (const s of sessions) {
    let n = 0,
      open = 0;
    for (const l of s.legs) {
      if (l.block > header.height) break;
      assert(l.ts <= header.time, "Transfer ahead of header");
      n++;
      const status = statuses.get(key(l));
      if (status === "open") open++;
      else {
        assert(status === "expired" || status === "traded", "Missing transfer");
        assert(ready.has(l.token), "Settled without evidence");
      }
    }
    if (!n) continue;
    captured += n;
    assert(!open || open === n, "Split settlement");
    if (s.deadline >= header.time) {
      assert.equal(open, n, "Early settlement");
      active += n;
      continue;
    }
    assert.equal(n, s.legs.length, "Incomplete closed session");
    closed += n;
    if (open) {
      groups++;
      waiting += n;
      age = Math.max(age, header.time - s.deadline);
    }
    for (const l of s.legs) {
      due.add(l.token);
      if (!ready.has(l.token)) missing.add(l.token);
    }
  }
  assert.equal(statuses.size, captured, "Unexpected transfer");
  for (const id of ready) assert(due.has(id), "Unexpected evidence");
  return {
    captured,
    active,
    closed,
    waiting,
    groups,
    age,
    distinct: due.size,
    missing: missing.size,
  };
}

export async function observe(db, sessions, header, prior) {
  const statuses = new Map(
    (
      await db
        .prepare(
          "SELECT tx_hash,log_index,status FROM pending_p2p_transfers WHERE chain='base'",
        )
        .raw()
    ).map(([tx, idx, status]) => [tx + ":" + idx, status]),
  );
  const ready = new Set();
  let attempts = 0;
  for (const [id, ok, count] of await db
    .prepare(
      "SELECT token_id,metadata IS NOT NULL,attempts FROM trade_token_evidence",
    )
    .raw()) {
    if (ok) ready.add(id);
    attempts += count;
  }
  const r = backlog(sessions, header, statuses, ready);
  const lookups = attempts - (prior?.attempts ?? 0);
  assert(
    lookups >= 0 && lookups <= 25,
    "Trade lookup budget or evidence changed",
  );
  const incoming = r.distinct - (prior?.distinct ?? 0);
  const settled =
    r.closed - r.waiting - ((prior?.closed ?? 0) - (prior?.waiting ?? 0));
  assert(incoming >= 0 && settled >= 0, "Regressed settlement");
  // Lower bound with immediate success, no page contention and every slot
  // available for closed sessions. Idle capacity cannot move between calls.
  const minimumMissing = Math.max(
    0,
    (prior?.minimumMissing ?? 0) + incoming - 25,
  );
  assert(r.missing >= minimumMissing, "Exceeded ideal service");
  return { ...r, incoming, settled, attempts, lookups, minimumMissing };
}
