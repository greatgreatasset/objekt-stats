import { useRouter } from "@tanstack/react-router";
import { Clock3 } from "lucide-react";
import { useState, useEffect } from "react";

export function DataTime({
  iso,
  label = "Updated",
  status,
}: {
  iso?: string | null;
  label?: string;
  status?: string;
}) {
  const [local, setLocal] = useState(false);
  useEffect(() => setLocal(true), []);
  const date = iso ? new Date(iso) : null;
  const delayed = status === "degraded";
  if (!date || !Number.isFinite(date.getTime()))
    return (
      <span className="text-xs text-amber-300">
        {label === "Updated"
          ? "Update time unavailable"
          : label + " time unavailable"}
      </span>
    );
  const utc = date.toISOString().slice(0, 16).replace("T", " ") + " UTC";
  const display = local
    ? date.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short",
      })
    : utc;
  return (
    <button
      type="button"
      title={utc}
      onClick={() => setLocal((v) => !v)}
      className="inline-flex min-h-9 items-center gap-1.5 text-left text-xs text-zinc-400 hover:text-white"
      aria-label={
        (delayed
          ? "Delayed. "
          : status === "catching_up"
            ? "Catching up. "
            : "") +
        label +
        " " +
        display +
        ". Show " +
        (local ? "UTC" : "local time")
      }
    >
      <Clock3 size={14} aria-hidden />
      <span>
        {delayed ? (
          <span className="text-amber-300">Delayed · </span>
        ) : status === "catching_up" ? (
          <span className="text-amber-300">Catching up · </span>
        ) : null}
        {label} <time dateTime={date.toISOString()}>{display}</time>
      </span>
    </button>
  );
}

// Invalidate only active route data. A hidden tab catches up once when
// it becomes visible, regardless of how many timers it missed.
export function useLiveRefresh(active: boolean, boundary?: number) {
  const router = useRouter();
  useEffect(() => {
    let timer: number | undefined;
    let pending = false,
      disposed = false,
      last = 0;
    const refresh = async () => {
      if (disposed || document.hidden || pending || Date.now() - last < 1000)
        return;
      pending = true;
      last = Date.now();
      try {
        await router.invalidate({ filter: (m) => m.status === "success" });
      } finally {
        pending = false;
      }
    };
    function schedule() {
      window.clearTimeout(timer);
      if (document.hidden || disposed) return;
      const until =
        boundary && boundary > Date.now()
          ? boundary - Date.now() + 80
          : Infinity;
      const delay = Math.min(until, active ? 60_000 : 5 * 60_000);
      timer = window.setTimeout(async () => {
        try {
          await refresh();
        } finally {
          schedule();
        }
      }, delay);
    }
    function resume() {
      schedule();
      void refresh();
    }
    schedule();
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [router, active, boundary]);
}
