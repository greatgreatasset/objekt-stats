// Public leads only. Never send card, transaction, account or wallet data.
// Redirects are evidence of how notices route today, not historical terms.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { setTimeout as pause } from "node:timers/promises";
import { createHash } from "node:crypto";
import { digest } from "./custody.mjs";
import { inputs } from "./pack-review.mjs";
import { review, reportHash } from "./pack-aggregate.mjs";
import { frozenSource } from "../packages/indexer/src/history-cli.ts";
import { announcement } from "./pack-sources.mjs";

export const captureFormat = "objekt-stats/checkout-capture/1";
export const sources = "data/raw/shadow-pack-sources-2026-12-18-v1.sqlite";
export const snapshot = "data/raw/shadow-checkout-sources-2026-12-18-v1.json";
export const captureHash =
  "577372340cfc6cbd5d9ca7e1068f9c7b83f0db484f967dcd2b6e5c1d68a7379d";
export const focus = "('unresolved','badge_offer')";
export const sha = (text) => createHash("sha256").update(text).digest("hex");

export function shopLink(url) {
  if (/^https?:\/\/bit\.ly\/[A-Za-z0-9]{7}$/.test(url))
    return url.replace("http:", "https:");
  if (
    [
      "https://link.mod-haus.com/cosmo-download_x",
      "https://shop.cosmo.fans/",
    ].includes(url)
  )
    return url;
  return null;
}

export async function notices() {
  const db = new DatabaseSync(":memory:");
  try {
    for (const [name, path, hash] of [
      ["k", review, reportHash],
      ["z", sources, inputs.z[1]],
    ]) {
      const uri = frozenSource(path);
      if ((await digest(path)) !== hash)
        throw Error("Wrong frozen notice source");
      db.prepare("ATTACH DATABASE ? AS " + name).run(uri);
    }
    db.exec("PRAGMA query_only=ON");
    const posts = db
      .prepare(
        "SELECT DISTINCT slug,notice FROM k.findings WHERE basis IN " +
          focus +
          " ORDER BY slug",
      )
      .all();
    if (posts.length !== 45) throw Error("Unexpected campaigns");
    const get = db.prepare(
      "SELECT body FROM z.latest WHERE kind='notice' AND ref=? AND status=200",
    );
    return posts.map(({ slug, notice }) => {
      const { body } = get.get(notice);
      announcement(notice, body);
      const links = JSON.parse(body)
        .tweet.raw_text.facets.filter((f) => f.type === "url")
        .map((f) => f.replacement);
      const routes = links.map(shopLink).filter(Boolean);
      if (routes.length > 1) throw Error("Ambiguous campaign route " + slug);
      return {
        slug,
        notice,
        route: routes[0] ?? null,
        forms: links.filter((u) => /^https?:\/\/forms\.gle\//.test(u)),
      };
    });
  } finally {
    db.close();
  }
}

export function landing(location, from) {
  if (!location) return null;
  const dest = new URL(location, from);
  if (!["http:", "https:"].includes(dest.protocol))
    throw Error("Unexpected redirect");
  return {
    host: dest.hostname,
    path: dest.pathname,
    artist: dest.searchParams.get("artist"),
    fields: [...new Set(dest.searchParams.keys())].sort(),
  };
}
async function read(url, parse) {
  const checkedAt = new Date().toISOString();
  try {
    const response = await fetch(url, {
      redirect: "manual",
      headers: { "accept-language": "en" },
      signal: AbortSignal.timeout(18000),
    });
    const body = await response.text();
    return {
      url,
      checkedAt,
      status: response.status,
      hash: sha(body),
      result: parse(body, response),
    };
  } catch (err) {
    return { url, checkedAt, error: err.name };
  }
}
async function current(artist) {
  const url =
    "https://api.cosmo.fans/bff/v3/products?artistId=" +
    artist +
    "&take=100&skip=0&platform=web&paymentKind=toss-payment";
  return read(url, (body, r) => {
    if (!r.ok) return null;
    const { items, count } = JSON.parse(body);
    if (
      !items.length ||
      count !== items.length ||
      items.some((x) => x.artistId.toLowerCase() !== artist)
    )
      throw Error("Incomplete listings");
    return items.map(
      ({
        id,
        kind,
        season,
        opensAt,
        closeAt,
        thumbnailTitle,
        thumbnailSubTitle,
        description,
        productSkus,
      }) => ({
        id,
        kind,
        season,
        opensAt,
        closeAt,
        thumbnailTitle,
        thumbnailSubTitle,
        description,
        quantities: productSkus.map((s) => s.quantity),
      }),
    );
  });
}
export function archiveResult(body, response) {
  if (!response.ok) return null;
  const raw = body.trim();
  const rows = raw.startsWith("[")
    ? JSON.parse(raw).filter(([time]) => time !== "timestamp")
    : raw
        .split("\n")
        .filter(Boolean)
        .map((s) => JSON.parse(s))
        .map((x) => [x.timestamp, x.url]);
  if (
    !Array.isArray(rows) ||
    rows.some(([time, u]) => !/^\d{14}$/.test(time) || !u)
  )
    throw Error("Unexpected archive response");
  return rows.map(([time, u]) => ({ time, ...landing(u) }));
}
async function capture(out) {
  const campaigns = await notices();
  for (const c of campaigns) {
    if (!c.route) continue;
    c.hop = await read(c.route, (_, r) =>
      landing(r.headers.get("location"), c.route),
    );
    await pause(350);
  }
  const listings = await Promise.all(["artms", "triples"].map(current));
  const archives = [];
  for (const path of [
    "api.cosmo.fans/bff/v3/products",
    "shop.cosmo.fans/en/shop/detail/",
    "shop.cosmo.fans/ko/shop/detail/",
    "shop.cosmo.fans/shop/detail/",
  ]) {
    const record = await read(
      "https://web.archive.org/cdx/search/cdx?url=" +
        encodeURIComponent(path) +
        "*&output=json&fl=timestamp,original&filter=statuscode:200&limit=1000",
      archiveResult,
    );
    archives.push(record);
    if (record.status === 429) break;
    await pause(2500);
  }
  const result = {
    format: captureFormat,
    hashes: { review: reportHash, notices: inputs.z[1] },
    campaigns,
    listings,
    archives,
  };
  writeFileSync(out, JSON.stringify(result, null, 2) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  console.log(
    "Campaigns",
    campaigns.length,
    "listings",
    listings.map((r) => r.result?.length ?? r.error ?? r.status),
    "archives",
    archives.map((r) => [r.status, r.result?.length, r.error]),
  );
  console.table(
    Object.entries(
      Object.groupBy(
        campaigns,
        (c) =>
          c.hop?.result?.host ?? c.hop?.status ?? c.hop?.error ?? "no link",
      ),
    ).map(([host, rows]) => ({ host, n: rows.length })),
  );
}
export function secondaryURL(c) {
  const dest = c.hop?.result;
  if (
    dest?.host === "officialcosmo.onelink.me" &&
    /^\/DAxI\/[a-zA-Z0-9]{8}$/.test(dest.path) &&
    !dest.fields.length
  )
    return "https://officialcosmo.onelink.me" + dest.path;
  if (dest?.host === "app.adjust.com" && shopLink(c.route))
    return shopLink(c.route);
  return null;
}
async function follow(out) {
  const contents = readFileSync(snapshot, "utf8");
  if (sha(contents) !== captureHash) throw Error("Unexpected redirect capture");
  const records = [];
  for (const c of JSON.parse(contents).campaigns) {
    const url = secondaryURL(c);
    if (!url) continue;
    const record = await read(url, (body, r) => {
      const target = r.headers.get("location");
      if (!target) return null;
      const p = new URL(target, url);
      const deep = p.searchParams.get("deep_link");
      if (deep && /^cosmo:\/\/[A-Za-z]+\/shop$/.test(deep)) return { deep };
      return landing(target, url);
    });
    records.push({ slug: c.slug, ...record });
    await pause(500);
  }
  writeFileSync(out, JSON.stringify({ captureHash, records }, null, 2) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  console.log(records.length, [
    ...new Set(
      records.map(
        (r) => r.result?.host ?? r.result?.deep ?? r.error ?? r.status,
      ),
    ),
  ]);
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (
    process.argv.length !== 4 ||
    !["capture", "follow"].includes(process.argv[2])
  )
    throw Error("Pass capture NEW_JSON or follow NEW_JSON");
  await (process.argv[2] === "capture" ? capture : follow)(process.argv[3]);
}
