/**
 * COSMO Objekt Drop Schedule Parser & Classification Engine
 *
 * Parses active, upcoming, and recent past Objekt drop windows from Apollo's
 * `/events` feed, deduplicates redundant season umbrellas when specific editions
 * exist, prioritizes limited-time shop drops, and formats countdowns cleanly.
 */

export type DropScheduleArtistId = "triples" | "artms";

export type DropScheduleStatus = "active" | "upcoming" | "past";

export interface ParsedDropScheduleItem {
  slug: string;
  artistId: DropScheduleArtistId;
  name: string;
  description: string | null;
  eventType: string;
  startAt: string | null;
  endAt: string | null;
  twitterUrl: string | null;
  imageUrl: string | null;
  cancelled?: boolean;
}

export interface DropScheduleEntry extends ParsedDropScheduleItem {
  status: DropScheduleStatus;
  linkedRoundSlug: string | null;
  linkedRoundTitle: string | null;
  linkedRoundMints: number | null;
  linkedRoundBuyers: number | null;
  linkedRoundBuyersIsFloor?: boolean;
}

export interface ClassifiedDropSchedule {
  active: DropScheduleEntry[];
  upcoming: DropScheduleEntry[];
  past: DropScheduleEntry[];
  featuredActive: DropScheduleEntry | null;
}

function unescapeJsStringLiteral(raw: string | undefined): string | null {
  if (!raw || raw === "null") return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('"') || !trimmed.endsWith('"')) return trimmed;
  try {
    const normalized = trimmed.replace(
      /\\x([0-9a-fA-F]{2})/g,
      (_, hex: string) => `\\u00${hex}`,
    );
    const parsed = JSON.parse(normalized);
    return typeof parsed === "string" ? parsed.trim() || null : null;
  } catch {
    return trimmed.slice(1, -1).trim() || null;
  }
}

// Read scalar fields only. Never evaluate serialized JavaScript. Tokenize
// strings first so embedded punctuation and escaped quotes stay literal.
function eventObjects(source: string) {
  const token = /"(?:[^"\\]|\\.)*"|\{|\}|\b[a-zA-Z_][\w$]*\s*(?=:)/g;
  const stack: Map<string, string>[] = [];
  const records: Map<string, string>[] = [];
  const scalar =
    /\s*:\s*(?:\$R\[\d+\]\s*=\s*)?(?:new\s+Date\(\s*)?("(?:[^"\\]|\\.)*"|null|false|true)/y;
  for (let m = token.exec(source); m; m = token.exec(source)) {
    if (m[0] === "{") {
      stack.push(new Map());
      continue;
    }
    if (m[0] === "}") {
      const item = stack.pop();
      if (
        item?.has("artist") &&
        (item.has("eventType") || item.has("startDate") || item.has("endDate"))
      )
        records.push(item);
      continue;
    }
    const item = stack.at(-1);
    if (!item) continue;
    scalar.lastIndex = token.lastIndex;
    const value = scalar.exec(source);
    if (!value) continue;
    item.set(m[0].trim().replace(/^"|"$/g, ""), value[1]!);
    token.lastIndex = scalar.lastIndex;
  }
  if (stack.some((item) => item.has("artist") || item.has("eventType")))
    return [];
  return records;
}

function safeUrl(raw: string | null) {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

export function parseApolloEventsHtml(
  html: string,
  target?: DropScheduleArtistId,
): ParsedDropScheduleItem[] {
  const items = new Map<string, ParsedDropScheduleItem>();
  for (const fields of eventObjects(html)) {
    const field = (key: string) => unescapeJsStringLiteral(fields.get(key));
    const artistId = field("artist")?.toLowerCase();
    if (
      (artistId !== "triples" && artistId !== "artms") ||
      (target && artistId !== target)
    )
      continue;
    const slug = field("slug"),
      name = field("name"),
      eventType = field("eventType")?.toLowerCase();
    const startAt = field("startDate"),
      endAt = field("endDate");
    const cancelled =
      field("cancelled") === "true" ||
      field("canceled") === "true" ||
      /^(cancelled|canceled)$/i.test(field("status") ?? "");
    if (
      !slug ||
      !/^[a-z0-9_-]+$/i.test(slug) ||
      !name ||
      !eventType ||
      (!cancelled && (!fields.has("startDate") || !fields.has("endDate"))) ||
      [startAt, endAt].some(
        (d) => d !== null && !Number.isFinite(Date.parse(d)),
      ) ||
      (startAt && endAt && Date.parse(endAt) <= Date.parse(startAt))
    )
      return [];
    const key = artistId + "|" + slug;
    const prior = items.get(key);
    if (
      prior &&
      (prior.startAt !== startAt ||
        prior.endAt !== endAt ||
        prior.cancelled !== cancelled)
    )
      return [];
    items.set(key, {
      slug,
      name,
      artistId,
      eventType,
      startAt,
      endAt,
      cancelled,
      description: field("description"),
      twitterUrl: safeUrl(field("twitterUrl")),
      imageUrl: safeUrl(field("imageUrl")),
    });
  }
  return [...items.values()];
}

const ACTIVE_TYPE_PRIORITY: Record<string, number> = {
  shop: 0,
  seasonal: 1,
  album: 2,
  tour: 3,
  merch: 4,
  offline: 5,
  promotional: 6,
};

function typePriority(eventType: string): number {
  return ACTIVE_TYPE_PRIORITY[eventType.toLowerCase()] ?? 5;
}

/**
 * Drops redundant `*-seasonal` umbrella entries (e.g. `triples-divine02-seasonal`)
 * when a specific edition (e.g. `triples-divine02-1st-edition`) for the same season
 * exists in the same schedule bucket.
 */
function pruneSeasonalUmbrellas<T extends ParsedDropScheduleItem>(
  items: T[],
): T[] {
  const nonUmbrellaSlugs = items
    .filter((i) => !i.slug.endsWith("-seasonal"))
    .map((i) => i.slug);

  return items.filter((item) => {
    if (!item.slug.endsWith("-seasonal")) return true;
    const prefix = item.slug.slice(0, -"-seasonal".length) + "-";
    const hasSpecificEdition = nonUmbrellaSlugs.some((s) =>
      s.startsWith(prefix),
    );
    return !hasSpecificEdition;
  });
}

/**
 * Classifies drops into active, upcoming, and past buckets relative to `nowMs`,
 * sorting limited-time shop drops and soonest-ending / soonest-starting drops first.
 */
export function classifyDropSchedule(
  items: DropScheduleEntry[],
  nowMs: number,
): ClassifiedDropSchedule {
  const rawActive: DropScheduleEntry[] = [];
  const rawUpcoming: DropScheduleEntry[] = [];
  const rawPast: DropScheduleEntry[] = [];

  for (const item of items) {
    if (item.cancelled) continue;
    const startMs = item.startAt ? Date.parse(item.startAt) : NaN;
    const endMs = item.endAt ? Date.parse(item.endAt) : NaN;
    const hasStart = !Number.isNaN(startMs);
    const hasEnd = !Number.isNaN(endMs);

    if (hasStart && startMs > nowMs) {
      rawUpcoming.push({ ...item, status: "upcoming" });
    } else if (hasEnd && endMs <= nowMs) {
      rawPast.push({ ...item, status: "past" });
    } else if (hasStart && startMs <= nowMs) {
      rawActive.push({ ...item, status: "active" });
    } else if (hasEnd && endMs > nowMs) {
      rawActive.push({ ...item, status: "active" });
    } else {
      rawPast.push({ ...item, status: "past" });
    }
  }

  const active = pruneSeasonalUmbrellas(rawActive).sort((a, b) => {
    const pDiff = typePriority(a.eventType) - typePriority(b.eventType);
    if (pDiff !== 0) return pDiff;
    const aEnd = a.endAt ? Date.parse(a.endAt) : Number.MAX_SAFE_INTEGER;
    const bEnd = b.endAt ? Date.parse(b.endAt) : Number.MAX_SAFE_INTEGER;
    if (aEnd !== bEnd) return aEnd - bEnd;
    const aStart = a.startAt ? Date.parse(a.startAt) : 0;
    const bStart = b.startAt ? Date.parse(b.startAt) : 0;
    return bStart - aStart;
  });

  const upcoming = pruneSeasonalUmbrellas(rawUpcoming).sort((a, b) => {
    const aStart = a.startAt ? Date.parse(a.startAt) : Number.MAX_SAFE_INTEGER;
    const bStart = b.startAt ? Date.parse(b.startAt) : Number.MAX_SAFE_INTEGER;
    return aStart - bStart;
  });

  const past = pruneSeasonalUmbrellas(rawPast).sort((a, b) => {
    const aEnd = a.endAt
      ? Date.parse(a.endAt)
      : a.startAt
        ? Date.parse(a.startAt)
        : 0;
    const bEnd = b.endAt
      ? Date.parse(b.endAt)
      : b.startAt
        ? Date.parse(b.startAt)
        : 0;
    return bEnd - aEnd;
  });

  return {
    active,
    upcoming,
    past,
    featuredActive: active[0] ?? null,
  };
}

/**
 * Formats a concise human countdown (`12h 34m 18s`, `2d 05h 12m`, `45m 10s`, etc.).
 */
export function formatDropCountdown(
  targetIso: string | null,
  nowMs: number,
  options?: { includeSeconds?: boolean },
): string | null {
  if (!targetIso) return null;
  const targetMs = Date.parse(targetIso);
  if (Number.isNaN(targetMs)) return null;
  const diffSec = Math.floor((targetMs - nowMs) / 1000);
  if (diffSec <= 0) return null;

  const days = Math.floor(diffSec / 86_400);
  const hours = Math.floor((diffSec % 86_400) / 3_600);
  const mins = Math.floor((diffSec % 3_600) / 60);
  const secs = diffSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");

  if (days >= 7) {
    return `${days}d ${hours}h`;
  }
  if (days >= 1) {
    return options?.includeSeconds
      ? `${days}d ${pad(hours)}h ${pad(mins)}m`
      : `${days}d ${hours}h ${mins}m`;
  }
  if (hours >= 1) {
    return options?.includeSeconds
      ? `${hours}h ${pad(mins)}m ${pad(secs)}s`
      : `${hours}h ${pad(mins)}m`;
  }
  return options?.includeSeconds
    ? `${mins}m ${pad(secs)}s`
    : `${Math.max(1, mins)}m`;
}

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

export function formatShortUtcDate(
  iso: string | null,
  includeYear = false,
): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const mon = SHORT_MONTHS[d.getUTCMonth()];
  const day = d.getUTCDate();
  return includeYear ? `${mon} ${day}, ${d.getUTCFullYear()}` : `${mon} ${day}`;
}

export function formatDropWindow(
  startAt: string | null,
  endAt: string | null,
  nowMs?: number,
): string {
  const refYear = nowMs
    ? new Date(nowMs).getUTCFullYear()
    : new Date().getUTCFullYear();
  const sDate = startAt ? new Date(startAt) : null;
  const eDate = endAt ? new Date(endAt) : null;
  const sValid = sDate && !Number.isNaN(sDate.getTime());
  const eValid = eDate && !Number.isNaN(eDate.getTime());

  const sLabel = sValid
    ? formatShortUtcDate(startAt, sDate.getUTCFullYear() !== refYear)
    : null;
  const eLabel = eValid
    ? formatShortUtcDate(endAt, eDate.getUTCFullYear() !== refYear)
    : null;

  if (sLabel && eLabel) {
    return sLabel === eLabel ? sLabel : `${sLabel} – ${eLabel}`;
  }
  if (sLabel) return `From ${sLabel}`;
  if (eLabel) return `Ends ${eLabel}`;
  return "TBA";
}

export function computeDropProgressPct(
  startAt: string | null,
  endAt: string | null,
  nowMs: number,
): number | null {
  if (!startAt || !endAt) return null;
  const s = Date.parse(startAt);
  const e = Date.parse(endAt);
  if (Number.isNaN(s) || Number.isNaN(e) || e <= s) return null;
  const pct = ((nowMs - s) / (e - s)) * 100;
  return Math.max(0, Math.min(100, pct));
}

/**
 * Identifies multi-month open seasonal editions (e.g. Atom02 2nd Edition running 200+ days,
 * or open-ended Divine02 1st Edition) vs. limited-time drops (e.g. 24h shop or 6-day Motion drops).
 */
export function isLongRunningSeasonalDrop(
  entry: Pick<DropScheduleEntry, "eventType" | "startAt" | "endAt">,
): boolean {
  if (entry.eventType.toLowerCase() !== "seasonal") return false;
  if (!entry.endAt) return true;
  if (!entry.startAt) return false;
  const s = Date.parse(entry.startAt);
  const e = Date.parse(entry.endAt);
  if (Number.isNaN(s) || Number.isNaN(e)) return false;
  return e - s > 30 * 86_400_000;
}

/**
 * Selects a balanced overview preview of recent past drops so simultaneous end-of-season
 * editions (e.g. Cream02 1st/2nd/3rd Edition all closing together) don't crowd out
 * recent limited-time shop drops. The full Past tab still shows every entry chronologically.
 */
export function selectRecentPastDropsPreview(
  past: DropScheduleEntry[],
  limit = 3,
): DropScheduleEntry[] {
  if (past.length <= limit) return past;

  const picked: DropScheduleEntry[] = [];
  const deferred: DropScheduleEntry[] = [];
  const seenSeasonalEndDays = new Set<string>();

  for (const item of past) {
    if (picked.length >= limit) break;
    const isSeasonal = item.eventType.toLowerCase() === "seasonal";
    const endDay = (item.endAt ?? item.startAt ?? "").slice(0, 10);
    if (isSeasonal && endDay && seenSeasonalEndDays.has(endDay)) {
      deferred.push(item);
      continue;
    }
    if (isSeasonal && endDay) {
      seenSeasonalEndDays.add(endDay);
    }
    picked.push(item);
  }

  for (const item of deferred) {
    if (picked.length >= limit) break;
    picked.push(item);
  }

  return picked;
}
