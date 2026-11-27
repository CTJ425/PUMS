import { useMemo, useRef } from "react";
import { Bookmark, BookmarkCheck, RefreshCw, RotateCcw } from "lucide-react";
import { getCategoryLabelZhTw } from "../../shared/categories.ts";
import { canonicalizeItemKey } from "../../shared/itemKey.ts";
import type { GroupedItem } from "../../shared/types.ts";
import {
  benchmarkKeyOf,
  retryRateLimitedBenchmarks,
  useBenchmarks,
  useVisibleBenchmarkKeys,
} from "../hooks/useBenchmarks.ts";
import type { SortDirection, TableSortColumn } from "../hooks/useMarketSearch.ts";
import type { BilingualDictionary } from "../lib/dictionary.ts";
import { formatMesoCompact, formatMesoExact } from "../lib/format.ts";
import { AvgSpreadBadge } from "./AvgSpreadBadge.tsx";
import { ItemThumb } from "./ItemThumb.tsx";
import { StatBadges } from "./StatBadges.tsx";

export interface FilterChipItem {
  id: string;
  label: string;
  onRemove: () => void;
}

interface MarketCardListProps {
  items: GroupedItem[];
  loading: boolean;
  loadingMore: boolean;
  hasNext: boolean;
  requiresSubtype: boolean;
  isLeafCategorySelected: boolean;
  selectedItemKey: string | null;
  watchlistKeySet: ReadonlySet<string>;
  filterChips: FilterChipItem[];
  onClearAllFilters: () => void;
  onRefresh: () => void;
  sortCol: TableSortColumn;
  sortDir: SortDirection;
  onChangeSort: (col: TableSortColumn, dir: SortDirection) => void;
  onLoadMore: () => void;
  onInspect: (item: GroupedItem) => void;
  onTrack: (item: GroupedItem) => void;
  dict: BilingualDictionary;
}

export function MarketCardList({
  items,
  loading,
  loadingMore,
  hasNext,
  requiresSubtype,
  isLeafCategorySelected,
  selectedItemKey,
  watchlistKeySet,
  filterChips,
  onClearAllFilters,
  onRefresh,
  sortCol,
  sortDir,
  onChangeSort,
  onLoadMore,
  onInspect,
  onTrack,
  dict,
}: MarketCardListProps) {
  const sortSelectValue = `${sortCol}:${sortDir}`;
  const listContainerRef = useRef<HTMLDivElement>(null);
  const benchmarkTargets = useMemo(
    () =>
      items.map((it) => ({
        itemCode: it.itemCode,
        itemMainType: it.itemMainType,
        itemSubType: it.itemSubType,
        extra: it.itemOption,
      })),
    [items],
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

  return (
    <div className="space-y-3">
      {/* Row 1: Active Filter Chips + Refresh Button */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-h-[28px] flex-wrap items-center gap-1.5">
          {filterChips.map((chip) => (
            <button
              key={chip.id}
              type="button"
              onClick={chip.onRemove}
              aria-label={`移除篩選條件：${chip.label}`}
              className="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-subtle)]"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-strong)",
                color: "var(--text-primary)",
              }}
              title="點擊移除此條件"
            >
              <span>{chip.label}</span>
              <span aria-hidden="true" className="ml-0.5 text-[var(--text-secondary)]">
                ×
              </span>
            </button>
          ))}
          {filterChips.length > 1 && (
            <button
              type="button"
              onClick={onClearAllFilters}
              className="px-1.5 py-0.5 text-xs font-medium hover:underline"
              style={{ color: "var(--text-secondary)" }}
            >
              清除全部
            </button>
          )}
          {filterChips.length === 0 && (
            <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              全市場商品即時比價
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {rateLimitedTargets.length > 0 && (
            <button
              type="button"
              onClick={() => retryRateLimitedBenchmarks(rateLimitedTargets)}
              className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors hover:bg-[var(--bg-subtle)]"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border)",
                color: "var(--accent-text)",
              }}
              title="重新查詢因限流暫時略過的 30 日歷史均價"
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>重試均價 ({rateLimitedTargets.length})</span>
            </button>
          )}
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-60"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border)",
              color: "var(--text-primary)",
            }}
          >
            <RefreshCw
              size={13}
              className={loading ? "animate-spin" : ""}
              aria-hidden="true"
            />
            <span>重新整理</span>
          </button>
        </div>
      </div>

      {/* Row 2: Sort Selector + Count */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border px-3 py-2"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border)",
        }}
      >
        <div className="flex items-center gap-2">
          <label
            htmlFor="market-sort-select"
            className="text-xs font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            排序
          </label>
          <select
            id="market-sort-select"
            aria-label="排序方式"
            value={sortSelectValue}
            onChange={(e) => {
              const [col, dir] = e.target.value.split(":") as [TableSortColumn, SortDirection];
              onChangeSort(col, dir);
            }}
            className="rounded-lg border px-2.5 py-1 text-xs font-medium"
            style={{
              borderColor: "var(--border)",
              backgroundColor: "var(--bg-canvas)",
              color: "var(--text-primary)",
            }}
          >
            <option value="minPrice:ascending">最低單價：低 → 高</option>
            <option value="minPrice:descending">最低單價：高 → 低</option>
            <option value="onSaleCount:descending">在售數量：多 → 少</option>
            <option value="latestCreatedAt:descending">最新上架優先</option>
          </select>
        </div>

        <p role="status" className="tabular-nums text-xs" style={{ color: "var(--text-secondary)" }}>
          顯示 {items.length} 件商品
        </p>
      </div>

      {/* Comparison Cards Stack */}
      {requiresSubtype ? (
        <div
          className="rounded-[10px] border p-8 text-center text-sm"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border)",
            color: "var(--text-secondary)",
          }}
        >
          請從左側「商品分類」展開「裝備」，選擇武器、防具或飾品的子分類（如「單手劍」），再查詢與啟用能力篩選。
        </div>
      ) : loading && items.length === 0 ? (
        <div className="space-y-2.5" aria-busy="true">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={`skeleton-card-${idx}`}
              className="h-[74px] w-full animate-pulse rounded-[10px] border"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border)",
              }}
            />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div
          className="rounded-[10px] border py-12 text-center text-sm"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border)",
            color: "var(--text-secondary)",
          }}
        >
          查無符合條件的在售商品，請調整分類、能力條件或搜尋關鍵字。
        </div>
      ) : (
        <div
          ref={listContainerRef}
          className="space-y-2.5 transition-opacity"
          style={{ opacity: loading ? 0.65 : 1 }}
          aria-busy={loading}
        >
          {items.map((item) => {
            const zhTw = dict.getZhTwName(item.itemName);
            const subtitle = dict.getDisplaySubtitle(item.itemName, item.itemCode);
            const iconUrl = dict.getItemIconUrl(item.itemName, item.itemCode);
            const itemKey = canonicalizeItemKey(
              item.itemMainType,
              item.itemSubType,
              item.itemCode,
              item.itemOption,
            );
            const isSelected = selectedItemKey === itemKey;
            const isTracked = watchlistKeySet.has(itemKey);
            const benchKey = benchmarkKeyOf({
              itemCode: item.itemCode,
              itemMainType: item.itemMainType,
              itemSubType: item.itemSubType,
              extra: item.itemOption,
            });
            const catFallback = isLeafCategorySelected
              ? null
              : item.itemSubType
                ? getCategoryLabelZhTw({ value: item.itemSubType, label: item.itemSubType })
                : getCategoryLabelZhTw({ value: item.itemMainType, label: item.itemMainType });

            return (
              <div
                key={itemKey}
                data-bench-key={benchKey}
                className="flex items-center justify-between gap-2.5 rounded-[10px] px-3.5 py-3 transition-colors hover:border-[var(--border-strong)]"
                style={{
                  border: isSelected
                    ? "2px solid var(--accent)"
                    : "1px solid var(--border)",
                  backgroundColor: isSelected
                    ? "color-mix(in srgb, var(--accent-soft) 35%, var(--bg-surface))"
                    : "var(--bg-surface)",
                }}
              >
                {/* Primary Card Action Button */}
                <button
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => onInspect(item)}
                  className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3 text-left sm:flex-nowrap"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <ItemThumb src={iconUrl} alt={zhTw} />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <span
                          className="truncate text-[15px] font-bold leading-snug"
                          style={{ color: "var(--text-primary)" }}
                        >
                          {zhTw}
                        </span>
                        {subtitle && (
                          <span
                            className="hidden truncate text-xs sm:inline"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {subtitle}
                          </span>
                        )}
                      </div>
                      <StatBadges
                        extra={item.itemOption}
                        fallbackCategoryLabel={catFallback}
                      />
                    </div>
                  </div>

                  {/* Right Info inside primary button: Dual-line Price + 30d Avg Diff + Stock */}
                  <div className="flex w-full shrink-0 flex-wrap items-center justify-end gap-2 sm:w-auto sm:flex-nowrap sm:gap-3">
                    <div className="tabular-nums text-right leading-tight">
                      <div
                        className="text-base font-bold"
                        style={{ color: "var(--accent-text)" }}
                      >
                        {formatMesoExact(item.minPrice)}
                      </div>
                      {item.minPrice >= 1e4 && (
                        <div
                          className="text-xs font-semibold"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {formatMesoCompact(item.minPrice)}
                        </div>
                      )}
                    </div>

                    <AvgSpreadBadge
                      currentPrice={item.minPrice}
                      benchmark={benchmarkMap.get(benchKey)}
                    />

                    <span
                      className="tabular-nums whitespace-nowrap text-xs font-medium"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      在售 {item.onSaleCount.toLocaleString("zh-TW")} 件
                    </span>
                  </div>
                </button>

                {/* Sibling Bookmark Action Button */}
                <button
                  type="button"
                  onClick={() => onTrack(item)}
                  aria-label={isTracked ? `已在追蹤清單：${zhTw}` : `加入追蹤：${zhTw}`}
                  title={isTracked ? "已追蹤（點此更新／查看）" : "加入 5 分鐘低價追蹤"}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors hover:bg-[var(--bg-subtle)]"
                  style={{
                    borderColor: isTracked ? "var(--accent)" : "var(--border)",
                    backgroundColor: isTracked ? "var(--accent-soft)" : "var(--bg-surface)",
                    color: isTracked ? "var(--accent-text)" : "var(--text-secondary)",
                  }}
                >
                  {isTracked ? (
                    <BookmarkCheck size={15} aria-hidden="true" />
                  ) : (
                    <Bookmark size={15} aria-hidden="true" />
                  )}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {hasNext && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
          <span style={{ color: "var(--text-secondary)" }}>
            點選商品即可於右側查看歷史均價比較、成交走勢與最低價賣家明細
          </span>
          <button
            type="button"
            disabled={loadingMore}
            onClick={onLoadMore}
            className="rounded-lg border px-3.5 py-1.5 font-semibold transition-colors hover:bg-[var(--bg-subtle)]"
            style={{
              borderColor: "var(--border-strong)",
              backgroundColor: "var(--bg-surface)",
              color: "var(--text-primary)",
            }}
          >
            {loadingMore ? "載入中…" : "載入更多商品"}
          </button>
        </div>
      )}
    </div>
  );
}
