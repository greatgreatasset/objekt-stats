// Offline only. Rehydrate a new snapshot in one transaction, removing the
// compact representations only from that copy so the live readers still work.
import { DatabaseSync, backup } from "node:sqlite";
import { openSync, closeSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { archiveDigest } from "../apps/web/src/lib/server/ignored-archive.ts";
import {
  mintFields,
  spinFields,
} from "../apps/web/src/lib/server/tracked-archive.ts";

function expect(ok, message) {
  if (!ok) throw Error(message);
}
function columns(fields) {
  return fields.replace(/\b[es]\./g, "");
}
function arrayQuery(db, sql) {
  const query = db.prepare(sql);
  query.setReturnArrays(true);
  return (...args) => query.get(...args);
}
function equal(actual, expected) {
  expect(
    JSON.stringify(actual) === JSON.stringify(expected),
    "Archive differs from stored row",
  );
}

export async function restoreTrackedRows(db, readObject, expectedHead) {
  const insertMint =
    db.prepare(`INSERT INTO live_mint_events(${columns(mintFields.split(",p.")[0])},status)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'published')`);
  const insertMarker = db.prepare(
    "INSERT INTO processed_live_mints(token_id,synced_at) VALUES(?,?)",
  );
  const insertSpin =
    db.prepare(`INSERT INTO processed_live_spins(${columns(spinFields)})
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insertBuyer =
    db.prepare(`INSERT INTO live_round_buyers(round_slug,member_id,wallet,mint_count,last_mint_at)
    VALUES(?,?,?,?,?) ON CONFLICT(round_slug,member_id,wallet) DO UPDATE SET
    mint_count=mint_count+excluded.mint_count,last_mint_at=MAX(last_mint_at,excluded.last_mint_at)`);
  const mint = arrayQuery(
    db,
    `SELECT ${mintFields} FROM live_mint_events e
    JOIN processed_live_mints p USING(token_id) WHERE e.token_id=? AND e.status='published'
    AND e.last_error IS NULL AND e.retry_at=0`,
  );
  const spin = arrayQuery(
    db,
    `SELECT ${spinFields} FROM processed_live_spins s WHERE tx_hash=? AND log_index=?`,
  );
  const buyer = arrayQuery(
    db,
    `SELECT mint_count,last_mint_at FROM live_round_buyers WHERE round_slug=? AND member_id=? AND wallet=?`,
  );
  const compactMint = arrayQuery(
    db,
    `SELECT a.batch_id,k.slug,w.wallet,a.mint_date,a.spin_reward,a.spin_input_season
    FROM archived_mints a JOIN archive_cards k ON k.id=a.card_id JOIN archive_wallets w ON w.id=a.wallet_id WHERE a.token_id=?`,
  );
  const compactSpin = arrayQuery(
    db,
    "SELECT batch_id FROM archived_spins WHERE tx_hash=unhex(substr(?,3)) AND log_index=?",
  );
  const compactBuyer = arrayQuery(
    db,
    `SELECT mint_count FROM archived_buyers WHERE
    group_id=(SELECT id FROM archive_groups WHERE round_slug=? AND member_id=?)
    AND wallet_id=(SELECT id FROM archive_wallets WHERE wallet=?) AND batch_id=?`,
  );

  db.exec("BEGIN IMMEDIATE");
  try {
    const count = { receipts: 0, mints: 0, spins: 0, buyers: 0 };
    let previous = null;
    // Never depend on a bucket listing or accept uncommitted objects.
    for (const r of db
      .prepare("SELECT * FROM archive_batches ORDER BY id")
      .iterate()) {
      expect(
        /^[a-f0-9]{64}$/.test(r.digest) && r.id === ++count.receipts,
        "Invalid archive receipt sequence",
      );
      const data = await readObject(r.digest + ".json");
      expect(
        typeof data === "string" &&
          Buffer.byteLength(data) === r.bytes &&
          (await archiveDigest(data)) === r.digest,
        "Archive checksum mismatch",
      );
      const page = JSON.parse(data);
      expect(
        page.version === 1 &&
          page.chain === "base" &&
          page.previous === previous,
        "Broken archive chain",
      );
      previous = r.digest;
      for (const [kind, width] of [
        ["mints", 13],
        ["spins", 18],
        ["buyers", 5],
      ]) {
        expect(
          Array.isArray(page[kind]) &&
            page[kind].length === r[kind] &&
            page[kind].every(
              (row) => Array.isArray(row) && row.length === width,
            ),
          "Archive layout or count mismatch",
        );
        count[kind] += r[kind];
      }
      for (const row of page.mints) {
        equal(compactMint(row[0]), [
          r.id,
          row[8],
          row[5],
          row[4].slice(0, 10),
          row[9],
          row[11],
        ]);
        insertMint.run(...row.slice(0, 12));
        insertMarker.run(row[0], row[12]);
        equal(mint(row[0]), row);
      }
      for (const row of page.spins) {
        equal(compactSpin(row[0], row[1]), [r.id]);
        insertSpin.run(...row);
        equal(spin(row[0], row[1]), row);
      }
      for (const row of page.buyers) {
        const key = row.slice(0, 3);
        equal(compactBuyer(...key, r.id), [row[3]]);
        const [qty, last] = buyer(...key) ?? [0, ""];
        insertBuyer.run(...row);
        equal(buyer(...key), [qty + row[3], last > row[4] ? last : row[4]]);
      }
    }
    if (expectedHead !== undefined)
      expect(previous === expectedHead, "Unexpected archive head");
    for (const kind of ["mints", "spins", "buyers"]) {
      expect(
        db.prepare("SELECT count(*) AS n FROM archived_" + kind).get().n ===
          count[kind],
        "Unexpected compact records",
      );
    }
    db.exec(`DELETE FROM archived_mints; DELETE FROM archived_spins; DELETE FROM archived_buyers;
             DELETE FROM archive_batches;`);
    expect(
      db.prepare("PRAGMA quick_check").get().quick_check === "ok",
      "SQLite quick check failed",
    );
    db.exec("COMMIT");
    return { ...count, head: previous };
  } catch (err) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw err;
  }
}

export async function recoverTracked(source, directory, output, expectedHead) {
  const snapshot = new DatabaseSync(source, { readOnly: true });
  try {
    closeSync(openSync(output, "wx", 0o600));
    await backup(snapshot, output);
  } finally {
    snapshot.close();
  }
  const db = new DatabaseSync(output);
  try {
    return await restoreTrackedRows(
      db,
      (file) => readFileSync(resolve(directory, file), "utf8"),
      expectedHead,
    );
  } finally {
    db.close();
  }
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const [source, directory, output, head] = process.argv.slice(2);
  if (!source || !directory || !output || !head)
    throw Error(
      "Expected snapshot.sqlite, object directory, new output.sqlite and recorded archive head digest",
    );
  console.log(await recoverTracked(source, directory, output, head));
}
