import { PanelLeftOpen } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { normalizeExtra } from "../../shared/extraKeys.ts";
import { parseOptionQuery, serializeOptionQuery } from "../../shared/optionCodes.ts";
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
import { CategoryFilterBar } from "../components/CategoryFilterBar.tsx";
import { CommandBar } from "../components/CommandBar.tsx";
import { ItemInspector, type InspectTarget } from "../components/ItemInspector.tsx";
import { JobSpotlightPanel } from "../components/JobSpotlightPanel.tsx";
import { MarketTable } from "../components/MarketTable.tsx";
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
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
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

  // Sync URL query parameters (q, cat, opt) on initial mount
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

  return (
    <div className="min-h-screen">
      <CommandBar
        queryText={market.queryText}
        onQueryChange={(val) => {
          market.updateQueryText(val);
          if (val.trim()) {
            if (viewMode === "spotlight") setViewMode("market");
            if (mobileTab !== "market") setMobileTab("market");
          }
        }}
        onClearQuery={() => market.updateQueryText("")}
        viewMode={viewMode}
        onViewModeChange={(mode) => {
          setViewMode(mode);
          setMobileTab(mode);
        }}
        dictReady={dictReady}
        status={market.status}
        watchlistCount={watchlist.items.length}
        hasWriteKey={watchlist.hasWriteKey}
        onOpenWriteKey={() => watchlist.setWriteKeyModalOpen(true)}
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

      <div className="flex min-h-[calc(100dvh-57px)] items-start">
        {sidebarOpen && (
          <WatchlistSidebar
            items={watchlist.items}
            configured={watchlist.configured}
            loading={watchlist.loading}
            dict={dict}
            variant="sidebar"
            onCollapse={() => setSidebarOpen(false)}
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
        )}

        <main className="min-w-0 flex-1 space-y-3 p-3 pb-20 lg:p-4 lg:pb-8">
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
                <CategoryFilterBar
                  categories={market.categories}
                  selectedCategory={market.selectedCategory}
                  onSelectCategory={(cat) => {
                    market.selectCategory(cat);
                    setViewMode("market");
                  }}
                  supportsOptionFilters={market.categoryParams.supportsOptionFilters}
                  optionFilters={market.optionFilters}
                  onRemoveOptionFilter={(code) =>
                    market.setOptionFilters((prev) => prev.filter((f) => f.code !== code))
                  }
                  onOpenOptionsDialog={() => setAdvOpen(true)}
                  onResetAll={() => {
                    market.selectCategory(null);
                    market.updateQueryText("");
                    market.setOptionFilters([]);
                    setViewMode("market");
                  }}
                />

                {/* Candidate chips when Chinese keyword matches multiple items */}
                {market.searchResolution.mode === "candidates" && (
                  <section
                    className="rounded border p-3"
                    style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
                  >
                    <p className="mb-2 text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                      共找到 {market.searchResolution.totalMatches} 個相符道具（顯示前{" "}
                      {market.searchResolution.candidates.length} 個），請選擇要查詢的道具：
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {market.searchResolution.candidates.map((c) => (
                        <button
                          key={`${c.koName}-${c.itemCode ?? ""}`}
                          type="button"
                          onClick={() => market.pickCandidate(c.koName, c.zhTwName)}
                          className="inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs font-medium"
                          style={{
                            borderColor: "var(--border-strong)",
                            backgroundColor: "var(--bg-canvas)",
                          }}
                        >
                          {c.imgUrl && (
                            <img
                              src={c.imgUrl}
                              alt=""
                              referrerPolicy="no-referrer"
                              className="h-4 w-4 object-contain"
                            />
                          )}
                          <span>{c.zhTwName}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                {(market.error || watchlist.error) && (
                  <div
                    className="rounded border px-3 py-2 text-xs font-medium"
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

                <MarketTable
                  items={market.sortedItems}
                  loading={market.loading}
                  loadingMore={market.loadingMore}
                  hasNext={market.hasNext}
                  requiresSubtype={market.categoryParams.requiresSubtype}
                  sortCol={market.sortCol}
                  sortDir={market.sortDir}
                  onToggleSort={market.toggleSort}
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
      </div>

      <ItemInspector
        target={inspectTarget}
        optionFilters={viewMode === "spotlight" ? [] : market.optionFilters}
        watchlistItems={watchlist.items}
        dict={dict}
        onClose={() => setInspectTarget(null)}
        onAddWatchlist={watchlist.addItem}
      />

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
          setMobileTab(tab);
          if (tab === "market" || tab === "spotlight") {
            setViewMode(tab);
          }
        }}
      />

      {!sidebarOpen && (
        <div className="fixed bottom-2.5 left-2.5 z-20 hidden items-center gap-1.5 lg:flex">
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            aria-label="展開自選盯盤欄"
            className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-xs font-semibold"
            style={{
              borderColor: "var(--border-strong)",
              backgroundColor: "var(--bg-surface)",
              color: "var(--text-primary)",
            }}
          >
            <PanelLeftOpen size={13} aria-hidden="true" />
            <span>自選盯盤 ({watchlist.items.length})</span>
          </button>
          <div
            data-testid="app-version"
            aria-label="版本資訊"
            className="pointer-events-none select-none rounded border px-2 py-0.5 text-[11px] font-medium tabular-nums"
            style={{
              borderColor: "var(--border)",
              backgroundColor: "color-mix(in srgb, var(--bg-surface) 92%, transparent)",
              color: "var(--text-secondary)",
            }}
          >
            v{__APP_VERSION__} · {__GIT_SHA__}
          </div>
        </div>
      )}
    </div>
  );
}
