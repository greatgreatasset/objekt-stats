import { eq } from "drizzle-orm";
import { dropSchedule, type AppDatabase } from "@objekt-stats/db";
import {
  APOLLO_BASE_URL,
  classifyDropSchedule,
  parseApolloEventsHtml,
  type DropScheduleArtistId,
  type DropScheduleEntry,
  type ParsedDropScheduleItem,
} from "@objekt-stats/stats";
import { leaseFence } from "./live-lease";
import { isHistoryShadow } from "./release-accounting";

const TTL = 30 * 60_000;
type Check = {
  attempted_at: string;
  succeeded_at: string | null;
  failure: string | null;
};
type RoundLinkCandidate = {
  slug: string;
  title: string;
  totalMints: number;
  uniqueBuyers: number;
  apolloEventSlug?: string | null;
  isBuyersLowerBound?: boolean;
};

async function fetchSchedule(artist: DropScheduleArtistId) {
  const response = await fetch(APOLLO_BASE_URL + "/events?artist=" + artist, {
    headers: {
      "user-agent": "objektstats.com (live-sync)",
      accept: "application/json,text/html;q=0.9",
    },
    signal: AbortSignal.timeout(4500),
  });
  if (!response.ok || !response.body) throw Error("unavailable");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "",
    bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > 4_000_000) {
      await reader.cancel();
      throw Error("invalid");
    }
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  if (response.headers.get("content-type")?.includes("json")) {
    try {
      JSON.parse(text);
    } catch {
      throw Error("invalid");
    }
  }
  const items = parseApolloEventsHtml(text, artist);
  if (!items.length || items.length > 600) throw Error("invalid");
  return items;
}

// Fetching, removal detection and freshness live exclusively in scheduled
// work. An unreadable response cannot invalidate the last usable schedule.
export async function refreshDropScheduleInD1(
  raw: D1Database,
  artist: DropScheduleArtistId,
  owner: string,
) {
  const now = new Date().toISOString();
  let items: ParsedDropScheduleItem[];
  try {
    items = await fetchSchedule(artist);
  } catch (error) {
    await raw.batch([
      leaseFence(raw, owner),
      raw
        .prepare(
          `INSERT INTO schedule_checks(artist_id,attempted_at,failure)
      VALUES (?,?,?) ON CONFLICT(artist_id) DO UPDATE SET attempted_at=excluded.attempted_at,failure=excluded.failure`,
        )
        .bind(
          artist,
          now,
          error instanceof Error && error.message === "invalid"
            ? "invalid"
            : "unavailable",
        ),
    ]);
    return 0;
  }
  const upsert = raw.prepare(`INSERT INTO drop_schedule
    (slug,artist_id,name,description,event_type,start_at,end_at,twitter_url,image_url,source,fetched_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(slug) DO UPDATE SET
    name=excluded.name,description=excluded.description,event_type=excluded.event_type,
    start_at=excluded.start_at,end_at=excluded.end_at,twitter_url=excluded.twitter_url,
    image_url=excluded.image_url,source=excluded.source,fetched_at=excluded.fetched_at
    WHERE drop_schedule.artist_id=excluded.artist_id AND drop_schedule.source<>'manual'`);
  await raw.batch([
    leaseFence(raw, owner),
    // Disappearance is not a confirmed cancellation. Preserve completed
    // history when the source rotates old entries out of its current list.
    raw
      .prepare(
        `UPDATE drop_schedule SET source='apollo_unlisted'
      WHERE artist_id=? AND source='apollo' AND (end_at IS NULL OR unixepoch(end_at)>unixepoch(?))
      AND slug NOT IN (SELECT value FROM json_each(?))`,
      )
      .bind(artist, now, JSON.stringify(items.map((i) => i.slug))),
    ...items.map((i) =>
      upsert.bind(
        i.slug,
        artist,
        i.name,
        i.description,
        i.eventType,
        i.startAt,
        i.endAt,
        i.twitterUrl,
        i.imageUrl,
        i.cancelled ? "apollo_cancelled" : "apollo",
        now,
      ),
    ),
    raw
      .prepare(
        `INSERT INTO schedule_checks(artist_id,attempted_at,succeeded_at) VALUES(?,?,?)
      ON CONFLICT(artist_id) DO UPDATE SET attempted_at=excluded.attempted_at,succeeded_at=excluded.succeeded_at,failure=NULL`,
      )
      .bind(artist, now, now),
  ]);
  return items.length;
}

export async function refreshDropScheduleIfStale(
  _db: AppDatabase,
  raw: D1Database,
  owner: string,
) {
  const { results } = await raw
    .prepare(
      `SELECT a.id,c.attempted_at,c.failure FROM artists a
    LEFT JOIN schedule_checks c ON c.artist_id=a.id WHERE a.id IN ('artms','triples')`,
    )
    .all<{
      id: DropScheduleArtistId;
      attempted_at: string | null;
      failure: string | null;
    }>();
  let n = 0;
  for (const a of results) {
    if (
      a.attempted_at &&
      Date.now() - Date.parse(a.attempted_at) < (a.failure ? 5 * 60_000 : TTL)
    )
      continue;
    n += await refreshDropScheduleInD1(raw, a.id, owner);
  }
  return n;
}

export function linkDropToRound(slug: string, rounds: RoundLinkCandidate[]) {
  const matches = rounds.filter((r) => r.apolloEventSlug === slug);
  return matches.length === 1 ? matches[0] : undefined;
}

export async function getArtistDropSchedule(
  db: AppDatabase,
  raw: D1Database,
  artistId: DropScheduleArtistId,
  rounds: RoundLinkCandidate[],
) {
  const now = Date.now();
  const rows = await db
    .select()
    .from(dropSchedule)
    .where(eq(dropSchedule.artistId, artistId));
  const check = isHistoryShadow(raw)
    ? null
    : await raw
        .prepare("SELECT * FROM schedule_checks WHERE artist_id=?")
        .bind(artistId)
        .first<Check>();
  const lastSyncedAt =
    check?.succeeded_at ??
    rows
      .filter((r) => r.source === "apollo")
      .map((r) => r.fetchedAt)
      .sort()
      .at(-1) ??
    null;
  const entries: DropScheduleEntry[] = [];
  const changes: { name: string; cancelled: boolean }[] = [];
  for (const r of rows) {
    if (r.source === "apollo_unlisted" || r.source === "apollo_cancelled") {
      changes.push({
        name: r.name,
        cancelled: r.source === "apollo_cancelled",
      });
      continue;
    }
    const round = linkDropToRound(r.slug, rounds);
    entries.push({
      artistId,
      slug: r.slug,
      name: r.name,
      description: r.description,
      eventType: r.eventType,
      startAt: r.startAt,
      endAt: r.endAt,
      twitterUrl: r.twitterUrl,
      imageUrl: r.imageUrl,
      status: "past",
      linkedRoundSlug: round?.slug ?? null,
      linkedRoundTitle: round?.title ?? null,
      linkedRoundMints: round?.totalMints ?? null,
      linkedRoundBuyers: round?.uniqueBuyers ?? null,
      linkedRoundBuyersIsFloor: round?.isBuyersLowerBound ?? false,
    });
  }
  return {
    ...classifyDropSchedule(entries, now),
    serverNowIso: new Date(now).toISOString(),
    lastSyncedAt,
    failed: Boolean(check?.failure),
    stale: !lastSyncedAt || !(now - Date.parse(lastSyncedAt) <= TTL),
    changes,
  };
}
