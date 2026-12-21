// Bundle the real Drizzle queries for Node. Replace only the server function
// transport and Worker bindings. No app boot, cron, network or write access.
import { build } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { digest } from "./custody.mjs";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { format, factsHash } from "./site-template.mjs";
import { aggregateHash, scenarios } from "./site-facts.mjs";

let bundle;
async function compile() {
  const result = await build({
    entryPoints: ["apps/web/src/lib/server/queries.ts"],
    platform: "browser",
    format: "cjs",
    bundle: true,
    write: false,
    plugins: [
      {
        name: "offline-bindings",
        setup(b) {
          b.onResolve(
            { filter: /^(@tanstack\/react-start|cloudflare:workers)$/ },
            (a) => ({ path: a.path, namespace: "local" }),
          );
          b.onLoad({ filter: /.*/, namespace: "local" }, (a) => ({
            contents:
              a.path === "cloudflare:workers"
                ? "export const env = localBinding"
                : "export function createServerFn(){return {validator:validate=>({handler:fn=>value=>fn({data:validate(value)})})}}",
          }));
        },
      },
    ],
  });
  return new Function(
    "module",
    "localBinding",
    "fetch",
    "Date",
    result.outputFiles[0].text,
  );
}

export function adapter(db) {
  const errors = [];
  let reads = 0;
  function prepare(sql, args = []) {
    function query(mode) {
      try {
        reads++;
        if (args.length > 100) throw Error("D1 parameter limit");
        const s = db.prepare(sql);
        if (mode === "raw") s.setReturnArrays(true);
        return mode === "first" ? s.get(...args) : s.all(...args);
      } catch (error) {
        errors.push(error);
        throw error;
      }
    }
    return {
      bind: (...values) => prepare(sql, values),
      all: async () => ({ success: true, results: query("all"), meta: {} }),
      first: async (column) => {
        const row = query("first");
        return (column ? row?.[column] : row) ?? null;
      },
      raw: async () => query("raw"),
      run: async () => {
        throw Error("Write attempted on shadow");
      },
    };
  }
  return {
    historyReadModel: format,
    prepare,
    errors,
    get reads() {
      return reads;
    },
  };
}
export async function connect(file, expected, scenario) {
  const src = frozenSource(file);
  if (!scenarios.includes(scenario) || (await digest(file)) !== expected)
    throw Error("Unrecognized website digest or scenario");
  const db = new DatabaseSync(":memory:");
  try {
    db.prepare("ATTACH DATABASE ? AS site").run(src);
    db.exec(
      "PRAGMA site.mmap_size=536870912; PRAGMA temp_store=MEMORY; PRAGMA query_only=ON",
    );
    const manifest = db.prepare("SELECT * FROM site.site_manifest").get();
    if (
      manifest?.format !== format ||
      manifest.stage !== "sealed" ||
      manifest.status !== "incomplete" ||
      manifest.aggregate_hash !== aggregateHash ||
      manifest.facts_hash !== factsHash ||
      manifest.scenario !== scenario
    )
      throw Error("Unsealed or mismatched website");
    const module = { exports: {} },
      DB = adapter(db);
    const epoch = Date.parse(manifest.snapshot_at);
    class SnapshotDate extends Date {
      constructor(...args) {
        super(...(args.length ? args : [epoch]));
      }
      static now() {
        return epoch;
      }
    }
    bundle ??= compile();
    (await bundle)(
      module,
      { DB },
      async () => {
        throw Error("External enrichment unavailable offline");
      },
      SnapshotDate,
    );
    return {
      db,
      DB,
      queries: module.exports,
      manifest,
      close: () => db.close(),
    };
  } catch (e) {
    db.close();
    throw e;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [file, hash, scenario, method, arg] = process.argv.slice(2);
  const h = await connect(file, hash, scenario);
  try {
    if (!Object.hasOwn(h.queries, method)) throw Error("Unknown website query");
    const value = await h.queries[method](JSON.parse(arg));
    if (h.DB.errors.length) throw h.DB.errors[0];
    console.log(JSON.stringify({ manifest: h.manifest, value }));
  } finally {
    h.close();
  }
}
