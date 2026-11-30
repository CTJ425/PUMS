import { useEffect, useId, useRef, useState } from "react";
import { Bookmark, LogIn, LogOut, Moon, Search, Store, Sun, X } from "lucide-react";
import type { DiscordAuthStatus } from "../../shared/types.ts";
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
  watchlistCount: number;
  watchlistOpen: boolean;
  onToggleWatchlist: () => void;
  theme: "system" | "light" | "dark";
  onCycleTheme: () => void;
  discordAuth?: DiscordAuthStatus;
  onDiscordLogin?: () => void;
  onDiscordLogout?: () => void;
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
  watchlistCount,
  watchlistOpen,
  onToggleWatchlist,
  theme,
  onCycleTheme,
  discordAuth,
  onDiscordLogin,
  onDiscordLogout,
}: CommandBarProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();
  const [dropdownOpen, setDropdownOpen] = useState(false);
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
        {/* Left: Brand Title */}
        <div className="flex items-center gap-2.5">
          <div
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
            style={{ backgroundColor: "var(--accent-cta)", color: "var(--accent-ink)" }}
            aria-hidden="true"
          >
            <Store size={17} />
          </div>
          <h1 className="text-base font-bold tracking-tight" style={{ color: "var(--text-primary)" }}>
            玩樂宇宙交易所看板
          </h1>
        </div>

        {/* Center: Bilingual Search Bar + Floating Autocomplete */}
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
            placeholder={
              dictReady ? "搜尋裝備、道具、屬性（按 / 聚焦）..." : "載入字典中，可直接輸入名稱..."
            }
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
                          style={{ color: "var(--accent-text)" }}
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

        {/* Right: Discord Auth, Watchlist Drawer Trigger, Theme Toggle, Subtle Version Tag */}
        <div className="order-2 flex items-center gap-2 text-xs md:order-3">
          {discordAuth?.configured &&
            (discordAuth.authenticated && discordAuth.user ? (
              <div
                className="inline-flex items-center gap-1.5 rounded-lg border px-2 py-1"
                style={{
                  borderColor: "var(--border)",
                  backgroundColor: "var(--bg-surface)",
                  color: "var(--text-primary)",
                }}
              >
                {discordAuth.user.avatarUrl && (
                  <img
                    src={discordAuth.user.avatarUrl}
                    alt=""
                    className="h-4 w-4 rounded-full"
                    referrerPolicy="no-referrer"
                  />
                )}
                <span className="hidden max-w-[92px] truncate font-medium sm:inline">
                  {discordAuth.user.globalName || discordAuth.user.username}
                </span>
                <button
                  type="button"
                  onClick={onDiscordLogout}
                  aria-label="登出 Discord"
                  title="登出 Discord"
                  className="rounded p-0.5 hover:bg-[var(--bg-subtle)]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <LogOut size={13} aria-hidden="true" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={onDiscordLogin}
                className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-semibold transition-colors hover:bg-[var(--bg-subtle)]"
                style={{
                  borderColor: "var(--accent)",
                  backgroundColor: "var(--accent-soft)",
                  color: "var(--accent-text)",
                }}
                title="使用 Discord 登入以管理個人追蹤清單與通知"
              >
                <LogIn size={13} aria-hidden="true" />
                <span>DC 登入</span>
              </button>
            ))}

          <button
            type="button"
            onClick={onToggleWatchlist}
            aria-expanded={watchlistOpen}
            className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-medium transition-colors hover:bg-[var(--bg-subtle)]"
            style={{
              borderColor: watchlistOpen ? "var(--accent)" : "var(--border)",
              backgroundColor: watchlistOpen ? "var(--accent-soft)" : "var(--bg-surface)",
              color: watchlistOpen ? "var(--accent-text)" : "var(--text-primary)",
            }}
            title="開啟追蹤清單抽屜"
          >
            <Bookmark size={13} aria-hidden="true" />
            <span>追蹤中</span>
            <span
              className="tabular-nums inline-flex h-4 min-w-[18px] items-center justify-center rounded-full px-1 text-[11px] font-bold"
              style={{
                backgroundColor: "var(--accent-cta)",
                color: "var(--accent-ink)",
              }}
            >
              {watchlistCount}
            </span>
          </button>

          <button
            type="button"
            onClick={onCycleTheme}
            aria-label={`切換主題（目前：${theme === "system" ? "跟隨系統" : theme === "dark" ? "深色" : "淺色"}）`}
            title={`切換主題（目前：${theme === "system" ? "自動" : theme === "dark" ? "深色" : "淺色"}）`}
            className="inline-flex items-center justify-center rounded-lg border p-1.5 font-medium hover:bg-[var(--bg-subtle)]"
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

          <span
            data-testid="app-version"
            title={`目前版本 v${__APP_VERSION__} · ${__GIT_SHA__}`}
            aria-label={`版本 v${__APP_VERSION__}`}
            className="tabular-nums hidden select-none rounded-md border px-2 py-1 text-[11px] font-medium sm:inline-block"
            style={{
              borderColor: "var(--border)",
              backgroundColor: "var(--bg-canvas)",
              color: "var(--text-secondary)",
            }}
          >
            v{__APP_VERSION__}
          </span>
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
