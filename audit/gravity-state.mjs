// Optional public read-only checks. No wallet inputs or local databases.
import {
  GRAVITY_CONTRACTS as C,
  GRAVITY_TOPICS as T,
} from "@objekt-stats/stats";
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const out = process.argv[2];
if (
  !/^data\/raw\/gravity-state-[a-zA-Z0-9-]+\.json$/.test(out) ||
  existsSync(out)
)
  throw Error("Pass a fresh data/raw/gravity-state-*.json");
const governor = C.POLYGON_GOVERNOR_TRIPLES;
const primary = "https://polygon.gateway.tenderly.co",
  second = "https://polygon.drpc.org";
const hex = (n) => "0x" + n.toString(16);
const rpc = async (method, params, url = primary, attempt = 0) => {
  await new Promise((resolve) => setTimeout(resolve, 300));
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ method, params, jsonrpc: "2.0", id: 1 }),
    signal: AbortSignal.timeout(18000),
  });
  if (r.status === 429 && attempt < 3) {
    await r.body?.cancel();
    await new Promise((resolve) =>
      setTimeout(
        resolve,
        Math.max(
          3000 * 2 ** attempt,
          1000 * Number(r.headers.get("retry-after") || 0),
        ),
      ),
    );
    return rpc(method, params, url, attempt + 1);
  }
  if (!r.ok) throw Error("HTTP " + r.status);
  const obj = await r.json();
  if (obj.error || obj.result == null)
    throw Error(obj.error?.message ?? method);
  return obj.result;
};
for (const provider of [primary, second])
  assert.equal(Number(await rpc("eth_chainId", [], provider)), 137);
const signature = "votesPerCandidates(uint256)";
const selector = (
  await rpc("web3_sha3", ["0x" + Buffer.from(signature).toString("hex")])
).slice(0, 10);
assert.equal(selector, "0x48267186");
const finals = [
  [0, 33424637],
  [1, 33463765],
  [2, 33535256],
  [3, 33546280],
  [59, 36328042],
  [60, 36366038],
  [61, 36406080],
  [62, 36446063],
  [63, 36487088],
  [64, 36528236],
  [65, 36568653],
];
const views = [];
for (const [id, block] of [
  ...finals,
  [2, 33533340],
  [2, 33535039],
  [59, 36327543],
  [59, 36327544],
]) {
  const data = selector + id.toString(16).padStart(64, "0");
  const value = await rpc("eth_call", [{ to: governor, data }, hex(block)]);
  const header = await rpc("eth_getBlockByNumber", [hex(block), false], second);
  assert.equal(Number(header.number), block);
  assert.match(value, /^0x[0-9a-f]{256}$/i);
  views.push({ id, block, hash: header.hash, value });
}
const receipts = [];
for (const hash of [
  "0xd7ef73b2afa54ee364ebfb536f50589cff3c5d77b480207d671979eb374dff23",
  "0x0be8947440c39db9f464353f08da61e436cc01d0195999ec0fe43acb8118530b",
]) {
  const r = await rpc("eth_getTransactionReceipt", [hash], second);
  assert.equal(r.transactionHash, hash);
  assert.equal(r.to.toLowerCase(), governor);
  assert.equal(Number(r.status), 1);
  const relevant = r.logs.filter((l) => l.topics[0] === T.POLYGON_REVEALED);
  assert.equal(relevant.length, 1);
  receipts.push({ status: r.status, log: relevant[0] });
}
const between = await rpc("eth_getLogs", [
  {
    address: governor,
    fromBlock: hex(33533341),
    toBlock: hex(33535039),
    topics: [],
  },
]);
const raw =
  JSON.stringify(
    {
      version: 2,
      between,
      primary,
      second,
      governor,
      at: new Date().toISOString(),
      signature,
      selector,
      views,
      receipts,
    },
    null,
    2,
  ) + "\n";
writeFileSync(out, raw, { flag: "wx", mode: 0o600 });
console.log(out, createHash("sha256").update(raw).digest("hex"));
