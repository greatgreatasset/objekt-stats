// Isolated proof of reconstruction. Only the two pinned aggregate generations
// can be selected, and only an empty in-memory table can receive the sets.
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { pinned, verify } from "./legacy-sources.mjs";
import { passes } from "./trade-replay.mjs";

export function restore(db, pass) {
  if (pass !== "sample" && pass !== "archive")
    throw Error("Unknown generation");
  if (
    db
      .prepare("PRAGMA database_list")
      .all()
      .find((s) => s.name === "main").file !== ""
  )
    throw Error("Only an in-memory target is allowed");
  if (db.prepare("SELECT 1 FROM main.trade_participants LIMIT 1").get())
    throw Error("Nonempty target");
  const mismatch = db
    .prepare(
      `SELECT 1 FROM proof.comparison WHERE pass=? AND
    (coalesce(expected,0)<>n OR sessions_diff<>0 OR legs_diff<>0 OR (?='archive' AND direct_diff<>0)) LIMIT 1`,
    )
    .get(pass, pass);
  if (mismatch) throw Error("Different aggregate generation");
  const expected = db
    .prepare("SELECT sum(people) n FROM proof.expected WHERE pass=?")
    .get(pass).n;
  assert(expected > 0);
  db.exec("BEGIN");
  try {
    const insert =
      db.prepare(`INSERT INTO main.trade_participants(scope,bucket,wallet)
      SELECT b.scope,b.bucket,'0x'||lower(hex(a.address))
      FROM proof.membership m CROSS JOIN proof.buckets b CROSS JOIN proof.actors a
      WHERE m.bits & ? AND m.bucket_id=b.id AND m.actor=a.id`);
    const n = insert.run(passes[pass]).changes;
    assert.equal(n, expected);
    // Compare every nonempty group, including groups with no expected rows.
    const mismatch = db
      .prepare(
        `WITH actual AS (
      SELECT scope,bucket,count(*) n FROM main.trade_participants GROUP BY 1,2
    ) SELECT 1 FROM actual a LEFT JOIN proof.buckets b USING(scope,bucket)
      LEFT JOIN proof.expected e ON b.id=e.bucket_id AND e.pass=?
      WHERE e.people IS NOT a.n LIMIT 1`,
      )
      .get(pass);
    assert(!mismatch);
    db.exec("COMMIT");
    return n;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const files = await verify(["membership", "web", "published"]);
  for (const pass of ["sample", "archive"]) {
    const db = new DatabaseSync(":memory:");
    try {
      db.prepare("ATTACH DATABASE ? AS proof").run(
        frozenSource(files.membership),
      );
      db.exec(
        readFileSync(
          "packages/db/migrations/0025_secondary_recovery.sql",
          "utf8",
        ),
      );
      for (const r of db.prepare("SELECT * FROM proof.sources").all())
        assert.equal(r.sha, pinned[r.name][1]);
      const n = restore(db, pass);
      assert.throws(() => restore(db, pass), /Nonempty/);
      const { bytes } = db
        .prepare(
          "SELECT page_count*page_size bytes FROM pragma_page_count(),pragma_page_size()",
        )
        .get();
      console.log({ pass, n, bytes });
    } finally {
      db.close();
    }
  }
}
