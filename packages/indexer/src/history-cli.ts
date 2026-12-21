import { resolve } from "node:path";
import { existsSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import {
  networks,
  openLedger,
  type Source,
  type Span,
} from "./history-ledger.js";
import { scanHistory } from "./history-scan.js";
import {
  createReview,
  openReview,
  probeOwners,
  probeMetadata,
} from "./history-probe.js";

// The legacy index is a frozen offline source. Immutable reads also avoid
// creating or changing the original SQLite shared-memory sidecar.
export function frozenSource(file: string) {
  if (
    ["-wal", "-journal"].some(
      (suffix) => existsSync(file + suffix) && statSync(file + suffix).size,
    )
  )
    throw Error("Use a consistent closed snapshot without pending writes");
  return pathToFileURL(file).href + "?mode=ro&immutable=1";
}

function targetSpans(file: string, legacy: string, source: Source): Span[] {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.prepare("ATTACH DATABASE ? AS legacy").run(frozenSource(legacy));
    const rows = db
      .prepare(
        `
      SELECT earlier_block AS height FROM targets WHERE cohort='abstract_sample' AND ?='abstract'
      UNION
      SELECT s.block_number FROM targets t CROSS JOIN legacy.raw_spins s ON s.token_id=t.token_id
        WHERE s.chain=? AND (s.chain='abstract' OR t.artist=?)
    `,
      )
      .all(source, networks[source].chain, source.slice("polygon-".length));
    return rows.map((r) => ({
      from_block: Number(r.height),
      to_block: Number(r.height),
    }));
  } finally {
    db.close();
  }
}

export async function probeCommand(root: string, args: Map<string, string>) {
  for (const [key, value] of args) {
    if (
      !["out", "resume", "source", "ledger", "review"].includes(key) ||
      !value ||
      value === "true"
    )
      throw Error("Unknown or incomplete option --" + key);
  }
  const out = args.get("out"),
    resume = args.get("resume"),
    source = args.get("source") as Source | "metadata";
  const logs = args.get("ledger"),
    lineage = args.get("review");
  if (out && logs && lineage && !resume && !source) {
    console.log(
      createReview(
        resolve(root, logs),
        resolve(root, lineage),
        resolve(root, out),
      ),
    );
    return;
  }
  if (
    !resume ||
    out ||
    logs ||
    lineage ||
    (source !== "metadata" && !Object.hasOwn(networks, source))
  )
    throw Error(
      "Pass --ledger LEDGER --review LINEAGE --out NEW, or --resume REVIEW --source CONTRACT|metadata",
    );
  const db = openReview(resolve(root, resume));
  try {
    console.log(
      source === "metadata"
        ? await probeMetadata(db)
        : await probeOwners(db, source),
    );
  } finally {
    db.close();
  }
}

function reviewSpans(file: string, source: Source): Span[] {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows =
      source === "base"
        ? db
            .prepare(
              `SELECT DISTINCT block_number FROM base_lineage WHERE prior_chain IS NOT NULL`,
            )
            .all()
        : db
            .prepare(
              `SELECT prior_block AS block_number FROM base_lineage WHERE prior_chain=?
        AND (?='abstract' OR prior_artist=?)
        UNION SELECT block_number FROM legacy_review WHERE unresolved AND chain=?`,
            )
            .all(
              networks[source].chain,
              source,
              source.slice("polygon-".length),
              networks[source].chain,
            );
    return rows.map((r) => ({
      from_block: Number(r.block_number),
      to_block: Number(r.block_number),
    }));
  } finally {
    db.close();
  }
}

export async function scanCommand(root: string, args: Map<string, string>) {
  const source = args.get("source") as Source;
  const stream = args.get("stream") ?? "all";
  const file = args.get("out") ?? args.get("resume");
  const review = args.get("review");
  const targets = args.get("targets");
  for (const key of args.keys())
    if (
      ![
        "source",
        "out",
        "resume",
        "review",
        "targets",
        "legacy",
        "from",
        "to",
        "chunk",
        "workers",
        "stream",
        "replay",
      ].includes(key)
    )
      throw Error("Unknown option --" + key);
  if (
    !Object.hasOwn(networks, source) ||
    !file ||
    file === "true" ||
    args.has("out") === args.has("resume") ||
    (args.has("replay") &&
      (args.get("replay") !== "true" ||
        !args.has("resume") ||
        !!review ||
        !!targets)) ||
    !["mint", "spin", "all"].includes(stream) ||
    (review && targets) ||
    (!targets && args.has("legacy")) ||
    (review || targets
      ? args.has("from") || args.has("to")
      : !args.has("from") || !args.has("to"))
  )
    throw Error(
      "Use --out NEW or --resume LEDGER, --source base|abstract|polygon-triples|polygon-artms and --from N --to N, --review LINEAGE or --targets OWNERS",
    );
  const spans = targets
    ? targetSpans(
        resolve(root, targets),
        resolve(root, args.get("legacy") ?? "data/raw/indexer.sqlite"),
        source,
      )
    : review
      ? reviewSpans(resolve(root, review), source)
      : [
          {
            from_block: Number(args.get("from")),
            to_block: Number(args.get("to")),
          },
        ];
  const db = openLedger(resolve(root, file), args.has("resume"));
  try {
    let pages = 0,
      events = 0;
    const stats = await scanHistory(db, {
      source,
      spans,
      stream: stream as "mint" | "spin" | "all",
      replay: args.has("replay"),
      chunk: Number(args.get("chunk") ?? 5000),
      workers: Number(args.get("workers") ?? 2),
      progress(page) {
        events += page.events.length;
        if (++pages % 50 === 0 || pages === 1)
          console.log({ source, pages, events, lastPageEnd: page.to_block });
      },
    });
    console.log({ ...stats, eventsRead: events });
  } finally {
    db.close();
  }
}
