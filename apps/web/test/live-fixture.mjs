// Shared by the failure-injection tests and the audit replay. No network access.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { runEdgeLiveSync } from "../src/lib/server/live-sync.ts";
import { COSMO_SPIN_ADDRESS } from "../src/lib/server/live-leaderboards-spins.ts";

// The first block and timestamps are synthetic. No chain or wallet data is read.
const start = 67_373_256;
const hex = (n) => "0x" + n.toString(16);
const topic = (n) => "0x" + n.toString(16).padStart(64, "0");
const transfer =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const time = Math.floor(Date.now() / 1000) - 120;
const mint = (id, block = start, wallet = 1) => ({
  transactionHash: topic(id),
  logIndex: "0x0",
  blockNumber: hex(block),
  blockTimestamp: hex(time + block - start),
  topics: [transfer, topic(0), topic(wallet), topic(id)],
});
const spin = (id, block = start) => ({
  ...mint(id, block),
  topics: [transfer, topic(1), topic(BigInt(COSMO_SPIN_ADDRESS)), topic(id)],
});

export const seed = `
    INSERT INTO artists (id,name,cosmo_artist_name,is_primary,accent_color,debut_date)
    VALUES ('triples','tripleS','tripleS',1,'#fff','2022-05-01');
    INSERT INTO members (id,artist_id,code,member_order,name,full_name,cosmo_name,hex_color,reveal_date) VALUES
    ('s1','triples','S1',1,'SeoYeon','Yoon SeoYeon','SeoYeon','#fff','2022-05-01'),
    ('s2','triples','S2',2,'HyeRin','Jeong HyeRin','HyeRin','#fff','2022-05-01');
  `;

// Minimal D1 adapter. Each batch is a separate transaction. All SQL is the project's.
function fixture(alternateDB) {
  const db = new DatabaseSync(":memory:");
  const dir = new URL("../../../packages/db/migrations/", import.meta.url);
  for (const path of readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
    db.exec(readFileSync(new URL(path, dir), "utf8"));
  }
  db.exec(seed);
  const one = (sql) => db.prepare(sql).get();
  function prepare(sql, args = []) {
    return {
      sql,
      args,
      bind: (...values) => prepare(sql, values),
      all: async () => ({
        results: db.prepare(sql).all(...args),
        success: true,
        meta: {},
      }),
      raw: async () => {
        const stmt = db.prepare(sql);
        stmt.setReturnArrays(true);
        return stmt.all(...args);
      },
      first: async (column) => {
        const row = db.prepare(sql).get(...args);
        return (column ? row?.[column] : row) ?? null;
      },
      run: async () => ({
        results: [],
        success: true,
        meta: db.prepare(sql).run(...args),
      }),
    };
  }
  const options = {
    fail: "",
    failAfter: "",
    maxTokens: "400",
    fetch: null,
    unavailable: false,
    card: "101Z",
    cls: "First",
    revealReads: 0,
  };
  const DB = {
    prepare,
    async batch(statements) {
      for (const st of statements)
        if (st.args.length > 100) throw Error("D1 bound parameter limit");
      db.exec("BEGIN");
      try {
        const output = statements.map(({ sql, args }) => {
          if (options.fail && sql.includes(options.fail))
            throw Error("injected failure");
          return {
            results: db.prepare(sql).all(...args),
            success: true,
            meta: {},
          };
        });
        db.exec("COMMIT");
        if (
          options.failAfter &&
          statements.some((st) => st.sql.includes(options.failAfter))
        )
          throw Error("lost acknowledgement");
        return output;
      } catch (e) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw e;
      }
    },
  };
  const run = () =>
    runEdgeLiveSync({
      DB: alternateDB ?? DB,
      SYNC_MAX_TOKENS: options.maxTokens,
      BASE_RPC_URL: "https://mock.invalid",
    });
  const tick = (logs, head = start + 5, concurrent = false) => {
    globalThis.fetch = async (url, init) => {
      const body = init?.body && JSON.parse(init.body);
      const override = options.fetch?.(url, body);
      if (override) return override;
      if (body?.method === "eth_getBlockByNumber") {
        const number = body.params[0];
        const log = logs.find((l) => Number(l.blockNumber) === Number(number));
        return Response.json({
          result: {
            number,
            hash: topic(Number(number)),
            timestamp:
              log?.blockTimestamp ?? hex(time + Number(number) - start),
          },
        });
      }
      if (body?.method === "eth_blockNumber")
        return Response.json({ result: hex(head) });
      if (body?.method === "eth_getLogs") {
        const filter = body.params[0];
        const found = logs.filter(
          (l) =>
            (filter.topics?.[0] === transfer
              ? l.topics[0] === transfer
              : l.topics[0] !== transfer) &&
            Number(l.blockNumber) >= Number(filter.fromBlock) &&
            Number(l.blockNumber) <= Number(filter.toBlock),
        );
        return Response.json({ result: found });
      }
      if (body?.method === "eth_getTransactionByHash") {
        options.revealReads = options.revealReads + 1;
        return Response.json({ result: null });
      }
      if (String(url).includes("/nft-metadata/")) {
        if (options.unavailable) return new Response(null, { status: 404 });
        const attrs = {
          artist: "tripleS",
          season: "Divine02",
          member: String(url).endsWith("/2") ? "HyeRin" : "SeoYeon",
          collection: options.card,
          class: options.cls,
        };
        return Response.json({
          attributes: Object.entries(attrs).map(([trait_type, value]) => ({
            trait_type,
            value,
          })),
        });
      }
      return new Response(null, { status: 503 });
    };
    return concurrent ? Promise.all([run(), run()]) : run();
  };
  const totals = () =>
    one(`SELECT
    (SELECT count(*) FROM processed_live_mints) AS processed,
    (SELECT coalesce(sum(total_mints),0) FROM collections) AS mints,
    (SELECT coalesce(sum(total_mints),0) FROM sale_rounds) AS roundMints,
    (SELECT count(*) FROM processed_live_spins) AS spins`);
  return { db, DB, options, one, tick, totals };
}
export { fixture, mint, spin, time, start, transfer, hex, topic };
