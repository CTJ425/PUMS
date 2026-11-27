import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownUp, BookmarkCheck, BookmarkPlus, X } from "lucide-react";
import {
  decodePotentials,
  decodeStatChips,
  matchesTargetExtra,
  normalizeExtra,
} from "../../shared/extraKeys.ts";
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
  dict,
  onClose,
  onAddWatchlist,
}: ItemInspectorProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (target) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [target]);

  const [variants, setVariants] = useState<GroupedItem[]>([]);
  const [selectedExtra, setSelectedExtra] = useState<ExtraRecord | null>(null);
  const [listingSort, setListingSort] = useState<"PRICE_ASC" | "PRICE_DESC">("PRICE_ASC");
  const [listings, setListings] = useState<SellerListing[]>([]);
  const [listingsLoading, setListingsLoading] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasNext, setHasNext] = useState(false);

  const [days, setDays] = useState<7 | 30 | 90>(7);
  const [timeseries, setTimeseries] = useState<TimeseriesResponse | null>(null);
  const [snapshots, setSnapshots] = useState<PriceSnapshotSummary[]>([]);
  const [targetInput, setTargetInput] = useState("");
  const [savingWatch, setSavingWatch] = useState(false);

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
    setListingSort("PRICE_ASC");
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
        sort: listingSort,
        size: 20,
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
  }, [target, selectedExtra, normalizedExtra, listingSort]);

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
        if (!controller.signal.aborted) setTimeseries(res);
      })
      .catch(() => {
        if (!controller.signal.aborted) setTimeseries(null);
      });

    return () => controller.abort();
  }, [target, days, selectedExtra]);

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

  if (!target) return null;

  const zhTwName = dict.getZhTwName(target.itemNameKo);
  const iconUrl = dict.getItemIconUrl(target.itemNameKo, target.itemCode);
  const lowestPrice = listings[0]?.price ?? null;
  const latestPoint = timeseries?.points?.[timeseries.points.length - 1] ?? null;
  const spread = formatSpreadPercent(lowestPrice, latestPoint?.medianPrice);
  const points = timeseries?.points ?? [];
  const periodMin = points.length > 0 ? Math.min(...points.map((p) => p.minPrice)) : null;
  const periodMax = points.length > 0 ? Math.max(...points.map((p) => p.maxPrice)) : null;

  const loadMoreListings = async () => {
    if (!nextCursor || !hasNext) return;
    const res = await fetchSellerListings({
      itemCode: target.itemCode,
      itemMainType: target.itemMainType,
      itemSubType: target.itemSubType,
      status: "LISTED",
      sort: listingSort,
      cursor: nextCursor,
      size: 20,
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

  const content = (
    <div className="flex h-full flex-col">
      <div
        className="flex items-start justify-between gap-3 border-b px-4 py-3"
        style={{ borderColor: "var(--border)" }}
      >
        <div className="flex min-w-0 items-center gap-3">
          <div
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded border p-1.5"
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
            <h2 className="truncate text-base font-bold">{zhTwName}</h2>
            <p className="truncate text-xs" style={{ color: "var(--text-secondary)" }}>
              {[
                dict.getDisplaySubtitle(target.itemNameKo, target.itemCode),
                `${target.itemMainType}${target.itemSubType ? ` / ${target.itemSubType}` : ""}`,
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
          className="rounded p-1"
          style={{ color: "var(--text-secondary)" }}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-4 text-sm">
        {/* 1. Watchlist action strip */}
        <form onSubmit={handleTrackSubmit} className="flex flex-wrap items-center gap-2">
          <input
            type="number"
            min={0}
            value={targetInput}
            onChange={(e) => setTargetInput(e.target.value)}
            placeholder={
              matchedWatchItem?.target_price != null
                ? `目前目標 ${matchedWatchItem.target_price}`
                : "目標通知單價（選填）"
            }
            aria-label="目標單價"
            className="tabular-nums flex-1 rounded border px-2.5 py-1 text-xs"
            style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
          />
          <button
            type="submit"
            disabled={savingWatch}
            className="inline-flex items-center gap-1 rounded px-3 py-1 text-xs font-semibold"
            style={{
              backgroundColor: matchedWatchItem ? "var(--positive)" : "var(--accent)",
              color: "var(--accent-ink)",
            }}
          >
            {matchedWatchItem ? (
              <BookmarkCheck size={13} aria-hidden="true" />
            ) : (
              <BookmarkPlus size={13} aria-hidden="true" />
            )}
            <span>{matchedWatchItem ? "更新追蹤" : "加入 Supabase 追蹤"}</span>
          </button>
        </form>

        {/* 2. Price summary benchmark + range rail */}
        <div
          className="rounded border p-3"
          style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
                目前最低單價
              </div>
              <div className="tabular-nums text-xl font-bold" style={{ color: "var(--accent)" }}>
                {lowestPrice != null ? `${formatMesoExact(lowestPrice)} 楓幣` : "目前無符合上架"}
              </div>
            </div>
            {spread && (
              <span
                className="tabular-nums rounded border px-2 py-0.5 text-xs font-semibold"
                style={{
                  borderColor:
                    spread.direction === "down" ? "var(--positive)" : "var(--negative)",
                  color: spread.direction === "down" ? "var(--positive)" : "var(--negative)",
                }}
              >
                較近期日均中位 {spread.label}
              </span>
            )}
          </div>

          {lowestPrice != null && periodMin != null && periodMax != null && (
            <div className="mt-2.5">
              <PriceRangeRail
                currentMin={lowestPrice}
                rangeMin={periodMin}
                rangeMax={periodMax}
                median={latestPoint?.medianPrice}
                targetPrice={matchedWatchItem?.target_price}
              />
            </div>
          )}
        </div>

        {/* 3. Historical price trend chart (moved above seller list per REQ-03) */}
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
                歷史成交行情與快照
              </h3>
              {timeseries?.priceBasis && (
                <span
                  className="rounded border px-1.5 py-0.5 text-[10px]"
                  style={{ borderColor: "var(--border)", color: "var(--text-secondary)" }}
                >
                  {timeseries.priceBasis}
                </span>
              )}
            </div>
            <div className="flex gap-1">
              {([7, 30, 90] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDays(d)}
                  className="rounded border px-2 py-0.5 text-xs font-medium"
                  style={{
                    borderColor: days === d ? "var(--accent)" : "var(--border)",
                    color: days === d ? "var(--accent)" : "var(--text-secondary)",
                  }}
                >
                  {d}天
                </button>
              ))}
            </div>
          </div>

          <TrendChart
            points={points}
            snapshots={snapshots}
            targetPrice={matchedWatchItem?.target_price}
            currentLowestPrice={lowestPrice}
          />
        </section>

        {/* 4. Option variants when equipment has distinct stat combos (REQ-05 toggle filter) */}
        {variants.length > 1 && (
          <section className="space-y-1.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
                裝備素質分組（點擊篩選賣家，共 {variants.length} 組）
              </h3>
              {selectedExtra && (
                <button
                  type="button"
                  onClick={() => setSelectedExtra(null)}
                  className="text-xs underline"
                  style={{ color: "var(--accent)" }}
                >
                  顯示全部在售明細
                </button>
              )}
            </div>
            <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
              {variants.slice(0, 20).map((v, i) => {
                const stats = decodeStatChips(v.itemOption);
                const pot = decodePotentials(v.itemOption);
                const active =
                  JSON.stringify(normalizeExtra(v.itemOption)) === JSON.stringify(normalizedExtra);
                return (
                  <button
                    key={i}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSelectedExtra(active ? null : v.itemOption)}
                    className="flex w-full items-center justify-between gap-2 rounded border px-2.5 py-1.5 text-left text-xs"
                    style={{
                      borderColor: active ? "var(--accent)" : "var(--border)",
                      backgroundColor: active
                        ? "color-mix(in srgb, var(--accent) 10%, transparent)"
                        : "var(--bg-canvas)",
                    }}
                  >
                    <div className="flex flex-wrap gap-1">
                      {pot?.gradeLabel && (
                        <span className="rounded border px-1.5 py-0.5 font-semibold">
                          {pot.gradeLabel}
                        </span>
                      )}
                      {stats.slice(0, 4).map((s) => (
                        <span key={s} style={{ color: "var(--text-secondary)" }}>
                          {s}
                        </span>
                      ))}
                      {pot?.lines.slice(0, 2).map((l, li) => (
                        <span key={li} style={{ color: "var(--accent)" }}>
                          {l}
                        </span>
                      ))}
                      {stats.length === 0 && !pot && <span>基礎無附加選項</span>}
                    </div>
                    <span className="tabular-nums shrink-0 font-bold">
                      {formatMesoCompact(v.minPrice)} ({v.onSaleCount}件)
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* 5. Seller listings sorted PRICE_ASC by default */}
        <section className="space-y-1.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
              在售賣家明細（伺服器端即時排序）
            </h3>
            <button
              type="button"
              onClick={() =>
                setListingSort((s) => (s === "PRICE_ASC" ? "PRICE_DESC" : "PRICE_ASC"))
              }
              className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs font-medium"
              style={{ borderColor: "var(--border)" }}
            >
              <ArrowDownUp size={12} aria-hidden="true" />
              <span>{listingSort === "PRICE_ASC" ? "價格低 → 高" : "價格高 → 低"}</span>
            </button>
          </div>

          <div className="space-y-1.5">
            {listingsLoading ? (
              <div
                className="h-24 animate-pulse rounded"
                style={{ backgroundColor: "var(--bg-subtle)" }}
              />
            ) : listings.length === 0 ? (
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                目前無在售賣單。
              </p>
            ) : (
              listings.map((l, idx) => {
                const statChips = decodeStatChips(l.extra);
                const pot = decodePotentials(l.extra);
                const totalCost = l.price * l.quantity;
                return (
                  <div
                    key={`${l.sellerName}-${l.createdAt}-${idx}`}
                    className="rounded border p-2.5 text-xs"
                    style={{
                      borderColor:
                        idx === 0 && listingSort === "PRICE_ASC"
                          ? "var(--accent)"
                          : "var(--border)",
                      backgroundColor: "var(--bg-canvas)",
                    }}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <div className="flex items-baseline gap-2">
                        <span
                          className="tabular-nums text-sm font-bold"
                          style={{
                            color:
                              idx === 0 && listingSort === "PRICE_ASC"
                                ? "var(--accent)"
                                : "var(--text-primary)",
                          }}
                        >
                          {formatMesoExact(l.price)}
                        </span>
                        {l.quantity > 1 && (
                          <span className="tabular-nums" style={{ color: "var(--text-secondary)" }}>
                            / 每個 · {l.quantity} 個合計 {formatMesoCompact(totalCost)}
                          </span>
                        )}
                      </div>
                      <span style={{ color: "var(--text-secondary)" }}>
                        {l.sellerName} · {formatRelativeTime(l.createdAt)}
                      </span>
                    </div>

                    {(statChips.length > 0 || pot) && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {pot?.gradeLabel && (
                          <span
                            className="rounded border px-1.5 py-0.5 font-semibold"
                            style={{ borderColor: "var(--accent)", color: "var(--accent)" }}
                          >
                            潛能：{pot.gradeLabel}
                          </span>
                        )}
                        {statChips.map((chip) => (
                          <span
                            key={chip}
                            className="rounded border px-1.5 py-0.5"
                            style={{ borderColor: "var(--border)" }}
                          >
                            {chip}
                          </span>
                        ))}
                        {pot?.lines.map((line, li) => (
                          <span
                            key={li}
                            className="rounded border px-1.5 py-0.5"
                            style={{ borderColor: "var(--border)" }}
                          >
                            {line}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}

            {hasNext && (
              <button
                type="button"
                onClick={() => void loadMoreListings()}
                className="w-full rounded border py-1.5 text-xs font-medium"
                style={{ borderColor: "var(--border)" }}
              >
                載入更多賣家明細
              </button>
            )}
          </div>
        </section>

        {/* Seller listings section ends above */}
      </div>
    </div>
  );

  return (
    <dialog
      ref={dialogRef}
      className="inspector-drawer z-50"
      aria-label={`${zhTwName} 價格明細抽屜`}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) onClose();
      }}
    >
      <div className="h-full">{content}</div>
    </dialog>
  );
}
