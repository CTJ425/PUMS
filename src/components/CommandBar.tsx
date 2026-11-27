import { useEffect, useId, useRef, useState } from "react";
import { Bookmark, KeyRound, Moon, Search, Settings, Store, Sun, X } from "lucide-react";
import type { MarketStatus } from "../../shared/types.ts";
import type { SearchCandidate } from "../lib/dictionary.ts";
import { formatMesoCompact } from "../lib/format.ts";

interface CommandBarProps {
  queryText: string;
  onQueryChange: (val: string) => void;
  onClearQuery: () => void;
  autocompleteItems: SearchCandidate[];
  cachedPrices: Map<string, number>;
  onPickAutocomplete: (candidate: SearchCandidate) => void;
  onSubmitSearch: () => void;
  viewMode: "market" | "spotlight";
  onViewModeChange: (mode: "market" | "spotlight") => void;
  dictReady: boolean;
  status: MarketStatus | null;
  watchlistCount: number;
  watchlistOpen: boolean;
  onToggleWatchlist: () => void;
  hasWriteKey: boolean;
  onOpenWriteKey: () => void;
  onOpenOptionsDialog: () => void;
  theme: "system" | "light" | "dark";
  onCycleTheme: () => void;
}

export function CommandBar({
  queryText,
  onQueryChange,
  onClearQuery,
  autocompleteItems,
  cachedPrices,
  onPickAutocomplete,
  onSubmitSearch,
  viewMode,
  onViewModeChange,
  dictReady,
  status,
  watchlistCount,
  watchlistOpen,
  onToggleWatchlist,
  hasWriteKey,
  onOpenWriteKey,
  onOpenOptionsDialog,
  theme,
  onCycleTheme,
}: CommandBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const [debouncedReady, setDebouncedReady] = useState(false);

  useEffect(() => {
    if (!queryText.trim()) {
      setDebouncedReady(false);
      setActiveIdx(-1);
      return;
    }
    const timer = window.setTimeout(() => setDebouncedReady(true), 120);
    return () => window.clearTimeout(timer);
  }, [queryText]);

  useEffect(() => {
    setActiveIdx(-1);
  }, [autocompleteItems]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
      if (settingsRef.current && !settingsRef.current.contains(e.target as Node)) {
        setSettingsOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, []);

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
      if (e.key === "Escape") {
        setSettingsOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <header
      className="sticky top-0 z-30 border-b"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border)",
      }}
    >
      {/* Upper Utility Row */}
      <div className="mx-auto flex max-w-[1680px] flex-wrap items-center justify-between gap-3 px-4 py-2.5 lg:px-5">
        {/* Left: Brand + Sync Status */}
        <div className="flex items-center gap-2.5">
          <div
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
            style={{ backgroundColor: "var(--accent)", color: "var(--accent-ink)" }}
            aria-hidden="true"
          >
            <Store size={17} />
          </div>
          <h1 className="text-base font-bold tracking-tight" style={{ color: "var(--text-primary)" }}>
            玩樂宇宙交易所看板
          </h1>
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium"
            style={{
              backgroundColor: status?.closed
                ? "color-mix(in srgb, var(--negative) 12%, transparent)"
                : "var(--positive-soft)",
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
        </div>

        {/* Center: Search Bar + Floating Autocomplete */}
        <div ref={boxRef} className="relative order-3 w-full md:order-2 md:max-w-md md:flex-1 lg:max-w-lg">
          <Search
            size={15}
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2"
            style={{ color: "var(--text-secondary)" }}
          />
          <input
            ref={inputRef}
            type="search"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={dropdownOpen && debouncedReady && autocompleteItems.length > 0}
            aria-controls={listboxId}
            aria-activedescendant={
              activeIdx >= 0 && autocompleteItems[activeIdx]
                ? `${listboxId}-opt-${activeIdx}`
                : undefined
            }
            value={queryText}
            onFocus={() => {
              if (queryText.trim()) setDropdownOpen(true);
            }}
            onClick={() => {
              if (queryText.trim()) setDropdownOpen(true);
            }}
            onChange={(e) => {
              onQueryChange(e.target.value);
              setDropdownOpen(Boolean(e.target.value.trim()));
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              const listVisible =
                dropdownOpen && debouncedReady && autocompleteItems.length > 0;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                if (!dropdownOpen && queryText.trim()) setDropdownOpen(true);
                if (autocompleteItems.length > 0) {
                  setActiveIdx((prev) => (prev + 1) % autocompleteItems.length);
                }
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                if (autocompleteItems.length > 0) {
                  setActiveIdx((prev) =>
                    prev <= 0 ? autocompleteItems.length - 1 : prev - 1,
                  );
                }
              } else if (e.key === "Escape") {
                if (listVisible) {
                  e.preventDefault();
                  setDropdownOpen(false);
                  setActiveIdx(-1);
                }
              } else if (e.key === "Enter") {
                e.preventDefault();
                if (listVisible && activeIdx >= 0 && autocompleteItems[activeIdx]) {
                  const chosen = autocompleteItems[activeIdx];
                  setDropdownOpen(false);
                  setActiveIdx(-1);
                  onPickAutocomplete(chosen);
                } else {
                  setDropdownOpen(false);
                  setActiveIdx(-1);
                  onSubmitSearch();
                }
              }
            }}
            placeholder={dictReady ? "搜尋裝備、道具、屬性..." : "載入字典中，可直接輸入名稱..."}
            aria-label="搜尋裝備、道具、屬性"
            className="w-full rounded-lg border py-1.5 pl-9 pr-8 text-sm transition-colors"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border)",
              color: "var(--text-primary)",
            }}
          />
          {queryText && (
            <button
              type="button"
              onClick={() => {
                onClearQuery();
                setDropdownOpen(false);
                setActiveIdx(-1);
                inputRef.current?.focus();
              }}
              aria-label="清除搜尋"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1"
              style={{ color: "var(--text-secondary)" }}
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}

          {dropdownOpen && debouncedReady && autocompleteItems.length > 0 && (
            <ul
              id={listboxId}
              role="listbox"
              aria-label="道具搜尋建議"
              className="absolute left-0 right-0 top-full z-40 mt-1.5 max-h-80 overflow-y-auto rounded-lg border py-1 shadow-lg"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-strong)",
              }}
            >
              {autocompleteItems.map((cand, idx) => {
                const isActive = idx === activeIdx;
                const price =
                  (cand.itemCode ? cachedPrices.get(cand.itemCode) : undefined) ??
                  cachedPrices.get(cand.koName);
                return (
                  <li
                    key={`${cand.koName}-${cand.itemCode ?? idx}`}
                    id={`${listboxId}-opt-${idx}`}
                    role="option"
                    aria-selected={isActive}
                  >
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setDropdownOpen(false);
                        setActiveIdx(-1);
                        onPickAutocomplete(cand);
                      }}
                      className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-[var(--bg-subtle)]"
                      style={{
                        backgroundColor: isActive ? "var(--accent-soft)" : undefined,
                        color: "var(--text-primary)",
                      }}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        {cand.imgUrl && (
                          <img
                            src={cand.imgUrl}
                            alt=""
                            referrerPolicy="no-referrer"
                            decoding="async"
                            className="h-5 w-5 shrink-0 object-contain"
                          />
                        )}
                        <span className="min-w-0 truncate font-semibold">{cand.zhTwName}</span>
                        {cand.enName && (
                          <span
                            className="hidden truncate text-[11px] sm:inline"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {cand.enName}
                          </span>
                        )}
                      </span>
                      {price != null && (
                        <span
                          className="tabular-nums shrink-0 font-bold"
                          style={{ color: "var(--accent)" }}
                        >
                          {formatMesoCompact(price)}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Right: Watchlist Badge, Write Key, Theme Toggle, Settings Gear */}
        <div className="order-2 flex items-center gap-2 text-xs md:order-3">
          <button
            type="button"
            onClick={onToggleWatchlist}
            aria-expanded={watchlistOpen}
            className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-medium transition-colors"
            style={{
              borderColor: watchlistOpen ? "var(--accent)" : "var(--border)",
              backgroundColor: watchlistOpen ? "var(--accent-soft)" : "var(--bg-surface)",
              color: watchlistOpen ? "var(--accent-text)" : "var(--text-primary)",
            }}
            title="開啟自選盯盤追蹤清單"
          >
            <Bookmark size={13} aria-hidden="true" />
            <span>追蹤中</span>
            <span
              className="tabular-nums inline-flex h-4 min-w-[18px] items-center justify-center rounded-full px-1 text-[11px] font-bold"
              style={{
                backgroundColor: "var(--accent)",
                color: "var(--accent-ink)",
              }}
            >
              {watchlistCount}
            </span>
          </button>

          <button
            type="button"
            onClick={onOpenWriteKey}
            className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-medium transition-colors"
            style={{
              borderColor: hasWriteKey ? "var(--positive)" : "var(--border)",
              color: hasWriteKey ? "var(--positive)" : "var(--text-secondary)",
              backgroundColor: "var(--bg-surface)",
            }}
            title="設定共編追蹤寫入金鑰 (X-Watchlist-Key)"
          >
            <KeyRound size={14} aria-hidden="true" />
            <span className="hidden sm:inline">{hasWriteKey ? "已解鎖寫入" : "寫入金鑰"}</span>
          </button>

          <button
            type="button"
            onClick={onCycleTheme}
            aria-label={`切換主題（目前：${theme === "system" ? "跟隨系統" : theme === "dark" ? "深色" : "淺色"}）`}
            title={`切換主題（目前：${theme === "system" ? "自動" : theme === "dark" ? "深色" : "淺色"}）`}
            className="inline-flex items-center gap-1 rounded-lg border p-1.5 font-medium"
            style={{
              borderColor: "var(--border)",
              backgroundColor: "var(--bg-surface)",
              color: "var(--text-secondary)",
            }}
          >
            {theme === "dark" ? (
              <Moon size={15} aria-hidden="true" />
            ) : (
              <Sun size={15} aria-hidden="true" />
            )}
          </button>

          <div ref={settingsRef} className="relative">
            <button
              type="button"
              onClick={() => setSettingsOpen((o) => !o)}
              aria-expanded={settingsOpen}
              aria-label="面板設定與進階能力篩選"
              className="inline-flex items-center justify-center rounded-lg border p-1.5"
              style={{
                borderColor: settingsOpen ? "var(--accent)" : "var(--border)",
                backgroundColor: settingsOpen ? "var(--accent-soft)" : "var(--bg-surface)",
                color: settingsOpen ? "var(--accent-text)" : "var(--text-secondary)",
              }}
            >
              <Settings size={15} aria-hidden="true" />
            </button>

            {settingsOpen && (
              <div
                className="absolute right-0 top-full z-40 mt-1.5 w-60 rounded-lg border p-3 text-xs shadow-lg"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-strong)",
                }}
              >
                <div className="mb-2 font-semibold" style={{ color: "var(--text-primary)" }}>
                  看板快速設定
                </div>
                <div className="space-y-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setSettingsOpen(false);
                      onOpenOptionsDialog();
                    }}
                    className="w-full rounded border px-2.5 py-1.5 text-left font-medium hover:bg-[var(--bg-subtle)]"
                    style={{ borderColor: "var(--border)", color: "var(--text-primary)" }}
                  >
                    開啟 67 項進階屬性條件
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSettingsOpen(false);
                      onOpenWriteKey();
                    }}
                    className="w-full rounded border px-2.5 py-1.5 text-left font-medium hover:bg-[var(--bg-subtle)]"
                    style={{ borderColor: "var(--border)", color: "var(--text-primary)" }}
                  >
                    設定追蹤寫入金鑰
                  </button>
                  <div
                    className="flex items-center justify-between pt-1 text-[11px] tabular-nums"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <span>版本資訊</span>
                    <span>v{__APP_VERSION__} · {__GIT_SHA__}</span>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Lower Left-Aligned Navigation Tab Bar */}
      <div className="border-t" style={{ borderColor: "var(--border)" }}>
        <nav
          className="mx-auto flex max-w-[1680px] items-center gap-6 px-4 lg:px-5"
          role="tablist"
          aria-label="主檢視切換"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "market"}
            onClick={() => onViewModeChange("market")}
            className="py-2.5 text-sm transition-colors"
            style={{
              fontWeight: viewMode === "market" ? 700 : 500,
              color: viewMode === "market" ? "var(--text-primary)" : "var(--text-secondary)",
            }}
          >
            全部商品
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "spotlight"}
            onClick={() => onViewModeChange("spotlight")}
            className="py-2.5 text-sm transition-colors"
            style={{
              fontWeight: viewMode === "spotlight" ? 700 : 500,
              color: viewMode === "spotlight" ? "var(--text-primary)" : "var(--text-secondary)",
            }}
          >
            各職業重點裝備
          </button>
        </nav>
      </div>
    </header>
  );
}
