import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookmarkCheck, BookmarkPlus, X } from "lucide-react";
import { getCategoryLabelZhTw } from "../../shared/categories.ts";
import { matchesTargetExtra, normalizeExtra } from "../../shared/extraKeys.ts";
import { canonicalizeItemKey } from "../../shared/itemKey.ts";
import { computePeriodAvgMedian, toEpochMs } from "../../shared/marketMath.ts";
import type { SelectedOptionFilter } from "../../shared/optionCodes.ts";
import type {
  ExtraRecord,
  GroupedItem,
  PriceSnapshotSummary,
  SellerListing,
  TimeseriesResponse,
  WatchlistItem,
} from "../../shared/types.ts";
import {
  fetchGroupedItemOptions,
  fetchSellerListings,
  fetchTimeseriesStats,
  fetchWatchlistHistory,
} from "../lib/api.ts";
import { upsertBenchmarkEntry } from "../hooks/useBenchmarks.ts";
import type { BilingualDictionary } from "../lib/dictionary.ts";
import {
  formatMesoCompact,
  formatMesoExact,
  formatRelativeTime,
  formatSpreadPercent,
} from "../lib/format.ts";
import { ItemThumb } from "./ItemThumb.tsx";
import { PriceRangeRail } from "./PriceRangeRail.tsx";
import { StatBadges } from "./StatBadges.tsx";
import { TrendChart } from "./TrendChart.tsx";

export interface InspectTarget {
  itemCode: string;
  itemMainType: string;
  itemSubType: string | null;
  itemNameKo: string;
  initialExtra?: ExtraRecord | null;
  initialMinPrice?: number | null;
}

interface ItemInspectorProps {
  target: InspectTarget | null;
  optionFilters: SelectedOptionFilter[];
  watchlistItems: WatchlistItem[];
  escapeBlocked?: boolean;
  dict: BilingualDictionary;
  onClose: () => void;
  onAddWatchlist: (payload: {
    item_code: string;
    item_main_type: string;
    item_sub_type: string | null;
    item_name_ko: string;
    item_name_zhtw: string | null;
    extra_filter: Record<string, string>;
    target_price: number | null;
  }) => Promise<boolean>;
}

export function ItemInspector({
  target,
  optionFilters,
  watchlistItems,
  escapeBlocked = false,
  dict,
  onClose,
  onAddWatchlist,
}: ItemInspectorProps) {
  const targetKey = useMemo(() => {
    if (!target) return "";
    return canonicalizeItemKey(
      target.itemMainType,
      target.itemSubType,
      target.itemCode,
      normalizeExtra(target.initialExtra ?? null),
    );
  }, [target]);

  const [variants, setVariants] = useState<GroupedItem[]>([]);
  const [selectedExtraState, setSelectedExtraState] = useState<{
    key: string;
    extra: ExtraRecord | null;
  }>({ key: "", extra: null });
  const selectedExtra =
    selectedExtraState.key === targetKey
      ? selectedExtraState.extra
      : (target?.initialExtra ?? null);
  const setSelectedExtra = useCallback(
    (extra: ExtraRecord | null) => {
      setSelectedExtraState({ key: targetKey, extra });
    },
    [targetKey],
  );

  const [sellerSortMode, setSellerSortMode] = useState<"PRICE_ASC" | "LATEST">("PRICE_ASC");
  const [listings, setListings] = useState<SellerListing[]>([]);
  const [listingsLoading, setListingsLoading] = useState(false);
  const [loadingMoreListings, setLoadingMoreListings] = useState(false);
  const [listingsError, setListingsError] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasNext, setHasNext] = useState(false);

  const [days, setDays] = useState<7 | 30 | 90>(30);
  const [timeseries, setTimeseries] = useState<TimeseriesResponse | null>(null);
  const [timeseriesLoading, setTimeseriesLoading] = useState(false);
  const [timeseriesError, setTimeseriesError] = useState<string | null>(null);
  const [timeseriesRetryTick, setTimeseriesRetryTick] = useState(0);
  const [snapshots, setSnapshots] = useState<PriceSnapshotSummary[]>([]);
  const [targetInput, setTargetInput] = useState("");
  const [savingWatch, setSavingWatch] = useState(false);
  const [mobileSection, setMobileSection] = useState<"listings" | "trend">("listings");
  const [isModalDrawer, setIsModalDrawer] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 1199px)").matches : false,
  );
  const loadMoreAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const mql = window.matchMedia("(max-width: 1199px)");
    const onChange = (e: MediaQueryListEvent) => setIsModalDrawer(e.matches);
    setIsModalDrawer(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (!target || escapeBlocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [target, escapeBlocked, onClose]);

  useEffect(() => {
    if (!target) {
      setVariants([]);
      setListings([]);
      setTimeseries(null);
      setTimeseriesError(null);
      setSnapshots([]);
      setTargetInput("");
      setListingsError(null);
      return;
    }
    const controller = new AbortController();
    setSellerSortMode("PRICE_ASC");
    setTargetInput("");
    setListingsError(null);
    setTimeseriesError(null);
    setVariants([]);
    setListings([]);
    setTimeseries(null);
    setSnapshots([]);

    void fetchGroupedItemOptions(
      {
        itemCode: target.itemCode,
        itemMainType: target.itemMainType,
        itemSubType: target.itemSubType,
        size: 100,
        options: optionFilters,
      },
      controller.signal,
    )
      .then((res) => {
        if (controller.signal.aborted) return;
        const sorted = res.items.toSorted((a, b) => a.minPrice - b.minPrice);
        setVariants(sorted);
        if (!target.initialExtra && sorted.length === 1 && sorted[0].itemOption) {
          setSelectedExtraState({ key: targetKey, extra: sorted[0].itemOption });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setVariants([]);
      });

    return () => controller.abort();
  }, [target, targetKey, optionFilters]);

  const normalizedExtra = useMemo(() => normalizeExtra(selectedExtra), [selectedExtra]);

  useEffect(() => {
    if (!target) return;
    loadMoreAbortRef.current?.abort();
    setLoadingMoreListings(false);
    const controller = new AbortController();
    setListingsLoading(true);
    setListingsError(null);
    void fetchSellerListings(
      {
        itemCode: target.itemCode,
        itemMainType: target.itemMainType,
        itemSubType: target.itemSubType,
        status: "LISTED",
        sort: "PRICE_ASC",
        size: 40,
        extra: selectedExtra,
      },
      controller.signal,
    )
      .then((res) => {
        if (controller.signal.aborted) return;
        const filtered =
          Object.keys(normalizedExtra).length > 0
            ? res.items.filter((l) => matchesTargetExtra(l.extra, normalizedExtra))
            : res.items;
        setListings(filtered);
        setHasNext(res.hasNext);
        setNextCursor(res.nextCursor);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setListings([]);
        setListingsError(err instanceof Error ? err.message : "載入賣家明細失敗");
      })
      .finally(() => {
        if (!controller.signal.aborted) setListingsLoading(false);
      });

    return () => {
      controller.abort();
      loadMoreAbortRef.current?.abort();
    };
  }, [target, selectedExtra, normalizedExtra]);

  useEffect(() => {
    if (!target) return;
    const controller = new AbortController();
    setTimeseriesLoading(true);
    setTimeseriesError(null);
    void fetchTimeseriesStats(
      {
        itemCode: target.itemCode,
        itemMainType: target.itemMainType,
        itemSubType: target.itemSubType,
        days,
        extra: selectedExtra,
      },
      controller.signal,
    )
      .then((res) => {
        if (controller.signal.aborted) return;
        setTimeseries(res);
        setTimeseriesError(null);
        if (days === 30) {
          const summary = computePeriodAvgMedian(res.points);
          upsertBenchmarkEntry(
            {
              itemCode: target.itemCode,
              itemMainType: target.itemMainType,
              itemSubType: target.itemSubType,
              extra: selectedExtra,
            },
            {
              avgPrice30d: summary.avgPrice,
              sampleDays: summary.sampleDays,
            },
          );
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setTimeseries(null);
          setTimeseriesError(
            err instanceof Error ? err.message : "無法載入歷史均價資料（上游可能暫時限流）",
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setTimeseriesLoading(false);
      });

    return () => controller.abort();
  }, [target, days, selectedExtra, timeseriesRetryTick]);

  const currentItemKey = useMemo(() => {
    if (!target) return "";
    return canonicalizeItemKey(
      target.itemMainType,
      target.itemSubType,
      target.itemCode,
      normalizedExtra,
    );
  }, [target, normalizedExtra]);

  const matchedWatchItem = useMemo(
    () => watchlistItems.find((w) => w.item_key === currentItemKey) ?? null,
    [watchlistItems, currentItemKey],
  );

  useEffect(() => {
    setTargetInput(
      matchedWatchItem?.target_price != null ? String(matchedWatchItem.target_price) : "",
    );
  }, [matchedWatchItem?.id, matchedWatchItem?.target_price]);

  useEffect(() => {
    if (!matchedWatchItem) {
      setSnapshots([]);
      return;
    }
    let cancelled = false;
    const historyDays = days === 90 ? 30 : days;
    void fetchWatchlistHistory(matchedWatchItem.id, historyDays)
      .then((res) => {
        if (!cancelled) setSnapshots(res.snapshots);
      })
      .catch(() => {
        if (!cancelled) setSnapshots([]);
      });
    return () => {
      cancelled = true;
    };
  }, [matchedWatchItem, days]);

  const sortedListings = useMemo(() => {
    if (sellerSortMode === "LATEST") {
      return listings.toSorted((a, b) => {
        const va = toEpochMs(a.createdAt);
        const vb = toEpochMs(b.createdAt);
        return (Number.isFinite(vb) ? vb : 0) - (Number.isFinite(va) ? va : 0);
      });
    }
    return listings.toSorted((a, b) => a.price - b.price);
  }, [listings, sellerSortMode]);

  if (!target) return null;

  const zhTwName = dict.getZhTwName(target.itemNameKo);
  const iconUrl = dict.getItemIconUrl(target.itemNameKo, target.itemCode);
  const lowestListing = listings.reduce<SellerListing | null>(
    (best, cur) => (!best || cur.price < best.price ? cur : best),
    null,
  );
  const effectiveLowestPrice =
    lowestListing?.price ??
    (!selectedExtra && target.initialMinPrice != null ? target.initialMinPrice : null);
  const lowestPrice = effectiveLowestPrice;

  // Strict period weighted average shared 1:1 with /api/market/benchmarks (Option A parity)
  const points = timeseries?.points ?? [];
  const periodStats = computePeriodAvgMedian(points);
  const periodAvgMedian = periodStats.avgPrice;

  const spread = formatSpreadPercent(lowestPrice, periodAvgMedian);
  const periodMin = points.length > 0 ? Math.min(...points.map((p) => p.minPrice)) : null;
  const periodMax = points.length > 0 ? Math.max(...points.map((p) => p.maxPrice)) : null;

  const showVariantSection =
    variants.length > 1 ||
    (variants.length === 1 && Object.keys(normalizeExtra(variants[0].itemOption)).length > 0);

  const loadMoreListings = async () => {
    if (!nextCursor || !hasNext || loadingMoreListings) return;
    loadMoreAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    setLoadingMoreListings(true);
    setListingsError(null);
    try {
      const res = await fetchSellerListings(
        {
          itemCode: target.itemCode,
          itemMainType: target.itemMainType,
          itemSubType: target.itemSubType,
          status: "LISTED",
          sort: "PRICE_ASC",
          cursor: nextCursor,
          size: 40,
          extra: selectedExtra,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const filtered =
        Object.keys(normalizedExtra).length > 0
          ? res.items.filter((l) => matchesTargetExtra(l.extra, normalizedExtra))
          : res.items;
      setListings((prev) => [...prev, ...filtered]);
      setHasNext(res.hasNext);
      setNextCursor(res.nextCursor);
    } catch (err) {
      if (!controller.signal.aborted) {
        setListingsError(err instanceof Error ? err.message : "載入更多賣家失敗");
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoadingMoreListings(false);
      }
    }
  };

  const handleTrackSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingWatch(true);
    const parsed = targetInput.trim() === "" ? null : Number(targetInput.trim());
    await onAddWatchlist({
      item_code: target.itemCode,
      item_main_type: target.itemMainType,
      item_sub_type: target.itemSubType,
      item_name_ko: target.itemNameKo,
      item_name_zhtw: zhTwName,
      extra_filter: normalizedExtra,
      target_price:
        parsed != null && Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : null,
    });
    setSavingWatch(false);
  };

  const renderSpreadText = () => {
    if (!spread) return null;
    if (spread.direction === "down") {
      return `低於均價 ${spread.label.replace("-", "")}`;
    }
    if (spread.direction === "up") {
      return `高於均價 ${spread.label}`;
    }
    return "與均價持平";
  };

  return (
    <>
      <div
        className="inspector-backdrop"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        data-testid="item-inspector"
        role={isModalDrawer ? "dialog" : undefined}
        aria-modal={isModalDrawer ? "true" : undefined}
        aria-label={`${zhTwName} 商品明細與行情`}
        className="inspector-panel"
      >
        {/* Mobile bottom-sheet drag handle */}
        <div className="flex justify-center pt-2 sm:hidden" aria-hidden="true">
          <span
            className="h-1 w-10 rounded-full"
            style={{ backgroundColor: "var(--border-strong)" }}
          />
        </div>

        {/* 1. Compact Header + Inline Joined Target Track Bar */}
        <div className="border-b p-3.5" style={{ borderColor: "var(--border)" }}>
          <div className="flex items-start justify-between gap-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <ItemThumb src={iconUrl} alt={zhTwName} sizeClass="h-11 w-11" />
              <div className="min-w-0">
                <h2 className="truncate text-base font-bold" style={{ color: "var(--text-primary)" }}>
                  {zhTwName}
                </h2>
                <p className="truncate text-xs" style={{ color: "var(--text-secondary)" }}>
                  {[
                    dict.getDisplaySubtitle(target.itemNameKo, target.itemCode),
                    [
                      getCategoryLabelZhTw({
                        value: target.itemMainType,
                        label: target.itemMainType,
                      }),
                      target.itemSubType
                        ? getCategoryLabelZhTw({
                            value: target.itemSubType,
                            label: target.itemSubType,
                          })
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" / "),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="關閉道具明細"
              className="rounded-md p-1 transition-colors hover:bg-[var(--bg-subtle)]"
              style={{ color: "var(--text-secondary)" }}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>

          <form
            onSubmit={handleTrackSubmit}
            className="mt-3 flex overflow-hidden rounded-lg border"
            style={{ borderColor: "var(--border-strong)" }}
          >
            <input
              type="number"
              min={0}
              value={targetInput}
              onChange={(e) => setTargetInput(e.target.value)}
              placeholder={
                matchedWatchItem?.target_price != null
                  ? `目標價 ${formatMesoExact(matchedWatchItem.target_price)}`
                  : "價格警報目標 (選填)"
              }
              aria-label="價格警報目標"
              className="tabular-nums min-w-0 flex-1 px-2.5 py-1.5 text-xs focus:outline-none"
              style={{
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-primary)",
              }}
            />
            <button
              type="submit"
              disabled={savingWatch}
              className="inline-flex shrink-0 items-center gap-1 px-3 py-1.5 text-xs font-semibold transition-opacity disabled:opacity-60"
              style={{
                backgroundColor: matchedWatchItem ? "var(--positive)" : "var(--accent-cta)",
                color: "var(--accent-ink)",
              }}
            >
              {matchedWatchItem ? (
                <BookmarkCheck size={13} aria-hidden="true" />
              ) : (
                <BookmarkPlus size={13} aria-hidden="true" />
              )}
              <span>{matchedWatchItem ? "更新追蹤" : "加入追蹤"}</span>
            </button>
          </form>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 space-y-4 overflow-y-auto p-3.5 text-sm">
          {/* 2. Price Summary Card with Persistent Historical Average Comparison */}
          <div
            className="space-y-2.5 rounded-lg border p-3"
            style={{
              borderColor: "var(--border)",
              backgroundColor: "var(--bg-canvas)",
            }}
          >
            <div>
              <div className="text-[11px] font-medium" style={{ color: "var(--text-secondary)" }}>
                目前最低單價
              </div>
              <div
                className="tabular-nums text-xl font-bold leading-snug"
                style={{ color: "var(--accent-text)" }}
              >
                {lowestPrice != null
                  ? `${formatMesoExact(lowestPrice)} 楓幣`
                  : listingsLoading
                    ? "讀取最低單價中…"
                    : "目前無符合上架"}
              </div>
            </div>

            {/* Persistent Historical Avg Benchmark (strictly scoped to selected roll + days) */}
            <div
              data-testid="historical-avg-box"
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-xs"
              style={{
                borderColor: "var(--border)",
                backgroundColor: "var(--bg-surface)",
              }}
            >
              {timeseriesLoading ? (
                <span style={{ color: "var(--text-secondary)" }}>
                  讀取近 {days} 天歷史均價中…
                </span>
              ) : timeseriesError ? (
                <div className="flex w-full items-center justify-between gap-2">
                  <span style={{ color: "var(--negative)" }}>
                    歷史均價載入失敗（上游限流或連線異常）
                  </span>
                  <button
                    type="button"
                    onClick={() => setTimeseriesRetryTick((t) => t + 1)}
                    className="shrink-0 rounded border px-2 py-0.5 text-[11px] font-semibold hover:bg-[var(--bg-subtle)]"
                    style={{ borderColor: "var(--border)", color: "var(--accent-text)" }}
                  >
                    重試
                  </button>
                </div>
              ) : periodAvgMedian != null ? (
                <>
                  <div className="tabular-nums">
                    <span style={{ color: "var(--text-secondary)" }}>
                      近 {days} 天歷史均價{" "}
                    </span>
                    <span className="font-bold" style={{ color: "var(--text-primary)" }}>
                      {formatMesoCompact(periodAvgMedian)}
                    </span>
                    {periodAvgMedian >= 1e4 && (
                      <span
                        className="ml-1 text-[11px]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        ({formatMesoExact(periodAvgMedian)})
                      </span>
                    )}
                  </div>
                  {spread && (
                    <span
                      className="tabular-nums rounded-md px-2 py-0.5 text-[11px] font-bold"
                      style={{
                        backgroundColor:
                          spread.direction === "down"
                            ? "var(--positive-soft)"
                            : spread.direction === "up"
                              ? "var(--negative-soft)"
                              : "var(--bg-subtle)",
                        color:
                          spread.direction === "down"
                            ? "var(--positive-ink)"
                            : spread.direction === "up"
                              ? "var(--negative)"
                              : "var(--text-secondary)",
                      }}
                    >
                      {renderSpreadText()}
                    </span>
                  )}
                </>
              ) : (
                <span style={{ color: "var(--text-secondary)" }}>
                  近 {days} 天歷史均價：此素質組合尚無成交紀錄
                </span>
              )}
            </div>

            {lowestPrice != null && periodMin != null && periodMax != null && periodMax > periodMin && (
              <PriceRangeRail
                currentMin={lowestPrice}
                rangeMin={periodMin}
                rangeMax={periodMax}
                median={periodAvgMedian}
                targetPrice={matchedWatchItem?.target_price}
              />
            )}
          </div>

          {/* Mobile Segmented Tab Switcher (prevents endless scrolling on phones) */}
          <div
            className="grid grid-cols-2 rounded-lg p-0.5 sm:hidden"
            style={{ backgroundColor: "var(--bg-subtle)" }}
            role="tablist"
            aria-label="詳情檢視切換"
          >
            {(
              [
                { id: "listings" as const, label: `賣家清單 (${sortedListings.length})` },
                { id: "trend" as const, label: `歷史走勢 (${days}天)` },
              ] as const
            ).map((tab) => {
              const active = mobileSection === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setMobileSection(tab.id)}
                  className="rounded-md py-1.5 text-xs font-semibold transition-all"
                  style={{
                    backgroundColor: active ? "var(--bg-surface)" : "transparent",
                    color: active ? "var(--text-primary)" : "var(--text-secondary)",
                    boxShadow: active ? "0 1px 2px rgba(0, 0, 0, 0.08)" : "none",
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* 3. Historical Chart (7天 | 30天 | 90天 segmented pill) */}
          <section className={mobileSection === "trend" ? "space-y-2" : "hidden space-y-2 sm:block"}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold" style={{ color: "var(--text-primary)" }}>
                歷史成交行情與快照
              </h3>
              <div
                className="flex rounded-lg p-0.5"
                style={{ backgroundColor: "var(--bg-subtle)" }}
                role="group"
                aria-label="走勢天數切換"
              >
                {([7, 30, 90] as const).map((d) => {
                  const active = days === d;
                  return (
                    <button
                      key={d}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setDays(d)}
                      className="rounded-md px-2 py-0.5 text-[11px] font-semibold transition-all"
                      style={{
                        backgroundColor: active ? "var(--bg-surface)" : "transparent",
                        color: active ? "var(--text-primary)" : "var(--text-secondary)",
                        boxShadow: active ? "0 1px 2px rgba(0, 0, 0, 0.08)" : "none",
                      }}
                    >
                      {d}天
                    </button>
                  );
                })}
              </div>
            </div>

            <TrendChart
              points={points}
              snapshots={snapshots}
              targetPrice={matchedWatchItem?.target_price}
              currentLowestPrice={lowestPrice}
            />
          </section>

          {/* 4. Equipment Stat Grouping */}
          {showVariantSection && (
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold" style={{ color: "var(--text-primary)" }}>
                  裝備素質分組（點擊篩選賣家）
                </h3>
                {selectedExtra && (
                  <button
                    type="button"
                    onClick={() => setSelectedExtra(null)}
                    className="text-[11px] font-medium hover:underline"
                    style={{ color: "var(--accent-text)" }}
                  >
                    顯示全部
                  </button>
                )}
              </div>
              <div className="flex gap-2 overflow-x-auto pb-1.5">
                {variants.slice(0, 20).map((v, i) => {
                  const active =
                    JSON.stringify(normalizeExtra(v.itemOption)) ===
                    JSON.stringify(normalizedExtra);
                  return (
                    <button
                      key={i}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setSelectedExtra(active ? null : v.itemOption)}
                      className="flex min-w-[148px] max-w-[190px] shrink-0 flex-col justify-between gap-1.5 rounded-lg p-2 text-left transition-colors"
                      style={{
                        border: active
                          ? "1.5px solid var(--accent)"
                          : "1px solid var(--border)",
                        backgroundColor: active ? "var(--accent-soft)" : "var(--bg-surface)",
                      }}
                    >
                      <StatBadges
                        extra={v.itemOption}
                        maxStats={3}
                        maxPotentials={2}
                        fallbackCategoryLabel="基礎無附加選項"
                      />
                      <div className="flex items-baseline justify-between gap-1 pt-0.5 tabular-nums">
                        <span
                          className="text-xs font-bold"
                          style={{ color: active ? "var(--accent-text)" : "var(--text-primary)" }}
                        >
                          {formatMesoCompact(v.minPrice)}
                        </span>
                        <span className="text-[10px]" style={{ color: "var(--text-secondary)" }}>
                          {v.onSaleCount} 件
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* 5. Seller Listings */}
          <section className={mobileSection === "listings" ? "space-y-2" : "hidden space-y-2 sm:block"}>
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold" style={{ color: "var(--text-primary)" }}>
                  在售賣家明細
                </h3>
                {sellerSortMode === "LATEST" && listings.length > 0 && (
                  <p className="text-[10px]" style={{ color: "var(--text-secondary)" }}>
                    目前排序僅含最低價前 {listings.length} 筆賣單
                  </p>
                )}
              </div>
              <div
                className="flex rounded-lg p-0.5"
                style={{ backgroundColor: "var(--bg-subtle)" }}
                role="group"
                aria-label="賣家排序切換"
              >
                {([
                  { id: "PRICE_ASC" as const, label: "單價低→高" },
                  { id: "LATEST" as const, label: "最新上架" },
                ]).map((opt) => {
                  const active = sellerSortMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setSellerSortMode(opt.id)}
                      className="rounded-md px-2 py-0.5 text-[11px] font-semibold transition-all"
                      style={{
                        backgroundColor: active ? "var(--bg-surface)" : "transparent",
                        color: active ? "var(--text-primary)" : "var(--text-secondary)",
                        boxShadow: active ? "0 1px 2px rgba(0, 0, 0, 0.08)" : "none",
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              {listingsError && (
                <div
                  role="alert"
                  className="rounded-lg border px-2.5 py-1.5 text-xs font-medium"
                  style={{
                    borderColor: "var(--negative)",
                    backgroundColor: "var(--negative-soft)",
                    color: "var(--negative)",
                  }}
                >
                  {listingsError}
                </div>
              )}
              {listingsLoading ? (
                <div
                  className="h-24 animate-pulse rounded-lg"
                  style={{ backgroundColor: "var(--bg-subtle)" }}
                />
              ) : sortedListings.length === 0 ? (
                <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                  {hasNext
                    ? "目前頁次無符合此潛能／結晶組合之賣單，請點擊下方按鈕繼續載入。"
                    : "目前無在售賣單。"}
                </p>
              ) : (
                sortedListings.map((l, idx) => {
                  const isCheapestListing = lowestPrice != null && l.price === lowestPrice;
                  const totalCost = l.price * l.quantity;
                  return (
                    <div
                      key={`${l.sellerName}-${l.createdAt}-${idx}`}
                      className="space-y-1.5 rounded-lg p-2.5 text-xs"
                      style={{
                        border: isCheapestListing
                          ? "1.5px solid var(--accent)"
                          : "1px solid var(--border)",
                        backgroundColor: isCheapestListing
                          ? "var(--accent-soft)"
                          : "var(--bg-surface)",
                      }}
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <div className="flex flex-wrap items-baseline gap-1.5">
                          <span
                            className="tabular-nums text-sm font-bold"
                            style={{
                              color: isCheapestListing ? "var(--accent-text)" : "var(--text-primary)",
                            }}
                          >
                            {formatMesoExact(l.price)}
                          </span>
                          {isCheapestListing && (
                            <span
                              className="rounded px-1.5 py-0.5 text-[10px] font-bold"
                              style={{
                                backgroundColor: "var(--accent-cta)",
                                color: "var(--accent-ink)",
                              }}
                            >
                              最低價
                            </span>
                          )}
                          {l.quantity > 1 && (
                            <span
                              className="tabular-nums text-[11px]"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              ×{l.quantity} (共 {formatMesoCompact(totalCost)})
                            </span>
                          )}
                        </div>
                        <span
                          className="shrink-0 text-[11px]"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {l.sellerName} · {formatRelativeTime(l.createdAt)}
                        </span>
                      </div>

                      <StatBadges extra={l.extra} maxStats={5} maxPotentials={3} />
                    </div>
                  );
                })
              )}
            </div>

            {hasNext && (
              <button
                type="button"
                disabled={loadingMoreListings}
                onClick={() => void loadMoreListings()}
                className="w-full rounded-lg border py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-60"
                style={{
                  borderColor: "var(--border)",
                  color: "var(--text-secondary)",
                }}
              >
                {loadingMoreListings ? "載入中…" : "載入更多在售賣家"}
              </button>
            )}
          </section>
        </div>
      </aside>
    </>
  );
}
