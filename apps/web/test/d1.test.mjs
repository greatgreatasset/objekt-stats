import {
  mint,
  spin,
  start,
  seed,
  topic,
  hex,
  transfer,
  time,
} from "./live-fixture.mjs";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { build } from "esbuild";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("Local Worker and D1 drain 1,959 distinct wallets in five ticks with overlap and retries", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const worker = await build({
    stdin: {
      resolveDir: root,
      contents: `
    import { runEdgeLiveSync } from "./src/lib/server/live-sync.ts"
    export default {async fetch(request,env) {
      try {
        const {init,check}=await request.json()
        if(init) {
          for(const group of init) await env.DB.batch(group.map(s=>env.DB.prepare(s)))
          return Response.json(true)
        }
        if(check) return Response.json(await env.DB.prepare("SELECT total_mints, unique_buyers FROM sale_rounds").first())
        return Response.json(await runEdgeLiveSync(env))
      } catch(e) {return new Response(String(e.stack || e),{status:500})}
    }}`,
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
  });
  let head = start;
  let logs = Array.from({ length: 1959 }, (_, i) => mint(i + 1, start, i + 1));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "objekt-d1-test-"));
  const mf = new Miniflare({
    ...convertV4MiniflareOptions({
      cf: false,
      script: worker.outputFiles[0].text,
      modules: true,
      compatibilityDate: "2026-11-17",
      d1Persist: temp,
      r2Buckets: { SNAPSHOTS: "local-archives" },
      r2Persist: temp,
      d1Databases: { DB: "00000000-0000-4000-8000-000000000017" },
      bindings: {
        BASE_RPC_URL: "https://mock.invalid",
        SYNC_MAX_TOKENS: "400",
        ARCHIVE_IGNORED_DAYS: "30",
        ARCHIVE_TRACKED_DAYS: "30",
      },
      outboundService: async (req) => {
        if (req.url.includes("/nft-metadata/")) {
          const attrs = {
            artist: "tripleS",
            season: "Divine02",
            member: req.url.endsWith("/2") ? "HyeRin" : "SeoYeon",
            collection: "101Z",
            class: "First",
          };
          return Response.json({
            attributes: Object.entries(attrs).map(([trait_type, value]) => ({
              trait_type,
              value,
            })),
          });
        }
        if (req.url.includes("mock.invalid")) {
          const { method, params } = await req.json();
          if (method === "eth_blockNumber")
            return Response.json({ result: hex(head) });
          if (method === "eth_getBlockByNumber")
            return Response.json({
              result: {
                number: params[0],
                timestamp: hex(time + Number(params[0]) - start),
                hash: topic(Number(params[0])),
              },
            });
          if (method === "eth_getLogs")
            return Response.json({
              result:
                params[0].topics[0] === transfer
                  ? logs.filter(
                      (l) =>
                        Number(l.blockNumber) >= Number(params[0].fromBlock) &&
                        Number(l.blockNumber) <= Number(params[0].toBlock),
                    )
                  : [],
            });
        }
        return new Response(null, { status: 503 });
      },
    }),
    resourcePersistencePath: temp,
    logRequests: false,
  });
  async function call(body = {}) {
    const res = await mf.dispatchFetch("http://localhost/", {
      method: "POST",
      body: JSON.stringify(body),
    });
    const text = await res.text();
    assert.equal(res.status, 200, text);
    return JSON.parse(text);
  }
  try {
    const dir = new URL("../../../packages/db/migrations/", import.meta.url);
    const init = fs
      .readdirSync(dir)
      .filter((x) => x.endsWith(".sql"))
      .sort()
      .map((f) =>
        fs
          .readFileSync(new URL(f, dir), "utf8")
          .split("--> statement-breakpoint")
          .map((s) => s.trim())
          .filter(Boolean),
      );
    init.push(seed.split(";").filter((x) => x.trim()));
    await call({ init });
    const runs = await Promise.all([call(), call()]);
    assert.equal(
      runs.filter((r) => r.skippedReason === "sync_in_progress").length,
      1,
    );
    assert.deepEqual(await call({ check: true }), {
      total_mints: 400,
      unique_buyers: 400,
    });
    for (const total of [800, 1200, 1600, 1959]) {
      const tick = await call();
      assert.equal(tick.partialBlock, total < 1959);
      assert.deepEqual(await call({ check: true }), {
        total_mints: total,
        unique_buyers: total,
      });
    }
    assert.equal((await call()).trackedMintsAdded, 0);
    assert.deepEqual(await call({ check: true }), {
      total_mints: 1959,
      unique_buyers: 1959,
    });
    // Exercise the reward CTE, its partial index and the lease-fenced pair
    // in the bundled runtime, including a new reward-only wallet.
    head = start + 3;
    const input = spin(2000, start + 1);
    input.topics[1] = topic(3000);
    logs = [input, mint(2001, start + 2, 3000)];
    assert.equal((await call()).spinsPaired, 1);
    assert.deepEqual(await call({ check: true }), {
      total_mints: 1960,
      unique_buyers: 1959,
    });
    await call({
      init: [
        [
          "INSERT INTO live_mint_events(token_id,tx_hash,log_index,block_number,minter,minted_at,tx_wallet_mints,status) VALUES (5000,'tx',0,20,'wallet','2020-01-01',1,'ignored')",
          "INSERT INTO processed_live_mints VALUES (5000,'2020-01-01')",
        ],
      ],
    });
    head++;
    logs = [];
    const archived = await call();
    assert.equal(archived.archiveFailed, false);
    assert.equal(archived.archivedIgnoredMints, 1);
    assert.equal((await call()).archivedIgnoredMints, 0);
    const bucket = await mf.getR2Bucket("SNAPSHOTS");
    const { objects } = await bucket.list();
    assert.equal(objects.length, 1);
    const data = await (await bucket.get(objects[0].key)).json();
    assert.equal(data.rows[0][0], 5000);
    await call({
      init: [
        [
          "UPDATE live_mint_events SET minted_at='2020-01-01T00:00:00.000Z'",
          "UPDATE processed_live_mints SET synced_at='2020-01-02'",
          "UPDATE live_round_buyers SET last_mint_at='2020-01-01'",
          "UPDATE processed_live_spins SET synced_at='2020-01-02',spun_at='2020-01-01'",
        ],
      ],
    });
    const page = await call();
    assert.equal(page.archiveFailed, false);
    assert.equal(page.trackedArchive.mints, 192);
    assert.equal(page.trackedArchive.spins, 1);
    assert.equal(page.trackedArchive.buyers, 192);
    const saved = await bucket.get(
      "mint-archive/v1/base/tracked/" + page.trackedArchive.digest + ".json",
    );
    assert.equal((await saved.json()).spins[0][17], 2001);
    head++;
    logs = [mint(9000, head, 1)];
    assert.equal((await call()).trackedMintsAdded, 1);
    assert.deepEqual(await call({ check: true }), {
      total_mints: 1961,
      unique_buyers: 1959,
    });
  } finally {
    await mf.dispose();
    if (
      path.dirname(temp) === path.resolve(os.tmpdir()) &&
      path.basename(temp).startsWith("objekt-d1-test-")
    )
      fs.rmSync(temp, { recursive: true, force: true });
  }
});
