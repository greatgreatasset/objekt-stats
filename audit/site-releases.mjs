import { inferAutoRoundGroup } from "../packages/indexer/src/aggregate.ts";
import {
  computeArtistSeriesStats,
  computeSingleRoundMetrics,
} from "../packages/stats/src/metrics.ts";
import { slugify } from "./site-template.mjs";
import { reject } from "./custody.mjs";

// Keep the source key for joins, event IDs and chronological tie breaks.
// A slash in an audit key would otherwise turn one URL parameter into paths.
export function webSlug(r) {
  if (!r.original.includes("/")) return r.original;
  if (!r.event_slug || !r.original.endsWith("/" + r.event_id))
    throw Error("Missing split event identity");
  const event = slugify(r.event_slug);
  if (r.original.startsWith("solo/")) {
    const suffix = r.cls === "Double" ? "" : "-" + slugify(r.cls);
    return (
      r.artist_id + "-" + r.season.toLowerCase() + "-solo-" + event + suffix
    );
  }
  return r.original.split("/")[0] + "-" + event;
}
export function mechanic(r) {
  if (r.held) return "unverified";
  if (r.members === 1) return "solo_select";
  if (r.members > 1) return "member_select";
  if (r.original === "artms-divine01-dco-347z") return "random_pack";
  if (
    [
      "physical_scan",
      "subscription",
      "reward",
      "unit_random",
      "random_pack",
    ].includes(r.basis)
  )
    return r.basis;
  if (
    ["hold_holder_bonus", "hold_match_bonus", "hold_knockout_bonus"].includes(
      r.basis,
    )
  )
    return "reward";
  if (r.basis === "hold_random_haus") return "random_pack";
  if (
    r.basis === "dual_distribution" ||
    r.basis.startsWith("hold_mixed") ||
    r.basis === "hold_member_compensation"
  )
    return "mixed";
  return "unverified";
}

export function releasePlan(db, scenario) {
  db.exec(`CREATE TABLE site_releases(
    rid INTEGER PRIMARY KEY,original TEXT NOT NULL UNIQUE,slug TEXT NOT NULL UNIQUE,
    basis TEXT NOT NULL,cohort TEXT,held INTEGER NOT NULL,roster INTEGER NOT NULL,
    supply INTEGER NOT NULL,recipients INTEGER NOT NULL,paired INTEGER NOT NULL,
    eligible INTEGER NOT NULL,wallets INTEGER NOT NULL,eligible240 INTEGER NOT NULL,wallets240 INTEGER NOT NULL) STRICT;`);
  const list = db
    .prepare(
      `
    WITH groups AS (
      SELECT s.rid,min(s.basis) basis,min(c.season) season,min(c.objekt_class) cls,min(c.on_offline) channel,
        min(c.collection_no) number,min(s.event_id) event_id,min(s.event_slug) event_slug,min(s.event_name) event_name,
        count(distinct c.member_id) roster,count(distinct s.event_id) events,count(distinct s.basis) rules,
        count(distinct c.objekt_class) classes,count(distinct c.season) seasons,count(distinct c.on_offline) channels
      FROM site_cards s JOIN collections c USING(slug) GROUP BY 1
    )
    SELECT t.*,t.slug original,g.*,x.cohort FROM a.release_totals t JOIN groups g USING(rid)
      LEFT JOIN f.exclusions x USING(rid) ORDER BY t.first_day,t.slug`,
    )
    .all();
  const insert = db.prepare(
    "INSERT INTO site_releases VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  for (const r of list) {
    if (
      r.events > 1 ||
      r.classes !== 1 ||
      r.rules !== 1 ||
      r.seasons !== 1 ||
      r.channels !== 1
    )
      throw Error("Ambiguous release " + r.original);
    r.slug = webSlug(r);
    if (!/^[a-z0-9-]+$/.test(r.slug)) throw Error("Unsafe slug " + r.slug);
    r.held = Number(
      scenario !== "baseline" &&
        (r.cohort === "open" ||
          (scenario === "joint" && r.cohort === "companion")),
    );
    if (r.held)
      r.eligible = r.wallets = r.members = r.eligible240 = r.wallets240 = 0;
    insert.run(
      r.rid,
      r.original,
      r.slug,
      r.basis,
      r.cohort,
      r.held,
      r.roster,
      r.supply,
      r.recipients,
      r.paired,
      r.eligible,
      r.wallets,
      r.eligible240,
      r.wallets240,
    );
  }
  db.exec(`UPDATE site_cards SET eligible=0,eligible240=0,wallets=0,eligible_spins=0
    WHERE rid IN (SELECT rid FROM site_releases WHERE held);`);
  return list;
}

export function releaseRows(db, list, curation) {
  const bySlug = new Map(
    Object.values(curation.roundsByArtist)
      .flat()
      .map((r) => [r.slug, r]),
  );
  const add =
    db.prepare(`INSERT INTO sale_rounds(slug,artist_id,title,season,objekt_class,on_offline,
    sale_mechanic,start_at,end_at,unit_price_usd,total_mints,unique_buyers,participating_members,
    include_in_popularity,is_auto_detected,notes,apollo_event_slug,apollo_event_name)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const r of list) {
    const curated = bySlug.get(r.original),
      kind = mechanic(r);
    const fallback = inferAutoRoundGroup(
      r.artist_id,
      r.season,
      r.cls,
      r.number,
      r.channel,
    );
    const title =
      curated?.title ??
      (r.event_name
        ? r.members === 1
          ? r.event_name
          : r.event_name + " · " + r.number
        : fallback.title);
    // Utc supply dates, not a reconstructed on-sale schedule.
    const note = r.held
      ? "Member choice unresolved. Supply retained."
      : r.original === "artms-divine01-dco-347z"
        ? "Recorded Abstract offer assigned a random member."
        : (curated?.notes ?? null);
    add.run(
      r.slug,
      r.artist_id,
      title,
      r.season,
      r.cls,
      r.channel,
      kind,
      r.first_day,
      r.last_day,
      r.eligible > 0 ? (curated?.unitPriceUsd ?? null) : null,
      r.supply,
      r.wallets,
      r.members,
      Number(r.members >= 2),
      Number(!curated),
      note,
      r.event_slug,
      r.event_name,
    );
  }
  db.exec(`
    INSERT INTO sale_round_collections(round_slug,collection_slug)
      SELECT r.slug,s.slug FROM site_cards s JOIN site_releases r USING(rid);
    CREATE TABLE site_days AS SELECT r.slug round_slug,d.day mint_date,d.supply,d.paired,
      iif(r.held,0,d.eligible) eligible,iif(r.held,0,d.wallets) wallets
      FROM a.release_daily d CROSS JOIN site_releases r USING(rid);
    CREATE UNIQUE INDEX site_day ON site_days(round_slug,mint_date);
    INSERT INTO round_daily_mints(round_slug,mint_date,mint_count,unique_buyers)
      SELECT round_slug,mint_date,supply,wallets FROM site_days;
  `);
}

export function stats(db, list, scenario) {
  const members = Object.groupBy(
    db
      .prepare(
        `SELECT * FROM a.release_members WHERE eligible>0 ORDER BY rid,member_id`,
      )
      .all(),
    (m) => m.rid,
  );
  const put =
    db.prepare(`INSERT INTO sale_round_member_stats(round_slug,member_id,mint_count,unique_buyers,
    mints_per_buyer,top_buyer_share_pct,rank,unique_buyers_rank,share_pct,unique_buyers_share_pct,
    relative_index,unique_buyers_relative_index,z_score,rank_delta_prev,rolling5_rank,rolling10_rank,
    rolling5_relative_index,rolling10_relative_index,is_anomaly,anomaly_direction,anomaly_reason)
    VALUES(${Array(21).fill("?").join(",")})`);
  const original = db.prepare(
    "SELECT details FROM a.rankings WHERE scenario='primary' AND rid=? AND member_id=?",
  );
  const stress = db.prepare(
    "SELECT details FROM i.rankings WHERE scenario='stress' AND slug=? AND member_id=?",
  );
  const record = (slug, s) =>
    put.run(
      slug,
      s.memberId,
      s.mintCount,
      s.uniqueBuyers,
      s.mintsPerBuyer,
      s.topBuyerSharePct,
      s.rank,
      s.uniqueBuyersRank,
      s.sharePct,
      s.uniqueBuyersSharePct,
      s.relativeIndex,
      s.uniqueBuyersRelativeIndex,
      s.zScore,
      s.rankDeltaPrev,
      s.rolling5Rank,
      s.rolling10Rank,
      s.rolling5RelativeIndex,
      s.rolling10RelativeIndex,
      Number(s.isAnomaly),
      s.anomalyDirection,
      s.anomalyReason,
    );
  for (const [artistId, releases] of Object.entries(
    Object.groupBy(list, (r) => r.artist_id),
  )) {
    const series = [],
      lookup = new Map();
    for (const r of releases) {
      if (!r.eligible) continue;
      const memberMints = members[r.rid].map((m) => ({
        memberId: m.member_id,
        mintCount: m.eligible,
        uniqueBuyers: m.wallets,
        topBuyerMints: m.top_wallet,
      }));
      if (
        memberMints.length !== r.members ||
        memberMints.reduce((n, m) => n + m.mintCount, 0) !== r.eligible
      )
        throw Error("Missing participants " + r.original);
      const info = {
        artistId,
        slug: r.original,
        startAt: r.first_day,
        includeInPopularity: r.members > 1,
        uniqueBuyers: r.wallets,
        memberMints,
      };
      if (r.members === 1) record(r.slug, computeSingleRoundMetrics(info)[0]);
      else {
        series.push(info);
        lookup.set(r.original, r);
      }
    }
    for (const [key, group] of computeArtistSeriesStats(series)) {
      const r = lookup.get(key);
      for (const s of group) {
        const expected =
          scenario === "baseline"
            ? original.get(r.rid, s.memberId)
            : scenario === "exclude65" || artistId === "triples"
              ? stress.get(key, s.memberId)
              : null;
        if (expected !== null && expected?.details !== JSON.stringify(s))
          throw Error("Ranking drift " + key + " " + s.memberId);
        record(r.slug, s);
      }
    }
  }
  if (scenario === "exclude65")
    reject(
      db,
      `SELECT 1 FROM i.members u LEFT JOIN site_releases r ON r.original=u.slug
    LEFT JOIN sale_round_member_stats s ON s.round_slug=r.slug AND s.member_id=u.member_id
    WHERE u.scenario='stress' AND (s.mint_count,s.unique_buyers) IS NOT (u.mints,u.wallets)
    UNION ALL SELECT 1 FROM i.releases u LEFT JOIN site_releases r ON r.original=u.slug
    LEFT JOIN sale_rounds s ON s.slug=r.slug WHERE u.scenario='stress' AND
      (r.eligible,s.unique_buyers,s.participating_members,s.start_at) IS NOT (u.mints,u.wallets,u.members,u.first_day) LIMIT 1`,
      "Earlier stress series mismatch",
    );
}
