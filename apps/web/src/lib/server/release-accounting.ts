import { saleRounds } from "@objekt-stats/db";
import {
  classifyCollectionForEarnings,
  toApolloSlug,
  type EarningsMemberSeasonRow,
  type EarningsSeasonInput,
} from "@objekt-stats/stats";
import { sql } from "drizzle-orm";
import { rewardCount, roundCoverage } from "./retained-ledger";

// Only the local read-only adapter opts in, after checking the sealed file.
// Live D1 bindings keep their existing ledger queries and need no migration.
export function isHistoryShadow(db: D1Database) {
  return (
    "historyReadModel" in db && db.historyReadModel === "objekt-stats/website/1"
  );
}

// Member statistics already exclude paired FCO outputs. Card, day and round
// supply intentionally retain them, including when every token was a reward.
export const estimatedGross = sql<number>`coalesce(sum(case
  when ${saleRounds.unitPriceUsd} > 0 and ${saleRounds.saleMechanic} NOT IN ('reward','dual_distribution','mixed','unverified')
    and ${saleRounds.objektClass} NOT IN ('Welcome', 'Special', 'Zero', 'Premier')
  then (case when ${saleRounds.objektClass} = 'First' and ${saleRounds.onOffline} = 'online'
    then coalesce((select sum(s.mint_count) from sale_round_member_stats s
      where s.round_slug = ${saleRounds.slug}), 0)
    else ${saleRounds.totalMints} end) * ${saleRounds.unitPriceUsd}
  else 0 end), 0)`;

export async function readMemberTotals(d1: D1Database, artist: string) {
  // A Spin input (spun_count) and its free output are different tokens.
  // Count each collection only once even during a release regrouping.
  return d1
    .prepare(
      isHistoryShadow(d1)
        ? `SELECT c.member_id, SUM(c.total_mints) AS all_time_mints,
             SUM(c.spun_count) AS all_time_spun, SUM(h.eligible) AS paid_mints,
             SUM(h.eligible_spins) AS paid_spun
           FROM collections c JOIN site_cards h USING(slug)
           WHERE c.artist_id=? GROUP BY c.member_id`
        : `
    WITH cards AS (
      SELECT c.member_id, c.total_mints, c.spun_count,
        ${rewardCount} AS rewards,
        c.on_offline = 'online' AND c.objekt_class IN ('First', 'Double', 'Motion')
        AND MIN(r.sale_mechanic) IN ('member_select', 'unit_select', 'solo_select', 'unit_random', 'random_pack') AS paid
      FROM collections c
      LEFT JOIN sale_round_collections src ON src.collection_slug = c.slug
      LEFT JOIN sale_rounds r ON r.slug = src.round_slug
      WHERE c.artist_id = ? GROUP BY c.slug
    )
    SELECT member_id, SUM(total_mints) AS all_time_mints, SUM(spun_count) AS all_time_spun,
      SUM(CASE WHEN paid THEN MAX(0, total_mints - rewards) ELSE 0 END) AS paid_mints,
      SUM(CASE WHEN paid THEN spun_count ELSE 0 END) AS paid_spun
    FROM cards GROUP BY member_id
  `,
    )
    .bind(artist)
    .all<{
      member_id: string | null;
      all_time_mints: number;
      all_time_spun: number;
      paid_mints: number;
      paid_spun: number;
    }>();
}

export async function readRoundAccounting(
  d1: D1Database,
  round: {
    slug: string;
    objektClass: string;
    totalMints: number;
    uniqueBuyers: number;
    participatingMembers: number;
  },
  cards: readonly { totalMints: number; memberId?: string | null }[],
  members: readonly { mintCount: number }[],
) {
  const historical = isHistoryShadow(d1);
  const coverage = await d1
    .prepare(
      historical
        ? `SELECT supply AS n, recipients, wallets AS buyers, paired AS rewards, eligible
       FROM site_releases WHERE slug=?`
        : roundCoverage,
    )
    .bind(round.slug)
    .first<{
      n: number;
      recipients: number;
      buyers: number;
      rewards: number;
      eligible?: number;
    }>();
  if (historical && coverage?.eligible == null)
    throw new Error("Missing historical release");
  const fco = round.objektClass === "First";
  const pairedRewards = fco ? (coverage?.rewards ?? 0) : 0;
  // Historical eligibility also removes unresolved origins and distribution
  // holds. Paired rewards have already left the estimate at token level.
  const supplyOnly =
    !historical && cards.length > 0 && cards.every((c) => c.memberId === null);
  const eligibleMints =
    coverage?.eligible ?? (supplyOnly ? 0 : round.totalMints - pairedRewards);
  const totalsMatch =
    cards.reduce((sum, c) => sum + c.totalMints, 0) === round.totalMints &&
    members.reduce((sum, m) => sum + m.mintCount, 0) === eligibleMints &&
    members.length === round.participatingMembers &&
    (!historical ||
      (coverage?.n === round.totalMints &&
        coverage.buyers === round.uniqueBuyers));
  const complete = coverage?.n === round.totalMints;
  const walletsVerified =
    !historical &&
    totalsMatch &&
    complete &&
    (fco && !supplyOnly ? coverage.buyers : coverage.recipients) ===
      round.uniqueBuyers;
  return {
    totalsMatch,
    walletsVerified,
    eligibleMints,
    pairedRewards,
    recipientWallets: complete ? coverage.recipients : null,
  };
}

interface RawEarningsCollectionRow {
  slug: string;
  season: string;
  member_id: string | null;
  objekt_class: string;
  on_offline: string;
  collection_no: string;
  total_mints: number;
  spun_count: number;
  paired_rewards: number;
  first_mint_at: string | null;
  last_mint_at: string | null;
  unit_price_usd?: number | null;
  raw_member_name?: string;
  sample_apollo_slug?: string;
  round_sale_mechanic: string | null;
  apollo_provenance_class: string | null;
}

interface EarningsCoverage {
  season: string;
  memberId: string | null;
  unverified: number;
  unmapped: number;
  priced: number;
  listUsd: number;
  paired: number;
}

export async function loadArtistEarningsAggregates(
  d1: D1Database,
  artistId: "triples" | "artms",
): Promise<{
  seasons: EarningsSeasonInput[];
  rows: EarningsMemberSeasonRow[];
  accounting?: EarningsCoverage[];
}> {
  const res = await d1
    .prepare(
      isHistoryShadow(d1)
        ? `SELECT c.slug,c.season,c.member_id,c.objekt_class,c.on_offline,c.collection_no,
             CASE WHEN sr.sale_mechanic IN ('member_select','solo_select')
               THEN h.eligible+h.deducted ELSE c.total_mints END AS total_mints,
             c.spun_count,h.deducted AS paired_rewards,c.first_mint_at,c.last_mint_at,
             CASE WHEN sr.sale_mechanic IN ('random_pack','unit_random') THEN 'unverified'
               ELSE sr.sale_mechanic END AS round_sale_mechanic,
             NULL AS apollo_provenance_class
           FROM collections c JOIN site_cards h USING(slug)
           JOIN site_releases x ON x.rid=h.rid JOIN sale_rounds sr ON sr.slug=x.slug
           WHERE c.artist_id=?`
        : `SELECT
           c.slug,
           c.season,
           c.member_id,
           c.objekt_class,
           c.on_offline,
           c.collection_no,
           c.total_mints,
           c.spun_count,
           ${rewardCount} AS paired_rewards,
           c.first_mint_at,
           c.last_mint_at,
           CASE WHEN count(sr.slug)=1 THEN min(sr.unit_price_usd) END AS unit_price_usd,
           CASE WHEN count(sr.slug)=1 THEN min(sr.sale_mechanic) ELSE 'unverified' END AS round_sale_mechanic,
           c.raw_member_name,a.sample_apollo_slug,
           CASE WHEN r.checked_at IS NULL AND a.provenance_class='dual_distribution'
             THEN a.provenance_class END AS apollo_provenance_class
         FROM collections c
         LEFT JOIN release_reviews r ON r.collection_slug=c.slug
         LEFT JOIN apollo_drop_metadata a ON a.drop_key=lower(c.artist_id)||'|'||lower(c.season)||'|'||upper(c.collection_no)
         LEFT JOIN sale_round_collections src ON src.collection_slug = c.slug
         LEFT JOIN sale_rounds sr ON sr.slug = src.round_slug
         WHERE c.artist_id = ?
         GROUP BY c.slug`,
    )
    .bind(artistId)
    .all<RawEarningsCollectionRow>();
  const rawCols = res.results;
  // Paired input metadata must outlive the short-lived open spin buffer.
  // Older pairs without an input season fall back to the output season.
  const pairs = await d1
    .prepare(
      isHistoryShadow(d1)
        ? `SELECT input_season AS season, SUM(pairs) AS n FROM site_spin_seasons
           WHERE artist_id=? GROUP BY input_season`
        : `
    SELECT season,COUNT(*) AS n FROM (
      SELECT COALESCE(e.spin_input_season,c.season) AS season
      FROM live_mint_events e JOIN collections c ON e.collection_slug=c.slug
      WHERE e.spin_reward=1 AND c.artist_id=?
      UNION ALL
      SELECT COALESCE(a.spin_input_season,c.season)
      FROM archived_mints a JOIN archive_cards k ON k.id=a.card_id JOIN collections c ON c.slug=k.slug
      WHERE a.spin_reward=1 AND c.artist_id=?
    ) GROUP BY season
  `,
    )
    .bind(...(isHistoryShadow(d1) ? [artistId] : [artistId, artistId]))
    .all<{ season: string; n: number }>();
  const inputs = new Map(pairs.results.map((r) => [r.season, r.n]));

  const seasonMap = new Map<
    string,
    {
      season: string;
      firstMintAt: string | null;
      lastMintAt: string | null;
      allClassSpins: number;
      fcoMembers: Set<string>;
      totalRawFcoMints: number;
    }
  >();

  const memberSeasonMap = new Map<string, EarningsMemberSeasonRow>();

  const accounting = new Map<string, EarningsCoverage>();
  for (const c of rawCols) {
    const mints = Number(c.total_mints ?? 0);
    const spins = Number(c.spun_count ?? 0);
    if (mints <= 0 && spins <= 0) continue;

    let sAcc = seasonMap.get(c.season);
    if (!sAcc) {
      sAcc = {
        season: c.season,
        firstMintAt: c.first_mint_at,
        lastMintAt: c.last_mint_at,
        allClassSpins: 0,
        fcoMembers: new Set(),
        totalRawFcoMints: 0,
      };
      seasonMap.set(c.season, sAcc);
    }

    // Track ALL spins in the season across every class (including physical & unlinked group/unit cards!)
    sAcc.allClassSpins += spins;

    const bucket = classifyCollectionForEarnings({
      objektClass: c.objekt_class,
      onOffline: c.on_offline,
      collectionNo: c.collection_no,
      // Only veto a legacy estimate for the exact sampled card. A reused
      // number alone cannot establish any other member's distribution.
      apolloProvenanceClass:
        c.raw_member_name &&
        c.sample_apollo_slug ===
          toApolloSlug(c.season, c.raw_member_name, c.collection_no)
          ? c.apollo_provenance_class
          : null,
      roundSaleMechanic: c.round_sale_mechanic,
    });

    const scope = JSON.stringify([c.season, c.member_id]);
    const record = accounting.get(scope) ?? {
      season: c.season,
      memberId: c.member_id,
      unverified: 0,
      unmapped: 0,
      priced: 0,
      listUsd: 0,
      paired: 0,
    };
    accounting.set(scope, record);
    // Keep the two exclusions disjoint even for unknown group releases.
    if (!c.member_id) record.unmapped += mints;
    else if (bucket === "unverified") record.unverified += mints;
    else if (["fco", "dco", "mco", "unit"].includes(bucket)) {
      const pairs = bucket === "fco" ? Math.min(c.paired_rewards, mints) : 0;
      record.paired += pairs;
      if (c.unit_price_usd && c.unit_price_usd > 0) {
        record.priced += mints - pairs;
        record.listUsd += (mints - pairs) * c.unit_price_usd;
      }
    }
    // Leave uncertain distributions out of both the paid and the known-free buckets.
    if (bucket === "unverified") continue;

    // Anchor season date span on paid online drops when available
    if (
      bucket === "fco" ||
      bucket === "dco" ||
      bucket === "mco" ||
      bucket === "pass_plus"
    ) {
      if (
        c.first_mint_at &&
        (!sAcc.firstMintAt || c.first_mint_at < sAcc.firstMintAt)
      ) {
        sAcc.firstMintAt = c.first_mint_at;
      }
      if (
        c.last_mint_at &&
        (!sAcc.lastMintAt || c.last_mint_at > sAcc.lastMintAt)
      ) {
        sAcc.lastMintAt = c.last_mint_at;
      }
    }

    if (!c.member_id) continue;

    const key = `${c.season}|${c.member_id}`;
    let row = memberSeasonMap.get(key);
    if (!row) {
      row = {
        season: c.season,
        memberId: c.member_id,
        rawFcoMints: 0,
        paidDcoMints: 0,
        paidMcoMints: 0,
        paidUnitMints: 0,
        passPlusMints: 0,
        physicalMints: 0,
        freeExcludedMints: 0,
      };
      memberSeasonMap.set(key, row);
    }

    switch (bucket) {
      case "fco":
        row.rawFcoMints += mints;
        row.pairedFcoMints = (row.pairedFcoMints ?? 0) + c.paired_rewards;
        sAcc.totalRawFcoMints += mints;
        if (mints > 0) sAcc.fcoMembers.add(c.member_id);
        break;
      case "dco":
        row.paidDcoMints += mints;
        break;
      case "mco":
        row.paidMcoMints += mints;
        break;
      case "unit":
        row.paidUnitMints += mints;
        break;
      case "pass_plus":
        row.passPlusMints += mints;
        break;
      case "physical":
        row.physicalMints += mints;
        break;
      case "free":
        row.freeExcludedMints += mints;
        break;
    }
  }

  const seasons: EarningsSeasonInput[] = Array.from(seasonMap.values()).map(
    (s) => ({
      season: s.season,
      artistId,
      firstMintAt: s.firstMintAt,
      lastMintAt: s.lastMintAt,
      allClassSpins: s.allClassSpins,
      pairedSpinInputs: inputs.get(s.season) ?? 0,
      fcoMemberCount: s.fcoMembers.size,
      totalRawFcoMints: s.totalRawFcoMints,
    }),
  );

  return {
    seasons,
    rows: Array.from(memberSeasonMap.values()),
    ...(!isHistoryShadow(d1) && { accounting: [...accounting.values()] }),
  };
}
