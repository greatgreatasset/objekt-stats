// Optional evidence capture. Only public Governor addresses, poll IDs, block
// ranges and public reveal transaction hashes are sent. No database access.
import {
  GRAVITY_CONTRACTS as contracts,
  GRAVITY_TOPICS as topics,
  parseApolloGravityDetailHtml,
} from "@objekt-stats/stats";
import { existsSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
const path = process.argv[2];
if (
  !/^data\/raw\/gravity-public-[a-zA-Z0-9-]+\.json\.gz$/.test(path) ||
  existsSync(path)
)
  throw Error("Pass a fresh data/raw/gravity-public-*.json.gz path");
const hex = (n) => "0x" + n.toString(16),
  word = (n) => "0x" + n.toString(16).padStart(64, "0");
const address = contracts.POLYGON_GOVERNOR_TRIPLES;
const rpc = "https://polygon.gateway.tenderly.co";
const ids = [0, 1, 2, 3, 59, 60, 61, 62, 63, 64, 65];
const hash = (data) => createHash("sha256").update(data).digest("hex");
const request = (method, params, id = 1) => ({
  id,
  jsonrpc: "2.0",
  method,
  params,
});
async function call(body) {
  for (let i = 0; i < 4; i++) {
    try {
      const res = await fetch(rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) throw Error("HTTP " + res.status);
      const json = await res.json();
      if (json.error) throw Error(json.error.message);
      return json;
    } catch (e) {
      if (i === 3) throw e;
      await wait(1000 * 2 ** i);
    }
  }
}
async function logs(filter, from, to) {
  const { result } = await call(
    request("eth_getLogs", [
      { address, fromBlock: hex(from), toBlock: hex(to), topics: filter },
    ]),
  );
  if (
    !Array.isArray(result) ||
    result.some(
      (l) =>
        l.removed ||
        l.address.toLowerCase() !== address ||
        !(from <= Number(l.blockNumber) && Number(l.blockNumber) <= to),
    )
  )
    throw Error("Bad Governor range");
  return result;
}
if (Number((await call(request("eth_chainId", []))).result) !== 137)
  throw Error("Not Polygon");
const pages = [];
for (const n of [2, 3]) {
  const url = "https://apollo.cafe/gravity/tripleS/" + n;
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw Error("Apollo " + res.status);
  const html = await res.text(),
    detail = parseApolloGravityDetailHtml(html, n);
  if (!detail) throw Error("No Apollo detail");
  const totals = [...html.matchAll(/totalComoUsed:(\d+),resultImageUrl:/g)].map(
    (m) => Number(m[1]),
  );
  if (totals.length !== 1) throw Error("Ambiguous Apollo event total");
  pages.push({
    id: n,
    url,
    sha256: hash(html),
    eventTotal: totals[0],
    results: detail.polls
      .filter((p) => p.officialResults.length)
      .map((p) => ({
        poll: p.cosmoPollId,
        results: p.officialResults.map(({ choiceName, comoUsed }) => [
          choiceName,
          comoUsed,
        ]),
      })),
  });
}
const created = (
  await logs([topics.POLYGON_POLL_CREATED], 32000000, 36600000)
).filter((l) => ids.includes(Number(l.data)));
if (new Set(created.map((l) => Number(l.data))).size !== ids.length)
  throw Error("Missing poll creation");
const events = [],
  transactions = {};
for (const range of [
  [0, 3],
  [59, 65],
]) {
  const from = Math.min(
    ...created
      .filter((l) => Number(l.data) >= range[0] && Number(l.data) <= range[1])
      .map((l) => Number(l.blockNumber)),
  );
  const end = range[0] === 0 ? 33550000 : 36600000;
  const relevant = ids
    .filter((id) => id >= range[0] && id <= range[1])
    .map(word);
  for (let b = from; b <= end; b += 45000) {
    const part = await logs([null, relevant], b, Math.min(b + 44999, end));
    events.push(
      ...part.filter((l) =>
        [
          topics.POLYGON_VOTED,
          topics.POLYGON_REVEALED,
          topics.POLYGON_FINALIZED,
        ].includes(l.topics[0]),
      ),
    );
  }
  console.log("Scanned", from, end, events.length);
}
const reveals = events.filter((l) => l.topics[0] === topics.POLYGON_REVEALED);
for (let n = 0; n < reveals.length; n += 20) {
  const part = reveals.slice(n, n + 20);
  const responses = await call(
    part.map((l, i) =>
      request("eth_getTransactionByHash", [l.transactionHash], i + 1),
    ),
  );
  if (!Array.isArray(responses) || responses.length !== part.length)
    throw Error("Missing reveal response");
  for (const { id, result: tx } of responses) {
    const l = part[id - 1];
    if (
      !tx?.input ||
      tx.hash !== l.transactionHash ||
      tx.to.toLowerCase() !== address ||
      tx.blockHash !== l.blockHash ||
      transactions[tx.hash]
    )
      throw Error("Mismatched reveal transaction");
    transactions[tx.hash] = tx.input;
  }
  await wait(200);
}
const data = gzipSync(
  JSON.stringify({
    version: 1,
    source: rpc,
    chain: 137,
    address,
    at: new Date().toISOString(),
    pages,
    created,
    events,
    transactions,
  }),
);
writeFileSync(path, data, { flag: "wx", mode: 0o600 });
console.log(path, events.length, reveals.length, hash(data));
