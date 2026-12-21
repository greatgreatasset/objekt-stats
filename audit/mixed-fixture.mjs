// Entirely synthetic Base blocks. No input files, persistent bindings or live RPCs.
import assert from "node:assert/strict";
import {
  BASE_OBJEKT_CONTRACT,
  COSMO_SPIN_ADDRESS,
  GRAVITY_CONTRACTS,
  GRAVITY_SELECTORS,
  GRAVITY_TOPICS,
} from "@objekt-stats/stats";
import {
  hex,
  seed,
  start,
  topic,
  transfer,
} from "../apps/web/test/live-fixture.mjs";
import { word } from "./secondary-fixture.mjs";
import { migrate, unavailable } from "./worker-local.mjs";

export const duration = 180;
export const height = (minute) => start + 300 * minute;
export const timestamp = (minute) => 1797548400 + 60 * minute;
const iso = (minute) => new Date(timestamp(minute) * 1000).toISOString();
const address = (i) => "0x" + topic(i).slice(-40);
export const members = [
  ["triples", "s1", "SeoYeon"],
  ["triples", "s2", "HyeRin"],
  ["artms", "a1", "HeeJin"],
  ["artms", "a2", "HaSeul"],
];

export function generate() {
  const frames = [],
    tokens = new Map(),
    bodies = new Map();
  const mints = [],
    spins = [],
    trades = [],
    polls = [];
  const counts = () => ({
    mints: mints.length,
    spins: spins.length,
    legs: trades.length,
    rewards: spins.filter((s) => s.reward).length,
    polls: polls.length,
    reveals: bodies.size,
    votes: polls.reduce((n, p) => n + p.votes.length, 0),
  });
  frames.push({ transfers: [], gravity: [], ...counts() });
  let serial = 0;
  for (let minute = 1; minute <= duration; minute++) {
    const transfers = [],
      gravity = [],
      block = height(minute),
      ts = timestamp(minute);
    const log = (list, topics) => {
      const entry = {
        address:
          list === gravity
            ? GRAVITY_CONTRACTS.BASE_GRAVITY
            : BASE_OBJEKT_CONTRACT,
        transactionHash: topic(++serial),
        logIndex: hex(transfers.length + gravity.length),
        blockNumber: hex(block),
        blockHash: topic(block),
        blockTimestamp: hex(ts),
        topics,
      };
      list.push(entry);
      return entry;
    };
    const move = (kind, from, to, member, number = 101) => {
      const token = tokens.size + 1;
      const [artist, mid, name] = members[member];
      const metadata = {
        artist,
        member: name,
        season: "Divine02",
        class: "First",
        collection: number + "Z",
      };
      tokens.set(token, { kind, metadata, minute });
      const raw = log(transfers, [
        transfer,
        topic(from),
        topic(to),
        topic(token),
      ]);
      return {
        token,
        artist,
        mid,
        member,
        number,
        minute,
        tx: raw.transactionHash,
        idx: Number(raw.logIndex),
        block,
        ts,
        sender: address(from),
        recipient: address(to),
      };
    };
    // One block can overflow the mint page. Different wallets for purchases
    // and rewards keep the expected links independent of the pairing code.
    const surge = minute >= 51 && minute <= 56;
    for (let i = 0; i < (surge ? 280 : 32); i++)
      mints.push(move("mint", 0, 10000 + ((minute * 31 + i) % 401), i % 4));
    const pairs = surge ? 160 : 12;
    for (let i = 0; i < pairs + Number(minute <= duration - 5); i++) {
      const wallet = 100000 + spins.length;
      const input = move("spin", wallet, BigInt(COSMO_SPIN_ADDRESS), i % 4);
      spins.push(input);
      if (i === pairs) continue;
      const output = move("mint", 0, wallet, (i % 4) ^ 1);
      output.input = input.token;
      input.reward = output.token;
      mints.push(output);
    }
    // Closures land during the primary surge, 31 minutes after emission.
    // Include two simultaneous 30-for-30 sessions spanning 16 cards each.
    const exchange = (size, member, multi = false) => {
      const a = 1000000 + 2 * trades.length,
        b = a + 1;
      for (let i = 0; i < size; i++) {
        const reverse = i >= Math.ceil(size / 2);
        const row = move(
          "trade",
          reverse ? b : a,
          reverse ? a : b,
          multi ? member + (i % 2) : member,
          multi ? 101 + (Math.floor(i / 2) % 8) : 101,
        );
        row.swap = size > 1;
        trades.push(row);
      }
    };
    if (minute === 20) {
      exchange(60, 0, true);
      exchange(60, 2, true);
    }
    const groups = minute >= 20 && minute <= 43 ? 7 : 3;
    for (let i = 0; i < groups; i++) {
      exchange(2, (minute + i) % 4);
      exchange(2, (minute + i + 2) % 4);
      exchange(1, (minute + i + 1) % 4);
    }

    // Each poll has its own finalization and ordered, multi-vote reveal
    // offsets. Reuse a voter pool across polls so the top 250 must rotate.
    const flood = minute >= 51 && minute <= 66;
    for (let j = 0; j < (flood ? 5 : 1); j++) {
      const id = polls.length + 1,
        token = 1 + (id % 2);
      const artist = members[(token - 1) * 2][0],
        votes = [];
      const pages = flood ? 4 : 9,
        width = minute === 35 ? 36 : 3;
      const event = (type) => log(gravity, [type, topic(token), topic(id)]);
      for (let i = 0; i < pages * width; i++) {
        const wallet = 2000000 + ((id * 19 + i) % 389);
        const amount = i % 3 === 0 ? 2 : 1;
        const choice = Number(i % 3 === 2);
        const v = event(GRAVITY_TOPICS.ABSTRACT_VOTED);
        v.data = "0x" + word(wallet) + word(amount) + word(0);
        votes.push({
          wallet: address(wallet),
          amount,
          choice,
          tx: v.transactionHash,
          idx: Number(v.logIndex),
        });
      }
      for (let offset = 0; offset < votes.length; offset += width) {
        const v = event(GRAVITY_TOPICS.ABSTRACT_REVEALED);
        const payload = votes
          .slice(offset, offset + width)
          .flatMap((vote) => [vote.choice, 0]);
        bodies.set(v.transactionHash, {
          hash: v.transactionHash,
          blockNumber: v.blockNumber,
          to: v.address,
          input:
            GRAVITY_SELECTORS.ABSTRACT_REVEAL +
            [token, id, 128, offset, width, ...payload].map(word).join(""),
        });
      }
      event(GRAVITY_TOPICS.ABSTRACT_FINALIZED);
      polls.push({ id, token, artist, minute, votes, block });
    }
    frames.push({ transfers, gravity, ...counts() });
  }
  return { frames, tokens, bodies, mints, spins, trades, polls };
}

export async function setup(db, fixture) {
  await migrate(db);
  const sql =
    seed +
    `
    INSERT INTO artists(id,name,cosmo_artist_name,is_primary,accent_color,debut_date)
    VALUES ('artms','ARTMS','ARTMS',0,'#fff','2024-05-31');
    INSERT INTO members(id,artist_id,code,member_order,name,full_name,cosmo_name,hex_color,reveal_date) VALUES
    ('a1','artms','A1',1,'HeeJin','HeeJin','HeeJin','#fff','2024-05-31'),
    ('a2','artms','A2',2,'HaSeul','HaSeul','HaSeul','#fff','2024-05-31');`;
  await db.batch(
    sql
      .split(";")
      .filter((s) => s.trim())
      .map((s) => db.prepare(s)),
  );
  for (const token of [1, 2])
    await db
      .prepare(
        `INSERT INTO gravities(cosmo_id,artist_id,title,chain,start_at,end_at,fetched_at,updated_at)
      VALUES(?,?,'Mixed drill','base',?,?,?,?)`,
      )
      .bind(
        token,
        members[(token - 1) * 2][0],
        iso(0),
        iso(duration),
        iso(0),
        iso(0),
      )
      .run();
  for (let i = 0; i < fixture.polls.length; i += 25) {
    const writes = [];
    for (const { id, artist, token, minute, votes } of fixture.polls.slice(
      i,
      i + 25,
    )) {
      const total = votes.reduce((n, v) => n + v.amount, 0);
      writes.push(
        db
          .prepare(
            `INSERT INTO gravity_polls
        (cosmo_poll_id,gravity_id,artist_id,chain,como_token_id,on_chain_poll_id,title,start_at,end_at,official_total_como,updated_at)
        VALUES(?,?,?,'base',?,?,'Synthetic',?,?,?,?)`,
          )
          .bind(
            id,
            token,
            artist,
            token,
            id,
            iso(minute - 1),
            iso(minute),
            total,
            iso(0),
          ),
      );
      for (const choice of [0, 1])
        writes.push(
          db
            .prepare(
              `INSERT INTO gravity_poll_candidates
          (cosmo_poll_id,candidate_id,title,member_id,official_como_used) VALUES(?,?,?,?,?)`,
            )
            .bind(
              id,
              choice,
              "Candidate " + choice,
              members[(token - 1) * 2 + choice][1],
              votes
                .filter((v) => v.choice === choice)
                .reduce((n, v) => n + v.amount, 0),
            ),
        );
    }
    await db.batch(writes);
  }
}

// Never delegate an unrecognized request to the network.
export function provider(fixture, run) {
  return async (req) => {
    const url = new URL(req.url),
      { minute, reads, fail } = run;
    if (
      url.hostname === "api.cosmo.fans" &&
      url.pathname.includes("/nft-metadata/")
    ) {
      const id = Number(url.pathname.split("/").at(-1));
      const entry = fixture.tokens.get(id);
      assert(entry && entry.minute <= minute);
      reads[entry.kind]++;
      if ((fail.trade && entry.kind === "trade") || fail[entry.kind] === id) {
        reads.unavailable++;
        return new Response(null, { status: 404 });
      }
      return Response.json({
        attributes: Object.entries(entry.metadata).map(
          ([trait_type, value]) => ({ trait_type, value }),
        ),
      });
    }
    if (url.hostname !== "base.invalid") return unavailable();
    const {
      method,
      params: [q],
    } = await req.json();
    const reply = (result) => Response.json({ result });
    if (method === "eth_blockNumber") return reply(hex(height(minute)));
    if (method === "eth_getBlockByNumber") {
      const block = Number(q);
      assert(block >= start && block <= height(minute));
      return reply({
        number: q,
        hash: topic(block),
        timestamp: hex(timestamp((block - start) / 300)),
      });
    }
    if (method === "eth_getLogs") {
      const from = Number(q.fromBlock),
        to = Number(q.toBlock);
      assert(from >= start && from <= to && to <= height(minute));
      const gravity = q.address === GRAVITY_CONTRACTS.BASE_GRAVITY;
      assert(
        gravity ||
          (q.address === BASE_OBJEKT_CONTRACT && q.topics[0] === transfer),
      );
      if (gravity) assert(to - from < 15000);
      return reply(
        fixture.frames
          .slice(
            Math.ceil((from - start) / 300),
            Math.floor((to - start) / 300) + 1,
          )
          .flatMap((f) => (gravity ? f.gravity : f.transfers)),
      );
    }
    if (method === "eth_getTransactionByHash") {
      const body = fixture.bodies.get(q);
      assert(body && Number(body.blockNumber) <= height(minute));
      reads.bodies++;
      return reply(fail.reveal ? null : body);
    }
    return unavailable();
  };
}
