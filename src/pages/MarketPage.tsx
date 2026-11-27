import { useCallback, useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { findCategoryPath, getCategoryLabelZhTw } from "../../shared/categories.ts";
import { normalizeExtra } from "../../shared/extraKeys.ts";
import {
  OPTION_DEF_MAP,
  parseOptionQuery,
  serializeOptionQuery,
} from "../../shared/optionCodes.ts";
import {
  ARMOUR_MAIN_STAT_PCT_MIN,
  clampStatPct,
  isSpotlightJobId,
  isSpotlightSlot,
  isSpotlightStatOp,
  type SpotlightJobId,
  type SpotlightSlot,
  type SpotlightStatOp,
} from "../../shared/spotlight.ts";
import { AdvancedOptionsDialog } from "../components/AdvancedOptionsDialog.tsx";
import {
  CategorySidebar,
  JOB_SHORTCUT_MAP,
  type JobShortcutId,
} from "../components/CategorySidebar.tsx";
import { CommandBar } from "../components/CommandBar.tsx";
import { ItemInspector, type InspectTarget } from "../components/ItemInspector.tsx";
import { JobSpotlightPanel } from "../components/JobSpotlightPanel.tsx";
import { MarketCardList, type FilterChipItem } from "../components/MarketCardList.tsx";
import { MobileBottomNav, type MobileNavTab } from "../components/MobileBottomNav.tsx";
import { WatchlistKeyDialog } from "../components/WatchlistKeyDialog.tsx";
import { WatchlistSidebar } from "../components/WatchlistSidebar.tsx";
import { useDictionary } from "../hooks/useDictionary.ts";
import { useMarketSearch } from "../hooks/useMarketSearch.ts";
import { useWatchlist } from "../hooks/useWatchlist.ts";

export function MarketPage() {
  const { dict, dictReady } = useDictionary();
  const market = useMarketSearch(dict);
  const watchlist = useWatchlist();

  const [advOpen, setAdvOpen] = useState(false);
  const [watchlistOpen, setWatchlistOpen] = useState(false);
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);
  const [activeJob, setActiveJob] = useState<JobShortcutId | null>(null);
  const [prioritizeBelowAvg, setPrioritizeBelowAvg] = useState(false);
  const [medianPriceMap, setMedianPriceMap] = useState<Map<string, number>>(() => new Map());

  const [viewMode, setViewMode] = useState<"market" | "spotlight">(() => {
    try {
      const sp = new URLSearchParams(window.location.search);
      return sp.get("view") === "spotlight" ? "spotlight" : "market";
    } catch {
      return "market";
    }
  });
  const [mobileTab, setMobileTab] = useState<MobileNavTab>(() => viewMode);
  const [spotlightJob, setSpotlightJob] = useState<SpotlightJobId>(() => {
    try {
      const job = new URLSearchParams(window.location.search).get("job");
      return isSpotlightJobId(job) ? job : "warrior";
    } catch {
      return "warrior";
    }
  });
  const [spotlightSlot, setSpotlightSlot] = useState<SpotlightSlot>(() => {
    try {
      const slot = new URLSearchParams(window.location.search).get("slot");
      return isSpotlightSlot(slot) ? slot : "weapon";
    } catch {
      return "weapon";
    }
  });
  const [statOp, setStatOp] = useState<SpotlightStatOp>(() => {
    try {
      const op = new URLSearchParams(window.location.search).get("op");
      return isSpotlightStatOp(op) ? op : "gte";
    } catch {
      return "gte";
    }
  });
  const [statPct, setStatPct] = useState<number>(() => {
    try {
      const pct = new URLSearchParams(window.location.search).get("pct");
      return pct != null ? clampStatPct(pct) : ARMOUR_MAIN_STAT_PCT_MIN;
    } catch {
      return ARMOUR_MAIN_STAT_PCT_MIN;
    }
  });
  const [theme, setTheme] = useState<"system" | "light" | "dark">(() => {
    try {
      const saved = localStorage.getItem("color-scheme");
      if (saved === "light" || saved === "dark") return saved;
    } catch {}
    return "system";
  });

  const applyColorSchemeMeta = useCallback((mode: "system" | "light" | "dark") => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    if (meta) {
      meta.content = mode === "system" ? "light dark" : mode;
    }
  }, []);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== "color-scheme") return;
      const next = e.newValue === "light" || e.newValue === "dark" ? e.newValue : "system";
      setTheme(next);
      applyColorSchemeMeta(next);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [applyColorSchemeMeta]);

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const q = sp.get("q");
    const cat = sp.get("cat");
    const opt = sp.get("opt");
    if (cat) market.selectCategory(cat);
    if (q) market.updateQueryText(q);
    if (opt) market.setOptionFilters(parseOptionQuery(opt));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const sp = new URLSearchParams();
    if (viewMode === "spotlight") {
      sp.set("view", "spotlight");
      sp.set("job", spotlightJob);
      sp.set("slot", spotlightSlot);
      if (spotlightSlot === "armour_accessory") {
        sp.set("op", statOp);
        sp.set("pct", String(statPct));
      }
    } else {
      if (market.queryText.trim()) sp.set("q", market.queryText.trim());
      if (market.selectedCategory) sp.set("cat", market.selectedCategory);
      const serialized = serializeOptionQuery(market.optionFilters);
      if (serialized) sp.set("opt", serialized);
    }
    const nextUrl = `${window.location.pathname}${sp.toString() ? `?${sp.toString()}` : ""}`;
    window.history.replaceState(null, "", nextUrl);
  }, [
    viewMode,
    spotlightJob,
    spotlightSlot,
    statOp,
    statPct,
    market.queryText,
    market.selectedCategory,
    market.optionFilters,
  ]);

  const cycleTheme = useCallback(() => {
    setTheme((prev) => {
      const next = prev === "system" ? "dark" : prev === "dark" ? "light" : "system";
      try {
        if (next === "system") {
          localStorage.removeItem("color-scheme");
        } else {
          localStorage.setItem("color-scheme", next);
        }
      } catch {}
      applyColorSchemeMeta(next);
      return next;
    });
  }, [applyColorSchemeMeta]);

  const handleMedianLoaded = useCallback((itemCode: string, medianPrice: number) => {
    setMedianPriceMap((prev) => {
      if (prev.get(itemCode) === medianPrice) return prev;
      const next = new Map(prev);
      next.set(itemCode, medianPrice);
      return next;
    });
  }, []);

  const autocompleteItems = useMemo(
    () => (market.queryText.trim() ? dict.searchCandidates(market.queryText, 15) : []),
    [dict, market.queryText],
  );

  const cachedPrices = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of market.sortedItems) {
      if (item.itemCode) map.set(item.itemCode, item.minPrice);
      if (item.itemName) map.set(item.itemName, item.minPrice);
    }
    for (const wl of watchlist.items) {
      const p = wl.latest_snapshot?.min_price;
      if (p != null) {
        if (wl.item_code && !map.has(wl.item_code)) map.set(wl.item_code, p);
        if (wl.item_name_ko && !map.has(wl.item_name_ko)) map.set(wl.item_name_ko, p);
      }
    }
    return map;
  }, [market.sortedItems, watchlist.items]);

  const watchlistCodeSet = useMemo(
    () => new Set(watchlist.items.map((w) => w.item_code)),
    [watchlist.items],
  );

  const filterChips = useMemo<FilterChipItem[]>(() => {
    const chips: FilterChipItem[] = [];
    if (activeJob) {
      const cfg = JOB_SHORTCUT_MAP.get(activeJob);
      if (cfg) {
        chips.push({
          id: `job-${activeJob}`,
          label: cfg.chipLabel,
          onRemove: () => setActiveJob(null),
        });
      }
    }
    if (market.selectedCategory) {
      const trail = findCategoryPath(market.categories, market.selectedCategory);
      const leaf = trail?.[trail.length - 1];
      const catLabel = leaf ? getCategoryLabelZhTw(leaf) : market.selectedCategory;
      chips.push({
        id: `cat-${market.selectedCategory}`,
        label: catLabel,
        onRemove: () => market.selectCategory(null),
      });
    }
    if (market.queryText.trim()) {
      chips.push({
        id: "query-text",
        label: `關鍵字：${market.queryText.trim()}`,
        onRemove: () => market.updateQueryText(""),
      });
    }
    if (market.categoryParams.supportsOptionFilters) {
      for (const f of market.optionFilters) {
        const def = OPTION_DEF_MAP.get(f.code);
        const label = def?.labelZhTw ?? String(f.code);
        let valText = "";
        if (def?.kind === "choice") {
          valText = def.choiceLabelsZhTw?.[f.min ?? 0] ?? String(f.min);
        } else if (def?.kind === "toggle") {
          valText = "包含";
        } else {
          valText = `${f.min ?? ""}~${f.max ?? ""}`;
        }
        chips.push({
          id: `opt-${f.code}`,
          label: `${label} ${valText}`,
          onRemove: () =>
            market.setOptionFilters((prev) => prev.filter((item) => item.code !== f.code)),
        });
      }
    }
    return chips;
  }, [
    activeJob,
    market,
  ]);

  const clearAllFilters = useCallback(() => {
    setActiveJob(null);
    market.selectCategory(null);
    market.updateQueryText("");
    market.setOptionFilters([]);
  }, [market]);

  return (
    <div className="min-h-screen" style={{ backgroundColor: "var(--bg-canvas)" }}>
      <CommandBar
        queryText={market.queryText}
        onQueryChange={(val) => {
          market.updateQueryText(val);
          if (val.trim()) {
            if (viewMode === "spotlight") {
              setViewMode("market");
              setInspectTarget(null);
            }
            if (mobileTab !== "market") setMobileTab("market");
          }
        }}
        onClearQuery={() => market.updateQueryText("")}
        autocompleteItems={autocompleteItems}
        cachedPrices={cachedPrices}
        onPickAutocomplete={(cand) => {
          setViewMode("market");
          setMobileTab("market");
          market.pickCandidate(cand.koName, cand.zhTwName);
          if (cand.itemCode && cand.mainType) {
            setInspectTarget({
              itemCode: cand.itemCode,
              itemMainType: cand.mainType,
              itemSubType: cand.subType ?? null,
              itemNameKo: cand.koName,
              initialExtra: null,
            });
          }
        }}
        onSubmitSearch={() => {
          setViewMode("market");
          setMobileTab("market");
          market.submitMultiSearch();
        }}
        viewMode={viewMode}
        onViewModeChange={(mode) => {
          if (mode !== viewMode) setInspectTarget(null);
          setViewMode(mode);
          setMobileTab(mode);
        }}
        dictReady={dictReady}
        status={market.status}
        watchlistCount={watchlist.items.length}
        watchlistOpen={watchlistOpen}
        onToggleWatchlist={() => setWatchlistOpen((o) => !o)}
        hasWriteKey={watchlist.hasWriteKey}
        onOpenWriteKey={() => watchlist.setWriteKeyModalOpen(true)}
        onOpenOptionsDialog={() => setAdvOpen(true)}
        theme={theme}
        onCycleTheme={cycleTheme}
      />

      {market.status?.closed && (
        <div
          className="border-b px-4 py-2 text-center text-xs font-semibold"
          style={{
            borderColor: "var(--negative)",
            color: "var(--negative)",
            backgroundColor: "color-mix(in srgb, var(--negative) 10%, transparent)",
          }}
        >
          官方交易所目前維護中（{market.status.reopenAt ?? "預計稍後恢復"}），Cron 快照暫停寫入以免記錄錯誤低價。
        </div>
      )}

      {/* 3-Column Workbench */}
      <div className="mx-auto flex max-w-[1680px] flex-col items-start gap-4 px-4 py-4 pb-20 lg:flex-row lg:px-5 lg:pb-10">
        {viewMode === "market" && mobileTab !== "watchlist" && (
          <div className="w-full shrink-0 space-y-2 lg:sticky lg:top-[112px] lg:w-[252px]">
            <CategorySidebar
              categories={market.categories}
              selectedCategory={market.selectedCategory}
              onSelectCategory={(cat) => {
                market.selectCategory(cat);
                setViewMode("market");
              }}
              activeJob={activeJob}
              onSelectJob={setActiveJob}
              supportsOptionFilters={market.categoryParams.supportsOptionFilters}
              optionFilters={market.optionFilters}
              onChangeOptionFilters={market.setOptionFilters}
              onOpenOptionsDialog={() => setAdvOpen(true)}
            />
            <div
              data-testid="app-version"
              aria-label="版本資訊"
              className="hidden select-none px-1 text-[11px] font-medium tabular-nums lg:block"
              style={{ color: "var(--text-secondary)" }}
            >
              v{__APP_VERSION__} · {__GIT_SHA__}
            </div>
          </div>
        )}

        <main className="min-w-0 w-full flex-1 space-y-3">
          {mobileTab === "watchlist" && (
            <div className="lg:hidden">
              <WatchlistSidebar
                items={watchlist.items}
                configured={watchlist.configured}
                loading={watchlist.loading}
                dict={dict}
                variant="page"
                onRefresh={() => void watchlist.reload()}
                onSelect={(wl) =>
                  setInspectTarget({
                    itemCode: wl.item_code,
                    itemMainType: wl.item_main_type,
                    itemSubType: wl.item_sub_type,
                    itemNameKo: wl.item_name_ko,
                    initialExtra: wl.extra_filter,
                  })
                }
                onUpdateTarget={watchlist.setTargetPrice}
                onRemove={watchlist.removeItem}
              />
            </div>
          )}

          <div className={mobileTab === "watchlist" ? "hidden space-y-3 lg:block" : "space-y-3"}>
            {viewMode === "spotlight" ? (
              <JobSpotlightPanel
                job={spotlightJob}
                slot={spotlightSlot}
                statOp={statOp}
                statPct={statPct}
                onJobChange={setSpotlightJob}
                onSlotChange={setSpotlightSlot}
                onStatOpChange={setStatOp}
                onStatPctChange={setStatPct}
                onInspect={(variant) =>
                  setInspectTarget({
                    itemCode: variant.itemCode,
                    itemMainType: variant.mainType,
                    itemSubType: variant.subType,
                    itemNameKo: variant.nameKo,
                    initialExtra: variant.extra,
                  })
                }
                onTrack={(variant) => {
                  void watchlist.addItem({
                    item_code: variant.itemCode,
                    item_main_type: variant.mainType,
                    item_sub_type: variant.subType,
                    item_name_ko: variant.nameKo,
                    item_name_zhtw: dict.getZhTwName(variant.nameKo),
                    extra_filter: normalizeExtra(variant.extra),
                    target_price: null,
                  });
                }}
                dict={dict}
              />
            ) : (
              <>
                {(market.error || watchlist.error) && (
                  <div
                    className="rounded-lg border px-3 py-2 text-xs font-medium"
                    style={{
                      borderColor: "var(--negative)",
                      color: "var(--negative)",
                      backgroundColor: "var(--bg-surface)",
                    }}
                    role="alert"
                  >
                    {market.error || watchlist.error}
                  </div>
                )}

                <MarketCardList
                  items={market.sortedItems}
                  loading={market.loading}
                  loadingMore={market.loadingMore}
                  hasNext={market.hasNext}
                  requiresSubtype={market.categoryParams.requiresSubtype}
                  selectedItemCode={inspectTarget?.itemCode ?? null}
                  watchlistCodeSet={watchlistCodeSet}
                  medianPriceMap={medianPriceMap}
                  filterChips={filterChips}
                  onClearAllFilters={clearAllFilters}
                  onRefresh={() => void market.reload()}
                  prioritizeBelowAvg={prioritizeBelowAvg}
                  onTogglePrioritizeBelowAvg={() => setPrioritizeBelowAvg((v) => !v)}
                  sortCol={market.sortCol}
                  sortDir={market.sortDir}
                  onChangeSort={market.setSort}
                  onLoadMore={() => void market.loadMore()}
                  onInspect={(item) =>
                    setInspectTarget({
                      itemCode: item.itemCode,
                      itemMainType: item.itemMainType,
                      itemSubType: item.itemSubType,
                      itemNameKo: item.itemName,
                      initialExtra: item.itemOption,
                    })
                  }
                  onTrack={(item) => {
                    void watchlist.addItem({
                      item_code: item.itemCode,
                      item_main_type: item.itemMainType,
                      item_sub_type: item.itemSubType,
                      item_name_ko: item.itemName,
                      item_name_zhtw: dict.getZhTwName(item.itemName),
                      extra_filter: normalizeExtra(item.itemOption),
                      target_price: null,
                    });
                  }}
                  dict={dict}
                />
              </>
            )}
          </div>

          <div
            data-testid="app-version-mobile"
            aria-label="版本資訊"
            className="pt-1 text-left text-[11px] font-medium tabular-nums lg:hidden"
            style={{ color: "var(--text-secondary)" }}
          >
            v{__APP_VERSION__} · {__GIT_SHA__}
          </div>
        </main>

        {/* Right Detail Panel (sticky 360px column on >=1200px, drawer on smaller screens) */}
        <ItemInspector
          target={inspectTarget}
          optionFilters={viewMode === "spotlight" ? [] : market.optionFilters}
          watchlistItems={watchlist.items}
          dict={dict}
          onClose={() => setInspectTarget(null)}
          onMedianLoaded={handleMedianLoaded}
          onAddWatchlist={watchlist.addItem}
        />
      </div>

      {/* Watchlist Drawer opened via Header "追蹤中" pill */}
      {watchlistOpen && (
        <div className="fixed inset-0 z-40 flex justify-end bg-black/30">
          <div className="h-full w-full max-w-sm overflow-y-auto bg-[var(--bg-surface)] shadow-xl">
            <div
              className="flex items-center justify-between border-b px-4 py-3"
              style={{ borderColor: "var(--border)" }}
            >
              <span className="text-sm font-bold">我的追蹤清單 ({watchlist.items.length})</span>
              <button
                type="button"
                onClick={() => setWatchlistOpen(false)}
                aria-label="關閉追蹤清單"
                className="rounded p-1 hover:bg-[var(--bg-subtle)]"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
            <div className="p-3">
              <WatchlistSidebar
                items={watchlist.items}
                configured={watchlist.configured}
                loading={watchlist.loading}
                dict={dict}
                variant="page"
                onRefresh={() => void watchlist.reload()}
                onSelect={(wl) => {
                  setWatchlistOpen(false);
                  setInspectTarget({
                    itemCode: wl.item_code,
                    itemMainType: wl.item_main_type,
                    itemSubType: wl.item_sub_type,
                    itemNameKo: wl.item_name_ko,
                    initialExtra: wl.extra_filter,
                  });
                }}
                onUpdateTarget={watchlist.setTargetPrice}
                onRemove={watchlist.removeItem}
              />
            </div>
          </div>
        </div>
      )}

      <AdvancedOptionsDialog
        open={advOpen}
        initialFilters={market.optionFilters}
        onClose={() => setAdvOpen(false)}
        onApply={market.setOptionFilters}
      />

      <WatchlistKeyDialog
        open={watchlist.writeKeyModalOpen}
        onClose={() => watchlist.setWriteKeyModalOpen(false)}
        onSave={watchlist.saveWriteKey}
      />

      <MobileBottomNav
        activeTab={mobileTab}
        watchlistCount={watchlist.items.length}
        onSelectTab={(tab) => {
          if (tab !== mobileTab) setInspectTarget(null);
          setMobileTab(tab);
          if (tab === "market" || tab === "spotlight") {
            setViewMode(tab);
          }
        }}
      />

      {viewMode === "spotlight" && (
        <div
          data-testid="app-version"
          aria-label="版本資訊"
          className="pointer-events-none fixed bottom-2.5 left-2.5 z-20 hidden select-none rounded border px-2 py-0.5 text-[11px] font-medium tabular-nums lg:block"
          style={{
            borderColor: "var(--border)",
            backgroundColor: "color-mix(in srgb, var(--bg-surface) 92%, transparent)",
            color: "var(--text-secondary)",
          }}
        >
          v{__APP_VERSION__} · {__GIT_SHA__}
        </div>
      )}
    </div>
  );
}
