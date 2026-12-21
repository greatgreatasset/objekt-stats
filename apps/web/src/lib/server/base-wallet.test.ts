import { strict as assert } from "node:assert";
import { test } from "node:test";
import { fetchBaseHistory, FIRST_NATIVE_BASE_BLOCK } from "../base-history";
import { loadWalletHistory } from "./base-wallet";

const user = "0x" + "11".repeat(20);
const old = "0x" + "22".repeat(20);
const cutover = FIRST_NATIVE_BASE_BLOCK;
const hex = (n: number) => "0x" + n.toString(16);
const topic = (address: string) => "0x" + address.slice(2).padStart(64, "0");

interface RequestBody {
  id: number;
  method: string;
  params: [
    { address: string; topics: string[]; fromBlock: string; toBlock: string },
    string,
  ];
}

function mockChain(
  options: { mismatch?: boolean; omit?: boolean; oldId?: number } = {},
) {
  const starts: number[] = [];
  const respond = (req: RequestBody, base: boolean) => {
    const [filter, block] = req.params;
    const result = (value: unknown) => ({ id: req.id, result: value });
    if (req.method === "eth_blockNumber") return result(hex(cutover + 200));
    if (req.method === "eth_call") {
      if (!base) return result(topic(old));
      return result(
        hex(block === hex(cutover - 1) ? 1 : options.mismatch ? 3 : 2),
      );
    }
    const makeLog = (height: number, token: number) => ({
      address: filter.address,
      logIndex: "0x0",
      transactionHash: hex(height),
      blockNumber: hex(height),
      blockTimestamp: "0x6b20f401",
      topics: [
        filter.topics[0],
        topic("0x0"),
        topic(base ? user : old),
        topic(hex(token)),
      ],
    });
    if (!base)
      return result(
        filter.topics[2] ? [makeLog(7_000_000, options.oldId ?? 42)] : [],
      );
    starts.push(Number(filter.fromBlock));
    return result(
      filter.topics[2]
        ? [makeLog(cutover - 1, 42), makeLog(cutover, 43)].filter(
            (l) =>
              Number(l.blockNumber) >= Number(filter.fromBlock) &&
              Number(l.blockNumber) <= Number(filter.toBlock),
          )
        : [],
    );
  };
  const fakeFetch: typeof fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body));
    if (!Array.isArray(body))
      return Response.json(respond(body, String(url).includes("base-rpc")));
    const responses = body.map((req) => respond(req, true)).reverse();
    if (options.omit) responses.pop();
    return Response.json(responses);
  };
  return { fakeFetch, starts };
}

const identity = {
  address: user,
  nickname: "example",
  inputType: "nickname" as const,
  profileImageUrl: null,
};
const bucket = {
  get: async () => null,
  put: async () => {},
} as unknown as R2Bucket;

test("links the exact migration set, keeps the first native mint and resumes at the next block", async (t) => {
  const { fakeFetch, starts } = mockChain();
  t.mock.method(globalThis, "fetch", fakeFetch);
  const { base, abstract } = await loadWalletHistory(
    identity,
    "https://example.test",
    bucket,
  );
  assert.equal(abstract?.address, old);
  assert.deepEqual(base?.openingTokenIds, [42]);
  assert.deepEqual(
    base?.logs.map((log) => log.tokenId),
    [43],
  );
  assert.ok(base);
  starts.length = 0;
  const updated = await fetchBaseHistory(user, { ...base, headBlock: cutover });
  assert.deepEqual(starts, [cutover + 1, cutover + 1]);
  assert.deepEqual(updated.logs, base.logs);
});

test("a pasted address checks Base before Abstract and can be scoped to one chain", async (t) => {
  const { fakeFetch, starts } = mockChain();
  t.mock.method(globalThis, "fetch", fakeFetch);
  const pasted = { ...identity, address: user, inputType: "address" as const };
  const both = await loadWalletHistory(pasted, "https://example.test", bucket);
  assert.equal(both.base?.address, user);
  assert.equal(both.abstract?.address, old);
  assert.ok(starts.length);
  starts.length = 0;
  const legacy = await loadWalletHistory(
    { ...pasted, address: old },
    "https://example.test",
    bucket,
    "abstract",
  );
  assert.equal(legacy.base, null);
  assert.equal(legacy.abstract?.address, old);
  assert.equal(starts.length, 0);
  const baseOnly = await loadWalletHistory(
    pasted,
    "https://example.test",
    bucket,
    "base",
  );
  assert.equal(baseOnly.abstract, null);
  assert.equal(baseOnly.base?.address, user);
});

test("does not attribute a different wallet's history when the token sets disagree", async (t) => {
  t.mock.method(globalThis, "fetch", mockChain({ oldId: 99 }).fakeFetch);
  const data = await loadWalletHistory(
    identity,
    "https://example.test",
    bucket,
  );
  assert.equal(data.abstract, null);
  assert.equal(data.base?.logs.length, 1);
});

test("retries a throttled batch without skipping any ranges", async (t) => {
  const { fakeFetch } = mockChain();
  let attempts = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (Array.isArray(JSON.parse(String(init.body))) && attempts++ === 0) {
      return new Response(null, {
        status: 429,
        headers: { "retry-after": "1" },
      });
    }
    return fakeFetch(url, init);
  });
  const result = await fetchBaseHistory(user);
  assert.equal(attempts, 2);
  assert.deepEqual(result.openingTokenIds, [42]);
  assert.equal(result.logs.length, 1);
});

test("keeps verified history available if a refresh is throttled", async (t) => {
  t.mock.method(globalThis, "fetch", mockChain().fakeFetch);
  const saved = await loadWalletHistory(
    identity,
    "https://example.test",
    bucket,
  );
  saved.base!.headBlock -= 1;
  t.mock.restoreAll();
  const { fakeFetch } = mockChain();
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) =>
    JSON.parse(String(init.body)).method === "eth_getLogs"
      ? new Response(null, { status: 429 })
      : fakeFetch(url, init),
  );
  const cache = {
    get: async () => ({ json: async () => saved }),
  } as unknown as R2Bucket;
  const response = await loadWalletHistory(
    identity,
    "https://example.test",
    cache,
  );
  assert.equal(response.needsBaseRefresh, true);
  assert.equal(response.base, saved.base);
  assert.equal(response.abstract, saved.abstract);
});

test("rejects incomplete log ranges and incorrect balances", async (t) => {
  t.mock.method(globalThis, "fetch", mockChain({ mismatch: true }).fakeFetch);
  await assert.rejects(fetchBaseHistory(user), /Incomplete Base history/);
  t.mock.restoreAll();
  t.mock.method(globalThis, "fetch", mockChain({ omit: true }).fakeFetch);
  await assert.rejects(fetchBaseHistory(user), /Incomplete Base batch/);
});
