import { Link, useNavigate, useSearch } from "@tanstack/react-router";

export function PopularityChoice() {
  const { evidence } = useSearch({ from: "__root__" });
  const navigate = useNavigate();
  return (
    <div className="mb-5 flex flex-wrap items-center justify-between gap-x-5 gap-y-2 border-b border-zinc-800 pb-4">
      <div>
        <div className="text-sm font-medium text-zinc-100">
          Popularity rankings
        </div>
        <div className="text-xs text-zinc-400">
          {evidence === "confirmed"
            ? "Only documented member choice."
            : "Includes reviewed drops with probable member choice."}{" "}
          <Link
            className="text-[var(--accent)] hover:underline"
            to="/methodology"
            hash="member-choice"
          >
            How we decide
          </Link>
        </div>
      </div>
      <div
        role="group"
        aria-label="Popularity evidence"
        className="flex max-w-full items-stretch rounded-xl border border-zinc-700 bg-zinc-950 p-1 text-xs font-semibold"
      >
        {([undefined, "confirmed"] as const).map((value) => (
          <button
            key={value ?? "both"}
            type="button"
            aria-pressed={value === evidence}
            className="min-h-10 rounded-lg px-2.5 text-zinc-400 hover:text-white aria-pressed:bg-zinc-800 aria-pressed:text-[var(--accent)] sm:px-4"
            onClick={() =>
              void navigate({
                to: ".",
                search: (prev) => ({
                  ...prev,
                  evidence: value,
                  page: undefined,
                }),
                resetScroll: false,
              })
            }
          >
            {value ? "Confirmed only" : "Confirmed + probable"}
          </button>
        ))}
      </div>
    </div>
  );
}
