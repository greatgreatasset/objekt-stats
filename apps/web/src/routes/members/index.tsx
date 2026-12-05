import { Link, createFileRoute } from "@tanstack/react-router";
import { ArrowDown, Eye, EyeOff } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { readableHexOnDark, TrendChart } from "../../components/TrendChart";
import { getMembersMatrix, type ArtistSlug } from "../../lib/server/queries";

export const Route = createFileRoute("/members/")({
  validateSearch: (search: Record<string, unknown>): { artist?: ArtistSlug } => ({
    artist: search.artist === "artms" ? "artms" : undefined,
  }),
  loaderDeps: ({ search }) => ({ artist: search.artist ?? "triples" }),
  loader: ({ deps }) => getMembersMatrix({ data: deps.artist }),
  component: MembersPage,
});

type SortKey =
  | "buyersIndex"
  | "relIndex"
  | "rolling5"
  | "uniqueBuyers"
  | "buyers"
  | "mints"
  | "avgBuyersRank"
  | "order";

function computeInitialSelected(
  members: Array<{
    id: string;
    avgBuyersRelativeIndex: number | null;
    avgRelativeIndex: number | null;
  }>,
): string[] {
  return [...members]
    .sort(
      (a, b) =>
        (b.avgBuyersRelativeIndex ?? b.avgRelativeIndex ?? 0) -
        (a.avgBuyersRelativeIndex ?? a.avgRelativeIndex ?? 0),
    )
    .slice(0, 5)
    .map((m) => m.id);
}

function MembersPage() {
  const data = Route.useLoaderData();
  const { artist } = Route.useSearch();
  const [sortBy, setSortBy] = useState<SortKey>("buyersIndex");
  const [tableScope, setTableScope] = useState<"all" | "window">("all");
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    computeInitialSelected(data.members),
  );
  const [chartRange, setChartRange] = useState<{
    startIdx: number;
    endIdx: number;
    isZoomed: boolean;
  }>({
    startIdx: 0,
    endIdx: Math.max(0, data.rounds.length - 1),
    isZoomed: false,
  });

  const artistSlug = artist === "artms" ? "artms" : "triples";
  const artistName =
    data.artist?.name ?? (artistSlug === "artms" ? "ARTMS" : "tripleS");
  const hasStats = data.rounds.length > 0;

  // Reset selected members cleanly when switching tripleS <-> ARTMS
  useEffect(() => {
    setSelectedIds(computeInitialSelected(data.members));
    setTableScope("all");
  }, [artistSlug, data.members]);

  const handleRangeChange = useCallback(
    (next: { startIdx: number; endIdx: number; isZoomed: boolean }) => {
      setChartRange((prev) =>
        prev.startIdx === next.startIdx &&
        prev.endIdx === next.endIdx &&
        prev.isZoomed === next.isZoomed
          ? prev
          : next,
      );
      if (!next.isZoomed) {
        setTableScope("all");
      }
    },
    [],
  );

  const toggleMemberOnChart = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const effectiveWindowMode = tableScope === "window" && chartRange.isZoomed;
  const windowRounds = useMemo(
    () =>
      effectiveWindowMode
        ? data.rounds.slice(chartRange.startIdx, chartRange.endIdx + 1)
        : data.rounds,
    [data.rounds, effectiveWindowMode, chartRange.startIdx, chartRange.endIdx],
  );

  const displayMembers = useMemo(() => {
    if (!effectiveWindowMode) return data.members;
    const windowSlugSet = new Set(windowRounds.map((r) => r.slug));

    return data.members.map((m) => {
      const rows = m.history.filter((h) => windowSlugSet.has(h.roundSlug));
      const roundsCount = rows.length;
      const totalMints = rows.reduce((s, r) => s + r.mintCount, 0);
      const totalUniqueBuyers = rows.reduce((s, r) => s + r.uniqueBuyers, 0);
      const avgBuyersPerRound =
        roundsCount > 0 ? Math.round(totalUniqueBuyers / roundsCount) : null;
      const avgMintsPerBuyer =
        totalUniqueBuyers > 0
          ? Number((totalMints / totalUniqueBuyers).toFixed(2))
          : null;
      const avgBuyersRank =
        roundsCount > 0
          ? Number(
              (
                rows.reduce((s, r) => s + r.uniqueBuyersRank, 0) / roundsCount
              ).toFixed(2),
            )
          : null;
      const avgRelativeIndex =
        roundsCount > 0
          ? Number(
              (
                rows.reduce((s, r) => s + r.relativeIndex, 0) / roundsCount
              ).toFixed(3),
            )
          : null;
      const avgBuyersRelativeIndex =
        roundsCount > 0
          ? Number(
              (
                rows.reduce((s, r) => s + r.uniqueBuyersRelativeIndex, 0) /
                roundsCount
              ).toFixed(3),
            )
          : null;
      const latest = rows[rows.length - 1];
      const prev = rows.length >= 2 ? rows[rows.length - 2] : undefined;
      const latestRankDelta =
        latest && prev ? prev.uniqueBuyersRank - latest.uniqueBuyersRank : null;
      const tail5 = rows.slice(-5);
      const rolling5Rank =
        tail5.length > 0
          ? Number(
              (
                tail5.reduce((s, r) => s + r.uniqueBuyersRank, 0) / tail5.length
              ).toFixed(2),
            )
          : null;

      return {
        ...m,
        roundsCount,
        totalMints,
        totalUniqueBuyers,
        avgBuyersPerRound,
        avgMintsPerBuyer,
        avgBuyersRank,
        latestBuyersRank: latest?.uniqueBuyersRank ?? null,
        latestRankDelta,
        rolling5Rank,
        avgRelativeIndex,
        avgBuyersRelativeIndex,
      };
    });
  }, [data.members, effectiveWindowMode, windowRounds]);

  const sortedMembers = useMemo(() => {
    const list = [...displayMembers];
    if (sortBy === "order") {
      return list.sort((a, b) => a.memberOrder - b.memberOrder);
    }
    if (sortBy === "uniqueBuyers") {
      return list.sort(
        (a, b) =>
          (b.uniquePaidBuyers ?? -1) - (a.uniquePaidBuyers ?? -1) ||
          a.memberOrder - b.memberOrder,
      );
    }
    if (sortBy === "buyers") {
      return list.sort(
        (a, b) =>
          (b.avgBuyersPerRound ?? -1) - (a.avgBuyersPerRound ?? -1) ||
          a.memberOrder - b.memberOrder,
      );
    }
    if (sortBy === "mints") {
      return list.sort(
        (a, b) => b.totalMints - a.totalMints || a.memberOrder - b.memberOrder,
      );
    }
    if (sortBy === "avgBuyersRank") {
      return list.sort(
        (a, b) =>
          (a.avgBuyersRank ?? 999) - (b.avgBuyersRank ?? 999) ||
          a.memberOrder - b.memberOrder,
      );
    }
    if (sortBy === "rolling5") {
      return list.sort(
        (a, b) =>
          (a.rolling5Rank ?? 999) - (b.rolling5Rank ?? 999) ||
          a.memberOrder - b.memberOrder,
      );
    }
    if (sortBy === "relIndex") {
      return list.sort(
        (a, b) =>
          (b.avgRelativeIndex ?? -1) - (a.avgRelativeIndex ?? -1) ||
          a.memberOrder - b.memberOrder,
      );
    }
    return list.sort(
      (a, b) =>
        (b.avgBuyersRelativeIndex ?? -1) - (a.avgBuyersRelativeIndex ?? -1) ||
        a.memberOrder - b.memberOrder,
    );
  }, [displayMembers, sortBy]);

  const maxBuyersIdx = useMemo(
    () =>
      Math.max(
        1.4,
        ...displayMembers.map((m) => m.avgBuyersRelativeIndex ?? 1),
      ),
    [displayMembers],
  );

  const firstRound = data.rounds[0] ?? null;
  const latestRound = data.rounds[data.rounds.length - 1] ?? null;

  return (
    <div className="space-y-8">
      {/* Compact Editorial Header + Inline Stats (matches Overview / Spins) */}
      <header className="border-b border-zinc-800/90 pb-6 space-y-5">
        <div className="space-y-1 max-w-3xl">
          <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">
            {artistName}{" "}
            <span className="font-normal text-zinc-400">
              Member Popularity &amp; Trends
            </span>
          </h1>
          <p className="text-sm text-zinc-400">
            Normalized demand across{" "}
            <span className="font-mono text-zinc-200">{data.rounds.length}</span>{" "}
            paid popularity rounds. Ranked by{" "}
            <strong className="text-zinc-200">Unique Buyers</strong> by default
            to prevent whale distortion.
          </p>
        </div>

        <div className="flex flex-wrap items-baseline gap-x-8 gap-y-3 pt-1">
          <div>
            <div className="text-xs text-zinc-400">Paid Popularity Rounds</div>
            <div className="mt-0.5 flex items-baseline gap-2">
              <span className="font-mono text-xl font-semibold text-white tabular-nums">
                {data.rounds.length.toLocaleString()}
              </span>
              {firstRound && latestRound && (
                <span className="font-mono text-xs text-zinc-400 tabular-nums">
                  {firstRound.startAt.slice(0, 7)} –{" "}
                  {latestRound.startAt.slice(0, 7)}
                </span>
              )}
            </div>
          </div>

          <div className="hidden sm:block h-7 w-px bg-zinc-800 self-center" />

          <div>
            <div className="text-xs text-zinc-400">Active Roster</div>
            <div className="mt-0.5 flex items-baseline gap-2">
              <span className="font-mono text-xl font-semibold text-white tabular-nums">
                {data.members.length}
              </span>
              <span className="text-xs text-zinc-400">members</span>
            </div>
          </div>

          {latestRound && (
            <>
              <div className="hidden sm:block h-7 w-px bg-zinc-800 self-center" />
              <div>
                <div className="text-xs text-zinc-400">Latest Paid Round</div>
                <div className="mt-0.5 flex items-baseline gap-2">
                  <Link
                    to="/rounds/$slug"
                    params={{ slug: latestRound.slug }}
                    className="text-sm font-semibold text-zinc-100 hover:text-sky-300 underline decoration-zinc-700 underline-offset-4 transition-colors"
                  >
                    {latestRound.title}
                  </Link>
                  <span className="font-mono text-xs text-zinc-400 tabular-nums">
                    {latestRound.startAt.slice(0, 10)}
                  </span>
                </div>
              </div>
            </>
          )}
        </div>
      </header>

      {/* Interactive Zoomable Rank & Relative Index Trajectory Chart */}
      <TrendChart
        rounds={data.rounds}
        members={data.members}
        events={data.events}
        artistId={artistSlug}
        selectedIds={selectedIds}
        onSelectedIdsChange={setSelectedIds}
        onRangeChange={handleRangeChange}
      />

      {/* Sortable Member Popularity Matrix */}
      <section className="rounded-lg border border-zinc-800/90 bg-[#121215]">
        <div className="flex flex-col gap-3 border-b border-zinc-800/90 px-4 py-4 sm:px-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="text-base font-semibold text-white">
                Member Popularity Matrix
              </h2>
              {effectiveWindowMode && windowRounds.length > 0 && (
                <span className="rounded bg-sky-500/15 px-2 py-0.5 font-mono text-xs font-medium text-sky-300">
                  {windowRounds[0]!.startAt.slice(0, 10)} →{" "}
                  {windowRounds[windowRounds.length - 1]!.startAt.slice(0, 10)}{" "}
                  ({windowRounds.length} rounds)
                </span>
              )}
            </div>
            <p className="text-xs text-zinc-400">
              Click the eye toggle on any row to plot or hide that member on the
              chart above, or click a name for their full profile.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Sync table with zoomed chart window */}
            {chartRange.isZoomed && (
              <div
                className="inline-flex rounded-md border border-zinc-800 bg-[#0c0c0e] p-0.5 text-xs"
                role="group"
                aria-label="Table timeframe scope"
              >
                <button
                  type="button"
                  onClick={() => setTableScope("all")}
                  className={`rounded-[4px] px-2.5 py-1 font-medium transition-colors ${
                    tableScope === "all"
                      ? "bg-zinc-200 text-zinc-950"
                      : "text-zinc-300 hover:text-white"
                  }`}
                >
                  All-Time ({data.rounds.length})
                </button>
                <button
                  type="button"
                  onClick={() => setTableScope("window")}
                  className={`rounded-[4px] px-2.5 py-1 font-medium transition-colors ${
                    tableScope === "window"
                      ? "bg-sky-500/25 text-sky-200 ring-1 ring-inset ring-sky-400/50"
                      : "text-zinc-300 hover:text-white"
                  }`}
                >
                  Chart Window ({chartRange.endIdx - chartRange.startIdx + 1})
                </button>
              </div>
            )}

            {/* Table Sort Controls */}
            <div className="flex flex-wrap gap-1">
              {(
                [
                  ["buyersIndex", "Buyers Index"],
                  ["relIndex", "Mints Index"],
                  ["uniqueBuyers", "Unique Buyers"],
                  ["buyers", "Buyers/Round"],
                  ["mints", "Mints"],
                  ["rolling5", "Rolling-5"],
                  ["order", "Debut"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSortBy(key)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    sortBy === key
                      ? "bg-zinc-200 text-zinc-950"
                      : "border border-zinc-800 bg-[#0c0c0e] text-zinc-300 hover:border-zinc-600 hover:text-white"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-zinc-800/80 bg-[#0f0f12] text-xs uppercase tracking-wide text-zinc-400">
              <tr>
                <th className="w-11 px-3 py-3 text-center" title="Plot on chart">
                  Plot
                </th>
                <th className="px-3 py-3">#</th>
                <th className="px-3 py-3">
                  <button
                    type="button"
                    onClick={() => setSortBy("order")}
                    className={`inline-flex items-center gap-1 uppercase tracking-wide hover:text-white ${
                      sortBy === "order" ? "text-white" : ""
                    }`}
                  >
                    Member
                    {sortBy === "order" && <ArrowDown className="h-3 w-3" />}
                  </button>
                </th>
                <th className="px-3 py-3 text-right">Rounds</th>
                <th
                  className="px-3 py-3 text-right"
                  title="All-time distinct COSMO wallets with ≥1 paid digital mint for this member (Polygon + Abstract)"
                >
                  <button
                    type="button"
                    onClick={() => setSortBy("uniqueBuyers")}
                    className={`inline-flex items-center justify-end gap-1 uppercase tracking-wide hover:text-white ${
                      sortBy === "uniqueBuyers" ? "text-white" : ""
                    }`}
                  >
                    Unique Buyers
                    {sortBy === "uniqueBuyers" && (
                      <ArrowDown className="h-3 w-3" />
                    )}
                  </button>
                </th>
                <th
                  className="px-3 py-3 text-right"
                  title="Average unique buying wallets per qualifying popularity round this member appeared in"
                >
                  <button
                    type="button"
                    onClick={() => setSortBy("buyers")}
                    className={`inline-flex items-center justify-end gap-1 uppercase tracking-wide hover:text-white ${
                      sortBy === "buyers" ? "text-white" : ""
                    }`}
                  >
                    Avg Buyers/Round
                    {sortBy === "buyers" && <ArrowDown className="h-3 w-3" />}
                  </button>
                </th>
                <th className="px-3 py-3 text-right">
                  <button
                    type="button"
                    onClick={() => setSortBy("mints")}
                    className={`inline-flex items-center justify-end gap-1 uppercase tracking-wide hover:text-white ${
                      sortBy === "mints" ? "text-white" : ""
                    }`}
                  >
                    Total Mints
                    {sortBy === "mints" && <ArrowDown className="h-3 w-3" />}
                  </button>
                </th>
                <th className="px-3 py-3 text-right">Mints/Buyer</th>
                <th className="px-3 py-3 text-right">
                  <button
                    type="button"
                    onClick={() => setSortBy("avgBuyersRank")}
                    className={`inline-flex items-center justify-end gap-1 uppercase tracking-wide hover:text-white ${
                      sortBy === "avgBuyersRank" ? "text-white" : ""
                    }`}
                  >
                    Avg Rank
                    {sortBy === "avgBuyersRank" && (
                      <ArrowDown className="h-3 w-3" />
                    )}
                  </button>
                </th>
                <th className="px-3 py-3 text-right">Latest Rank</th>
                <th className="px-4 py-3 text-right">
                  <button
                    type="button"
                    onClick={() => setSortBy("buyersIndex")}
                    className={`inline-flex items-center justify-end gap-1 uppercase tracking-wide hover:text-white ${
                      sortBy === "buyersIndex" ? "text-white" : ""
                    }`}
                  >
                    Buyers Index
                    {sortBy === "buyersIndex" && (
                      <ArrowDown className="h-3 w-3" />
                    )}
                  </button>
                </th>
                <th className="px-4 py-3 text-right">
                  <button
                    type="button"
                    onClick={() => setSortBy("relIndex")}
                    className={`inline-flex items-center justify-end gap-1 uppercase tracking-wide hover:text-white ${
                      sortBy === "relIndex" ? "text-white" : ""
                    }`}
                  >
                    Mints Index
                    {sortBy === "relIndex" && <ArrowDown className="h-3 w-3" />}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/60">
              {sortedMembers.map((m, idx) => {
                const isPlotted = selectedIds.includes(m.id);
                const displayColor = readableHexOnDark(m.hexColor);
                const buyersIdx = m.avgBuyersRelativeIndex;
                const barPct =
                  buyersIdx !== null
                    ? Math.max(6, Math.min(100, (buyersIdx / maxBuyersIdx) * 100))
                    : 0;
                const avgTickPct = Math.min(100, (1 / maxBuyersIdx) * 100);

                return (
                  <tr
                    key={m.id}
                    className={`transition-colors hover:bg-zinc-900/70 ${
                      isPlotted ? "bg-zinc-900/35" : ""
                    }`}
                  >
                    <td className="px-3 py-3 text-center">
                      <button
                        type="button"
                        onClick={() => toggleMemberOnChart(m.id)}
                        title={
                          isPlotted
                            ? `Hide ${m.name} from chart`
                            : `Plot ${m.name} on chart`
                        }
                        aria-label={
                          isPlotted
                            ? `Hide ${m.name} from chart`
                            : `Plot ${m.name} on chart`
                        }
                        style={
                          isPlotted
                            ? {
                                borderColor: `${displayColor}99`,
                                backgroundColor: `${displayColor}22`,
                                color: displayColor,
                              }
                            : undefined
                        }
                        className={`inline-flex h-7 w-7 items-center justify-center rounded-md border transition-colors ${
                          isPlotted
                            ? ""
                            : "border-zinc-800 bg-[#0c0c0e] text-zinc-500 hover:border-zinc-600 hover:text-zinc-200"
                        }`}
                      >
                        {isPlotted ? (
                          <Eye className="h-3.5 w-3.5" />
                        ) : (
                          <EyeOff className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </td>
                    <td className="px-3 py-3 font-mono text-xs text-zinc-400 tabular-nums">
                      {idx + 1}
                    </td>
                    <td className="px-3 py-3">
                      <Link
                        to="/members/$memberId"
                        params={{ memberId: m.id }}
                        className="group flex items-center gap-2.5"
                      >
                        <span
                          className="h-3 w-3 rounded-[2px] shrink-0"
                          style={{ backgroundColor: displayColor }}
                        />
                        <span className="font-semibold text-white group-hover:text-sky-300 transition-colors">
                          {m.name}
                        </span>
                        <span className="font-mono text-xs text-zinc-400">
                          {m.code}
                        </span>
                        <span className="hidden md:inline text-xs font-normal text-zinc-400">
                          {m.fullName}
                        </span>
                      </Link>
                    </td>
                    <td className="px-3 py-3 text-right font-mono text-sm text-zinc-300 tabular-nums">
                      {hasStats ? m.roundsCount : "—"}
                    </td>
                    <td
                      className="px-3 py-3 text-right font-mono text-sm font-semibold text-white tabular-nums"
                      title={
                        effectiveWindowMode
                          ? "Deduplicated unique buyers are computed all-time (not per arbitrary chart window). Switch back to All-Time to view."
                          : m.uniquePaidBuyers !== null
                            ? `${m.uniquePaidBuyers.toLocaleString()} all-time distinct paid COSMO wallets (${(m.uniqueAllMinters ?? m.uniquePaidBuyers).toLocaleString()} incl. free/physical${m.buyersSnapshotBlock ? ` · through block #${m.buyersSnapshotBlock.toLocaleString()}` : ""})`
                            : undefined
                      }
                    >
                      {effectiveWindowMode ? (
                        <span className="text-zinc-600">—</span>
                      ) : m.uniquePaidBuyers !== null ? (
                        m.uniquePaidBuyers.toLocaleString()
                      ) : (
                        "—"
                      )}
                    </td>
                    <td
                      className="px-3 py-3 text-right font-mono text-sm text-zinc-200 tabular-nums"
                      title={
                        hasStats && m.roundsCount > 0
                          ? `${m.totalUniqueBuyers.toLocaleString()} cumulative round-buyers ÷ ${m.roundsCount} rounds = ${(m.totalUniqueBuyers / m.roundsCount).toFixed(1)} avg unique buyers/round`
                          : undefined
                      }
                    >
                      {hasStats && m.avgBuyersPerRound !== null
                        ? m.avgBuyersPerRound.toLocaleString()
                        : "—"}
                    </td>
                    <td className="px-3 py-3 text-right font-mono text-sm text-zinc-200 tabular-nums">
                      {hasStats ? m.totalMints.toLocaleString() : "—"}
                    </td>
                    <td className="px-3 py-3 text-right font-mono text-sm text-zinc-300 tabular-nums">
                      {m.avgMintsPerBuyer !== null
                        ? `${m.avgMintsPerBuyer.toFixed(2)}×`
                        : "—"}
                    </td>
                    <td className="px-3 py-3 text-right font-mono text-sm font-semibold text-white tabular-nums">
                      {m.avgBuyersRank !== null
                        ? `#${m.avgBuyersRank.toFixed(1)}`
                        : "—"}
                    </td>
                    <td className="px-3 py-3 text-right font-mono text-sm tabular-nums">
                      {m.latestBuyersRank !== null ? (
                        <span className="inline-flex items-center justify-end gap-1.5 text-zinc-100">
                          <span>#{m.latestBuyersRank}</span>
                          {m.latestRankDelta !== null &&
                            m.latestRankDelta !== 0 && (
                              <span
                                className={
                                  m.latestRankDelta > 0
                                    ? "text-emerald-400 text-xs font-semibold"
                                    : "text-rose-400 text-xs font-semibold"
                                }
                              >
                                {m.latestRankDelta > 0
                                  ? `▲${m.latestRankDelta}`
                                  : `▼${Math.abs(m.latestRankDelta)}`}
                              </span>
                            )}
                        </span>
                      ) : (
                        <span className="text-zinc-500">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-sm font-semibold tabular-nums">
                      {buyersIdx !== null ? (
                        <div className="inline-flex items-center justify-end gap-2.5">
                          <div className="relative hidden sm:block h-1.5 w-16 overflow-hidden rounded-[2px] bg-zinc-800">
                            <div
                              className="h-full"
                              style={{
                                width: `${barPct}%`,
                                backgroundColor: displayColor,
                              }}
                            />
                            <div
                              className="pointer-events-none absolute inset-y-0 w-px bg-zinc-200/60"
                              style={{ left: `${avgTickPct}%` }}
                            />
                          </div>
                          <span
                            className={`w-12 text-right ${
                              buyersIdx >= 1.1
                                ? "text-emerald-300"
                                : buyersIdx <= 0.9
                                  ? "text-rose-300"
                                  : "text-zinc-100"
                            }`}
                          >
                            {buyersIdx.toFixed(2)}×
                          </span>
                        </div>
                      ) : (
                        <span className="text-zinc-500">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-sm tabular-nums text-zinc-300">
                      {m.avgRelativeIndex !== null
                        ? `${m.avgRelativeIndex.toFixed(2)}×`
                        : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
