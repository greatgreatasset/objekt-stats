// Private offline replay. Preserve every mint and Spin, including exclusions.
// Only event pointers into the exact sealed projection identify the raw logs.
import { closeSync, openSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { BASE_ADDRESSES } from "../packages/indexer/src/constants.ts";
import {
  BASE_SPIN_WINDOW_SECONDS,
  isSpinOutput,
} from "../packages/stats/src/fco.ts";
import { DEFAULT_SPIN_OUTCOME_WINDOW_SEC } from "../packages/stats/src/spins.ts";
import { digest, reject } from "./custody.mjs";

export const format = "objekt-stats/aggregation/1";
export const sources = ["polygon-triples", "polygon-artms", "abstract", "base"];
export const roles = [
  "spin",
  "first_observed",
  "polygon_pair_first",
  "polygon_pair_second",
  "opening_without_prior",
  "opening_with_prior",
  "repeated_mint",
  "ambiguous_order",
];

function stream(db, contracts) {
  const parts = [];
  for (const source of contracts) {
    const sid = sources.indexOf(source) + 1;
    for (const spin of [false, true])
      parts.push(`
      SELECT block_number,log_index,block_time,token_id,card_id,${sid},
        ${spin ? "'spin'" : "role"},tx_hash,${spin ? "sender" : "recipient"}
      FROM p.${spin ? "spin_inputs" : "issuance"} WHERE source='${source}'`);
  }
  const sql = parts.join(" UNION ALL ") + " ORDER BY 1,2";
  const stmt = db.prepare(sql);
  stmt.setReturnArrays(true);
  return stmt.iterate();
}

// A queue per artist and wallet, reset at each chain boundary. Entries
// expire even for wallets never seen again. Both windows run independently.
class Matcher {
  constructor(seconds) {
    this.seconds = seconds;
    this.byKey = new Map();
    this.timeline = [];
    this.head = 0;
  }
  expire(time) {
    while (
      this.head < this.timeline.length &&
      this.timeline[this.head].time < time - this.seconds
    ) {
      const { id, key } = this.timeline[this.head++];
      const list = this.byKey.get(key);
      if (list?.[0] === id) {
        list.shift();
        if (!list.length) this.byKey.delete(key);
      }
    }
    if (this.head > 8192) {
      this.timeline = this.timeline.slice(this.head);
      this.head = 0;
    }
  }
  send(key, id, time) {
    const list = this.byKey.get(key) ?? [];
    list.push(id);
    this.byKey.set(key, list);
    this.timeline.push({ id, key, time });
  }
  take(key) {
    const list = this.byKey.get(key);
    if (!list) return [null, 0];
    const n = list.length,
      id = list.shift();
    if (!list.length) this.byKey.delete(key);
    return [id, n];
  }
}

// The relayer can mint to multiple wallets per transaction. Count all
// mints before any filtering, even re-mints and out-of-scope artists.
export function walk(rows, cards, walletId, firstId, emit) {
  const short = new Matcher(BASE_SPIN_WINDOW_SECONDS),
    long = new Matcher(DEFAULT_SPIN_OUTCOME_WINDOW_SEC);
  let id = firstId,
    lastBlock = -1,
    lastLog = -1,
    lastTime = -1;
  const block = [];
  function flush() {
    if (!block.length) return;
    const transactions = new Map();
    for (const row of block) {
      const [, , , , , , role, hash, wallet] = row;
      let tx = transactions.get(hash);
      if (!tx) {
        tx = { id: id + 1, counts: new Map() };
        transactions.set(hash, tx);
      }
      row.push(++id, tx);
      if (role !== "spin")
        tx.counts.set(wallet, (tx.counts.get(wallet) ?? 0) + 1);
    }
    short.expire(lastTime);
    long.expire(lastTime);
    for (const [
      height,
      index,
      time,
      token,
      cardId,
      src,
      role,
      ,
      wallet,
      event,
      tx,
    ] of block) {
      const card = cards.get(cardId);
      const wid = walletId(wallet);
      const count = tx.counts.get(wallet) ?? 0;
      const code = roles.indexOf(role);
      if (code < 0 || (cardId != null && !card))
        throw Error("Unknown role or card");
      let a = null,
        b = null,
        an = 0,
        bn = 0;
      if (card?.artist === "triples" || card?.artist === "artms") {
        const key = wid * 2 + Number(card.artist === "artms");
        if (role === "spin") {
          short.send(key, event, time);
          long.send(key, event, time);
        } else if (
          role === "first_observed" &&
          wallet !== BASE_ADDRESSES.SPIN &&
          card.output &&
          count === 1
        ) {
          [a, an] = short.take(key);
          [b, bn] = long.take(key);
        }
      }
      emit(
        event,
        src,
        height,
        index,
        time,
        token,
        cardId,
        wid,
        code,
        tx.id,
        count,
        a,
        an,
        b,
        bn,
      );
    }
    block.length = 0;
  }
  for (const row of rows) {
    const [height, index, time] = row;
    if (
      height < lastBlock ||
      (height === lastBlock && index <= lastLog) ||
      time < lastTime ||
      (height === lastBlock && time !== lastTime)
    )
      throw Error("Inconsistent chain order");
    if (height !== lastBlock) flush();
    lastBlock = height;
    lastLog = index;
    lastTime = time;
    block.push(row);
  }
  flush();
  return id;
}

export async function pair(projection, out, progress = () => {}) {
  const uri = frozenSource(projection);
  const hash = await digest(projection);
  closeSync(openSync(out, "wx", 0o600));
  const db = new DatabaseSync(out);
  try {
    db.prepare("ATTACH DATABASE ? AS p").run(uri);
    db.exec(`PRAGMA page_size=16384; PRAGMA cache_size=-393216; PRAGMA p.cache_size=-1966080;
      PRAGMA p.mmap_size=2147418112; BEGIN`);
    const manifest = db.prepare("SELECT * FROM p.manifest").get();
    if (
      manifest?.format !== "objekt-stats/full-issuance/1" ||
      manifest.stage !== "sealed" ||
      !manifest.sealed_at
    )
      throw Error("Expected sealed issuance projection");
    reject(
      db,
      `SELECT 1 WHERE (SELECT count(*) FROM p.coverage)<>12
      OR EXISTS(SELECT 1 FROM p.coverage WHERE missing_blocks OR gaps<>'[]')
      OR (SELECT count(*) FROM p.stream_counts)<>4`,
      "Incomplete projection",
    );
    db.exec(`
      CREATE TABLE generation(format TEXT PRIMARY KEY,projection_sha256 TEXT,stage TEXT,
        status TEXT CHECK(status='incomplete'),primary_seconds INTEGER,alternate_seconds INTEGER) STRICT;
      CREATE TABLE sources(src INTEGER PRIMARY KEY,source TEXT UNIQUE,chain TEXT,contract TEXT,observed_end INTEGER) STRICT;
      CREATE TABLE roles(code INTEGER PRIMARY KEY,role TEXT UNIQUE) STRICT;
      CREATE TABLE cards AS SELECT * FROM p.cards;
      CREATE UNIQUE INDEX by_card ON cards(card_id);
      CREATE TABLE pair_review AS SELECT * FROM p.pair_review;
      CREATE UNIQUE INDEX by_pair ON pair_review(token_id);
      CREATE TABLE wallets(wallet_id INTEGER PRIMARY KEY,address TEXT NOT NULL UNIQUE) STRICT;
      CREATE TABLE events(
        id INTEGER PRIMARY KEY,src INTEGER,block_number INTEGER,log_index INTEGER,at INTEGER,
        token_id INTEGER,card_id INTEGER,wallet_id INTEGER,role INTEGER,tx_id INTEGER,wallet_mints INTEGER,
        input90 INTEGER,choices90 INTEGER,input240 INTEGER,choices240 INTEGER
      ) STRICT;
    `);
    db.prepare(
      "INSERT INTO generation VALUES(?,?,'building','incomplete',?,?)",
    ).run(
      format,
      hash,
      BASE_SPIN_WINDOW_SECONDS,
      DEFAULT_SPIN_OUTCOME_WINDOW_SEC,
    );
    const putRole = db.prepare("INSERT INTO roles VALUES(?,?)");
    roles.forEach((role, i) => putRole.run(i, role));
    const cards = new Map(
      db
        .prepare("SELECT * FROM cards")
        .all()
        .map((c) => [
          c.card_id,
          {
            artist: c.artist_id,
            output: isSpinOutput({
              objektClass: c.objekt_class,
              collectionNo: c.collection_no,
              onOffline: c.on_offline,
            }),
          },
        ]),
    );
    const wallets = new Map(),
      saveWallet = db.prepare("INSERT INTO wallets VALUES(?,?)");
    function walletId(w) {
      const prior = wallets.get(w);
      if (prior) return prior;
      const id = wallets.size + 1;
      wallets.set(w, id);
      saveWallet.run(id, w);
      return id;
    }
    walletId(BASE_ADDRESSES.SPIN);
    const save = db.prepare(
      "INSERT INTO events VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    );
    const counts = new Map();
    let total = 0;
    for (const contracts of [sources.slice(0, 2), ["abstract"], ["base"]]) {
      const ends = new Map();
      total = walk(stream(db, contracts), cards, walletId, total, (...row) => {
        const [id, src, , , time, , , , role] = row;
        save.run(...row);
        ends.set(src, time);
        const key = src * 10 + role;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        if (id % 5000000 === 0) progress({ events: id, wallets: wallets.size });
      });
      for (const name of contracts) {
        const src = sources.indexOf(name) + 1;
        db.prepare(
          "INSERT INTO sources SELECT ?,source,chain,contract,? FROM p.contracts WHERE source=?",
        ).run(src, ends.get(src) ?? null, name);
        const expected = db
          .prepare(
            `SELECT role,n FROM p.role_counts WHERE source=?
          UNION ALL SELECT 'spin',spins FROM p.stream_counts WHERE source=?`,
          )
          .all(name, name);
        for (const { role, n } of expected) {
          const key = src * 10 + roles.indexOf(role);
          if ((counts.get(key) ?? 0) !== n)
            throw Error("Lost or duplicated events for " + name + " " + role);
          counts.delete(key);
        }
      }
      progress({ contracts, total });
    }
    if (
      counts.size ||
      total !==
        db.prepare("SELECT sum(mints+spins) n FROM p.stream_counts").get().n
    )
      throw Error("Unexpected stream totals");
    db.exec(`
      CREATE UNIQUE INDEX once90 ON events(input90) WHERE input90 IS NOT NULL;
      CREATE UNIQUE INDEX once240 ON events(input240) WHERE input240 IS NOT NULL;
      CREATE TABLE stream_counts AS SELECT * FROM p.stream_counts;
      CREATE TABLE role_counts AS SELECT * FROM p.role_counts;
      CREATE VIEW spin_pairs AS
        SELECT i.id AS input_id,o.id AS output_id,i.src AS input_source,o.src AS output_source,
          i.token_id AS input_token,o.token_id AS output_token,i.wallet_id,c.artist_id,c.season AS input_season,
          d.season AS output_season,d.objekt_class AS output_class,o.at-i.at AS delay_seconds,o.choices90 AS candidates
        FROM events o JOIN events i ON i.id=o.input90 JOIN cards c ON c.card_id=i.card_id
          JOIN cards d ON d.card_id=o.card_id WHERE o.input90 IS NOT NULL;
    `);
    if (db.prepare("PRAGMA main.quick_check").get().quick_check !== "ok")
      throw Error("Pair integrity failure");
    db.exec("UPDATE generation SET stage='paired'; COMMIT");
    return { hash, total, wallets: wallets.size };
  } finally {
    db.close();
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.argv.length !== 4) throw Error("Pass PROJECTION NEW");
  console.log(await pair(...process.argv.slice(2), console.error));
}
