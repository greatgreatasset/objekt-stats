import { Link, createFileRoute } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, ChevronRight, SearchX } from "lucide-react";
import { getReleaseCatalog } from "../../lib/server/queries";
import {
  catalogSearch,
  catalogFilters,
  catalogSorts,
  classLabel,
  releaseType,
  type CatalogSearch,
} from "../../lib/catalog";
import { ReleaseSearch, ClassMark } from "../../components/ReleaseSearch";
import { DataTime, useLiveRefresh } from "../../components/DataTime";

export const Route = createFileRoute("/rounds/")({
  validateSearch: catalogSearch,
  loaderDeps: ({ search }) => search,
  loader: ({ deps }) => getReleaseCatalog({ data: deps }),
  head: ({ loaderData }) => {
    const name = loaderData?.artist === "artms" ? "ARTMS" : "tripleS";
    const title = name + " release catalog · Objekt Stats";
    const desc =
      "Find " +
      name +
      " Objekts by member, card number, class or season. Compare supply, estimated wallets and release details.";
    return {
      meta: [
        { title },
        { name: "description", content: desc },
        { property: "og:title", content: title },
        { property: "og:description", content: desc },
      ],
    };
  },
  component: RoundsPage,
});

function RoundsPage() {
  const data = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const artistName = data.artist === "artms" ? "ARTMS" : "tripleS";
  const filtered = Boolean(search.q || search.filter || search.season);
  useLiveRefresh(false);
  const change = (value: CatalogSearch) =>
    void navigate({
      search: (prev) => catalogSearch({ ...prev, ...value, page: undefined }),
      resetScroll: false,
    });
  const reset = { artist: search.artist };
  const controls =
    "mt-2 block h-11 w-full min-w-0 truncate rounded-lg border border-zinc-700/90 bg-[#0c0d11] px-2.5 text-sm text-zinc-100";
  const columns =
    "@min-[59rem]:grid @min-[59rem]:grid-cols-[minmax(0,2.15fr)_1fr_1.15fr_5.625rem_4.1rem_5.625rem_5.625rem_1rem] @min-[59rem]:items-center @min-[59rem]:gap-x-3";
  return (
    <div className="@container space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div>
          <p className="mb-1 font-mono text-xs uppercase tracking-widest text-[var(--accent)]">
            {artistName} · {data.counts.all.toLocaleString()} releases
          </p>
          <h1 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">
            Release catalog
          </h1>
        </div>
        <DataTime iso={data.updatedAt} status={data.status} />
      </header>
      <div className="rounded-xl border border-zinc-800 bg-[#141519] p-4 sm:p-5">
        <div className="grid grid-cols-2 items-end gap-3 @min-[59rem]:grid-cols-[minmax(290px,2fr)_1fr_1.2fr_1fr]">
          <div className="col-span-2 @min-[59rem]:col-span-1">
            <ReleaseSearch
              artist={data.artist}
              initial={search.q}
              submit={(q) => change({ q })}
            />
          </div>
          <label className="text-xs font-medium text-zinc-300">
            Season
            <select
              className={controls}
              value={search.season ?? ""}
              onChange={(e) => change({ season: e.target.value })}
            >
              <option value="">All seasons</option>
              {data.seasons.map((s) => (
                <option key={s}>{s}</option>
              ))}
              {search.season && !data.seasons.includes(search.season) && (
                <option>{search.season}</option>
              )}
            </select>
          </label>
          <label className="text-xs font-medium text-zinc-300">
            Release type
            <select
              className={controls}
              value={search.filter ?? "all"}
              onChange={(e) =>
                change({ filter: e.target.value as CatalogSearch["filter"] })
              }
            >
              {Object.entries(catalogFilters).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="col-span-2 text-xs font-medium text-zinc-300 @min-[59rem]:col-span-1">
            Sort by
            <select
              className={controls}
              value={search.sort ?? "date"}
              onChange={(e) =>
                change({ sort: e.target.value as CatalogSearch["sort"] })
              }
            >
              {Object.entries(catalogSorts).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="mt-3 hidden flex-wrap gap-1.5 @min-[37rem]:flex">
          {(
            [
              "all",
              "popularity",
              "solo",
              "First",
              "Double",
              "subscription",
            ] as const
          ).map((key) => (
            <button
              type="button"
              key={key}
              aria-pressed={(search.filter ?? "all") === key}
              onClick={() => change({ filter: key })}
              className="min-h-10 rounded-full border border-zinc-700/80 px-3 text-xs text-zinc-300 hover:bg-white/5 aria-pressed:border-[var(--accent)] aria-pressed:bg-[var(--tint)] aria-pressed:text-[var(--accent)]"
            >
              {key === "all" ? "All" : catalogFilters[key]}
              {key in data.counts
                ? " " +
                  data.counts[key as keyof typeof data.counts].toLocaleString()
                : ""}
            </button>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-zinc-400">
        <span role="status" className="min-w-0 break-words text-zinc-300">
          {data.total === 1
            ? "1 release"
            : (data.total
                ? `${data.offset + 1}–${data.offset + data.releases.length} of ${data.total.toLocaleString()}`
                : "0") + " releases"}
          {search.q && (
            <>
              {" "}
              for <strong className="text-white">“{search.q}”</strong>
            </>
          )}
          {filtered && (
            <Link
              to="/rounds"
              search={reset}
              className="ml-3 text-[var(--accent)] hover:underline"
            >
              Clear filters
            </Link>
          )}
        </span>
        <span>Wallet counts are estimates. Mints include rewards.</span>
      </div>
      {!data.total ? (
        <section className="rounded-xl border border-zinc-800 p-10 text-center">
          <SearchX className="mx-auto mb-4 text-zinc-400" />
          <h2 className="font-semibold text-white">No matching releases</h2>
          <p className="mt-2 text-sm text-zinc-400">
            Try a member code or a single card number.
          </p>
          <Link
            to="/rounds"
            search={reset}
            className="mt-4 inline-block text-sm text-[var(--accent)]"
          >
            Show every release
          </Link>
        </section>
      ) : (
        <div className="overflow-hidden rounded-xl border border-zinc-800 bg-[#121317]">
          <div
            className={
              columns +
              " hidden bg-white/[0.025] px-5 py-3 text-xs font-medium text-zinc-400"
            }
            aria-hidden
          >
            <span>Release</span>
            <span>Distribution</span>
            <span>Top by wallets</span>
            <span>First mint</span>
            <span className="text-right">Members</span>
            <span className="text-right">Wallets</span>
            <span className="text-right">Mints</span>
          </div>
          <ul className="divide-y divide-zinc-800/80">
            {data.releases.map((r) => {
              const winners = r.leaders.filter((m) => m.byWallets);
              const mintLeaders = r.leaders
                .filter((m) => m.byMints)
                .map((m) => m.name)
                .join(", ");
              const showMints =
                mintLeaders &&
                mintLeaders !== winners.map((m) => m.name).join(", ");
              const date = r.startAt.slice(0, 10);
              return (
                <li key={r.slug}>
                  <Link
                    className={
                      columns +
                      " group grid grid-cols-2 gap-x-2 gap-y-2 px-4 py-4 text-xs text-zinc-400 outline-offset-[-2px] hover:bg-white/[0.035] sm:px-5"
                    }
                    to="/rounds/$slug"
                    params={{ slug: r.slug }}
                  >
                    <div className="col-span-2 flex min-w-0 items-start gap-2.5 @min-[59rem]:col-span-1">
                      <ClassMark name={classLabel(r.objektClass)} />
                      <div className="min-w-0 flex-1">
                        <div className="break-words text-[0.9375rem] font-medium leading-snug text-zinc-100 group-hover:text-[var(--accent)]">
                          {r.title}
                        </div>
                        <div className="mt-1 flex flex-wrap gap-x-2">
                          <span>{r.season}</span>
                          {r.participatingMembers > 0 && (
                            <span className="@min-[59rem]:hidden">
                              · {r.participatingMembers}{" "}
                              {r.participatingMembers === 1
                                ? "member"
                                : "members"}
                            </span>
                          )}
                          {r.era && <span>· {r.era}</span>}
                          {r.eventType && (
                            <span className="capitalize">· {r.eventType}</span>
                          )}
                        </div>
                      </div>
                      <ChevronRight
                        size={16}
                        className="mt-0.5 shrink-0 @min-[59rem]:hidden"
                      />
                    </div>
                    <span
                      className={
                        r.ranked ? "text-[var(--accent)]" : "text-zinc-300"
                      }
                    >
                      {releaseType(r.saleMechanic, r.confidence)}
                    </span>
                    <span className="col-span-2 min-w-0 break-words text-zinc-300 @max-[59rem]:row-start-4 @min-[59rem]:col-span-1">
                      {winners.length > 0 ? (
                        <>
                          <span className="@min-[59rem]:sr-only">
                            Top by wallets ·{" "}
                          </span>
                          {winners.map((m, i) => (
                            <span key={m.name}>
                              {i ? ", " : ""}
                              <i
                                className="mr-1 inline-block size-1.5 rounded-full"
                                style={{ backgroundColor: m.color }}
                              />
                              {m.name}
                            </span>
                          ))}
                          <span className="ml-1 tabular-nums text-zinc-400">
                            {winners[0]!.wallets.toLocaleString()}
                          </span>
                          {showMints && (
                            <span className="block text-zinc-400">
                              Top mints · {mintLeaders}
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="hidden @min-[59rem]:block">—</span>
                      )}
                    </span>
                    <time
                      className="tabular-nums @max-[59rem]:text-right"
                      dateTime={date}
                    >
                      <span className="sr-only">First mint </span>
                      {date}
                    </time>
                    <span className="hidden text-right tabular-nums @min-[59rem]:block">
                      {r.participatingMembers || "—"}
                      <span className="sr-only"> members</span>
                    </span>
                    <span className="font-mono text-sm font-semibold tabular-nums text-white @min-[59rem]:text-right">
                      {r.uniqueBuyers.toLocaleString()}{" "}
                      <span className="font-sans text-xs font-normal text-zinc-400 @min-[59rem]:sr-only">
                        wallets
                      </span>
                    </span>
                    <span className="text-right font-mono text-sm tabular-nums text-zinc-200">
                      {r.totalMints.toLocaleString()}{" "}
                      <span className="font-sans text-xs text-zinc-400 @min-[59rem]:sr-only">
                        mints
                      </span>
                    </span>
                    <ChevronRight
                      size={15}
                      className="hidden group-hover:text-white @min-[59rem]:block"
                    />
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {data.pages > 1 && (
        <nav
          aria-label="Catalog pages"
          className="flex items-center justify-between gap-2 text-sm"
        >
          <Link
            disabled={data.page === 1}
            to="/rounds"
            search={{
              ...search,
              page: data.page <= 2 ? undefined : data.page - 1,
            }}
            className="flex min-h-11 items-center gap-2 rounded-lg border border-zinc-700 px-3 hover:bg-zinc-800 aria-disabled:opacity-40"
          >
            <ArrowLeft size={15} />
            Previous
          </Link>
          <span className="text-zinc-400">
            {data.page} / {data.pages}
          </span>
          <Link
            disabled={data.page === data.pages}
            to="/rounds"
            search={{ ...search, page: data.page + 1 }}
            className="flex min-h-11 items-center gap-2 rounded-lg border border-zinc-700 px-3 hover:bg-zinc-800 aria-disabled:opacity-40"
          >
            Next
            <ArrowRight size={15} />
          </Link>
        </nav>
      )}
    </div>
  );
}
