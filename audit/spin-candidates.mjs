// Offline only. The production wallet tables and the November exporter are
// never opened for writes. Keep token-level evidence in a fresh private file.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { COSMO_SPIN_ADDRESS } from "@objekt-stats/stats";
import { verify, inspect, pinned } from "./legacy-sources.mjs";
import { digest } from "./custody.mjs";
import { parseRun, checkPages, lookupPlan } from "./spin-log.mjs";
import { reconstruct } from "./artms-spin-evidence.mjs";
import {
  pairWindow,
  compare,
  summarize,
  eventKey,
} from "./artms-spin-model.mjs";
import {
  assignments,
  custody,
  sequence,
  stability,
  lookupRoles,
} from "./spin-candidate-model.mjs";

const out = process.argv[2];
if (
  !/^data\/raw\/spin-candidates-[a-zA-Z0-9-]+\.json$/.test(out) ||
  existsSync(out)
)
  throw Error("Pass a fresh private data/raw/spin-candidates-*.json");
const files = await verify([
  "spinLog",
  "spinReview",
  "spinExport",
  "logs",
  "projection",
  "idx",
  "spinLookup",
  "spinBase",
  "spinCatalog",
  "spinCustody",
  "spinAggregate",
  "web",
  "trades",
]);
const previous = JSON.parse(readFileSync(files.spinReview));
const run = parseRun(readFileSync(files.spinLog, "utf8"));
const apollo = JSON.parse(readFileSync(files.spinCatalog));
const f = reconstruct(files, run);
checkPages(run, f.spins, f.mints);
assert.deepEqual(f.proof, previous.proof);
const pairs = pairWindow(f.spins, f.mints);
const plan = lookupPlan(pairs, f.cards);
assert.deepEqual(plan.counts, run.cache);
// An independent enumeration of the fallback list: no member filters.
// Hold the observed event order and identities of all other cards fixed.
const roles = lookupRoles(pairs, f.cards, plan.uncached);
const artms = pairs.filter(
  (r) => f.cards.get(r.spin.tokenId).artist === "artms",
);
const trials = roles.filter((r) => r.role === "output" && r.artist === "artms");
const fits = trials.filter(({ token }) => {
  const r = summarize(artms, f.cards, "artms", token);
  return (
    compare(r, f.expected.artms).match && r.wallets === f.proof.artms.wallets
  );
});
const targets = previous.singleMissingMapping.fits;
assert.equal(targets.length, 2);
assert.deepEqual(
  fits.map((r) => r.token),
  targets.map((r) => r.outputToken),
);
const iso = (sec) => new Date(sec * 1000).toISOString();
const report = {
  format: "objekt-stats/spin-candidates/2",
  withheld: true,
  sources: Object.fromEntries(Object.keys(files).map((k) => [k, pinned[k][1]])),
  proof: f.proof.artms,
  fallback: {
    inputs: roles.filter((r) => r.role === "input").length,
    outputs: roles.filter((r) => r.role === "output").length,
    unobserved: roles.filter((r) => r.role === "unobserved").length,
    artmsOutputsTested: trials.length,
    matches: fits.length,
  },
  candidates: [],
};

// Inspect separate stores directly. Later custody and the sealed aggregate
// share the same underlying events and cannot attest to an HTTP response.
inspect(
  {
    raw: files.logs,
    p: files.projection,
    c: files.spinCustody,
    a: files.spinAggregate,
    idx: files.idx,
    t: files.trades,
    w: files.web,
    q: files.spinLookup,
  },
  (db) => {
    assert.equal(
      db.prepare("SELECT events FROM c.inputs").get().events,
      pinned.logs[1],
    );
    const generation = db.prepare("SELECT * FROM a.generation").get();
    assert.deepEqual(
      [
        generation.stage,
        generation.projection_sha256,
        generation.primary_seconds,
        generation.alternate_seconds,
      ],
      ["sealed", pinned.projection[1], 90, 240],
    );
    const src = db
      .prepare("SELECT src FROM a.sources WHERE source='abstract'")
      .get().src;
    const scope = db
      .prepare(
        "SELECT last_indexed_block,last_indexed_timestamp,updated_at FROM w.sync_state WHERE chain='abstract'",
      )
      .get();
    assert.equal(
      scope.last_indexed_block,
      db
        .prepare(
          "SELECT max(block_number) n FROM idx.raw_mints WHERE chain='abstract'",
        )
        .get().n,
    );
    report.snapshot = {
      through: scope.last_indexed_block,
      stamp: scope.last_indexed_timestamp,
      written: scope.updated_at,
      tradeThrough: db
        .prepare(
          "SELECT max(to_block) n FROM t.synced_ranges WHERE chain='abstract' AND kind='transfers'",
        )
        .get().n,
    };
    const clock = db.prepare(
      "SELECT time FROM raw.blocks WHERE chain=? AND height=?",
    );
    const lookup = db.prepare(
      "SELECT status,checked_at,http_status,attempts FROM q.lookups WHERE token_id=?",
    );
    const holders = db.prepare(
      "SELECT * FROM c.positions WHERE source=? AND token_id=?",
    );
    const history =
      db.prepare(`SELECT source,block_number blockNumber,log_index logIndex,token_id tokenId,
    tx_hash txHash,kind,sender,recipient FROM raw.events INDEXED BY events_token
    WHERE token_id=? ORDER BY source,block_number,log_index`);
    const stored = db.prepare("SELECT * FROM a.events WHERE id=?");
    const lastId = db.prepare("SELECT max(id) n FROM a.events").get().n;
    // The sealed stream is appended in chain and block order. Bound reads by
    // its integer key instead of adding an index to the historical database.
    function startAt(field, n) {
      let lo = 1,
        hi = lastId + 1;
      while (lo < hi) {
        const m = Math.floor((lo + hi) / 2),
          e = stored.get(m);
        if (e.src < src || (e.src === src && e[field] < n)) lo = m + 1;
        else hi = m;
      }
      return lo;
    }
    const walletIds = new Set();
    const findWallet = db.prepare(
      "SELECT wallet_id FROM a.wallets WHERE address=?",
    );
    function crossCheck(event, wid) {
      const lo = startAt("block_number", event.blockNumber);
      const hi = startAt("block_number", event.blockNumber + 1);
      const e = db
        .prepare("SELECT * FROM a.events WHERE id>=? AND id<? AND log_index=?")
        .get(lo, hi, event.logIndex);
      assert.deepEqual(
        [e.src, e.block_number, e.token_id, e.wallet_id, e.at],
        [
          src,
          event.blockNumber,
          event.tokenId,
          wid,
          Date.parse(event.timestampIso) / 1000,
        ],
      );
      if (event.spinner) {
        assert.equal(e.role, 0);
        return {};
      }
      assert.equal(e.role, 1);
      assert.equal(e.wallet_mints, 1);
      const links = {};
      for (const sec of [90, 240]) {
        const input = stored.get(e["input" + sec]);
        assert(
          input &&
            input.role === 0 &&
            input.wallet_id === wid &&
            input.src === src,
        );
        assert(input.id < e.id && e.at - input.at <= sec && e.at >= input.at);
        links[sec] = {
          input: input.token_id,
          delay: e.at - input.at,
          choices: e["choices" + sec],
        };
      }
      return links;
    }

    function trace(event) {
      const paths = Map.groupBy(history.all(event.tokenId), (r) => r.source);
      const abstract = paths.get("abstract");
      assert(
        abstract.some(
          (l) =>
            l.blockNumber === event.blockNumber &&
            l.logIndex === event.logIndex &&
            l.txHash === event.txHash,
        ),
      );
      const result = [];
      for (const [source, rows] of paths) {
        const owner = custody(rows, source, COSMO_SPIN_ADDRESS);
        const state = holders.get(source, event.tokenId);
        assert.deepEqual(
          [
            state.breaks,
            state.valid,
            state.events,
            state.mints,
            state.first_recipient,
            state.holder,
          ],
          [0, 1, rows.length, 1, rows[0].recipient, owner],
        );
        for (const r of rows)
          result.push({
            source,
            kind: r.kind,
            block: r.blockNumber,
            index: r.logIndex,
            at: iso(clock.get(source, r.blockNumber).time),
          });
      }
      return result;
    }

    for (const target of targets) {
      const token = target.outputToken;
      const mint = f.mints.find((m) => m.tokenId === token);
      const walletId = findWallet.get(mint.recipient).wallet_id;
      walletIds.add(walletId);
      const local = sequence(f, mint),
        note = f.expected.artms.feed;
      const input = local.find(
        (e) => e.spinner && e.blockNumber === target.inputBlock,
      );
      assert(input && f.cards.get(input.tokenId).name === target.input);
      assert.equal(f.cards.get(token).name, target.output);
      const events = local.map((e) => {
        const saved = note.find((r) => r[0] === eventKey(e));
        return {
          kind: e.spinner ? "spin" : "mint",
          token: e.tokenId,
          card: f.cards.get(e.tokenId).name,
          offset:
            (Date.parse(e.timestampIso) - Date.parse(input.timestampIso)) /
            1000,
          savedOutcome: saved?.[13] ?? null,
          links: crossCheck(e, walletId),
          path: trace(e),
        };
      });
      const short = assignments(local, 90),
        long = assignments(local, 240);
      const unrestricted = assignments(local, 240, false);
      const publishedBlanks = events
        .filter((e) => e.savedOutcome === "blank")
        .map((e) => e.token);
      const orderedWithBlanks = long.filter((path) =>
        publishedBlanks.every((id) => path.unpaired.includes(id)),
      );
      assert.equal(orderedWithBlanks.length, 1);
      const outputs = events.filter((e) => e.kind === "mint");
      assert.deepEqual(
        orderedWithBlanks[0].inputs,
        outputs.map((e) => e.links[240].input),
      );
      assert.equal(short.length, 1);
      assert.deepEqual(
        short[0].inputs,
        outputs.map((e) => e.links[90].input),
      );
      assert.equal(
        outputs.find((e) => e.token === token).links[240].input,
        input.tokenId,
      );
      const card = f.cards.get(token);
      const slug = [card.season, card.member, card.number]
        .join("-")
        .toLowerCase();
      const snapshot = apollo[slug]?.col;
      assert.equal(
        snapshot?.dropKey,
        "artms|" + card.season.toLowerCase() + "|" + card.number,
      );
      assert(Date.parse(snapshot.fetchedAt) < Date.parse(mint.timestampIso));
      const catalog = db
        .prepare(
          `SELECT c.fetched_at at,count(*) n FROM idx.collection_catalog c
      JOIN idx.token_collections t USING(col_id) WHERE artist_id='artms' AND collection_id=?`,
        )
        .get(card.name);
      assert.equal(catalog.n, snapshot.totalCopies);
      assert(Date.parse(catalog.at) < Date.parse(mint.timestampIso));
      const backup = db
        .prepare(
          "SELECT total_mints,updated_at FROM w.collections WHERE artist_id='artms' AND collection_id=?",
        )
        .get(card.name);
      assert.deepEqual(
        [backup.total_mints, backup.updated_at],
        [catalog.n, scope.updated_at],
      );
      assert(
        mint.blockNumber > scope.last_indexed_block &&
          mint.blockNumber > report.snapshot.tradeThrough,
      );
      const later = lookup.get(token);
      assert.deepEqual(
        [later.status, later.http_status, later.attempts],
        ["resolved", 200, 1],
      );
      assert(later.checked_at > clock.get("abstract", run.tail).time);
      for (const table of [
        "idx.token_collections",
        "idx.missing_metadata",
        "t.token_collections",
        "w.token_metadata_cache",
      ])
        assert(
          !db
            .prepare("SELECT 1 FROM " + table + " WHERE token_id=?")
            .get(token),
        );
      const ordinal = plan.uncached.indexOf(token) + 1;
      assert(ordinal > 0);
      // Ordinals are positions in the planned queue, not completion times.
      const neighbors = roles
        .slice(ordinal - 2, ordinal + 1)
        .map((r) => r.role);
      const peers = f.mints.filter((e) => e.txHash === mint.txHash);
      assert.equal(peers.length, target.outputBatchSize);
      const otherCards = peers
        .filter((e) => e !== mint)
        .map((e) => f.cards.get(e.tokenId).name);
      assert(peers.every((e) => e === mint || e.recipient !== mint.recipient));
      // The two scenarios withhold metadata AFTER selecting the mint. They
      // must preserve both artists' full statistics, wallet sets and feeds.
      const scenario = {};
      for (const artist of ["triples", "artms"]) {
        const summary = summarize(pairs, f.cards, artist, token);
        assert(compare(summary, f.expected[artist]).match);
        assert.equal(summary.wallets, f.proof[artist].wallets);
        scenario[artist] = summary.summary;
      }
      report.candidates.push({
        token,
        events,
        short,
        long,
        unrestricted,
        orderedWithBlanks,
        otherCards,
        ordinal,
        neighbors,
        catalog: {
          copies: catalog.n,
          indexedAt: catalog.at,
          apolloAt: snapshot.fetchedAt,
          event: snapshot.eventName,
          lookupAt: iso(later.checked_at),
          lookupStatus: later.http_status,
        },
        scenario,
      });
    }
    assert.equal(walletIds.size, 2);
    // The second pair's two nearby outputs later appear side by side in a
    // single Base opening transaction. Do not infer a person across chains.
    const lastPair = report.candidates[1].events.filter(
      (e) => e.kind === "mint",
    );
    const baseRows = lastPair.map((e) =>
      history.all(e.token).find((r) => r.source === "base"),
    );
    assert.equal(baseRows.length, 2);
    assert.equal(baseRows[0].txHash, baseRows[1].txHash);
    assert.equal(baseRows[0].recipient, baseRows[1].recipient);
    assert.equal(baseRows[1].logIndex, baseRows[0].logIndex + 1);
    for (const e of lastPair)
      assert.equal(
        db
          .prepare(
            "SELECT role FROM p.issuance WHERE source='base' AND token_id=?",
          )
          .get(e.token).role,
        "opening_with_prior",
      );

    // Two disjoint 48h samples, buffered away from every original page.
    // These events cannot contribute to either candidate's pairing.
    const before = clock.get("abstract", run.first).time - 240;
    const after = clock.get("abstract", run.tail).time + 240;
    report.controls = [];
    for (const [lo, hi] of [
      [before - 172800, before],
      [after, after + 172800],
    ]) {
      const sample = db
        .prepare(
          `SELECT at,wallet_id,input90,input240,card_id FROM a.events
      WHERE id>=? AND id<? AND src=? AND role=1 AND wallet_mints=1
      AND card_id IN (SELECT card_id FROM a.cards WHERE artist_id='artms'
        AND objekt_class='First' AND on_offline='online' AND seasonal_edition IS NOT NULL)`,
        )
        .all(startAt("at", lo), startAt("at", hi), src);
      const all = stability(sample, walletIds, lo, hi);
      assert(all.mints > 0);
      const byCard = targets.map((t) => {
        const card = db
          .prepare(
            "SELECT card_id FROM a.cards WHERE artist_id='artms' AND collection_id=?",
          )
          .get(t.output);
        return {
          card: t.output,
          ...stability(
            sample.filter((e) => e.card_id === card.card_id),
            walletIds,
            lo,
            hi,
          ),
        };
      });
      report.controls.push({ from: iso(lo), until: iso(hi), all, byCard });
    }
  },
);
writeFileSync(out, JSON.stringify(report, null, 2) + "\n", {
  flag: "wx",
  mode: 0o600,
});
console.log(
  "Verified both address histories, timings, prior catalogs and counterfactuals. ARTMS import withheld.",
);
console.log(out, await digest(out));
