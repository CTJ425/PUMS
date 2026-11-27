import { useEffect, useMemo, useState } from "react";
import { BookmarkCheck, BookmarkPlus, X } from "lucide-react";
import { getCategoryLabelZhTw } from "../../shared/categories.ts";
import { matchesTargetExtra, normalizeExtra } from "../../shared/extraKeys.ts";
import { canonicalizeItemKey } from "../../shared/itemKey.ts";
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
import type { BilingualDictionary } from "../lib/dictionary.ts";
import {
  formatMesoCompact,
  formatMesoExact,
  formatRelativeTime,
  formatSpreadPercent,
} from "../lib/format.ts";
import { PriceRangeRail } from "./PriceRangeRail.tsx";
import { StatBadges } from "./StatBadges.tsx";
import { TrendChart } from "./TrendChart.tsx";

export interface InspectTarget {
  itemCode: string;
  itemMainType: string;
  itemSubType: string | null;
  itemNameKo: string;
  initialExtra?: ExtraRecord | null;
}

interface ItemInspectorProps {
  target: InspectTarget | null;
  optionFilters: SelectedOptionFilter[];
  watchlistItems: WatchlistItem[];
  dict: BilingualDictionary;
  onClose: () => void;
  onMedianLoaded?: (itemCode: string, medianPrice: number) => void;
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

const KST_OFFSET_MS = 9 * 3600 * 1000;

function toEpochMs(isoOrEpoch: string | number | null | undefined): number {
  if (!isoOrEpoch) return 0;
  const isNumeric =
    typeof isoOrEpoch === "number" ||
    (typeof isoOrEpoch === "string" && /^\d+$/.test(isoOrEpoch));
  let ts = isNumeric ? Number(isoOrEpoch) : Date.parse(String(isoOrEpoch));
  if (!Number.isFinite(ts)) return 0;
  const now = Date.now();
  if (isNumeric && ts - now > 60_000 && ts - now <= 10 * 3600 * 1000) {
    ts -= KST_OFFSET_MS;
  }
  return ts;
}

export function ItemInspector({
  target,
  optionFilters,
  watchlistItems,
  dict,
  onClose,
  onMedianLoaded,
  onAddWatchlist,
}: ItemInspectorProps) {
  const [variants, setVariants] = useState<GroupedItem[]>([]);
  const [selectedExtra, setSelectedExtra] = useState<ExtraRecord | null>(null);
  const [sellerSortMode, setSellerSortMode] = useState<"PRICE_ASC" | "LATEST">("PRICE_ASC");
  const [listings, setListings] = useState<SellerListing[]>([]);
  const [listingsLoading, setListingsLoading] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasNext, setHasNext] = useState(false);

  const [days, setDays] = useState<7 | 30 | 90>(30);
  const [timeseries, setTimeseries] = useState<TimeseriesResponse | null>(null);
  const [snapshots, setSnapshots] = useState<PriceSnapshotSummary[]>([]);
  const [targetInput, setTargetInput] = useState("");
  const [savingWatch, setSavingWatch] = useState(false);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [target, onClose]);

  useEffect(() => {
    if (!target) {
      setVariants([]);
      setListings([]);
      setTimeseries(null);
      setSnapshots([]);
      return;
    }
    const controller = new AbortController();
    setSelectedExtra(target.initialExtra ?? null);
    setSellerSortMode("PRICE_ASC");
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
          setSelectedExtra(sorted[0].itemOption);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setVariants([]);
      });

    return () => controller.abort();
  }, [target, optionFilters]);

  const normalizedExtra = useMemo(() => normalizeExtra(selectedExtra), [selectedExtra]);

  useEffect(() => {
    if (!target) return;
    const controller = new AbortController();
    setListingsLoading(true);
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
      .catch(() => {
        if (!controller.signal.aborted) setListings([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setListingsLoading(false);
      });

    return () => controller.abort();
  }, [target, selectedExtra, normalizedExtra]);

  useEffect(() => {
    if (!target) return;
    const controller = new AbortController();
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
        const latest = res.points?.[res.points.length - 1];
        if (latest?.medianPrice && latest.medianPrice > 0) {
          onMedianLoaded?.(target.itemCode, latest.medianPrice);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setTimeseries(null);
      });

    return () => controller.abort();
  }, [target, days, selectedExtra, onMedianLoaded]);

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
    if (!matchedWatchItem) {
      setSnapshots([]);
      return;
    }
    const historyDays = days === 90 ? 30 : days;
    void fetchWatchlistHistory(matchedWatchItem.id, historyDays)
      .then((res) => setSnapshots(res.snapshots))
      .catch(() => setSnapshots([]));
  }, [matchedWatchItem, days]);

  const sortedListings = useMemo(() => {
    if (sellerSortMode === "LATEST") {
      return listings.toSorted((a, b) => toEpochMs(b.createdAt) - toEpochMs(a.createdAt));
    }
    return listings.toSorted((a, b) => a.price - b.price);
  }, [listings, sellerSortMode]);

  if (!target) return null;

  const zhTwName = dict.getZhTwName(target.itemNameKo);
  const iconUrl = dict.getItemIconUrl(target.itemNameKo, target.itemCode);
  const lowestPrice = listings[0]?.price ?? null;
  const points = timeseries?.points ?? [];
  const latestPoint = points[points.length - 1] ?? null;
  const spread = formatSpreadPercent(lowestPrice, latestPoint?.medianPrice);
  const periodMin = points.length > 0 ? Math.min(...points.map((p) => p.minPrice)) : null;
  const periodMax = points.length > 0 ? Math.max(...points.map((p) => p.maxPrice)) : null;

  const showVariantSection =
    variants.length > 1 ||
    (variants.length === 1 && Object.keys(normalizeExtra(variants[0].itemOption)).length > 0);

  const loadMoreListings = async () => {
    if (!nextCursor || !hasNext) return;
    const res = await fetchSellerListings({
      itemCode: target.itemCode,
      itemMainType: target.itemMainType,
      itemSubType: target.itemSubType,
      status: "LISTED",
      sort: "PRICE_ASC",
      cursor: nextCursor,
      size: 40,
      extra: selectedExtra,
    });
    const filtered =
      Object.keys(normalizedExtra).length > 0
        ? res.items.filter((l) => matchesTargetExtra(l.extra, normalizedExtra))
        : res.items;
    setListings((prev) => [...prev, ...filtered]);
    setHasNext(res.hasNext);
    setNextCursor(res.nextCursor);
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
      target_price: parsed != null && Number.isFinite(parsed) ? parsed : null,
    });
    setSavingWatch(false);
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
        aria-label={`${zhTwName} 商品明細與行情`}
        className="inspector-panel"
      >
        {/* 1. Compact Header + Inline Joined Target Track Bar */}
        <div className="border-b p-3.5" style={{ borderColor: "var(--border)" }}>
          <div className="flex items-start justify-between gap-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <div
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border p-1.5"
                style={{
                  borderColor: "var(--border)",
                  backgroundColor: "var(--bg-canvas)",
                }}
              >
                <img
                  src={iconUrl}
                  alt={zhTwName}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-contain"
                />
              </div>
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
                backgroundColor: matchedWatchItem ? "var(--positive)" : "#F97316",
                color: "#FFFFFF",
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
          {/* 2. Price Summary Card */}
          <div
            className="rounded-lg border p-3"
            style={{
              borderColor: "var(--border)",
              backgroundColor: "var(--bg-canvas)",
            }}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="text-[11px] font-medium" style={{ color: "var(--text-secondary)" }}>
                  目前最低單價
                </div>
                <div
                  className="tabular-nums text-xl font-bold leading-snug"
                  style={{ color: "#F97316" }}
                >
                  {lowestPrice != null ? `${formatMesoExact(lowestPrice)} 楓幣` : "目前無符合上架"}
                </div>
              </div>
              {spread && (
                <span
                  className="tabular-nums rounded-md px-2 py-0.5 text-[11px] font-semibold"
                  style={{
                    backgroundColor:
                      spread.direction === "down"
                        ? "var(--positive-soft)"
                        : "color-mix(in srgb, var(--negative) 12%, transparent)",
                    color: spread.direction === "down" ? "var(--positive)" : "var(--negative)",
                  }}
                >
                  較近期日均中位 {spread.label}
                </span>
              )}
            </div>

            {lowestPrice != null && periodMin != null && periodMax != null && (
              <div className="mt-2.5 space-y-1">
                <PriceRangeRail
                  currentMin={lowestPrice}
                  rangeMin={periodMin}
                  rangeMax={periodMax}
                  median={latestPoint?.medianPrice}
                  targetPrice={matchedWatchItem?.target_price}
                />
                <div
                  className="flex justify-between text-[10px] tabular-nums"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <span>低 {formatMesoCompact(periodMin)}</span>
                  <span>高 {formatMesoCompact(periodMax)}</span>
                </div>
              </div>
            )}
          </div>

          {/* 3. Historical Chart (7天 | 30天 | 90天 segmented pill) */}
          <section className="space-y-2">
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

          {/* 4. Equipment Stat Grouping (horizontal compact cards) */}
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

          {/* 5. Seller Listings (單價低→高 | 最新上架 segmented toggle) */}
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold" style={{ color: "var(--text-primary)" }}>
                在售賣家明細
              </h3>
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
              {listingsLoading ? (
                <div
                  className="h-24 animate-pulse rounded-lg"
                  style={{ backgroundColor: "var(--bg-subtle)" }}
                />
              ) : sortedListings.length === 0 ? (
                <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                  目前無在售賣單。
                </p>
              ) : (
                sortedListings.map((l, idx) => {
                  const isLowestCard = idx === 0 && sellerSortMode === "PRICE_ASC";
                  const totalCost = l.price * l.quantity;
                  return (
                    <div
                      key={`${l.sellerName}-${l.createdAt}-${idx}`}
                      className="space-y-1.5 rounded-lg p-2.5 text-xs"
                      style={{
                        border: isLowestCard
                          ? "1.5px solid var(--accent)"
                          : "1px solid var(--border)",
                        backgroundColor: isLowestCard
                          ? "var(--accent-soft)"
                          : "var(--bg-surface)",
                      }}
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <div className="flex flex-wrap items-baseline gap-1.5">
                          <span
                            className="tabular-nums text-sm font-bold"
                            style={{
                              color: isLowestCard ? "var(--accent-text)" : "var(--text-primary)",
                            }}
                          >
                            {formatMesoExact(l.price)}
                          </span>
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
                onClick={() => void loadMoreListings()}
                className="w-full rounded-lg border py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-subtle)]"
                style={{
                  borderColor: "var(--border)",
                  color: "var(--text-secondary)",
                }}
              >
                載入更多在售賣家
              </button>
            )}
          </section>
        </div>
      </aside>
    </>
  );
}
