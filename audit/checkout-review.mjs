// Offline evidence supplement. Only the dated, manually read member selector
// can resolve a checkout. Distribution statistics never set a shop rule.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { digest, reject } from "./custody.mjs";
import { inputs } from "./pack-review.mjs";
import { review, reportHash } from "./pack-aggregate.mjs";
import {
  captureFormat,
  captureHash,
  notices,
  secondaryURL,
  sha,
  snapshot,
} from "./checkout-sources.mjs";
import { deepStrictEqual } from "node:assert";

const files = {
  k: [review, reportHash],
  v: [
    "data/raw/shadow-aggregate-2026-12-18-v2.sqlite",
    "467c129a0d7bb2e3f39aaaf66255620db51bb5492b3663765ebf1720bba3c9c5",
  ],
  m: ["data/raw/shadow-member-review-2026-12-18-v1.sqlite", inputs.m[1]],
  i: ["data/raw/shadow-member-impact-2026-12-18-v1.sqlite", inputs.i[1]],
};
const routes = "data/raw/shadow-checkout-routes-2026-12-18-v1.json";
const routeHash =
  "c909fa1914539840bb54756c5800af0abcacaa3ec9416e10ab9675f3e4ccca69";
const fixture = (name) => readFileSync(new URL(name, import.meta.url), "utf8");
const evidence = JSON.parse(fixture("checkout-evidence.json"));

export function verifyOffer(offer, cards) {
  const open = Date.parse(offer.open) / 1000,
    close = Date.parse(offer.close) / 1000;
  if (
    !cards.length ||
    !(close > open) ||
    offer.member_choice !== "random" ||
    !Number.isSafeInteger(offer.usd_cents) ||
    offer.usd_cents <= 0 ||
    offer.quantity !== 1 ||
    new Set(offer.members).size !== offer.members.length ||
    cards.length !== offer.members.length ||
    new Set(cards.map((c) => c.member)).size !== cards.length ||
    cards.some(
      (c) =>
        c.event_id !== offer.event ||
        c.event_slug !== offer.campaign ||
        c.event_key !== offer.key ||
        c.artist_id !== offer.artist ||
        c.season !== offer.season ||
        c.cls !== offer.class ||
        c.collection_no !== offer.number ||
        !offer.members.includes(c.member) ||
        c.notice !== offer.announcement ||
        c.cohort !== "recorded",
    )
  )
    throw Error("Offer, account, number or roster mismatch");
  return { open, close };
}

// Uniform independent draws with replacement. Because the original sample
// was chosen for mixing, contrast all distinct with *other mixed* outcomes.
export function distinctGivenMixed(roster, n) {
  if (!Number.isSafeInteger(roster) || roster < 2 || ![3, 4].includes(n))
    throw Error("Invalid model inputs");
  if (n > roster) return 0;
  let probability = 1;
  for (let i = 1; i < n; i++) probability *= (roster - i) / roster;
  return probability / (1 - roster ** (1 - n));
}
export function model(rows, roster) {
  let same = 0,
    mixed = 0,
    observed = 0,
    expected = 0;
  for (const r of rows) {
    if (r.mixed + r.same !== r.n_wallets || r.all_distinct > r.mixed)
      throw Error("Invalid sample");
    same += r.same;
    mixed += r.mixed;
    observed += r.all_distinct;
    expected += r.mixed * distinctGivenMixed(roster, r.n);
  }
  return { same, mixed, observed, expected };
}

export async function getRoutes() {
  const src = readFileSync(snapshot, "utf8"),
    follow = readFileSync(routes, "utf8");
  if (sha(src) !== captureHash || sha(follow) !== routeHash)
    throw Error("Wrong storefront generation");
  const z = JSON.parse(src),
    f = JSON.parse(follow);
  if (
    z.format !== captureFormat ||
    z.hashes.review !== reportHash ||
    z.hashes.notices !== inputs.z[1] ||
    f.captureHash !== captureHash
  )
    throw Error("Unbound links");
  deepStrictEqual(
    z.campaigns.map(({ hop, ...ref }) => ref),
    await notices(),
  );
  const map = new Map();
  for (const c of z.campaigns) {
    const next = secondaryURL(c);
    const row = f.records.find((r) => r.slug === c.slug);
    if (
      (next ?? null) !== (row?.url ?? null) ||
      (c.hop?.url ?? null) !== c.route
    )
      throw Error("Mismatched redirect " + c.slug);
    let label;
    if (!c.route) label = "No link";
    else if (c.hop.error) label = "Unavailable";
    else if (row?.result?.host === "apps.apple.com") label = "App Store";
    else if (row?.result?.deep || c.hop.result?.host === "bxkb.adj.st")
      label = "App shop";
    else if (
      c.hop.result?.host === "shop.cosmo.fans" &&
      c.hop.result.path === "/shop/list"
    )
      label = "Shop list";
    else throw Error("Inspect new destination");
    map.set(c.slug, { label, link: c.route, forms: c.forms });
  }
  return map;
}

function check(db) {
  reject(
    db,
    `SELECT 1 WHERE (SELECT review_sha256 FROM v.pack_version) IS NOT '${reportHash}'
    OR (SELECT stage FROM v.generation) IS NOT 'sealed'
    OR (SELECT count(*) FROM target WHERE cohort='open')<>366
    OR (SELECT sum(supply) FROM target WHERE cohort='open')<>436096
    OR (SELECT count(DISTINCT event_key) FROM target WHERE cohort='open')<>65
    OR (SELECT count(DISTINCT event_key) FROM target WHERE cohort='companion')<>1
    OR (SELECT sum(supply) FROM target WHERE cohort='companion') IS NOT 3180
    OR (SELECT count(DISTINCT event_key) FROM target)<>72
    OR EXISTS (SELECT 1 FROM target t LEFT JOIN coverage c USING(card_id)
      LEFT JOIN v.policy p USING(card_id) LEFT JOIN v.releases r ON r.rid=p.rid
      LEFT JOIN v.card_totals a USING(card_id)
      WHERE c.n IS NOT t.supply OR c.n IS NOT a.supply OR c.pairs<>0
       OR t.event_key IS NOT r.slug OR p.member_id IS NOT t.member_id
       OR t.eligible IS NOT iif(t.cohort IN ('recorded','cap'),0,c.n)
       OR t.eligible240 IS NOT t.eligible
       OR (t.cohort IN ('open','companion') AND c.old_eligible<>c.n))
    OR EXISTS (SELECT 1 FROM deductions d LEFT JOIN v.artist_wallets w USING(artist_id,wallet_id)
       WHERE d.flagged+d.companion>coalesce(w.eligible,0))
    OR EXISTS (SELECT 1 FROM alternatives x LEFT JOIN i.estimates y USING(artist_id)
       WHERE (x.hold65,x.wallets65) IS NOT (y.stress,y.stress_wallets))
    OR EXISTS (SELECT 1 FROM (SELECT event_slug,sum(batches) n,sum(both) n2,sum(both_mixed) n3 FROM tour GROUP BY 1) s
       LEFT JOIN k.across_numbers a USING(event_slug) WHERE (s.n,s.n2,s.n3) IS NOT (a.batches,a.variants,a.mixed_member))
    OR (SELECT count(DISTINCT event_slug) FROM tour)<>3
    OR EXISTS (SELECT event_key,n,batches,mixed,all_distinct FROM sizes WHERE event_key IN (SELECT event_key FROM k.findings)
       EXCEPT SELECT event_key,n,batches,mixed,distinct_all FROM k.sizes)
    OR EXISTS (SELECT event_key,n,batches,mixed,distinct_all FROM k.sizes WHERE event_key IN (SELECT event_key FROM target)
       EXCEPT SELECT event_key,n,batches,mixed,all_distinct FROM sizes)`,
    "Evidence reconciliation failed",
  );
}

export async function evaluate() {
  const links = await getRoutes();
  const db = new DatabaseSync(":memory:");
  try {
    for (const [name, [path, hash]] of Object.entries(files)) {
      const uri = frozenSource(path);
      if ((await digest(path)) !== hash)
        throw Error("Unrecognized input " + name);
      db.prepare("ATTACH DATABASE ? AS " + name).run(uri);
    }
    db.exec(
      "PRAGMA temp_store=MEMORY;PRAGMA m.mmap_size=512000000;PRAGMA v.mmap_size=1073741824",
    );
    db.exec(fixture("checkout.sql"));
    check(db);
    const all = (sql) => db.prepare(sql).all();
    if (evidence.version !== 1 || evidence.offers.length !== 1)
      throw Error("Unexpected offer version");
    const [offer] = evidence.offers;
    const cards = all(
      "SELECT * FROM target WHERE cohort='recorded' ORDER BY member",
    );
    const { open, close } = verifyOffer(offer, cards);
    const observed = db
      .prepare(
        `SELECT count(*) n,min(at) start,max(at) end,sum(at<? OR at>=?) outside,
      sum(wallet_mints=1) singles,count(distinct wallet_id) recipients,sum(role<>1) other_roles
      FROM obs WHERE cohort='recorded'`,
      )
      .get(open, close);
    if (observed.n !== 28530 || observed.other_roles)
      throw Error("Unexpected 347Z supply");
    const batches = Object.groupBy(
      all("SELECT * FROM sizes ORDER BY event_key,n"),
      (r) => r.event_key,
    );
    const samples = Object.groupBy(
      all("SELECT * FROM sample ORDER BY event_key,n"),
      (r) => r.event_key,
    );
    const rows =
      all(`SELECT event_key,event_slug,cohort,notice,count(DISTINCT member_id) roster,
      sum(supply) supply,sum(eligible) eligible,min(first_at) first_at,max(last_at) last_at
      FROM target JOIN coverage USING(card_id) GROUP BY event_key ORDER BY event_key`).map(
        (r) => {
          const sizes = batches[r.event_key] ?? [],
            sample = samples[r.event_key] ?? [];
          if (
            !sizes.length ||
            (!links.has(r.event_slug) &&
              !["cap", "scheduled"].includes(r.cohort))
          )
            throw Error("Missing evidence " + r.event_key);
          return {
            ...r,
            link: links.get(r.event_slug) ?? null,
            sizes,
            sample,
            ...model(sample, r.roster),
          };
        },
      );
    return {
      format: "objekt-stats/checkout-review/1",
      status: "incomplete",
      hashes: {
        ...Object.fromEntries(Object.entries(files).map(([k, v]) => [k, v[1]])),
        capture: captureHash,
        follow: routeHash,
        notices: inputs.z[1],
        terms: sha(fixture("checkout-evidence.json")),
        checks: sha(fixture("checkout.sql")),
        reviewer: sha(fixture("checkout-review.mjs")),
      },
      offer,
      observed,
      rows,
      tour: all("SELECT * FROM tour ORDER BY event_slug,n"),
      alternatives: all("SELECT * FROM alternatives ORDER BY artist_id"),
    };
  } finally {
    db.close();
  }
}

export function summarize(data) {
  return Object.entries(Object.groupBy(data.rows, (r) => r.cohort)).map(
    ([cohort, group]) => {
      const sum = (k) => group.reduce((s, r) => s + r[k], 0);
      return {
        cohort,
        keys: group.length,
        supply: sum("supply"),
        eligible: sum("eligible"),
        same: sum("same"),
        mixed: sum("mixed"),
        observed: sum("observed"),
        expected: sum("expected").toFixed(1),
      };
    },
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [cmd, file] = process.argv.slice(2);
  if (!file || process.argv.length !== 4 || !["build", "check"].includes(cmd))
    throw Error("Pass build NEW_JSON or check REPORT");
  const data = await evaluate();
  if (cmd === "build")
    writeFileSync(file, JSON.stringify(data, null, 2) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
  else
    deepStrictEqual(
      JSON.parse(readFileSync(file, "utf8")),
      JSON.parse(JSON.stringify(data)),
    );
  console.table(summarize(data));
  console.log(data.observed);
  console.table(data.alternatives);
}
