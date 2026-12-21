import { sql } from "drizzle-orm";
import { saleRounds } from "@objekt-stats/db";
import {
  computeArtistSeriesStats,
  heldReleaseKeys,
  reviewedDistributions,
} from "@objekt-stats/stats";
import { reviewedCampaigns, type ReviewedCampaign } from "./reviewed-drops";
import { isHistoryShadow } from "./release-accounting";

export type Confidence = ReviewedCampaign["confidence"];

type RankingRequest = { artist?: string; evidence?: "confirmed" };
export function artistRequest(input?: string | RankingRequest) {
  const artist = typeof input === "string" ? input : input?.artist;
  const artistId =
    typeof artist === "string" && artist.toLowerCase() === "artms"
      ? ("artms" as const)
      : ("triples" as const);
  return {
    artistId,
    confirmedOnly: typeof input === "object" && input?.evidence === "confirmed",
  };
}

const reviews = new Map<string, ReviewedCampaign>();
for (const campaign of reviewedCampaigns) {
  for (const number of campaign.numbers) {
    const slug = [
      campaign.artist,
      campaign.season,
      "dco",
      number.toLowerCase(),
    ].join("-");
    if (reviews.has(slug)) throw Error("Duplicate popularity review " + slug);
    reviews.set(slug, campaign);
  }
}

type Evidence = {
  slug: string;
  event: string | null;
  description: string | null;
  detail: string | null;
  members: string;
  valid: number;
};

export function matchReview(
  slug: string,
  rows: Evidence[],
): Confidence | undefined {
  const review = reviews.get(slug);
  if (
    !review ||
    heldReleaseKeys.has(slug) ||
    reviewedDistributions.has(slug) ||
    !rows.length
  )
    return;
  const required = new Map(
    review.cards.flatMap((c) =>
      c.members.split(" ").map((m) => [m, c] as const),
    ),
  );
  for (const row of rows) {
    if (
      row.slug !== slug ||
      !row.valid ||
      row.event !== review.event ||
      !row.members
    )
      return;
    for (const m of row.members.split(",")) {
      const c = required.get(m);
      if (!c || c.description !== row.description || c.detail !== row.detail)
        return;
      required.delete(m);
    }
  }
  if (!required.size) return review.confidence;
}

// A closed review applies only while *every* original card and its shop terms
// still match. The settled accounting and the sealed historical adapter are
// deliberately independent of the chosen popularity sample.
export async function rankingScope(
  db: D1Database,
  artist: string,
  confirmedOnly: boolean,
) {
  const levels = new Map<string, Confidence>();
  if (!isHistoryShadow(db)) {
    const wanted = Array.from(reviews.keys()).filter((s) =>
      s.startsWith(artist + "-"),
    );
    const rows = await db
      .prepare(
        `SELECT r.slug, a.event_slug event, a.description, a.event_description detail,
       group_concat(substr(c.member_id,length(c.artist_id)+2)) members,
       min(CASE WHEN c.member_id IS NOT NULL AND c.artist_id=r.artist_id AND c.objekt_class='Double'
         AND c.on_offline='online' AND c.total_mints>0 AND r.season=c.season
         AND r.slug=c.artist_id||'-'||lower(c.season)||'-dco-'||lower(c.collection_no)
         AND c.slug=c.artist_id||'-'||lower(c.season)||'-'||substr(c.member_id,length(c.artist_id)+2)||'-'||lower(c.collection_no)
         AND c.member_id LIKE c.artist_id||'-%' AND a.event_type='shop' AND a.event_slug=r.apollo_event_slug
         AND s.member_id=c.member_id AND s.mint_count>0
         AND a.drop_key=c.artist_id||'|'||lower(c.season)||'|'||upper(c.collection_no)
         AND NOT EXISTS(SELECT 1 FROM live_mint_events e WHERE e.collection_slug=c.slug AND e.spin_reward=1)
         AND NOT EXISTS(SELECT 1 FROM archived_mints am JOIN archive_cards ac ON ac.id=am.card_id WHERE ac.slug=c.slug AND am.spin_reward=1)
         THEN 1 ELSE 0 END) valid
     FROM sale_rounds r JOIN sale_round_collections l ON l.round_slug=r.slug
     JOIN collections c ON c.slug=l.collection_slug
     LEFT JOIN sale_round_member_stats s ON s.round_slug=r.slug AND s.member_id=c.member_id
     LEFT JOIN apollo_collection_cache a ON a.apollo_slug=lower(c.season||'-'||replace(c.raw_member_name,' ','')||'-'||c.collection_no)
     WHERE r.artist_id=? AND r.slug IN (SELECT value FROM json_each(?))
       AND r.sale_mechanic='unverified' AND r.is_auto_detected=1 AND r.include_in_popularity=0
       AND r.apollo_event_type='shop' AND r.unit_price_usd IS NULL
       AND r.participating_members=(SELECT count(*) FROM sale_round_collections WHERE round_slug=r.slug)
       AND r.participating_members=(SELECT count(*) FROM sale_round_member_stats WHERE round_slug=r.slug)
       AND r.objekt_class='Double' AND r.on_offline='online' AND r.participating_members>1
     GROUP BY r.slug,a.event_slug,a.description,a.event_description`,
      )
      .bind(artist, JSON.stringify(wanted))
      .all<Evidence>();
    const byRelease = new Map<string, Evidence[]>();
    for (const row of rows.results) {
      const list = byRelease.get(row.slug) ?? [];
      list.push(row);
      byRelease.set(row.slug, list);
    }
    for (const [slug, items] of byRelease) {
      const level = matchReview(slug, items);
      if (level) levels.set(slug, level);
    }
  }
  const added = new Set(
    [...levels]
      .filter(([, level]) => !confirmedOnly || level === "confirmed")
      .map(([slug]) => slug),
  );
  const ids = JSON.stringify([...added]);
  const predicate = added.size
    ? sql`(${saleRounds.includeInPopularity}=1 OR ${saleRounds.slug} IN (SELECT value FROM json_each(${ids})))`
    : sql`${saleRounds.includeInPopularity}=1`;
  return { levels, added, ids, predicate };
}

type Scope = Awaited<ReturnType<typeof rankingScope>>;

// The stored rolling values are for the accounting sample. Rebuild only the
// cross-release fields for the selected scope using the existing statistics
// engine and the original round-level (not summed member) wallet counts.
export async function rankedHistory(
  db: D1Database,
  artist: string,
  scope: Scope,
) {
  if (!scope.added.size) return null;
  const rows = await db
    .prepare(
      `SELECT r.slug, r.title, r.start_at startAt,r.objekt_class objektClass,
     r.unique_buyers roundUniqueBuyers,r.participating_members participatingMembers,
     s.member_id memberId,s.mint_count mintCount,s.unique_buyers uniqueBuyers
   FROM sale_rounds r JOIN sale_round_member_stats s ON s.round_slug=r.slug
   WHERE r.artist_id=? AND (r.include_in_popularity=1 OR r.slug IN (SELECT value FROM json_each(?)))
   ORDER BY r.start_at,r.slug,s.member_id`,
    )
    .bind(artist, scope.ids)
    .all<{
      slug: string;
      title: string;
      startAt: string;
      objektClass: string;
      roundUniqueBuyers: number;
      participatingMembers: number;
      memberId: string;
      mintCount: number;
      uniqueBuyers: number;
    }>();
  const groups = new Map<string, typeof rows.results>();
  for (const row of rows.results) {
    const list = groups.get(row.slug) ?? [];
    list.push(row);
    groups.set(row.slug, list);
  }
  const stats = computeArtistSeriesStats(
    [...groups.values()].map((list) => ({
      slug: list[0]!.slug,
      artistId: artist,
      startAt: list[0]!.startAt,
      includeInPopularity: true,
      uniqueBuyers: list[0]!.roundUniqueBuyers,
      memberMints: list,
    })),
  );
  const all = [...stats].flatMap(([slug, members]) => {
    const r = groups.get(slug)![0]!;
    return members.map((m) => ({
      ...m,
      roundTitle: r.title,
      startAt: r.startAt,
      participatingMembers: r.participatingMembers,
      roundUniqueBuyers: r.roundUniqueBuyers,
      objektClass: r.objektClass,
    }));
  });
  return { stats, all };
}

export function historyFields(
  history: Awaited<ReturnType<typeof rankedHistory>>,
  slug: string,
  id: string,
) {
  const m = history?.stats.get(slug)?.find((s) => s.memberId === id);
  if (!m) return {};
  return {
    rankDeltaPrev: m.rankDeltaPrev,
    rolling5Rank: m.rolling5Rank,
    rolling10Rank: m.rolling10Rank,
    rolling5RelativeIndex: m.rolling5RelativeIndex,
    rolling10RelativeIndex: m.rolling10RelativeIndex,
    isAnomaly: m.isAnomaly,
    anomalyDirection: m.anomalyDirection,
    anomalyReason: m.anomalyReason,
  };
}
