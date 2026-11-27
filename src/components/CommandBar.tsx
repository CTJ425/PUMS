import { useEffect, useRef } from "react";
import { KeyRound, Moon, Search, Sun, X } from "lucide-react";
import type { MarketStatus } from "../../shared/types.ts";

interface CommandBarProps {
  queryText: string;
  onQueryChange: (val: string) => void;
  onClearQuery: () => void;
  viewMode: "market" | "spotlight";
  onViewModeChange: (mode: "market" | "spotlight") => void;
  dictReady: boolean;
  status: MarketStatus | null;
  watchlistCount: number;
  hasWriteKey: boolean;
  onOpenWriteKey: () => void;
  theme: "system" | "light" | "dark";
  onCycleTheme: () => void;
}

export function CommandBar({
  queryText,
  onQueryChange,
  onClearQuery,
  viewMode,
  onViewModeChange,
  dictReady,
  status,
  watchlistCount,
  hasWriteKey,
  onOpenWriteKey,
  theme,
  onCycleTheme,
}: CommandBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      const target = e.target as HTMLElement | null;
      const isEditing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable;
      if (e.key === "/" && !isEditing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <header
      className="sticky top-0 z-20 border-b px-4 py-2.5"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border)",
      }}
    >
      <div className="mx-auto flex max-w-[1480px] flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h1 className="text-base font-bold tracking-tight">
            玩樂宇宙交易所看板
          </h1>
          <span
            className="inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-xs font-medium"
            style={{
              borderColor: "var(--border)",
              color: status?.closed ? "var(--negative)" : "var(--positive)",
            }}
          >
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{
                backgroundColor: status?.closed ? "var(--negative)" : "var(--positive)",
              }}
              aria-hidden="true"
            />
            {status?.closed ? "官方維護中" : "同步連線中"}
          </span>

          <nav className="hidden items-center gap-1 lg:flex" aria-label="查詢檢視模式">
            <button
              type="button"
              aria-pressed={viewMode === "market"}
              onClick={() => onViewModeChange("market")}
              className="rounded border px-2.5 py-1 text-xs font-semibold transition-colors"
              style={{
                borderColor: viewMode === "market" ? "var(--accent)" : "var(--border)",
                backgroundColor:
                  viewMode === "market"
                    ? "color-mix(in srgb, var(--accent) 14%, transparent)"
                    : "var(--bg-canvas)",
                color: viewMode === "market" ? "var(--accent)" : "var(--text-secondary)",
              }}
            >
              全部商品
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "spotlight"}
              onClick={() => onViewModeChange("spotlight")}
              className="rounded border px-2.5 py-1 text-xs font-semibold transition-colors"
              style={{
                borderColor: viewMode === "spotlight" ? "var(--accent)" : "var(--border)",
                backgroundColor:
                  viewMode === "spotlight"
                    ? "color-mix(in srgb, var(--accent) 14%, transparent)"
                    : "var(--bg-canvas)",
                color: viewMode === "spotlight" ? "var(--accent)" : "var(--text-secondary)",
              }}
            >
              各職業重點裝備
            </button>
          </nav>
        </div>

        <div className="relative min-w-[240px] flex-1 max-w-md">
          <Search
            size={15}
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2"
            style={{ color: "var(--text-secondary)" }}
          />
          <input
            ref={inputRef}
            type="search"
            value={queryText}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder={
              dictReady
                ? "搜尋中文或韓文道具名稱（按 / 聚焦）"
                : "載入道具字典中，可直接輸入韓文…"
            }
            aria-label="搜尋道具名稱"
            className="w-full rounded border py-1.5 pl-9 pr-8 text-sm transition-colors"
            style={{
              backgroundColor: "var(--bg-subtle)",
              borderColor: "var(--border)",
              color: "var(--text-primary)",
            }}
          />
          {queryText && (
            <button
              type="button"
              onClick={() => {
                onClearQuery();
                inputRef.current?.focus();
              }}
              aria-label="清除搜尋"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1"
              style={{ color: "var(--text-secondary)" }}
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span
            className="tabular-nums rounded border px-2.5 py-1.5 font-medium"
            style={{
              borderColor: "var(--border)",
              backgroundColor: "var(--bg-subtle)",
            }}
          >
            追蹤中 {watchlistCount}
          </span>

          <button
            type="button"
            onClick={onOpenWriteKey}
            className="inline-flex items-center gap-1.5 rounded border px-2.5 py-1.5 font-medium transition-colors"
            style={{
              borderColor: hasWriteKey ? "var(--positive)" : "var(--border)",
              color: hasWriteKey ? "var(--positive)" : "var(--text-secondary)",
              backgroundColor: "var(--bg-surface)",
            }}
            title="設定共編追蹤寫入金鑰 (X-Watchlist-Key)"
          >
            <KeyRound size={14} aria-hidden="true" />
            <span>{hasWriteKey ? "已解鎖寫入" : "寫入金鑰"}</span>
          </button>

          <button
            type="button"
            onClick={onCycleTheme}
            aria-label={`切換主題（目前：${theme === "system" ? "跟隨系統" : theme === "dark" ? "深色" : "淺色"}）`}
            className="inline-flex items-center gap-1 rounded border px-2.5 py-1.5 font-medium"
            style={{
              borderColor: "var(--border)",
              backgroundColor: "var(--bg-surface)",
              color: "var(--text-secondary)",
            }}
          >
            {theme === "dark" ? (
              <Moon size={14} aria-hidden="true" />
            ) : (
              <Sun size={14} aria-hidden="true" />
            )}
            <span>{theme === "system" ? "自動" : theme === "dark" ? "深色" : "淺色"}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
