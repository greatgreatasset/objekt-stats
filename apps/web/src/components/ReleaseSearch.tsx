import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Search, ArrowRight, X } from "lucide-react";

export function ReleaseSearch({
  initial = "",
  artist,
  submit,
  members = [],
}: {
  members?: {
    id: string;
    code: string;
    name: string;
    fullName: string;
    hexColor: string;
  }[];
  initial?: string;
  artist: string;
  submit: (q: string) => void;
}) {
  const [value, setValue] = useState(initial);
  useEffect(() => setValue(initial), [initial]);
  const example =
    artist === "artms" ? "A1 347Z, Kim Lip, FCO" : "S23 309Z, SeoYeon, FCO";
  const input = value.toLowerCase().replace(/\s+/g, "");
  const matches = input
    ? members
        .filter((m) =>
          [m.name, m.code, m.fullName].some((k) =>
            k.toLowerCase().replace(/\s+/g, "").includes(input),
          ),
        )
        .slice(0, 5)
    : [];
  return (
    <form
      role="search"
      className="min-w-0"
      onSubmit={(e) => {
        e.preventDefault();
        submit(value.trim());
      }}
    >
      <label
        className="block text-xs font-medium text-zinc-300"
        htmlFor="release-search"
      >
        Find a member, card or release
      </label>
      <div className="mt-2 flex min-h-11 items-center gap-2 rounded-lg border border-zinc-700/90 bg-[#0c0d11] pl-3 pr-1 focus-within:border-[var(--accent)]">
        <Search className="shrink-0 text-zinc-400" size={16} aria-hidden />
        <input
          id="release-search"
          autoComplete="off"
          maxLength={100}
          enterKeyHint="search"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="min-w-0 flex-1 bg-transparent text-base text-white placeholder:text-zinc-500 focus:outline-none sm:text-sm"
          placeholder={example}
        />
        {value && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => {
              setValue("");
              if (initial) submit("");
            }}
            className="p-2 text-zinc-400 hover:text-white"
          >
            <X size={16} />
          </button>
        )}
        <button
          type="submit"
          aria-label="Search releases"
          className="grid size-9 shrink-0 place-items-center rounded-md bg-[var(--accent)] text-[#0b1018] hover:brightness-110"
        >
          <ArrowRight size={18} />
        </button>
      </div>
      {matches.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-zinc-400">
          Member profiles
          {matches.map((m) => (
            <Link
              key={m.id}
              to="/members/$memberId"
              params={{ memberId: m.id }}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-md bg-zinc-800 px-2.5 text-zinc-100 hover:underline"
            >
              <span
                className="size-2 rounded-full"
                style={{ backgroundColor: m.hexColor }}
              />
              {m.code} {m.name}
            </Link>
          ))}
        </div>
      )}
    </form>
  );
}

export function ClassMark({ name }: { name: string }) {
  const palettes: Record<string, string> = {
    FCO: "text-sky-300 bg-sky-400/10",
    DCO: "text-violet-300 bg-violet-400/10",
    MCO: "text-pink-300 bg-pink-400/10",
    SCO: "text-amber-300 bg-amber-400/10",
    PCO: "text-emerald-300 bg-emerald-400/10",
  };
  return (
    <span
      className={
        "inline-flex shrink-0 items-center justify-center rounded px-1.5 py-1 font-mono text-[11px] font-semibold leading-none " +
        (palettes[name] ?? "text-zinc-300 bg-zinc-800")
      }
    >
      {name}
    </span>
  );
}
