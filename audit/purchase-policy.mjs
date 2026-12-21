// Offline, versioned purchase *estimates*. These labels never prove payment.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { loadCurationData } from "../packages/db/src/curation/loader.ts";
import {
  inferAutoRoundGroup,
  normalizeMemberLookupKey,
} from "../packages/indexer/src/aggregate.ts";
import {
  makeApolloDropKey,
  KNOWN_RANDOM_PACK_DROPS,
} from "../packages/stats/src/apollo.ts";
import { seasonalFcoEdition, isSpinOutput } from "../packages/stats/src/fco.ts";

export function policyInputs(path = "data/raw/apollo-drop-metadata.json") {
  const { artists, roundsByArtist } = loadCurationData();
  const raw = readFileSync(path, "utf8");
  const drops = JSON.parse(raw.trim()).flatMap((part) => part.results);
  return { artists, roundsByArtist, drops };
}

// A cached drop key lacks member-specific evidence. Always retain both
// sides of a disagreement, including the curated mechanic and price.
export function policyResolver({ artists, roundsByArtist, drops }) {
  const lookup = new Map(),
    cache = new Map();
  for (const a of artists)
    for (const m of a.members) {
      for (const name of [m.name, m.cosmoName, m.fullName, m.code].filter(
        Boolean,
      )) {
        const k = a.id + ":" + normalizeMemberLookupKey(name);
        if (lookup.has(k) && lookup.get(k) !== m.id)
          throw Error("Ambiguous member alias " + k);
        lookup.set(k, m.id);
      }
    }
  for (const d of drops) {
    const k = makeApolloDropKey(d.artist_id, d.season, d.collection_no);
    if (cache.has(k)) throw Error("Duplicate cached drop " + k);
    cache.set(k, d);
  }
  return (c) => {
    const {
      artist_id: artist,
      season,
      objekt_class: objektClass,
      collection_no: collectionNo,
      on_offline: onOffline,
    } = c;
    const member =
      lookup.get(artist + ":" + normalizeMemberLookupKey(c.member)) ?? null;
    const matches = (roundsByArtist[artist] ?? []).filter((r) => {
      const m = r.collectionMatchers;
      return (
        m.seasons.includes(season) &&
        m.collectionNos.includes(collectionNo) &&
        (!m.memberIds || m.memberIds.includes(member)) &&
        r.onOffline === onOffline &&
        (r.objektClass === "Mixed" || r.objektClass === objektClass)
      );
    });
    if (matches.length > 1)
      throw Error("Overlapping curation: " + c.collection_id);
    const curated = matches[0];
    const auto = inferAutoRoundGroup(
      artist,
      season,
      objektClass,
      collectionNo,
      onOffline,
    );
    const key = makeApolloDropKey(artist, season, collectionNo);
    const drop = cache.get(key);
    const provenance = drop?.provenance_class ?? "unknown";
    const special =
      KNOWN_RANDOM_PACK_DROPS[key] ??
      (/\bblind\s+(?:pack|dco|objekt)|\brandom\s+pack\b/i.test(
        drop?.event_name ?? "",
      )
        ? "random_pack"
        : null);
    const card = { objektClass, collectionNo, onOffline };
    const edition = seasonalFcoEdition(card);
    if (c.seasonal_edition !== edition)
      throw Error("Changed seasonal FCO definition");
    const tracked = artist === "triples" || artist === "artms";
    const distribution =
      provenance === "pass_plus"
        ? "subscription"
        : provenance === "free_reward" || drop?.is_free_distribution
          ? "reward"
          : (special ??
            (provenance === "dual_distribution"
              ? "dual_distribution"
              : provenance === "physical_merch"
                ? "physical_merch"
                : null));
    let basis;
    if (!tracked) basis = "outside_scope";
    else if (onOffline !== "online") basis = "physical_scan";
    else if (curated && curated.saleMechanic !== "member_select")
      basis = curated.saleMechanic;
    else if (
      curated?.includeInPopularity === false ||
      curated?.unitPriceUsd === 0
    )
      basis = "curated_exclusion";
    else if (edition) basis = "seasonal";
    else if (curated && distribution) basis = "conflict";
    else if (curated) basis = "curated_select";
    else if (auto.saleMechanic === "reward") basis = "reward";
    else if (distribution) basis = distribution;
    else if (provenance !== "shop_paid") basis = "unverified";
    else if (auto.saleMechanic === "unit_select") basis = "unit_select";
    else if (
      auto.saleMechanic === "member_select" &&
      drop?.event_type === "shop"
    )
      basis = "shop_inferred";
    else basis = "unverified";
    const selectable = ["seasonal", "curated_select", "shop_inferred"].includes(
      basis,
    );
    if (selectable && !member) basis = "unmapped_member";
    // Preserve class scopes for untracked artists, even with numeric codes
    // that the site's artist-specific auto grouper would read as DCOs.
    const slug = tracked
      ? (curated?.slug ?? auto.slug)
      : key + "|" + objektClass;
    return {
      member,
      slug,
      basis,
      provenance,
      special,
      curated: curated ?? null,
      event: drop?.event_name ?? null,
      dropKey: key,
      eligible: Number(selectable && !!member),
      output: Number(tracked && isSpinOutput(card)),
      tracked: Number(tracked),
    };
  };
}

export function loadPolicy(db, inputs) {
  const resolve = policyResolver(inputs);
  const fingerprint = createHash("sha256")
    .update(JSON.stringify(inputs))
    .digest("hex");
  db.exec(`
    CREATE TABLE policy_inputs(hash TEXT,curation TEXT,apollo TEXT);
    CREATE TABLE releases(rid INTEGER PRIMARY KEY,slug TEXT NOT NULL UNIQUE,artist_id TEXT NOT NULL);
    CREATE TABLE policy(card_id INTEGER PRIMARY KEY,rid INTEGER NOT NULL,member_id TEXT,basis TEXT NOT NULL,
      provenance TEXT,known_mechanic TEXT,drop_key TEXT,event_name TEXT,curated_mechanic TEXT,curated_include INTEGER,
      curated_price REAL,eligible INTEGER NOT NULL,spin_output INTEGER NOT NULL,tracked INTEGER NOT NULL) STRICT;
  `);
  db.prepare("INSERT INTO policy_inputs VALUES(?,?,?)").run(
    fingerprint,
    JSON.stringify({ artists: inputs.artists, rounds: inputs.roundsByArtist }),
    JSON.stringify(inputs.drops),
  );
  const put = db.prepare(
    "INSERT INTO policy VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  const add = db.prepare("INSERT INTO releases(slug,artist_id) VALUES(?,?)");
  const ids = new Map();
  for (const c of db.prepare("SELECT * FROM cards ORDER BY card_id").all()) {
    const p = resolve(c),
      r = p.curated;
    if (!ids.has(p.slug))
      ids.set(p.slug, add.run(p.slug, c.artist_id).lastInsertRowid);
    put.run(
      c.card_id,
      ids.get(p.slug),
      p.member,
      p.basis,
      p.provenance,
      p.special,
      p.dropKey,
      p.event,
      r?.saleMechanic ?? null,
      r?.includeInPopularity === undefined
        ? null
        : Number(r.includeInPopularity),
      r?.unitPriceUsd ?? null,
      p.eligible,
      p.output,
      p.tracked,
    );
  }
  if (
    db
      .prepare(
        `SELECT 1 FROM policy p JOIN cards c USING(card_id) JOIN releases r USING(rid)
    WHERE c.artist_id<>r.artist_id LIMIT 1`,
      )
      .get()
  )
    throw Error("Mixed release artists");
  return fingerprint;
}
