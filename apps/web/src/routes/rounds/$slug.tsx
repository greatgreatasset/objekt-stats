import { DataTime, useLiveRefresh } from "../../components/DataTime";
import { releaseType } from "../../lib/catalog";
import { isSoloDrop } from "../../lib/round-display";
import {
  Link,
  createFileRoute,
  redirect,
  notFound,
} from "@tanstack/react-router";
import { ArrowLeft, Check, Copy, ExternalLink } from "lucide-react";
import { useMemo, useState } from "react";
import { apolloCollectionUrl, apolloEventUrl } from "@objekt-stats/stats";
import { getRoundDetail, getRoundSuccessors } from "../../lib/server/queries";

export const Route = createFileRoute("/rounds/$slug")({
  loaderDeps: ({ search }) => ({ evidence: search.evidence }),
  loader: async ({ params, deps }) => {
    const result = await getRoundDetail({ data: { id: params.slug, ...deps } });
    if (result && result.round.slug !== params.slug)
      throw redirect({
        to: "/rounds/$slug",
        params: { slug: result.round.slug },
        search: { evidence: deps.evidence },
      });
    if (result) return result;
    const successors = await getRoundSuccessors({ data: params.slug });
    if (!successors.length) throw notFound();
    return { successors };
  },
  head: ({ loaderData }) => {
    if (!loaderData) {
      return { meta: [{ title: "Sale Round Not Found — Objekt Stats" }] };
    }
    if ("successors" in loaderData)
      return { meta: [{ title: "Release split — Objekt Stats" }] };
    const { round, leaderboard, collections } = loaderData;
    const topByBuyers = [...leaderboard].sort(
      (a, b) =>
        a.uniqueBuyersRank - b.uniqueBuyersRank || b.mintCount - a.mintCount,
    )[0];
    const artistLabel = round.artistId === "artms" ? "ARTMS" : "tripleS";
    const title = `${artistLabel} ${round.title} — Objekt Stats`;
    const isSolo = isSoloDrop(round);
    const summary = !loaderData.shareVerified
      ? `Explore ${artistLabel} Objekt cards and mint activity for ${round.title}.`
      : isSolo && topByBuyers
        ? `${topByBuyers.memberName} solo drop: ${round.uniqueBuyers.toLocaleString()} wallets received ${round.totalMints.toLocaleString()} Objekts across ${collections.length} card${collections.length === 1 ? "" : "s"}.`
        : topByBuyers
          ? `${round.uniqueBuyers.toLocaleString()} estimated buyers · ${loaderData.eligibleMints.toLocaleString()} eligible mints across ${round.participatingMembers} members. Top by buyers is ${topByBuyers.memberName} (${topByBuyers.uniqueBuyers.toLocaleString()}).`
          : `${round.totalMints.toLocaleString()} total Objekts minted in ${round.title}.`;
    const desc =
      summary +
      " " +
      recapStatus(
        loaderData.baseSync?.lastIndexedTimestamp,
        loaderData.shareVerified,
      );
    return {
      meta: [
        { title },
        { name: "description", content: desc },
        { property: "og:title", content: title },
        { property: "og:description", content: desc },
        { property: "og:type", content: "website" },
        { name: "twitter:card", content: "summary_large_image" },
      ],
    };
  },
  notFoundComponent: () => (
    <section className="space-y-3">
      <h1 className="text-xl font-semibold text-white">Release not found</h1>
      <Link to="/rounds" className="underline">
        Search all releases
      </Link>
    </section>
  ),
  component: RoundDetailPage,
});

function recapStatus(timestamp: string | null | undefined, verified: boolean) {
  const when = timestamp
    ? "Base through " + timestamp.slice(0, 16).replace("T", " ") + " UTC."
    : "Base update time unavailable.";
  return (
    when +
    " " +
    (verified
      ? "Wallet activity estimates demand. Payment is unverified."
      : "Counts or distribution remain unverified.")
  );
}

function RoundDetailPage() {
  const data = Route.useLoaderData();
  if (data && "successors" in data) {
    return (
      <section className="rounded-lg border border-zinc-800 bg-[#121215] p-6 space-y-3">
        <h1 className="text-lg font-semibold text-white">
          This release was split
        </h1>
        <p className="text-sm text-zinc-400">
          The cards on the original page now belong to these releases.
        </p>
        {data.successors.map((r) => (
          <Link
            key={r.slug}
            to="/rounds/$slug"
            params={{ slug: r.slug }}
            className="block text-zinc-200 underline underline-offset-4"
          >
            {r.title}
          </Link>
        ))}
      </section>
    );
  }

  return <ReleaseView key={data.round.slug} data={data} />;
}

function ReleaseView({
  data,
}: {
  data: NonNullable<Awaited<ReturnType<typeof getRoundDetail>>>;
}) {
  useLiveRefresh(data.refreshing, data.nextBoundary);
  const [fullDaily, setFullDaily] = useState(false);
  const [copyText, setCopyText] = useState("");
  const [copied, setCopied] = useState(false);
  const [metric, setMetric] = useState<"buyers" | "mints">("buyers");
  const [previewSort, setPreviewSort] = useState<"sales" | "member">("sales");
  const [collectionFilter, setCollectionFilter] = useState<string>("all");

  const {
    round,
    baseSync,
    apolloSupply,
    leaderboard,
    collections,
    dailyCurve,
    chartedMints,
    dailyComplete,
    totalsMatch,
    walletsVerified,
    eligibleMints,
    pairedRewards,
    recipientWallets,
    shareVerified,
    correlatedEvents,
  } = data;

  const useMonths = dailyCurve.length > 62 && !fullDaily;
  const activity = useMemo(() => {
    if (!useMonths) return dailyCurve;
    const months = new Map<string, number>();
    for (const d of dailyCurve) {
      const month = d.mintDate.slice(0, 7);
      months.set(month, (months.get(month) ?? 0) + d.mintCount);
    }
    return [...months].map(([mintDate, mintCount]) => ({
      mintDate,
      mintCount,
    }));
  }, [dailyCurve, useMonths]);
  const maxDay = activity.reduce((max, d) => Math.max(max, d.mintCount), 1);

  const sortedLeaderboard = useMemo(() => {
    const copy = [...leaderboard];
    if (metric === "buyers") {
      return copy.sort(
        (a, b) =>
          a.uniqueBuyersRank - b.uniqueBuyersRank ||
          b.uniqueBuyers - a.uniqueBuyers ||
          b.mintCount - a.mintCount,
      );
    }
    return copy.sort(
      (a, b) =>
        a.rank - b.rank ||
        b.mintCount - a.mintCount ||
        b.uniqueBuyers - a.uniqueBuyers,
    );
  }, [leaderboard, metric]);

  const maxMetricValue = Math.max(
    1,
    ...sortedLeaderboard.map((l) =>
      metric === "buyers" ? l.uniqueBuyers : l.mintCount,
    ),
  );
  const sumUniqueBuyersAcrossMembers = sortedLeaderboard.reduce(
    (acc, r) => acc + r.uniqueBuyers,
    0,
  );
  const estGrossUsd =
    totalsMatch && !['mixed','dual_distribution','unverified','reward'].includes(round.saleMechanic) && round.unitPriceUsd && round.unitPriceUsd > 0
      ? eligibleMints * round.unitPriceUsd
      : null;

  const isSoloRound = isSoloDrop(round);
  const showCards = isSoloRound || !round.participatingMembers;
  const soloRow = isSoloRound ? (sortedLeaderboard[0] ?? null) : null;
  const soloCardsRanked = useMemo(() => {
    if (!showCards) return [];
    return [...collections].sort(
      (a, b) =>
        b.totalMints - a.totalMints ||
        a.collectionNo.localeCompare(b.collectionNo, undefined, {
          numeric: true,
        }),
    );
  }, [collections, showCards]);
  const maxSoloCardMints = Math.max(
    1,
    ...soloCardsRanked.map((c) => c.totalMints),
  );

  const nonPopularityReason =
    round.confidence === "probable"
      ? "This release is included in Confirmed + probable. Its original member selector has not been independently verified."
      : round.saleMechanic === "unverified"
        ? "Distribution details are pending. Mints count toward supply only."
        : round.saleMechanic === "mixed"
          ? "Includes probable Spin rewards. The paid share is unknown."
          : round.saleMechanic === "solo_select"
            ? "Single-member solo COSMO shop drop — excluded from cross-member Demand Index averages because only one member participated, while full sales, unique buyers, and per-card stats are tracked here."
            : round.saleMechanic === "subscription"
              ? "COSMO Talk Pass+ monthly subscriber drop — reflects recurring talk subscriptions rather than a one-off public shop drop."
              : round.saleMechanic === "reward"
                ? "Free event reward, set-completion bonus, promotional/tour drop, or Special Class (SCO) grid completion — not a paid public shop sale."
                : round.saleMechanic === "physical_scan"
                  ? "Physical Objekt QR scan (A-series) — reflects album/merch code scans rather than digital shop sales."
                  : round.saleMechanic === "unit_random"
                    ? "Random unit-pack draw — fans buy a unit pack and receive a random member from that unit."
                    : round.saleMechanic === "random_pack"
                      ? "Random member assignments cannot measure member choice."
                      : round.saleMechanic === "dual_distribution"
                        ? "Dual fanclub/follower airdrop + shop release — initial mass drop pulls member totals toward equal share."
                        : "Excluded from member popularity trend averages.";

  const copyRecap = async () => {
    const artistLabel = round.artistId === "artms" ? "ARTMS" : "tripleS";
    let text: string;
    if (!shareVerified) {
      text = [
        `${artistLabel} — ${round.title} (${round.startAt.slice(0, 10)})`,
        ...(totalsMatch && dailyComplete && baseSync && !baseSync.incomplete
          ? [`${round.totalMints.toLocaleString()} Objekts minted`]
          : []),
        `https://objektstats.com/rounds/${round.slug}`,
      ].join("\n");
    } else if (isSoloRound) {
      const mpb =
        round.uniqueBuyers > 0
          ? (round.totalMints / round.uniqueBuyers).toFixed(2)
          : "1.00";
      const cardLines = soloCardsRanked.map((c, idx) => {
        const pct =
          round.totalMints > 0 ? (c.totalMints / round.totalMints) * 100 : 0;
        const tradeSuffix =
          c.apolloTransferablePct !== null
            ? ` · ${c.apolloTransferablePct.toFixed(0)}% tradeable`
            : "";
        return `#${idx + 1} ${c.collectionId} — ${c.totalMints.toLocaleString()} mints (${pct.toFixed(1)}%${tradeSuffix})`;
      });
      text = [
        `${artistLabel} — ${round.title} (${round.startAt.slice(0, 10)})`,
        `${round.uniqueBuyers.toLocaleString()} estimated wallets · ${round.totalMints.toLocaleString()} Total Mints across ${soloCardsRanked.length} card${soloCardsRanked.length === 1 ? "" : "s"} (${mpb}/buyer)`,
        "",
        ...cardLines,
        "",
        `Full stats: https://objektstats.com/rounds/${round.slug}`,
      ].join("\n");
    } else {
      const modeLabel =
        metric === "buyers" ? "Estimated buyers" : "Eligible mints";
      const topLines = sortedLeaderboard.slice(0, 10).map((r) => {
        if (metric === "buyers") {
          return `#${r.uniqueBuyersRank} ${r.memberName} — ${r.uniqueBuyers.toLocaleString()} buyers (${r.mintCount.toLocaleString()} mints, ${r.mintsPerBuyer.toFixed(1)}/buyer | ${r.uniqueBuyersRelativeIndex.toFixed(2)}×)`;
        }
        return `#${r.rank} ${r.memberName} — ${r.mintCount.toLocaleString()} mints (${r.uniqueBuyers.toLocaleString()} buyers, ${r.sharePct.toFixed(1)}% | ${r.relativeIndex.toFixed(2)}×)`;
      });
      text = [
        `${artistLabel} — ${round.title} (${round.startAt.slice(0, 10)}) · Ranked by ${modeLabel}`,
        `${round.uniqueBuyers.toLocaleString()} estimated buyers · ${eligibleMints.toLocaleString()} eligible mints across ${round.participatingMembers} members`,
        ...(pairedRewards
          ? [
              `${round.totalMints.toLocaleString()} total mints including ${pairedRewards.toLocaleString()} probable Spin rewards`,
            ]
          : []),
        "",
        ...topLines,
        "",
        `Full stats: https://objektstats.com/rounds/${round.slug}`,
      ].join("\n");
    }
    text += "\n" + recapStatus(baseSync?.lastIndexedTimestamp, shareVerified);
    setCopyText("");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopyText(text);
    }
  };

  return (
    <div className="space-y-8">
      <header className="border-b border-zinc-800/90 pb-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            to="/rounds"
            search={round.artistId === "artms" ? { artist: "artms" } : {}}
            className="inline-flex items-center gap-1.5 text-xs text-zinc-400 hover:text-white transition-colors"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            All {round.artistId === "artms" ? "ARTMS" : "tripleS"} releases
          </Link>

          <button
            type="button"
            onClick={copyRecap}
            className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-[#121215] px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-zinc-600 hover:text-white"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" />
                Copied Recap
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                Copy Recap
              </>
            )}
          </button>
        </div>

        {copyText && (
          <label className="block text-sm">
            Select and copy this recap
            <textarea
              readOnly
              onFocus={(e) => e.target.select()}
              className="mt-2 block min-h-32 w-full rounded-lg border border-zinc-700 p-3"
              value={copyText}
            />
          </label>
        )}
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-xs text-zinc-400">
            <span className="text-zinc-200">{round.season}</span>
            <span className="text-zinc-700">/</span>
            <span>{round.objektClass} Class</span>
            <span className="text-zinc-700">/</span>
            <span
              className={
                round.includeInPopularity
                  ? "text-emerald-400"
                  : round.saleMechanic === "solo_select"
                    ? "text-sky-400"
                    : "text-amber-400"
              }
            >
              {releaseType(round.saleMechanic, round.confidence)} ·{" "}
              {round.includeInPopularity ? "Ranked" : "Outside rankings"}
            </span>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">
            {round.title}
          </h1>
          <DataTime
            iso={baseSync?.lastIndexedTimestamp}
            status={baseSync?.status}
          />
          <p className="font-mono text-xs text-zinc-400">
            Mint activity · {round.startAt.slice(0, 16).replace("T", " ")} UTC
            {round.endAt
              ? ` → ${round.endAt.slice(0, 16).replace("T", " ")} UTC`
              : ""}
          </p>
        </div>

        {/* Inline Metric Strip */}
        <div className="flex flex-wrap items-baseline gap-x-8 gap-y-3 pt-1">
          <div>
            <div className="text-xs text-zinc-500">
              {walletsVerified
                ? pairedRewards
                  ? "Est. buyers"
                  : "Distinct wallets"
                : "Wallets · unverified"}
            </div>
            <div className="mt-0.5 font-mono text-xl font-semibold text-white tabular-nums">
              {round.uniqueBuyers.toLocaleString()}
            </div>
          </div>
          <div className="hidden sm:block h-7 w-px bg-zinc-800 self-center" />
          <div>
            <div className="text-xs text-zinc-500">Total Mints</div>
            <div className="mt-0.5 font-mono text-xl font-semibold text-white tabular-nums">
              {round.totalMints.toLocaleString()}
            </div>
          </div>
          <div className="hidden sm:block h-7 w-px bg-zinc-800 self-center" />
          <div>
            <div className="text-xs text-zinc-500">
              {showCards ? "Cards" : "Members"}
            </div>
            <div className="mt-0.5 font-mono text-xl font-semibold text-white tabular-nums">
              {showCards ? collections.length : round.participatingMembers}
            </div>
          </div>
          {isSoloRound && soloRow && (
            <>
              <div className="hidden sm:block h-7 w-px bg-zinc-800 self-center" />
              <div>
                <div className="text-xs text-zinc-500">Mints / Buyer</div>
                <div className="mt-0.5 font-mono text-xl font-semibold text-white tabular-nums">
                  {soloRow.mintsPerBuyer.toFixed(2)}×
                </div>
              </div>
            </>
          )}
          {estGrossUsd !== null && (
            <>
              <div className="hidden sm:block h-7 w-px bg-zinc-800 self-center" />
              <div>
                <div className="text-xs text-zinc-500">List-price equivalent</div>
                <div className="mt-0.5 font-mono text-xl font-semibold text-white tabular-nums">
                  ${Math.round(estGrossUsd).toLocaleString()}
                </div>
              </div>
            </>
          )}
        </div>
        {pairedRewards > 0 && (
          <p className="text-xs leading-5 text-zinc-400">
            {recipientWallets !== null &&
              `${recipientWallets.toLocaleString()} wallets received cards. `}
            Supply includes {pairedRewards.toLocaleString()} probable Spin{" "}
            {pairedRewards === 1 ? "reward" : "rewards"}. Rankings and gross
            estimates use {eligibleMints.toLocaleString()} eligible mints.{" "}
            Wallet and timing matches can miss rewards or mistake a purchase for
            one.
          </p>
        )}
      </header>

      {(!totalsMatch || !baseSync || baseSync.incomplete) && (
        <div className="rounded-lg border border-amber-400/30 bg-amber-400/5 px-4 py-3 text-xs text-amber-200">
          {!totalsMatch
            ? "The card and member counts are being reconciled. Totals may change."
            : "Live updates are incomplete. Recent mints may be missing."}
          {baseSync?.lastIndexedTimestamp &&
            ` Last Base block scanned at ${baseSync.lastIndexedTimestamp.slice(0, 16).replace("T", " ")} UTC.`}
        </div>
      )}

      {(round.apolloDescription ||
        round.apolloEventName ||
        apolloSupply.totalCopies > 0) && (
        <div className="rounded-lg border border-zinc-800/90 bg-[#121215] p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1 min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[11px] text-zinc-500">
                <span className="uppercase tracking-wider text-zinc-300">
                  Release Provenance
                </span>
                {round.apolloEventType && (
                  <>
                    <span className="text-zinc-700">·</span>
                    <span className="uppercase">{round.apolloEventType}</span>
                  </>
                )}
                {round.apolloEraName && (
                  <>
                    <span className="text-zinc-700">·</span>
                    <span className="text-zinc-400">{round.apolloEraName}</span>
                  </>
                )}
              </div>
              {round.apolloDescription && (
                <p className="text-sm text-zinc-300 leading-relaxed">
                  {round.apolloDescription}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 shrink-0 text-xs">
              {round.apolloTwitterUrl && (
                <a
                  href={round.apolloTwitterUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-zinc-300 hover:text-white underline decoration-zinc-700 underline-offset-2"
                >
                  Announcement
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
              {round.apolloEventSlug && (
                <a
                  href={apolloEventUrl(round.apolloEventSlug)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-zinc-300 hover:text-white underline decoration-zinc-700 underline-offset-2"
                >
                  Apollo
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          </div>

          {apolloSupply.totalCopies > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800/70 pt-3 text-xs font-mono">
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-zinc-300 tabular-nums">
                <span>
                  <span className="text-zinc-500">All-Time Supply:</span>{" "}
                  <strong className="text-white">
                    {apolloSupply.totalCopies.toLocaleString()}
                  </strong>
                  {apolloSupply.matchedCollections <
                    apolloSupply.totalCollections && (
                    <span className="text-zinc-500">
                      {" "}
                      ({apolloSupply.matchedCollections}/
                      {apolloSupply.totalCollections} cached)
                    </span>
                  )}
                </span>
                <span>
                  <span className="text-zinc-500">Tradeable:</span>{" "}
                  <strong className="text-emerald-400">
                    {apolloSupply.transferableCopies.toLocaleString()}
                  </strong>
                  {apolloSupply.transferablePct !== null && (
                    <span className="text-zinc-400">
                      {" "}
                      ({apolloSupply.transferablePct.toFixed(1)}%)
                    </span>
                  )}
                </span>
                {apolloSupply.medianMarketPriceUsd !== null && (
                  <span>
                    <span className="text-zinc-500">Median of card medians</span>{" "}
                    <strong className="text-amber-300">
                      ${apolloSupply.medianMarketPriceUsd.toFixed(2)}
                    </strong>
                    {" · "}{apolloSupply.pricedCards}/{apolloSupply.totalCollections} cards, equal weight
                    {" · "}oldest price {apolloSupply.oldestPriceAt?.slice(0,10) ?? "date unknown"}
                    {" · "}oldest fetch {apolloSupply.oldestFetchAt?.slice(0,10) ?? "unknown"}
                    {apolloSupply.totalListings > 0 && (
                      <span className="text-zinc-500">
                        {" "}
                        ({apolloSupply.totalListings} listing
                        {apolloSupply.totalListings === 1 ? "" : "s"})
                      </span>
                    )}
                  </span>
                )}
              </div>
              <a
                href="https://apollo.cafe"
                target="_blank"
                rel="noreferrer"
                className="text-[11px] text-zinc-500 hover:text-zinc-300"
              >
                via apollo.cafe
              </a>
            </div>
          )}
        </div>
      )}

      {round.confidence && round.includeInPopularity && (
        <p className="rounded-lg border-l-2 border-[var(--accent)] bg-zinc-900/70 px-4 py-3 text-sm text-zinc-300">
          {round.confidence === "confirmed"
            ? "The sale schedule gave each member a separate purchase window."
            : "Member choice is probable based on the reviewed shop listing and same-member deliveries across card numbers."}{" "}
          These counts estimate demand. No purchase price or revenue is
          inferred.
        </p>
      )}
      {!round.includeInPopularity && (
        <div className="rounded-lg border-l-2 border-l-amber-500/80 border border-zinc-800/90 bg-[#121215] px-4 py-3 text-xs text-zinc-400 space-y-0.5">
          <p className="font-semibold text-zinc-200">
            Excluded from member popularity trends
          </p>
          <p>{nonPopularityReason}</p>
        </div>
      )}

      {/* Member Demand Ranking OR Solo Drop Card Breakdown */}
      {showCards ? (
        <section className="rounded-lg border border-zinc-800/90 bg-[#121215]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/90 px-4 py-4 sm:px-5">
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-base font-semibold text-white">
                  Card Breakdown
                </h2>
                {soloRow && (
                  <Link
                    to="/members/$memberId"
                    params={{ memberId: soloRow.memberId }}
                    className="inline-flex items-center gap-1.5 rounded border border-zinc-800 bg-[#0c0c0e] px-2 py-0.5 text-xs text-zinc-200 hover:border-zinc-600 hover:text-white transition-colors"
                  >
                    <span
                      className="h-2 w-2 rounded-[2px]"
                      style={{ backgroundColor: soloRow.hexColor }}
                    />
                    <span className="font-medium">{soloRow.memberName}</span>
                    <span className="font-mono text-[10px] text-zinc-500">
                      {soloRow.memberCode} →
                    </span>
                  </Link>
                )}
              </div>
              <p className="text-xs text-zinc-400">
                Per-card on-chain mints and share across this release
                {soloRow && soloRow.topBuyerSharePct !== null
                  ? ` · Top single wallet: ${soloRow.topBuyerSharePct.toFixed(1)}% of drop`
                  : ""}
                .
              </p>
            </div>
            <span className="font-mono text-xs text-zinc-500 tabular-nums">
              Mean:{" "}
              {Math.round(
                round.totalMints / Math.max(1, soloCardsRanked.length),
              ).toLocaleString()}{" "}
              mints / card
            </span>
          </div>

          <div className="divide-y divide-zinc-800/60">
            {soloCardsRanked.map((c, idx) => {
              const sharePct =
                round.totalMints > 0
                  ? (c.totalMints / round.totalMints) * 100
                  : 0;
              const pctWidth = Math.max(
                3,
                (c.totalMints / maxSoloCardMints) * 100,
              );
              return (
                <a
                  key={c.slug}
                  href={apolloCollectionUrl(
                    c.season,
                    c.rawMemberName,
                    c.collectionNo,
                  )}
                  target="_blank"
                  rel="noreferrer"
                  className="group block px-4 py-3 transition-colors hover:bg-zinc-900/70 sm:px-5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2.5">
                      <span className="w-6 font-mono text-zinc-500 tabular-nums">
                        {idx + 1}
                      </span>
                      <span
                        className="h-2.5 w-2.5 rounded-[2px]"
                        style={{ backgroundColor: c.hexColor }}
                      />
                      <span className="text-sm font-medium text-zinc-100 group-hover:text-white">
                        {c.collectionId}
                      </span>
                      <span className="font-mono text-[11px] text-zinc-500">
                        {c.collectionNo}
                      </span>
                    </div>

                    <div className="flex items-center gap-3 sm:gap-4 font-mono tabular-nums">
                      <span className="text-zinc-100 font-semibold">
                        {c.totalMints.toLocaleString()} mints
                      </span>
                      {c.uniqueMinters > 0 && (
                        <span className="hidden sm:inline text-xs text-zinc-500">
                          {c.uniqueMinters.toLocaleString()} wallets ·{" "}
                          {(
                            c.totalMints / Math.max(1, c.uniqueMinters)
                          ).toFixed(1)}
                          /wallet
                        </span>
                      )}
                      {c.apolloTransferablePct !== null && (
                        <span className="hidden md:inline text-[11px] text-emerald-400/90">
                          {c.apolloTransferablePct.toFixed(0)}% tradeable
                          {c.apolloMedianPriceUsd
                            ? ` · $${c.apolloMedianPriceUsd.toFixed(2)}`
                            : ""}
                        </span>
                      )}
                      <span className="w-12 text-right text-zinc-400">
                        {sharePct.toFixed(1)}%
                      </span>
                    </div>
                  </div>

                  <div className="mt-2 ml-8 h-1.5 overflow-hidden rounded-[2px] bg-zinc-800/90">
                    <div
                      className="h-full transition-all"
                      style={{
                        width: `${pctWidth}%`,
                        backgroundColor: c.hexColor,
                      }}
                    />
                  </div>
                </a>
              );
            })}
          </div>
        </section>
      ) : (
        <section className="rounded-lg border border-zinc-800/90 bg-[#121215]">
          <div className="flex flex-wrap items-end justify-between gap-3 border-b border-zinc-800/90 px-4 py-4 sm:px-5">
            <div className="space-y-0.5">
              <h2 className="text-base font-semibold text-white">
                Member Demand Ranking
              </h2>
              <p className="text-xs text-zinc-400">
                {metric === "buyers"
                  ? "Ranked by estimated buyers (1.00× = round average)."
                  : "Ranked by eligible mints. Flags when one wallet minted ≥ 35%."}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="inline-flex rounded-md border border-zinc-800 bg-[#0c0c0e] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setMetric("buyers")}
                  className={`rounded-[4px] px-2.5 py-1 font-medium transition-colors ${
                    metric === "buyers"
                      ? "bg-zinc-800 text-white"
                      : "text-zinc-400 hover:text-zinc-100"
                  }`}
                >
                  Unique Buyers
                </button>
                <button
                  type="button"
                  onClick={() => setMetric("mints")}
                  className={`rounded-[4px] px-2.5 py-1 font-medium transition-colors ${
                    metric === "mints"
                      ? "bg-zinc-800 text-white"
                      : "text-zinc-400 hover:text-zinc-100"
                  }`}
                >
                  Eligible Mints
                </button>
              </div>

              <span className="font-mono text-xs text-zinc-500 tabular-nums">
                Mean:{" "}
                {metric === "buyers"
                  ? `${Math.round(sumUniqueBuyersAcrossMembers / Math.max(1, round.participatingMembers)).toLocaleString()} buyers`
                  : `${Math.round(eligibleMints / Math.max(1, round.participatingMembers)).toLocaleString()} mints`}
              </span>
            </div>
          </div>

          <div className="divide-y divide-zinc-800/60">
            {sortedLeaderboard.map((row) => {
              const activeVal =
                metric === "buyers" ? row.uniqueBuyers : row.mintCount;
              const activeRank =
                metric === "buyers" ? row.uniqueBuyersRank : row.rank;
              const otherRank =
                metric === "buyers" ? row.rank : row.uniqueBuyersRank;
              const activeShare =
                metric === "buyers" ? row.uniqueBuyersSharePct : row.sharePct;
              const activeRel =
                metric === "buyers"
                  ? row.uniqueBuyersRelativeIndex
                  : row.relativeIndex;
              const pctWidth = Math.max(3, (activeVal / maxMetricValue) * 100);
              const hasWhaleSkew =
                row.topBuyerSharePct !== null &&
                row.topBuyerSharePct >= 35 &&
                row.mintCount >= 5;
              const hasLargeRankGap =
                Math.abs(row.rank - row.uniqueBuyersRank) >= 2;

              return (
                <Link
                  key={row.memberId}
                  to="/members/$memberId"
                  params={{ memberId: row.memberId }}
                  className="group block px-4 py-3 transition-colors hover:bg-zinc-900/70 sm:px-5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="w-6 font-mono text-zinc-500 tabular-nums">
                        {activeRank}
                      </span>
                      <span
                        className="h-2.5 w-2.5 rounded-[2px]"
                        style={{ backgroundColor: row.hexColor }}
                      />
                      <span className="text-sm font-medium text-zinc-100 group-hover:text-white">
                        {row.memberName}
                      </span>
                      <span className="font-mono text-[11px] text-zinc-500">
                        {row.memberCode}
                      </span>

                      {hasLargeRankGap && (
                        <span
                          title={
                            metric === "buyers"
                              ? `Ranked #${row.rank} by eligible mints vs #${row.uniqueBuyersRank} by unique buyers`
                              : `Ranked #${row.uniqueBuyersRank} by unique buyers vs #${row.rank} by eligible mints`
                          }
                          className="font-mono text-[10px] text-zinc-500"
                        >
                          (
                          {metric === "buyers"
                            ? `mints #${otherRank}`
                            : `buyers #${otherRank}`}
                          )
                        </span>
                      )}

                      {hasWhaleSkew && row.topBuyerSharePct !== null && (
                        <span
                          title={`Top single wallet minted ${row.topBuyerSharePct.toFixed(1)}% of ${row.memberName}'s copies (${row.mintCount} mints across ${row.uniqueBuyers} unique buyers)`}
                          className="font-mono text-[10px] text-amber-400"
                        >
                          top wallet {row.topBuyerSharePct.toFixed(0)}%
                        </span>
                      )}

                      {row.rankDeltaPrev !== null &&
                        row.rankDeltaPrev !== 0 && (
                          <span
                            className={`font-mono text-[11px] ${
                              row.rankDeltaPrev > 0
                                ? "text-emerald-400"
                                : "text-rose-400"
                            }`}
                          >
                            {row.rankDeltaPrev > 0
                              ? `+${row.rankDeltaPrev}`
                              : row.rankDeltaPrev}
                          </span>
                        )}

                      {row.isAnomaly && (
                        <span
                          title={row.anomalyReason ?? undefined}
                          className={`font-mono text-[10px] uppercase ${
                            row.anomalyDirection === "surge"
                              ? "text-emerald-400"
                              : "text-rose-400"
                          }`}
                        >
                          {row.anomalyDirection}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-3 sm:gap-4 font-mono tabular-nums">
                      <span className="text-zinc-100 font-semibold">
                        {metric === "buyers"
                          ? `${row.uniqueBuyers.toLocaleString()} buyers`
                          : `${row.mintCount.toLocaleString()} mints`}
                      </span>
                      <span
                        className="hidden sm:inline text-xs text-zinc-500"
                        title={`Average ${row.mintsPerBuyer.toFixed(2)} Objekts minted per unique buyer`}
                      >
                        {metric === "buyers"
                          ? `${row.mintCount.toLocaleString()} mints · ${row.mintsPerBuyer.toFixed(1)}/buyer`
                          : `${row.uniqueBuyers.toLocaleString()} buyers · ${row.mintsPerBuyer.toFixed(1)}/buyer`}
                      </span>
                      {row.apollo && row.apollo.totalCopies > 0 && (
                        <span
                          title={`Apollo all-time supply: ${row.apollo.totalCopies.toLocaleString()} total, ${row.apollo.transferableCopies.toLocaleString()} tradeable (${row.apollo.transferablePct.toFixed(1)}%)${row.apollo.medianPriceUsd ? ` · Median of card medians ${row.apollo.medianPriceUsd.toFixed(2)} · ${row.apollo.pricedCards}/${row.apollo.totalCards} cards · oldest price ${row.apollo.oldestPriceAt ?? 'unknown'} · oldest fetch ${row.apollo.oldestFetchAt ?? 'unknown'}` : ""}`}
                          className="hidden md:inline text-[11px] text-zinc-400"
                        >
                          {row.apollo.transferablePct.toFixed(0)}% tradeable
                          {row.apollo.medianPriceUsd
                            ? ` · ${row.apollo.medianPriceUsd.toFixed(2)} (${row.apollo.pricedCards}/${row.apollo.totalCards})`
                            : ""}
                        </span>
                      )}
                      <span className="w-12 text-right text-zinc-500">
                        {activeShare.toFixed(1)}%
                      </span>
                      <span
                        className={`w-12 text-right font-semibold ${
                          activeRel >= 1.15
                            ? "text-emerald-400"
                            : activeRel <= 0.85
                              ? "text-rose-400"
                              : "text-zinc-200"
                        }`}
                      >
                        {activeRel.toFixed(2)}×
                      </span>
                    </div>
                  </div>

                  <div className="mt-2 ml-8 h-1.5 overflow-hidden rounded-[2px] bg-zinc-800/90">
                    <div
                      className="h-full transition-all"
                      style={{
                        width: `${pctWidth}%`,
                        backgroundColor: row.hexColor,
                      }}
                    />
                  </div>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      {/* Daily Velocity & Concurrent Events */}
      <div className="grid gap-6 lg:grid-cols-2">
        {(dailyCurve.length > 0 || !dailyComplete) && (
          <section className="rounded-lg border border-zinc-800/90 bg-[#121215]">
            <div className="border-b border-zinc-800/90 px-4 py-3.5 sm:px-5">
              <h2 className="text-sm font-semibold text-white">
                {useMonths ? "Monthly" : "Daily"} mint activity · UTC
              </h2>
              {dailyCurve.length > 62 && (
                <button
                  type="button"
                  className="mt-1 min-h-9 text-xs text-[var(--accent)] hover:underline"
                  onClick={() => setFullDaily((v) => !v)}
                >
                  {useMonths
                    ? "Show all " + dailyCurve.length + " active days"
                    : "Summarize by month"}
                </button>
              )}
              {!dailyComplete && (
                <p className="mt-1 text-xs text-amber-300">
                  Daily records are incomplete or overlap. The chart shows{" "}
                  {chartedMints.toLocaleString()} mints against a release total
                  of {round.totalMints.toLocaleString()}.
                </p>
              )}
            </div>
            <div className="p-4 sm:p-5 space-y-2">
              {activity.map((d) => {
                return (
                  <div
                    key={d.mintDate}
                    className="flex items-center gap-3 text-xs"
                  >
                    <span className="w-24 font-mono text-zinc-400 tabular-nums">
                      {d.mintDate}
                    </span>
                    <div className="flex-1 h-1.5 overflow-hidden rounded-[2px] bg-zinc-800/90">
                      <div
                        className="h-full bg-zinc-300"
                        style={{
                          width: `${Math.max(3, (d.mintCount / maxDay) * 100)}%`,
                        }}
                      />
                    </div>
                    <span className="w-16 text-right font-mono text-zinc-200 tabular-nums">
                      {d.mintCount.toLocaleString()}
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        <section className="rounded-lg border border-zinc-800/90 bg-[#121215]">
          <div className="border-b border-zinc-800/90 px-4 py-3.5 sm:px-5">
            <h2 className="text-sm font-semibold text-white">
              Nearby Events (−14d / +7d)
            </h2>
          </div>
          {correlatedEvents.length === 0 ? (
            <p className="p-4 text-xs text-zinc-500 sm:p-5">
              No curated milestones recorded within 14 days before or 7 days
              after the first indexed mint.
            </p>
          ) : (
            <div className="divide-y divide-zinc-800/60">
              {correlatedEvents.map((c) => (
                <div key={c.event.id} className="px-4 py-3 space-y-1 sm:px-5">
                  <div className="flex items-center justify-between text-[11px] font-mono text-zinc-500">
                    <span>{c.event.eventDate}</span>
                    <span>
                      {c.dayOffset === 0
                        ? "Same day"
                        : c.dayOffset > 0
                          ? `+${c.dayOffset}d after`
                          : `${c.dayOffset}d before`}
                    </span>
                  </div>
                  <Link
                    to="/events"
                    search={
                      round.artistId === "artms" ? { artist: "artms" } : {}
                    }
                    hash={c.event.id}
                    className="text-sm font-medium text-zinc-100 hover:underline"
                  >
                    {c.event.title} ↗
                  </Link>
                  <p className="text-xs text-zinc-400">{c.event.summary}</p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Indexed Objekt Card Previews */}
      {(() => {
        const allPreviewCols = collections.filter((c) => c.frontImageUrl);
        if (allPreviewCols.length === 0) return null;

        const collectionNos = Array.from(
          new Set(allPreviewCols.map((c) => c.collectionNo)),
        ).sort((a, b) =>
          a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }),
        );
        const activeCollectionFilter =
          collectionFilter !== "all" && collectionNos.includes(collectionFilter)
            ? collectionFilter
            : "all";
        const filteredPreviewCols =
          activeCollectionFilter === "all"
            ? allPreviewCols
            : allPreviewCols.filter(
                (c) => c.collectionNo === activeCollectionFilter,
              );

        const salesRankBySlug = new Map<string, number>();
        [...filteredPreviewCols]
          .sort(
            (a, b) =>
              b.totalMints - a.totalMints ||
              a.memberOrder - b.memberOrder ||
              a.collectionNo.localeCompare(b.collectionNo, undefined, {
                numeric: true,
              }),
          )
          .forEach((c, idx) => {
            salesRankBySlug.set(c.slug, idx + 1);
          });

        const previewCols = [...filteredPreviewCols].sort((a, b) =>
          previewSort === "sales"
            ? b.totalMints - a.totalMints ||
              a.memberOrder - b.memberOrder ||
              a.collectionNo.localeCompare(b.collectionNo, undefined, {
                numeric: true,
              })
            : a.memberOrder - b.memberOrder ||
              a.collectionNo.localeCompare(b.collectionNo, undefined, {
                numeric: true,
              }),
        );

        const distinctCollectionNos = collectionNos.length;
        const distinctMembersCount = new Set(
          previewCols.map((c) => c.memberId ?? c.rawMemberName),
        ).size;
        const isArtmsRound = round.artistId === "artms";
        const memberSortLabel = isArtmsRound ? "A1–A5" : "S1–S24";
        const pricedCount = previewCols.filter(
          (c) => c.apolloMedianPriceUsd !== null && c.apolloMedianPriceUsd > 0,
        ).length;
        const apolloMatchedCount = previewCols.filter(
          (c) => c.apolloTotalCopies !== null && c.apolloTotalCopies > 0,
        ).length;

        return (
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5">
                <h2 className="text-base font-semibold text-white">
                  Objekt Previews (
                  {activeCollectionFilter === "all"
                    ? `${allPreviewCols.length} collections`
                    : `${previewCols.length} of ${allPreviewCols.length} collections`}
                  {distinctCollectionNos > 1
                    ? ` · ${distinctMembersCount} members`
                    : ""}
                  )
                </h2>
                <p className="font-mono text-xs text-zinc-400 tabular-nums">
                  {round.unitPriceUsd !== null && round.unitPriceUsd > 0 && (
                    <span>
                      COSMO retail ~${round.unitPriceUsd.toFixed(2)}
                      {apolloMatchedCount > 0 ? " · " : ""}
                    </span>
                  )}
                  {apolloMatchedCount > 0 && (
                    <span>
                      Apollo market:{" "}
                      <span className="text-amber-300">
                        {pricedCount}/{previewCols.length}
                      </span>{" "}
                      with active listings
                    </span>
                  )}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {distinctCollectionNos > 1 && (
                  <div className="inline-flex flex-wrap rounded-md border border-zinc-800 bg-[#0c0c0e] p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setCollectionFilter("all")}
                      className={`rounded-[4px] px-2 py-1 font-medium transition-colors ${
                        activeCollectionFilter === "all"
                          ? "bg-zinc-800 text-white"
                          : "text-zinc-400 hover:text-zinc-100"
                      }`}
                    >
                      All
                    </button>
                    {collectionNos.map((no) => (
                      <button
                        key={no}
                        type="button"
                        onClick={() => setCollectionFilter(no)}
                        className={`rounded-[4px] px-2 py-1 font-mono font-medium transition-colors ${
                          activeCollectionFilter === no
                            ? "bg-zinc-800 text-white"
                            : "text-zinc-400 hover:text-zinc-100"
                        }`}
                      >
                        {no}
                      </button>
                    ))}
                  </div>
                )}

                <div className="inline-flex rounded-md border border-zinc-800 bg-[#0c0c0e] p-0.5 text-xs shrink-0">
                  <button
                    type="button"
                    onClick={() => setPreviewSort("sales")}
                    className={`rounded-[4px] px-2.5 py-1 font-medium transition-colors ${
                      previewSort === "sales"
                        ? "bg-zinc-800 text-white"
                        : "text-zinc-400 hover:text-zinc-100"
                    }`}
                  >
                    Most Sales
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewSort("member")}
                    className={`rounded-[4px] px-2.5 py-1 font-medium transition-colors ${
                      previewSort === "member"
                        ? "bg-zinc-800 text-white"
                        : "text-zinc-400 hover:text-zinc-100"
                    }`}
                  >
                    {memberSortLabel}
                  </button>
                </div>
              </div>
            </div>

            <div
              className={
                isSoloRound && previewCols.length <= 4
                  ? "grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4"
                  : isArtmsRound && previewCols.length <= 5
                    ? "grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-5"
                    : "grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6"
              }
            >
              {previewCols.map((c) => {
                const salesRank = salesRankBySlug.get(c.slug) ?? 1;
                const hasPrice =
                  c.apolloMedianPriceUsd !== null && c.apolloMedianPriceUsd > 0;
                const hasRange =
                  hasPrice &&
                  c.apolloMinPriceUsd !== null &&
                  c.apolloMaxPriceUsd !== null &&
                  c.apolloMaxPriceUsd - c.apolloMinPriceUsd >= 0.05;
                const priceTitle = hasPrice
                  ? `Apollo secondary market: median $${c.apolloMedianPriceUsd!.toFixed(2)}${
                      c.apolloMinPriceUsd !== null
                        ? `, floor $${c.apolloMinPriceUsd.toFixed(2)}`
                        : ""
                    }${
                      c.apolloMaxPriceUsd !== null
                        ? `, high $${c.apolloMaxPriceUsd.toFixed(2)}`
                        : ""
                    }${
                      c.apolloListingCount
                        ? ` across ${c.apolloListingCount} listing${
                            c.apolloListingCount === 1 ? "" : "s"
                          }`
                        : ""
                    }`
                  : "No active secondary market listings on Apollo";
                return (
                  <a
                    key={c.slug}
                    href={apolloCollectionUrl(
                      c.season,
                      c.rawMemberName,
                      c.collectionNo,
                    )}
                    target="_blank"
                    rel="noreferrer"
                    title={`${c.collectionId} · ${c.totalMints.toLocaleString()} on-chain mints${c.apolloTransferablePct !== null ? ` · ${c.apolloTransferablePct.toFixed(1)}% tradeable` : ""} · ${priceTitle}`}
                    className="group overflow-hidden rounded-lg border border-zinc-800/90 bg-[#121215] transition-colors hover:border-zinc-500"
                  >
                    <img
                      src={c.frontImageUrl!}
                      alt={c.collectionId}
                      loading="lazy"
                      className="aspect-[2/3] w-full object-cover"
                    />
                    <div className="p-2.5 space-y-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="truncate text-sm font-semibold text-white">
                          {c.memberName}
                        </span>
                        <span className="font-mono text-xs text-zinc-400 shrink-0">
                          {distinctCollectionNos > 1
                            ? c.collectionNo
                            : c.memberCode || c.collectionNo}
                        </span>
                      </div>

                      <div className="flex items-baseline justify-between gap-2 font-mono tabular-nums">
                        <span className="text-sm font-bold text-zinc-100">
                          {c.totalMints.toLocaleString()}
                          <span className="ml-1 font-sans text-xs font-normal text-zinc-400">
                            sales
                          </span>
                        </span>
                        <span className="text-xs text-zinc-400">
                          #{salesRank}
                        </span>
                      </div>

                      {hasPrice ? (
                        <div className="flex items-baseline justify-between gap-2 font-mono text-xs tabular-nums pt-0.5">
                          <span className="font-medium text-amber-300">
                            ${c.apolloMedianPriceUsd!.toFixed(2)}
                            {c.apolloListingCount
                              ? ` (${c.apolloListingCount})`
                              : ""}
                          </span>
                          {hasRange ? (
                            <span className="text-zinc-400 text-[11px]">
                              ${c.apolloMinPriceUsd!.toFixed(2)}–$
                              {c.apolloMaxPriceUsd!.toFixed(2)}
                            </span>
                          ) : c.apolloTransferablePct !== null ? (
                            <span className="text-emerald-400/90">
                              {c.apolloTransferablePct.toFixed(0)}% trade
                            </span>
                          ) : null}
                        </div>
                      ) : c.apolloTransferablePct !== null ? (
                        <p className="font-mono text-xs text-emerald-400/90 tabular-nums pt-0.5">
                          {c.apolloTransferablePct.toFixed(0)}% tradeable
                        </p>
                      ) : null}
                    </div>
                  </a>
                );
              })}
            </div>
          </section>
        );
      })()}
    </div>
  );
}
