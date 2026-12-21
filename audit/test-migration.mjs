// Local migration rehearsal for a 0016 D1 SQLite snapshot. The source is
// always read-only and the temporary copy can never be a deployment target.
import assert from "node:assert/strict";
import { backup, DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const filename = process.argv[2];
if (!filename) throw Error("Pass a migration 0016 SQLite snapshot");
const temp = mkdtempSync(join(tmpdir(), "objekt-migration-"));
const path = join(temp, "copy.sqlite");
const dir = new URL("../packages/db/migrations/", import.meta.url);
const summary = (db) =>
  db
    .prepare(
      `SELECT
  (SELECT count(*) FROM collections) AS cards,
  (SELECT sum(total_mints) FROM collections) AS supply,
  (SELECT count(*) FROM sale_rounds) AS releases,
  (SELECT sum(total_mints) FROM sale_rounds) AS releaseSupply,
  (SELECT count(*) FROM live_round_buyers) AS buyers,
  (SELECT count(*) FROM processed_live_spins) AS spins,
  (SELECT count(*) FROM processed_live_mints) AS markers`,
    )
    .get();
try {
  const source = new DatabaseSync(filename, { readOnly: true });
  try {
    assert.match(
      source
        .prepare("SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1")
        .get().name,
      /^0016_/,
    );
    await backup(source, path);
  } finally {
    source.close();
  }
  const db = new DatabaseSync(path);
  try {
    const before = summary(db);
    const files = readdirSync(dir)
      .filter((x) => /^00(1[7-9]|2[0-4])_.*\.sql$/.test(x))
      .sort();
    assert.equal(files.length, 8);
    for (const name of files) db.exec(readFileSync(new URL(name, dir), "utf8"));
    assert.equal(db.prepare("PRAGMA quick_check").get().quick_check, "ok");
    assert.deepEqual(summary(db), before);
    const sql = readFileSync(
      new URL("live-reconcile.sql", import.meta.url),
      "utf8",
    );
    db.exec(sql);
    for (const check of sql
      .split("-- Each remaining query")[1]
      .split("\n")
      .slice(1)
      .join("\n")
      .split(";")
      .filter((s) => s.trim())) {
      assert.deepEqual(db.prepare(check).all(), [], check);
    }
    console.log({ migrations: files, unchanged: before, quickCheck: "ok" });
  } finally {
    db.close();
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
