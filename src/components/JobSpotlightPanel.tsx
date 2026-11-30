import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  ArrowDown,
  ArrowUp,
  Bookmark,
  BookmarkCheck,
  RefreshCw,
  RotateCcw,
  Shield,
  Sword,
} from "lucide-react";
import { parseEquipmentMetadata } from "../../shared/extraKeys.ts";
import {
  SPOTLIGHT_JOBS,
  SPOTLIGHT_JOB_ORDER,
  SPOTLIGHT_STAT_OP_ORDER,
  SPOTLIGHT_STAT_OP_SYMBOLS,
  buildSpotlightScopeKey,
  clampSpotlightThreshold,
  maxSpotlightThreshold,
  type SpotlightJobId,
  type SpotlightResponse,
  type SpotlightSlot,
  type SpotlightStatOp,
  type SpotlightVariant,
} from "../../shared/spotlight.ts";
import { fetchJobSpotlight } from "../lib/api.ts";
import {
  benchmarkKeyOf,
  retryRateLimitedBenchmarks,
  useBenchmarks,
  useVisibleBenchmarkKeys,
} from "../hooks/useBenchmarks.ts";
import type { BilingualDictionary } from "../lib/dictionary.ts";
import { formatMesoCompact, formatMesoExact, formatRelativeTime } from "../lib/format.ts";
import { AvgSpreadBadge } from "./AvgSpreadBadge.tsx";
import { ItemThumb } from "./ItemThumb.tsx";

export type SpotlightSortCol = "minPrice" | "numericMetric" | "onSaleCount";
export type SpotlightSortDir = "ascending" | "descending";

const STAT_PRESETS = [9, 12, 15, 18] as const;
const PHYS_WEAPON_PRESETS = [24, 28, 32, 36] as const;
const MAGE_WEAPON_PRESETS = [6, 10, 12, 15] as const;

interface JobSpotlightPanelProps {
  job: SpotlightJobId;
  slot: SpotlightSlot;
  statOp: SpotlightStatOp;
  statPct: number;
  watchlistKeySet: ReadonlySet<string>;
  onJobChange: (job: SpotlightJobId) => void;
  onSlotChange: (slot: SpotlightSlot) => void;
  onStatOpChange: (op: SpotlightStatOp) => void;
  onStatPctChange: (pct: number) => void;
  onInspect: (variant: SpotlightVariant) => void;
  onTrack: (variant: SpotlightVariant) => void;
  dict: BilingualDictionary;
}

function summarizeCraftedGems(
  codes: string[],
  dict: BilingualDictionary,
): string | null {
  if (codes.length === 0) return null;
  const counts = new Map<string, number>();
  for (const code of codes) {
    const resolved = dict.getNameByCode(code);
    if (!resolved) continue;
    counts.set(resolved, (counts.get(resolved) ?? 0) + 1);
  }
  if (counts.size === 0) {
    return `${codes.length} 顆結晶`;
  }
  return [...counts.entries()]
    .map(([name, count]) => (count > 1 ? `${name}×${count}` : name))
    .join("、");
}

interface ClientSpotlightCacheEntry {
  cachedAt: number;
  data: SpotlightResponse;
}

const CLIENT_SPOTLIGHT_FRESH_MS = 5 * 60_000;
const CLIENT_SPOTLIGHT_STALE_MS = 20_000;
const CLIENT_SPOTLIGHT_MAX_ENTRIES = 40;
const clientSpotlightCache = new Map<string, ClientSpotlightCacheEntry>();

function spotlightClientKey(
  job: SpotlightJobId,
  slot: SpotlightSlot,
  statOp: SpotlightStatOp,
  statPct: number,
): string {
  return buildSpotlightScopeKey(job, slot, statOp, statPct);
}

function getClientSpotlightCache(key: string): SpotlightResponse | null {
  const hit = clientSpotlightCache.get(key);
  if (!hit) return null;
  const maxAge = hit.data.stale ? CLIENT_SPOTLIGHT_STALE_MS : CLIENT_SPOTLIGHT_FRESH_MS;
  if (Date.now() - hit.cachedAt >= maxAge) {
    clientSpotlightCache.delete(key);
    return null;
  }
  return hit.data;
}

function setClientSpotlightCache(key: string, data: SpotlightResponse): void {
  clientSpotlightCache.delete(key);
  clientSpotlightCache.set(key, { cachedAt: Date.now(), data });
  if (clientSpotlightCache.size > CLIENT_SPOTLIGHT_MAX_ENTRIES) {
    const oldest = clientSpotlightCache.keys().next().value;
    if (oldest) clientSpotlightCache.delete(oldest);
  }
}

export function JobSpotlightPanel({
  job,
  slot,
  statOp,
  statPct,
  watchlistKeySet,
  onJobChange,
  onSlotChange,
  onStatOpChange,
  onStatPctChange,
  onInspect,
  onTrack,
  dict,
}: JobSpotlightPanelProps) {
  const [data, setData] = useState<SpotlightResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pirateStatFilter, setPirateStatFilter] = useState<"ALL" | "STR" | "DEX">("ALL");
  const [pctInput, setPctInput] = useState(String(statPct));
  const [sortCol, setSortCol] = useState<SpotlightSortCol>("minPrice");
  const [sortDir, setSortDir] = useState<SpotlightSortDir>("ascending");
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const listContainerRef = useRef<HTMLDivElement>(null);
  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setPctInput(String(statPct));
  }, [statPct]);

  const loadSpotlight = useCallback(
    async (
      targetJob: SpotlightJobId,
      targetSlot: SpotlightSlot,
      targetOp: SpotlightStatOp,
      targetPct: number,
      forceRefresh = false,
    ) => {
      const cacheKey = spotlightClientKey(targetJob, targetSlot, targetOp, targetPct);
      if (!forceRefresh) {
        const cached = getClientSpotlightCache(cacheKey);
        if (cached) {
          abortControllerRef.current?.abort();
          requestSeqRef.current += 1;
          setData(cached);
          setError(null);
          setLoading(false);
          return;
        }
      }

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const seq = ++requestSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const res = await fetchJobSpotlight(
          targetJob,
          targetSlot,
          targetOp,
          targetPct,
          controller.signal,
        );
        if (seq !== requestSeqRef.current || controller.signal.aborted) return;
        setClientSpotlightCache(cacheKey, res);
        setData(res);
      } catch (err) {
        if (
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === "AbortError") ||
          seq !== requestSeqRef.current
        ) {
          return;
        }
        setError(err instanceof Error ? err.message : "無法載入職業重點裝備");
      } finally {
        if (seq === requestSeqRef.current && !controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    void loadSpotlight(job, slot, statOp, statPct);
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [job, slot, statOp, statPct, loadSpotlight]);

  useEffect(() => {
    if (job !== "pirate" || slot !== "armour_accessory") {
      setPirateStatFilter("ALL");
    }
  }, [job, slot]);

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % SPOTLIGHT_JOB_ORDER.length;
    else if (e.key === "ArrowLeft")
      nextIdx = (idx - 1 + SPOTLIGHT_JOB_ORDER.length) % SPOTLIGHT_JOB_ORDER.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = SPOTLIGHT_JOB_ORDER.length - 1;

    if (nextIdx != null) {
      e.preventDefault();
      const nextJob = SPOTLIGHT_JOB_ORDER[nextIdx];
      onJobChange(nextJob);
      tabRefs.current[nextIdx]?.focus();
    }
  };

  const toggleSort = (col: SpotlightSortCol) => {
    if (sortCol === col) {
      setSortDir((d) => (d === "ascending" ? "descending" : "ascending"));
    } else {
      setSortCol(col);
      setSortDir(col === "minPrice" ? "ascending" : "descending");
    }
  };

  const commitPctInput = (e?: FormEvent) => {
    e?.preventDefault();
    const clamped = clampSpotlightThreshold(pctInput, job, slot);
    setPctInput(String(clamped));
    if (clamped !== statPct) {
      onStatPctChange(clamped);
    }
  };

  const jobCfg = SPOTLIGHT_JOBS[job];
  const isMageWeapon = slot === "weapon" && job === "magician";
  const opSym = SPOTLIGHT_STAT_OP_SYMBOLS[statOp];
  const ruleText =
    slot === "weapon"
      ? isMageWeapon
        ? `稀有 / 罕見・潛能魔攻 % ${opSym} ${statPct}%`
        : `稀有 / 罕見・潛能物攻 ${opSym} ${statPct}`
      : `${jobCfg.stats.map((s) => s.statLabel).join(" / ")} % ${opSym} ${statPct}%`;

  const activeData =
    data &&
    data.job === job &&
    data.slot === slot &&
    data.statOp === statOp &&
    data.statPct === statPct
      ? data
      : null;
  const isWaitingForCurrent = loading || (!activeData && !error);

  const visibleVariants = useMemo(() => {
    const base = activeData?.variants ?? [];
    const filtered =
      job === "pirate" && slot === "armour_accessory" && pirateStatFilter !== "ALL"
        ? base.filter((v) => v.matchedStats.includes(pirateStatFilter))
        : base;

    const factor = sortDir === "ascending" ? 1 : -1;
    return filtered.toSorted((a, b) => {
      if (sortCol === "numericMetric") {
        const diff = (a.numericMetric - b.numericMetric) * factor;
        return diff !== 0 ? diff : a.minPrice - b.minPrice;
      }
      if (sortCol === "onSaleCount") {
        const diff = (a.onSaleCount - b.onSaleCount) * factor;
        return diff !== 0 ? diff : a.minPrice - b.minPrice;
      }
      return (a.minPrice - b.minPrice) * factor || b.onSaleCount - a.onSaleCount;
    });
  }, [activeData, job, slot, pirateStatFilter, sortCol, sortDir]);

  const benchmarkTargets = useMemo(
    () =>
      visibleVariants.map((v) => ({
        itemCode: v.itemCode,
        itemMainType: v.mainType,
        itemSubType: v.subType,
        extra: v.extra,
      })),
    [visibleVariants],
  );
  const listSignature = useMemo(
    () => benchmarkTargets.map(benchmarkKeyOf).join("|"),
    [benchmarkTargets],
  );
  const visibleBenchKeys = useVisibleBenchmarkKeys(listContainerRef, listSignature);
  const benchmarkMap = useBenchmarks(benchmarkTargets, visibleBenchKeys);
  const rateLimitedTargets = useMemo(
    () =>
      benchmarkTargets.filter((t) => benchmarkMap.get(benchmarkKeyOf(t))?.rateLimited),
    [benchmarkTargets, benchmarkMap],
  );

  const sortOptions: Array<{ col: SpotlightSortCol; label: string }> = [
    { col: "minPrice", label: "最低單價" },
    { col: "numericMetric", label: "達標強度" },
    { col: "onSaleCount", label: "在售件數" },
  ];

  return (
    <section className="space-y-3" aria-label="各職業重點裝備排行榜">
      {/* Header Control Surface */}
      <div
        className="space-y-3 rounded-[10px] border p-3.5"
        style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
      >
        {/* Row 1: Job tabs + metadata + rescan */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="tablist" aria-label="職業分類" className="flex flex-wrap gap-1.5">
            {SPOTLIGHT_JOB_ORDER.map((id, idx) => {
              const cfg = SPOTLIGHT_JOBS[id];
              const selected = job === id;
              return (
                <button
                  key={id}
                  ref={(el) => {
                    tabRefs.current[idx] = el;
                  }}
                  id={`spotlight-tab-${id}`}
                  role="tab"
                  type="button"
                  aria-selected={selected}
                  aria-controls="spotlight-tabpanel"
                  tabIndex={selected ? 0 : -1}
                  onClick={() => onJobChange(id)}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                  className="rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors"
                  style={{
                    borderColor: selected ? "var(--accent)" : "var(--border)",
                    backgroundColor: selected ? "var(--accent-soft)" : "var(--bg-canvas)",
                    color: selected ? "var(--accent-text)" : "var(--text-primary)",
                  }}
                >
                  {cfg.labelZh}
                  <span
                    className="ml-1.5 text-[11px] font-normal"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {cfg.stats.map((s) => s.statLabel).join("/")}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs" style={{ color: "var(--text-secondary)" }}>
            {activeData && (
              <span className="tabular-nums">
                掃描 {activeData.candidatesScanned} 款・符合 {visibleVariants.length} 件
                {activeData.fetchedAt ? `・${formatRelativeTime(activeData.fetchedAt)}` : ""}
                {activeData.stale ? "・快取備援（上游忙碌）" : ""}
              </span>
            )}
            {rateLimitedTargets.length > 0 && (
              <button
                type="button"
                onClick={() => retryRateLimitedBenchmarks(rateLimitedTargets)}
                className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold hover:bg-[var(--bg-subtle)]"
                style={{ borderColor: "var(--border)", color: "var(--accent-text)" }}
                title="重新查詢因限流暫時略過的 30 日歷史均價"
              >
                <RotateCcw size={12} aria-hidden="true" />
                <span>重試均價 ({rateLimitedTargets.length})</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadSpotlight(job, slot, statOp, statPct, true)}
              disabled={loading}
              className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium hover:bg-[var(--bg-subtle)]"
              style={{ borderColor: "var(--border)", color: "var(--text-primary)" }}
            >
              <RefreshCw size={12} className={loading ? "animate-spin" : ""} aria-hidden="true" />
              <span>重新掃描</span>
            </button>
          </div>
        </div>

        {/* Row 2: Slot selector + custom main stat % filter + sort strip */}
        <div
          role="tabpanel"
          id="spotlight-tabpanel"
          aria-labelledby={`spotlight-tab-${job}`}
          className="space-y-2.5"
        >
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-2"
            style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-pressed={slot === "weapon"}
                  onClick={() => onSlotChange("weapon")}
                  className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold"
                  style={{
                    borderColor: slot === "weapon" ? "var(--accent)" : "var(--border)",
                    backgroundColor: slot === "weapon" ? "var(--accent-soft)" : "var(--bg-surface)",
                    color: slot === "weapon" ? "var(--accent-text)" : "var(--text-secondary)",
                  }}
                >
                  <Sword size={13} aria-hidden="true" />
                  <span>武器重點</span>
                </button>
                <button
                  type="button"
                  aria-pressed={slot === "armour_accessory"}
                  onClick={() => onSlotChange("armour_accessory")}
                  className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold"
                  style={{
                    borderColor: slot === "armour_accessory" ? "var(--accent)" : "var(--border)",
                    backgroundColor:
                      slot === "armour_accessory" ? "var(--accent-soft)" : "var(--bg-surface)",
                    color:
                      slot === "armour_accessory" ? "var(--accent-text)" : "var(--text-secondary)",
                  }}
                >
                  <Shield size={13} aria-hidden="true" />
                  <span>防具與飾品（主屬%）</span>
                </button>
              </div>

              {slot === "armour_accessory" && (
                <div
                  className="flex flex-wrap items-center gap-1.5 sm:border-l sm:pl-2.5"
                  style={{ borderColor: "var(--border)" }}
                >
                  <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                    主屬%
                  </span>
                  <div className="flex items-center gap-0.5" role="group" aria-label="比較運算子">
                    {SPOTLIGHT_STAT_OP_ORDER.map((op) => (
                      <button
                        key={op}
                        type="button"
                        aria-pressed={statOp === op}
                        aria-label={`主屬性比較條件 ${SPOTLIGHT_STAT_OP_SYMBOLS[op]}`}
                        onClick={() => onStatOpChange(op)}
                        className="min-w-7 rounded border px-2 py-0.5 text-xs font-semibold"
                        style={{
                          borderColor: statOp === op ? "var(--accent)" : "var(--border)",
                          backgroundColor:
                            statOp === op ? "var(--accent-soft)" : "var(--bg-surface)",
                          color: statOp === op ? "var(--accent-text)" : "var(--text-primary)",
                        }}
                      >
                        {SPOTLIGHT_STAT_OP_SYMBOLS[op]}
                      </button>
                    ))}
                  </div>

                  <form onSubmit={commitPctInput} className="inline-flex items-center gap-1">
                    <input
                      type="number"
                      min={1}
                      max={45}
                      value={pctInput}
                      onChange={(e) => setPctInput(e.target.value)}
                      onBlur={() => commitPctInput()}
                      aria-label="主屬性百分比數值"
                      className="tabular-nums w-14 rounded border px-2 py-0.5 text-xs font-semibold"
                      style={{
                        borderColor: "var(--border)",
                        backgroundColor: "var(--bg-surface)",
                        color: "var(--text-primary)",
                      }}
                    />
                    <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
                      %
                    </span>
                  </form>

                  <div className="flex items-center gap-1" role="group" aria-label="快速門檻">
                    {STAT_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        aria-pressed={statPct === preset}
                        onClick={() => {
                          setPctInput(String(preset));
                          onStatPctChange(preset);
                        }}
                        className="tabular-nums rounded border px-2 py-0.5 text-[11px] font-medium"
                        style={{
                          borderColor: statPct === preset ? "var(--accent)" : "var(--border)",
                          color: statPct === preset ? "var(--accent-text)" : "var(--text-secondary)",
                          backgroundColor:
                            statPct === preset ? "var(--accent-soft)" : "var(--bg-surface)",
                        }}
                      >
                        {preset}%
                      </button>
                    ))}
                  </div>

                  {job === "pirate" && (
                    <div
                      className="flex items-center gap-1 border-l pl-2"
                      style={{ borderColor: "var(--border)" }}
                    >
                      {(["ALL", "STR", "DEX"] as const).map((st) => (
                        <button
                          key={st}
                          type="button"
                          aria-pressed={pirateStatFilter === st}
                          onClick={() => setPirateStatFilter(st)}
                          className="rounded border px-2 py-0.5 text-[11px] font-medium"
                          style={{
                            borderColor: pirateStatFilter === st ? "var(--accent)" : "var(--border)",
                            color:
                              pirateStatFilter === st
                                ? "var(--accent-text)"
                                : "var(--text-secondary)",
                            backgroundColor:
                              pirateStatFilter === st ? "var(--accent-soft)" : "var(--bg-surface)",
                          }}
                        >
                          {st === "ALL" ? "全部" : st}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <span
              className="rounded border px-2 py-0.5 text-xs font-medium tabular-nums"
              style={{
                borderColor: "var(--border)",
                backgroundColor: "var(--bg-surface)",
                color: "var(--text-primary)",
              }}
            >
              條件：{jobCfg.labelZh}・{ruleText}
            </span>
          </div>

          {slot === "weapon" && (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2"
              style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="rounded px-1.5 py-0.5 text-[11px] font-semibold"
                  style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent-text)" }}
                >
                  稀有 / 罕見
                </span>
                <span className="text-xs font-semibold" style={{ color: "var(--text-primary)" }}>
                  {isMageWeapon ? "潛能魔攻 % 總和" : "潛能物攻總和"}
                </span>

                <div className="flex items-center gap-0.5" role="group" aria-label="武器條件比較運算子">
                  {SPOTLIGHT_STAT_OP_ORDER.map((op) => (
                    <button
                      key={op}
                      type="button"
                      aria-pressed={statOp === op}
                      aria-label={`武器條件 ${SPOTLIGHT_STAT_OP_SYMBOLS[op]}`}
                      onClick={() => onStatOpChange(op)}
                      className="min-w-7 rounded border px-2 py-0.5 text-xs font-semibold"
                      style={{
                        borderColor: statOp === op ? "var(--accent)" : "var(--border)",
                        backgroundColor:
                          statOp === op ? "var(--accent-soft)" : "var(--bg-surface)",
                        color: statOp === op ? "var(--accent-text)" : "var(--text-primary)",
                      }}
                    >
                      {SPOTLIGHT_STAT_OP_SYMBOLS[op]}
                    </button>
                  ))}
                </div>

                <form onSubmit={commitPctInput} className="inline-flex items-center gap-1.5">
                  <input
                    type="number"
                    min={statOp === "lt" ? 2 : 1}
                    max={maxSpotlightThreshold(job, "weapon")}
                    value={pctInput}
                    onChange={(e) => setPctInput(e.target.value)}
                    onBlur={() => commitPctInput()}
                    aria-label={isMageWeapon ? "潛能魔攻百分比門檻" : "潛能物攻數值門檻"}
                    className="tabular-nums w-16 rounded border px-2 py-0.5 text-xs font-semibold"
                    style={{
                      borderColor: "var(--border)",
                      backgroundColor: "var(--bg-surface)",
                      color: "var(--text-primary)",
                    }}
                  />
                  <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
                    {isMageWeapon ? "%" : "物攻"}
                  </span>
                  <button
                    type="submit"
                    className="rounded border px-2 py-0.5 text-[11px] font-semibold hover:bg-[var(--bg-subtle)]"
                    style={{
                      borderColor: "var(--border)",
                      backgroundColor: "var(--bg-surface)",
                      color: "var(--text-primary)",
                    }}
                  >
                    套用
                  </button>
                </form>
              </div>

              <div className="flex items-center gap-1" role="group" aria-label="武器快速門檻">
                {(isMageWeapon ? MAGE_WEAPON_PRESETS : PHYS_WEAPON_PRESETS).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    aria-pressed={statPct === preset}
                    onClick={() => {
                      setPctInput(String(preset));
                      onStatPctChange(preset);
                    }}
                    className="tabular-nums rounded border px-2 py-0.5 text-[11px] font-medium"
                    style={{
                      borderColor: statPct === preset ? "var(--accent)" : "var(--border)",
                      color: statPct === preset ? "var(--accent-text)" : "var(--text-secondary)",
                      backgroundColor:
                        statPct === preset ? "var(--accent-soft)" : "var(--bg-surface)",
                    }}
                  >
                    {isMageWeapon ? `${preset}%` : `+${preset}`}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Sort Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="排序欄位">
              <span className="font-medium" style={{ color: "var(--text-secondary)" }}>
                排序：
              </span>
              {sortOptions.map((opt) => {
                const active = sortCol === opt.col;
                return (
                  <button
                    key={opt.col}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleSort(opt.col)}
                    className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 font-semibold transition-colors"
                    style={{
                      borderColor: active ? "var(--accent)" : "var(--border)",
                      backgroundColor: active ? "var(--accent-soft)" : "var(--bg-canvas)",
                      color: active ? "var(--accent-text)" : "var(--text-primary)",
                    }}
                  >
                    <span>{opt.label}</span>
                    {active &&
                      (sortDir === "ascending" ? (
                        <ArrowUp size={12} aria-hidden="true" />
                      ) : (
                        <ArrowDown size={12} aria-hidden="true" />
                      ))}
                  </button>
                );
              })}
            </div>
            <p role="status" className="tabular-nums" style={{ color: "var(--text-secondary)" }}>
              顯示 {visibleVariants.length} 件重點裝備（點品名開啟明細）
            </p>
          </div>
        </div>
      </div>

      {error && (
        <div
          className="rounded-lg border px-3 py-2 text-xs font-medium"
          style={{
            borderColor: "var(--negative)",
            color: "var(--negative)",
            backgroundColor: "var(--bg-surface)",
          }}
          role="alert"
        >
          {error}
        </div>
      )}

      {activeData?.truncated && (
        <div
          className="rounded-lg border px-3 py-2 text-xs font-medium"
          style={{
            borderColor: "var(--border-strong)",
            color: "var(--text-secondary)",
            backgroundColor: "var(--bg-surface)",
          }}
          role="status"
        >
          提醒：符合條件裝備較多（已優先掃描前 {activeData.candidatesScanned} 款最低價款式），較高價款式可能未全部列入，建議提高篩選門檻縮小範圍。
        </div>
      )}

      {/* Single-Column Wide Card Stack */}
      {isWaitingForCurrent && visibleVariants.length === 0 ? (
        <div className="space-y-2.5" aria-busy="true">
          {Array.from({ length: 5 }).map((_, idx) => (
            <div
              key={`sp-skeleton-${idx}`}
              className="h-28 w-full animate-pulse rounded-[10px] border"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border)",
              }}
            />
          ))}
        </div>
      ) : visibleVariants.length === 0 && !error ? (
        <div
          className="rounded-[10px] border py-12 text-center text-sm"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border)",
            color: "var(--text-secondary)",
          }}
        >
          目前在售商品中暫無符合「{jobCfg.labelZh}・{ruleText}」的裝備。
        </div>
      ) : visibleVariants.length === 0 ? null : (
        <div
          ref={listContainerRef}
          className="space-y-2.5 transition-opacity"
          style={{ opacity: loading ? 0.6 : 1 }}
        >
          {visibleVariants.map((variant) => {
            const zhTw = dict.getZhTwName(variant.nameKo);
            const subtitle = dict.getDisplaySubtitle(variant.nameKo, variant.itemCode);
            const iconUrl = dict.getItemIconUrl(variant.nameKo, variant.itemCode);
            const isTracked = watchlistKeySet.has(variant.variantId);
            const benchKey = benchmarkKeyOf({
              itemCode: variant.itemCode,
              itemMainType: variant.mainType,
              itemSubType: variant.subType,
              extra: variant.extra,
            });
            const meta = parseEquipmentMetadata(variant.extra);
            const craftedDetail = summarizeCraftedGems(meta.makerGemCodes, dict);

            return (
              <div
                key={variant.variantId}
                data-bench-key={benchKey}
                className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border p-3.5 transition-colors hover:border-[var(--border-strong)] sm:flex-nowrap"
                style={{
                  borderColor: "var(--border)",
                  backgroundColor: "var(--bg-surface)",
                }}
              >
                {/* Left + Center Clickable Info Zone */}
                <button
                  type="button"
                  onClick={() => onInspect(variant)}
                  className="flex w-full min-w-0 flex-1 items-start gap-3 overflow-hidden text-left"
                >
                  <ItemThumb src={iconUrl} alt={zhTw} />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    {/* Row 1: 物品名稱 */}
                    <div className="flex flex-wrap items-baseline gap-2">
                      <span
                        className="text-[15px] font-bold leading-snug"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {zhTw}
                      </span>
                      {subtitle && (
                        <span
                          className="text-xs"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {subtitle}
                        </span>
                      )}
                    </div>

                    {/* Row 2: 潛能狀態(罕見等) ・ 總%數/強化重點 ・ 可用捲 ・ 加工 (・已衝) */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {variant.gradeLabel && (
                        <span
                          className="rounded border px-1.5 py-0.5 text-[11px] font-semibold"
                          style={{
                            borderColor: "var(--border-strong)",
                            backgroundColor: "var(--bg-canvas)",
                            color: "var(--text-primary)",
                          }}
                        >
                          {variant.gradeLabel}
                        </span>
                      )}
                      <span
                        className="rounded border px-1.5 py-0.5 text-[11px] font-bold tabular-nums"
                        style={{
                          borderColor: "color-mix(in srgb, var(--accent) 40%, transparent)",
                          backgroundColor: "var(--accent-soft)",
                          color: "var(--accent-text)",
                        }}
                      >
                        {variant.matchedStats.length > 1
                          ? variant.ruleSummary
                          : `${variant.metricLabel} ${variant.metricValue}`}
                      </span>

                      {meta.upgradeRemaining != null && (
                        <span
                          className="tabular-nums rounded border px-1.5 py-0.5 text-[11px] font-semibold"
                          style={{
                            borderColor:
                              meta.upgradeRemaining > 0
                                ? "color-mix(in srgb, #0284c7 35%, transparent)"
                                : "var(--border)",
                            backgroundColor:
                              meta.upgradeRemaining > 0
                                ? "color-mix(in srgb, #0284c7 10%, transparent)"
                                : "var(--bg-canvas)",
                            color:
                              meta.upgradeRemaining > 0
                                ? "var(--text-primary)"
                                : "var(--text-secondary)",
                          }}
                        >
                          可用 {meta.upgradeRemaining} 卷
                        </span>
                      )}

                      {meta.scrollApplied != null && meta.scrollApplied > 0 ? (
                        <span
                          className="tabular-nums rounded border px-1.5 py-0.5 text-[11px] font-semibold"
                          style={{
                            borderColor: "color-mix(in srgb, #d97706 40%, transparent)",
                            backgroundColor: "color-mix(in srgb, #f59e0b 14%, transparent)",
                            color: "var(--accent-text)",
                          }}
                        >
                          已衝 +{meta.scrollApplied}
                        </span>
                      ) : (
                        meta.scrollAttempts != null &&
                        meta.scrollAttempts > 0 && (
                          <span
                            className="tabular-nums rounded border px-1.5 py-0.5 text-[11px] font-semibold"
                            style={{
                              borderColor: "color-mix(in srgb, #d97706 40%, transparent)",
                              backgroundColor: "color-mix(in srgb, #f59e0b 14%, transparent)",
                              color: "var(--accent-text)",
                            }}
                          >
                            已衝 {meta.scrollAttempts} 次
                          </span>
                        )
                      )}

                      {meta.isCrafted && (
                        <span
                          className="rounded border px-1.5 py-0.5 text-[11px] font-semibold"
                          style={{
                            borderColor: "color-mix(in srgb, #6366f1 38%, transparent)",
                            backgroundColor: "color-mix(in srgb, #6366f1 12%, transparent)",
                            color: "var(--text-primary)",
                          }}
                        >
                          {craftedDetail ? `已加工 · ${craftedDetail}` : "已加工"}
                        </span>
                      )}
                    </div>

                    {/* Row 3: 潛能數值 */}
                    {variant.potentials.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1 text-xs">
                        <span
                          className="mr-0.5 text-[11px] font-semibold"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          潛能：
                        </span>
                        {variant.potentials.map((line, i) => (
                          <span
                            key={`${variant.variantId}-pot-${i}`}
                            className="rounded border px-1.5 py-0.5 text-[11px] font-medium tabular-nums"
                            style={{
                              borderColor: "color-mix(in srgb, var(--accent) 28%, transparent)",
                              backgroundColor: "var(--accent-soft)",
                              color: "var(--accent-text)",
                            }}
                          >
                            {line}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Row 4: 能力 */}
                    {meta.stats.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1 text-xs">
                        <span
                          className="mr-0.5 text-[11px] font-semibold"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          能力：
                        </span>
                        {meta.stats.map((stat) => (
                          <span
                            key={`${variant.variantId}-${stat}`}
                            className="rounded border px-1.5 py-0.5 text-[11px] font-medium tabular-nums"
                            style={{
                              borderColor: "var(--border)",
                              backgroundColor: "var(--bg-canvas)",
                              color: "var(--text-primary)",
                            }}
                          >
                            {stat}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </button>

                {/* Right Price, 30d Avg Diff, Stock & Track CTA */}
                <div className="flex w-full shrink-0 flex-wrap items-center justify-between gap-2 sm:w-auto sm:flex-nowrap sm:justify-end sm:gap-3">
                  <div className="tabular-nums text-right leading-tight">
                    <div
                      className="text-base font-bold"
                      style={{ color: "var(--accent-text)" }}
                    >
                      {formatMesoExact(variant.minPrice)}
                    </div>
                    {variant.minPrice >= 1e4 && (
                      <div
                        className="text-xs font-semibold"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {formatMesoCompact(variant.minPrice)}
                      </div>
                    )}
                  </div>

                  <AvgSpreadBadge
                    currentPrice={variant.minPrice}
                    benchmark={benchmarkMap.get(benchKey)}
                  />

                  <span
                    className="tabular-nums whitespace-nowrap text-xs font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    在售 {variant.onSaleCount} 件
                  </span>

                  <button
                    type="button"
                    onClick={() => onTrack(variant)}
                    aria-label={isTracked ? `已在追蹤清單：${zhTw}` : `加入追蹤：${zhTw}`}
                    title="加入 5 分鐘低價追蹤"
                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors hover:bg-[var(--bg-subtle)]"
                    style={{
                      borderColor: isTracked ? "var(--accent)" : "var(--border)",
                      backgroundColor: isTracked ? "var(--accent-soft)" : "var(--bg-surface)",
                      color: isTracked ? "var(--accent-text)" : "var(--text-secondary)",
                    }}
                  >
                    {isTracked ? (
                      <BookmarkCheck size={14} aria-hidden="true" />
                    ) : (
                      <Bookmark size={14} aria-hidden="true" />
                    )}
                    <span>追蹤</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
