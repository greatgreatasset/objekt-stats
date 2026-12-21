import { Link } from "@tanstack/react-router";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Coins,
  Loader2,
  Trophy,
  Vote,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";
import { BASE_COMO, BASE_RPC } from "../lib/base-history";
import { fetchComoBalance } from "../lib/json-rpc";
import type { WalletGravityApiResponse } from "../routes/api/wallet/gravity";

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

export function WalletGravityPanel({
  baseAddress,
  abstractAddress,
  polygonAddress,
}: {
  baseAddress: string | null;
  abstractAddress: string | null;
  polygonAddress: string | null;
}) {
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<WalletGravityApiResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [artistFilter, setArtistFilter] = useState<"all" | "triples" | "artms">(
    "all",
  );

  useEffect(() => {
    if (!baseAddress && !abstractAddress && !polygonAddress) {
      setData(null);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setShowAll(false);

    const params = new URLSearchParams();
    if (baseAddress) params.set("base", baseAddress);
    if (abstractAddress) params.set("abstract", abstractAddress);
    if (polygonAddress) params.set("polygon", polygonAddress);

    fetch(`/api/wallet/gravity?${params.toString()}`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as WalletGravityApiResponse;
      })
      .then(async (json) => {
        const balance = json.liveComoBalance;
        if (baseAddress && (balance.triples === null || balance.artms === null)) {
          [balance.triples, balance.artms] = await Promise.all([
            balance.triples ?? fetchComoBalance(BASE_RPC, BASE_COMO, baseAddress, 1),
            balance.artms ?? fetchComoBalance(BASE_RPC, BASE_COMO, baseAddress, 2),
          ]);
        }
        if (controller.signal.aborted) return;
        setData(json);
        setLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Failed to load Gravity history");
        setLoading(false);
      });

    return () => controller.abort();
  }, [baseAddress, abstractAddress, polygonAddress]);

  if (!baseAddress && !abstractAddress && !polygonAddress) return null;

  const filteredHistory = (data?.history ?? []).filter(
    (h) => artistFilter === "all" || h.artistId === artistFilter,
  );
  const visibleHistory = showAll
    ? filteredHistory
    : filteredHistory.slice(0, 10);

  return (
    <section className="rounded-2xl border border-zinc-800/80 bg-zinc-900/40 p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-white flex items-center gap-2">
            <Vote className="h-4 w-4 text-sky-400" />
            Gravity Voting History &amp; COMO Balance
          </h3>
          <p className="text-xs text-zinc-400 mt-0.5">
            Indexed votes on the selected Polygon, Abstract and Base addresses. Win rates use reconciled polls with a sole COMO leader.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {data && data.summary.triplesComoSpent > 0 && data.summary.artmsComoSpent > 0 && (
            <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950 p-0.5 text-[11px] font-mono">
              {(["all", "triples", "artms"] as const).map((a) => (
                <button
                  key={a}
                  type="button"
                  onClick={() => setArtistFilter(a)}
                  className={`rounded px-2 py-0.5 transition-colors ${
                    artistFilter === a
                      ? "bg-zinc-800 text-white"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {a === "all" ? "All" : a === "triples" ? "tripleS" : "ARTMS"}
                </button>
              ))}
            </div>
          )}
          <Link
            to="/gravity"
            className="rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:border-zinc-700 hover:text-white transition-colors"
          >
            All Gravities →
          </Link>
        </div>
      </div>

      {loading && (
        <div className="flex items-center gap-2 py-4 text-xs text-zinc-400">
          <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
          Loading COMO balance &amp; historical Gravity votes...
        </div>
      )}

      {error && (
        <div className="text-xs text-rose-400">
          Could not load Gravity history ({error}).
        </div>
      )}

      {!loading && data && (
        <>
          {/* Summary KPI Strip */}
          <div className="grid gap-3 grid-cols-2 sm:grid-cols-4">
            <div className="rounded-xl border border-zinc-800/80 bg-[#0d0d10] p-3">
              <div className="text-[11px] text-zinc-500 flex items-center gap-1">
                <Coins className="h-3 w-3 text-amber-400" />
                {baseAddress ? "Live Unspent COMO" : "Historical COMO"}
              </div>
              <div className="mt-1 font-mono text-base font-bold text-white tabular-nums">
                {data.liveComoBalance.triples !== null ||
                data.liveComoBalance.artms !== null ? (
                  <>
                    {data.liveComoBalance.triples?.toLocaleString() ?? "—"}{" "}
                    <span className="text-[11px] font-normal text-sky-400">
                      tripleS
                    </span>
                    {(data.liveComoBalance.artms ?? 0) > 0 && (
                      <span className="ml-2 text-xs text-pink-400">
                        +{(data.liveComoBalance.artms ?? 0).toLocaleString()} ARTMS
                      </span>
                    )}
                  </>
                ) : (
                  "—"
                )}
              </div>
              <div className="text-[10px] font-mono text-zinc-500">
                {baseAddress ? "Base ERC-1155" : abstractAddress ? "Abstract ERC-1155" : "Balance unavailable"}
              </div>
            </div>

            <div className="rounded-xl border border-zinc-800/80 bg-[#0d0d10] p-3">
              <div className="text-[11px] text-zinc-500">Total COMO Burned</div>
              <div className="mt-1 font-mono text-base font-bold text-white tabular-nums">
                {data.summary.totalComoSpent.toLocaleString()}
              </div>
              <div className="text-[10px] font-mono text-zinc-500 tabular-nums">
                {data.summary.polygonComoSpent.toLocaleString()} Poly ·{" "}
                {data.summary.abstractComoSpent.toLocaleString()} Abs · {data.summary.baseComoSpent.toLocaleString()} Base
              </div>
            </div>

            <div className="rounded-xl border border-zinc-800/80 bg-[#0d0d10] p-3">
              <div className="text-[11px] text-zinc-500">
                Gravities / Polls Voted
              </div>
              <div className="mt-1 font-mono text-base font-bold text-white tabular-nums">
                {data.summary.gravitiesParticipated}{" "}
                <span className="text-xs font-normal text-zinc-400">
                  ({data.summary.pollsParticipated} polls)
                </span>
              </div>
              <div className="text-[10px] font-mono text-zinc-500 tabular-nums">
                {data.summary.totalVotes.toLocaleString()} total vote txs
              </div>
            </div>

            <div className="rounded-xl border border-zinc-800/80 bg-[#0d0d10] p-3">
              <div className="text-[11px] text-zinc-500 flex items-center gap-1">
                <Trophy className="h-3 w-3 text-emerald-400" />
                Winner Pick Rate
              </div>
              <div className="mt-1 font-mono text-base font-bold text-emerald-400 tabular-nums">
                {data.summary.winRatePct !== null
                  ? `${data.summary.winRatePct.toFixed(0)}%`
                  : "—"}
              </div>
              <div className="text-[10px] font-mono text-zinc-500 tabular-nums">
                {data.summary.revealedPolls > 0
                  ? `${data.summary.winningPolls} / ${data.summary.revealedPolls} comparable polls`
                  : "No revealed votes"}
              </div>
            </div>
          </div>

          {filteredHistory.length === 0 ? (
            <p className="text-xs text-zinc-500 py-2">
              No indexed Gravity votes found for this wallet yet.
            </p>
          ) : (
            <div className="space-y-2">
              <div className="overflow-x-auto rounded-xl border border-zinc-800/80 bg-[#0d0d10]">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-zinc-800/80 text-[10px] uppercase tracking-wider text-zinc-500">
                      <th className="py-2.5 pl-3 pr-2 font-medium">Gravity / Poll</th>
                      <th className="px-2.5 py-2.5 font-medium">Date</th>
                      <th className="px-2.5 py-2.5 font-medium">Backed Choice(s)</th>
                      <th className="px-2.5 py-2.5 font-medium text-right">COMO</th>
                      <th className="py-2.5 pl-2.5 pr-3 font-medium text-right">
                        Result
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/60">
                    {visibleHistory.map((h) => (
                      <tr
                        key={`${h.cosmoPollId}-${h.chain}`}
                        className="hover:bg-zinc-900/60 transition-colors"
                      >
                        <td className="py-2.5 pl-3 pr-2 max-w-[260px]">
                          <Link
                            to="/gravity/$gravityId"
                            params={{ gravityId: String(h.gravityId) }}
                            search={{ poll: h.cosmoPollId }}
                            className="block font-medium text-zinc-100 hover:text-sky-300 truncate"
                          >
                            {h.gravityTitle}
                          </Link>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[10px] font-mono text-zinc-500">
                            <span
                              className={
                                h.chain === "abstract"
                                  ? "text-emerald-400"
                                  : "text-purple-400"
                              }
                            >
                              {h.chain === "base" ? "BASE" : h.chain === "abstract" ? "ABS" : "POLY"}
                            </span>
                            <span>
                              {h.artistId === "artms" ? "ARTMS" : "tripleS"}
                            </span>
                            {h.pollTitle !== h.gravityTitle && (
                              <span className="truncate">· {h.pollTitle}</span>
                            )}
                          </div>
                        </td>
                        <td className="px-2.5 py-2.5 whitespace-nowrap font-mono text-zinc-400">
                          {formatDateShort(h.startAt)}
                        </td>
                        <td className="px-2.5 py-2.5">
                          <div className="flex flex-wrap gap-1">
                            {h.candidates.slice(0, 3).map((c, idx) => (
                              <span
                                key={idx}
                                className="inline-flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900/80 px-1.5 py-0.5 text-[11px] text-zinc-200"
                              >
                                <span className="truncate max-w-[130px]">
                                  {c.title}
                                </span>
                                <span className="font-mono text-zinc-400">
                                  {c.como.toLocaleString()}
                                </span>
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="px-2.5 py-2.5 whitespace-nowrap text-right font-mono tabular-nums">
                          <div className="font-semibold text-white">
                            {h.totalComo.toLocaleString()}
                          </div>
                          {h.shareOfPollPct >= 0.05 && (
                            <div className="text-[10px] text-zinc-500">
                              {h.shareOfPollPct.toFixed(2)}% of poll
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 pl-2.5 pr-3 whitespace-nowrap text-right">
                          {h.votedForWinner === true ? (
                            <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-mono text-emerald-300">
                              <CheckCircle2 className="h-3 w-3" />
                              WON
                            </span>
                          ) : h.votedForWinner === false ? (
                            <span className="inline-flex items-center gap-1 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-mono text-zinc-400">
                              <XCircle className="h-3 w-3" />
                              LOST
                            </span>
                          ) : (
                            <span className="text-[10px] font-mono text-zinc-500">
                              —
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {filteredHistory.length > 10 && (
                <button
                  type="button"
                  onClick={() => setShowAll((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-zinc-700 hover:text-white transition-colors"
                >
                  {showAll ? (
                    <>
                      <ChevronUp className="h-3.5 w-3.5" />
                      Show Fewer
                    </>
                  ) : (
                    <>
                      <ChevronDown className="h-3.5 w-3.5" />
                      Show All {filteredHistory.length} Gravity Polls
                    </>
                  )}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
