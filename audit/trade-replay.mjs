// Replay one chain at a time, in event time order. A pass may end with open
// transfers. A historical reproduction also supports the original clipped end.
import {
  detectTradesFromTransfers,
  isEligibleP2PTransfer,
  DEFAULT_TRADE_MAX_GAP_SECONDS as gap,
  DEFAULT_TRADE_MAX_SPAN_SECONDS as span,
  isCleanSoloPremiumSwap,
  isSameEditionSoloSwap,
} from "@objekt-stats/stats";
import { normalizeMemberLookupKey } from "../packages/indexer/src/aggregate.ts";
import { slugifyCollection } from "../packages/indexer/src/constants.ts";

export const scopes = [
  "card",
  "member",
  "day",
  "card-over",
  "member-over",
  "card-ed",
  "member-ed",
];
export const passes = {
  sample: 1,
  archive: 2,
  polygon: 4,
  abstract: 8,
  base: 16,
};
const tracked = new Set(["triples", "artms"]);

export function catalog(cards, members) {
  const lookup = new Map();
  for (const m of members)
    for (const name of [m.name, m.cosmo_name, m.full_name])
      lookup.set(m.artist_id + ":" + normalizeMemberLookupKey(name), m.id);
  return new Map(
    cards.map((c) => {
      const artist = c.artist_id,
        slug = c.slug ?? slugifyCollection(artist + "-" + c.collection_id);
      return [
        c.card_id,
        {
          artist,
          slug,
          memberId:
            lookup.get(artist + ":" + normalizeMemberLookupKey(c.member)) ??
            null,
          season: c.season,
          collectionNo: c.collection_no,
          onOffline: c.on_offline,
          objektClass: c.objekt_class,
        },
      ];
    }),
  );
}

// Membership is by the exact address string on each observed stream. No
// nickname matching or inferred address migration. Each bit is a separate set.
export function population() {
  const actors = new Map(),
    buckets = new Map();
  function actor(wallet) {
    let id = actors.get(wallet);
    if (id === undefined) {
      id = actors.size + 1;
      actors.set(wallet, id);
    }
    return id;
  }
  function bucket(scope, key, artist) {
    const signature = scope + "|" + key;
    let b = buckets.get(signature);
    if (!b) {
      b = {
        id: buckets.size + 1,
        scope,
        key,
        artist,
        people: new Map(),
        counts: new Map(),
      };
      buckets.set(signature, b);
    }
    if (b.artist !== artist) throw Error("Conflicting bucket");
    return b;
  }
  return { actors, buckets, actor, bucket };
}
const iso = (ts) => new Date(ts * 1000).toISOString();

export function replayTransfers(
  pop,
  pass,
  chain,
  rows,
  cards,
  cutoff = Infinity,
) {
  const bit = passes[pass];
  if (!bit) throw Error("Unknown pass");
  const legacy = pass === "sample" || pass === "archive";
  const stats = {
    pass,
    chain,
    raw: 0,
    ineligible: 0,
    open: 0,
    missing: 0,
    ambiguous: 0,
    wrongContract: 0,
    untracked: 0,
    held: 0,
    direct: 0,
    sessions: 0,
    legs: 0,
    first: null,
    last: null,
  };
  function touch(b, people, kind) {
    let c = b.counts.get(pass);
    if (!c) {
      c = { legs: 0, sessions: 0, direct: 0 };
      b.counts.set(pass, c);
    }
    c[kind]++;
    if (people)
      for (const id of people) b.people.set(id, (b.people.get(id) ?? 0) | bit);
  }
  const active = new Map();
  let sweep = 0,
    previous = -Infinity;
  function close(group) {
    const { items, last } = group;
    if (!legacy && last + gap >= cutoff) {
      stats.open += items.length;
      return;
    }
    // A missing card can change both sides of a swap. Quarantine the entire
    // session in the independent reconstruction. The two controls intentionally
    // reproduce the old unassigned-card handling to measure its effect.
    if (!legacy && items.some((l) => !l.meta)) {
      stats.held += items.length;
      return;
    }
    for (const l of items) {
      const m = l.meta;
      if (!m || !tracked.has(m.artist)) continue;
      stats.direct++;
      touch(pop.bucket("card", m.slug, m.artist), null, "direct");
      if (m.memberId)
        touch(pop.bucket("member", m.memberId, m.artist), null, "direct");
      touch(
        pop.bucket(
          "day",
          m.artist + "|" + l.transferredAt.slice(0, 10),
          m.artist,
        ),
        null,
        "direct",
      );
    }
    if (items.length < 2 || !items.some((l) => l.from !== items[0].from))
      return;
    const detected = detectTradesFromTransfers(items);
    for (const trade of detected.trades) {
      const participants = [pop.actor(trade.walletA), pop.actor(trade.walletB)];
      const touched = new Set();
      for (const l of trade.allLegs) {
        const m = l.meta;
        if (!m || !tracked.has(m.artist)) continue;
        stats.legs++;
        const record = (scope, key) => {
          const b = pop.bucket(scope, key, m.artist);
          touch(b, participants, "legs");
          if (!touched.has(b)) {
            touch(b, null, "sessions");
            touched.add(b);
          }
        };
        record("card", m.slug);
        if (m.memberId) record("member", m.memberId);
        record("day", m.artist + "|" + trade.completedAt.slice(0, 10));
      }
      if (touched.size) stats.sessions++;
      const [single, bulk] =
        trade.sideALegs.length === 1
          ? [trade.sideALegs, trade.sideBLegs]
          : [trade.sideBLegs, trade.sideALegs];
      if (single.length !== 1 || bulk.length < 2) continue;
      const m = single[0].meta;
      if (!m || !tracked.has(m.artist)) continue;
      const other = bulk.map((l) => l.meta);
      if (!isCleanSoloPremiumSwap([m], other)) continue;
      const who = [pop.actor(single[0].to)];
      for (const suffix of isSameEditionSoloSwap([m], other)
        ? ["-over", "-ed"]
        : ["-over"]) {
        touch(pop.bucket("card" + suffix, m.slug, m.artist), who, "sessions");
        if (m.memberId)
          touch(
            pop.bucket("member" + suffix, m.memberId, m.artist),
            who,
            "sessions",
          );
      }
    }
  }
  for (const [
    ts,
    blockNumber,
    logIndex,
    token,
    txHash,
    from,
    to,
    card,
    source,
    paired,
  ] of rows) {
    stats.raw++;
    if (!Number.isSafeInteger(ts) || ts < previous || ts > cutoff)
      throw Error("Out-of-order or out-of-range transfer");
    previous = ts;
    stats.first ??= ts;
    stats.last = ts;
    if (!isEligibleP2PTransfer(from, to)) {
      stats.ineligible++;
      continue;
    }
    if (ts >= sweep) {
      for (const [key, g] of active)
        if (ts > g.last + gap || ts > g.first + span) {
          close(g);
          active.delete(key);
        }
      sweep = ts + gap;
    }
    const pair = from < to ? from + to : to + from;
    let g = active.get(pair);
    if (g && (ts > g.last + gap || ts > g.first + span)) {
      close(g);
      g = null;
    }
    if (!g) {
      g = { first: ts, last: ts, items: [] };
      active.set(pair, g);
    }
    g.last = ts;
    let meta = cards.get(card);
    if (!meta) stats.missing++;
    else if (!legacy && paired) {
      stats.ambiguous++;
      meta = undefined;
    } else if (
      !legacy &&
      chain === "polygon" &&
      source !== "polygon-" + meta.artist
    ) {
      stats.wrongContract++;
      meta = undefined;
    } else if (!tracked.has(meta.artist)) stats.untracked++;
    // Preserve contract identity for bounce detection on Polygon. Negative
    // codes are internal to this call and never used as a metadata lookup.
    const tokenId = !legacy && source === "polygon-artms" ? -1 - token : token;
    g.items.push({
      chain,
      blockNumber,
      logIndex,
      tokenId,
      txHash,
      from,
      to,
      transferredAt: iso(ts),
      meta,
    });
  }
  for (const g of active.values()) close(g);
  return stats;
}
