// Read the stopped disposable Worker. Derive expected outcomes directly
// from the generated events, independently of the live queue selectors.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { members, duration, height, timestamp } from "./mixed-fixture.mjs";
import {
  arrays,
  assertBoundary,
  cursorSQL,
  openSQL,
  tables,
} from "./trade-proof.mjs";
import { fingerprint } from "./site-template.mjs";

function checkSQL(db) {
  const read = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
  const statements = (text) =>
    text
      .replace(/^--.*$/gm, "")
      .split(";")
      .filter((q) => q.trim());
  const live = statements(
    read("live-reconcile.sql")
      .split("-- Each remaining query")[1]
      .split("\n")
      .slice(1)
      .join("\n"),
  );
  const secondary = statements(read("secondary-reconcile.sql")).slice(4);
  assert.deepEqual([live.length, secondary.length], [10, 5]);
  for (const sql of [...live, ...secondary, read("seasonal-checks.sql")])
    assert.deepEqual(db.prepare(sql).all(), [], sql);
}
const card = (l) =>
  [
    l.artist,
    "divine02",
    members[l.member][2].toLowerCase(),
    l.number + "z",
  ].join("-");
const sum = (db, expr, table) =>
  db.prepare("SELECT sum(" + expr + ") n FROM " + table).get().n;

function checkPrimary(db, f) {
  const expected = new Map(f.mints.map((m) => [m.token, m]));
  const wallets = new Map();
  for (const m of f.mints)
    if (!m.input) {
      const k = m.mid + "|" + m.recipient;
      wallets.set(k, (wallets.get(k) ?? 0) + 1);
    }
  for (const r of db.prepare("SELECT * FROM live_mint_events").iterate()) {
    const m = expected.get(r.token_id);
    assert(m && expected.delete(m.token));
    assert.deepEqual(
      [
        r.tx_hash,
        r.log_index,
        r.block_number,
        r.minter,
        r.collection_slug,
        r.status,
        r.spin_reward,
        r.wallet_applied,
        r.spin_input_season,
      ],
      [
        m.tx,
        m.idx,
        m.block,
        m.recipient,
        card(m),
        "published",
        Number(!!m.input),
        Number(!m.input),
        m.input ? "Divine02" : null,
      ],
    );
  }
  assert.equal(expected.size, 0);
  for (const r of db
    .prepare("SELECT * FROM seasonal_wallet_leaderboard")
    .iterate()) {
    const k = r.member_id + "|" + r.wallet;
    assert.equal(r.objekt_count, wallets.get(k));
    assert(wallets.delete(k));
  }
  assert.equal(wallets.size, 0);
  const inputs = new Map(f.spins.map((s) => [s.token, s]));
  for (const r of db.prepare("SELECT * FROM processed_live_spins").iterate()) {
    const s = inputs.get(r.token_id);
    assert(s && inputs.delete(s.token));
    assert.deepEqual(
      [
        r.tx_hash,
        r.log_index,
        r.block_number,
        r.wallet,
        r.input_member_id,
        r.input_season,
        r.reward_token_id,
        r.status,
      ],
      [
        s.tx,
        s.idx,
        s.block,
        s.sender,
        s.mid,
        "Divine02",
        s.reward ?? null,
        s.reward ? "paired" : "blank",
      ],
    );
  }
  assert.equal(inputs.size, 0);
  // This fixture uses only First-class cards. Notable status depends on
  // the supply observed when the input ran, which can vary across schedules.
  assert.deepEqual(
    arrays(
      db,
      `SELECT input_token_id,output_token_id,input_supply FROM recent_notable_spins ORDER BY 1`,
    ),
    arrays(
      db,
      `SELECT token_id,reward_token_id,input_supply FROM processed_live_spins
      WHERE status='paired' AND input_supply BETWEEN 1 AND 499 ORDER BY 1`,
    ),
  );
  const rewards = f.spins.filter((s) => s.reward).length,
    credits = f.mints.length - rewards;
  assert.equal(sum(db, "total_mints", "collections"), f.mints.length);
  assert.equal(sum(db, "spun_count", "collections"), f.spins.length);
  assert.equal(sum(db, "mint_count", "sale_round_member_stats"), credits);
  assert.equal(
    sum(db, "objekt_total_eligible", "seasonal_leaderboard_cutoffs"),
    credits,
  );
  // Live outcomes can have a legacy baseline with no wallet set. Record
  // any discrepancy separately even when the two runs agree with each other.
  const spinnerCounts = [];
  const retained = db
    .prepare(readFileSync(new URL("spin-wallets.sql", import.meta.url), "utf8"))
    .all();
  for (const artist of ["triples", "artms"]) {
    const rows = f.spins.filter((s) => s.artist === artist);
    const r = db
      .prepare("SELECT * FROM spin_outcome_stats WHERE artist_id=?")
      .get(artist);
    assert.deepEqual(
      [r.total_paired_spins, r.fco_count, r.blank_count],
      [
        rows.length,
        rows.filter((s) => s.reward).length,
        rows.filter((s) => !s.reward).length,
      ],
    );
    const observed = retained.find((w) => w.artist === artist);
    assert.equal(observed.retained_outcomes, rows.length);
    const wallets = new Set(rows.map((s) => s.sender));
    assert.equal(observed.retained_wallets, wallets.size);
    assert.equal(observed.reported_wallets, wallets.size);
    assert.deepEqual(
      arrays(db, "SELECT wallet FROM spin_wallets WHERE artist_id=? ORDER BY wallet", artist).flat(),
      [...wallets].sort(),
    );
    assert.deepEqual(
      arrays(db, "SELECT outcomes,wallets FROM spin_wallet_coverage WHERE artist_id=?", artist),
      [[rows.length, wallets.size]],
    );
    spinnerCounts.push({
      artist,
      distinct: observed.retained_wallets,
      stored: observed.reported_wallets,
    });
  }
  return {
    mints: f.mints.length,
    credits,
    rewards,
    blanks: f.spins.length - rewards,
    spinnerCounts,
  };
}

function checkTrades(db, f) {
  const last = {
    height: height(duration),
    time: timestamp(duration),
    hash: "0x" + height(duration).toString(16).padStart(64, "0"),
  };
  const active = f.trades.filter((l) => l.minute + 30 >= duration);
  assertBoundary(
    db.prepare(cursorSQL).get(),
    last,
    arrays(db, openSQL),
    active,
  );
  const closed = f.trades.filter((l) => l.minute + 30 < duration);
  const participants = new Set(),
    groups = new Set();
  for (const l of closed)
    if (l.swap) {
      const day =
        l.artist + "|" + new Date(l.ts * 1000).toISOString().slice(0, 10);
      for (const wallet of [l.sender, l.recipient])
        for (const key of ["card|" + card(l), "member|" + l.mid, "day|" + day])
          participants.add(key + "|" + wallet);
      groups.add([l.sender, l.recipient].sort().join("|"));
    }
  const statuses = new Map(
    arrays(db, "SELECT token_id,status FROM pending_p2p_transfers"),
  );
  assert.equal(statuses.size, f.trades.length);
  for (const l of closed)
    assert.equal(statuses.get(l.token), l.swap ? "traded" : "expired");
  const memberships = participants.size;
  for (const [scope, bucket, wallet] of arrays(
    db,
    "SELECT * FROM trade_participants",
  ))
    assert(
      participants.delete([scope, bucket, wallet].join("|")),
      "Unexpected trade membership",
    );
  assert.equal(participants.size, 0);
  const swapped = closed.filter((l) => l.swap).length;
  for (const table of tables.slice(0, 3)) {
    const day = table === "daily_trade_stats";
    assert.equal(
      sum(db, day ? "direct_transfers" : "direct_transfer_count", table),
      closed.length,
    );
    assert.equal(
      sum(db, day ? "traded_objekts" : "traded_count", table),
      swapped,
    );
  }
  assert.equal(sum(db, "trade_sessions", "daily_trade_stats"), groups.size);
  assert.equal(
    db.prepare("SELECT count(*) n FROM recent_trades").get().n,
    groups.size,
  );
  return {
    closed: closed.length,
    swapped,
    sessions: groups.size,
    memberships,
    active: active.length,
  };
}

function checkGravity(db, f) {
  const all = new Map(),
    byWallet = new Map(),
    raw = new Map();
  for (const p of f.polls) {
    const n = p.votes.length;
    const poll = db
      .prepare("SELECT * FROM gravity_polls WHERE cosmo_poll_id=?")
      .get(p.id);
    assert.deepEqual(
      [
        poll.finalized,
        poll.finalized_block,
        poll.total_votes,
        poll.total_como,
        poll.unique_voters,
        poll.como_winner_candidate_id,
        poll.voter_winner_candidate_id,
      ],
      [1, p.block, n, (4 * n) / 3, n, 0, 0],
    );
    assert.deepEqual(
      arrays(
        db,
        `SELECT candidate_id,como_amount,vote_count,unique_voters FROM gravity_poll_candidates
      WHERE cosmo_poll_id=? ORDER BY candidate_id`,
        p.id,
      ),
      [
        [0, n, (2 * n) / 3, (2 * n) / 3],
        [1, n / 3, n / 3, n / 3],
      ],
    );
    assert.deepEqual(
      arrays(
        db,
        `SELECT sum(vote_count),sum(como_amount) FROM gravity_poll_timeline WHERE cosmo_poll_id=?`,
        p.id,
      ),
      [[n, (4 * n) / 3]],
    );
    for (const table of ["gravity_poll_top_voters", "gravity_poll_top_votes"])
      assert.equal(
        db
          .prepare("SELECT count(*) n FROM " + table + " WHERE cosmo_poll_id=?")
          .get(p.id).n,
        Math.min(n, 25),
      );
    for (const v of p.votes) {
      raw.set(v.tx, [p.id, v.idx, p.block, v.wallet, v.amount]);
      byWallet.set(p.id + "|" + v.wallet, [
        v.amount,
        1,
        v.choice,
        1 - v.choice,
      ]);
      const k = p.artist + "|" + v.wallet;
      const r = all.get(k) ?? {
        artist: p.artist,
        wallet: v.wallet,
        total: 0,
        count: 0,
        wins: 0,
      };
      r.count++;
      r.total += v.amount;
      r.wins += 1 - v.choice;
      all.set(k, r);
    }
  }
  for (const r of db.prepare("SELECT * FROM gravity_live_votes").iterate()) {
    assert.deepEqual(
      [r.cosmo_poll_id, r.log_index, r.block_number, r.voter, r.como_amount],
      raw.get(r.tx_hash),
    );
    raw.delete(r.tx_hash);
  }
  for (const r of db
    .prepare("SELECT * FROM gravity_wallet_poll_totals")
    .iterate()) {
    const key = r.cosmo_poll_id + "|" + r.wallet;
    assert.deepEqual(
      [r.total_como, r.vote_count, r.primary_candidate_id, r.voted_for_winner],
      byWallet.get(key),
    );
    byWallet.delete(key);
  }
  assert.equal(raw.size + byWallet.size, 0);
  for (const artist of ["triples", "artms"]) {
    const polls = f.polls.filter((p) => p.artist === artist);
    const votes = polls.reduce((n, p) => n + p.votes.length, 0);
    const ranked = [...all.values()]
      .filter((v) => v.artist === artist)
      .sort((a, b) => b.total - a.total || a.wallet.localeCompare(b.wallet));
    assert.deepEqual(
      arrays(
        db,
        "SELECT total_votes,total_como,unique_voters FROM gravities WHERE artist_id=?",
        artist,
      ),
      [[votes, (4 * votes) / 3, ranked.length]],
    );
    assert.deepEqual(
      arrays(
        db,
        `SELECT wallet,rank,total_como,total_votes,winning_poll_count,revealed_poll_count
      FROM gravity_all_time_voters WHERE artist_id=? ORDER BY rank`,
        artist,
      ),
      ranked
        .slice(0, 250)
        .map((r, i) => [r.wallet, i + 1, r.total, r.count, r.wins, r.count]),
    );
    assert.deepEqual(
      arrays(
        db,
        `SELECT member_id,solo_polls_appeared,solo_polls_won,solo_total_como
      FROM gravity_member_stats WHERE artist_id=? ORDER BY member_id`,
        artist,
      ),
      members
        .filter(([a]) => a === artist)
        .map(([, mid], i) => [
          mid,
          polls.length,
          i ? 0 : polls.length,
          i ? votes / 3 : votes,
        ]),
    );
  }
  assert.equal(
    db
      .prepare(
        "SELECT count(*) n FROM gravity_coverage WHERE state='complete' AND dirty=0",
      )
      .get().n,
    f.polls.length,
  );
  return {
    polls: f.polls.length,
    votes: sum(db, "total_votes", "gravities"),
    como: sum(db, "total_como", "gravities"),
    reveals: f.bodies.size,
  };
}

const compareTables = [
  "live_mint_events",
  "processed_live_mints",
  "processed_live_spins",
  "collections",
  "collection_daily_mints",
  "sale_rounds",
  "sale_round_collections",
  "sale_round_member_stats",
  "live_round_buyers",
  "seasonal_wallet_leaderboard",
  "seasonal_leaderboard_cutoffs",
  "spin_outcome_stats",
  "spin_wallets",
  "spin_wallet_coverage",
  "spin_member_outcome_stats",
  ...tables,
  "pending_p2p_transfers",
  "trade_participants",
  "trade_token_evidence",
  "gravity_live_votes",
  "gravity_reveals",
  "gravity_coverage",
  "gravity_wallet_poll_totals",
  "gravity_poll_candidates",
  "gravity_poll_timeline",
  "gravity_poll_top_votes",
  "gravity_poll_top_voters",
  "gravity_polls",
  "gravities",
  "gravity_all_time_voters",
  "gravity_member_stats",
];
export function check(db, fixture) {
  checkSQL(db);
  const primary = checkPrimary(db, fixture),
    trades = checkTrades(db, fixture),
    gravity = checkGravity(db, fixture);
  const hashes = {};
  for (const table of compareTables) {
    const data = db
      .prepare("SELECT * FROM " + table)
      .all()
      .map(
        ({
          updated_at,
          synced_at,
          attempts,
          retry_at,
          last_attempt,
          input_supply,
          ...fields
        }) => JSON.stringify(fields),
      );
    hashes[table] = fingerprint(data.sort());
  }
  const supply = arrays(
    db,
    "SELECT input_supply FROM processed_live_spins ORDER BY token_id",
  ).flat();
  const notable = db
    .prepare("SELECT count(*) n FROM recent_notable_spins")
    .get().n;
  return { primary, trades, gravity, hashes, supply, notable };
}
