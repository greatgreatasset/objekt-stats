// A local append-only head, unrelated to Worker bindings or live publication.
// No SQLite file is written during selection, including rollback.
import { randomUUID } from "node:crypto";
import {
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { digest } from "./custody.mjs";
import { bindings } from "./site-build.mjs";
import { scenarios } from "./site-facts.mjs";
import { fingerprint } from "./site-template.mjs";
import { connect } from "./site-queries.mjs";

const json = (file) => JSON.parse(readFileSync(file, "utf8"));
function regular(file) {
  if (!lstatSync(file).isFile()) throw Error("Expected a regular file");
  return file;
}
export function bundle(dir) {
  const data = json(regular(join(dir, "bundle.json")));
  if (
    !isDeepStrictEqual(data.bindings, bindings) ||
    !isDeepStrictEqual(
      Object.keys(data.builds).sort(),
      [...scenarios].sort(),
    ) ||
    scenarios.some((s) => !/^[a-f0-9]{64}$/.test(data.builds[s].hash))
  )
    throw Error("Invalid website bundle");
  return data;
}
export function openVersion(dir, data, scenario) {
  if (!scenarios.includes(scenario)) throw Error("Unknown website version");
  return connect(
    regular(join(dir, scenario + ".sqlite")),
    data.builds[scenario].hash,
    scenario,
  );
}
function approval(dir, data) {
  const review = json(regular(join(dir, "checks.json")));
  if (
    review.bundle !== fingerprint(data) ||
    scenarios.some(
      (s) =>
        review.results?.[s]?.hash !== data.builds[s].hash ||
        review.results[s].rounds !== 1012 ||
        review.results[s].members !== 29 ||
        !/^[a-f0-9]{64}$/.test(review.results[s].queryDigest) ||
        ["eligible", "held", "ranked", "flags"].some(
          (k) => review.results[s][k] !== data.builds[s][k],
        ),
    )
  )
    throw Error("Missing or inconsistent query checks");
  return review;
}

// Write a complete file before linking it under its unique generation number.
// A crash before link leaves only an ignored draft. Two writers starting on
// the same head cannot both create the same link.
export function append(dir, receipt, beforeLink = () => {}) {
  const log = join(dir, "selections");
  mkdirSync(log, { recursive: true, mode: 0o700 });
  if (!lstatSync(log).isDirectory()) throw Error("Bad selection directory");
  const temp = join(log, "draft-" + randomUUID() + ".json");
  writeFileSync(temp, JSON.stringify(receipt) + "\n", {
    flag: "wx",
    mode: 0o600,
    flush: true,
  });
  beforeLink();
  linkSync(temp, join(log, String(receipt.seq).padStart(8, "0") + ".json"));
}

export function head(dir, data) {
  const log = join(dir, "selections");
  let files;
  try {
    files = readdirSync(log);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (!lstatSync(log).isDirectory()) throw Error("Bad selection directory");
  let last = null;
  for (const file of files.filter((f) => !f.startsWith("draft-")).sort()) {
    const r = json(regular(join(log, file)));
    if (
      file !== String((last?.seq ?? 0) + 1).padStart(8, "0") + ".json" ||
      r.seq !== (last?.seq ?? 0) + 1 ||
      r.parent !== (last ? fingerprint(last) : null) ||
      r.bundle !== fingerprint(data) ||
      !scenarios.includes(r.scenario) ||
      r.hash !== data.builds[r.scenario].hash
    )
      throw Error("Broken selection chain");
    last = r;
  }
  return last;
}
export async function select(dir, scenario, options = {}) {
  const data = bundle(dir);
  approval(dir, data);
  const last = head(dir, data);
  if (options.expected !== undefined && (last?.seq ?? 0) !== options.expected)
    throw Error("Stale selection");
  const session = await openVersion(dir, data, scenario);
  session.close();
  if (last?.scenario === scenario) return last;
  const receipt = {
    seq: (last?.seq ?? 0) + 1,
    parent: last ? fingerprint(last) : null,
    bundle: fingerprint(data),
    scenario,
    hash: data.builds[scenario].hash,
  };
  append(dir, receipt, options.beforeLink);
  return receipt;
}

export async function active(dir) {
  const data = bundle(dir);
  approval(dir, data);
  const current = head(dir, data);
  if (!current) throw Error("No active local website");
  return openVersion(dir, data, current.scenario);
}
export async function command(args) {
  const [mode, dir, key, arg] = args;
  if (mode === "select" && args.length === 3) return select(dir, key);
  if (mode === "rollback" && args.length === 2) {
    const data = bundle(dir),
      current = head(dir, data);
    if (!current || current.seq < 2) throw Error("No prior selection");
    const prior = json(
      regular(
        join(
          dir,
          "selections",
          String(current.seq - 1).padStart(8, "0") + ".json",
        ),
      ),
    );
    if (fingerprint(prior) !== current.parent)
      throw Error("Changed rollback target");
    return select(dir, prior.scenario, { expected: current.seq });
  }
  if (mode === "status" && args.length === 2) {
    const data = bundle(dir),
      r = head(dir, data);
    approval(dir, data);
    if (
      r &&
      (await digest(regular(join(dir, r.scenario + ".sqlite")))) !== r.hash
    )
      throw Error("Active digest mismatch");
    return r;
  }
  if (mode === "query" && args.length === 4) {
    const session = await active(dir);
    try {
      if (!Object.hasOwn(session.queries, key)) throw Error("Unknown query");
      const value = await session.queries[key](JSON.parse(arg));
      if (session.DB.errors.length) throw session.DB.errors[0];
      return { manifest: session.manifest, value };
    } finally {
      session.close();
    }
  }
  throw Error(
    "Pass select DIR SCENARIO, rollback DIR, status DIR, or query DIR METHOD JSON",
  );
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await command(process.argv.slice(2))));
