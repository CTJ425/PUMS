import { useState } from "react";
import { Bell, KeyRound, LogIn, RefreshCw, Trash2 } from "lucide-react";
import type { DiscordAuthStatus, DiscordWebhookStatus, WatchlistItem } from "../../shared/types.ts";
import type { BilingualDictionary } from "../lib/dictionary.ts";
import { formatMesoCompact, formatMesoExact, formatRelativeTime } from "../lib/format.ts";
import { ItemThumb } from "./ItemThumb.tsx";
import { StatBadges } from "./StatBadges.tsx";

interface WatchlistSidebarProps {
  items: WatchlistItem[];
  configured: boolean;
  requiresAuth?: boolean;
  loading: boolean;
  hasWriteKey: boolean;
  discordAuth?: DiscordAuthStatus;
  discordWebhook?: DiscordWebhookStatus;
  dict: BilingualDictionary;
  onOpenWriteKey: () => void;
  onDiscordLogin?: () => void;
  onOpenDiscordWebhook?: () => void;
  onRefresh: () => void;
  onSelect: (item: WatchlistItem) => void;
  onUpdateTarget: (id: string, targetPrice: number | null) => Promise<boolean>;
  onRemove: (id: string) => Promise<boolean>;
}

export function WatchlistSidebar({
  items,
  configured,
  requiresAuth = false,
  loading,
  hasWriteKey,
  discordAuth,
  discordWebhook,
  dict,
  onOpenWriteKey,
  onDiscordLogin,
  onOpenDiscordWebhook,
  onRefresh,
  onSelect,
  onUpdateTarget,
  onRemove,
}: WatchlistSidebarProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [targetInput, setTargetInput] = useState("");

  const renderCards = () => {
    if (requiresAuth && discordAuth?.configured && !discordAuth.authenticated) {
      return (
        <div
          className="space-y-2.5 rounded-lg border p-3.5 text-xs leading-relaxed"
          style={{
            borderColor: "var(--border)",
            backgroundColor: "var(--bg-canvas)",
            color: "var(--text-secondary)",
          }}
        >
          <p className="font-semibold" style={{ color: "var(--text-primary)" }}>
            請先登入 Discord 帳號
          </p>
          <p>
            登入後即可建立專屬個人的低價追蹤清單，並綁定驗證您的 Discord Webhook 接收跌破目標價通知。
          </p>
          <button
            type="button"
            onClick={onDiscordLogin}
            className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold"
            style={{
              backgroundColor: "var(--accent-cta)",
              color: "var(--accent-ink)",
            }}
          >
            <LogIn size={13} aria-hidden="true" />
            <span>使用 Discord 登入</span>
          </button>
        </div>
      );
    }

    if (items.length === 0) {
      return (
        <div
          className="rounded-lg border p-3.5 text-xs leading-relaxed"
          style={{
            borderColor: "var(--border)",
            backgroundColor: "var(--bg-canvas)",
            color: "var(--text-secondary)",
          }}
        >
          <p className="font-semibold" style={{ color: "var(--text-primary)" }}>
            尚無追蹤中的道具
          </p>
          <p className="mt-1">
            點選商品開啟明細面板並按「加入追蹤」，系統每 5 分鐘會自動記錄最低價。
          </p>
          {!configured && (
            <p className="mt-1.5 text-[11px]">
              目前尚未設定資料庫連線，清單暫時以空狀態運作。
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
      const hasExtra = Object.keys(item.extra_filter ?? {}).length > 0;

      return (
        <div
          key={item.id}
          className="flex flex-col gap-2 rounded-lg border p-3"
          style={{
            borderColor: isBelowTarget ? "var(--positive)" : "var(--border)",
            backgroundColor: "var(--bg-canvas)",
          }}
        >
          <div className="flex items-start justify-between gap-2">
            <button
              type="button"
              onClick={() => onSelect(item)}
              className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
            >
              <ItemThumb src={iconUrl} alt={displayName} sizeClass="h-9 w-9" />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="truncate text-xs font-bold" style={{ color: "var(--text-primary)" }}>
                  {displayName}
                </p>
                {hasExtra ? (
                  <StatBadges extra={item.extra_filter} maxStats={3} maxPotentials={2} />
                ) : (
                  <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                    全規格 · {formatRelativeTime(snap?.captured_at ?? item.last_synced_at)}
                  </p>
                )}
              </div>
            </button>

            <button
              type="button"
              onClick={() => void onRemove(item.id)}
              aria-label={`移除追蹤 ${displayName}`}
              className="rounded p-1 hover:bg-[var(--bg-subtle)]"
              style={{ color: "var(--text-secondary)" }}
            >
              <Trash2 size={13} aria-hidden="true" />
            </button>
          </div>

          <div className="flex items-baseline justify-between gap-2">
            <span
              className="tabular-nums text-sm font-bold"
              style={{
                color: isBelowTarget ? "var(--positive-ink)" : "var(--text-primary)",
              }}
            >
              {minPrice != null ? formatMesoCompact(minPrice) : "尚無上架"}
            </span>
            {minPrice != null && minPrice >= 1e4 && (
              <span className="tabular-nums text-[11px]" style={{ color: "var(--text-secondary)" }}>
                {formatMesoExact(minPrice)}
              </span>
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
                    parsed != null && Number.isFinite(parsed) && parsed >= 0
                      ? Math.trunc(parsed)
                      : null,
                  ).then((ok) => {
                    if (ok) setEditingId(null);
                  });
                }}
              >
                <input
                  type="number"
                  min={0}
                  step={1}
                  aria-label="設定目標單價（楓幣）"
                  placeholder="目標單價"
                  value={targetInput}
                  onChange={(e) => setTargetInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setEditingId(null);
                    }
                  }}
                  className="tabular-nums w-full rounded border px-1.5 py-0.5 text-xs"
                  style={{
                    borderColor: "var(--border)",
                    backgroundColor: "var(--bg-surface)",
                  }}
                />
                <button
                  type="submit"
                  className="shrink-0 rounded px-2.5 py-0.5 font-semibold"
                  style={{
                    backgroundColor: "var(--accent-cta)",
                    color: "var(--accent-ink)",
                  }}
                >
                  儲存
                </button>
                <button
                  type="button"
                  onClick={() => setEditingId(null)}
                  className="shrink-0 rounded border px-2 py-0.5 font-medium"
                  style={{
                    borderColor: "var(--border)",
                    color: "var(--text-secondary)",
                  }}
                >
                  取消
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
                  className="inline-flex items-center gap-1 hover:underline"
                  style={{
                    color: isBelowTarget ? "var(--positive-ink)" : "var(--text-secondary)",
                  }}
                >
                  <Bell size={11} aria-hidden="true" />
                  <span className="tabular-nums">
                    {item.target_price != null
                      ? `目標 ≤ ${formatMesoCompact(item.target_price)}`
                      : "設定警報價格"}
                  </span>
                </button>
                <span className="tabular-nums" style={{ color: "var(--text-secondary)" }}>
                  在售 {snap?.on_sale_count ?? 0}
                  {snap?.has_more_listings ? "+" : ""} 件
                </span>
              </>
            )}
          </div>
        </div>
      );
    });
  };

  return (
    <section
      className="space-y-3"
      aria-label="低價盯盤追蹤清單"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
          每 5 分鐘自動紀錄最低價（最多 20 筆）
        </p>
        <div className="flex items-center gap-1.5">
          {discordAuth?.configured ? (
            discordAuth.authenticated && (
              <button
                type="button"
                onClick={onOpenDiscordWebhook}
                className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium hover:bg-[var(--bg-subtle)]"
                style={{
                  borderColor:
                    discordWebhook?.verified && discordWebhook.enabled
                      ? "var(--positive)"
                      : "var(--border)",
                  color:
                    discordWebhook?.verified && discordWebhook.enabled
                      ? "var(--positive-ink)"
                      : "var(--text-secondary)",
                }}
                title="設定與驗證 Discord 低價推送 Webhook"
              >
                <Bell size={12} aria-hidden="true" />
                <span>
                  {discordWebhook?.verified && discordWebhook.enabled
                    ? "DC 通知已啟用"
                    : "DC 通知設定"}
                </span>
              </button>
            )
          ) : (
            <button
              type="button"
              onClick={onOpenWriteKey}
              className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium hover:bg-[var(--bg-subtle)]"
              style={{
                borderColor: hasWriteKey ? "var(--positive)" : "var(--border)",
                color: hasWriteKey ? "var(--positive-ink)" : "var(--text-secondary)",
              }}
              title="管理共用追蹤清單編輯權限"
            >
              <KeyRound size={12} aria-hidden="true" />
              <span>{hasWriteKey ? "已解鎖編輯" : "編輯金鑰"}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium hover:bg-[var(--bg-subtle)]"
            style={{ borderColor: "var(--border)", color: "var(--text-secondary)" }}
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} aria-hidden="true" />
            <span>更新</span>
          </button>
        </div>
      </div>
      <div className="space-y-2.5">{renderCards()}</div>
    </section>
  );
}
