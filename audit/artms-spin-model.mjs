// Offline model of the November export. Pairing happens before metadata
// resolution. A failed lookup affects every use of the same token.
import assert from "node:assert/strict";
import {
  classifySpinOutputClass,
  pairSpinOutcomes,
  shortenAddress,
} from "@objekt-stats/stats";
import { fingerprint } from "./site-template.mjs";

export const eventKey = (e) => e.txHash + ":" + e.logIndex;

export function walletProof(ledger, projection, expected) {
  const read = (rows) => {
    const keys = new Set(),
      freq = new Map();
    for (const { key, wallet } of rows) {
      assert(!keys.has(key), "Repeated input");
      assert(/^0x[0-9a-f]{40}$/.test(wallet), "Invalid address");
      keys.add(key);
      freq.set(wallet, (freq.get(wallet) ?? 0) + 1);
    }
    return {
      identities: fingerprint(rows.map((r) => [r.key, r.wallet]).sort()),
      counts: fingerprint([...freq].sort()),
      wallets: fingerprint([...freq.keys()].sort()),
      inputs: rows.length,
      distinct: freq.size,
    };
  };
  const result = read(ledger);
  assert.deepEqual(result, read(projection), "Input membership differs");
  assert.equal(result.wallets, expected, "Different wallet set");
  return result;
}

export function pairWindow(spins, mints, seconds = 240) {
  const counts = new Map();
  const key = (m) => m.txHash + "|" + m.recipient;
  for (const m of mints) counts.set(key(m), (counts.get(key(m)) ?? 0) + 1);
  return pairSpinOutcomes(
    spins,
    mints.map((m) => ({ ...m, walletMintCountInTx: counts.get(key(m)) })),
    seconds,
  );
}

function describe(card, tokenId) {
  return card
    ? [
        tokenId,
        card.name,
        card.member,
        card.cls,
        card.season,
        card.number,
        card.image,
      ]
    : Array(7).fill(null);
}

// Reproduce the rank cutoff as well as each selected row. Turning a
// reward into a blank can change the feed even for an unlisted input.
export function summarize(pairs, cards, artist, unavailable = null) {
  const buckets = new Map(),
    feed = [],
    wallets = new Set();
  const counts = { blank: 0, fco: 0, sco: 0, premier: 0, other: 0 };
  let start = null,
    end = null;
  function bucket(id) {
    if (!buckets.has(id)) buckets.set(id, [0, 0, 0, 0]);
    return buckets.get(id);
  }
  const lookup = (id) => (id === unavailable ? null : cards.get(id));
  for (const { spin, rewardMint, delaySeconds } of pairs) {
    const input = lookup(spin.tokenId);
    if (input?.artist !== artist) continue;
    const raw = rewardMint && lookup(rewardMint.tokenId);
    const output = raw?.artist === artist ? raw : null;
    const kind = output
      ? classifySpinOutputClass(output.cls, output.number)
      : "blank";
    counts[kind]++;
    wallets.add(spin.spinner);
    start ??= spin.timestampIso;
    end = spin.timestampIso;
    if (input.mid) {
      const b = bucket(input.mid);
      b[0]++;
      if (kind === "blank") b[2]++;
    }
    if (output?.mid) {
      const b = bucket(output.mid);
      b[1]++;
      if (kind === "premier" || kind === "sco") b[3]++;
    }
    const rare =
      ["Premier", "Motion"].includes(input.cls) ||
      (input.supply !== null && input.supply < 500);
    const priority =
      kind === "premier"
        ? 100
        : kind === "sco"
          ? 80
          : rare
            ? kind === "blank"
              ? 95
              : 70
            : kind === "blank"
              ? input.cls === "Double"
                ? 50
                : 30
              : input.cls === "Double"
                ? 20
                : 0;
    if (priority)
      feed.push({
        priority,
        at: spin.timestampIso,
        row: [
          eventKey(spin),
          artist,
          spin.chain,
          spin.timestampIso,
          shortenAddress(spin.spinner),
          ...describe(input, spin.tokenId),
          input.supply,
          kind,
          ...describe(output, rewardMint?.tokenId),
          output ? delaySeconds : null,
        ],
      });
  }
  feed.sort((a, b) => b.priority - a.priority || b.at.localeCompare(a.at));
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return {
    summary: [
      artist,
      total,
      ...Object.values(counts),
      wallets.size,
      start,
      end,
    ],
    members: [...buckets.keys()].sort().map((id) => [id, ...buckets.get(id)]),
    feed: feed.slice(0, 40).map((e) => e.row),
    wallets: fingerprint([...wallets].sort()),
  };
}

export function compare(actual, reference) {
  const delta = (a, b) =>
    a.map((v, i) => (typeof v === "number" ? v - b[i] : v === b[i] ? 0 : 1));
  const previous = new Map(reference.members.map((row) => [row[0], row]));
  const members = {};
  for (const row of actual.members) {
    const d = delta(row, previous.get(row[0]) ?? [row[0], 0, 0, 0, 0]).slice(1);
    if (d.some(Boolean)) members[row[0]] = d;
    previous.delete(row[0]);
  }
  for (const [id, row] of previous) members[id] = row.slice(1).map((n) => -n);
  const summary = delta(actual.summary, reference.summary);
  const feed = fingerprint(actual.feed) === fingerprint(reference.feed);
  const match = feed && !Object.keys(members).length && !summary.some(Boolean);
  return { summary, members, feed, match };
}

// For one unavailable token, losing an input would reduce the export's
// input count. A cached token never goes through the fallback resolver.
export function candidates(pairs, cards) {
  const inputs = new Set(pairs.map((p) => p.spin.tokenId));
  return pairs
    .filter((p) => {
      const from = cards.get(p.spin.tokenId),
        to = cards.get(p.rewardMint?.tokenId);
      return (
        from?.mid === "artms-heejin" &&
        to?.mid === "artms-choerry" &&
        classifySpinOutputClass(to.cls, to.number) === "fco"
      );
    })
    .map((p) => ({
      pair: p,
      cached: cards.get(p.rewardMint.tokenId).cached,
      reused: inputs.has(p.rewardMint.tokenId),
    }));
}

// An omitted log acts before pairing. Rerun the entire affected wallet
// across artists, including transaction sizes and competing inputs. Other
// wallets in the same relay transaction have independent candidate lists.
export function omissionCheck(spins, mints, pairs, cards, expected) {
  const artms = pairs.filter(
    (p) => cards.get(p.spin.tokenId).artist === "artms",
  );
  const addresses = new Set(artms.map((p) => p.spin.spinner));
  const groups = Map.groupBy(
    spins.filter((s) => addresses.has(s.spinner)),
    (s) => s.spinner,
  );
  const byWallet = Map.groupBy(
    mints.filter((m) => addresses.has(m.recipient)),
    (m) => m.recipient,
  );
  let tested = 0,
    changed = 0;
  const fits = [];
  for (const [wallet, inputs] of groups) {
    const offered = byWallet.get(wallet) ?? [];
    const original = artms.filter((p) => p.spin.spinner === wallet);
    for (const omitted of offered) {
      const at = Date.parse(omitted.timestampIso);
      if (
        !inputs.some(
          (s) =>
            s.blockNumber <= omitted.blockNumber &&
            at - Date.parse(s.timestampIso) <= 240000,
        )
      )
        continue;
      tested++;
      const replacements = new Map(
        pairWindow(
          inputs,
          offered.filter((m) => m !== omitted),
        ).map((p) => [eventKey(p.spin), p]),
      );
      const replace = (p) => replacements.get(eventKey(p.spin)) ?? p;
      if (
        !original.some(
          (p) => replace(p).rewardMint?.tokenId !== p.rewardMint?.tokenId,
        )
      )
        continue;
      changed++;
      const r = summarize(artms.map(replace), cards, "artms");
      if (!compare(r, expected.artms).match) continue;
      const control = summarize(pairs.map(replace), cards, "triples");
      if (compare(control, expected.triples).match) fits.push(omitted.tokenId);
    }
  }
  return { tested, changed, fits: fits.sort((a, b) => a - b) };
}
