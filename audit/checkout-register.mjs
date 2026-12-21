// Render a public, aggregate-only appendix from the digest-bound comparison.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { sha } from "./checkout-sources.mjs";

export const report = "data/raw/shadow-checkout-review-2026-12-18-v1.json";
export const reviewDigest =
  "a325691f46f59dadae4c9d0812b81ff4ba3dac42abacb00c5584867a22467ed6";
const num = (n) => n.toLocaleString("en-US");
const pct = (n, d) => (d ? ((100 * n) / d).toFixed(1) + "%" : "—");
export function render(data) {
  const result = [
    "# Phase 4 · Checkout register",
    "",
    "Read the [evidence and interpretation](CHECKOUT-EVIDENCE.md) first. Each key links to its artist announcement. The route describes the public destination seen on December 18, 2026. It cannot reconstruct the options during the original sale. The app-store links went to the COSMO download page. An app shop or shop list is a general entry point.",
    "",
    "The unit of comparison is the first isolated batch of three or four cards per recipient and key. **Same** counts batches with one member throughout. **Mixed** counts the others. **Distinct** counts mixed batches in which every member differs. The reference is the expected distinct count among mixed batches under independent uniform draws with repeats allowed. It uses the exact size and roster of each sample. All 65 provisional keys remain open regardless of fit.",
    "",
  ];
  for (const [cohort, artist, title] of [
    ["recorded", null, "Recorded checkout · ARTMS 347Z"],
    ["open", "artms", "Open · ARTMS"],
    ["open", "triples", "Open · tripleS"],
    ["companion", null, "Moonshot companion · outside the 65"],
    ["scheduled", null, "Controls · member schedules"],
    ["cap", null, "Controls · duplicate protection"],
  ]) {
    const rows = data.rows.filter(
      (r) =>
        r.cohort === cohort &&
        (!artist || r.event_key.startsWith(artist + "-")),
    );
    result.push("## " + title + " (" + rows.length + ")", "");
    if (cohort === "recorded")
      result.push(
        "[The 347Z listing at " +
          data.offer.at +
          "](" +
          data.offer.source +
          ") explicitly gives random member allocation. See the [transcription](checkout-evidence.json).",
        "",
      );
    const columns = artist || ["recorded", "companion"].includes(cohort);
    result.push(
      "| Number and announcement |" +
        (columns ? " Route |" : "") +
        " Roster | Supply | Same | Mixed | Distinct | Reference |",
      "| --- |" +
        (columns ? " --- |" : "") +
        " ---: | ---: | ---: | ---: | ---: | ---: |",
    );
    for (const r of rows) {
      const parts = [
        "[" + r.event_key + "](" + r.notice + ")",
        ...(columns ? [r.link.label] : []),
        r.roster,
        num(r.supply),
        num(r.same),
        num(r.mixed),
        num(r.observed),
        r.mixed ? r.expected.toFixed(1) : "—",
      ];
      result.push("| " + parts.join(" | ") + " |");
    }
    result.push("");
  }
  result.push(
    "## Moonshot · paired numbers",
    "",
    "This second test includes every isolated multi-copy batch containing only the two listed numbers for one recipient. It includes repeat recipients. **Both** counts batches containing both numbers. **Mixed across both** also requires different members. These are mint batch sizes, with no price assignment.",
    "",
    "| Tour and numbers | Batch size | Batches | Both | Share with both | Mixed across both | All members distinct | All cards distinct |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );
  const tours = {
    "artms-moonshot-usa-latam": "US/LATAM 320Z–321Z",
    "artms-moonshot-europe": "Europe 323Z–324Z",
    "artms-moonshot-australia": "Australia 325Z–326Z",
  };
  for (const r of data.tour)
    result.push(
      "| " +
        [
          tours[r.event_slug],
          r.n,
          r.batches,
          r.both,
          pct(r.both, r.batches),
          r.both_mixed,
          r.unique_members,
          r.unique_cards,
        ].join(" | ") +
        " |",
    );
  return result.join("\n") + "\n";
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const raw = readFileSync(report, "utf8");
  if (sha(raw) !== reviewDigest) throw Error("Wrong checkout report");
  const doc = render(JSON.parse(raw)),
    dest = process.argv[2];
  if (!dest || process.argv.length !== 3)
    throw Error("Pass --check or NEW_MARKDOWN");
  if (dest === "--check") {
    if (
      doc !==
      readFileSync(
        new URL("CHECKOUT-REGISTER.md", import.meta.url),
        "utf8",
      ).replaceAll("\r\n", "\n")
    )
      throw Error("Register drift");
    console.log("Checkout register matched");
  } else writeFileSync(dest, doc, { flag: "wx" });
}
