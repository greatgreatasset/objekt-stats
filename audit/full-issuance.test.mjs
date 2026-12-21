import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  openLedger,
  savePage,
  kinds,
} from "../packages/indexer/src/history-ledger.ts";
import { BASE_ADDRESSES } from "../packages/indexer/src/constants.ts";
import { digest, replay } from "./custody.mjs";
import { verifyProjection } from "./verify-projection.mjs";
import { checkPending, decodeUri } from "./pending-metadata.mjs";
import { build, seal, diagnostics } from "./full-issuance.mjs";
import { prepare, resolveQueue } from "./projection-metadata.mjs";

const zero = BASE_ADDRESSES.NULL,
  spin = BASE_ADDRESSES.SPIN;
const addr = "0x" + "f".repeat(40);
const hash = (n) => "0x" + n.toString(16).padStart(64, "0");

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "objekt-full-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = (name) => join(dir, name + ".sqlite");
  const [events, comparison, custody, review, legacy, base, out, queue] = [
    "events",
    "comparison",
    "custody",
    "review",
    "legacy",
    "base",
    "out",
    "queue",
  ].map(path);
  const db = openLedger(events);
  const c = new DatabaseSync(comparison);
  c.exec(`CREATE TABLE coverage(source,kind,first_block,last_block,pages,missing_blocks,gaps);
    CREATE TABLE findings(summary);
    INSERT INTO findings VALUES('{"abstractEnd":8000000,"baseEnd":68000000}');
    CREATE TABLE unresolved(token_id,source);
    INSERT INTO unresolved VALUES(3,'polygon-artms');`);
  function stream(source, start, end, time, rows) {
    const header = (height, at) => ({ height, hash: hash(height), time: at });
    savePage(
      db,
      source,
      kinds,
      {
        from_block: start,
        to_block: end,
        first: header(start, time),
        last: header(end, time + 1000),
        events: rows.map(([height, token, who = addr, from = zero], index) => ({
          block: header(
            height,
            time + Math.floor(((height - start) * 1000) / (end - start)),
          ),
          tx: hash(height),
          token,
          recipient: who,
          sender: from,
          index,
          kind: from === zero ? "mint" : "spin",
        })),
      },
      end,
    );
    for (const k of kinds)
      c.prepare("INSERT INTO coverage VALUES(?,?,?,?,1,0,'[]')").run(
        source,
        k,
        start,
        end,
      );
  }
  stream("polygon-triples", 29388703, 71000000, 1000, [
    [30000000, 1],
    [30000000, 2, spin],
  ]);
  stream("polygon-artms", 44048396, 71000000, 1000, [
    [45000000, 1],
    [45000000, 3],
  ]);
  stream("abstract", 6363806, 90339000, 3000, [
    [6900000, 1],
    [6900000, 4],
    [8100000, 5],
    [8500000, 4, spin, addr],
  ]);
  stream("base", 62393121, 71790000, 5000, [
    [67000000, 1],
    [67000000, 6],
    [67373256, 5],
    [67373256, 7],
    [69000000, 8],
    [69000000, 7, spin, addr],
  ]);
  db.close();
  c.close();
  await replay(events, comparison, custody);
  const r = new DatabaseSync(review);
  r.prepare("ATTACH DATABASE ? AS logs").run(events);
  r.exec(`CREATE TABLE pairs(token_id,first_source);
    INSERT INTO pairs VALUES(1,'polygon-triples');
    CREATE TABLE recipient_support(token_id);
    CREATE TABLE groups(token_id,cohort);
    INSERT INTO groups VALUES(6,'opening_without_prior'),(3,'pending_card'),(5,'compared_repeat');
    CREATE TABLE intersections(triples,artms,abstract,base,ids);
    INSERT INTO intersections VALUES(1,1,1,1,1),(1,0,0,0,1),(0,1,0,0,1),(0,0,1,0,1),(0,0,1,1,1),(0,0,0,1,3);
    CREATE TABLE anchors AS SELECT source,height,hash,time FROM logs.contracts JOIN logs.blocks USING(chain)
      WHERE height=71000000;
    CREATE TABLE evidence AS SELECT * FROM logs.transfers WHERE token_id IN (3,4,5,6);
    CREATE TABLE issuance AS SELECT source,block_number,log_index,token_id,
      CASE WHEN token_id=6 THEN 'opening_without_prior' WHEN source='base' THEN 'repeated_mint' ELSE 'first_observed' END AS role
      FROM evidence WHERE kind='mint';
    CREATE TABLE findings(summary);
    CREATE TABLE cards(token_id INTEGER PRIMARY KEY,artist_id,collection_id,member,season,objekt_class,collection_no,on_offline);
    INSERT INTO cards VALUES(6,'triples','New A 120Z','A','New','First','120Z','online');`);
  for (const file of [legacy, base]) {
    const catalog = new DatabaseSync(file);
    catalog.exec(`CREATE TABLE token_collections(token_id INTEGER PRIMARY KEY,col_id INTEGER);
      CREATE TABLE collection_catalog(col_id INTEGER PRIMARY KEY,artist_id,collection_id,raw_member,season,objekt_class,collection_no,on_offline);
      INSERT INTO collection_catalog VALUES(1,'triples','Old B 101Z','B','Old','First','101Z','online');`);
    catalog.exec(
      "INSERT INTO token_collections VALUES " +
        (file === base ? "(7,1),(1,1)" : "(1,1),(2,1),(4,1)"),
    );
    catalog.close();
  }
  const hashes = {};
  for (const [name, file] of Object.entries({
    logs: events,
    comparison,
    custody,
    legacy,
    base,
  }))
    hashes[name] = await digest(file);
  r.prepare("INSERT INTO findings VALUES(?)").run(
    JSON.stringify({ hashes, status: "incomplete" }),
  );
  r.close();
  return {
    path,
    events,
    comparison,
    custody,
    review,
    legacy,
    base,
    out,
    queue,
  };
}

test("projects every mint and Spin with prior roles and exact log evidence", async (t) => {
  const { events, custody, review, out, path } = await fixture(t);
  const run = (out) => build(events, custody, review, out);
  await run(out);
  const verified = await verifyProjection(out, events);
  assert.equal(
    verified.reduce((sum, r) => sum + r.n, 0),
    14,
  );
  assert.equal(
    verified.reduce((sum, r) => sum + r.direct_to_spin, 0),
    1,
  );
  const db = new DatabaseSync(out, { readOnly: true });
  try {
    db.prepare("ATTACH DATABASE ? AS logs").run(events);
    assert.equal(db.prepare("SELECT count(*) n FROM events").get().n, 14);
    assert.equal(db.prepare("SELECT count(*) n FROM mint_roles").get().n, 12);
    assert.equal(
      db.prepare("SELECT count(*) n FROM mint_roles WHERE token_id=1").get().n,
      4,
    );
    const cols =
      "source,block_number,log_index,kind,token_id,tx_hash,block_hash,block_time,sender,recipient";
    assert.deepEqual(
      db
        .prepare(
          `SELECT ${cols} FROM logs.transfers EXCEPT SELECT ${cols} FROM evidence`,
        )
        .all(),
      [],
    );
  } finally {
    db.close();
  }
  await assert.rejects(run(out), /EEXIST/);
  const corrupt = new DatabaseSync(out);
  corrupt.exec("UPDATE events SET tx_hash=zeroblob(32) WHERE is_spin");
  corrupt.close();
  await assert.rejects(
    verifyProjection(out, events),
    /Event evidence mismatch/,
  );
  const bad = new DatabaseSync(custody);
  bad.exec("UPDATE positions SET first_log=99");
  bad.close();
  await assert.rejects(run(path("bad")), /different generations/);
});

const resolved = (id) => ({
  kind: "ok",
  meta: {
    tokenId: id,
    artistId: "artms",
    rawMember: "C",
    season: "New",
    objektClass: "First",
    collectionNo: "109Z",
    onOffline: "online",
    collectionId: "New C 109Z",
  },
});

test("seals one complete observation set, preserving unresolved IDs and duplicate card provenance", async (t) => {
  const {
    events,
    comparison,
    custody,
    review,
    legacy,
    base,
    out,
    queue,
    path,
  } = await fixture(t);
  const rows = prepare(events, comparison, review, queue, legacy, base);
  assert.equal(
    rows.reduce((n, r) => n + r.n, 0),
    3,
  );
  const attempts = [];
  await resolveQueue(queue, {
    fetcher: async (id) => {
      attempts.push(id);
      if (id === 3) return { kind: "missing" };
      if (id === 8) return { kind: "retry", status: 503 };
      return resolved(id);
    },
  });
  assert.deepEqual(attempts.sort(), [3, 5, 8]);
  await resolveQueue(queue, {
    fetcher: async (id) => {
      assert.equal(id, 8);
      return resolved(id);
    },
  });
  await build(events, custody, review, out);
  assert.throws(() => diagnostics(out), /Unsealed/);
  await assert.rejects(seal(out, review, queue, legacy, legacy), /Wrong base/);
  const summary = await seal(out, review, queue, legacy, base);
  assert.equal(summary.status, "incomplete");
  assert.equal(summary.cards, 3);
  assert.equal(diagnostics(out)[0][0].stage, "sealed");
  const uri = "https://api.cosmo.fans/objekt/v1/token/3";
  const encoded =
    hash(32) +
    hash(uri.length).slice(2) +
    Buffer.from(uri).toString("hex").padEnd(128, "0");
  const block = {
    number: "0x" + (71000000).toString(16),
    timestamp: "0x7d0",
    hash: hash(71000000),
  };
  const rpc = async (calls) =>
    calls.length === 3
      ? ["0x89", block, block]
      : ["0x" + "0".repeat(24) + addr.slice(2), encoded];
  assert.throws(() => decodeUri(encoded.slice(0, -2)), /tokenURI/);
  const pending = await checkPending(
    out,
    review,
    path("pending"),
    rpc,
    async (url) => {
      assert.equal(url, "https://api.cosmo.fans/bff/v3/objekts/nft-metadata/3");
      return new Response(null, { status: 404 });
    },
  );
  assert.equal(pending[0].legacy_uri, 1);
  assert.equal(pending[0].same_owner, 1);
  await assert.rejects(
    checkPending(
      out,
      review,
      path("transport"),
      rpc,
      async () => new Response(null, { status: 503 }),
    ),
    /503/,
  );
  await assert.rejects(seal(out, review, queue, legacy, base), /unsealed/);
  await assert.rejects(
    resolveQueue(out, { fetcher: resolved }),
    /queue_format/,
  );
  assert.throws(
    () => prepare(events, comparison, review, queue, legacy, base),
    /EEXIST/,
  );
  const db = new DatabaseSync(out, { readOnly: true });
  try {
    const scalar = (sql) => Object.values(db.prepare(sql).get())[0];
    assert.equal(scalar("SELECT count(*) FROM issuance"), 12);
    assert.equal(scalar("SELECT sum(mints) FROM tail_counts"), 2);
    assert.equal(scalar("SELECT sum(resolved) FROM tail_counts"), 2);
    assert.equal(
      scalar("SELECT count(*) FROM issuance WHERE block_number=67000000"),
      2,
    );
    assert.equal(
      scalar("SELECT count(*) FROM issuance WHERE role='opening_with_prior'"),
      1,
    );
    assert.equal(
      scalar(
        "SELECT count(*) FROM issuance WHERE role='opening_without_prior'",
      ),
      1,
    );
    assert.equal(
      scalar("SELECT count(*) FROM issuance WHERE role='repeated_mint'"),
      2,
    );
    assert.equal(
      scalar("SELECT count(*) FROM issuance WHERE direct_to_spin"),
      1,
    );
    assert.equal(
      scalar(
        "SELECT count(*) FROM issuance WHERE metadata_status='unresolved'",
      ),
      1,
    );
    assert.equal(
      scalar("SELECT count(*) FROM issuance WHERE payment<>'unverified'"),
      0,
    );
    assert.equal(
      scalar("SELECT count(*) FROM spin_inputs WHERE input_season='Old'"),
      2,
    );
    assert.equal(
      scalar("SELECT seasonal_edition FROM issuance WHERE token_id=6"),
      3,
    );
    assert.equal(
      scalar("SELECT seasonal_edition FROM issuance WHERE token_id=8"),
      2,
    );
    assert.equal(
      scalar(
        "SELECT count(*) FROM token_cards WHERE from_base AND from_legacy",
      ),
      1,
    );
    assert.equal(scalar("SELECT token_id FROM unresolved"), 3);
    assert.equal(scalar("SELECT attempts FROM lookups WHERE token_id=8"), 2);
  } finally {
    db.close();
  }
  const changed = path("changed");
  const other = path("other");
  prepare(events, comparison, review, other, legacy, base);
  await assert.rejects(
    resolveQueue(other, { fetcher: () => resolved(12) }),
    /Invalid metadata/,
  );
  const breakQueue = new DatabaseSync(other);
  breakQueue.exec("UPDATE lookups SET source='abstract' WHERE token_id=8");
  breakQueue.close();
  await build(events, custody, review, changed);
  await assert.rejects(
    seal(changed, review, other, legacy, base),
    /source window/,
  );
  const missing = new DatabaseSync(other);
  missing.exec("UPDATE lookups SET source='base' WHERE token_id=8");
  missing.exec("DELETE FROM lookups WHERE token_id=5");
  missing.close();
  await assert.rejects(
    seal(changed, review, other, legacy, base),
    /unaccounted/,
  );
  await seal(changed, review, queue, legacy, base);
});
