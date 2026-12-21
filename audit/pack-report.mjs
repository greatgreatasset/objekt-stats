import { readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { digest } from "./custody.mjs";
import { baseline, inputs } from "./pack-review.mjs";
import { review, reportHash } from "./pack-aggregate.mjs";

export async function evaluate() {
  const db = new DatabaseSync(":memory:");
  try {
    for (const [name, file, expected] of [
      ["a", baseline, inputs.a[1]],
      ["m", "data/raw/shadow-member-review-2026-12-18-v1.sqlite", inputs.m[1]],
      ["k", review, reportHash],
    ]) {
      const uri = frozenSource(file);
      if ((await digest(file)) !== expected)
        throw Error("Wrong affinity source " + name);
      db.prepare("ATTACH DATABASE ? AS " + name).run(uri);
    }
    db.exec(
      "PRAGMA temp_store=MEMORY; PRAGMA a.mmap_size=2147418112; PRAGMA m.mmap_size=536870912",
    );
    db.exec(
      readFileSync(new URL("pack-affinity.sql", import.meta.url), "utf8"),
    );
    const rows = db
      .prepare(
        `WITH sample AS (
       SELECT event_key,event_slug,reason,notice,count(*) roster FROM targets GROUP BY 1
     ), mode AS (
       SELECT *,row_number() OVER(PARTITION BY event_key ORDER BY batches DESC,n) pos FROM k.sizes
     )
     SELECT s.*,a.recipients,a.matched,a.expected,r.wallets,r.repeated,r.expected AS repeat_expected,
       f.scope,f.supply,f.eligible,f.note,f.reference,f.hold,b.n,b.batches,b.distinct_all,
       c.expected AS full_cards,c.members,c.units
     FROM sample s LEFT JOIN affinity a USING(event_key) LEFT JOIN k.repeat_singles r USING(event_key)
       LEFT JOIN k.findings f USING(event_key) LEFT JOIN mode b ON b.event_key=s.event_key AND b.pos=1
       JOIN k.campaigns c ON c.slug=s.event_slug
     ORDER BY s.event_key`,
      )
      .all();
    const solos = db
      .prepare(
        `SELECT event_slug,d.notice,member_id,group_concat(collection_no, ', ' ORDER BY collection_no) numbers,
       count(DISTINCT event_key) groups,sum(eligible) n,c.expected
       FROM k.reviewed d JOIN k.campaigns c USING(event_id) WHERE d.roster_members=1
       GROUP BY d.event_id ORDER BY member_id,event_slug`,
      )
      .all();
    if (rows.length !== 96 || solos.length !== 69)
      throw Error("Incomplete report");
    return { rows, solos };
  } finally {
    db.close();
  }
}
const num = (n) => n.toLocaleString("en-US");
const link = (slug, notice) =>
  "[" +
  slug +
  "](https://apollo.cafe/events/" +
  slug +
  ") · [Post](" +
  notice +
  ")";
const ratio = (n, d, e) =>
  d ? num(n) + "/" + num(d) + " (" + e.toFixed(1) + ")" : "—";
export function render({ rows, solos }) {
  const out = [
    "# Phase 4 · Pack evidence by release",
    "",
    "See the [findings and limits](PACK-EVIDENCE.md). Source links open the campaign catalog and the original release post. Extra evidence links point to the applicable graphic or a separate account of the terms. The catalog and individual card metadata share a provider.",
    "",
    "The key identifies the artist, season, class and number. **Cards** gives the number on this key and the total across the catalog event, including other classes, rewards and units. **Supply** preserves v1 observations. **Hold** means the entire key leaves the v2 estimate for this comparison. **Open** means the old shop inference remains provisional. **Disputed** was already excluded.",
    "",
    "**Batch** shows the most common isolated multi-copy size, followed by the number with all members distinct over all batches at that size. **Repeat** compares the first two separate single deliveries. **Prior** compares the first single delivery with that address’s earliest eligible seasonal FCO for the artist before launch, if the member was available. Both show same-member matches over usable pairs, with the expected count after shuffling outcomes in parentheses. A dash means no sample. The tests describe delivery patterns and cannot establish purchase intent.",
    "",
  ];
  for (const [scope, title] of [
    ["flagged", "78 high-mixing groups"],
    ["held", "12 held shop keys"],
    ["disputed", "ARTMS Divine01 347Z"],
  ]) {
    out.push(
      "## " + title,
      "",
      "| Key | Catalog and notice | Cards | Supply | Batch | Repeat | Prior | V2 | Evidence |",
      "| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |",
    );
    for (const r of rows.filter((x) => x.scope === scope))
      out.push(
        "| " +
          [
            r.event_key,
            link(r.event_slug, r.notice),
            r.roster + " / " + r.full_cards,
            num(r.supply),
            r.n + " × " + num(r.distinct_all) + "/" + num(r.batches),
            ratio(r.repeated, r.wallets, r.repeat_expected),
            ratio(r.matched, r.recipients, r.expected),
            r.hold ? "Hold" : scope === "disputed" ? "Disputed" : "Open",
            r.note + (r.reference ? " [Source](" + r.reference + ")" : ""),
          ].join(" | ") +
          " |",
      );
    out.push("");
  }
  out.push(
    "## Member-specific comparison",
    "",
    "These five ARTMS keys have member-by-member descriptions. The Birth announcement provides independent member schedules.",
    "",
    "| Key | Catalog and notice | Prior |",
    "| --- | --- | --- |",
  );
  for (const r of rows.filter((x) => x.reason === "control"))
    out.push(
      "| " +
        [
          r.event_key,
          link(r.event_slug, r.notice),
          ratio(r.matched, r.recipients, r.expected),
        ].join(" | ") +
        " |",
    );
  out.push(
    "",
    "## 69 one-member catalog events",
    "",
    "A single announcement can advertise several people. Separate event identifiers, classes and member records determine these 74 comparison groups. A one-member catalog entry does not prove a payment or a separate checkout.",
    "",
    "| Member | Catalog and notice | Reviewed numbers | Catalog cards | Groups | Candidates |",
    "| --- | --- | --- | ---: | ---: | ---: |",
  );
  for (const r of solos)
    out.push(
      "| " +
        [
          r.member_id,
          link(r.event_slug, r.notice),
          r.numbers,
          r.expected,
          r.groups,
          num(r.n),
        ].join(" | ") +
        " |",
    );
  return out.join("\n") + "\n";
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const data = await evaluate(),
    doc = render(data),
    file = process.argv[2];
  if (file === "--check") {
    if (
      doc !==
      readFileSync(
        new URL("PACK-REGISTER.md", import.meta.url),
        "utf8",
      ).replaceAll("\r\n", "\n")
    )
      throw Error("Report drift");
  } else if (file) writeFileSync(file, doc, { flag: "wx" });
  const totals = Object.entries(Object.groupBy(data.rows, (r) => r.reason)).map(
    ([key, group]) => {
      const sum = (k) => group.reduce((s, r) => s + (r[k] ?? 0), 0);
      return {
        key,
        groups: group.length,
        usable: sum("recipients"),
        matches: sum("matched"),
        expected: sum("expected").toFixed(1),
      };
    },
  );
  console.table(totals);
}
