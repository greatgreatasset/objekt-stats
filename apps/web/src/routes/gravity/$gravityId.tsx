import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  ArrowLeft,
  ArrowRight,
  Clock,
  Crown,
  ExternalLink,
  Flame,
  Scale,
  Sparkles,
  Users,
} from "lucide-react";
import { useMemo, useState } from "react";
import {
  GRAVITY_CONTRACTS,
  shortenAddress,
} from "@objekt-stats/stats";
import { historicalGravityNote } from "../../lib/gravity-history";
import { getGravityDetail } from "../../lib/server/gravity-queries";

export const Route = createFileRoute("/gravity/$gravityId")({
  validateSearch: (search: Record<string, unknown>): { poll?: number } => {
    const raw = Number(search.poll);
    return {
      poll: Number.isInteger(raw) && raw > 0 ? raw : undefined,
    };
  },
  loaderDeps: ({ search }) => ({
    poll: search.poll,
  }),
  loader: ({ params, deps }) =>
    getGravityDetail({
      data: {
        gravityId: Number(params.gravityId),
        pollId: deps.poll,
      },
    }),
  head: ({ loaderData }) => {
    const gTitle = loaderData?.gravity?.title ?? "Gravity";
    const artistName = loaderData?.artist?.name ?? "tripleS";
    const totalComo = loaderData?.selectedPoll?.totalComo ?? 0;
    const title = `${gTitle} — ${artistName} Gravity Stats — Objekt Stats`;
    const desc = `${totalComo.toLocaleString()} COMO burned in ${gTitle}: candidate breakdown, unique supporters per candidate vs. COMO comparison, whale concentration, vote velocity timeline, and top voters.`;
    return {
      meta: [
        { title },
        { name: "description", content: desc },
        { property: "og:title", content: title },
        { property: "og:description", content: desc },
      ],
    };
  },
  component: GravityDetailPage,
});

const FALLBACK_CANDIDATE_COLORS = [
  "#22AEFF",
  "#f43f5e",
  "#f59e0b",
  "#10b981",
  "#a855f7",
  "#ec4899",
  "#14b8a6",
  "#eab308",
  "#6366f1",
  "#fb923c",
];

function formatDateTimeUtc(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }) + " UTC";
}

function formatTimeShort(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  });
}

function explorerContractUrl(chain: string, artistId: string): string {
  if (chain === "base") return `https://basescan.org/address/${GRAVITY_CONTRACTS.BASE_GRAVITY}`;
  if (chain === "abstract") {
    return `https://abscan.org/address/${GRAVITY_CONTRACTS.ABSTRACT_GRAVITY}`;
  }
  const addr =
    artistId === "artms"
      ? GRAVITY_CONTRACTS.POLYGON_GOVERNOR_ARTMS
      : GRAVITY_CONTRACTS.POLYGON_GOVERNOR_TRIPLES;
  return `https://polygonscan.com/address/${addr}`;
}

function explorerTxUrl(chain: string, txHash: string): string {
  if (chain === "base") return `https://basescan.org/tx/${txHash}`;
  return chain === "polygon"
    ? `https://polygonscan.com/tx/${txHash}`
    : `https://abscan.org/tx/${txHash}`;
}

function GravityDetailPage() {
  const data = Route.useLoaderData();
  const navigate = useNavigate();

  const [chartMetric, setChartMetric] = useState<"como" | "votes">("como");
  const [hoveredBucketIdx, setHoveredBucketIdx] = useState<number | null>(null);
  const [voterTab, setVoterTab] = useState<"voters" | "votes">("voters");
  const [candSort, setCandSort] = useState<"como" | "voters">("como");

  if (!data || !data.gravity) {
    return (
      <div className="rounded-xl border border-zinc-800 bg-[#121215] p-10 text-center space-y-3">
        <h1 className="text-lg font-semibold text-white">Gravity Not Found</h1>
        <p className="text-xs text-zinc-400">
          This Gravity ID hasn’t been indexed yet.
        </p>
        <Link
          to="/gravity"
          className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-700"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Gravity Archive
        </Link>
      </div>
    );
  }

  const {
    artist,
    gravity,
    polls,
    selectedPoll,
    candidates,
    timeline,
    topVoters,
    topVotes,
    prevGravity,
    nextGravity,
  } = data;

  const historicalNote = selectedPoll ? historicalGravityNote(selectedPoll, polls) : null;
  const isArtms = gravity.artistId === "artms";
  const artistQuery = isArtms ? { artist: "artms" as const } : undefined;
  const apolloArtistSlug = isArtms ? "artms" : "tripleS";

  const candidateById = useMemo(
    () => new Map(candidates.map((c) => [c.candidateId, c] as const)),
    [candidates],
  );

  const candidateColorById = useMemo(() => {
    const map = new Map<number, string>();
    candidates.forEach((c, idx) => {
      map.set(
        c.candidateId,
        c.memberColor ??
          FALLBACK_CANDIDATE_COLORS[idx % FALLBACK_CANDIDATE_COLORS.length]!,
      );
    });
    return map;
  }, [candidates]);

  const sortedCandidates = useMemo(() => {
    const copy = [...candidates];
    if (candSort === "voters") {
      return copy.sort(
        (a, b) =>
          b.uniqueVoters - a.uniqueVoters ||
          b.comoAmount - a.comoAmount ||
          a.candidateId - b.candidateId,
      );
    }
    return copy.sort(
      (a, b) =>
        b.comoAmount - a.comoAmount ||
        (a.officialRank ?? 999) - (b.officialRank ?? 999) ||
        a.candidateId - b.candidateId,
    );
  }, [candidates, candSort]);

  const maxBucketVal = useMemo(() => {
    if (timeline.length === 0) return 1;
    return Math.max(
      1,
      ...timeline.map((b) =>
        chartMetric === "como" ? b.comoAmount : b.voteCount,
      ),
    );
  }, [timeline, chartMetric]);

  const comoWinner =
    selectedPoll?.comoWinnerCandidateId !== null &&
    selectedPoll?.comoWinnerCandidateId !== undefined
      ? candidateById.get(selectedPoll.comoWinnerCandidateId)
      : undefined;
  const voterWinner =
    selectedPoll?.voterWinnerCandidateId !== null &&
    selectedPoll?.voterWinnerCandidateId !== undefined
      ? candidateById.get(selectedPoll.voterWinnerCandidateId)
      : undefined;

  const topCandidateIdsForStack = useMemo(
    () => candidates.slice(0, 6).map((c) => c.candidateId),
    [candidates],
  );

  const snipeBoundaryMs = selectedPoll
    ? Date.parse(selectedPoll.endAt) -
      selectedPoll.lastHourWindowMinutes * 60_000
    : NaN;

  return (
    <div className="space-y-7">
      {/* Breadcrumb & Prev/Next Gravity Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <Link
          to="/gravity"
          search={artistQuery}
          className="inline-flex items-center gap-1.5 text-zinc-400 hover:text-white transition-colors"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>All {artist?.name ?? "tripleS"} Gravities</span>
        </Link>

        <div className="flex items-center gap-2">
          {prevGravity && (
            <Link
              to="/gravity/$gravityId"
              params={{ gravityId: String(prevGravity.cosmoId) }}
              className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-[#121215] px-2.5 py-1 text-zinc-400 hover:border-zinc-700 hover:text-white transition-colors max-w-[180px]"
            >
              <ArrowLeft className="h-3 w-3 shrink-0" />
              <span className="truncate">{prevGravity.title}</span>
            </Link>
          )}
          {nextGravity && (
            <Link
              to="/gravity/$gravityId"
              params={{ gravityId: String(nextGravity.cosmoId) }}
              className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-[#121215] px-2.5 py-1 text-zinc-400 hover:border-zinc-700 hover:text-white transition-colors max-w-[180px]"
            >
              <span className="truncate">{nextGravity.title}</span>
              <ArrowRight className="h-3 w-3 shrink-0" />
            </Link>
          )}
        </div>
      </div>

      {/* Gravity Header */}
      <header className="rounded-xl border border-zinc-800/90 bg-[#111114] p-4 sm:p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          {gravity.bannerImageUrl && (
            <img
              src={gravity.bannerImageUrl}
              onError={event => { event.currentTarget.hidden = true; }}
              alt={gravity.title}
              className="h-28 w-full sm:w-44 rounded-lg object-cover border border-zinc-800 shrink-0"
            />
          )}
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
              <span
                className={`rounded px-1.5 py-0.5 ${
                  gravity.gravityType === "grand-gravity"
                    ? "bg-amber-500/15 text-amber-300"
                    : "bg-zinc-800 text-zinc-300"
                }`}
              >
                {gravity.gravityType === "grand-gravity"
                  ? "GRAND GRAVITY"
                  : "EVENT GRAVITY"}
              </span>
              <span
                className={`rounded px-1.5 py-0.5 ${
                  gravity.chain === "abstract"
                    ? "bg-emerald-500/15 text-emerald-300"
                    : "bg-purple-500/15 text-purple-300"
                }`}
              >
                {gravity.chain.toUpperCase()}
              </span>
              <span className="rounded bg-zinc-800/90 px-1.5 py-0.5 text-zinc-400">
                COSMO #{gravity.cosmoId}
              </span>
              {selectedPoll && (
                <span className="rounded bg-zinc-800/90 px-1.5 py-0.5 text-zinc-400">
                  ON-CHAIN POLL #{selectedPoll.onChainPollId}
                </span>
              )}
            </div>

            <h1 className="text-xl font-bold tracking-tight text-white sm:text-2xl">
              {gravity.title}
            </h1>

            {gravity.description && (
              <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed max-w-3xl">
                {gravity.description}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 text-[11px] font-mono text-zinc-400">
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3.5 w-3.5 text-zinc-500" />
                {formatDateTimeUtc(selectedPoll?.startAt ?? gravity.startAt)} →{" "}
                {formatDateTimeUtc(selectedPoll?.endAt ?? gravity.endAt)}
              </span>
              <a
                href={explorerContractUrl(gravity.chain, gravity.artistId)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-zinc-400 hover:text-white transition-colors"
              >
                {gravity.chain === "base" ? "Basescan" : gravity.chain === "abstract" ? "Abscan" : "Polygonscan"}
                <ExternalLink className="h-3 w-3" />
              </a>
              <a
                href={`https://apollo.cafe/gravity/${apolloArtistSlug}/${gravity.cosmoId}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-zinc-400 hover:text-white transition-colors"
              >
                Apollo
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </div>
        </div>

        {/* Multi-Poll Day Selector Tabs */}
        {polls.length > 1 && selectedPoll && (
          <div className="mt-4 pt-3 border-t border-zinc-800/80 flex flex-wrap items-center gap-1.5">
            {polls.map((p) => {
              const active = p.cosmoPollId === selectedPoll.cosmoPollId;
              return (
                <button
                  key={p.cosmoPollId}
                  type="button"
                  onClick={() =>
                    void navigate({
                      to: "/gravity/$gravityId",
                      params: { gravityId: String(gravity.cosmoId) },
                      search: { poll: p.cosmoPollId },
                    })
                  }
                  className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                    active
                      ? "border-zinc-500 bg-zinc-800 text-white"
                      : "border-zinc-800 bg-[#0d0d10] text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  <span>{p.title}</span>
                  {p.totalComo > 0 && (
                    <span className="ml-1.5 font-mono text-[10px] text-zinc-400">
                      {p.totalComo.toLocaleString()}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </header>

      {selectedPoll && (
        <>
          <div className="space-y-1 rounded-lg border border-zinc-800 p-3 text-xs text-zinc-300">
            <p className={selectedPoll.finalized ? "text-emerald-300" : "text-amber-300"}>
              {selectedPoll.finalized ? "Reconciled" : "Partial coverage · result unverified"}
              {" · "}{selectedPoll.totalComo.toLocaleString()} indexed COMO · {selectedPoll.revealedComo.toLocaleString()} revealed
              {" · "}{selectedPoll.officialTotalComo?.toLocaleString() ?? "Unknown"} {historicalNote ? "event total" : "official"}
            </p>
            {historicalNote && <p>{historicalNote}</p>}
            <p>Each wallet counts once for every candidate it supports. Shares use the sum of these counts.
              Ties share a rank and have no sole leader.
              {selectedPoll.finalized && selectedPoll.comoWinnerCandidateId === null && " Tied on COMO."}
              {selectedPoll.finalized && selectedPoll.voterWinnerCandidateId === null && " Tied on supporters."}
            </p>
          </div>
          {selectedPoll.flippedByWhales && comoWinner && voterWinner && (
            <div className="rounded-xl border border-rose-500/35 bg-rose-950/20 p-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs font-semibold text-rose-300">
                  <Sparkles className="h-4 w-4" />
                  Different leaders by COMO and supporters
                </div>
                <p className="text-xs text-zinc-300">
                  {voterWinner.title} had {voterWinner.uniqueVoters.toLocaleString()} unique supporters.
                  {" "}{comoWinner.title} led with {comoWinner.comoAmount.toLocaleString()} COMO.
                </p>
              </div>
              {selectedPoll.decisiveTopVoters !== null && (
                <div className="shrink-0 rounded-lg border border-rose-500/30 bg-[#0d0d10] px-3 py-2 text-right font-mono">
                  <div className="text-[10px] text-zinc-500 uppercase">
                    Wallets exceeding the margin
                  </div>
                  <div className="text-sm font-bold text-rose-300">
                    Top {selectedPoll.decisiveTopVoters}{" "}
                    {selectedPoll.decisiveTopVoters === 1 ? "wallet" : "wallets"}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Poll Telemetry & Whale Concentration Grid */}
          <section className="grid gap-3 grid-cols-2 sm:grid-cols-3 lg:grid-cols-6">
            <div className="rounded-xl border border-zinc-800/90 bg-[#111114] p-3.5">
              <div className="text-[11px] text-zinc-500">Total COMO Burned</div>
              <div className="mt-1 font-mono text-lg font-bold text-white tabular-nums">
                {selectedPoll.totalComo.toLocaleString()}
              </div>
              <div className="text-[10px] font-mono text-zinc-500 tabular-nums">
                {selectedPoll.totalVotes.toLocaleString()} vote txs
              </div>
            </div>

            <div className="rounded-xl border border-zinc-800/90 bg-[#111114] p-3.5">
              <div className="text-[11px] text-zinc-500">Unique Voters</div>
              <div className="mt-1 font-mono text-lg font-bold text-white tabular-nums">
                {selectedPoll.uniqueVoters.toLocaleString()}
              </div>
              <div className="text-[10px] font-mono text-zinc-500 tabular-nums">
                Avg {selectedPoll.avgComoPerVoter.toFixed(1)} · Med{" "}
                {selectedPoll.medianComoPerVoter}
              </div>
            </div>

            <div className="rounded-xl border border-zinc-800/90 bg-[#111114] p-3.5">
              <div className="text-[11px] text-zinc-500">Top-10 Whale Share</div>
              <div className="mt-1 font-mono text-lg font-bold text-amber-300 tabular-nums">
                {selectedPoll.top10VoterSharePct.toFixed(1)}%
              </div>
              <div className="text-[10px] font-mono text-zinc-500 tabular-nums">
                #1: {selectedPoll.top1VoterSharePct.toFixed(1)}% · Top-25:{" "}
                {selectedPoll.top25VoterSharePct.toFixed(1)}%
              </div>
            </div>

            <div className="rounded-xl border border-zinc-800/90 bg-[#111114] p-3.5">
              <div className="text-[11px] text-zinc-500">Gini / ≥100 COMO</div>
              <div className="mt-1 font-mono text-lg font-bold text-white tabular-nums">
                {selectedPoll.giniCoefficient.toFixed(2)}
              </div>
              <div className="text-[10px] font-mono text-zinc-500 tabular-nums">
                {selectedPoll.whaleWalletCount} whales (
                {selectedPoll.whaleComoSharePct.toFixed(1)}%)
              </div>
            </div>

            <div className="rounded-xl border border-zinc-800/90 bg-[#111114] p-3.5">
              <div className="text-[11px] text-zinc-500">1-COMO Casuals</div>
              <div className="mt-1 font-mono text-lg font-bold text-sky-300 tabular-nums">
                {selectedPoll.oneComoVoterPct.toFixed(1)}%
              </div>
              <div className="text-[10px] font-mono text-zinc-500 tabular-nums">
                {selectedPoll.oneComoVoterCount.toLocaleString()} wallets
              </div>
            </div>

            <div className="rounded-xl border border-zinc-800/90 bg-[#111114] p-3.5">
              <div className="text-[11px] text-zinc-500">
                Final {selectedPoll.lastHourWindowMinutes}m Snipe
              </div>
              <div className="mt-1 font-mono text-lg font-bold text-emerald-400 tabular-nums">
                {selectedPoll.lastHourComoPct.toFixed(1)}%
              </div>
              <div className="text-[10px] font-mono text-zinc-500 tabular-nums">
                {selectedPoll.lastHourComo.toLocaleString()} COMO
              </div>
            </div>
          </section>

          {/* Candidate Standings: COMO Share vs. supporter share */}
          <section className="rounded-xl border border-zinc-800/90 bg-[#111114] p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                  <Scale className="h-4 w-4 text-sky-400" />
                  Candidate Standings — COMO vs. unique supporters per candidate
                </h2>
                <p className="text-xs text-zinc-400 mt-0.5">
                  {selectedPoll.revealedVotes > 0 ? (
                    <>
                      {selectedPoll.revealedVotes.toLocaleString()} /{" "}
                      {selectedPoll.totalVotes.toLocaleString()} votes revealed
                      on-chain
                      {selectedPoll.decisiveTopVoters !== null && (
                        <>
                          {" "}
                          · Margin{" "}
                          <span className="font-mono text-zinc-200">
                            +{selectedPoll.winningMarginComo.toLocaleString()}{" "}
                            COMO ({selectedPoll.winningMarginPct.toFixed(2)}%)
                          </span>{" "}
                          — margin exceeded by top{" "}
                          <span className="font-mono text-amber-300">
                            {selectedPoll.decisiveTopVoters}
                          </span>{" "}
                          winning-side{" "}
                          {selectedPoll.decisiveTopVoters === 1
                            ? "whale"
                            : "whales"}
                        </>
                      )}
                    </>
                  ) : (
                    "Votes are commit-hashed on-chain until MODHAUS runs reveal() after voting closes."
                  )}
                </p>
              </div>

              <div className="inline-flex items-center rounded-md border border-zinc-800 bg-[#0d0d10] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setCandSort("como")}
                  className={`rounded px-2.5 py-1 font-medium transition-colors ${
                    candSort === "como"
                      ? "bg-zinc-800 text-white"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  By COMO
                </button>
                <button
                  type="button"
                  onClick={() => setCandSort("voters")}
                  className={`rounded px-2.5 py-1 font-medium transition-colors ${
                    candSort === "voters"
                      ? "bg-zinc-800 text-white"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  By supporters
                </button>
              </div>
            </div>

            <div className="space-y-2.5">
              {sortedCandidates.map((c) => {
                const color =
                  candidateColorById.get(c.candidateId) ?? "#22AEFF";
                const rankDiff =
                  c.comoRank > 0 && c.voterRank > 0
                    ? c.voterRank - c.comoRank
                    : 0;
                const isWinner =
                  selectedPoll.comoWinnerCandidateId === c.candidateId;
                return (
                  <div
                    key={c.candidateId}
                    className={`rounded-lg border p-3 ${
                      isWinner
                        ? "border-amber-500/35 bg-amber-500/[0.04]"
                        : "border-zinc-800/80 bg-[#0d0d10]"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="w-6 font-mono text-xs font-semibold text-zinc-400 tabular-nums">
                          #{candSort === "como" ? c.comoRank || "—" : c.voterRank || "—"}
                        </span>
                        {c.imageUrl ? (
                          <img
                            src={c.imageUrl}
                            alt=""
                            loading="lazy"
                            className="h-9 w-9 rounded object-cover border border-zinc-800 shrink-0"
                          />
                        ) : (
                          <span
                            className="h-3 w-3 rounded-full shrink-0"
                            style={{ backgroundColor: color }}
                          />
                        )}
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            {c.memberId ? (
                              <Link
                                to="/members/$memberId"
                                params={{ memberId: c.memberId }}
                                className="text-xs sm:text-sm font-semibold text-white hover:text-sky-300 transition-colors"
                              >
                                {c.title}
                              </Link>
                            ) : (
                              <span className="text-xs sm:text-sm font-semibold text-white">
                                {c.title}
                              </span>
                            )}
                            {isWinner && (
                              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-mono text-amber-300">
                                WINNER
                              </span>
                            )}
                            {selectedPoll.voterWinnerCandidateId ===
                              c.candidateId &&
                              selectedPoll.flippedByWhales && (
                                <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-mono text-sky-300">
                                  #1 BY SUPPORTERS
                                </span>
                              )}
                            {rankDiff !== 0 && c.comoAmount > 0 && (
                              <span
                                className={`text-[10px] font-mono ${
                                  rankDiff > 0
                                    ? "text-amber-300"
                                    : "text-sky-400"
                                }`}
                              >
                                {rankDiff > 0
                                  ? `↑${rankDiff} by COMO`
                                  : `↓${Math.abs(rankDiff)} by COMO`}
                              </span>
                            )}
                          </div>
                          {c.description && c.description !== c.title && (
                            <div className="text-[11px] text-zinc-500 truncate max-w-md">
                              {c.description}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-baseline gap-4 font-mono text-xs tabular-nums">
                        <div className="text-right">
                          <div className="font-semibold text-white">
                            {c.comoAmount.toLocaleString()}{" "}
                            <span className="text-zinc-400 font-normal">
                              ({c.comoSharePct.toFixed(1)}%)
                            </span>
                          </div>
                          <div className="text-[10px] text-zinc-500">
                            COMO · avg {c.avgComoPerVoter.toFixed(1)}/voter
                          </div>
                        </div>
                        <div className="text-right min-w-[92px]">
                          <div className="text-sky-300">
                            {c.uniqueVoters.toLocaleString()}{" "}
                            <span className="text-zinc-500">
                              ({c.voterSharePct.toFixed(1)}%)
                            </span>
                          </div>
                          <div className="text-[10px] text-zinc-500">
                            supporters · rank #{c.voterRank || "—"}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Dual Comparison Bars: Top = COMO %, Bottom = supporter % */}
                    <div className="mt-2.5 space-y-1">
                      <div className="h-2 w-full rounded-full bg-zinc-900 overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${Math.min(100, Math.max(c.comoSharePct, c.comoAmount > 0 ? 0.6 : 0))}%`,
                            backgroundColor: color,
                          }}
                        />
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-zinc-900 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-sky-400/65 transition-all"
                          style={{
                            width: `${Math.min(100, Math.max(c.voterSharePct, c.uniqueVoters > 0 ? 0.6 : 0))}%`,
                          }}
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Vote Velocity & Snipe Timeline Chart */}
          {timeline.length > 0 && (
            <section className="rounded-xl border border-zinc-800/90 bg-[#111114] p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                    <Flame className="h-4 w-4 text-amber-400" />
                    Vote Velocity &amp; Final-Window Snipe Timeline
                  </h2>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    {timeline[0]!.bucketMinutes}-minute buckets (UTC).{" "}
                    {selectedPoll.revealedVotes > 0
                      ? "Stacked by revealed candidate color."
                      : "Unrevealed votes shown as aggregate COMO."}
                  </p>
                </div>

                <div className="inline-flex items-center rounded-md border border-zinc-800 bg-[#0d0d10] p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setChartMetric("como")}
                    className={`rounded px-2.5 py-1 font-medium ${
                      chartMetric === "como"
                        ? "bg-zinc-800 text-white"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    COMO Volume
                  </button>
                  <button
                    type="button"
                    onClick={() => setChartMetric("votes")}
                    className={`rounded px-2.5 py-1 font-medium ${
                      chartMetric === "votes"
                        ? "bg-zinc-800 text-white"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    Vote Count
                  </button>
                </div>
              </div>

              {hoveredBucketIdx !== null && timeline[hoveredBucketIdx] ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-[#0c0c0e] px-3 py-2 text-xs font-mono">
                  <span className="text-zinc-300">
                    {formatDateTimeUtc(timeline[hoveredBucketIdx]!.bucketStartAt)}
                  </span>
                  <div className="flex flex-wrap items-center gap-4 tabular-nums">
                    <span className="text-white font-semibold">
                      {timeline[hoveredBucketIdx]!.comoAmount.toLocaleString()}{" "}
                      COMO
                    </span>
                    <span className="text-zinc-400">
                      {timeline[hoveredBucketIdx]!.voteCount.toLocaleString()}{" "}
                      votes ·{" "}
                      {timeline[hoveredBucketIdx]!.uniqueVoters.toLocaleString()}{" "}
                      voters
                    </span>
                  </div>
                </div>
              ) : (
                <div className="rounded-lg border border-zinc-800/60 bg-[#0c0c0e] px-3 py-2 text-xs text-zinc-500">
                  Hover over any time bucket to inspect exact COMO velocity and
                  snipe spikes.
                </div>
              )}

              <div className="overflow-x-auto">
                <svg
                  viewBox="0 0 760 200"
                  className="w-full h-52 min-w-[540px]"
                  role="img"
                  aria-label="Gravity poll vote velocity over time"
                >
                  {[0.25, 0.5, 0.75, 1].map((f) => {
                    const y = 175 - f * 155;
                    return (
                      <g key={f}>
                        <line
                          x1={0}
                          x2={760}
                          y1={y}
                          y2={y}
                          stroke="#27272a"
                          strokeDasharray="3 3"
                        />
                        <text
                          x={4}
                          y={y - 3}
                          fill="#71717a"
                          fontSize={10}
                          fontFamily="monospace"
                        >
                          {Math.round(maxBucketVal * f).toLocaleString()}
                        </text>
                      </g>
                    );
                  })}

                  {timeline.map((b, i) => {
                    const step = 760 / Math.max(1, timeline.length);
                    const barW = Math.max(3, step - 2);
                    const x = i * step + 1;
                    const totalVal =
                      chartMetric === "como" ? b.comoAmount : b.voteCount;
                    const totalH = Math.max(
                      totalVal > 0 ? 2 : 0,
                      (totalVal / maxBucketVal) * 155,
                    );
                    const bMs = Date.parse(b.bucketStartAt);
                    const isSnipeZone =
                      !Number.isNaN(snipeBoundaryMs) &&
                      !Number.isNaN(bMs) &&
                      bMs >= snipeBoundaryMs;
                    const isHover = hoveredBucketIdx === i;

                    // Stack revealed candidates when displaying COMO
                    let stackedRects: Array<{
                      y: number;
                      h: number;
                      fill: string;
                      key: string;
                    }> = [];
                    if (
                      chartMetric === "como" &&
                      Object.keys(b.candidateComo).length > 0 &&
                      b.comoAmount > 0
                    ) {
                      let curY = 175;
                      let assigned = 0;
                      for (const cid of topCandidateIdsForStack) {
                        const val = b.candidateComo[String(cid)] ?? 0;
                        if (val <= 0) continue;
                        assigned += val;
                        const h = (val / maxBucketVal) * 155;
                        curY -= h;
                        stackedRects.push({
                          key: `${i}-${cid}`,
                          y: curY,
                          h,
                          fill: candidateColorById.get(cid) ?? "#22AEFF",
                        });
                      }
                      const remainder = b.comoAmount - assigned;
                      if (remainder > 0) {
                        const h = (remainder / maxBucketVal) * 155;
                        curY -= h;
                        stackedRects.push({
                          key: `${i}-other`,
                          y: curY,
                          h,
                          fill: "#52525b",
                        });
                      }
                    }

                    return (
                      <g
                        key={b.bucketStartAt}
                        onMouseEnter={() => setHoveredBucketIdx(i)}
                        onMouseLeave={() => setHoveredBucketIdx(null)}
                      >
                        {isSnipeZone && (
                          <rect
                            x={x - 1}
                            y={18}
                            width={step}
                            height={157}
                            fill="#f59e0b"
                            opacity={0.07}
                          />
                        )}
                        {stackedRects.length > 0 ? (
                          stackedRects.map((sr) => (
                            <rect
                              key={sr.key}
                              x={x}
                              y={sr.y}
                              width={barW}
                              height={Math.max(0.5, sr.h)}
                              fill={sr.fill}
                              opacity={
                                hoveredBucketIdx === null || isHover ? 0.92 : 0.4
                              }
                            />
                          ))
                        ) : (
                          <rect
                            x={x}
                            y={175 - totalH}
                            width={barW}
                            height={totalH}
                            rx={1}
                            fill={isSnipeZone ? "#f59e0b" : "#22AEFF"}
                            opacity={
                              hoveredBucketIdx === null || isHover ? 0.9 : 0.35
                            }
                          />
                        )}
                        {(i === 0 ||
                          i === timeline.length - 1 ||
                          i === Math.floor(timeline.length / 2)) && (
                          <text
                            x={
                              i === timeline.length - 1
                                ? Math.min(755, x + barW)
                                : x
                            }
                            y={192}
                            textAnchor={
                              i === timeline.length - 1
                                ? "end"
                                : i === 0
                                  ? "start"
                                  : "middle"
                            }
                            fill="#71717a"
                            fontSize={10}
                            fontFamily="monospace"
                          >
                            {formatTimeShort(b.bucketStartAt)}
                          </text>
                        )}
                      </g>
                    );
                  })}
                  <line x1={0} x2={760} y1={175} y2={175} stroke="#3f3f46" />
                </svg>
              </div>
            </section>
          )}

          {/* Top 25 Voters & Top 25 Single Votes */}
          <section className="rounded-xl border border-zinc-800/90 bg-[#111114] overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 px-4 py-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                {voterTab === "voters" ? (
                  <Crown className="h-4 w-4 text-amber-400" />
                ) : (
                  <Users className="h-4 w-4 text-sky-400" />
                )}
                {voterTab === "voters"
                  ? "Top 25 Voters in This Poll"
                  : "Top 25 Largest Single Votes"}
              </div>
              <div className="inline-flex items-center rounded-md border border-zinc-800 bg-[#0d0d10] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setVoterTab("voters")}
                  className={`rounded px-2.5 py-1 font-medium ${
                    voterTab === "voters"
                      ? "bg-zinc-800 text-white"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  Top Voters ({topVoters.length})
                </button>
                <button
                  type="button"
                  onClick={() => setVoterTab("votes")}
                  className={`rounded px-2.5 py-1 font-medium ${
                    voterTab === "votes"
                      ? "bg-zinc-800 text-white"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  Biggest Single Votes ({topVotes.length})
                </button>
              </div>
            </div>

            {voterTab === "voters" ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-zinc-800/80 text-[11px] uppercase tracking-wider text-zinc-500">
                      <th className="py-2.5 pl-4 pr-2 font-medium">#</th>
                      <th className="px-3 py-2.5 font-medium">Wallet / COSMO</th>
                      <th className="px-3 py-2.5 font-medium text-right">
                        COMO
                      </th>
                      <th className="px-3 py-2.5 font-medium text-right">
                        Share
                      </th>
                      <th className="px-3 py-2.5 font-medium text-right">
                        Votes
                      </th>
                      <th className="py-2.5 pl-3 pr-4 font-medium">
                        Backed Candidate(s)
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/60">
                    {topVoters.map((v) => (
                      <tr
                        key={v.rank}
                        className="hover:bg-zinc-900/60 transition-colors"
                      >
                        <td className="py-2.5 pl-4 pr-2 font-mono text-zinc-500 tabular-nums">
                          #{v.rank}
                        </td>
                        <td className="px-3 py-2.5 whitespace-nowrap">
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
                        <td className="px-3 py-2.5 text-right font-mono text-amber-300 tabular-nums">
                          {v.sharePct.toFixed(2)}%
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-zinc-400 tabular-nums">
                          {v.voteCount}
                        </td>
                        <td className="py-2.5 pl-3 pr-4">
                          <div className="flex flex-wrap gap-1.5">
                            {v.candidates.slice(0, 3).map((item, idx) => {
                              const cand =
                                item.candidateId !== null
                                  ? candidateById.get(item.candidateId)
                                  : undefined;
                              const color =
                                item.candidateId !== null
                                  ? candidateColorById.get(item.candidateId) ??
                                    "#22AEFF"
                                  : "#71717a";
                              return (
                                <span
                                  key={`${v.rank}-${idx}`}
                                  className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-[#0c0c0e] px-2 py-0.5 text-[11px] text-zinc-200"
                                >
                                  <span
                                    className="h-1.5 w-1.5 rounded-full shrink-0"
                                    style={{ backgroundColor: color }}
                                  />
                                  <span className="truncate max-w-[140px]">
                                    {item.candidateId === null
                                      ? "Unrevealed"
                                      : cand?.title ??
                                        `Candidate #${item.candidateId + 1}`}
                                  </span>
                                  <span className="font-mono text-zinc-400">
                                    {item.como.toLocaleString()}
                                  </span>
                                </span>
                              );
                            })}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-zinc-800/80 text-[11px] uppercase tracking-wider text-zinc-500">
                      <th className="py-2.5 pl-4 pr-2 font-medium">#</th>
                      <th className="px-3 py-2.5 font-medium">Voter</th>
                      <th className="px-3 py-2.5 font-medium text-right">
                        COMO
                      </th>
                      <th className="px-3 py-2.5 font-medium">Candidate</th>
                      <th className="px-3 py-2.5 font-medium">Time (UTC)</th>
                      <th className="py-2.5 pl-3 pr-4 font-medium text-right">
                        Tx
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/60">
                    {topVotes.map((tv) => {
                      const cand =
                        tv.candidateId !== null
                          ? candidateById.get(tv.candidateId)
                          : undefined;
                      return (
                        <tr
                          key={tv.rank}
                          className="hover:bg-zinc-900/60 transition-colors"
                        >
                          <td className="py-2.5 pl-4 pr-2 font-mono text-zinc-500 tabular-nums">
                            #{tv.rank}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap">
                            <Link
                              to="/wallet"
                              search={{ q: tv.nickname ?? tv.wallet }}
                              className="font-medium text-white hover:text-sky-300"
                            >
                              {tv.nickname ?? shortenAddress(tv.wallet)}
                            </Link>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-semibold text-white tabular-nums">
                            {tv.comoAmount.toLocaleString()}
                          </td>
                          <td className="px-3 py-2.5 text-zinc-200">
                            {tv.candidateId === null
                              ? "Unrevealed"
                              : cand?.title ?? `Candidate #${tv.candidateId + 1}`}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap font-mono text-zinc-400">
                            {formatDateTimeUtc(tv.votedAt)}
                          </td>
                          <td className="py-2.5 pl-3 pr-4 text-right font-mono">
                            <a
                              href={explorerTxUrl(gravity.chain, tv.txHash)}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-zinc-400 hover:text-white"
                            >
                              {tv.txHash.slice(0, 8)}…
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
