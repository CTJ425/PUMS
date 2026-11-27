import { useState } from "react";
import { Bell, RefreshCw, Trash2 } from "lucide-react";
import type { WatchlistItem } from "../../shared/types.ts";
import { formatMesoCompact, formatMesoExact, formatRelativeTime } from "../lib/format.ts";
import type { BilingualDictionary } from "../lib/dictionary.ts";
import { PriceRangeRail } from "./PriceRangeRail.tsx";

interface WatchlistStripProps {
  items: WatchlistItem[];
  configured: boolean;
  loading: boolean;
  dict: BilingualDictionary;
  onRefresh: () => void;
  onSelect: (item: WatchlistItem) => void;
  onUpdateTarget: (id: string, targetPrice: number | null) => Promise<boolean>;
  onRemove: (id: string) => Promise<boolean>;
}

export function WatchlistStrip({
  items,
  configured,
  loading,
  dict,
  onRefresh,
  onSelect,
  onUpdateTarget,
  onRemove,
}: WatchlistStripProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [targetInput, setTargetInput] = useState("");

  return (
    <section
      className={items.length === 0 ? "rounded border px-3 py-2" : "rounded border p-3"}
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border)",
      }}
      aria-labelledby="watchlist-heading"
    >
      <div
        className={
          items.length === 0
            ? "flex flex-wrap items-center justify-between gap-2"
            : "mb-2.5 flex flex-wrap items-center justify-between gap-2"
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="watchlist-heading" className="text-sm font-semibold">
            低價盯盤追蹤
          </h2>
          {items.length === 0 ? (
            <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
              {configured
                ? "尚未追蹤道具 — 點擊下方商品「加入追蹤」，每 5 分鐘自動快照最低價"
                : "尚未設定 Supabase 環境變數，僅顯示即時查詢（追蹤將每 5 分鐘採集）"}
            </span>
          ) : (
            !configured && (
              <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
                尚未設定 Supabase 環境變數，僅顯示即時查詢
              </span>
            )
          )}
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-xs font-medium"
          style={{ borderColor: "var(--border)", color: "var(--text-secondary)" }}
        >
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} aria-hidden="true" />
          <span>重新整理</span>
        </button>
      </div>

      {items.length > 0 && (
        <div className="flex gap-2.5 overflow-x-auto pb-1">
          {items.map((item) => {
            const snap = item.latest_snapshot;
            const minPrice = snap?.min_price ?? null;
            const isBelowTarget =
              minPrice != null &&
              item.target_price != null &&
              minPrice <= item.target_price;
            const displayName = item.item_name_zhtw || dict.getZhTwName(item.item_name_ko);
            const iconUrl = dict.getItemIconUrl(item.item_name_ko, item.item_code);
            const extraCount = Object.keys(item.extra_filter ?? {}).length;

            return (
              <div
                key={item.id}
                className="flex w-64 shrink-0 flex-col justify-between gap-2 rounded border p-2.5"
                style={{
                  borderColor: isBelowTarget ? "var(--positive)" : "var(--border)",
                  backgroundColor: "var(--bg-canvas)",
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onSelect(item)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <div
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded border p-1"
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
                        loading="lazy"
                      />
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold">{displayName}</p>
                      <p className="truncate text-[11px]" style={{ color: "var(--text-secondary)" }}>
                        {extraCount > 0 ? `指定屬性 (${extraCount})` : "不限屬性"} ·{" "}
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
                      className="tabular-nums text-base font-bold"
                      style={{
                        color: isBelowTarget ? "var(--positive)" : "var(--text-primary)",
                      }}
                    >
                      {minPrice != null ? `${formatMesoCompact(minPrice)}` : "無上架"}
                    </span>
                    <span className="tabular-nums text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      {minPrice != null ? `${formatMesoExact(minPrice)} 楓幣` : ""}
                    </span>
                  </div>

                  {snap && snap.min_price != null && snap.max_price != null && (
                    <div className="mt-1.5">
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
                        const parsed =
                          targetInput.trim() === "" ? null : Number(targetInput.trim());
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
                            ? `目標 <= ${formatMesoCompact(item.target_price)}`
                            : "設定目標價"}
                        </span>
                      </button>
                      <span className="tabular-nums" style={{ color: "var(--text-secondary)" }}>
                        在售 {snap?.on_sale_count ?? 0}
                        {snap?.has_more_listings ? "+" : ""}
                      </span>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
