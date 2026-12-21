import { Link, useRouterState } from "@tanstack/react-router";
import { PopularityChoice } from "./PopularityChoice";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  ChevronDown,
  Layers3,
  ArrowLeftRight,
  Disc3,
  Vote,
  Wallet,
  ChartNoAxesColumn,
  BookOpen,
  CalendarDays,
} from "lucide-react";

const tools = [
  ["/leaderboards", "Seasonal cutoffs", Layers3],
  ["/trades", "Trades", ArrowLeftRight],
  ["/spins", "Spins", Disc3],
  ["/gravity", "Gravity votes", Vote],
  ["/wallet", "Wallet & user cost", Wallet],
  ["/earnings", "Earnings estimates", ChartNoAxesColumn],
  ["/methodology", "Methodology", BookOpen],
] as const;
export function Layout({ children }: { children: ReactNode }) {
  const location = useRouterState({ select: (s) => s.location });
  const path = location.pathname;
  const isArtms =
    path.startsWith("/artms") ||
    /^\/(rounds|members)\/artms-/.test(path) ||
    ("artist" in location.search && location.search.artist === "artms");
  const artistQuery = isArtms ? { artist: "artms" as const } : {};
  const home = isArtms ? "/artms" : "/";
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => setOpen(false), [location.href]);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (!menu.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("focusin", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("focusin", close);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  const links = [
    [home, "Overview"],
    ["/rounds", "Releases"],
    ["/members", "Members"],
    ["/events", "Events"],
  ] as const;
  return (
    <div
      className="flex min-h-screen flex-col bg-[#0c0d10] text-zinc-200"
      style={
        {
          "--accent": isArtms ? "#ff80cc" : "#69ccff",
          "--tint": isArtms ? "#ed009014" : "#22aeff15",
        } as CSSProperties
      }
    >
      <a
        className="sr-only z-50 bg-zinc-900 p-3 focus:not-sr-only focus:fixed"
        href="#content"
      >
        Skip to content
      </a>
      <header className="sticky top-0 z-40 border-b border-zinc-800/90 bg-[#0c0d10]/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-4 px-4 sm:px-6">
          <Link
            to={home}
            className="flex items-center gap-2 py-3.5 text-[1.0625rem] font-semibold tracking-tight text-white"
          >
            <svg
              className="text-[var(--accent)]"
              width="25"
              height="27"
              viewBox="0 0 25 27"
              fill="none"
              aria-hidden
            >
              <rect
                x="1.4"
                y="6.8"
                width="14"
                height="19"
                rx="3"
                transform="rotate(-13 1.4 6.8)"
                stroke="currentColor"
                strokeWidth="1.8"
              />
              <rect
                x="8.5"
                y="2.3"
                width="14"
                height="20"
                rx="3"
                transform="rotate(5 8.5 2.3)"
                fill="currentColor"
                stroke="#0c0d10"
                strokeWidth="1.5"
              />
              <path d="M11 17h7M11 14h4" stroke="#0c0d10" strokeWidth="1.6" />
            </svg>
            objektstats
          </Link>
          <div
            role="group"
            aria-label="Choose artist"
            className="inline-flex shrink-0 rounded-lg border border-zinc-800 bg-[#16171c] p-0.5 text-xs font-medium md:order-last"
          >
            {(
              [
                ["/", "tripleS", !isArtms, "#22aeff"],
                ["/artms", "ARTMS", isArtms, "#ff55bb"],
              ] as const
            ).map(([to, label, selected, color]) => (
              <Link
                key={label}
                to={
                  path === "/rounds"
                    ? "/rounds"
                    : path === "/members"
                      ? "/members"
                      : to
                }
                search={
                  path === "/rounds" || path === "/members"
                    ? to === "/artms"
                      ? { artist: "artms" }
                      : {}
                    : {}
                }
                aria-current={selected ? "true" : undefined}
                className={
                  "inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 sm:px-3 " +
                  (selected
                    ? "bg-zinc-700/80 text-white shadow"
                    : "text-zinc-400 hover:text-white")
                }
              >
                <span
                  className="size-1.5 rounded-full"
                  style={{ backgroundColor: color }}
                />
                {label}
              </Link>
            ))}
          </div>
          <nav
            aria-label="Main"
            className="flex w-full items-stretch justify-between border-t border-zinc-800/70 text-[0.8125rem] font-medium md:w-auto md:gap-4 md:border-0 lg:gap-7"
          >
            {links.map(([to, label]) => {
              const active =
                path === to || (to !== home && path.startsWith(to + "/"));
              return (
                <Link
                  key={to}
                  to={to}
                  search={to === home ? {} : artistQuery}
                  activeOptions={{ exact: to === home, includeSearch: false }}
                  className={`relative flex min-h-11 items-center md:min-h-16 ${to === "/events" ? "max-sm:hidden" : ""} ${active ? "text-white" : "text-zinc-400 hover:text-white"}`}
                >
                  {label}
                  {active && (
                    <span className="absolute inset-x-0 bottom-0 h-0.5 bg-[var(--accent)]" />
                  )}
                </Link>
              );
            })}
            <div ref={menu} className="relative flex">
              <button
                ref={trigger}
                type="button"
                aria-expanded={open}
                aria-controls="more-links"
                onClick={() => setOpen(!open)}
                className={
                  "flex items-center gap-1 " +
                  (open || tools.some(([url]) => path.startsWith(url))
                    ? "text-[var(--accent)]"
                    : "text-zinc-300 hover:text-white")
                }
              >
                More <ChevronDown size={14} aria-hidden />
              </button>
              <div
                id="more-links"
                hidden={!open}
                className="absolute right-0 top-full z-50 mt-1 max-h-[65dvh] w-60 overflow-auto rounded-xl border border-zinc-700 bg-[#191a1f] p-1.5 shadow-2xl"
              >
                {([["/events", "Events", CalendarDays], ...tools] as const).map(
                  ([to, label, Icon]) => (
                    <Link
                      key={to}
                      to={to}
                      search={
                        to === "/wallet" || to === "/methodology"
                          ? {}
                          : artistQuery
                      }
                      onClick={() => setOpen(false)}
                      className={`flex min-h-11 items-center gap-3 rounded-lg px-3 text-zinc-200 hover:bg-zinc-800 ${to === "/events" ? "sm:hidden" : ""}`}
                    >
                      <Icon size={16} className="text-[var(--accent)]" />
                      {label}
                    </Link>
                  ),
                )}
              </div>
            </div>
          </nav>
        </div>
      </header>
      <main
        id="content"
        className="mx-auto w-full min-w-0 max-w-7xl flex-1 px-4 py-5 sm:px-6 sm:py-8"
      >
        {(/^\/(?:artms|events)?\/?$/.test(path) ||
          /^\/(?:members|rounds)(?:\/|$)/.test(path)) && <PopularityChoice />}
        {children}
      </main>
      <footer className="border-t border-zinc-800/80 bg-[#0a0a0c]">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-5 text-xs text-zinc-400 sm:px-6">
          <p>
            Independent COSMO Objekt data for tripleS &amp; ARTMS. Unaffiliated
            with MODHAUS.
          </p>
          <div className="flex flex-wrap items-center gap-4">
            <span>Polygon · Abstract · Base</span>
            <Link to="/methodology" className="hover:text-white">
              Methodology
            </Link>
            <a
              href="https://github.com/greatgreatasset/objekt-stats"
              target="_blank"
              rel="noreferrer"
              className="hover:text-white"
            >
              GitHub
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
