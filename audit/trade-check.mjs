// All queries return aggregates. Never print address-level membership.
import assert from "node:assert/strict";
import { inspect, verify, pinned } from "./legacy-sources.mjs";
const { membership, comparison, idx, web } = await verify(
  ["membership", "comparison", "idx", "web"],
  { membership: process.argv[2], comparison: process.argv[3] },
);
inspect({ m: membership, s: comparison, idx, web }, (db) => {
  const q = (sql) => db.prepare(sql).all();
  for (const schema of ["s", "m"]) {
    assert.equal(q("PRAGMA " + schema + ".quick_check")[0].quick_check, "ok");
    assert.deepEqual(q("PRAGMA " + schema + ".foreign_key_check"), []);
  }
  for (const row of q(
    "SELECT * FROM s.provenance UNION ALL SELECT * FROM m.sources",
  ))
    assert.equal(row.sha, pinned[row.name][1]);
  for (const t of ["compare", "sample_compare"]) {
    const checks = q("SELECT * FROM s." + t);
    console.table(checks);
    for (const r of checks)
      assert.equal(r.absent + r.conflicts + r.time_changes + r.excluded, 0);
  }
  const inventory = q("SELECT * FROM s.inventory");
  console.table(inventory);
  for (const r of inventory) {
    assert.equal(r.missing_in_old_range ?? 0, 0);
    assert.equal(r.unresolved, 0);
  }
  const totals =
    q(`SELECT pass,scope,count(*) keys,sum(n) memberships,sum(coalesce(expected,0)<>n) mismatched,
  sum(abs(legs_diff)) leg_gap,sum(abs(sessions_diff)) session_gap,sum(direct_diff) direct_gap
  FROM m.comparison GROUP BY 1,2 ORDER BY 1,2`);
  console.table(totals);
  for (const r of totals) {
    assert.equal(r.mismatched + r.leg_gap + r.session_gap, 0);
    if (r.pass === "archive") assert.equal(r.direct_gap, 0);
  }
  assert.equal(totals.length, 14);
  assert.equal(
    q(
      "SELECT sum(direct_diff) n FROM m.comparison WHERE scope='card' AND pass='sample'",
    )[0].n,
    6957,
  );
  console.table(
    q(`SELECT artist,expected IS NULL absent,count(*) cards,sum(direct_diff) additional
 FROM m.comparison WHERE pass='sample' AND scope='card' AND direct_diff<>0 GROUP BY 1,2`),
  );
  // Catalog timestamps can support a metadata gap, but reveal neither the
  // time of a token mapping nor the precise tokens missing in the web build.
  const mapped = q(`SELECT c.artist_id artist, count(*) n,
    sum(w.collection_slug IS NULL) absent_card, sum(c.fetched_at>'2026-11-23T16:44:21.747Z') later_card,
    sum(w.collection_slug IS NULL AND c.fetched_at>'2026-11-23T16:44:21.747Z') later_absent
    FROM s.sample t CROSS JOIN idx.collection_catalog c ON c.slug=t.slug
    LEFT JOIN web.collection_trade_stats w ON w.collection_slug=t.slug
    WHERE c.artist_id IN ('triples','artms') GROUP BY 1`);
  console.table(mapped);
  assert.equal(
    mapped.reduce((n, r) => n + r.later_absent, 0),
    1953,
  );
  const counts = q("SELECT * FROM m.runs").map((r) => JSON.parse(r.metrics));
  console.table(counts);
  for (const r of counts) {
    assert.equal(r.missing + r.wrongContract, 0);
    if (!["archive", "sample"].includes(r.pass)) {
      assert.equal(
        r.raw,
        inventory
          .filter((i) => i.source.startsWith(r.chain))
          .reduce((s, i) => s + i.n, 0),
      );
    }
  }
  const sets =
    q(`SELECT scope,sum(sample) sample,sum(archive) archive,sum(legacy) legacy,sum(base) base,
 sum(shared) shared,sum(combined) combined,sum(old_only) removed,sum(new_only) added,
 sum(short_only) sample_only,sum(combined-max(legacy,base)) floor_gap,
 sum(combined>max(legacy,base)) understated_keys FROM m.cardinality c
 JOIN m.buckets b ON b.id=c.bucket_id GROUP BY 1`);
  console.table(sets);
  for (const r of sets) {
    assert.equal(r.sample_only, 0);
    assert.equal(r.archive - r.removed + r.added, r.legacy);
    assert.equal(r.legacy + r.base - r.shared, r.combined);
  }
  const people = q(
    `with users as (select b.artist,m.actor,max(bits&1<>0) sample,max(bits&2<>0) archive,max(bits&4<>0) polygon,max(bits&8<>0) abstract,max(bits&12<>0) legacy,max(bits&16<>0) base,max(bits&28<>0) combined from m.membership m join m.buckets b on b.id=m.bucket_id where b.scope='card' group by 1,2),allusers as (select actor,max(sample) sample,max(archive) archive,max(polygon) polygon,max(abstract) abstract,max(legacy) legacy,max(base) base,max(combined) combined from users group by actor) select artist,sum(sample) sample,sum(archive) archive,sum(polygon) polygon,sum(abstract) abstract,sum(legacy) legacy,sum(base) base,sum(combined) combined,sum(legacy AND base) overlap from users group by 1 union all select 'both',sum(sample),sum(archive),sum(polygon),sum(abstract),sum(legacy),sum(base),sum(combined),sum(legacy AND base) from allusers`,
  );
  console.table(people);
  assert.equal(people.find((p) => p.artist === "both").combined, 147635);
  console.table(
    q(`SELECT artist,scope,sum(legacy) legacy,sum(base) base,sum(shared) shared,sum(combined) combined,
  sum(combined-max(legacy,base)) floor_gap FROM m.cardinality c JOIN m.buckets b ON b.id=c.bucket_id
  WHERE scope IN ('member','card','day') GROUP BY 1,2`),
  );
  console.table(
    q(`SELECT b.artist,c.pass,sum(legs) legs,sum(sessions) sessions,sum(direct) direct
  FROM m.counts c JOIN m.buckets b ON b.id=c.bucket_id WHERE scope='day' GROUP BY 1,2`),
  );
});
