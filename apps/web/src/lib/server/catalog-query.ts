import { compareSeasonsDesc } from "@objekt-stats/stats";
import {
  cardClasses,
  catalogFilters,
  catalogSorts,
  type CatalogSearch,
} from "../catalog";
import { readBaseHealth } from "./integrity";
import { rankingScope } from "./popularity";

const pageSize = 30;
const order: Record<keyof typeof catalogSorts, string> = {
  date: "start_at DESC",
  oldest: "start_at ASC",
  buyers: "unique_buyers DESC,total_mints DESC",
  mints: "total_mints DESC",
  members: "participating_members DESC",
};
const predicates: Record<keyof typeof catalogFilters, string> = {
  all: "1",
  popularity: "r.include_in_popularity=1",
  solo: "r.participating_members=1 AND (r.sale_mechanic='solo_select' OR instr(r.slug,'-solo-')>0)",
  First: "r.objekt_class='First'",
  Double: "r.objekt_class='Double'",
  Special: "r.objekt_class='Special'",
  Motion: "r.objekt_class='Motion'",
  Premier: "r.objekt_class='Premier'",
  Unit: "r.objekt_class='Unit'",
  random:
    "r.sale_mechanic IN ('random_pack','unit_random','dual_distribution','mixed')",
  physical: "r.sale_mechanic='physical_scan'",
  reward: "r.sale_mechanic='reward'",
  subscription: "r.sale_mechanic='subscription'",
  unverified: "r.sale_mechanic='unverified'",
};

type Summary = {
  slug: string;
  title: string;
  season: string;
  objektClass: string;
  saleMechanic: string;
  startAt: string;
  totalMints: number;
  uniqueBuyers: number;
  participatingMembers: number;
  ranked: number;
  era: string | null;
  eventType: string | null;
};
type Leader = {
  slug: string;
  name: string;
  color: string;
  wallets: number;
  byWallets: number;
  byMints: number;
};

// All card-specific terms must match ONE component. In particular S1 cannot
// match S10, or a 309Z that belongs only to another member of the same set.
function where(search: CatalogSearch, ids: string, reviewed: string) {
  const values: (string | number)[] = [search.artist ?? "triples"];
  const conditions = ["r.artist_id=?", predicates[search.filter ?? "all"]];
  if (search.filter === "popularity") {
    conditions[1] =
      "(r.include_in_popularity=1 OR r.slug IN (SELECT value FROM json_each(?)))";
    values.push(ids);
  } else if (search.filter === "unverified") {
    conditions.push("r.slug NOT IN (SELECT value FROM json_each(?))");
    values.push(reviewed);
  }
  if (search.season) {
    conditions.push("r.season=?");
    values.push(search.season);
  }
  const terms = search.q?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
  const component = [];
  for (const term of [...new Set(terms)]) {
    const cls = Object.entries(cardClasses).find(([name, abbr]) =>
      [name.toLowerCase(), abbr.toLowerCase()].includes(term),
    );
    if (cls) {
      component.push("c.objekt_class=?");
      values.push(cls[0]);
    } else if (/^[sa]\d+$/i.test(term)) {
      component.push(
        `(m.code=? OR (c.objekt_class='Unit' AND instr(' '||replace(replace(replace(upper(c.raw_member_name),' ',''),'X',' '),'×',' ')||' ',?)>0))`,
      );
      values.push(term.toUpperCase(), " " + term.toUpperCase() + " ");
    } else if (/^\d{3}[az]?$/i.test(term)) {
      component.push(
        term.length === 3
          ? "substr(c.collection_no,1,3)=?"
          : "upper(c.collection_no)=?",
      );
      values.push(term.toUpperCase());
    } else {
      component.push(`(instr(lower(r.title||' '||r.season||' '||r.slug||' '||coalesce(r.apollo_event_name,'')||' '||
        coalesce(r.apollo_era_name,'')||' '||coalesce(r.apollo_description,'')||' '||coalesce(r.apollo_event_slug,'')||' '||
        c.collection_id||' '||c.raw_member_name||' '||c.collection_no||' '||coalesce(m.name,'')||' '||
        coalesce(m.full_name,'')||' '||coalesce(m.cosmo_name,'')),?)>0
        OR instr(replace(lower(c.raw_member_name||' '||coalesce(m.full_name,'')),' ',''),?)>0)`);
      values.push(term, term);
    }
  }
  if (component.length)
    conditions.push(`EXISTS (SELECT 1 FROM sale_round_collections x
    JOIN collections c ON c.slug=x.collection_slug LEFT JOIN members m ON m.id=c.member_id
    WHERE x.round_slug=r.slug AND ${component.join(" AND ")})`);
  return { sql: conditions.join(" AND "), values };
}

export async function readCatalog(db: D1Database, search: CatalogSearch) {
  const artist = search.artist ?? "triples";
  const scope = await rankingScope(db, artist, search.evidence === "confirmed");
  const match = where(
    search,
    scope.ids,
    JSON.stringify([...scope.levels.keys()]),
  );
  const [counts, seasons, base] = await Promise.all([
    db
      .prepare(`SELECT count(*) total FROM sale_rounds r WHERE ${match.sql}`)
      .bind(...match.values)
      .first<{ total: number }>(),
    db
      .prepare(
        `SELECT season,count(*) n,sum(include_in_popularity=1 OR slug IN (SELECT value FROM json_each(?))) ranked,sum(${predicates.solo}) solo
      FROM sale_rounds r WHERE artist_id=? GROUP BY season`,
      )
      .bind(scope.ids, artist)
      .all<{ season: string; n: number; ranked: number; solo: number }>(),
    db
      .prepare(
        "SELECT chain,last_indexed_timestamp AS lastIndexedTimestamp,updated_at AS updatedAt FROM sync_state WHERE chain='base'",
      )
      .first<{
        chain: string;
        lastIndexedTimestamp: string | null;
        updatedAt: string;
      }>(),
  ]);
  const total = counts?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(search.page ?? 1, pages);
  const offset = (page - 1) * pageSize;
  const [rows, health] = await Promise.all([
    db
      .prepare(
        `SELECT slug,title,season,objekt_class AS objektClass,sale_mechanic AS saleMechanic,
      start_at AS startAt,total_mints AS totalMints,unique_buyers AS uniqueBuyers,
      participating_members AS participatingMembers,include_in_popularity AS ranked,
      apollo_era_name AS era,apollo_event_type AS eventType
      FROM sale_rounds r WHERE ${match.sql} ORDER BY ${order[search.sort ?? "date"]},start_at DESC,slug LIMIT ? OFFSET ?`,
      )
      .bind(...match.values, pageSize, offset)
      .all<Summary>(),
    readBaseHealth(db, base ? [base] : []),
  ]);
  const leaders = await db
    .prepare(
      `SELECT s.round_slug AS slug,m.name,m.hex_color AS color,
      s.unique_buyers AS wallets,s.unique_buyers_rank=1 AS byWallets,s.rank=1 AS byMints
    FROM sale_round_member_stats s JOIN members m ON m.id=s.member_id
    WHERE s.round_slug IN (SELECT value FROM json_each(?)) AND (s.rank=1 OR s.unique_buyers_rank=1)
    ORDER BY m.member_order,m.id`,
    )
    .bind(JSON.stringify(rows.results.map((r) => r.slug)))
    .all<Leader>();
  return {
    artist,
    total,
    page,
    pages,
    offset,
    updatedAt: base?.lastIndexedTimestamp ?? null,
    status: health.status,
    seasons: seasons.results.map((s) => s.season).sort(compareSeasonsDesc),
    counts: seasons.results.reduce(
      (a, r) => ({
        all: a.all + r.n,
        solo: a.solo + r.solo,
        popularity: a.popularity + r.ranked,
      }),
      { all: 0, solo: 0, popularity: 0 },
    ),
    releases: rows.results.map((r) => ({
      ...r,
      confidence: scope.levels.get(r.slug),
      ranked: scope.added.has(r.slug) ? 1 : r.ranked,
      leaders: leaders.results.filter((l) => l.slug === r.slug),
    })),
  };
}
