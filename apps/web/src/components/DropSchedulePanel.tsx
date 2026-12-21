import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ArrowUpRight, CalendarDays, ChevronRight } from "lucide-react";
import {
  classifyDropSchedule,
  computeDropProgressPct,
  formatDropCountdown,
  formatDropWindow,
  isLongRunningSeasonalDrop,
  selectRecentPastDropsPreview,
  type DropScheduleEntry,
} from "@objekt-stats/stats";
import { DataTime, useLiveRefresh } from "./DataTime";

export interface DropSchedulePanelData {
  serverNowIso: string;
  lastSyncedAt: string | null;
  failed: boolean;
  stale: boolean;
  changes: { name: string; cancelled: boolean }[];
  featuredActive: DropScheduleEntry | null;
  active: DropScheduleEntry[];
  upcoming: DropScheduleEntry[];
  past: DropScheduleEntry[];
}
type Tab = "overview" | "active" | "upcoming" | "past";

function EventLink({ item }: { item: DropScheduleEntry }) {
  return item.linkedRoundSlug ? (
    <Link
      to="/rounds/$slug"
      params={{ slug: item.linkedRoundSlug }}
      className="hover:underline underline-offset-4"
    >
      {item.name}{" "}
      <ChevronRight
        aria-hidden
        className="inline size-[1em] text-[var(--accent)]"
      />
    </Link>
  ) : (
    item.name
  );
}

function Counts({ item }: { item: DropScheduleEntry }) {
  if (!item.linkedRoundSlug) return <span>Awaiting indexed release</span>;
  return (
    <span className="tabular-nums">
      {item.linkedRoundMints?.toLocaleString()} mints ·{" "}
      {item.linkedRoundBuyers?.toLocaleString()}
      {item.linkedRoundBuyersIsFloor ? "+" : ""} est. wallets
    </span>
  );
}

function Post({ item }: { item: DropScheduleEntry }) {
  return item.twitterUrl?.startsWith("https://") ? (
    <a
      href={item.twitterUrl}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 text-xs text-zinc-300 hover:text-white hover:underline"
    >
      Announcement <ArrowUpRight size={13} />
    </a>
  ) : null;
}

function DropRow({
  item,
  now,
  expanded,
}: {
  item: DropScheduleEntry;
  now: number;
  expanded: boolean;
}) {
  const left = formatDropCountdown(
    item.status === "active"
      ? item.endAt
      : item.status === "upcoming"
        ? item.startAt
        : null,
    now,
  );
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-white/[0.07] px-4 py-3 sm:px-5">
      <div className="min-w-0 flex-auto basis-52">
        <div className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium text-zinc-100">
          <span className="min-w-0 break-words">
            <EventLink item={item} />
          </span>
          <span className="text-xs font-normal capitalize text-zinc-400">
            {item.eventType.replaceAll("_", " ")}
          </span>
        </div>
        <div className="mt-1 text-xs leading-5 text-zinc-400">
          <Counts item={item} />
        </div>
        {expanded && item.description && (
          <p className="mt-1 whitespace-pre-line break-words text-xs leading-relaxed text-zinc-400">
            {item.description}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-zinc-400 sm:flex-col sm:items-end">
        <span>{formatDropWindow(item.startAt, item.endAt, now)} UTC</span>
        {left && (
          <span className="tabular-nums text-zinc-100">
            {item.status === "active" ? left + " left" : "In " + left}
          </span>
        )}
        <Post item={item} />
      </div>
    </li>
  );
}

// A decorative card back, independent of release imagery or member identity.
function CardBack() {
  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute -right-2 top-2 h-28 w-24 opacity-65 max-[360px]:hidden sm:-right-4 sm:h-48 sm:w-44"
      viewBox="0 0 180 200"
      fill="none"
    >
      {[22, 9, -5].map((angle, i) => (
        <g
          key={angle}
          transform={`translate(${50 - i * 17} ${28 - i * 6}) rotate(${angle} 50 75)`}
        >
          <rect
            width="100"
            height="148"
            rx="10"
            fill="#141e30"
            stroke="var(--accent)"
            strokeWidth="1.3"
          />
          <rect
            x="5"
            y="5"
            width="90"
            height="138"
            rx="7"
            fill="var(--tint)"
            stroke="var(--accent)"
            strokeOpacity=".38"
          />
          {Array.from({ length: 16 }, (_, k) => (
            <ellipse
              key={k}
              cx="50"
              cy="74"
              rx="17"
              ry="40"
              transform={`rotate(${k * 11.25} 50 74)`}
              stroke="var(--accent)"
              strokeOpacity=".82"
              strokeWidth=".8"
            />
          ))}
          <path
            d="M50 56Q50 74 68 74Q50 74 50 92Q50 74 32 74Q50 74 50 56"
            fill="white"
          />
          <path
            d="M14 15h15M14 19h8M71 133h15M78 129h8"
            stroke="var(--accent)"
            strokeWidth="1.5"
          />
        </g>
      ))}
    </svg>
  );
}

export function DropSchedulePanel({
  schedule,
}: {
  schedule: DropSchedulePanelData;
}) {
  const [tab, setTab] = useState<Tab>("overview");
  const [now, setNow] = useState(() => Date.parse(schedule.serverNowIso));
  useEffect(() => {
    let timer: number | undefined;
    function resume() {
      window.clearInterval(timer);
      if (document.hidden) return;
      setNow(Date.now());
      timer = window.setInterval(() => setNow(Date.now()), 1000);
    }
    resume();
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, []);
  const entries = [...schedule.active, ...schedule.upcoming, ...schedule.past];
  const current = classifyDropSchedule(entries, now);
  const boundary = entries
    .flatMap((e) => [Date.parse(e.startAt ?? ""), Date.parse(e.endAt ?? "")])
    .filter((t) => t > Date.parse(schedule.serverNowIso))
    .sort((a, b) => a - b)[0];
  useLiveRefresh(schedule.active.length > 0, boundary);
  const item = current.featuredActive ?? current.upcoming[0];
  const opening = item?.status === "upcoming";
  const target = item && (opening ? item.startAt : item.endAt);
  const left = formatDropCountdown(target ?? null, now, {
    includeSeconds: true,
  });
  const progress =
    item && !opening
      ? computeDropProgressPct(item.startAt, item.endAt, now)
      : null;
  const preview = [
    ...current.active.slice(1, 3),
    ...current.upcoming.slice(opening ? 1 : 0, opening ? 3 : 2),
  ];
  const stale =
    schedule.stale ||
    schedule.failed ||
    (schedule.lastSyncedAt &&
      now - Date.parse(schedule.lastSyncedAt) > 30 * 60_000);
  return (
    <section
      aria-label="Drop schedule"
      className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-zinc-800 bg-[#141519]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
          <CalendarDays size={16} className="text-[var(--accent)]" />
          Drop schedule
        </h2>
        <div
          role="group"
          aria-label="Schedule views"
          className="flex max-w-full flex-wrap gap-x-1 text-xs"
        >
          {(["overview", "active", "upcoming", "past"] as const).map((t) => (
            <button
              type="button"
              key={t}
              aria-pressed={tab === t}
              onClick={() => setTab(t)}
              className="min-h-9 rounded-md px-2 capitalize text-zinc-400 hover:text-white aria-pressed:bg-zinc-700/60 aria-pressed:text-white"
            >
              {t === "overview" ? "Now" : t + " " + current[t].length}
            </button>
          ))}
        </div>
      </div>
      {stale && (
        <p
          role="status"
          className="border-t border-amber-300/15 bg-amber-300/5 px-4 py-2 text-xs leading-5 text-amber-200 sm:px-5"
        >
          {schedule.failed ? "Schedule check failed. " : ""}
          {entries.length
            ? "Showing saved dates. Check the announcement for changes."
            : "Schedule unavailable. Indexed releases are still searchable."}
        </p>
      )}
      {tab === "overview" ? (
        <>
          {item ? (
            <div className="relative isolate overflow-hidden border-t border-white/5 bg-[linear-gradient(105deg,var(--tint),transparent)] px-4 py-5 sm:px-5">
              <CardBack />
              <div className="relative space-y-2.5 min-[361px]:mr-16 sm:mr-36">
                <div className="flex items-center gap-2 text-xs font-medium text-[var(--accent)]">
                  <span className="size-1.5 rounded-full bg-current" />
                  {opening
                    ? "Next drop"
                    : isLongRunningSeasonalDrop(item)
                      ? "Active season"
                      : "Current drop"}
                  <span aria-hidden>·</span>
                  <span className="capitalize">
                    {item.eventType.replaceAll("_", " ")}
                  </span>
                </div>
                <h3 className="text-balance text-xl font-semibold leading-tight tracking-tight text-white sm:text-2xl">
                  <EventLink item={item} />
                </h3>
                <div className="text-sm text-zinc-300">
                  <Counts item={item} />
                </div>
                <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-zinc-300">
                  {left && (
                    <span>
                      {opening ? "Starts in" : "Ends in"}{" "}
                      <strong className="ml-1 font-mono text-base font-medium tabular-nums text-white">
                        {left}
                      </strong>
                    </span>
                  )}
                  <span>
                    {formatDropWindow(item.startAt, item.endAt, now)} UTC
                  </span>
                </div>
                <Post item={item} />
              </div>
              {progress !== null && (
                <div className="mt-4 sm:mr-36 h-1 overflow-hidden rounded-full bg-zinc-700">
                  <div
                    className="h-full bg-[var(--accent)]"
                    style={{ width: progress + "%" }}
                  />
                </div>
              )}
            </div>
          ) : (
            !stale && (
              <p className="p-5 text-sm text-zinc-400">
                No active or upcoming drops listed.
              </p>
            )
          )}
          <ul>
            {(preview.length
              ? preview
              : selectRecentPastDropsPreview(current.past, 2)
            ).map((e) => (
              <DropRow key={e.slug} item={e} now={now} expanded={false} />
            ))}
          </ul>
        </>
      ) : current[tab].length ? (
        <ul className="max-h-[32rem] overflow-y-auto">
          {current[tab].map((e) => (
            <DropRow key={e.slug} item={e} now={now} expanded />
          ))}
        </ul>
      ) : (
        <p className="p-5 text-sm text-zinc-400">No {tab} drops listed.</p>
      )}
      <div className="mt-auto flex flex-wrap items-center justify-between gap-x-3 border-t border-zinc-800 px-4 py-1.5 sm:px-5">
        {schedule.lastSyncedAt && (
          <DataTime label="Apollo" iso={schedule.lastSyncedAt} />
        )}
        <details className="text-xs leading-5 text-zinc-400">
          <summary className="cursor-pointer py-2 hover:text-white">
            Schedule details
            {schedule.changes.length
              ? " · " + schedule.changes.length + " changes"
              : ""}
          </summary>
          <p className="pb-2">
            The Worker checks Apollo about every 30 minutes. A drop runs from
            its listed start until its end. Open-ended seasons can remain
            active. A stats link requires one release with the same event ID.
            Wallet counts are estimates. A + indicates a possible lower bound.
          </p>
          {schedule.changes.map((e) => (
            <p key={e.name}>
              {e.name} · {e.cancelled ? "Cancelled" : "No longer listed"}
            </p>
          ))}
        </details>
      </div>
    </section>
  );
}
