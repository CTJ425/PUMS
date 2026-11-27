import { ArrowDown, ArrowUp, ArrowUpDown, BookmarkPlus, Eye } from "lucide-react";
import type { GroupedItem } from "../../shared/types.ts";
import type { SortDirection, TableSortColumn } from "../hooks/useMarketSearch.ts";
import type { BilingualDictionary } from "../lib/dictionary.ts";
import { formatMesoCompact, formatMesoExact, formatRelativeTime } from "../lib/format.ts";

interface MarketTableProps {
  items: GroupedItem[];
  loading: boolean;
  loadingMore: boolean;
  hasNext: boolean;
  requiresSubtype: boolean;
  sortCol: TableSortColumn;
  sortDir: SortDirection;
  onToggleSort: (col: TableSortColumn) => void;
  onLoadMore: () => void;
  onInspect: (item: GroupedItem) => void;
  onTrack: (item: GroupedItem) => void;
  dict: BilingualDictionary;
}

const SORT_LABELS: Record<TableSortColumn, string> = {
  minPrice: "最低價",
  maxPrice: "最高價",
  onSaleCount: "上架數",
  latestCreatedAt: "最新上架",
};

export function MarketTable({
  items,
  loading,
  loadingMore,
  hasNext,
  requiresSubtype,
  sortCol,
  sortDir,
  onToggleSort,
  onLoadMore,
  onInspect,
  onTrack,
  dict,
}: MarketTableProps) {
  const renderSortIcon = (col: TableSortColumn) => {
    if (sortCol !== col) return <ArrowUpDown size={13} aria-hidden="true" />;
    return sortDir === "ascending" ? (
      <ArrowUp size={13} aria-hidden="true" />
    ) : (
      <ArrowDown size={13} aria-hidden="true" />
    );
  };

  if (requiresSubtype) {
    return (
      <div
        className="rounded border p-8 text-center text-sm"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border)",
          color: "var(--text-secondary)",
        }}
      >
        請從上方「裝備」分類選單底下選擇武器、防具或飾品的子分類，再進行查詢與能力篩選。
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {/* Single visually hidden live announcement per sortable-table / dynamic-sort guidance */}
      <p role="status" className="visually-hidden">
        已依{SORT_LABELS[sortCol]}
        {sortDir === "ascending" ? "由低到高" : "由高到低"}排序，目前顯示 {items.length} 筆結果
      </p>

      <div
        tabIndex={0}
        role="region"
        aria-label="市場商品最低價比較表"
        className="table-wrapper"
      >
        <table className="market-table" role="table" aria-busy={loading}>
          <caption className="visually-hidden">
            市場商品最低價比較表（點擊欄位標題可切換排序，目前僅對已載入分頁排序）
          </caption>
          <thead>
            <tr role="row">
              <th scope="col">道具</th>
              <th
                scope="col"
                aria-sort={sortCol === "minPrice" ? sortDir : undefined}
              >
                <button type="button" onClick={() => onToggleSort("minPrice")}>
                  <span>最低價（單價）</span>
                  {renderSortIcon("minPrice")}
                </button>
              </th>
              <th
                scope="col"
                aria-sort={sortCol === "onSaleCount" ? sortDir : undefined}
              >
                <button type="button" onClick={() => onToggleSort("onSaleCount")}>
                  <span>上架數</span>
                  {renderSortIcon("onSaleCount")}
                </button>
              </th>
              <th
                scope="col"
                aria-sort={sortCol === "maxPrice" ? sortDir : undefined}
              >
                <button type="button" onClick={() => onToggleSort("maxPrice")}>
                  <span>最高價</span>
                  {renderSortIcon("maxPrice")}
                </button>
              </th>
              <th
                scope="col"
                aria-sort={sortCol === "latestCreatedAt" ? sortDir : undefined}
              >
                <button type="button" onClick={() => onToggleSort("latestCreatedAt")}>
                  <span>最新上架</span>
                  {renderSortIcon("latestCreatedAt")}
                </button>
              </th>
              <th scope="col">操作</th>
            </tr>
          </thead>

          <tbody role="rowgroup" style={{ opacity: loading && items.length > 0 ? 0.6 : 1 }}>
            {loading && items.length === 0 ? (
              Array.from({ length: 6 }).map((_, idx) => (
                <tr key={`skeleton-${idx}`} role="row">
                  <td colSpan={6}>
                    <div
                      className="h-8 w-full animate-pulse rounded"
                      style={{ backgroundColor: "var(--bg-subtle)" }}
                    />
                  </td>
                </tr>
              ))
            ) : items.length === 0 ? (
              <tr role="row">
                <td
                  colSpan={6}
                  className="py-10 text-center text-sm"
                  style={{ color: "var(--text-secondary)" }}
                >
                  沒有符合條件的在售商品，請嘗試調整關鍵字或清除篩選條件。
                </td>
              </tr>
            ) : (
              items.map((item) => {
                const rowKey = `${item.itemMainType}:${item.itemSubType ?? "_"}:${item.itemCode}`;
                const zhTw = dict.getZhTwName(item.itemName);
                const subtitle = dict.getDisplaySubtitle(item.itemName, item.itemCode);
                const iconUrl = dict.getItemIconUrl(item.itemName, item.itemCode);
                return (
                  <tr key={rowKey} role="row">
                    <th scope="row" role="rowheader" className="text-left font-normal">
                      <button
                        type="button"
                        onClick={() => onInspect(item)}
                        className="flex items-center gap-2.5 text-left"
                      >
                        <div
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded border p-1"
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
                        <div className="min-w-0">
                          <div className="font-semibold">{zhTw}</div>
                          {subtitle && (
                            <div
                              className="text-xs"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {subtitle}
                            </div>
                          )}
                        </div>
                      </button>
                    </th>

                    <td data-label="最低價" role="cell" className="tabular-nums">
                      <div className="font-bold" style={{ color: "var(--accent)" }}>
                        {formatMesoExact(item.minPrice)}
                      </div>
                      {item.minPrice >= 1e4 && (
                        <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
                          {formatMesoCompact(item.minPrice)}
                        </div>
                      )}
                    </td>

                    <td data-label="上架數" role="cell" className="tabular-nums">
                      {item.onSaleCount.toLocaleString("zh-TW")} 件
                    </td>

                    <td
                      data-label="最高價"
                      role="cell"
                      className="tabular-nums"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {formatMesoCompact(item.maxPrice)}
                    </td>

                    <td
                      data-label="最新上架"
                      role="cell"
                      className="tabular-nums text-xs"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {formatRelativeTime(item.latestCreatedAt)}
                    </td>

                    <td data-label="操作" role="cell">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onInspect(item)}
                          className="inline-flex items-center gap-1 rounded border px-2 py-1 text-xs font-medium"
                          style={{
                            borderColor: "var(--border-strong)",
                            backgroundColor: "var(--bg-subtle)",
                          }}
                        >
                          <Eye size={12} aria-hidden="true" />
                          <span>最低價明細</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onTrack(item)}
                          aria-label={`追蹤 ${zhTw}`}
                          className="inline-flex items-center gap-1 rounded border px-2 py-1 text-xs font-medium"
                          style={{
                            borderColor: "var(--border)",
                            color: "var(--text-secondary)",
                          }}
                        >
                          <BookmarkPlus size={12} aria-hidden="true" />
                          <span>追蹤</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {hasNext && (
        <div className="flex items-center justify-between pt-1 text-xs">
          <span style={{ color: "var(--text-secondary)" }}>
            排序作用於目前載入的 {items.length} 筆；點選單一道具可向伺服器請求完整 PRICE_ASC 明細
          </span>
          <button
            type="button"
            disabled={loadingMore}
            onClick={onLoadMore}
            className="rounded border px-3 py-1.5 font-semibold"
            style={{
              borderColor: "var(--border-strong)",
              backgroundColor: "var(--bg-surface)",
            }}
          >
            {loadingMore ? "載入中…" : "載入更多商品"}
          </button>
        </div>
      )}
    </div>
  );
}
