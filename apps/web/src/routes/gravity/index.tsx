import { PopularityChoice } from "../../components/PopularityChoice";
import { Link, createFileRoute } from "@tanstack/react-router";
import {
  ArrowRight,
  Crown,
  Flame,
  Scale,
  Search,
  Sparkles,
  TrendingUp,
  Users,
  Vote,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { shortenAddress } from "@objekt-stats/stats";
import {
  getGravityOverview,
  type GravityArtistSlug,
} from "../../lib/server/gravity-queries";

export const Route = createFileRoute("/gravity/")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { artist?: GravityArtistSlug; tab?: string } => ({
    artist: search.artist === "artms" ? "artms" : undefined,
    tab:
      typeof search.tab === "string" &&
      ["archive", "economy", "voters", "members"].includes(search.tab)
        ? search.tab
        : undefined,
  }),
  loaderDeps: ({ search }) => ({
    artist: search.artist ?? "triples",
    evidence: search.evidence,
  }),
  loader: ({ deps }) => getGravityOverview({ data: deps }),
  head: ({ loaderData }) => {
    const artistName = loaderData?.artist?.name ?? "tripleS";
    const totalComo = loaderData?.macro.totalComo ?? 0;
    const totalGravities = loaderData?.macro.totalGravities ?? 0;
    const title = `${artistName} Gravity & COMO Voting Analytics — Objekt Stats`;
    const desc = `Track all ${totalGravities} ${artistName} Gravities and ${totalComo.toLocaleString()} COMO burned on Polygon, Abstract and Base with indexed results, concentration, unique supporters per candidate, top voters, and member backing vs. Objekt demand.`;
    return {
      meta: [
        { title },
        { name: "description", content: desc },
        { property: "og:title", content: title },
        { property: "og:description", content: desc },
      ],
    };
  },
  component: GravityOverviewPage,
});

function formatCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  return n.toLocaleString();
}

function formatDateShort(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function formatCountdown(targetIso: string, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.parse(targetIso) - nowMs) / 1000));
  const d = Math.floor(diffSec / 86400);
  const h = Math.floor((diffSec % 86400) / 3600);
  const m = Math.floor((diffSec % 3600) / 60);
  const s = diffSec % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  return `${m}m ${s}s`;
}

function GravityOverviewPage() {
  const data = Route.useLoaderData();
  const search = Route.useSearch();

  const isArtms = search.artist === "artms";
  const artistName = data.artist?.name ?? (isArtms ? "ARTMS" : "tripleS");
  const accent = isArtms ? "#ED0090" : "#22AEFF";

  const [activeTab, setActiveTab] = useState<
    "archive" | "economy" | "voters" | "members"
  >(
    (search.tab as "archive" | "economy" | "voters" | "members" | undefined) ??
      "archive",
  );
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<
    "all" | "grand-gravity" | "event-gravity" | "abstract" | "polygon" | "base" | "flips"
  >("all");
  const [archiveSort, setArchiveSort] = useState<
    "newest" | "como_desc" | "voters_desc" | "whale_desc"
  >("newest");
  const [hoveredBarIdx, setHoveredBarIdx] = useState<number | null>(null);
  const [hoveredMemberId, setHoveredMemberId] = useState<string | null>(null);
  const [memberSort, setMemberSort] = useState<
    "como_desc" | "rel_desc" | "delta_desc" | "delta_asc"
  >("rel_desc");
  const [nowMs, setNowMs] = useState(() => Date.parse(data.serverNowIso));

  useEffect(() => {
    if (data.activeOrUpcoming.length === 0) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [data.activeOrUpcoming.length]);

  const filteredArchive = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = data.archive.filter((g) => {
      if (typeFilter === "grand-gravity" && g.gravityType !== "grand-gravity")
        return false;
      if (typeFilter === "event-gravity" && g.gravityType !== "event-gravity")
        return false;
      if (typeFilter === "base" && g.chain !== "base") return false;
      if (typeFilter === "abstract" && g.chain !== "abstract") return false;
      if (typeFilter === "polygon" && g.chain !== "polygon") return false;
      if (typeFilter === "flips" && g.flippedPollsCount === 0) return false;
      if (q) {
        const hay =
          `${g.title} ${g.description ?? ""} ${g.winnerSummary ?? ""} #${g.cosmoId}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (archiveSort === "como_desc") {
      return [...list].sort((a, b) => b.totalComo - a.totalComo);
    }
    if (archiveSort === "voters_desc") {
      return [...list].sort((a, b) => b.uniqueVoters - a.uniqueVoters);
    }
    if (archiveSort === "whale_desc") {
      return [...list].sort((a, b) => b.top10SharePct - a.top10SharePct);
    }
    return list;
  }, [data.archive, query, typeFilter, archiveSort]);

  const sortedMembers = useMemo(() => {
    const copy = [...data.memberComparison];
    if (memberSort === "como_desc") {
      return copy.sort(
        (a, b) =>
          b.soloTotalComo - a.soloTotalComo || b.allTotalComo - a.allTotalComo,
      );
    }
    if (memberSort === "delta_desc") {
      return copy.sort((a, b) => b.indexDelta - a.indexDelta);
    }
    if (memberSort === "delta_asc") {
      return copy.sort((a, b) => a.indexDelta - b.indexDelta);
    }
    return copy.sort(
      (a, b) =>
        b.gravityRelativeIndex - a.gravityRelativeIndex ||
        b.soloTotalComo - a.soloTotalComo,
    );
  }, [data.memberComparison, memberSort]);

  const { macro } = data;
  const maxTimelineComo = useMemo(
    () => Math.max(1, ...data.burnTimeline.map((b) => b.totalComo)),
    [data.burnTimeline],
  );

  const scatterMembers = useMemo(
    () =>
      data.memberComparison.filter(
        (m) => m.soloPollsAppeared > 0 && m.objektRelativeIndex > 0,
      ),
    [data.memberComparison],
  );

  const scatterMax = useMemo(() => {
    if (scatterMembers.length === 0) return 2.0;
    const mx = Math.max(
      ...scatterMembers.map((m) =>
        Math.max(m.gravityRelativeIndex, m.objektRelativeIndex),
      ),
    );
    return Math.max(1.6, Math.ceil((mx + 0.15) * 4) / 4);
  }, [scatterMembers]);

  const topOverperformer = useMemo(() => {
    if (scatterMembers.length === 0) return null;
    return [...scatterMembers].sort((a, b) => b.indexDelta - a.indexDelta)[0];
  }, [scatterMembers]);

  const topObjektSkew = useMemo(() => {
    if (scatterMembers.length === 0) return null;
    return [...scatterMembers].sort((a, b) => a.indexDelta - b.indexDelta)[0];
  }, [scatterMembers]);

  return (
    <div className="space-y-7">
      {/* Live / Upcoming Gravity Hero Banner */}
      {data.activeOrUpcoming.length > 0 && (
        <section className="rounded-xl border border-emerald-500/30 bg-gradient-to-r from-emerald-950/35 via-[#121216] to-[#121216] p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-zinc-800/80">
            <div className="flex items-center gap-2 text-xs font-medium text-emerald-300">
              <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
              ACTIVE &amp; UPCOMING {artistName.toUpperCase()} GRAVITIES
            </div>
            <span className="text-[11px] font-mono text-zinc-400">
              Active poll totals are provisional
            </span>
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {data.activeOrUpcoming.map((g) => (
              <Link
                key={g.cosmoId}
                to="/gravity/$gravityId"
                params={{ gravityId: String(g.cosmoId) }}
                className="group flex items-center gap-3.5 rounded-lg border border-zinc-800/90 bg-[#0e0e11] p-3 hover:border-zinc-600 transition-colors"
              >
                {g.bannerImageUrl && (
                  <img
                    src={g.bannerImageUrl}
                    alt={g.title}
                    className="h-14 w-20 rounded-md object-cover shrink-0 border border-zinc-800"
                  />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-mono uppercase ${
                        g.status === "live"
                          ? "bg-emerald-500/20 text-emerald-300"
                          : g.status === "counting"
                            ? "bg-amber-500/20 text-amber-300"
                            : "bg-sky-500/20 text-sky-300"
                      }`}
                    >
                      {g.status === "live"
                        ? "LIVE VOTING"
                        : g.status === "counting"
                          ? "REVEALING"
                          : "UPCOMING"}
                    </span>
                    <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                      {g.status === "upcoming"
                        ? `Starts in ${formatCountdown(g.startAt, nowMs)}`
                        : `Ends in ${formatCountdown(g.endAt, nowMs)}`}
                    </span>
                  </div>
                  <div className="mt-1 truncate text-sm font-semibold text-white group-hover:text-sky-300 transition-colors">
                    {g.title}
                  </div>
                  <div className="mt-0.5 flex items-center gap-3 text-xs font-mono text-zinc-400 tabular-nums">
                    <span>{g.totalComo.toLocaleString()} COMO</span>
                    <span>{g.uniqueVoters.toLocaleString()} voters</span>
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 text-zinc-500 group-hover:text-white shrink-0" />
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Editorial Header + Inline Macro Metric Strip */}
      <header className="border-b border-zinc-800/90 pb-6 space-y-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div className="space-y-1 max-w-2xl">
            <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">
              {artistName}{" "}
              <span className="font-normal text-zinc-400">
                Gravity Analytics
              </span>
            </h1>
            <p className="text-sm text-zinc-400">
              Polygon, Abstract and Base · {macro.partial} polls have partial coverage or await reconciliation.
              Totals include indexed votes. Leader comparisons require complete results and untied leaders.
            </p>
          </div>
          {data.syncStatus && (
            <div className="text-[11px] font-mono text-zinc-500 shrink-0">
              {data.syncStatus.chain} Gravity capture{" "}
              <span className="text-zinc-300">
                #{data.syncStatus.lastBlock.toLocaleString()}<br />{data.syncStatus.capturedAt}
              </span>
            </div>
          )}
        </div>

        {/* Inline Metric Strip */}
        <div className="flex flex-wrap items-baseline gap-x-8 gap-y-3 pt-1">
          <div>
            <div className="text-xs text-zinc-500">All-Time COMO Burned</div>
            <div className="mt-0.5 flex items-baseline gap-2">
              <span className="font-mono text-xl font-semibold text-white tabular-nums">
                {macro.totalComo.toLocaleString()}
              </span>
              <span className="text-xs text-zinc-500 font-mono tabular-nums">
                {formatCompact(macro.polygonComo)} Poly ·{" "}
                {formatCompact(macro.abstractComo)} Abs · {formatCompact(macro.baseComo)} Base
              </span>
            </div>
          </div>

          <div className="hidden sm:block h-7 w-px bg-zinc-800 self-center" />

          <div>
            <div className="text-xs text-zinc-500">Gravities / Polls</div>
            <div className="mt-0.5 flex items-baseline gap-2">
              <span className="font-mono text-xl font-semibold text-white tabular-nums">
                {macro.totalGravities}
              </span>
              <span className="text-xs text-zinc-500 tabular-nums">
                {macro.totalPolls} polls · {formatCompact(macro.totalVotes)}{" "}
                votes
              </span>
            </div>
          </div>

          <div className="hidden sm:block h-7 w-px bg-zinc-800 self-center" />

          <div>
            <div className="text-xs text-zinc-500">Unique Voters</div>
            <div className="mt-0.5 flex items-baseline gap-2">
              <span className="font-mono text-xl font-semibold text-white tabular-nums">
                {macro.uniqueVotersAllTime.toLocaleString()}
              </span>
              <span className="text-xs text-zinc-500">distinct wallets</span>
            </div>
          </div>

          <div className="hidden sm:block h-7 w-px bg-zinc-800 self-center" />

          <div>
            <div className="text-xs text-zinc-500">Avg Top-10 Whale Share</div>
            <div className="mt-0.5 flex items-baseline gap-2">
              <span className="font-mono text-xl font-semibold text-amber-300 tabular-nums">
                {macro.avgTop10SharePct.toFixed(1)}%
              </span>
              <span className="text-xs text-zinc-500 font-mono tabular-nums">
                Gini {macro.avgGini.toFixed(2)}
              </span>
            </div>
          </div>

          <div className="hidden sm:block h-7 w-px bg-zinc-800 self-center" />

          <div>
            <div className="text-xs text-zinc-500">Different leaders</div>
            <div className="mt-0.5 flex items-baseline gap-2">
              <span className="font-mono text-xl font-semibold text-rose-400 tabular-nums">
                {macro.flippedPollsCount}
              </span>
              <span className="text-xs text-zinc-500 tabular-nums">
                {macro.flipRatePct.toFixed(1)}% of {macro.revealedPollsCount}{" "}
                comparable polls
              </span>
            </div>
          </div>

          <div className="hidden sm:block h-7 w-px bg-zinc-800 self-center" />

          <div>
            <div className="text-xs text-zinc-500">Avg Final-Window Snipe</div>
            <div className="mt-0.5 flex items-baseline gap-2">
              <span className="font-mono text-xl font-semibold text-sky-400 tabular-nums">
                {macro.avgLastHourSnipePct.toFixed(1)}%
              </span>
              <span className="text-xs text-zinc-500">of poll COMO</span>
            </div>
          </div>
        </div>
      </header>

      {/* Primary Section Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-zinc-800/80 pb-3">
        {(
          [
            {
              id: "archive",
              label: "Gravity Archive",
              icon: Vote,
              count: data.archive.length,
            },
            {
              id: "economy",
              label: "COMO and supporters",
              icon: Flame,
              count: data.whaleFlips.length,
            },
            {
              id: "voters",
              label: "All-Time Top Voters",
              icon: Crown,
              count: data.topAllTimeVoters.length,
            },
            {
              id: "members",
              label: "Member Backing vs. Demand",
              icon: Scale,
              count: scatterMembers.length,
            },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                active
                  ? "bg-zinc-800 text-white"
                  : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
              }`}
            >
              <Icon
                className="h-3.5 w-3.5"
                style={active ? { color: accent } : undefined}
              />
              <span>{tab.label}</span>
              <span className="font-mono text-[10px] text-zinc-500">
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Empty state if Gravity backfill hasn't been seeded yet */}
      {data.archive.length === 0 && (
        <div className="rounded-xl border border-zinc-800 bg-[#121215] p-8 text-center space-y-2">
          <p className="text-sm font-medium text-zinc-200">
            No Gravity data seeded in D1 yet.
          </p>
          <p className="text-xs text-zinc-500">
            Run{" "}
            <code className="rounded bg-zinc-900 px-1.5 py-0.5 text-zinc-300">
              npm run indexer -- sync-gravity-all
            </code>{" "}
            and import the generated SQL files into D1.
          </p>
        </div>
      )}

      {/* TAB 1: GRAVITY ARCHIVE */}
      {activeTab === "archive" && data.archive.length > 0 && (
        <section className="space-y-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "grand-gravity", label: "Grand Gravity" },
                  { id: "event-gravity", label: "Event Gravity" },
                  { id: "base", label: "Base" },
                  { id: "abstract", label: "Abstract" },
                  { id: "polygon", label: "Polygon" },
                  { id: "flips", label: "Different leaders" },
                ] as const
              ).map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setTypeFilter(chip.id)}
                  className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                    typeFilter === chip.id
                      ? "border-zinc-600 bg-zinc-800 text-white"
                      : "border-zinc-800/90 bg-[#121215] text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {chip.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 sm:w-64 sm:flex-none">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search Gravity title or winner..."
                  className="w-full rounded-md border border-zinc-800 bg-[#121215] py-1.5 pl-8 pr-3 text-xs text-white placeholder:text-zinc-500 focus:border-zinc-600 focus:outline-none"
                />
              </div>
              <select
                value={archiveSort}
                onChange={(e) =>
                  setArchiveSort(e.target.value as typeof archiveSort)
                }
                aria-label="Sort gravities"
                className="rounded-md border border-zinc-800 bg-[#121215] px-2.5 py-1.5 text-xs text-zinc-200 focus:border-zinc-600 focus:outline-none"
              >
                <option value="newest">Newest First</option>
                <option value="como_desc">Most COMO Burned</option>
                <option value="voters_desc">Most Unique Voters</option>
                <option value="whale_desc">Highest Whale Share</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-zinc-800/90 bg-[#111114]">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-zinc-800/90 text-[11px] uppercase tracking-wider text-zinc-500">
                  <th className="py-3 pl-4 pr-3 font-medium">Gravity</th>
                  <th className="px-3 py-3 font-medium">Date</th>
                  <th className="px-3 py-3 font-medium text-right">COMO Burned</th>
                  <th className="px-3 py-3 font-medium text-right">Voters</th>
                  <th className="px-3 py-3 font-medium text-right">Top-10 Share</th>
                  <th className="px-3 py-3 font-medium text-right">Final Snipe</th>
                  <th className="py-3 pl-3 pr-4 font-medium">Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {filteredArchive.map((g) => (
                  <tr
                    key={g.cosmoId}
                    className="group hover:bg-zinc-900/60 transition-colors"
                  >
                    <td className="py-3 pl-4 pr-3">
                      <Link
                        to="/gravity/$gravityId"
                        params={{ gravityId: String(g.cosmoId) }}
                        className="flex items-center gap-3 min-w-[240px]"
                      >
                        {g.bannerImageUrl ? (
                          <img
                            src={g.bannerImageUrl}
                            alt=""
                            loading="lazy"
                            className="h-10 w-16 rounded object-cover border border-zinc-800 shrink-0"
                          />
                        ) : (
                          <div className="h-10 w-16 rounded border border-zinc-800 bg-zinc-900 shrink-0" />
                        )}
                        <div className="min-w-0">
                          <div className="font-medium text-zinc-100 group-hover:text-white line-clamp-1">
                            {g.title}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                            <span
                              className={`rounded px-1.5 py-0.5 ${
                                g.gravityType === "grand-gravity"
                                  ? "bg-amber-500/15 text-amber-300"
                                  : "bg-zinc-800 text-zinc-400"
                              }`}
                            >
                              {g.gravityType === "grand-gravity"
                                ? "GRAND"
                                : "EVENT"}
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.5 ${
                                g.chain === "abstract"
                                  ? "bg-emerald-500/15 text-emerald-300"
                                  : "bg-purple-500/15 text-purple-300"
                              }`}
                            >
                              {g.chain === "base" ? "BASE" : g.chain === "abstract" ? "ABS" : "POLY"}
                            </span>
                            {g.pollCount > 1 && (
                              <span className="text-zinc-400">
                                {g.pollCount} polls
                              </span>
                            )}
                            {g.flippedPollsCount > 0 && (
                              <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-rose-300">
                                Different leaders
                              </span>
                            )}
                          </div>
                        </div>
                      </Link>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap font-mono text-zinc-400">
                      {formatDateShort(g.startAt)}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap text-right font-mono font-semibold text-white tabular-nums">
                      {g.totalComo > 0 ? g.totalComo.toLocaleString() : "—"}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap text-right font-mono text-zinc-300 tabular-nums">
                      {g.uniqueVoters > 0 ? g.uniqueVoters.toLocaleString() : "—"}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap text-right font-mono tabular-nums">
                      {g.totalComo > 0 ? (
                        <span
                          className={
                            g.top10SharePct >= 50
                              ? "text-amber-300"
                              : "text-zinc-300"
                          }
                        >
                          {g.top10SharePct.toFixed(1)}%
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap text-right font-mono text-zinc-400 tabular-nums">
                      {g.totalComo > 0 ? `${g.avgLastHourPct.toFixed(0)}%` : "—"}
                    </td>
                    <td className="py-3 pl-3 pr-4 max-w-[220px]">
                      <div className="truncate text-zinc-200">
                        {g.winnerSummary ?? (g.status === "live" ? "Voting live" : "—")}
                      </div>
                      {g.decisiveTopVoters !== null && g.winningMarginPct !== null && (
                        <div className="text-[10px] font-mono text-zinc-500">
                          +{g.winningMarginPct.toFixed(1)}% margin · top{" "}
                          {g.decisiveTopVoters}{" "}
                          {g.decisiveTopVoters === 1 ? "whale" : "whales"}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {filteredArchive.length === 0 && (
              <div className="py-10 text-center text-xs text-zinc-500">
                No Gravities match your current filters.
              </div>
            )}
          </div>
        </section>
      )}

      {/* TAB 2: MACRO COMO ECONOMY & Different leadersS */}
      {activeTab === "economy" && data.archive.length > 0 && (
        <section className="space-y-6">
          {/* Interactive COMO Burned Over Time Chart */}
          <div className="rounded-xl border border-zinc-800/90 bg-[#111114] p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  COMO Burned per Gravity Over Time
                </h2>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Chronological burn across Polygon (purple), Abstract (cyan) and Base (blue).
                  Click any bar to open its full poll breakdown.
                </p>
              </div>
              <div className="flex items-center gap-4 text-[11px] font-mono text-zinc-400">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-sm bg-purple-400" />
                  Polygon
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="h-2 w-2 rounded-sm"
                    style={{ backgroundColor: accent }}
                  />
                  Abstract
                </span>
                <span className="text-blue-400">Base</span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-rose-400" />
                  Different leaders
                </span>
              </div>
            </div>

            {hoveredBarIdx !== null && data.burnTimeline[hoveredBarIdx] ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-[#0c0c0e] px-3 py-2 text-xs">
                <div className="font-medium text-white truncate max-w-md">
                  {data.burnTimeline[hoveredBarIdx]!.title}
                </div>
                <div className="flex flex-wrap items-center gap-4 font-mono text-[11px] text-zinc-300 tabular-nums">
                  <span>{formatDateShort(data.burnTimeline[hoveredBarIdx]!.startAt)}</span>
                  <span className="text-white font-semibold">
                    {data.burnTimeline[hoveredBarIdx]!.totalComo.toLocaleString()} COMO
                  </span>
                  <span>
                    {data.burnTimeline[hoveredBarIdx]!.uniqueVoters.toLocaleString()} voters
                  </span>
                  <span className="text-amber-300">
                    Top-10: {data.burnTimeline[hoveredBarIdx]!.top10SharePct.toFixed(1)}%
                  </span>
                </div>
              </div>
            ) : (
              <div className="rounded-lg border border-zinc-800/60 bg-[#0c0c0e] px-3 py-2 text-xs text-zinc-500">
                Hover over any Gravity bar to inspect COMO burned, voter turnout, and whale share.
              </div>
            )}

            <div className="overflow-x-auto">
              <svg
                viewBox={`0 0 ${Math.max(760, data.burnTimeline.length * 10)} 220`}
                className="w-full h-56 min-w-[680px]"
                role="img"
                aria-label="COMO burned per Gravity over time"
              >
                {[0.25, 0.5, 0.75, 1].map((frac) => {
                  const y = 190 - frac * 170;
                  return (
                    <g key={frac}>
                      <line
                        x1={0}
                        x2={Math.max(760, data.burnTimeline.length * 10)}
                        y1={y}
                        y2={y}
                        stroke="#27272a"
                        strokeDasharray="3 3"
                      />
                      <text
                        x={4}
                        y={y - 4}
                        fill="#71717a"
                        fontSize={10}
                        fontFamily="monospace"
                      >
                        {formatCompact(Math.round(maxTimelineComo * frac))}
                      </text>
                    </g>
                  );
                })}
                {data.burnTimeline.map((item, i) => {
                  const svgW = Math.max(760, data.burnTimeline.length * 10);
                  const step = svgW / Math.max(1, data.burnTimeline.length);
                  const barW = Math.max(3, step - 2.5);
                  const barH = Math.max(2, (item.totalComo / maxTimelineComo) * 170);
                  const x = i * step + 1;
                  const y = 190 - barH;
                  const fill =
                    item.chain === "polygon" ? "#a855f7" : item.chain === "base" ? "#407dff" : accent;
                  const isHovered = hoveredBarIdx === i;
                  return (
                    <g
                      key={item.cosmoId}
                      onMouseEnter={() => setHoveredBarIdx(i)}
                      onMouseLeave={() => setHoveredBarIdx(null)}
                      className="cursor-pointer"
                    >
                      <Link
                        to="/gravity/$gravityId"
                        params={{ gravityId: String(item.cosmoId) }}
                      >
                        <rect
                          x={x}
                          y={y}
                          width={barW}
                          height={barH}
                          rx={1.5}
                          fill={fill}
                          opacity={hoveredBarIdx === null || isHovered ? 0.92 : 0.35}
                        />
                        {item.flipped && (
                          <circle
                            cx={x + barW / 2}
                            cy={Math.max(8, y - 5)}
                            r={2.5}
                            fill="#fb7185"
                          />
                        )}
                      </Link>
                    </g>
                  );
                })}
                <line
                  x1={0}
                  x2={Math.max(760, data.burnTimeline.length * 10)}
                  y1={190}
                  y2={190}
                  stroke="#3f3f46"
                />
              </svg>
            </div>
          </div>

          {/* Different leaders Spotlight */}
          {data.whaleFlips.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-rose-400" />
                    Different leaders by COMO and supporters
                  </h2>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Each wallet counts once per candidate it supports. A wallet can support several candidates.
                  </p>
                </div>
                <span className="font-mono text-xs text-rose-300">
                  {macro.flippedPollsCount} / {macro.revealedPollsCount} polls (
                  {macro.flipRatePct.toFixed(1)}%)
                </span>
              </div>

              <div className="grid gap-3 md:grid-cols-2">
                {data.whaleFlips.slice(0, 10).map((f) => (
                  <Link
                    key={f.cosmoPollId}
                    to="/gravity/$gravityId"
                    params={{ gravityId: String(f.gravityId) }}
                    search={{ poll: f.cosmoPollId }}
                    className="group rounded-xl border border-zinc-800/90 bg-[#111114] p-4 hover:border-rose-500/40 transition-colors space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white group-hover:text-rose-200 line-clamp-1">
                          {f.gravityTitle}
                        </div>
                        <div className="text-[11px] text-zinc-500 font-mono mt-0.5">
                          {formatDateShort(f.startAt)} · {f.totalComo.toLocaleString()}{" "}
                          COMO · {f.uniqueVoters.toLocaleString()} voters
                        </div>
                      </div>
                      {f.decisiveTopVoters !== null && (
                        <span className="shrink-0 rounded bg-rose-500/15 px-2 py-0.5 text-[10px] font-mono text-rose-300">
                          Margin exceeded by top {f.decisiveTopVoters}
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2.5 text-xs">
                      <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 p-2.5">
                        <div className="text-[10px] font-mono uppercase text-amber-300">
                          COMO Winner
                        </div>
                        <div className="mt-1 font-medium text-white truncate">
                          {f.comoWinnerTitle}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-zinc-400 tabular-nums">
                          {f.comoWinnerComo.toLocaleString()} COMO ·{" "}
                          {f.comoWinnerVoters.toLocaleString()} voters
                        </div>
                      </div>
                      <div className="rounded-lg border border-sky-500/25 bg-sky-500/5 p-2.5">
                        <div className="text-[10px] font-mono uppercase text-sky-300">
                          Most unique supporters
                        </div>
                        <div className="mt-1 font-medium text-white truncate">
                          {f.voterWinnerTitle}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-zinc-400 tabular-nums">
                          {f.voterWinnerComo.toLocaleString()} COMO ·{" "}
                          {f.voterWinnerVoters.toLocaleString()} voters
                        </div>
                      </div>
                    </div>
                  </Link>
                ))}
              </div>
            </div>
          )}

          {/* Biggest Gravities & Closest Races Side-by-Side */}
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-zinc-800/90 bg-[#111114] p-4 space-y-3">
              <h3 className="text-sm font-semibold text-white">
                Biggest Gravities by COMO Burned
              </h3>
              <div className="divide-y divide-zinc-800/60">
                {data.biggestGravities.slice(0, 10).map((g, idx) => (
                  <Link
                    key={g.cosmoId}
                    to="/gravity/$gravityId"
                    params={{ gravityId: String(g.cosmoId) }}
                    className="flex items-center justify-between gap-3 py-2.5 hover:bg-zinc-900/50 -mx-2 px-2 rounded transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-5 font-mono text-xs text-zinc-500 tabular-nums">
                        #{idx + 1}
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-zinc-100 truncate">
                          {g.title}
                        </div>
                        <div className="text-[10px] font-mono text-zinc-500">
                          {formatDateShort(g.startAt)} ·{" "}
                          {g.uniqueVoters.toLocaleString()} voters
                        </div>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="font-mono text-xs font-semibold text-white tabular-nums">
                        {g.totalComo.toLocaleString()}
                      </div>
                      <div className="font-mono text-[10px] text-zinc-500">
                        Top-10: {g.top10SharePct.toFixed(0)}%
                      </div>
                    </div>
                  </Link>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-zinc-800/90 bg-[#111114] p-4 space-y-3">
              <h3 className="text-sm font-semibold text-white">
                Closest Finishes (Tightest COMO Margins)
              </h3>
              <div className="divide-y divide-zinc-800/60">
                {data.closestRaces.slice(0, 10).map((r, idx) => (
                  <Link
                    key={r.cosmoPollId}
                    to="/gravity/$gravityId"
                    params={{ gravityId: String(r.gravityId) }}
                    search={{ poll: r.cosmoPollId }}
                    className="flex items-center justify-between gap-3 py-2.5 hover:bg-zinc-900/50 -mx-2 px-2 rounded transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="w-5 font-mono text-xs text-zinc-500 tabular-nums">
                        #{idx + 1}
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-zinc-100 truncate">
                          {r.gravityTitle}
                        </div>
                        <div className="text-[10px] text-zinc-400 truncate">
                          <span className="text-emerald-300">{r.winnerTitle}</span>{" "}
                          def.{" "}
                          <span className="text-zinc-300">{r.runnerUpTitle}</span>
                        </div>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="font-mono text-xs font-semibold text-amber-300 tabular-nums">
                        +{r.winningMarginPct.toFixed(2)}%
                      </div>
                      <div className="font-mono text-[10px] text-zinc-500 tabular-nums">
                        +{r.winningMarginComo.toLocaleString()} COMO
                      </div>
                    </div>
                  </Link>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* TAB 3: ALL-TIME TOP VOTERS (WHALES) */}
      {activeTab === "voters" && data.topAllTimeVoters.length > 0 && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-white">
                All-Time Top {artistName} Gravity Voters
              </h2>
              <p className="text-xs text-zinc-400 mt-0.5">
                Ranked by cumulative COMO spent across Polygon, Abstract and Base.
                Click any voter to inspect their full Objekt cost &amp; Gravity
                history on User Cost.
              </p>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-zinc-800/90 bg-[#111114]">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-zinc-800/90 text-[11px] uppercase tracking-wider text-zinc-500">
                  <th className="py-3 pl-4 pr-2 font-medium">#</th>
                  <th className="px-3 py-3 font-medium">Voter</th>
                  <th className="px-3 py-3 font-medium text-right">
                    Total COMO
                  </th>
                  <th className="px-3 py-3 font-medium text-right">
                    Polls / Gravities
                  </th>
                  <th className="px-3 py-3 font-medium text-right">
                    Win Rate
                  </th>
                  <th className="px-3 py-3 font-medium">Biggest Poll</th>
                  <th className="py-3 pl-3 pr-4 font-medium text-right">
                    Chain
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {data.topAllTimeVoters.map((v) => (
                  <tr
                    key={v.wallet}
                    className="hover:bg-zinc-900/60 transition-colors"
                  >
                    <td className="py-2.5 pl-4 pr-2 font-mono text-zinc-500 tabular-nums">
                      #{v.rank}
                    </td>
                    <td className="px-3 py-2.5">
                      <Link
                        to="/wallet"
                        search={{ q: v.nickname ?? v.wallet }}
                        className="inline-flex items-center gap-2 hover:text-sky-300 transition-colors"
                      >
                        <span className="font-medium text-white">
                          {v.nickname ?? shortenAddress(v.wallet)}
                        </span>
                        {v.nickname && (
                          <span className="font-mono text-[10px] text-zinc-500">
                            {shortenAddress(v.wallet)}
                          </span>
                        )}
                      </Link>
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono font-semibold text-white tabular-nums">
                      {v.totalComo.toLocaleString()}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono text-zinc-300 tabular-nums">
                      {v.pollsParticipated} / {v.gravitiesParticipated}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                      {v.winRatePct !== null ? (
                        <span
                          className={
                            v.winRatePct >= 65
                              ? "text-emerald-400"
                              : "text-zinc-300"
                          }
                        >
                          {v.winRatePct.toFixed(0)}%
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="px-3 py-2.5 max-w-[230px]">
                      {v.maxSinglePollGravityId ? (
                        <Link
                          to="/gravity/$gravityId"
                          params={{
                            gravityId: String(v.maxSinglePollGravityId),
                          }}
                          className="block truncate text-zinc-300 hover:text-white"
                        >
                          <span className="font-mono text-amber-300 mr-1.5">
                            {v.maxSinglePollComo.toLocaleString()}
                          </span>
                          {v.maxSinglePollTitle}
                        </Link>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="py-2.5 pl-3 pr-4 text-right font-mono text-[10px]">
                      <span
                        className={`rounded px-1.5 py-0.5 ${
                          v.chains === "both"
                            ? "bg-sky-500/15 text-sky-300"
                            : v.chains === "abstract"
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-purple-500/15 text-purple-300"
                        }`}
                      >
                        {v.chains === "both" ? "POLY + ABS" : v.chains.toUpperCase()}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 4: MEMBER GRAVITY BACKING VS. OBJEKT SALES */}
      {activeTab === "members" && (
        <section className="space-y-6">
          <PopularityChoice />
          <div className="grid gap-4 lg:grid-cols-3">
            <div className="rounded-xl border border-zinc-800/90 bg-[#111114] p-4 space-y-1">
              <div className="text-xs text-zinc-500 flex items-center gap-1.5">
                <TrendingUp className="h-3.5 w-3.5 text-sky-400" />
                Gravity ↔ Objekt Demand Correlation
              </div>
              <div className="flex items-baseline gap-3 pt-1">
                <span className="font-mono text-2xl font-bold text-white tabular-nums">
                  {data.correlation.pearsonR !== null
                    ? `r = ${data.correlation.pearsonR.toFixed(2)}`
                    : "N/A"}
                </span>
                {data.correlation.spearmanRho !== null && (
                  <span className="font-mono text-xs text-zinc-400">
                    Spearman ρ = {data.correlation.spearmanRho.toFixed(2)}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-zinc-500 pt-1">
                Compares each member’s normalized Relative Backing Index (1.00×
                = poll average) in solo member-selection Gravities against their
                average share of mints in ranked member-choice drops, relative
                to the group average.
              </p>
            </div>

            <div className="rounded-xl border border-zinc-800/90 bg-[#111114] p-4 space-y-1">
              <div className="text-xs text-zinc-500">
                Biggest Gravity Overperformer
              </div>
              {topOverperformer ? (
                <>
                  <div className="flex items-center gap-2 pt-1">
                    <span
                      className="h-3 w-3 rounded-full shrink-0"
                      style={{ backgroundColor: topOverperformer.hexColor }}
                    />
                    <span className="text-lg font-semibold text-white">
                      {topOverperformer.code} {topOverperformer.name}
                    </span>
                    <span className="font-mono text-xs text-emerald-400">
                      +{topOverperformer.indexDelta.toFixed(2)}×
                    </span>
                  </div>
                  <p className="text-[11px] text-zinc-400 font-mono">
                    Gravity {topOverperformer.gravityRelativeIndex.toFixed(2)}×
                    vs. Objekt {topOverperformer.objektRelativeIndex.toFixed(2)}×
                  </p>
                </>
              ) : (
                <div className="text-xs text-zinc-500 pt-2">
                  Not enough solo member polls yet.
                </div>
              )}
            </div>

            <div className="rounded-xl border border-zinc-800/90 bg-[#111114] p-4 space-y-1">
              <div className="text-xs text-zinc-500">
                Strongest Objekt-Skewed Member
              </div>
              {topObjektSkew ? (
                <>
                  <div className="flex items-center gap-2 pt-1">
                    <span
                      className="h-3 w-3 rounded-full shrink-0"
                      style={{ backgroundColor: topObjektSkew.hexColor }}
                    />
                    <span className="text-lg font-semibold text-white">
                      {topObjektSkew.code} {topObjektSkew.name}
                    </span>
                    <span className="font-mono text-xs text-amber-300">
                      {topObjektSkew.indexDelta.toFixed(2)}×
                    </span>
                  </div>
                  <p className="text-[11px] text-zinc-400 font-mono">
                    Gravity {topObjektSkew.gravityRelativeIndex.toFixed(2)}× vs.
                    Objekt {topObjektSkew.objektRelativeIndex.toFixed(2)}×
                  </p>
                </>
              ) : (
                <div className="text-xs text-zinc-500 pt-2">
                  Not enough solo member polls yet.
                </div>
              )}
            </div>
          </div>

          {/* Interactive SVG Scatter Plot */}
          {scatterMembers.length >= 3 && (
            <div className="rounded-xl border border-zinc-800/90 bg-[#111114] p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-white">
                    Gravity Backing Index vs. Objekt Demand Index
                  </h3>
                  <p className="text-xs text-zinc-400">
                    Above the dashed diagonal = fans pour disproportionately
                    more COMO into this member during Gravities than their
                    Objekt mint share predicts.
                  </p>
                </div>
                {hoveredMemberId && (() => {
                  const m = scatterMembers.find((x) => x.memberId === hoveredMemberId);
                  if (!m) return null;
                  return (
                    <div className="rounded-md border border-zinc-700 bg-[#0c0c0e] px-3 py-1.5 text-xs font-mono text-zinc-200">
                      <span className="font-semibold text-white">
                        {m.code} {m.name}
                      </span>{" "}
                      · Gravity {m.gravityRelativeIndex.toFixed(2)}× (#
                      {m.gravityRelativeRank}) · Objekt{" "}
                      {m.objektRelativeIndex.toFixed(2)}× (#{m.objektRank})
                    </div>
                  );
                })()}
              </div>

              <div className="overflow-x-auto">
                <svg
                  viewBox="0 0 640 340"
                  className="w-full max-w-3xl h-80 mx-auto"
                  role="img"
                  aria-label="Member Gravity backing vs Objekt demand scatter plot"
                >
                  {/* Plot bounds: x=[60..600], y=[20..290] */}
                  {[0.5, 1.0, 1.5, 2.0]
                    .filter((v) => v <= scatterMax)
                    .map((v) => {
                      const x = 60 + (v / scatterMax) * 540;
                      const y = 290 - (v / scatterMax) * 270;
                      return (
                        <g key={v}>
                          <line
                            x1={x}
                            x2={x}
                            y1={20}
                            y2={290}
                            stroke={v === 1 ? "#3f3f46" : "#1f1f24"}
                            strokeDasharray={v === 1 ? "4 4" : undefined}
                          />
                          <line
                            x1={60}
                            x2={600}
                            y1={y}
                            y2={y}
                            stroke={v === 1 ? "#3f3f46" : "#1f1f24"}
                            strokeDasharray={v === 1 ? "4 4" : undefined}
                          />
                          <text
                            x={x}
                            y={308}
                            textAnchor="middle"
                            fill="#71717a"
                            fontSize={10}
                            fontFamily="monospace"
                          >
                            {v.toFixed(1)}×
                          </text>
                          <text
                            x={52}
                            y={y + 3}
                            textAnchor="end"
                            fill="#71717a"
                            fontSize={10}
                            fontFamily="monospace"
                          >
                            {v.toFixed(1)}×
                          </text>
                        </g>
                      );
                    })}

                  {/* Parity diagonal y = x */}
                  <line
                    x1={60}
                    y1={290}
                    x2={600}
                    y2={20}
                    stroke="#52525b"
                    strokeDasharray="5 5"
                  />
                  <text
                    x={330}
                    y={330}
                    textAnchor="middle"
                    fill="#a1a1aa"
                    fontSize={11}
                  >
                    Objekt Demand Relative Share Index (1.00× = mean)
                  </text>
                  <text
                    x={16}
                    y={155}
                    textAnchor="middle"
                    fill="#a1a1aa"
                    fontSize={11}
                    transform="rotate(-90 16 155)"
                  >
                    Gravity COMO Index (1.00× = mean)
                  </text>

                  {scatterMembers.map((m) => {
                    const cx = 60 + (m.objektRelativeIndex / scatterMax) * 540;
                    const cy = 290 - (m.gravityRelativeIndex / scatterMax) * 270;
                    const isHover = hoveredMemberId === m.memberId;
                    return (
                      <g
                        key={m.memberId}
                        onMouseEnter={() => setHoveredMemberId(m.memberId)}
                        onMouseLeave={() => setHoveredMemberId(null)}
                        className="cursor-pointer"
                      >
                        <Link
                          to="/members/$memberId"
                          params={{ memberId: m.memberId }}
                        >
                          <circle
                            cx={cx}
                            cy={cy}
                            r={isHover ? 7 : 5}
                            fill={m.hexColor}
                            stroke="#0c0c0e"
                            strokeWidth={1.5}
                          />
                          <text
                            x={cx + 7}
                            y={cy + 3}
                            fill={isHover ? "#ffffff" : "#d4d4d8"}
                            fontSize={isHover ? 11 : 9.5}
                            fontFamily="monospace"
                          >
                            {m.code}
                          </text>
                        </Link>
                      </g>
                    );
                  })}
                </svg>
              </div>
            </div>
          )}

          {/* Member Comparison Table */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <Users className="h-4 w-4 text-zinc-400" />
                Member Gravity Backing Breakdown
              </h3>
              <select
                value={memberSort}
                onChange={(e) =>
                  setMemberSort(e.target.value as typeof memberSort)
                }
                aria-label="Sort member gravity stats"
                className="rounded-md border border-zinc-800 bg-[#121215] px-2.5 py-1.5 text-xs text-zinc-200 focus:outline-none"
              >
                <option value="rel_desc">Gravity Index (High → Low)</option>
                <option value="como_desc">Total Solo COMO</option>
                <option value="delta_desc">Gravity Overperformers</option>
                <option value="delta_asc">Objekt Overperformers</option>
              </select>
            </div>

            <div className="overflow-x-auto rounded-xl border border-zinc-800/90 bg-[#111114]">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-zinc-800/90 text-[11px] uppercase tracking-wider text-zinc-500">
                    <th className="py-3 pl-4 pr-3 font-medium">Member</th>
                    <th className="px-3 py-3 font-medium text-right">
                      Solo Polls (Won)
                    </th>
                    <th className="px-3 py-3 font-medium text-right">
                      Solo COMO
                    </th>
                    <th className="px-3 py-3 font-medium text-right">
                      Gravity Index
                    </th>
                    <th className="px-3 py-3 font-medium text-right">
                      Objekt Index
                    </th>
                    <th className="px-3 py-3 font-medium text-right">Delta</th>
                    <th className="py-3 pl-3 pr-4 font-medium">Top Poll</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/60">
                  {sortedMembers.map((m) => (
                    <tr
                      key={m.memberId}
                      className="hover:bg-zinc-900/60 transition-colors"
                    >
                      <td className="py-2.5 pl-4 pr-3">
                        <Link
                          to="/members/$memberId"
                          params={{ memberId: m.memberId }}
                          className="inline-flex items-center gap-2 hover:text-white"
                        >
                          <span
                            className="h-2.5 w-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: m.hexColor }}
                          />
                          <span className="font-mono text-zinc-500">
                            {m.code}
                          </span>
                          <span className="font-medium text-zinc-100">
                            {m.name}
                          </span>
                        </Link>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-zinc-300 tabular-nums">
                        {m.soloPollsAppeared}{" "}
                        <span className="text-zinc-500">
                          ({m.soloPollsWon})
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-semibold text-white tabular-nums">
                        {m.soloTotalComo.toLocaleString()}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {m.soloPollsAppeared > 0 ? (
                          <span className="text-white">
                            {m.gravityRelativeIndex.toFixed(2)}×{" "}
                            <span className="text-zinc-500">
                              #{m.gravityRelativeRank}
                            </span>
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-zinc-300 tabular-nums">
                        {m.objektRelativeIndex > 0 ? (
                          <>
                            {m.objektRelativeIndex.toFixed(2)}×{" "}
                            <span className="text-zinc-500">
                              #{m.objektRank}
                            </span>
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {m.soloPollsAppeared > 0 && m.objektRelativeIndex > 0 ? (
                          <span
                            className={
                              m.indexDelta >= 0.08
                                ? "text-emerald-400"
                                : m.indexDelta <= -0.08
                                  ? "text-amber-300"
                                  : "text-zinc-400"
                            }
                          >
                            {m.indexDelta >= 0 ? "+" : ""}
                            {m.indexDelta.toFixed(2)}×
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="py-2.5 pl-3 pr-4 max-w-[230px]">
                        {m.topPollGravityId ? (
                          <Link
                            to="/gravity/$gravityId"
                            params={{ gravityId: String(m.topPollGravityId) }}
                            className="block truncate text-zinc-300 hover:text-white"
                          >
                            <span className="font-mono text-zinc-400 mr-1.5">
                              {m.topPollComo.toLocaleString()}
                            </span>
                            {m.topPollTitle}
                          </Link>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
