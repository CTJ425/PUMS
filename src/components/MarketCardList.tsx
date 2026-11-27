import { Bookmark, BookmarkCheck, RefreshCw, TrendingDown } from "lucide-react";
import { getCategoryLabelZhTw } from "../../shared/categories.ts";
import type { GroupedItem } from "../../shared/types.ts";
import type { SortDirection, TableSortColumn } from "../hooks/useMarketSearch.ts";
import type { BilingualDictionary } from "../lib/dictionary.ts";
import {
  formatMesoCompact,
  formatMesoExact,
  formatSpreadPercent,
} from "../lib/format.ts";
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
  selectedItemCode: string | null;
  watchlistCodeSet: ReadonlySet<string>;
  medianPriceMap: ReadonlyMap<string, number>;
  filterChips: FilterChipItem[];
  onClearAllFilters: () => void;
  onRefresh: () => void;
  prioritizeBelowAvg: boolean;
  onTogglePrioritizeBelowAvg: () => void;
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
  selectedItemCode,
  watchlistCodeSet,
  medianPriceMap,
  filterChips,
  onClearAllFilters,
  onRefresh,
  prioritizeBelowAvg,
  onTogglePrioritizeBelowAvg,
  sortCol,
  sortDir,
  onChangeSort,
  onLoadMore,
  onInspect,
  onTrack,
  dict,
}: MarketCardListProps) {
  const displayItems = prioritizeBelowAvg
    ? items.toSorted((a, b) => {
        const medA = medianPriceMap.get(a.itemCode);
        const medB = medianPriceMap.get(b.itemCode);
        const pctA =
          medA && medA > 0 ? (a.minPrice - medA) / medA : Number.POSITIVE_INFINITY;
        const pctB =
          medB && medB > 0 ? (b.minPrice - medB) / medB : Number.POSITIVE_INFINITY;
        if (pctA !== pctB) return pctA - pctB;
        return a.minPrice - b.minPrice;
      })
    : items;

  const sortSelectValue = `${sortCol}:${sortDir}`;

  return (
    <div className="space-y-3">
      {/* Row 1: Filter Chips + Refresh Button */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-h-[28px] flex-wrap items-center gap-1.5">
          {filterChips.map((chip) => (
            <button
              key={chip.id}
              type="button"
              onClick={chip.onRemove}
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

      {/* Row 2: Sort / Comparison Filter Controls */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border px-3 py-2"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border)",
        }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            aria-pressed={prioritizeBelowAvg}
            onClick={onTogglePrioritizeBelowAvg}
            className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors"
            style={{
              backgroundColor: prioritizeBelowAvg ? "var(--accent-soft)" : "var(--bg-surface)",
              borderColor: prioritizeBelowAvg ? "var(--accent)" : "var(--border)",
              color: prioritizeBelowAvg ? "var(--accent-text)" : "var(--text-primary)",
            }}
          >
            <TrendingDown size={13} aria-hidden="true" />
            <span>低於均價優先</span>
          </button>

          <select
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
          顯示 {displayItems.length} 件商品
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
      ) : loading && displayItems.length === 0 ? (
        <div className="space-y-2.5" aria-busy="true">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={`skeleton-card-${idx}`}
              className="h-[78px] w-full animate-pulse rounded-[10px] border"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border)",
              }}
            />
          ))}
        </div>
      ) : displayItems.length === 0 ? (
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
          className="space-y-2.5 transition-opacity"
          style={{ opacity: loading ? 0.65 : 1 }}
          aria-busy={loading}
        >
          {displayItems.map((item) => {
            const zhTw = dict.getZhTwName(item.itemName);
            const subtitle = dict.getDisplaySubtitle(item.itemName, item.itemCode);
            const iconUrl = dict.getItemIconUrl(item.itemName, item.itemCode);
            const isSelected = selectedItemCode === item.itemCode;
            const isTracked = watchlistCodeSet.has(item.itemCode);
            const median = medianPriceMap.get(item.itemCode);
            const spread =
              median != null ? formatSpreadPercent(item.minPrice, median) : null;
            const catFallback = item.itemSubType
              ? getCategoryLabelZhTw({ value: item.itemSubType, label: item.itemSubType })
              : getCategoryLabelZhTw({ value: item.itemMainType, label: item.itemMainType });

            return (
              <div
                key={`${item.itemMainType}-${item.itemSubType ?? ""}-${item.itemCode}`}
                role="button"
                tabIndex={0}
                aria-pressed={isSelected}
                onClick={() => onInspect(item)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onInspect(item);
                  }
                }}
                className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] bg-[var(--bg-surface)] px-3.5 py-3 transition-colors hover:border-[var(--border-strong)] sm:flex-nowrap"
                style={{
                  border: isSelected
                    ? "2px solid var(--accent)"
                    : "1px solid var(--border)",
                  backgroundColor: isSelected
                    ? "color-mix(in srgb, var(--accent-soft) 35%, var(--bg-surface))"
                    : "var(--bg-surface)",
                  cursor: "pointer",
                }}
              >
                {/* Zone 1 + Zone 2: Thumbnail + Title & Stat Chips */}
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <div
                    className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border p-1.5"
                    style={{
                      borderColor: "var(--border)",
                      backgroundColor: "var(--bg-canvas)",
                    }}
                  >
                    <img
                      src={iconUrl}
                      alt={zhTw}
                      referrerPolicy="no-referrer"
                      decoding="async"
                      className="h-full w-full object-contain"
                    />
                  </div>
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

                {/* Zones 3 + 4 + 5: Price + Discount Badge + Stock & Bookmark */}
                <div className="flex shrink-0 items-center gap-3 sm:gap-4">
                  {/* Zone 3: Dual-line Price */}
                  <div className="tabular-nums text-right leading-tight">
                    <div className="text-base font-bold" style={{ color: "var(--accent)" }}>
                      {formatMesoExact(item.minPrice)}
                    </div>
                    <div
                      className="text-xs font-semibold"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {formatMesoCompact(item.minPrice)}
                    </div>
                  </div>

                  {/* Zone 4: Discount Badge (shown only when history/median exists & discounted) */}
                  {spread && spread.direction === "down" && (
                    <div
                      className="tabular-nums rounded-md px-2 py-1 text-center leading-tight"
                      style={{
                        backgroundColor: "var(--positive-soft)",
                        color: "var(--positive)",
                      }}
                    >
                      <div className="text-xs font-bold">{spread.label}</div>
                      <div className="text-[10px] font-medium">較均價</div>
                    </div>
                  )}

                  {/* Zone 5: Stock Count & Bookmark CTA */}
                  <div className="flex items-center gap-2">
                    <span
                      className="tabular-nums whitespace-nowrap text-xs font-medium"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      在售 {item.onSaleCount.toLocaleString("zh-TW")} 件
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onTrack(item);
                      }}
                      aria-label={isTracked ? `已在追蹤清單：${zhTw}` : `加入追蹤：${zhTw}`}
                      title={isTracked ? "更新／查看追蹤" : "加入 5 分鐘低價追蹤"}
                      className="flex h-8 w-8 items-center justify-center rounded-lg border transition-colors hover:bg-[var(--bg-subtle)]"
                      style={{
                        borderColor: isTracked ? "var(--accent)" : "var(--border)",
                        backgroundColor: isTracked ? "var(--accent-soft)" : "var(--bg-surface)",
                        color: isTracked ? "var(--accent)" : "var(--text-secondary)",
                      }}
                    >
                      {isTracked ? (
                        <BookmarkCheck size={15} aria-hidden="true" />
                      ) : (
                        <Bookmark size={15} aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {hasNext && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
          <span style={{ color: "var(--text-secondary)" }}>
            點選商品卡片即可於右側檢視歷史走勢與最低價賣家明細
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
