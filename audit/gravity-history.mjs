// Read-only evidence replay. No inference of unrevealed choices.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import {
  GRAVITY_CONTRACTS,
  GRAVITY_TOPICS as T,
  decodePolygonVotedLog,
  decodePolygonRevealCalldata,
} from "@objekt-stats/stats";
import { verify, inspect } from "./legacy-sources.mjs";
const governor = GRAVITY_CONTRACTS.POLYGON_GOVERNOR_TRIPLES;
const order = (a, b) =>
  Number(a.blockNumber) - Number(b.blockNumber) ||
  Number(a.logIndex) - Number(b.logIndex);
function integer(wei) {
  const unit = 10n ** 18n;
  assert.equal(wei % unit, 0n);
  const n = Number(wei / unit);
  assert(Number.isSafeInteger(n));
  return n;
}
function view(row) {
  assert.match(row.value, /^0x[0-9a-f]{256}$/i);
  const [offset, n, ...counts] = row.value
    .slice(2)
    .match(/.{64}/g)
    .map((v) => BigInt("0x" + v));
  assert.equal(offset, 32n);
  assert.equal(n, 2n);
  return counts.map(integer);
}
// Keep transaction execution and unique vote attribution separate. A repeated
// offset increments execution totals but cannot mark a different vote revealed.
export function replay(votes, batches) {
  const positions = new Map(),
    overlaps = [],
    executed = [0, 0],
    unique = [0, 0];
  for (const { offset, candidateIds, hash } of batches) {
    assert(
      Number.isSafeInteger(offset) && offset >= 0 && candidateIds.length > 0,
    );
    for (const [i, id] of candidateIds.entries()) {
      const pos = offset + i;
      assert(id === 0 || id === 1);
      assert(pos < votes.length, "out of range");
      executed[id] += votes[pos].comoAmount;
      const first = positions.get(pos);
      if (first) {
        assert.equal(first.id, id, "inconsistent overlap");
        overlaps.push({ pos, first: first.hash, second: hash });
      } else {
        positions.set(pos, { id, hash });
        unique[id] += votes[pos].comoAmount;
      }
    }
  }
  const missing = [];
  votes.forEach((v, i) => {
    if (!positions.has(i)) missing.push(i);
  });
  return { executed, unique, positions, missing, overlaps };
}

function check(db, evidence, state) {
  assert.equal(evidence.address, governor);
  assert.equal(state.governor, governor);
  assert.equal(evidence.chain, 137);
  const keys = new Set();
  for (const l of [...evidence.created, ...evidence.events]) {
    const key = l.transactionHash + ":" + Number(l.logIndex);
    assert(
      !l.removed && l.address.toLowerCase() === governor && !keys.has(key),
    );
    keys.add(key);
  }
  const rows = db
    .prepare(
      `SELECT p.cosmo_poll_id poll,p.on_chain_poll_id id,p.gravity_id event,p.official_total_como official,
   p.total_votes votes,p.total_como amount,p.revealed_como revealed,p.finalized_block final,p.unique_voters wallets,
   g.official_results_json results FROM web.gravity_polls p JOIN gravity.raw_polls g USING(cosmo_poll_id)
   WHERE p.gravity_id IN(2,3) AND p.chain='polygon' AND p.como_token_id=1 AND p.artist_id='triples'
   AND g.chain=p.chain AND g.como_token_id=p.como_token_id AND g.on_chain_poll_id=p.on_chain_poll_id
   AND g.official_total_como IS p.official_total_como AND g.finalized_block=p.finalized_block ORDER BY poll`,
    )
    .all();
  assert.deepEqual(
    rows.map((r) => r.poll),
    [1, 2, 3, 4, 59, 60, 61, 62, 63, 64, 65],
  );
  const reports = [];
  let voteCount = 0,
    revealCount = 0;
  for (const r of rows) {
    const created = evidence.created.filter((l) => Number(l.data) === r.id);
    assert.equal(created.length, 1);
    const logs = evidence.events
      .filter((l) => Number(l.topics[1]) === r.id)
      .sort(order);
    assert(logs.every((l) => order(l, created[0]) > 0));
    const final = logs.filter((l) => l.topics[0] === T.POLYGON_FINALIZED);
    assert.deepEqual(
      final.map((l) => Number(l.blockNumber)),
      r.id === 2 ? [33533340, 33535256] : [r.final],
    );
    assert.equal(final.at(-1), logs.at(-1));
    for (const log of final) assert.equal(integer(BigInt(log.data)), r.amount);
    const raw = db
      .prepare(
        `SELECT * FROM gravity.raw_votes WHERE chain='polygon' AND como_token_id=1 AND on_chain_poll_id=? ORDER BY vote_position`,
      )
      .all(r.id);
    const wallets = new Map();
    let timeChanges = 0;
    const votes = logs
      .filter((l) => l.topics[0] === T.POLYGON_VOTED)
      .map((l, i) => {
        const v = decodePolygonVotedLog(l),
          old = raw[i];
        assert.equal(v.voteIndex, i);
        assert.equal(old.vote_position, i);
        assert.equal(old.tx_hash, l.transactionHash);
        assert.equal(old.block_number, Number(l.blockNumber));
        assert.equal(old.log_index, Number(l.logIndex));
        assert.equal(old.voter, v.voter);
        assert.equal(old.como_amount, v.comoAmount);
        assert.equal(
          integer(BigInt("0x" + l.data.slice(130, 194))),
          v.comoAmount,
        );
        if (Date.parse(old.voted_at) !== Number(l.blockTimestamp) * 1000)
          timeChanges++;
        const a = wallets.get(v.voter) ?? { n: 0, sum: 0, by: {} };
        a.n++;
        a.sum += v.comoAmount;
        wallets.set(v.voter, a);
        return v;
      });
    assert.equal(timeChanges, 0);
    assert.equal(votes.length, raw.length);
    assert.equal(votes.length, r.votes);
    assert.equal(
      votes.reduce((s, v) => s + v.comoAmount, 0),
      r.amount,
    );
    voteCount += votes.length;
    let remaining = votes.length;
    let firstRun;
    const boundary = final.length > 1 ? final[0] : null;
    const decode = (l) => {
      const hash = l.transactionHash;
      const input = evidence.transactions[hash],
        rev = decodePolygonRevealCalldata(input);
      assert.equal(rev.pollId, r.id);
      assert.equal(input.length, 10 + 64 * (4 + 2 * rev.candidateIds.length));
      const [size, left] = l.data
        .slice(2)
        .match(/.{64}/g)
        .map((x) => Number("0x" + x));
      assert.equal(rev.candidateIds.length, size);
      assert.equal(remaining - size, left);
      remaining = left;
      return { ...rev, hash };
    };
    const revealLogs = logs.filter((l) => l.topics[0] === T.POLYGON_REVEALED);
    if (boundary) {
      const first = revealLogs
        .filter((l) => order(l, boundary) < 0)
        .map(decode);
      firstRun = replay(votes, first);
      assert.equal(remaining, 0);
      const firstView = state.views.find(
        (x) => x.block === Number(boundary.blockNumber),
      );
      assert.equal(firstView.hash, boundary.blockHash);
      assert.deepEqual(firstRun.executed, view(firstView));
      assert.deepEqual(
        firstRun.missing,
        Array.from({ length: 20 }, (_, i) => 960 + i),
      );
      assert.deepEqual(
        firstRun.overlaps.map((o) => o.pos),
        Array.from({ length: 20 }, (_, i) => 420 + i),
      );
      assert.deepEqual(
        view(state.views.find((x) => x.block === 33535039)),
        [0, 0],
      );
      remaining = votes.length;
    }
    const batches = revealLogs
      .filter((l) => !boundary || order(l, boundary) > 0)
      .map(decode);
    assert.equal(remaining, 0);
    revealCount += revealLogs.length;
    const { executed, unique, positions, missing, overlaps } = replay(
      votes,
      batches,
    );
    if (firstRun) {
      const differences = [...firstRun.positions].filter(
        ([n, x]) => x.id !== positions.get(n)?.id,
      );
      assert.equal(differences.length, 0);
      assert.equal(firstRun.positions.size, 964);
      console.log(
        "First Day 3 reveal",
        firstRun.executed,
        firstRun.unique,
        "differences in common positions",
        differences.length,
      );
    }
    const result = state.views.find(
      (x) => x.id === r.id && x.block === r.final,
    );
    assert.equal(result.hash, final.at(-1).blockHash);
    assert.deepEqual(executed, view(result));
    const cands = db
      .prepare(
        "SELECT * FROM web.gravity_poll_candidates WHERE cosmo_poll_id=? ORDER BY candidate_id",
      )
      .all(r.poll);
    assert.deepEqual(
      cands.map((c) => c.como_amount),
      unique,
    );
    assert.equal(unique[0] + unique[1], r.revealed);
    for (const [i, v] of votes.entries()) {
      const id = positions.get(i)?.id ?? null;
      assert.equal(raw[i].candidate_id, id);
      const key = id ?? "unrevealed",
        acc = wallets.get(v.voter).by;
      acc[key] = (acc[key] ?? 0) + v.comoAmount;
    }
    const totals = db
      .prepare(
        "SELECT * FROM web.gravity_wallet_poll_totals WHERE cosmo_poll_id=?",
      )
      .all(r.poll);
    assert.equal(wallets.size, r.wallets);
    assert.equal(totals.length, r.wallets);
    for (const t of totals) {
      const a = wallets.get(t.wallet);
      assert.equal(a.sum, t.total_como);
      assert.equal(a.n, t.vote_count);
      assert.deepEqual(a.by, JSON.parse(t.candidates_json));
    }
    if (r.poll === 59) {
      assert.deepEqual(
        missing,
        Array.from({ length: 20 }, (_, i) => 3813 + i),
      );
      assert.deepEqual(
        overlaps.map((o) => o.pos),
        Array.from({ length: 20 }, (_, i) => 2721 + i),
      );
      const [x, y] = state.receipts
        .map(({ status, log }) => {
          assert.equal(Number(status), 1);
          const l = logs.find(
            (l) =>
              l.transactionHash === log.transactionHash &&
              l.logIndex === log.logIndex,
          );
          assert.equal(l.blockHash, log.blockHash);
          assert.equal(l.data, log.data);
          assert.deepEqual(l.topics, log.topics);
          assert.equal(Number(l.blockNumber), 36327544);
          return l;
        })
        .sort(order);
      assert(
        overlaps.every(
          (o) =>
            o.first === x.transactionHash && o.second === y.transactionHash,
        ),
      );
      assert.equal(
        evidence.transactions[x.transactionHash],
        evidence.transactions[y.transactionHash],
      );
      assert.deepEqual(
        [Number(x.transactionIndex), Number(y.transactionIndex)],
        [63, 64],
      );
      const before = state.views.find((v) => v.block === 36327543);
      const after = state.views.find((v) => v.block === 36327544);
      assert.equal(after.hash, x.blockHash);
      assert.deepEqual(
        view(after).map((n, i) => n - view(before)[i]),
        executed.map((n, i) => 2 * (n - unique[i])),
      );
    } else {
      assert.equal(overlaps.length, 0);
      assert.equal(missing.length, 0);
    }
    const page = evidence.pages.find((p) => p.id === r.event);
    const stored = JSON.parse(r.results).map((c) => [c.choiceName, c.comoUsed]);
    assert.deepEqual(
      stored,
      page.results.find((x) => x.poll === r.poll)?.results ?? [],
    );
    const candidateTotals = stored.length
      ? cands.map((c) => new Map(stored).get(c.title))
      : null;
    if (candidateTotals) {
      assert.deepEqual(
        candidateTotals,
        cands.map((c) => c.official_como_used),
      );
      if (r.poll === 1) assert.deepEqual(candidateTotals, unique);
      if (r.poll === 59) {
        assert.deepEqual(candidateTotals, [3230, 3592]);
        assert.deepEqual(executed, [3219, 3574]);
        assert.deepEqual(unique, [3213, 3551]);
        assert(candidateTotals[1] > unique[1] + (r.amount - r.revealed));
      }
    }
    reports.push({
      event: r.event,
      poll: r.poll,
      onChain: r.id,
      votes: r.votes,
      amount: r.amount,
      wallets: r.wallets,
      timeChanges,
      executed: executed.join("/"),
      unique: unique.join("/"),
      candidateTotals: candidateTotals?.join("/") ?? "-",
      overlap: overlaps.length,
      missing: missing.length,
      missingComo: r.amount - r.revealed,
      affectedWallets: new Set(missing.map((i) => votes[i].voter)).size,
    });
  }
  assert.equal(revealCount, Object.keys(evidence.transactions).length);
  assert.equal(
    voteCount + revealCount + rows.length + 1,
    evidence.events.length,
  );
  for (const p of evidence.pages) {
    const members = rows.filter((r) => r.event === p.id);
    assert.equal(
      members.reduce((s, r) => s + r.amount, 0),
      p.eventTotal,
    );
    assert.deepEqual(
      members.map((r) => r.official).filter((t) => t !== null),
      [p.eventTotal],
    );
    assert.equal(
      db
        .prepare("SELECT total_como FROM web.gravities WHERE cosmo_id=?")
        .get(p.id).total_como,
      p.eventTotal,
    );
  }
  // All available snapshot polls, independent of the two-event RPC check.
  const discrepancies = db
    .prepare(
      `WITH raw AS (
   SELECT chain,como_token_id,on_chain_poll_id,count(*) votes,count(DISTINCT voter) wallets,
     sum(como_amount) como,count(candidate_id) revealed,sum(CASE WHEN candidate_id IS NOT NULL
       THEN como_amount ELSE 0 END) known,min(vote_position) lo,max(vote_position) hi
     FROM gravity.raw_votes GROUP BY 1,2,3
   ), balances AS (SELECT cosmo_poll_id,count(*) n,sum(total_como) como,sum(vote_count) votes
      FROM web.gravity_wallet_poll_totals GROUP BY 1)
   SELECT p.cosmo_poll_id FROM web.gravity_polls p LEFT JOIN raw USING(chain,como_token_id,on_chain_poll_id)
   LEFT JOIN balances a USING(cosmo_poll_id) WHERE p.total_votes>0 AND (
      (raw.votes,raw.wallets,raw.como,raw.revealed,raw.known,a.n,a.como,a.votes) IS NOT
      (p.total_votes,p.unique_voters,p.total_como,p.revealed_votes,p.revealed_como,p.unique_voters,p.total_como,p.total_votes)
      OR raw.lo<>0 OR raw.hi+1<>raw.votes)`,
    )
    .all();
  assert.deepEqual(discrepancies, []);
  const candidateCheck = db
    .prepare(
      `SELECT count(*) candidates,count(official_como_used) compared,
   sum(official_como_used<>como_amount) disagreed FROM web.gravity_poll_candidates`,
    )
    .get();
  assert.deepEqual(
    { ...candidateCheck },
    { candidates: 1766, compared: 1240, disagreed: 2 },
  );
  assert.deepEqual(
    db
      .prepare(
        `SELECT DISTINCT cosmo_poll_id id FROM web.gravity_poll_candidates
   WHERE official_como_used<>como_amount`,
      )
      .all()
      .map((r) => r.id),
    [59],
  );
  const census = db
    .prepare(
      `SELECT chain,artist_id,count(*) polls,sum(total_votes) votes,
 sum(total_como) como,sum(total_votes-revealed_votes) missing,sum(total_como-revealed_como) unresolved,
 sum(official_total_como IS NULL) absent,sum(coalesce(official_total_como<>total_como,0)) mismatches
 FROM web.gravity_polls GROUP BY 1,2`,
    )
    .all();
  return { reports, census, voteCount, revealCount, candidateCheck };
}
export async function checkGravity() {
  const { gravity, web, publicPolls, state } = await verify([
    "gravity",
    "web",
    "publicPolls",
    "state",
  ]);
  return inspect({ gravity, web }, (db) =>
    check(
      db,
      JSON.parse(gunzipSync(readFileSync(publicPolls))),
      JSON.parse(readFileSync(state)),
    ),
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const report = await checkGravity();
  console.table(report.census);
  console.log(report.candidateCheck);
  console.table(report.reports);
  console.log(
    report.voteCount,
    "votes and",
    report.revealCount,
    "reveal transactions matched",
  );
}
