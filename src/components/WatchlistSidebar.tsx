import { useState } from "react";
import { Bell, PanelLeftClose, RefreshCw, Trash2 } from "lucide-react";
import type { WatchlistItem } from "../../shared/types.ts";
import type { BilingualDictionary } from "../lib/dictionary.ts";
import { formatMesoCompact, formatMesoExact, formatRelativeTime } from "../lib/format.ts";
import { PriceRangeRail } from "./PriceRangeRail.tsx";

interface WatchlistSidebarProps {
  items: WatchlistItem[];
  configured: boolean;
  loading: boolean;
  dict: BilingualDictionary;
  variant: "sidebar" | "page";
  onCollapse?: () => void;
  onRefresh: () => void;
  onSelect: (item: WatchlistItem) => void;
  onUpdateTarget: (id: string, targetPrice: number | null) => Promise<boolean>;
  onRemove: (id: string) => Promise<boolean>;
}

export function WatchlistSidebar({
  items,
  configured,
  loading,
  dict,
  variant,
  onCollapse,
  onRefresh,
  onSelect,
  onUpdateTarget,
  onRemove,
}: WatchlistSidebarProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [targetInput, setTargetInput] = useState("");

  const renderCards = () => {
    if (items.length === 0) {
      return (
        <div
          className="rounded border p-3 text-xs leading-relaxed"
          style={{
            borderColor: "var(--border)",
            backgroundColor: "var(--bg-canvas)",
            color: "var(--text-secondary)",
          }}
        >
          <p className="font-medium" style={{ color: "var(--text-primary)" }}>
            尚無盯盤道具
          </p>
          <p className="mt-1">
            點選右側任一商品開啟明細抽屜並按「加入追蹤」，Cron 將每 5 分鐘自動紀錄最低價。
          </p>
          {!configured && (
            <p className="mt-1.5 text-[11px]">
              目前為本機即時模式（未連接 Supabase）。
            </p>
          )}
        </div>
      );
    }

    return items.map((item) => {
      const snap = item.latest_snapshot;
      const minPrice = snap?.min_price ?? null;
      const isBelowTarget =
        minPrice != null && item.target_price != null && minPrice <= item.target_price;
      const displayName = item.item_name_zhtw || dict.getZhTwName(item.item_name_ko);
      const iconUrl = dict.getItemIconUrl(item.item_name_ko, item.item_code);
      const extraCount = Object.keys(item.extra_filter ?? {}).length;

      return (
        <div
          key={item.id}
          className="flex flex-col gap-2 rounded border p-2.5"
          style={{
            borderColor: isBelowTarget ? "var(--positive)" : "var(--border)",
            backgroundColor: "var(--bg-canvas)",
          }}
        >
          <div className="flex items-start justify-between gap-1.5">
            <button
              type="button"
              onClick={() => onSelect(item)}
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
            >
              <div
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded border p-1"
                style={{
                  borderColor: "var(--border)",
                  backgroundColor: "var(--bg-surface)",
                }}
              >
                <img
                  src={iconUrl}
                  alt={displayName}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-contain"
                  decoding="async"
                />
              </div>
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold">{displayName}</p>
                <p className="truncate text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  {extraCount > 0 ? `屬性 (${extraCount})` : "全規格"} ·{" "}
                  {formatRelativeTime(snap?.captured_at ?? item.last_synced_at)}
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => void onRemove(item.id)}
              aria-label={`移除追蹤 ${displayName}`}
              className="rounded p-1"
              style={{ color: "var(--text-secondary)" }}
            >
              <Trash2 size={13} aria-hidden="true" />
            </button>
          </div>

          <div>
            <div className="flex items-baseline justify-between gap-2">
              <span
                className="tabular-nums text-sm font-bold"
                style={{
                  color: isBelowTarget ? "var(--positive)" : "var(--text-primary)",
                }}
              >
                {minPrice != null ? formatMesoCompact(minPrice) : "無上架"}
              </span>
              <span className="tabular-nums text-[11px]" style={{ color: "var(--text-secondary)" }}>
                {minPrice != null ? formatMesoExact(minPrice) : ""}
              </span>
            </div>

            {snap && snap.min_price != null && snap.max_price != null && (
              <div className="mt-1">
                <PriceRangeRail
                  currentMin={snap.min_price}
                  rangeMin={snap.min_price}
                  rangeMax={snap.max_price}
                  targetPrice={item.target_price}
                />
              </div>
            )}
          </div>

          <div
            className="flex items-center justify-between border-t pt-1.5 text-[11px]"
            style={{ borderColor: "var(--border)" }}
          >
            {editingId === item.id ? (
              <form
                className="flex w-full items-center gap-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  const parsed = targetInput.trim() === "" ? null : Number(targetInput.trim());
                  void onUpdateTarget(
                    item.id,
                    parsed != null && Number.isFinite(parsed) ? parsed : null,
                  ).then((ok) => {
                    if (ok) setEditingId(null);
                  });
                }}
              >
                <input
                  type="number"
                  min={0}
                  placeholder="目標單價"
                  value={targetInput}
                  onChange={(e) => setTargetInput(e.target.value)}
                  className="tabular-nums w-full rounded border px-1.5 py-0.5 text-xs"
                  style={{
                    borderColor: "var(--border)",
                    backgroundColor: "var(--bg-surface)",
                  }}
                />
                <button
                  type="submit"
                  className="shrink-0 rounded px-2 py-0.5 font-semibold"
                  style={{
                    backgroundColor: "var(--accent)",
                    color: "var(--accent-ink)",
                  }}
                >
                  存
                </button>
              </form>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setEditingId(item.id);
                    setTargetInput(item.target_price != null ? String(item.target_price) : "");
                  }}
                  className="inline-flex items-center gap-1"
                  style={{
                    color: isBelowTarget ? "var(--positive)" : "var(--text-secondary)",
                  }}
                >
                  <Bell size={11} aria-hidden="true" />
                  <span className="tabular-nums">
                    {item.target_price != null
                      ? `目標 ≤ ${formatMesoCompact(item.target_price)}`
                      : "設目標價"}
                  </span>
                </button>
                <span className="tabular-nums" style={{ color: "var(--text-secondary)" }}>
                  {snap?.on_sale_count ?? 0}
                  {snap?.has_more_listings ? "+" : ""} 件
                </span>
              </>
            )}
          </div>
        </div>
      );
    });
  };

  if (variant === "page") {
    return (
      <section
        className="space-y-3 rounded border p-3"
        style={{ backgroundColor: "var(--bg-surface)", borderColor: "var(--border)" }}
        aria-label="低價盯盤追蹤頁面"
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold">自選低價盯盤（{items.length}）</h2>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              Cron Worker 每 5 分鐘自動快照（最多 20 筆）
            </p>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded border px-2.5 py-1.5 text-xs font-medium"
            style={{ borderColor: "var(--border)", color: "var(--text-secondary)" }}
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} aria-hidden="true" />
            <span>更新</span>
          </button>
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">{renderCards()}</div>
      </section>
    );
  }

  return (
    <aside
      className="sticky top-[57px] hidden h-[calc(100dvh-57px)] w-[252px] shrink-0 flex-col border-r lg:flex"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border)",
      }}
      aria-label="自選盯盤清單"
    >
      <div
        className="flex items-center justify-between border-b px-3 py-2.5"
        style={{ borderColor: "var(--border)" }}
      >
        <div className="flex items-center gap-1.5">
          <h2 className="text-xs font-bold tracking-wide">自選盯盤</h2>
          <span
            className="tabular-nums rounded border px-1.5 py-0.2 text-[11px] font-semibold"
            style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-subtle)" }}
          >
            {items.length}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            aria-label="重新整理盯盤快照"
            className="rounded border p-1"
            style={{ borderColor: "var(--border)", color: "var(--text-secondary)" }}
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} aria-hidden="true" />
          </button>
          {onCollapse && (
            <button
              type="button"
              onClick={onCollapse}
              aria-label="收合自選盯盤欄"
              title="收合側欄（滿版看盤）"
              className="rounded border p-1"
              style={{ borderColor: "var(--border)", color: "var(--text-secondary)" }}
            >
              <PanelLeftClose size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 space-y-2 overflow-y-auto p-2.5">{renderCards()}</div>

      <div
        className="flex items-center justify-between border-t px-3 py-2 text-[11px]"
        style={{ borderColor: "var(--border)", color: "var(--text-secondary)" }}
      >
        <span data-testid="app-version" className="tabular-nums font-medium">
          v{__APP_VERSION__} · {__GIT_SHA__}
        </span>
        <span>5 分鐘同步</span>
      </div>
    </aside>
  );
}
