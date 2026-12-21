// Compare the built Worker to a separate whole-history calculation. Retain
// only aggregate counts and digests in the report, never individual wallets.
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { inspect } from "./legacy-sources.mjs";
import assert from "node:assert/strict";
import { catalog, population, replayTransfers } from "./trade-replay.mjs";
import { inserts, tables } from "./trade-proof.mjs";

const signature = (scope, bucket) => scope + "|" + bucket;
const digest = (wallets) =>
  createHash("sha256").update(wallets.join("")).digest("hex");
const keyByTable = {
  collection_trade_stats: ["collection_slug"],
  member_trade_stats: ["member_id"],
  daily_trade_stats: ["artist_id", "trade_date"],
  recent_trades: ["trade_id", "artist_id"],
};
const rowKey = (table, r) => keyByTable[table].map((k) => r[k]).join("|");

export function expectedMembers(f, x) {
  return inspect({ proof: f.membership, seed: f.tradeSeed }, (db) => {
    const members = db.prepare("SELECT * FROM seed.members").all();
    const cards = catalog(
      [...x.cards.values()].map((c) => ({
        ...c,
        card_id: c.col_id,
        member: c.raw_member,
      })),
      members,
    );
    const pop = population();
    const input = x.all.map((l) => [
      l.ts,
      l.block,
      l.idx,
      l.token,
      l.tx,
      l.sender,
      l.recipient,
      l.card,
      l.source,
      l.ambiguous,
    ]);
    const stats = replayTransfers(
      pop,
      "base",
      "base",
      input,
      cards,
      x.last.time,
    );
    assert.equal(stats.open, x.pending.length);
    assert.equal(stats.held, 0);
    const added = new Map(),
      expected = new Map();
    for (const [address, id] of pop.actors) added.set(id, address);
    const read =
      db.prepare(`SELECT '0x'||lower(hex(a.address)) wallet FROM proof.membership m CROSS JOIN proof.actors a
    WHERE m.bucket_id=? AND (m.bits&28)<>0 AND m.actor=a.id`);
    const save = (sig, wallets) => {
      const all = [...new Set(wallets)].sort();
      if (all.length) expected.set(sig, { n: all.length, digest: digest(all) });
    };
    let before = 0,
      newKeys = 0,
      shared = 0;
    for (const b of db
      .prepare("SELECT * FROM proof.buckets ORDER BY id")
      .iterate()) {
      const old = read.all(b.id).map((r) => r.wallet);
      const sig = signature(b.scope, b.bucket);
      const changed = pop.buckets.get(sig);
      before += old.length;
      if (changed) {
        const known = new Set(old);
        for (const id of changed.people.keys()) {
          const a = added.get(id);
          if (known.has(a)) shared++;
          old.push(a);
        }
        pop.buckets.delete(sig);
      }
      save(sig, old);
    }
    for (const [sig, b] of pop.buckets) {
      if (b.people.size) newKeys++;
      save(
        sig,
        [...b.people.keys()].map((id) => added.get(id)),
      );
    }
    const after = [...expected.values()].reduce((s, r) => s + r.n, 0);
    assert.equal(before, 7435218);
    return {
      expected,
      summary: { before, after, added: after - before, shared, newKeys, stats },
    };
  });
}

export function verifyMembers(db, model) {
  const left = new Map(model.expected);
  const hash = createHash("sha256");
  // Ordering by the participant PK keeps each bucket contiguous. Wallets
  // are fixed-width lower-case EVM addresses from the immutable evidence.
  let total = 0;
  for (const row of db
    .prepare(
      `SELECT scope,bucket,count(*) n,group_concat(wallet,'' ORDER BY wallet) data
   FROM trade_participants GROUP BY scope,bucket ORDER BY scope,bucket`,
    )
    .iterate()) {
    const key = signature(row.scope, row.bucket),
      r = left.get(key);
    assert(r, "Unexpected participant bucket " + key);
    assert.equal(row.n, r.n, key);
    assert.equal(row.data.length, row.n * 42);
    const actual = createHash("sha256").update(row.data).digest("hex");
    assert.equal(actual, r.digest, "Wallet set changed for " + key);
    hash.update(JSON.stringify([key, row.n, actual]));
    left.delete(key);
    total += row.n;
  }
  assert.equal(left.size, 0, "Missing participant keys");
  assert.equal(total, model.summary.after);
  return hash.digest("hex");
}

function legSummary(raw) {
  return JSON.parse(raw)
    .map(({ slug, collectionId, artistId, memberId, count }) => [
      slug,
      collectionId,
      artistId,
      memberId,
      count,
    ])
    .sort((a, b) => a[0].localeCompare(b[0]));
}
export function verifyAggregates(db, sqlFile, seed) {
  const control = new DatabaseSync(":memory:");
  const report = {};
  try {
    for (const t of tables) {
      const cols = db
        .prepare("PRAGMA table_info(" + t + ")")
        .all()
        .map((c) => c.name + " " + c.type);
      control.exec("CREATE TABLE " + t + "(" + cols.join(",") + ")");
    }
    inserts(control, sqlFile);
    const prior = inspect(
      { seed },
      (store) =>
        new Map(
          store
            .prepare("SELECT * FROM seed.recent_trades")
            .all()
            .map((r) => [rowKey("recent_trades", r), JSON.stringify(r)]),
        ),
    );
    for (const t of tables) {
      const map = new Map(
        control
          .prepare("SELECT * FROM " + t)
          .all()
          .map((r) => [rowKey(t, r), r]),
      );
      const rows = {
        reference: map.size,
        missing: 0,
        extra: 0,
        diffs: {},
        maximum: {},
      };
      for (const current of db.prepare("SELECT * FROM " + t).iterate()) {
        const key = rowKey(t, current),
          r = map.get(key);
        if (!r) {
          if (
            t === "recent_trades" &&
            prior.get(key) !== JSON.stringify(current)
          )
            throw Error("Unexplained recent feed entry");
          rows.extra++;
          continue;
        }
        map.delete(key);
        for (const c of Object.keys(r)) {
          if (["updated_at", "front_image_url", "background_color"].includes(c))
            continue;
          if (c === "side_a_summary" || c === "side_b_summary") {
            if (
              JSON.stringify(legSummary(current[c])) !==
              JSON.stringify(legSummary(r[c]))
            )
              rows.diffs[c] = (rows.diffs[c] ?? 0) + 1;
            continue;
          }
          // The historical control publishes rates to four decimals.
          const rate = c === "avg_exchange_rate" || c === "same_class_avg_rate";
          const observed = rate
            ? Math.round(current[c] * 10000) / 10000
            : current[c];
          if (observed !== r[c]) {
            rows.diffs[c] = (rows.diffs[c] ?? 0) + 1;
            if (typeof r[c] === "number" && typeof current[c] === "number")
              rows.maximum[c] = Math.max(
                rows.maximum[c] ?? 0,
                Math.abs(observed - r[c]),
              );
          }
        }
      }
      rows.missing = map.size;
      report[t] = rows;
    }
  } finally {
    control.close();
  }
  return report;
}
