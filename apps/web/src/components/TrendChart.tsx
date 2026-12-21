import { correlateEventsForMemberRound } from "@objekt-stats/stats";
import { Link } from "@tanstack/react-router";
import {
  Calendar,
  Pin,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  expectedFullRosterSize,
  filterRoundsByRosterScope,
  fullRosterLabel,
  isFullRosterRound,
  type RosterScope,
} from "../lib/roster-scope";

export interface TrendChartRound {
  slug: string;
  title: string;
  season: string;
  objektClass?: string;
  startAt: string;
  totalMints: number;
  uniqueBuyers: number;
  participatingMembers: number;
}

export interface TrendChartMember {
  id: string;
  code: string;
  name: string;
  hexColor: string;
  avgRelativeIndex: number | null;
  avgBuyersRelativeIndex: number | null;
  history: Array<{
    roundSlug: string;
    rank: number;
    uniqueBuyersRank: number;
    relativeIndex: number;
    uniqueBuyersRelativeIndex: number;
    mintCount: number;
    uniqueBuyers: number;
    sharePct: number;
    isAnomaly: boolean;
    anomalyDirection: string | null;
  }>;
}

export interface TrendChartEvent {
  id: string;
  endDate?: string | null;
  memberIds?: string[];
  eventDate: string;
  category: string;
  title: string;
}

type MetricKind = "buyers" | "mints";
type ScaleKind = "rank" | "index";
type SmoothWindow = 1 | 5 | 10;
type RangePresetId = "30d" | "3m" | "6m" | "1y" | "all";

const DAY_MS = 86_400_000;

/**
 * Gently lifts dark member signature colors (e.g. deep royal blue #1222B5)
 * for crisp legibility on dark surfaces without distorting their hue.
 */
export function readableHexOnDark(hex: string): string {
  const clean = hex.replace("#", "").trim();
  if (clean.length !== 6) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if ([r, g, b].some((c) => Number.isNaN(c))) return hex;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  if (luminance >= 0.34) return hex;
  const blend = luminance < 0.16 ? 0.48 : 0.3;
  const nr = Math.round(r + (255 - r) * blend);
  const ng = Math.round(g + (255 - g) * blend);
  const nb = Math.round(b + (255 - b) * blend);
  return `#${nr.toString(16).padStart(2, "0")}${ng.toString(16).padStart(2, "0")}${nb.toString(16).padStart(2, "0")}`;
}

function parseDateMs(iso: string): number {
  const d = iso.slice(0, 10);
  const ms = Date.parse(`${d}T00:00:00Z`);
  return Number.isNaN(ms) ? 0 : ms;
}

function formatShortDate(iso: string): string {
  const ms = parseDateMs(iso);
  if (!ms) return iso.slice(0, 10);
  const d = new Date(ms);
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  return `${months[d.getUTCMonth()]} ${d.getUTCDate()}, '${String(d.getUTCFullYear()).slice(2)}`;
}

function formatCompactClass(objektClass?: string): string | null {
  if (!objektClass) return null;
  if (objektClass === "First") return "FCO";
  if (objektClass === "Double") return "DCO";
  if (objektClass === "Motion") return "MCO";
  if (objektClass === "Special") return "SCO";
  if (objektClass === "Premier") return "PCO";
  return objektClass;
}

function computePresetRange(
  rounds: TrendChartRound[],
  preset: RangePresetId,
): { startIdx: number; endIdx: number } | null {
  const n = rounds.length;
  if (n < 2) return null;
  if (preset === "all") return { startIdx: 0, endIdx: n - 1 };

  const days =
    preset === "30d" ? 30 : preset === "3m" ? 90 : preset === "6m" ? 180 : 365;
  const lastMs = parseDateMs(rounds[n - 1]!.startAt);
  const cutoffMs = lastMs - days * DAY_MS;

  let startIdx = 0;
  for (let i = 0; i < n; i++) {
    if (parseDateMs(rounds[i]!.startAt) >= cutoffMs) {
      startIdx = i;
      break;
    }
  }
  if (n - 1 - startIdx < 1) return null;
  return { startIdx, endIdx: n - 1 };
}

function defaultRangeForRounds(rounds: TrendChartRound[]): {
  startIdx: number;
  endIdx: number;
} {
  const n = rounds.length;
  if (n <= 45) return { startIdx: 0, endIdx: Math.max(0, n - 1) };
  const sixMo = computePresetRange(rounds, "6m");
  if (sixMo && sixMo.endIdx - sixMo.startIdx + 1 >= 10) return sixMo;
  const oneYr = computePresetRange(rounds, "1y");
  if (oneYr && oneYr.endIdx - oneYr.startIdx + 1 >= 10) return oneYr;
  return { startIdx: Math.max(0, n - 40), endIdx: n - 1 };
}

function defaultSelectedForMembers(
  members: TrendChartMember[],
  artistId: string,
  singleMemberMode?: boolean,
): string[] {
  if (singleMemberMode) return members.slice(0, 1).map((m) => m.id);
  const count = artistId === "artms" ? 5 : 5;
  return [...members]
    .sort(
      (a, b) =>
        (b.avgBuyersRelativeIndex ?? b.avgRelativeIndex ?? 0) -
        (a.avgBuyersRelativeIndex ?? a.avgRelativeIndex ?? 0),
    )
    .slice(0, count)
    .map((m) => m.id);
}

interface MemberPlotPoint {
  globalIdx: number;
  rawVal: number;
  plotVal: number;
  stat: TrendChartMember["history"][number];
}

export function TrendChart({
  rounds,
  members,
  events,
  artistId,
  singleMemberMode = false,
  selectedIds: controlledSelectedIds,
  onSelectedIdsChange,
  rosterScope: controlledRosterScope,
  onRosterScopeChange,
  onRangeChange,
}: {
  rounds: TrendChartRound[];
  members: TrendChartMember[];
  events: TrendChartEvent[];
  artistId: string;
  singleMemberMode?: boolean;
  selectedIds?: string[];
  onSelectedIdsChange?: (ids: string[]) => void;
  rosterScope?: RosterScope;
  onRosterScopeChange?: (scope: RosterScope) => void;
  onRangeChange?: (range: {
    startIdx: number;
    endIdx: number;
    isZoomed: boolean;
  }) => void;
}) {
  const fullRosterSize = expectedFullRosterSize(artistId);
  const fullRosterTag = fullRosterLabel(artistId);
  const fullRosterCount = useMemo(
    () =>
      rounds.filter((r) => isFullRosterRound(r.participatingMembers, artistId))
        .length,
    [rounds, artistId],
  );
  const hasPartialRounds =
    fullRosterCount >= 2 && fullRosterCount < rounds.length;

  const [internalRosterScope, setInternalRosterScope] =
    useState<RosterScope>("full");
  const rosterScope: RosterScope = hasPartialRounds
    ? (controlledRosterScope ?? internalRosterScope)
    : "all";
  const setRosterScope = useCallback(
    (next: RosterScope) => {
      if (onRosterScopeChange) {
        onRosterScopeChange(next);
      } else {
        setInternalRosterScope(next);
      }
    },
    [onRosterScopeChange],
  );

  const activeRounds = useMemo(
    () => filterRoundsByRosterScope(rounds, artistId, rosterScope),
    [rounds, artistId, rosterScope],
  );

  const [metric, setMetric] = useState<MetricKind>("buyers");
  const [scale, setScale] = useState<ScaleKind>("rank");
  const [smoothing, setSmoothing] = useState<SmoothWindow>(() =>
    activeRounds.length >= 25 ? 5 : 1,
  );
  const [showTable, setShowTable] = useState(false);
  const [showEvents, setShowEvents] = useState(false);

  const [internalSelectedIds, setInternalSelectedIds] = useState<string[]>(() =>
    defaultSelectedForMembers(members, artistId, singleMemberMode),
  );
  const selectedIds = controlledSelectedIds ?? internalSelectedIds;
  const setSelectedIds = useCallback(
    (updater: string[] | ((prev: string[]) => string[])) => {
      if (onSelectedIdsChange) {
        const next =
          typeof updater === "function" ? updater(selectedIds) : updater;
        onSelectedIdsChange(next);
      } else {
        setInternalSelectedIds(updater);
      }
    },
    [onSelectedIdsChange, selectedIds],
  );

  const [range, setRange] = useState<{ startIdx: number; endIdx: number }>(() =>
    defaultRangeForRounds(activeRounds),
  );
  const [hoveredGlobalIdx, setHoveredGlobalIdx] = useState<number | null>(null);
  const [pinnedGlobalIdx, setPinnedGlobalIdx] = useState<number | null>(null);
  const [pointerY, setPointerY] = useState<number>(64);
  const [focusedMemberId, setFocusedMemberId] = useState<string | null>(null);
  const [hoveredEventId, setHoveredEventId] = useState<string | null>(null);

  // Brush-zoom state on the main chart
  const [brushState, setBrushState] = useState<{
    anchorVisIdx: number;
    currentVisIdx: number;
    anchorClientX: number;
    active: boolean;
  } | null>(null);

  // Scrubber drag state on the overview bar
  const [scrubberDrag, setScrubberDrag] = useState<{
    kind: "move" | "left" | "right";
    originClientX: number;
    originStart: number;
    originEnd: number;
  } | null>(null);

  // Responsive container width measurement (true 1:1 CSS pixels — zero SVG text shrinking!)
  const chartContainerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(1120);

  useEffect(() => {
    const el = chartContainerRef.current;
    if (!el) return;
    const update = () => {
      const w = Math.floor(el.getBoundingClientRect().width);
      if (w > 200) setContainerWidth(w);
    };
    update();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  // Reset range, selection, and pins cleanly when artist, dataset, or roster scope changes
  const datasetKey = `${artistId}:${rounds.length}:${rounds[0]?.slug ?? ""}:${rounds[rounds.length - 1]?.slug ?? ""}`;
  const prevDatasetKeyRef = useRef(datasetKey);
  const prevRosterScopeRef = useRef<RosterScope>(rosterScope);
  const lastPresetIdRef = useRef<RangePresetId | null>(null);

  // Press Escape to unpin tooltip or cancel brush
  useEffect(() => {
    if (pinnedGlobalIdx === null && brushState === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPinnedGlobalIdx(null);
        setBrushState(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pinnedGlobalIdx, brushState]);

  const totalRounds = activeRounds.length;
  const safeStart = Math.max(
    0,
    Math.min(Math.max(0, totalRounds - 2), range.startIdx),
  );
  const safeEnd = Math.max(
    Math.min(totalRounds - 1, safeStart + 1),
    Math.min(totalRounds - 1, range.endIdx),
  );
  const isZoomed = safeStart > 0 || safeEnd < totalRounds - 1;

  // Notify parent when range changes
  useEffect(() => {
    onRangeChange?.({ startIdx: safeStart, endIdx: safeEnd, isZoomed });
  }, [safeStart, safeEnd, isZoomed, onRangeChange]);

  // Clear pin if it scrolls outside visible range
  useEffect(() => {
    if (
      pinnedGlobalIdx !== null &&
      (pinnedGlobalIdx < safeStart || pinnedGlobalIdx > safeEnd)
    ) {
      setPinnedGlobalIdx(null);
    }
  }, [pinnedGlobalIdx, safeStart, safeEnd]);

  const roundIdxBySlug = useMemo(
    () => new Map(activeRounds.map((r, i) => [r.slug, i])),
    [activeRounds],
  );

  // Dynamic season spans (ordered newest-first for the dropdown)
  const seasons = useMemo(() => {
    const map = new Map<
      string,
      { season: string; startIdx: number; endIdx: number; count: number }
    >();
    activeRounds.forEach((r, i) => {
      const prev = map.get(r.season);
      if (!prev) {
        map.set(r.season, {
          season: r.season,
          startIdx: i,
          endIdx: i,
          count: 1,
        });
      } else {
        prev.endIdx = i;
        prev.count += 1;
      }
    });
    return Array.from(map.values()).reverse();
  }, [activeRounds]);

  const activeSeasonName = useMemo(() => {
    const exact = seasons.find(
      (s) => s.startIdx === safeStart && s.endIdx === safeEnd,
    );
    return exact ? exact.season : "";
  }, [seasons, safeStart, safeEnd]);

  const presetRanges = useMemo(() => {
    const ids: RangePresetId[] = ["30d", "3m", "6m", "1y", "all"];
    return ids.map((id) => ({
      id,
      label:
        id === "30d"
          ? "30D"
          : id === "3m"
            ? "3M"
            : id === "6m"
              ? "6M"
              : id === "1y"
                ? "1Y"
                : "All",
      range: computePresetRange(activeRounds, id),
    }));
  }, [activeRounds]);

  const activePresetId = useMemo<RangePresetId | null>(() => {
    if (!isZoomed) return "all";
    for (const p of presetRanges) {
      if (
        p.id !== "all" &&
        p.range &&
        p.range.startIdx === safeStart &&
        p.range.endIdx === safeEnd
      ) {
        return p.id;
      }
    }
    return null;
  }, [isZoomed, presetRanges, safeStart, safeEnd]);

  useEffect(() => {
    if (prevDatasetKeyRef.current !== datasetKey) {
      prevDatasetKeyRef.current = datasetKey;
      prevRosterScopeRef.current = rosterScope;
      const nextRange = defaultRangeForRounds(activeRounds);
      setRange(nextRange);
      setSmoothing(activeRounds.length >= 25 ? 5 : 1);
      setHoveredGlobalIdx(null);
      setPinnedGlobalIdx(null);
      setBrushState(null);
      if (!controlledRosterScope) {
        setInternalRosterScope("full");
      }
      if (!controlledSelectedIds) {
        setInternalSelectedIds(
          defaultSelectedForMembers(members, artistId, singleMemberMode),
        );
      }
      return;
    }

    if (prevRosterScopeRef.current !== rosterScope) {
      prevRosterScopeRef.current = rosterScope;
      const preserved = lastPresetIdRef.current;
      const nextRange =
        (preserved ? computePresetRange(activeRounds, preserved) : null) ??
        defaultRangeForRounds(activeRounds);
      setRange(nextRange);
      setHoveredGlobalIdx(null);
      setPinnedGlobalIdx(null);
      setBrushState(null);
      return;
    }

    lastPresetIdRef.current = activePresetId;
  }, [
    datasetKey,
    rosterScope,
    activeRounds,
    activePresetId,
    members,
    artistId,
    singleMemberMode,
    controlledSelectedIds,
    controlledRosterScope,
  ]);

  const selectedMembers = useMemo(
    () =>
      singleMemberMode
        ? members.slice(0, 1)
        : members.filter((m) => selectedIds.includes(m.id)),
    [members, selectedIds, singleMemberMode],
  );

  const memberColorMap = useMemo(
    () => new Map(members.map((m) => [m.id, readableHexOnDark(m.hexColor)])),
    [members],
  );

  // Precompute full-career raw + rolling-average series per selected member
  // BEFORE slicing to [safeStart, safeEnd], so zoom edges have true trailing averages.
  const memberSeriesMap = useMemo(() => {
    const map = new Map<
      string,
      {
        allPoints: MemberPlotPoint[];
        byGlobalIdx: Map<number, MemberPlotPoint>;
        visiblePoints: MemberPlotPoint[];
      }
    >();

    for (const m of selectedMembers) {
      const chronological = m.history
        .map((h) => {
          const globalIdx = roundIdxBySlug.get(h.roundSlug);
          if (globalIdx === undefined) return null;
          const rawVal =
            scale === "rank"
              ? metric === "buyers"
                ? h.uniqueBuyersRank
                : h.rank
              : metric === "buyers"
                ? h.uniqueBuyersRelativeIndex
                : h.relativeIndex;
          return { globalIdx, rawVal, stat: h };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .sort((a, b) => a.globalIdx - b.globalIdx);

      const allPoints: MemberPlotPoint[] = [];
      const byGlobalIdx = new Map<number, MemberPlotPoint>();
      let runningSum = 0;

      for (let i = 0; i < chronological.length; i++) {
        const cur = chronological[i]!;
        runningSum += cur.rawVal;
        if (i >= smoothing) {
          runningSum -= chronological[i - smoothing]!.rawVal;
        }
        const winLen = Math.min(smoothing, i + 1);
        const plotVal = smoothing === 1 ? cur.rawVal : runningSum / winLen;
        const pt: MemberPlotPoint = {
          globalIdx: cur.globalIdx,
          rawVal: cur.rawVal,
          plotVal,
          stat: cur.stat,
        };
        allPoints.push(pt);
        byGlobalIdx.set(cur.globalIdx, pt);
      }

      const visiblePoints = allPoints.filter(
        (p) => p.globalIdx >= safeStart && p.globalIdx <= safeEnd,
      );
      map.set(m.id, { allPoints, byGlobalIdx, visiblePoints });
    }
    return map;
  }, [
    selectedMembers,
    roundIdxBySlug,
    metric,
    scale,
    smoothing,
    safeStart,
    safeEnd,
  ]);

  const visibleRounds = useMemo(
    () => activeRounds.slice(safeStart, safeEnd + 1),
    [activeRounds, safeStart, safeEnd],
  );

  // Y-axis scale bounds
  const { yMaxRank, yIndexMin, yIndexMax, yTicks } = useMemo(() => {
    if (scale === "rank") {
      let maxObserved = artistId === "artms" ? 5 : 4;
      for (const r of visibleRounds) {
        if (r.participatingMembers > maxObserved) {
          maxObserved = r.participatingMembers;
        }
      }
      for (const series of memberSeriesMap.values()) {
        for (const pt of series.visiblePoints) {
          if (pt.plotVal > maxObserved) maxObserved = Math.ceil(pt.plotVal);
        }
      }
      const cap =
        artistId === "artms"
          ? Math.max(5, maxObserved)
          : Math.min(24, Math.max(6, maxObserved));
      let ticks: number[];
      if (cap <= 6) {
        ticks = Array.from({ length: cap }, (_, i) => i + 1);
      } else if (cap <= 12) {
        ticks = [1, 4, 8, cap];
      } else if (cap <= 18) {
        ticks = [1, 6, 12, cap];
      } else {
        ticks = [1, 6, 12, 18, cap];
      }
      return { yMaxRank: cap, yIndexMin: 0, yIndexMax: 2, yTicks: ticks };
    }

    let lo = 0.75;
    let hi = 1.35;
    for (const series of memberSeriesMap.values()) {
      for (const pt of series.visiblePoints) {
        if (pt.plotVal < lo) lo = pt.plotVal;
        if (pt.plotVal > hi) hi = pt.plotVal;
      }
    }
    const minBound = Math.max(0, Math.floor((lo - 0.1) * 4) / 4);
    const maxBound = Math.max(1.5, Math.ceil((hi + 0.12) * 4) / 4);
    const span = maxBound - minBound;
    const step = span > 2.2 ? 0.5 : 0.25;
    const ticks: number[] = [];
    for (
      let v = Math.ceil(minBound / step) * step;
      v <= maxBound + 0.001;
      v += step
    ) {
      ticks.push(Number(v.toFixed(2)));
    }
    if (!ticks.some((t) => Math.abs(t - 1) < 0.01)) {
      ticks.push(1.0);
      ticks.sort((a, b) => a - b);
    }
    return {
      yMaxRank: 24,
      yIndexMin: minBound,
      yIndexMax: maxBound,
      yTicks: ticks,
    };
  }, [scale, artistId, visibleRounds, memberSeriesMap]);

  if (activeRounds.length < 2) {
    return null;
  }

  // Compute curated events falling inside the currently visible date window BEFORE layout
  // so the Events button shows exact in-range counts and never shifts chart padding when 0 are visible.
  const inRangeEventPositions: Array<TrendChartEvent & { pos: number }> = [];
  if (visibleRounds.length >= 2 && events.length > 0) {
    const visTimes = visibleRounds.map((r) => parseDateMs(r.startAt));
    const minT = visTimes[0]!;
    const maxT = visTimes[visTimes.length - 1]!;
    const vCount = visibleRounds.length;
    for (const ev of events) {
      const evMs = parseDateMs(ev.eventDate);
      if (evMs < minT - 2 * DAY_MS || evMs > maxT + 2 * DAY_MS) continue;
      let pos = 0;
      if (evMs <= minT) {
        pos = 0;
      } else if (evMs >= maxT) {
        pos = vCount - 1;
      } else {
        for (let i = 0; i < visTimes.length - 1; i++) {
          const t0 = visTimes[i]!;
          const t1 = visTimes[i + 1]!;
          if (evMs >= t0 && evMs <= t1) {
            const frac = t1 > t0 ? (evMs - t0) / (t1 - t0) : 0;
            pos = i + frac;
            break;
          }
        }
      }
      inRangeEventPositions.push({ ...ev, pos });
    }
    inRangeEventPositions.sort((a, b) =>
      a.eventDate.localeCompare(b.eventDate),
    );
  }
  const hasVisibleEventPins = showEvents && inRangeEventPositions.length > 0;

  // True 1:1 CSS pixel geometry
  const isCompact = containerWidth < 640;
  const showDirectLabels =
    !singleMemberMode && containerWidth >= 720 && selectedMembers.length > 0;
  const W = Math.max(320, containerWidth);
  const denseSeries = !singleMemberMode && selectedMembers.length > 12;
  const H = singleMemberMode
    ? isCompact
      ? 300
      : 350
    : isCompact
      ? 340
      : denseSeries
        ? Math.min(560, 420 + (selectedMembers.length - 12) * 12)
        : 420;
  const padL = 54;
  const padR = showDirectLabels ? 170 : 22;
  const padT = hasVisibleEventPins ? 40 : showDirectLabels ? 34 : 20;
  const padB = 52;
  const plotW = Math.max(120, W - padL - padR);
  const plotH = Math.max(120, H - padT - padB);

  const visCount = visibleRounds.length;
  const xForVisibleIdx = (visIdx: number) =>
    padL + (visCount > 1 ? (visIdx / (visCount - 1)) * plotW : plotW / 2);

  const visIdxFromPlotX = (localX: number) => {
    if (visCount <= 1) return 0;
    const clamped = Math.max(padL, Math.min(padL + plotW, localX));
    const ratio = (clamped - padL) / plotW;
    return Math.max(
      0,
      Math.min(visCount - 1, Math.round(ratio * (visCount - 1))),
    );
  };

  const yForValue = (val: number) => {
    if (scale === "rank") {
      const clamped = Math.max(1, Math.min(yMaxRank, val));
      return padT + ((clamped - 1) / Math.max(1, yMaxRank - 1)) * plotH;
    }
    const clamped = Math.max(yIndexMin, Math.min(yIndexMax, val));
    return (
      padT +
      ((yIndexMax - clamped) / Math.max(0.1, yIndexMax - yIndexMin)) * plotH
    );
  };

  // Season alternating bands across visibleRounds
  const seasonBands: Array<{
    season: string;
    x1: number;
    x2: number;
    idx: number;
  }> = [];
  for (let i = 0; i < visibleRounds.length; i++) {
    const s = visibleRounds[i]!.season;
    const last = seasonBands[seasonBands.length - 1];
    const halfStep = visCount > 1 ? plotW / (visCount - 1) / 2 : 0;
    const xLeft = i === 0 ? padL : xForVisibleIdx(i) - halfStep;
    const xRight =
      i === visCount - 1 ? padL + plotW : xForVisibleIdx(i) + halfStep;
    if (!last || last.season !== s) {
      seasonBands.push({
        season: s,
        x1: xLeft,
        x2: xRight,
        idx: seasonBands.length,
      });
    } else {
      last.x2 = xRight;
    }
  }

  // Project in-range event pins onto SVG X coordinates when Events overlay is enabled
  const visibleEventPins: Array<TrendChartEvent & { x: number }> =
    hasVisibleEventPins
      ? inRangeEventPositions.map((ev) => ({
          id: ev.id,
          eventDate: ev.eventDate,
          category: ev.category,
          title: ev.title,
          x: padL + (ev.pos / Math.max(1, visCount - 1)) * plotW,
        }))
      : [];

  // Non-overlapping direct end-of-line labels on right margin
  const directLabels: Array<{
    member: TrendChartMember;
    color: string;
    rawY: number;
    labelY: number;
    endX: number;
    valueText: string;
    tooltipText: string;
  }> = [];

  if (showDirectLabels) {
    for (const m of selectedMembers) {
      const series = memberSeriesMap.get(m.id);
      if (!series || series.visiblePoints.length === 0) continue;
      const lastPt = series.visiblePoints[series.visiblePoints.length - 1]!;
      const lastRound = activeRounds[lastPt.globalIdx];
      const y = yForValue(lastPt.plotVal);
      const x = xForVisibleIdx(lastPt.globalIdx - safeStart);
      const valueText =
        scale === "rank"
          ? smoothing === 1
            ? `#${lastPt.plotVal}`
            : `#${lastPt.plotVal.toFixed(1)}`
          : `${lastPt.plotVal.toFixed(2)}×`;
      const lastDateText = lastRound ? formatShortDate(lastRound.startAt) : "";
      const rosterCount = lastRound?.participatingMembers ?? fullRosterSize;
      const rawMetricLabel =
        metric === "buyers" ? "Unique Buyers" : "Total Mints";
      const rawPointText =
        scale === "rank"
          ? `#${lastPt.rawVal}/${rosterCount}`
          : `${lastPt.rawVal.toFixed(2)}×`;
      const tooltipText =
        smoothing > 1
          ? `${m.name}: ${valueText} (${smoothing}-round moving avg ${rawMetricLabel} ${scale === "rank" ? "rank" : "index"} as of ${lastDateText}; latest round ${rawPointText})`
          : `${m.name}: ${valueText} ${rawMetricLabel} ${scale === "rank" ? `rank (out of ${rosterCount})` : "index"} on ${lastDateText}`;
      directLabels.push({
        member: m,
        color: memberColorMap.get(m.id) ?? m.hexColor,
        rawY: y,
        labelY: y,
        endX: x,
        valueText,
        tooltipText,
      });
    }
    // Sort top-to-bottom and relax collisions (tighten gap slightly when showing 16–24 labels)
    directLabels.sort((a, b) => a.rawY - b.rawY);
    const minY = padT + 9;
    const maxY = padT + plotH - 4;
    const maxFittingGap =
      directLabels.length > 1
        ? Math.floor((maxY - minY) / (directLabels.length - 1))
        : 18;
    const minGap = Math.max(13, Math.min(18, maxFittingGap));
    for (let i = 1; i < directLabels.length; i++) {
      if (directLabels[i]!.labelY - directLabels[i - 1]!.labelY < minGap) {
        directLabels[i]!.labelY = directLabels[i - 1]!.labelY + minGap;
      }
    }
    if (
      directLabels.length > 0 &&
      directLabels[directLabels.length - 1]!.labelY > maxY
    ) {
      directLabels[directLabels.length - 1]!.labelY = maxY;
      for (let i = directLabels.length - 2; i >= 0; i--) {
        if (directLabels[i + 1]!.labelY - directLabels[i]!.labelY < minGap) {
          directLabels[i]!.labelY = directLabels[i + 1]!.labelY - minGap;
        }
      }
    }
    for (const lbl of directLabels) {
      lbl.labelY = Math.max(minY, Math.min(maxY, lbl.labelY));
    }
  }

  // X-axis tick indices spaced to avoid crowding
  const xTickIndices: number[] = [];
  const maxXLabels = Math.max(3, Math.floor(plotW / 115));
  if (visCount <= maxXLabels) {
    for (let i = 0; i < visCount; i++) xTickIndices.push(i);
  } else {
    const step = Math.ceil((visCount - 1) / (maxXLabels - 1));
    for (let i = 0; i < visCount; i += step) xTickIndices.push(i);
    const lastTick = xTickIndices[xTickIndices.length - 1]!;
    if (xForVisibleIdx(visCount - 1) - xForVisibleIdx(lastTick) >= 132) {
      xTickIndices.push(visCount - 1);
    } else if (xTickIndices.length > 1) {
      xTickIndices[xTickIndices.length - 1] = visCount - 1;
    }
  }

  // Active inspection round (pinned takes precedence over hover; suppressed during active brush)
  const activeGlobalIdx = brushState?.active
    ? null
    : pinnedGlobalIdx !== null
      ? pinnedGlobalIdx
      : hoveredGlobalIdx;
  const activeRound =
    activeGlobalIdx !== null ? (activeRounds[activeGlobalIdx] ?? null) : null;
  const activeVisIdx =
    activeGlobalIdx !== null &&
    activeGlobalIdx >= safeStart &&
    activeGlobalIdx <= safeEnd
      ? activeGlobalIdx - safeStart
      : null;

  const activeEntries =
    activeGlobalIdx !== null && activeRound !== null
      ? selectedMembers
          .map((m) => {
            const pt = memberSeriesMap
              .get(m.id)
              ?.byGlobalIdx.get(activeGlobalIdx);
            if (!pt) return null;
            return {
              member: m,
              color: memberColorMap.get(m.id) ?? m.hexColor,
              pt,
            };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null)
          .sort((a, b) =>
            scale === "rank"
              ? a.pt.rawVal - b.pt.rawVal
              : b.pt.rawVal - a.pt.rawVal,
          )
      : [];

  // Nearby curated events for the active hovered/pinned round
  const activeNearbyEvents = activeRound
    ? correlateEventsForMemberRound(
        activeRound.startAt,
        artistId,
        activeEntries.map((e) => e.member.id),
        events.map((e) => ({
          ...e,
          artistId,
          summary: "",
          members: e.memberIds ?? [],
        })),
      ).map((m) => m.event)
    : [];

  // Show dots directly on curves only when zoomed in enough that dots won't blob together
  const showPointMarkers =
    visCount <= 42 && (smoothing === 1 || visCount <= 22);

  // Main chart pointer handlers (hover + click-to-pin + click-and-drag brush zoom)
  const handlePlotPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;
    if (
      localX < padL - 8 ||
      localX > padL + plotW + 8 ||
      localY < padT - 8 ||
      localY > padT + plotH + 12
    ) {
      return;
    }
    const visIdx = visIdxFromPlotX(localX);
    e.currentTarget.setPointerCapture(e.pointerId);
    setBrushState({
      anchorVisIdx: visIdx,
      currentVisIdx: visIdx,
      anchorClientX: e.clientX,
      active: false,
    });
  };

  const handlePlotPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;
    setPointerY(localY);

    if (brushState) {
      const visIdx = visIdxFromPlotX(localX);
      const movedEnough =
        brushState.active ||
        Math.abs(e.clientX - brushState.anchorClientX) >= 7;
      setBrushState((prev) =>
        prev ? { ...prev, currentVisIdx: visIdx, active: movedEnough } : null,
      );
      return;
    }

    if (
      localX >= padL - 10 &&
      localX <= padL + plotW + 10 &&
      localY >= padT - 10 &&
      localY <= padT + plotH + 10
    ) {
      const visIdx = visIdxFromPlotX(localX);
      setHoveredGlobalIdx(safeStart + visIdx);
    } else {
      setHoveredGlobalIdx(null);
    }
  };

  const handlePlotPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!brushState) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (brushState.active) {
      const lo = Math.min(brushState.anchorVisIdx, brushState.currentVisIdx);
      const hi = Math.max(brushState.anchorVisIdx, brushState.currentVisIdx);
      if (hi - lo >= 1) {
        setRange({ startIdx: safeStart + lo, endIdx: safeStart + hi });
        setPinnedGlobalIdx(null);
      }
    } else {
      const clickedGlobal = safeStart + brushState.anchorVisIdx;
      setPinnedGlobalIdx((prev) =>
        prev === clickedGlobal ? null : clickedGlobal,
      );
    }
    setBrushState(null);
  };

  // Overview Scrubber geometry & pointer handlers
  const showScrubber = totalRounds >= 12;
  const scrubH = 44;
  const scrubPadL = padL;
  const scrubPadR = padR;
  const scrubW = Math.max(120, W - scrubPadL - scrubPadR);
  const xForGlobalScrub = (gIdx: number) =>
    scrubPadL +
    (totalRounds > 1 ? (gIdx / (totalRounds - 1)) * scrubW : scrubW / 2);

  const handleScrubPointerDown = (
    e: ReactPointerEvent<SVGElement>,
    kind: "move" | "left" | "right" | "track",
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const svg =
      e.currentTarget instanceof SVGSVGElement
        ? e.currentTarget
        : e.currentTarget.ownerSVGElement;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const localX = e.clientX - rect.left;

    if (kind === "track") {
      const ratio = Math.max(0, Math.min(1, (localX - scrubPadL) / scrubW));
      const targetIdx = Math.round(ratio * (totalRounds - 1));
      const span = safeEnd - safeStart;
      let nextStart = Math.round(targetIdx - span / 2);
      nextStart = Math.max(0, Math.min(totalRounds - 1 - span, nextStart));
      setRange({ startIdx: nextStart, endIdx: nextStart + span });
      setPinnedGlobalIdx(null);
      return;
    }

    svg.setPointerCapture(e.pointerId);
    setScrubberDrag({
      kind,
      originClientX: e.clientX,
      originStart: safeStart,
      originEnd: safeEnd,
    });
  };

  const handleScrubPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!scrubberDrag) return;
    const dx = e.clientX - scrubberDrag.originClientX;
    const deltaIdx = Math.round((dx / scrubW) * (totalRounds - 1));
    if (scrubberDrag.kind === "move") {
      const span = scrubberDrag.originEnd - scrubberDrag.originStart;
      const nextStart = Math.max(
        0,
        Math.min(totalRounds - 1 - span, scrubberDrag.originStart + deltaIdx),
      );
      setRange({ startIdx: nextStart, endIdx: nextStart + span });
    } else if (scrubberDrag.kind === "left") {
      const nextStart = Math.max(
        0,
        Math.min(
          scrubberDrag.originEnd - 1,
          scrubberDrag.originStart + deltaIdx,
        ),
      );
      setRange({ startIdx: nextStart, endIdx: scrubberDrag.originEnd });
    } else if (scrubberDrag.kind === "right") {
      const nextEnd = Math.max(
        scrubberDrag.originStart + 1,
        Math.min(totalRounds - 1, scrubberDrag.originEnd + deltaIdx),
      );
      setRange({ startIdx: scrubberDrag.originStart, endIdx: nextEnd });
    }
  };

  const handleScrubPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!scrubberDrag) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setScrubberDrag(null);
  };

  // Member toggle helpers (no cap — allow plotting all members up to full OT24 roster)
  const toggleMember = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const soloMember = (id: string) => {
    setSelectedIds([id]);
  };

  const applyMemberPreset = (
    preset: "top3" | "top5" | "top8" | "all" | "clear",
  ) => {
    if (preset === "clear") {
      setSelectedIds([]);
      return;
    }
    if (preset === "all") {
      setSelectedIds(members.map((m) => m.id));
      return;
    }
    const sorted = [...members].sort((a, b) =>
      metric === "buyers"
        ? (b.avgBuyersRelativeIndex ?? 0) - (a.avgBuyersRelativeIndex ?? 0)
        : (b.avgRelativeIndex ?? 0) - (a.avgRelativeIndex ?? 0),
    );
    const count = preset === "top3" ? 3 : preset === "top8" ? 8 : 5;
    setSelectedIds(sorted.slice(0, count).map((m) => m.id));
  };

  // Floating tooltip geometry
  const tooltipW = smoothing > 1 ? 408 : 368;
  const canFloatTooltip = containerWidth >= 640 && activeVisIdx !== null;
  const crosshairX = activeVisIdx !== null ? xForVisibleIdx(activeVisIdx) : 0;
  const tooltipLeft =
    crosshairX + 18 + tooltipW <= W - 8
      ? crosshairX + 18
      : Math.max(8, crosshairX - 18 - tooltipW);
  const estTooltipH = Math.min(
    360,
    122 +
      Math.min(activeEntries.length, 8) * 28 +
      (activeNearbyEvents.length > 0 ? 36 : 0),
  );
  const tooltipTop = Math.max(
    8,
    Math.min(Math.max(8, H - estTooltipH - 8), pointerY - estTooltipH * 0.35),
  );

  // Brush band coordinates
  const brushLoIdx = brushState
    ? Math.min(brushState.anchorVisIdx, brushState.currentVisIdx)
    : 0;
  const brushHiIdx = brushState
    ? Math.max(brushState.anchorVisIdx, brushState.currentVisIdx)
    : 0;
  const brushX1 = xForVisibleIdx(brushLoIdx);
  const brushX2 = xForVisibleIdx(brushHiIdx);
  const brushSpanCount = brushHiIdx - brushLoIdx + 1;

  const startRoundDate = visibleRounds[0]?.startAt.slice(0, 10) ?? "";
  const endRoundDate =
    visibleRounds[visibleRounds.length - 1]?.startAt.slice(0, 10) ?? "";
  const endRoundShortDate = endRoundDate ? formatShortDate(endRoundDate) : "";

  const directLabelHeaderMetric =
    scale === "rank"
      ? smoothing > 1
        ? `${smoothing}R AVG`
        : "RANK"
      : smoothing > 1
        ? `${smoothing}R IDX`
        : "INDEX";

  const inspectionIndex =
    activeVisIdx === null ? safeStart : safeStart + activeVisIdx;
  const inspected = activeRounds[inspectionIndex]!;
  const inspectLabel =
    inspected.title +
    " · " +
    inspected.startAt.slice(0, 10) +
    " · " +
    selectedMembers
      .map((m) => {
        const point = memberSeriesMap
          .get(m.id)
          ?.byGlobalIdx.get(inspectionIndex);
        return m.name + " " + (point ? String(point.rawVal) : "no data");
      })
      .join(", ");
  const chartTitle =
    scale === "rank"
      ? metric === "buyers"
        ? `Unique Buyers Rank (#1 – #${yMaxRank})`
        : `Total Mints Rank (#1 – #${yMaxRank})`
      : metric === "buyers"
        ? "Unique Buyers Relative Index (1.00× = Avg)"
        : "Total Mints Relative Index (1.00× = Avg)";

  return (
    <section className="rounded-lg border border-zinc-800/90 bg-[#121215]">
      {/* Header Row: Title + Metric / Scale / Smoothing Controls */}
      <div className="flex flex-col gap-3 border-b border-zinc-800/90 px-4 py-4 sm:px-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-white">{chartTitle}</h2>
            {smoothing > 1 && (
              <span className="rounded bg-sky-500/15 px-2 py-0.5 font-mono text-xs font-medium text-sky-300">
                {smoothing}-Round Moving Avg
              </span>
            )}
            {hasPartialRounds && rosterScope === "full" && (
              <span
                className="rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-xs font-medium text-emerald-300"
                title={`Filtered to full ${fullRosterSize}-member drops (${fullRosterCount} rounds) so ranks #1–#${fullRosterSize} are directly comparable`}
              >
                {fullRosterTag} Only
              </span>
            )}
            {hasPartialRounds && rosterScope === "all" && scale === "rank" && (
              <span
                className="rounded bg-amber-500/15 px-2 py-0.5 font-mono text-xs font-medium text-amber-300"
                title={`Includes partial-roster sub-unit drops (fewer than ${fullRosterSize} members) whose raw ranks cannot be directly compared to full-group rounds`}
              >
                Incl. Sub-Units
              </span>
            )}
          </div>
          <p
            className={`text-xs ${
              hasPartialRounds && rosterScope === "all" && scale === "rank"
                ? "text-amber-200/85"
                : "text-zinc-400"
            }`}
          >
            {scale === "rank"
              ? hasPartialRounds && rosterScope === "all"
                ? `Includes partial-roster / sub-unit drops (2–${fullRosterSize} members) — raw ranks aren't comparable across roster sizes. Switch to ${fullRosterTag} Only or Rel. Index for fair averages.`
                : hasPartialRounds
                  ? `Full-roster (${fullRosterTag}) drops only — #1 at top. Tap a point for details or drag to zoom.`
                  : "Higher is better (#1 at top). Tap a point for details or drag to zoom."
              : `1.00× equals the round average across participating members${hasPartialRounds && rosterScope === "full" ? ` (${fullRosterTag} drops only)` : ""}. Tap for details or drag to zoom.`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Metric Switch: Buyers vs Mints */}
          <div
            className="inline-flex rounded-md border border-zinc-800 bg-[#0c0c0e] p-0.5 text-xs"
            role="group"
            aria-label="Chart metric"
          >
            <button
              type="button"
              aria-pressed={metric === "buyers"}
              onClick={() => setMetric("buyers")}
              className={`rounded-[4px] px-2.5 py-1.5 font-medium transition-colors ${
                metric === "buyers"
                  ? "bg-zinc-200 text-zinc-950"
                  : "text-zinc-300 hover:text-white"
              }`}
            >
              Unique Buyers
            </button>
            <button
              type="button"
              aria-pressed={metric === "mints"}
              onClick={() => setMetric("mints")}
              className={`rounded-[4px] px-2.5 py-1.5 font-medium transition-colors ${
                metric === "mints"
                  ? "bg-zinc-200 text-zinc-950"
                  : "text-zinc-300 hover:text-white"
              }`}
            >
              Total Mints
            </button>
          </div>

          {/* Scale Switch: Rank vs Relative Index */}
          <div
            className="inline-flex rounded-md border border-zinc-800 bg-[#0c0c0e] p-0.5 text-xs"
            role="group"
            aria-label="Chart scale"
          >
            <button
              type="button"
              aria-pressed={scale === "rank"}
              onClick={() => setScale("rank")}
              className={`rounded-[4px] px-2.5 py-1.5 font-medium transition-colors ${
                scale === "rank"
                  ? "bg-zinc-200 text-zinc-950"
                  : "text-zinc-300 hover:text-white"
              }`}
            >
              Rank
            </button>
            <button
              type="button"
              aria-pressed={scale === "index"}
              onClick={() => setScale("index")}
              className={`rounded-[4px] px-2.5 py-1.5 font-medium transition-colors ${
                scale === "index"
                  ? "bg-zinc-200 text-zinc-950"
                  : "text-zinc-300 hover:text-white"
              }`}
            >
              Rel. Index
            </button>
          </div>

          {/* Smoothing Switch */}
          <div
            className="inline-flex items-center rounded-md border border-zinc-800 bg-[#0c0c0e] p-0.5 text-xs"
            role="group"
            aria-label="Curve smoothing"
            title="Smooth out single-drop variance with a trailing moving average"
          >
            {(
              [
                [1, "Raw"],
                [5, "5R Avg"],
                [10, "10R Avg"],
              ] as const
            ).map(([win, label]) => (
              <button
                key={win}
                type="button"
                aria-pressed={smoothing === win}
                onClick={() => setSmoothing(win)}
                className={`rounded-[4px] px-2.5 py-1.5 font-medium transition-colors ${
                  smoothing === win
                    ? "bg-zinc-200 text-zinc-950"
                    : "text-zinc-300 hover:text-white"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Events Toggle */}
          {events.length > 0 && (
            <button
              type="button"
              aria-pressed={showEvents}
              onClick={() => setShowEvents((v) => !v)}
              title={
                inRangeEventPositions.length > 0
                  ? `Toggle ${inRangeEventPositions.length} real-world milestone markers in the current date window (${events.length} total)`
                  : `No curated milestones fall inside this zoomed date window (${events.length} total across All time)`
              }
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                showEvents
                  ? "border-amber-500/50 bg-amber-500/15 text-amber-200"
                  : inRangeEventPositions.length === 0
                    ? "border-zinc-800/80 bg-[#0c0c0e] text-zinc-500 hover:border-zinc-700 hover:text-zinc-300"
                    : "border-zinc-800 bg-[#0c0c0e] text-zinc-300 hover:border-zinc-700 hover:text-white"
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              {isZoomed
                ? `Events (${inRangeEventPositions.length}/${events.length})`
                : `Events (${events.length})`}
            </button>
          )}
        </div>
      </div>

      {/* Time Range Bar: Quick Pre-Selectors + Season Picker + Active Span */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/70 bg-[#0f0f12] px-4 py-2.5 sm:px-5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1.5 text-xs text-zinc-400 mr-0.5">
            <Calendar className="h-3.5 w-3.5 text-zinc-400" />
            <span className="hidden sm:inline">Range:</span>
          </div>

          <div
            className="inline-flex rounded-md border border-zinc-800 bg-[#0c0c0e] p-0.5 text-xs"
            role="group"
            aria-label="Time range presets"
          >
            {presetRanges.map((p) => {
              const disabled = !p.range;
              const active = activePresetId === p.id;
              return (
                <button
                  key={p.id}
                  aria-pressed={active}
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    if (p.range) {
                      setRange(p.range);
                      setPinnedGlobalIdx(null);
                    }
                  }}
                  className={`rounded-[4px] px-2.5 py-1 font-mono font-medium transition-colors ${
                    active
                      ? "bg-sky-500/25 text-sky-200 ring-1 ring-inset ring-sky-400/50"
                      : disabled
                        ? "text-zinc-600 cursor-not-allowed"
                        : "text-zinc-300 hover:bg-zinc-800/70 hover:text-white"
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          {/* Season Quick Selector */}
          {seasons.length > 1 && (
            <label className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-[#0c0c0e] px-2.5 py-1 text-xs text-zinc-300">
              <span className="text-zinc-400">Season</span>
              <select
                value={activeSeasonName}
                onChange={(e) => {
                  const chosen = seasons.find(
                    (s) => s.season === e.target.value,
                  );
                  if (chosen) {
                    const start = Math.max(
                      0,
                      chosen.startIdx === chosen.endIdx
                        ? chosen.startIdx - 1
                        : chosen.startIdx,
                    );
                    setRange({ startIdx: start, endIdx: chosen.endIdx });
                    setPinnedGlobalIdx(null);
                  } else {
                    setRange({ startIdx: 0, endIdx: totalRounds - 1 });
                    setPinnedGlobalIdx(null);
                  }
                }}
                aria-label="Zoom chart to a specific season"
                className="bg-transparent font-mono text-xs font-medium text-white focus:outline-none cursor-pointer"
              >
                <option value="" className="bg-[#0c0c0e] text-zinc-200">
                  {activeSeasonName ? "All Seasons" : "Custom / All"}
                </option>
                {seasons.map((s) => (
                  <option
                    key={s.season}
                    value={s.season}
                    className="bg-[#0c0c0e] text-zinc-100"
                  >
                    {s.season} ({s.count} rounds)
                  </option>
                ))}
              </select>
            </label>
          )}

          {/* Full-Roster vs All Drops Switch */}
          {hasPartialRounds && (
            <div
              className="inline-flex rounded-md border border-zinc-800 bg-[#0c0c0e] p-0.5 text-xs"
              role="group"
              aria-label="Roster scope filter"
              title={`Filter to full ${fullRosterSize}-member drops (${fullRosterCount} rounds) for apples-to-apples #1–#${fullRosterSize} ranks, or include partial-roster sub-unit drops (${rounds.length} total rounds)`}
            >
              <button
                type="button"
                aria-pressed={rosterScope === "full"}
                onClick={() => setRosterScope("full")}
                className={`rounded-[4px] px-2.5 py-1 font-medium transition-colors ${
                  rosterScope === "full"
                    ? "bg-emerald-500/20 text-emerald-200 ring-1 ring-inset ring-emerald-400/40"
                    : "text-zinc-300 hover:bg-zinc-800/70 hover:text-white"
                }`}
              >
                {fullRosterTag} Only
              </button>
              <button
                type="button"
                aria-pressed={rosterScope === "all"}
                onClick={() => setRosterScope("all")}
                className={`rounded-[4px] px-2.5 py-1 font-medium transition-colors ${
                  rosterScope === "all"
                    ? "bg-amber-500/20 text-amber-200 ring-1 ring-inset ring-amber-400/40"
                    : "text-zinc-300 hover:bg-zinc-800/70 hover:text-white"
                }`}
              >
                All Drops
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums">
          <span className="text-zinc-300">
            {startRoundDate} → {endRoundDate}
            <span className="ml-2 text-zinc-400">
              ({visibleRounds.length} of {totalRounds} rounds)
            </span>
          </span>

          {isZoomed && (
            <button
              type="button"
              onClick={() => {
                setRange({ startIdx: 0, endIdx: totalRounds - 1 });
                setPinnedGlobalIdx(null);
              }}
              className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-800/80 px-2.5 py-1 font-sans text-xs font-medium text-zinc-100 hover:bg-zinc-700 transition-colors"
            >
              <RotateCcw className="h-3 w-3" />
              Reset Zoom
            </button>
          )}
        </div>
      </div>

      {/* Member Selection Bar (hidden in single-member detail mode) */}
      {!singleMemberMode && (
        <div className="space-y-2.5 border-b border-zinc-800/70 px-4 py-3.5 sm:px-5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-zinc-400 mr-1">
                <SlidersHorizontal className="h-3.5 w-3.5" />
                Members ({selectedMembers.length}/{members.length}):
              </span>
              {artistId !== "artms" && (
                <>
                  <button
                    type="button"
                    onClick={() => applyMemberPreset("top3")}
                    className="rounded border border-zinc-700/80 bg-[#0c0c0e] px-2.5 py-0.5 font-medium text-zinc-200 hover:border-zinc-500 hover:text-white transition-colors"
                  >
                    Top 3
                  </button>
                  <button
                    type="button"
                    onClick={() => applyMemberPreset("top5")}
                    className="rounded border border-zinc-700/80 bg-[#0c0c0e] px-2.5 py-0.5 font-medium text-zinc-200 hover:border-zinc-500 hover:text-white transition-colors"
                  >
                    Top 5
                  </button>
                  <button
                    type="button"
                    onClick={() => applyMemberPreset("top8")}
                    className="rounded border border-zinc-700/80 bg-[#0c0c0e] px-2.5 py-0.5 font-medium text-zinc-200 hover:border-zinc-500 hover:text-white transition-colors"
                  >
                    Top 8
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => applyMemberPreset("all")}
                className={`rounded border px-2.5 py-0.5 font-medium transition-colors ${
                  selectedMembers.length === members.length &&
                  members.length > 0
                    ? "border-sky-400/60 bg-sky-500/20 text-sky-200"
                    : "border-zinc-700/80 bg-[#0c0c0e] text-zinc-200 hover:border-zinc-500 hover:text-white"
                }`}
              >
                All {members.length}
              </button>
              <button
                type="button"
                onClick={() => applyMemberPreset("clear")}
                className="rounded border border-zinc-800 bg-[#0c0c0e] px-2.5 py-0.5 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200 transition-colors"
              >
                Clear
              </button>
            </div>
            <span className="text-[11px] text-zinc-400 hidden sm:inline">
              Click to toggle · Double-click to solo · Hover chip to highlight
            </span>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {members.map((m) => {
              const active = selectedIds.includes(m.id);
              const color = memberColorMap.get(m.id) ?? m.hexColor;
              const isFocused = focusedMemberId === m.id;
              return (
                <button
                  key={m.id}
                  aria-pressed={active}
                  type="button"
                  onClick={() => toggleMember(m.id)}
                  onDoubleClick={() => soloMember(m.id)}
                  onMouseEnter={() => {
                    if (active) setFocusedMemberId(m.id);
                  }}
                  onMouseLeave={() => setFocusedMemberId(null)}
                  style={
                    active
                      ? {
                          borderColor: isFocused ? color : `${color}99`,
                          backgroundColor: `${color}1f`,
                        }
                      : undefined
                  }
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                    active
                      ? "text-white"
                      : "border-zinc-800 bg-[#0d0d10] text-zinc-300 hover:border-zinc-600 hover:text-white"
                  }`}
                >
                  <span
                    className="h-2.5 w-2.5 rounded-[2px] shrink-0"
                    style={{ backgroundColor: color }}
                  />
                  <span>{m.name}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Main Chart Viewport (Full-Width 1:1 CSS Pixel SVG + Floating Cursor Tooltip) */}
      <div className="px-3 pt-3 pb-4 sm:px-5 sm:pt-4">
        <div ref={chartContainerRef} className="relative w-full">
          {selectedMembers.length === 0 ? (
            <div className="flex h-[320px] flex-col items-center justify-center rounded-md border border-dashed border-zinc-800 bg-[#0d0d10] text-center px-4">
              <p className="text-sm font-medium text-zinc-200">
                No members selected
              </p>
              <p className="mt-1 text-xs text-zinc-400">
                Select one or more members above (or choose a preset like Top 5)
                to plot their trajectory.
              </p>
            </div>
          ) : (
            <svg
              width={W}
              height={H}
              viewBox={`0 0 ${W} ${H}`}
              className="block w-full select-none touch-pan-y cursor-crosshair"
              tabIndex={0}
              role="slider"
              aria-label={chartTitle + " by release"}
              aria-valuemin={safeStart + 1}
              aria-valuemax={safeEnd + 1}
              aria-valuenow={inspectionIndex + 1}
              aria-valuetext={inspectLabel}
              onFocus={(e) => {
                if (e.currentTarget.matches(":focus-visible"))
                  setPinnedGlobalIdx(inspectionIndex);
              }}
              onKeyDown={(e) => {
                const delta = (
                  {
                    ArrowLeft: -1,
                    ArrowDown: -1,
                    ArrowRight: 1,
                    ArrowUp: 1,
                    PageDown: -5,
                    PageUp: 5,
                    Home: safeStart - inspectionIndex,
                    End: safeEnd - inspectionIndex,
                  } as Record<string, number>
                )[e.key];
                if (typeof delta !== "number") return;
                e.preventDefault();
                setPinnedGlobalIdx(
                  Math.min(
                    safeEnd,
                    Math.max(safeStart, inspectionIndex + delta),
                  ),
                );
              }}
              onPointerDown={handlePlotPointerDown}
              onPointerMove={handlePlotPointerMove}
              onPointerUp={handlePlotPointerUp}
              onPointerCancel={() => setBrushState(null)}
              onPointerLeave={() => {
                if (!brushState) setHoveredGlobalIdx(null);
              }}
              onDoubleClick={() => {
                setRange({ startIdx: 0, endIdx: totalRounds - 1 });
                setPinnedGlobalIdx(null);
              }}
            >
              {/* Subtle alternating season backdrop bands */}
              {seasonBands.map((band) => (
                <g key={`${band.season}-${band.idx}`}>
                  {band.idx % 2 === 1 && (
                    <rect
                      x={band.x1}
                      y={padT}
                      width={Math.max(0, band.x2 - band.x1)}
                      height={plotH}
                      fill="#ffffff"
                      fillOpacity={0.02}
                    />
                  )}
                  {band.idx > 0 && (
                    <line
                      x1={band.x1}
                      x2={band.x1}
                      y1={padT}
                      y2={padT + plotH}
                      stroke="#27272a"
                      strokeWidth={1}
                    />
                  )}
                  {band.x2 - band.x1 >= 72 && (
                    <text
                      x={band.x1 + 8}
                      y={padT + 14}
                      fill="#71717a"
                      fontSize={11}
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                    >
                      {band.season}
                    </text>
                  )}
                </g>
              ))}

              {/* Horizontal Gridlines & Crisp 12px Y-Axis Labels */}
              {yTicks.map((tick) => {
                const y = yForValue(tick);
                const isAvgLine =
                  scale === "index" && Math.abs(tick - 1.0) < 0.01;
                return (
                  <g key={tick}>
                    <line
                      x1={padL}
                      x2={padL + plotW}
                      y1={y}
                      y2={y}
                      stroke={isAvgLine ? "#71717a" : "#27272a"}
                      strokeDasharray={isAvgLine ? "5 4" : undefined}
                      strokeWidth={isAvgLine ? 1.25 : 1}
                    />
                    <text
                      x={padL - 10}
                      y={y + 4}
                      textAnchor="end"
                      fill={isAvgLine ? "#f4f4f5" : "#d4d4d8"}
                      fontSize={12}
                      fontWeight={
                        isAvgLine || (scale === "rank" && tick === 1)
                          ? 600
                          : 400
                      }
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                    >
                      {scale === "rank" ? `#${tick}` : `${tick.toFixed(2)}×`}
                    </text>
                  </g>
                );
              })}

              {/* Plot Frame Baseline */}
              <line
                x1={padL}
                x2={padL + plotW}
                y1={padT + plotH}
                y2={padT + plotH}
                stroke="#3f3f46"
                strokeWidth={1}
              />

              {/* Curated Event Hairlines (when Events toggled On) */}
              {visibleEventPins.map((pin) => {
                const isHighlighted = hoveredEventId === pin.id;
                return (
                  <g
                    key={pin.id}
                    onMouseEnter={() => setHoveredEventId(pin.id)}
                    onMouseLeave={() => setHoveredEventId(null)}
                  >
                    <line
                      x1={pin.x}
                      x2={pin.x}
                      y1={padT - 6}
                      y2={padT + plotH}
                      stroke="#f59e0b"
                      strokeOpacity={isHighlighted ? 0.9 : 0.42}
                      strokeDasharray={isHighlighted ? undefined : "3 4"}
                      strokeWidth={isHighlighted ? 1.75 : 1}
                    />
                    <polygon
                      points={
                        isHighlighted
                          ? `${pin.x},${padT - 15} ${pin.x + 5.5},${padT - 8.5} ${pin.x},${padT - 2} ${pin.x - 5.5},${padT - 8.5}`
                          : `${pin.x},${padT - 13} ${pin.x + 4.5},${padT - 8.5} ${pin.x},${padT - 4} ${pin.x - 4.5},${padT - 8.5}`
                      }
                      fill={isHighlighted ? "#fbbf24" : "#f59e0b"}
                    >
                      <title>{`${pin.eventDate}: ${pin.title}`}</title>
                    </polygon>
                  </g>
                );
              })}

              {/* Active Drag-Zoom Selection Band */}
              {brushState?.active && (
                <g>
                  <rect
                    x={Math.min(brushX1, brushX2)}
                    y={padT}
                    width={Math.max(4, Math.abs(brushX2 - brushX1))}
                    height={plotH}
                    fill="#38bdf8"
                    fillOpacity={0.14}
                  />
                  <line
                    x1={brushX1}
                    x2={brushX1}
                    y1={padT}
                    y2={padT + plotH}
                    stroke="#38bdf8"
                    strokeWidth={1.5}
                  />
                  <line
                    x1={brushX2}
                    x2={brushX2}
                    y1={padT}
                    y2={padT + plotH}
                    stroke="#38bdf8"
                    strokeWidth={1.5}
                  />
                </g>
              )}

              {/* Active Hover / Pinned Crosshair */}
              {activeVisIdx !== null && (
                <line
                  x1={crosshairX}
                  x2={crosshairX}
                  y1={padT}
                  y2={padT + plotH}
                  stroke={pinnedGlobalIdx !== null ? "#38bdf8" : "#e4e4e7"}
                  strokeOpacity={pinnedGlobalIdx !== null ? 0.8 : 0.45}
                  strokeWidth={pinnedGlobalIdx !== null ? 1.5 : 1}
                  strokeDasharray={pinnedGlobalIdx !== null ? undefined : "3 3"}
                />
              )}

              {/* Member Trajectory Curves (paint focused member last so it sits on top) */}
              {(focusedMemberId
                ? [
                    ...selectedMembers.filter((m) => m.id !== focusedMemberId),
                    ...selectedMembers.filter((m) => m.id === focusedMemberId),
                  ]
                : selectedMembers
              ).map((m) => {
                const series = memberSeriesMap.get(m.id);
                if (!series || series.visiblePoints.length === 0) return null;
                const color = memberColorMap.get(m.id) ?? m.hexColor;
                const isFocused = focusedMemberId === m.id;
                const isDimmed =
                  focusedMemberId !== null && focusedMemberId !== m.id;

                const d = series.visiblePoints
                  .map((p, i) => {
                    const x = xForVisibleIdx(p.globalIdx - safeStart);
                    const y = yForValue(p.plotVal);
                    return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
                  })
                  .join(" ");

                const strokeWidth = isFocused
                  ? 3.2
                  : selectedMembers.length === 1
                    ? 2.6
                    : denseSeries
                      ? 1.55
                      : visCount > 90 && smoothing === 1
                        ? 1.65
                        : 2.2;

                const strokeOpacity = isDimmed
                  ? 0.12
                  : isFocused
                    ? 1
                    : denseSeries
                      ? 0.8
                      : selectedMembers.length > 4 &&
                          visCount > 80 &&
                          smoothing === 1
                        ? 0.86
                        : 0.96;

                return (
                  <g key={m.id}>
                    <path
                      d={d}
                      fill="none"
                      stroke={color}
                      strokeWidth={strokeWidth}
                      strokeOpacity={strokeOpacity}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />

                    {/* Subtle per-point dots ONLY when zoomed in enough for clean spacing */}
                    {showPointMarkers &&
                      series.visiblePoints.map((p) => {
                        const x = xForVisibleIdx(p.globalIdx - safeStart);
                        const y = yForValue(p.plotVal);
                        const isAnom = smoothing === 1 && p.stat.isAnomaly;
                        return (
                          <circle
                            key={p.globalIdx}
                            cx={x}
                            cy={y}
                            r={isAnom ? 4.2 : 2.8}
                            fill={color}
                            fillOpacity={isDimmed ? 0.18 : 1}
                            stroke={isAnom ? "#ffffff" : "#121215"}
                            strokeOpacity={isDimmed ? 0.18 : 1}
                            strokeWidth={isAnom ? 1.5 : 1.2}
                          />
                        );
                      })}
                  </g>
                );
              })}

              {/* Highlighted Dots at the Hovered / Pinned Round */}
              {activeVisIdx !== null &&
                activeEntries.map(({ member, color, pt }) => {
                  const y = yForValue(pt.plotVal);
                  const isFocused = focusedMemberId === member.id;
                  const isDimmed =
                    focusedMemberId !== null && focusedMemberId !== member.id;
                  const dotR = isFocused ? 4.8 : denseSeries ? 3.2 : 4.5;
                  const haloR = isFocused ? 7.5 : denseSeries ? 5.2 : 7;
                  return (
                    <g key={`active-${member.id}`} opacity={isDimmed ? 0.2 : 1}>
                      <circle
                        cx={crosshairX}
                        cy={y}
                        r={haloR}
                        fill={color}
                        fillOpacity={0.22}
                      />
                      <circle
                        cx={crosshairX}
                        cy={y}
                        r={dotR}
                        fill={color}
                        stroke="#ffffff"
                        strokeWidth={denseSeries && !isFocused ? 1.3 : 1.8}
                      />
                    </g>
                  );
                })}

              {/* Direct End-of-Line Member Labels (Right Margin) */}
              {showDirectLabels && directLabels.length > 0 && (
                <g>
                  <title>
                    {`End-of-chart values as of ${endRoundShortDate || endRoundDate} (${
                      smoothing > 1
                        ? `${smoothing}-round trailing moving average`
                        : "single-round"
                    } ${metric === "buyers" ? "Unique Buyers" : "Total Mints"} ${
                      scale === "rank" ? "rank" : "relative index"
                    }${
                      hasPartialRounds
                        ? rosterScope === "full"
                          ? `, ${fullRosterTag} drops only`
                          : ", all drops incl. sub-units"
                        : ""
                    }). Hover a name to isolate their line.`}
                  </title>
                  <text
                    x={padL + plotW + 10}
                    y={padT - 10}
                    fill="#a1a1aa"
                    fontSize={10}
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  >
                    {endRoundShortDate || "END"}
                  </text>
                  <text
                    x={W - 4}
                    y={padT - 10}
                    textAnchor="end"
                    fill={smoothing > 1 ? "#7dd3fc" : "#d4d4d8"}
                    fontSize={10}
                    fontWeight={600}
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  >
                    {directLabelHeaderMetric}
                  </text>
                  <line
                    x1={padL + plotW + 10}
                    x2={W - 4}
                    y1={padT - 4}
                    y2={padT - 4}
                    stroke="#27272a"
                    strokeWidth={1}
                  />
                </g>
              )}
              {directLabels.map((lbl) => {
                const isFocused = focusedMemberId === lbl.member.id;
                const isDimmed = focusedMemberId !== null && !isFocused;
                const labelStartX = padL + plotW + 10;
                const compactLabel = directLabels.length > 14;
                const swatchSize = compactLabel ? 7 : 8;
                return (
                  <g
                    key={`lbl-${lbl.member.id}`}
                    opacity={isDimmed ? 0.22 : 1}
                    className="cursor-pointer"
                    onMouseEnter={() => setFocusedMemberId(lbl.member.id)}
                    onMouseLeave={() => setFocusedMemberId(null)}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      soloMember(lbl.member.id);
                    }}
                  >
                    <title>{lbl.tooltipText}</title>
                    <rect
                      x={labelStartX - 3}
                      y={lbl.labelY - 8}
                      width={W - labelStartX + 1}
                      height={16}
                      rx={3}
                      fill="#ffffff"
                      fillOpacity={isFocused ? 0.07 : 0}
                    />
                    <line
                      x1={Math.min(lbl.endX + 4, padL + plotW + 2)}
                      y1={lbl.rawY}
                      x2={labelStartX - 3}
                      y2={lbl.labelY}
                      stroke={lbl.color}
                      strokeOpacity={isFocused ? 0.95 : 0.5}
                      strokeWidth={isFocused ? 1.5 : 1}
                    />
                    <rect
                      x={labelStartX}
                      y={lbl.labelY - swatchSize / 2}
                      width={swatchSize}
                      height={swatchSize}
                      rx={1.5}
                      fill={lbl.color}
                    />
                    <text
                      x={labelStartX + swatchSize + 5}
                      y={lbl.labelY + 3.5}
                      fill="#f4f4f5"
                      fontSize={compactLabel ? 11 : 12}
                      fontWeight={isFocused ? 700 : 500}
                    >
                      {lbl.member.name}
                    </text>
                    <text
                      x={W - 4}
                      y={lbl.labelY + 3.5}
                      textAnchor="end"
                      fill={isFocused ? "#f4f4f5" : "#a1a1aa"}
                      fontSize={compactLabel ? 10.5 : 11}
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                    >
                      {lbl.valueText}
                    </text>
                  </g>
                );
              })}

              {/* Crisp 12px X-Axis Date + Season Ticks */}
              {xTickIndices.map((visIdx) => {
                const r = visibleRounds[visIdx];
                if (!r) return null;
                const x = xForVisibleIdx(visIdx);
                const anchor =
                  visIdx === 0
                    ? "start"
                    : visIdx === visCount - 1
                      ? "end"
                      : "middle";
                return (
                  <g key={`xtick-${r.slug}`}>
                    <line
                      x1={x}
                      x2={x}
                      y1={padT + plotH}
                      y2={padT + plotH + 5}
                      stroke="#52525b"
                      strokeWidth={1}
                    />
                    <text
                      x={x}
                      y={padT + plotH + 20}
                      textAnchor={anchor}
                      fill="#e4e4e7"
                      fontSize={12}
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                    >
                      {formatShortDate(r.startAt)}
                    </text>
                    <text
                      x={x}
                      y={padT + plotH + 36}
                      textAnchor={anchor}
                      fill="#a1a1aa"
                      fontSize={11}
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                    >
                      {r.season}
                    </text>
                  </g>
                );
              })}
            </svg>
          )}

          {/* Live Drag-Zoom Pill */}
          {brushState?.active &&
            visibleRounds[brushLoIdx] &&
            visibleRounds[brushHiIdx] && (
              <div
                className="pointer-events-none absolute top-2 z-20 -translate-x-1/2 rounded-md border border-sky-400/60 bg-[#101824]/95 px-3 py-1 font-mono text-xs font-medium text-sky-100 shadow-lg whitespace-nowrap"
                style={{
                  left: Math.max(
                    110,
                    Math.min(W - 110, (brushX1 + brushX2) / 2),
                  ),
                }}
              >
                {visibleRounds[brushLoIdx]!.startAt.slice(0, 10)} →{" "}
                {visibleRounds[brushHiIdx]!.startAt.slice(0, 10)} ·{" "}
                {brushSpanCount} {brushSpanCount === 1 ? "round" : "rounds"}
              </div>
            )}

          {/* Floating High-Contrast Cursor-Anchored Tooltip (Desktop / Tablet) */}
          {canFloatTooltip && activeRound && activeEntries.length > 0 && (
            <div
              style={{
                left: tooltipLeft,
                top: tooltipTop,
                width: tooltipW,
              }}
              className={`absolute z-30 rounded-lg border bg-[#16161b]/95 p-3.5 shadow-2xl shadow-black/80 backdrop-blur-md transition-opacity ${
                pinnedGlobalIdx !== null
                  ? "pointer-events-auto border-sky-500/60"
                  : "pointer-events-none border-zinc-700/90"
              }`}
            >
              <TooltipContent
                round={activeRound}
                entries={activeEntries}
                nearbyEvents={activeNearbyEvents}
                metric={metric}
                scale={scale}
                smoothing={smoothing}
                fullRosterSize={fullRosterSize}
                pinned={pinnedGlobalIdx !== null}
                onUnpin={() => setPinnedGlobalIdx(null)}
              />
            </div>
          )}
        </div>

        {/* Compact Fallback Inspection Card for Narrow Mobile Screens (<580px) */}
        {!canFloatTooltip && activeRound && activeEntries.length > 0 && (
          <div className="mt-3 rounded-lg border border-zinc-700/90 bg-[#16161b] p-3.5">
            <TooltipContent
              round={activeRound}
              entries={activeEntries}
              nearbyEvents={activeNearbyEvents}
              metric={metric}
              scale={scale}
              smoothing={smoothing}
              fullRosterSize={fullRosterSize}
              pinned={pinnedGlobalIdx !== null}
              onUnpin={() => setPinnedGlobalIdx(null)}
            />
          </div>
        )}

        {/* Full-Career Interactive Range Scrubber Bar */}
        {showScrubber && selectedMembers.length > 0 && (
          <div className="mt-2 select-none">
            <div
              className="flex items-center justify-between text-[11px] text-zinc-400 mb-1"
              style={{ paddingLeft: scrubPadL, paddingRight: scrubPadR }}
            >
              <span>Drag the window to pan or adjust the range below.</span>
              <span className="font-mono text-zinc-400 hidden sm:inline">
                {activeRounds[0]!.startAt.slice(0, 7)} –{" "}
                {activeRounds[totalRounds - 1]!.startAt.slice(0, 7)}
              </span>
            </div>
            <svg
              width={W}
              height={scrubH}
              viewBox={`0 0 ${W} ${scrubH}`}
              className="block w-full touch-none"
              onPointerMove={handleScrubPointerMove}
              onPointerUp={handleScrubPointerUp}
              onPointerCancel={() => setScrubberDrag(null)}
            >
              {/* Track background */}
              <rect
                x={scrubPadL}
                y={4}
                width={scrubW}
                height={scrubH - 8}
                rx={4}
                fill="#0b0b0e"
                stroke="#27272a"
                strokeWidth={1}
                className="cursor-pointer"
                onPointerDown={(e) => handleScrubPointerDown(e, "track")}
              />

              {/* Mini background trend silhouette across all career rounds */}
              {selectedMembers.slice(0, 5).map((m) => {
                const series = memberSeriesMap.get(m.id);
                if (!series || series.allPoints.length < 2) return null;
                const color = memberColorMap.get(m.id) ?? m.hexColor;
                const fullMaxRank = Math.max(
                  artistId === "artms" ? 5 : 24,
                  ...activeRounds.map((r) => r.participatingMembers),
                );
                const d = series.allPoints
                  .map((p, i) => {
                    const x = xForGlobalScrub(p.globalIdx);
                    const norm =
                      scale === "rank"
                        ? (Math.max(1, Math.min(fullMaxRank, p.plotVal)) - 1) /
                          Math.max(1, fullMaxRank - 1)
                        : 1 - Math.max(0, Math.min(2.2, p.plotVal)) / 2.2;
                    const y = 8 + norm * (scrubH - 16);
                    return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
                  })
                  .join(" ");
                return (
                  <path
                    key={`mini-${m.id}`}
                    d={d}
                    fill="none"
                    stroke={color}
                    strokeWidth={1.25}
                    strokeOpacity={0.55}
                    className="pointer-events-none"
                  />
                );
              })}

              {/* Dimmed outside-of-window masks */}
              {(() => {
                const winX1 = xForGlobalScrub(safeStart);
                const winX2 = xForGlobalScrub(safeEnd);
                const winW = Math.max(14, winX2 - winX1);
                return (
                  <g>
                    <rect
                      x={scrubPadL}
                      y={4}
                      width={Math.max(0, winX1 - scrubPadL)}
                      height={scrubH - 8}
                      fill="#09090b"
                      fillOpacity={0.72}
                      className="cursor-pointer"
                      onPointerDown={(e) => handleScrubPointerDown(e, "track")}
                    />
                    <rect
                      x={winX2}
                      y={4}
                      width={Math.max(0, scrubPadL + scrubW - winX2)}
                      height={scrubH - 8}
                      fill="#09090b"
                      fillOpacity={0.72}
                      className="cursor-pointer"
                      onPointerDown={(e) => handleScrubPointerDown(e, "track")}
                    />

                    {/* Active Draggable Window */}
                    <rect
                      x={winX1}
                      y={4}
                      width={winW}
                      height={scrubH - 8}
                      fill="#38bdf8"
                      fillOpacity={0.12}
                      stroke="#38bdf8"
                      strokeOpacity={0.65}
                      strokeWidth={1.25}
                      rx={3}
                      className={
                        scrubberDrag?.kind === "move"
                          ? "cursor-grabbing"
                          : "cursor-grab"
                      }
                      onPointerDown={(e) => handleScrubPointerDown(e, "move")}
                    />

                    {/* Left Resize Handle */}
                    <g
                      className="cursor-ew-resize"
                      onPointerDown={(e) => handleScrubPointerDown(e, "left")}
                    >
                      <rect
                        x={winX1 - 6}
                        y={2}
                        width={12}
                        height={scrubH - 4}
                        fill="transparent"
                      />
                      <rect
                        x={winX1 - 3}
                        y={11}
                        width={6}
                        height={scrubH - 22}
                        rx={2}
                        fill="#38bdf8"
                      />
                    </g>

                    {/* Right Resize Handle */}
                    <g
                      className="cursor-ew-resize"
                      onPointerDown={(e) => handleScrubPointerDown(e, "right")}
                    >
                      <rect
                        x={winX2 - 6}
                        y={2}
                        width={12}
                        height={scrubH - 4}
                        fill="transparent"
                      />
                      <rect
                        x={winX2 - 3}
                        y={11}
                        width={6}
                        height={scrubH - 22}
                        rx={2}
                        fill="#38bdf8"
                      />
                    </g>
                  </g>
                );
              })()}
            </svg>
          </div>
        )}

        {selectedMembers.length > 0 && (
          <div className="mt-3 space-y-3 border-t border-zinc-800 pt-3 text-xs text-zinc-400">
            <p>
              Use the arrow keys on the chart to inspect a release. Home and End
              jump to the edges. Escape clears the pin.
            </p>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              {(["Start", "End"] as const).map((label) => {
                const first = label === "Start";
                const value = first ? safeStart : safeEnd;
                const date = activeRounds[value]!.startAt.slice(0, 10);
                return (
                  <label
                    key={label}
                    className="flex min-w-0 flex-1 basis-36 items-center gap-2"
                  >
                    <span>
                      {label}
                      <span className="block font-mono text-zinc-200">
                        {date}
                      </span>
                    </span>
                    <input
                      type="range"
                      className="h-9 min-w-0 flex-1 accent-[var(--accent)]"
                      aria-label={label + " of chart range"}
                      min={first ? 0 : safeStart + 1}
                      max={first ? safeEnd - 1 : totalRounds - 1}
                      value={value}
                      aria-valuetext={date + " " + activeRounds[value]!.title}
                      onChange={(e) => {
                        const n = e.currentTarget.valueAsNumber;
                        setPinnedGlobalIdx(null);
                        setHoveredGlobalIdx(null);
                        setRange(
                          first
                            ? { startIdx: n, endIdx: safeEnd }
                            : { startIdx: safeStart, endIdx: n },
                        );
                      }}
                    />
                  </label>
                );
              })}
              <button
                type="button"
                aria-expanded={showTable}
                onClick={() => setShowTable((v) => !v)}
                className="min-h-10 rounded-md border border-zinc-700 px-3 text-zinc-200 hover:bg-zinc-800"
              >
                {showTable ? "Hide" : "Show"} chart data
              </button>
            </div>
            {showTable && (
              <div
                className="max-h-80 overflow-auto rounded-md border border-zinc-800"
                tabIndex={0}
                role="region"
                aria-label="Chart data"
              >
                <table className="w-full text-left text-xs tabular-nums">
                  <caption className="px-3 py-2 text-left">
                    {chartTitle} ·{" "}
                    {smoothing === 1
                      ? "Per release"
                      : smoothing +
                        "-release average with raw values in parentheses"}
                  </caption>
                  <thead className="sticky top-0 bg-zinc-900">
                    <tr>
                      <th scope="col" className="px-3 py-2">
                        Release
                      </th>
                      {selectedMembers.map((m) => (
                        <th
                          scope="col"
                          key={m.id}
                          className="px-3 py-2 text-right text-zinc-200"
                        >
                          {m.name}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRounds.map((r, i) => (
                      <tr key={r.slug} className="border-t border-zinc-800">
                        <th
                          scope="row"
                          className="min-w-40 px-3 py-2 font-normal"
                        >
                          <Link
                            to="/rounds/$slug"
                            params={{ slug: r.slug }}
                            className="text-zinc-200 hover:underline"
                          >
                            {r.title}
                          </Link>
                          <div>{r.startAt.slice(0, 10)}</div>
                        </th>
                        {selectedMembers.map((m) => {
                          const pt = memberSeriesMap
                            .get(m.id)
                            ?.byGlobalIdx.get(safeStart + i);
                          return (
                            <td
                              key={m.id}
                              className="whitespace-nowrap px-3 py-2 text-right"
                            >
                              {pt
                                ? smoothing === 1
                                  ? pt.rawVal
                                  : pt.plotVal.toFixed(2) +
                                    " (" +
                                    pt.rawVal +
                                    ")"
                                : "—"}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Active Event Milestones Strip (only shown when Events overlay is toggled ON) */}
        {showEvents && (
          <div className="mt-3 rounded-md border border-amber-500/20 bg-amber-500/[0.04] px-3 py-2">
            {visibleEventPins.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="inline-flex items-center gap-1 font-mono text-[11px] uppercase tracking-wide text-amber-300/90 mr-1">
                  <Sparkles className="h-3 w-3" />
                  Milestones ({visibleEventPins.length}):
                </span>
                {visibleEventPins.map((pin) => {
                  const isHighlighted = hoveredEventId === pin.id;
                  return (
                    <span
                      key={pin.id}
                      onMouseEnter={() => setHoveredEventId(pin.id)}
                      onMouseLeave={() => setHoveredEventId(null)}
                      title={`${pin.eventDate} — ${pin.title}`}
                      className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 transition-colors cursor-default ${
                        isHighlighted
                          ? "border-amber-400/70 bg-amber-500/20 text-amber-100"
                          : "border-amber-500/25 bg-[#121215] text-zinc-200 hover:border-amber-400/50"
                      }`}
                    >
                      <span className="font-mono text-[11px] text-amber-300 tabular-nums">
                        {formatShortDate(pin.eventDate)}
                      </span>
                      <span className="truncate max-w-[240px]">
                        {pin.title}
                      </span>
                    </span>
                  );
                })}
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
                <span className="inline-flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-amber-400/80" />
                  No curated milestones in this date window ({
                    startRoundDate
                  } → {endRoundDate}).
                </span>
                {isZoomed && (
                  <button
                    type="button"
                    onClick={() => {
                      setRange({ startIdx: 0, endIdx: totalRounds - 1 });
                      setPinnedGlobalIdx(null);
                    }}
                    className="font-medium text-amber-300 hover:text-amber-200 underline underline-offset-2"
                  >
                    Zoom out to All ({events.length} events)
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function TooltipContent({
  round,
  entries,
  nearbyEvents,
  metric,
  scale,
  smoothing,
  fullRosterSize,
  pinned,
  onUnpin,
}: {
  round: TrendChartRound;
  entries: Array<{
    member: TrendChartMember;
    color: string;
    pt: MemberPlotPoint;
  }>;
  nearbyEvents: TrendChartEvent[];
  metric: MetricKind;
  scale: ScaleKind;
  smoothing: SmoothWindow;
  fullRosterSize: number;
  pinned: boolean;
  onUnpin: () => void;
}) {
  const classTag = formatCompactClass(round.objektClass);
  const isPartialRoster = round.participatingMembers < fullRosterSize;

  return (
    <div className="space-y-2.5">
      {/* Compact Grouped Header — Everything right next to your eyes */}
      <div className="flex items-start justify-between gap-2 border-b border-zinc-800 pb-2.5">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2">
            {pinned ? (
              <Link
                to="/rounds/$slug"
                params={{ slug: round.slug }}
                className="text-sm font-semibold text-white hover:text-sky-300 underline decoration-zinc-600 underline-offset-2 truncate"
              >
                {round.title}
              </Link>
            ) : (
              <p className="text-sm font-semibold text-white truncate">
                {round.title}
              </p>
            )}
            {classTag && (
              <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[11px] font-medium text-zinc-200">
                {classTag}
              </span>
            )}
          </div>
          <p className="font-mono text-xs text-zinc-300 tabular-nums">
            {round.startAt.slice(0, 10)} ·{" "}
            <span className="text-zinc-100 font-medium">
              {round.uniqueBuyers.toLocaleString()}
            </span>{" "}
            buyers ·{" "}
            <span className="text-zinc-200">
              {round.totalMints.toLocaleString()}
            </span>{" "}
            mints
            {isPartialRoster && (
              <>
                {" "}
                ·{" "}
                <span className="text-amber-300">
                  {round.participatingMembers}/{fullRosterSize} members
                </span>
              </>
            )}
          </p>
        </div>

        {pinned && (
          <button
            type="button"
            onClick={onUnpin}
            aria-label="Unpin tooltip"
            className="shrink-0 rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white transition-colors"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Nearby Milestone Callout */}
      {nearbyEvents.length > 0 && (
        <div className="rounded border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-200">
          <span className="font-mono text-[11px] text-amber-300">
            {nearbyEvents[0]!.eventDate}:
          </span>{" "}
          {nearbyEvents[0]!.title}
        </div>
      )}

      {/* High-Contrast Tabular Member Rows */}
      <div className="max-h-[260px] overflow-y-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-zinc-800/80 font-mono text-[11px] uppercase tracking-wider text-zinc-400">
              <th className="pb-1.5 pr-2 font-medium">Member</th>
              <th className="pb-1.5 px-2 text-right font-medium">
                {scale === "rank" ? "Rank" : "Index"}
              </th>
              {smoothing > 1 && (
                <th className="pb-1.5 px-1.5 text-right font-medium text-sky-300/90">
                  {smoothing}R
                </th>
              )}
              <th
                className={`pb-1.5 px-2 text-right font-medium ${
                  metric === "buyers" ? "text-zinc-200" : ""
                }`}
              >
                Buyers
              </th>
              <th
                className={`pb-1.5 pl-2 text-right font-medium ${
                  metric === "mints" ? "text-zinc-200" : ""
                }`}
              >
                Mints
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/50">
            {entries.map(({ member, color, pt }) => {
              const exactRank =
                metric === "buyers" ? pt.stat.uniqueBuyersRank : pt.stat.rank;
              const exactIdx =
                metric === "buyers"
                  ? pt.stat.uniqueBuyersRelativeIndex
                  : pt.stat.relativeIndex;

              const primaryDisplay =
                scale === "rank" ? `#${exactRank}` : `${exactIdx.toFixed(2)}×`;
              const smoothedDisplay =
                scale === "rank"
                  ? `#${pt.plotVal.toFixed(1)}`
                  : `${pt.plotVal.toFixed(2)}×`;

              return (
                <tr key={member.id}>
                  <td className="py-1.5 pr-2">
                    <span className="flex items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 rounded-[2px] shrink-0"
                        style={{ backgroundColor: color }}
                      />
                      <span className="text-[13px] font-semibold text-zinc-100 whitespace-nowrap">
                        {member.name}
                      </span>
                    </span>
                  </td>
                  <td className="py-1.5 px-2 text-right font-mono text-sm font-bold text-white tabular-nums whitespace-nowrap">
                    {primaryDisplay}
                    {scale === "rank" && isPartialRoster && (
                      <span className="font-normal text-xs text-zinc-400">
                        /{round.participatingMembers}
                      </span>
                    )}
                  </td>
                  {smoothing > 1 && (
                    <td className="py-1.5 px-1.5 text-right font-mono text-xs font-medium text-sky-300 tabular-nums whitespace-nowrap">
                      {smoothedDisplay}
                    </td>
                  )}
                  <td
                    className={`py-1.5 px-2 text-right font-mono text-[13px] tabular-nums whitespace-nowrap ${
                      metric === "buyers"
                        ? "font-semibold text-white"
                        : "text-zinc-300"
                    }`}
                  >
                    {pt.stat.uniqueBuyers.toLocaleString()}
                  </td>
                  <td
                    className={`py-1.5 pl-2 text-right font-mono text-[13px] tabular-nums whitespace-nowrap ${
                      metric === "mints"
                        ? "font-semibold text-white"
                        : "text-zinc-300"
                    }`}
                  >
                    {pt.stat.mintCount.toLocaleString()}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Subtle Footer Hint */}
      <div className="flex items-center justify-between border-t border-zinc-800/80 pt-2 text-[11px] text-zinc-400">
        {pinned ? (
          <span className="inline-flex items-center gap-1 text-sky-300">
            <Pin className="h-3 w-3" />
            Pinned · Click round title to inspect · Esc to close
          </span>
        ) : (
          <span>Click round to pin · Drag chart to zoom</span>
        )}
      </div>
    </div>
  );
}
