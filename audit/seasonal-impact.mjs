// Separate replay sets. Do not add broader cutoff credits to the selected
// historical wallet balances. Report address counts only, never identities.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { events, meta, expected } from "./worker-handoff.mjs";
import { aggregate, aggregateHash, attach } from "./site-facts.mjs";
import { frozenReview } from "./seasonal-evidence.mjs";
const reviewed = await frozenReview();
const db = new DatabaseSync(":memory:");
try {
  await attach(db, "a", aggregate, aggregateHash);
  await attach(
    db,
    "h",
    "data/raw/shadow-seasonal-seed-2026-12-18-v1.sqlite",
    "b2b52412e97e8a301b79c04d82815b669352da1349b4f373b3040cbfa8a21d14",
  );
  db.exec(`CREATE TABLE receipt(block INTEGER,idx INTEGER,token INTEGER UNIQUE,artist TEXT,season TEXT,member TEXT,
   slug TEXT,recipient TEXT,reason TEXT,event TEXT, PRIMARY KEY(block,idx)) STRICT`);
  const add = db.prepare("INSERT INTO receipt VALUES(?,?,?,?,?,?,?,?,?,?)");
  for (const e of events) {
    if (e.kind !== "mint") continue;
    const m = meta.get(e.token_id),
      r = reviewed.get(m.slug);
    const reason =
      m.artistId === "idntt"
        ? "outside"
        : expected.get(e.token_id).input
          ? "spin"
          : m.basis === "seasonal" && !m.held
            ? "candidate"
            : (r?.provenance ?? "other");
    add.run(
      e.block_number,
      e.log_index,
      e.token_id,
      m.artistId,
      m.season,
      m.member_id ?? null,
      m.slug,
      e.recipient,
      reason,
      r?.event ?? null,
    );
  }
  const rows = (q) => db.prepare(q).all();
  db.exec(`CREATE VIEW scope AS SELECT *,member||'|'||season||'|'||recipient AS k
   FROM receipt WHERE reason IN ('candidate','physical_merch','shop_paid','pass_plus')`);
  const totals =
    rows(`SELECT reason,count(*) n,count(DISTINCT recipient) addresses,count(DISTINCT k) wallet_rows
   FROM scope GROUP BY reason ORDER BY reason`);
  assert.deepEqual(
    totals.map((t) => [t.reason, t.n]),
    [
      ["candidate", 1371],
      ["pass_plus", 2],
      ["physical_merch", 29],
      ["shop_paid", 366],
    ],
  );
  console.table(totals);
  console.table(
    rows(`SELECT artist,season,event,count(distinct slug) cards,count(*) n,count(DISTINCT recipient) addresses,
   count(DISTINCT k) wallet_rows FROM scope WHERE reason<>'candidate' GROUP BY 1,2,3 ORDER BY 1,2,3`),
  );
  console.table(
    rows(`WITH sets AS (
  SELECT 'all extras' comparison,* FROM scope WHERE reason<>'candidate'
  UNION ALL SELECT 'old cutoff',* FROM scope
  UNION ALL SELECT 'reviewed cutoff',* FROM scope WHERE reason<>'pass_plus'
  UNION ALL SELECT 'no Apollo',* FROM scope WHERE reason IN ('candidate','physical_merch')
 ) SELECT comparison,count(*) n,count(DISTINCT recipient) addresses,count(DISTINCT k) wallet_rows FROM sets GROUP BY 1`),
  );
  // Only member-choice candidates match the basis of this historical seed.
  console.table(
    rows(`WITH deltas AS (
  SELECT artist,season,member,recipient,count(*) n FROM scope WHERE reason='candidate' GROUP BY 1,2,3,4
 ) SELECT d.artist,d.season,sum(n) mints,count(*) rows,sum(coalesce(h.objects,0)>0) returning_rows,
   sum(coalesce(h.objects,0)=0) new_rows FROM deltas d
   LEFT JOIN a.wallets w ON w.address=d.recipient
   LEFT JOIN h.quantities h ON h.wallet_id=w.wallet_id AND h.member_id=d.member AND h.season=d.season GROUP BY 1,2`),
  );
} finally {
  db.close();
}
