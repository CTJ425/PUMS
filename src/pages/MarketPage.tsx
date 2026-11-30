import { useCallback, useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { findCategoryPath, getCategoryLabelZhTw } from "../../shared/categories.ts";
import { normalizeExtra } from "../../shared/extraKeys.ts";
import { canonicalizeItemKey } from "../../shared/itemKey.ts";
import {
  OPTION_DEF_MAP,
  parseOptionQuery,
  serializeOptionUrlQuery,
} from "../../shared/optionCodes.ts";
import { clearRateLimitedBenchmarks } from "../hooks/useBenchmarks.ts";
import {
  ARMOUR_MAIN_STAT_PCT_MIN,
  MAGE_WEAPON_MAGIC_PCT_MIN,
  SPOTLIGHT_JOBS,
  WEAPON_PHYS_ATT_MIN,
  clampSpotlightThreshold,
  isSpotlightJobId,
  isSpotlightSlot,
  isSpotlightStatOp,
  type SpotlightJobId,
  type SpotlightSlot,
  type SpotlightStatOp,
} from "../../shared/spotlight.ts";
import { AdvancedOptionsDialog } from "../components/AdvancedOptionsDialog.tsx";
import { CategorySidebar } from "../components/CategorySidebar.tsx";
import { CommandBar } from "../components/CommandBar.tsx";
import { DiscordWebhookDialog } from "../components/DiscordWebhookDialog.tsx";
import { ItemInspector, type InspectTarget } from "../components/ItemInspector.tsx";
import { JobSpotlightPanel } from "../components/JobSpotlightPanel.tsx";
import { MarketCardList, type FilterChipItem } from "../components/MarketCardList.tsx";
import { MobileBottomNav, type MobileNavTab } from "../components/MobileBottomNav.tsx";
import { WatchlistKeyDialog } from "../components/WatchlistKeyDialog.tsx";
import { WatchlistSidebar } from "../components/WatchlistSidebar.tsx";
import { useDictionary } from "../hooks/useDictionary.ts";
import { useDiscordAuth } from "../hooks/useDiscordAuth.ts";
import { useMarketSearch } from "../hooks/useMarketSearch.ts";
import { useWatchlist } from "../hooks/useWatchlist.ts";

export function MarketPage() {
  const { dict, dictReady, dictError } = useDictionary();
  const initialSearch = useMemo(() => {
    try {
      const sp = new URLSearchParams(window.location.search);
      const isSpotlightView = sp.get("view") === "spotlight";
      const rawJob = !isSpotlightView ? sp.get("job") : null;
      return {
        category: sp.get("cat") || null,
        job: isSpotlightJobId(rawJob) ? rawJob : null,
        query: sp.get("q") || "",
        options: parseOptionQuery(sp.get("opt")),
      };
    } catch {
      return { category: null, job: null, query: "", options: [] };
    }
  }, []);
  const market = useMarketSearch(dict, dictReady, initialSearch);
  const discord = useDiscordAuth();
  const watchlist = useWatchlist({
    discordConfigured: discord.auth.configured,
    discordAuthenticated: discord.auth.authenticated,
    onRequireDiscordLogin: discord.login,
  });

  const [advOpen, setAdvOpen] = useState(false);
  const [webhookDialogOpen, setWebhookDialogOpen] = useState(false);
  const [watchlistOpen, setWatchlistOpen] = useState(false);
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);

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
      const sp = new URLSearchParams(window.location.search);
      if (sp.get("view") !== "spotlight") return "warrior";
      const job = sp.get("job");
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
  const [armourOp, setArmourOp] = useState<SpotlightStatOp>(() => {
    try {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get("slot") === "armour_accessory") {
        const op = sp.get("op");
        if (isSpotlightStatOp(op)) return op;
      }
    } catch {}
    return "gte";
  });
  const [armourPct, setArmourPct] = useState<number>(() => {
    try {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get("slot") === "armour_accessory" && sp.get("pct") != null) {
        return clampSpotlightThreshold(sp.get("pct"), "warrior", "armour_accessory");
      }
    } catch {}
    return ARMOUR_MAIN_STAT_PCT_MIN;
  });
  const [physWeaponOp, setPhysWeaponOp] = useState<SpotlightStatOp>(() => {
    try {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get("slot") !== "armour_accessory" && sp.get("job") !== "magician") {
        const op = sp.get("op");
        if (isSpotlightStatOp(op)) return op;
      }
    } catch {}
    return "gte";
  });
  const [physWeaponVal, setPhysWeaponVal] = useState<number>(() => {
    try {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get("slot") !== "armour_accessory" && sp.get("job") !== "magician" && sp.get("pct") != null) {
        return clampSpotlightThreshold(sp.get("pct"), "warrior", "weapon");
      }
    } catch {}
    return WEAPON_PHYS_ATT_MIN;
  });
  const [mageWeaponOp, setMageWeaponOp] = useState<SpotlightStatOp>(() => {
    try {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get("slot") !== "armour_accessory" && sp.get("job") === "magician") {
        const op = sp.get("op");
        if (isSpotlightStatOp(op)) return op;
      }
    } catch {}
    return "gte";
  });
  const [mageWeaponVal, setMageWeaponVal] = useState<number>(() => {
    try {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get("slot") !== "armour_accessory" && sp.get("job") === "magician" && sp.get("pct") != null) {
        return clampSpotlightThreshold(sp.get("pct"), "magician", "weapon");
      }
    } catch {}
    return MAGE_WEAPON_MAGIC_PCT_MIN;
  });

  const activeSpotlightOp =
    spotlightSlot === "armour_accessory"
      ? armourOp
      : spotlightJob === "magician"
        ? mageWeaponOp
        : physWeaponOp;
  const activeSpotlightVal =
    spotlightSlot === "armour_accessory"
      ? armourPct
      : spotlightJob === "magician"
        ? mageWeaponVal
        : physWeaponVal;

  const handleSpotlightOpChange = useCallback(
    (op: SpotlightStatOp) => {
      if (spotlightSlot === "armour_accessory") setArmourOp(op);
      else if (spotlightJob === "magician") setMageWeaponOp(op);
      else setPhysWeaponOp(op);
    },
    [spotlightJob, spotlightSlot],
  );

  const handleSpotlightValChange = useCallback(
    (val: number) => {
      if (spotlightSlot === "armour_accessory") setArmourPct(val);
      else if (spotlightJob === "magician") setMageWeaponVal(val);
      else setPhysWeaponVal(val);
    },
    [spotlightJob, spotlightSlot],
  );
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
    if (!watchlistOpen || advOpen || webhookDialogOpen || watchlist.writeKeyModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setWatchlistOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [watchlistOpen, advOpen, webhookDialogOpen, watchlist.writeKeyModalOpen]);

  useEffect(() => {
    const sp = new URLSearchParams();
    if (viewMode === "spotlight") {
      sp.set("view", "spotlight");
      sp.set("job", spotlightJob);
      sp.set("slot", spotlightSlot);
      sp.set("op", activeSpotlightOp);
      sp.set("pct", String(activeSpotlightVal));
    } else {
      if (market.queryText.trim()) sp.set("q", market.queryText.trim());
      if (market.selectedCategory) sp.set("cat", market.selectedCategory);
      if (market.effectiveJobId) sp.set("job", market.effectiveJobId);
      const serialized = serializeOptionUrlQuery(market.optionFilters);
      if (serialized) sp.set("opt", serialized);
    }
    const nextUrl = `${window.location.pathname}${sp.toString() ? `?${sp.toString()}` : ""}`;
    window.history.replaceState(null, "", nextUrl);
  }, [
    viewMode,
    spotlightJob,
    spotlightSlot,
    activeSpotlightOp,
    activeSpotlightVal,
    market.queryText,
    market.selectedCategory,
    market.effectiveJobId,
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

  const watchlistKeySet = useMemo(
    () => new Set(watchlist.items.map((w) => w.item_key)),
    [watchlist.items],
  );

  const selectedItemKey = useMemo(() => {
    if (!inspectTarget) return null;
    return canonicalizeItemKey(
      inspectTarget.itemMainType,
      inspectTarget.itemSubType,
      inspectTarget.itemCode,
      normalizeExtra(inspectTarget.initialExtra ?? null),
    );
  }, [inspectTarget]);

  const selectedCategoryTrail = useMemo(
    () =>
      market.selectedCategory
        ? findCategoryPath(market.categories, market.selectedCategory)
        : null,
    [market.categories, market.selectedCategory],
  );

  const isLeafCategorySelected = useMemo(() => {
    if (!selectedCategoryTrail || selectedCategoryTrail.length === 0) return false;
    const leaf = selectedCategoryTrail[selectedCategoryTrail.length - 1];
    return !leaf.children || leaf.children.length === 0;
  }, [selectedCategoryTrail]);

  const filterChips = useMemo<FilterChipItem[]>(() => {
    const chips: FilterChipItem[] = [];
    if (market.selectedCategory) {
      const leaf = selectedCategoryTrail?.[selectedCategoryTrail.length - 1];
      const catLabel = leaf ? getCategoryLabelZhTw(leaf) : market.selectedCategory;
      chips.push({
        id: `cat-${market.selectedCategory}`,
        label: catLabel,
        onRemove: () => {
          setInspectTarget(null);
          market.selectCategory(null);
        },
      });
    }
    if (market.effectiveJobId) {
      chips.push({
        id: `job-${market.effectiveJobId}`,
        label: `職業：${SPOTLIGHT_JOBS[market.effectiveJobId].labelZh}`,
        onRemove: () => {
          setInspectTarget(null);
          market.selectJob(null);
        },
      });
    }
    if (market.queryText.trim()) {
      chips.push({
        id: "query-text",
        label: `關鍵字：${market.queryText.trim()}`,
        onRemove: () => {
          setInspectTarget(null);
          market.updateQueryText("");
        },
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
  }, [market, selectedCategoryTrail]);

  const clearAllFilters = useCallback(() => {
    setInspectTarget(null);
    market.selectCategory(null);
    market.selectJob(null);
    market.updateQueryText("");
    market.setOptionFilters([]);
  }, [market]);

  return (
    <div className="min-h-screen" style={{ backgroundColor: "var(--bg-canvas)" }}>
      <CommandBar
        queryText={market.queryText}
        onQueryChange={(val) => {
          market.updateQueryText(val);
          if (!val.trim()) {
            setInspectTarget(null);
          } else {
            if (viewMode === "spotlight") {
              setViewMode("market");
              setInspectTarget(null);
            }
            if (mobileTab !== "market") setMobileTab("market");
          }
        }}
        onClearQuery={() => {
          setInspectTarget(null);
          market.updateQueryText("");
        }}
        autocompleteItems={autocompleteItems}
        cachedPrices={cachedPrices}
        onPickAutocomplete={(cand) => {
          setViewMode("market");
          setMobileTab("market");
          if (market.selectedCategory) {
            market.selectCategory(null);
          }
          if (market.selectedJob) {
            market.selectJob(null);
          }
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
        watchlistCount={watchlist.items.length}
        watchlistOpen={watchlistOpen}
        onToggleWatchlist={() => setWatchlistOpen((o) => !o)}
        theme={theme}
        onCycleTheme={cycleTheme}
        discordAuth={discord.auth}
        onDiscordLogin={discord.login}
        onDiscordLogout={() => void discord.logout()}
      />

      {discord.authBannerError && (
        <div
          className="flex items-center justify-center gap-2 border-b px-4 py-2 text-xs font-semibold"
          style={{
            borderColor: "var(--negative)",
            color: "var(--negative)",
            backgroundColor: "var(--negative-soft)",
          }}
          role="alert"
        >
          <span>{discord.authBannerError}</span>
          <button
            type="button"
            onClick={discord.dismissAuthBannerError}
            aria-label="關閉登入錯誤訊息"
            className="rounded p-0.5 hover:bg-black/10"
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}

      {market.status?.closed && (
        <div
          className="border-b px-4 py-2 text-center text-xs font-semibold"
          style={{
            borderColor: "var(--negative)",
            color: "var(--negative)",
            backgroundColor: "var(--negative-soft)",
          }}
        >
          官方交易所目前維護中（{market.status.reopenAt ?? "預計稍後恢復"}），定時快照已暫停寫入以免記錄錯誤低價。
        </div>
      )}

      {/* 3-Column Workbench */}
      <div className="mx-auto flex max-w-[1680px] flex-col items-start gap-4 px-4 py-4 pb-20 lg:flex-row lg:px-5 lg:pb-10">
        {viewMode === "market" && (
          <div
            className={
              mobileTab === "watchlist"
                ? "hidden w-full lg:block lg:w-auto"
                : "max-h-[44dvh] w-full overflow-y-auto lg:max-h-none lg:w-auto lg:overflow-visible"
            }
          >
            <CategorySidebar
              categories={market.categories}
              selectedCategory={market.selectedCategory}
              onSelectCategory={(cat) => {
                if (cat !== market.selectedCategory) setInspectTarget(null);
                market.selectCategory(cat);
                setViewMode("market");
              }}
              selectedJob={market.selectedJob}
              supportsJobFilter={market.categoryParams.supportsJobFilter}
              onSelectJob={(jobId) => {
                setInspectTarget(null);
                market.selectJob(jobId);
                setViewMode("market");
              }}
              supportsOptionFilters={market.categoryParams.supportsOptionFilters}
              optionFilters={market.optionFilters}
              onChangeOptionFilters={market.setOptionFilters}
              onOpenOptionsDialog={() => setAdvOpen(true)}
            />
          </div>
        )}

        <main className="min-w-0 w-full flex-1 space-y-3">
          {(watchlist.error || dictError) && (
            <div
              className="rounded-lg border px-3 py-2 text-xs font-medium"
              style={{
                borderColor: "var(--negative)",
                color: "var(--negative)",
                backgroundColor: "var(--bg-surface)",
              }}
              role="alert"
            >
              {watchlist.error || dictError}
            </div>
          )}

          {mobileTab === "watchlist" && (
            <div
              className="rounded-[10px] border p-3.5 lg:hidden"
              style={{
                borderColor: "var(--border)",
                backgroundColor: "var(--bg-surface)",
              }}
            >
              <WatchlistSidebar
                items={watchlist.items}
                configured={watchlist.configured}
                requiresAuth={watchlist.requiresAuth}
                loading={watchlist.loading}
                hasWriteKey={watchlist.hasWriteKey}
                discordAuth={discord.auth}
                discordWebhook={discord.webhook}
                dict={dict}
                onOpenWriteKey={() => watchlist.setWriteKeyModalOpen(true)}
                onDiscordLogin={discord.login}
                onOpenDiscordWebhook={() => setWebhookDialogOpen(true)}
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
                statOp={activeSpotlightOp}
                statPct={activeSpotlightVal}
                watchlistKeySet={watchlistKeySet}
                onJobChange={setSpotlightJob}
                onSlotChange={setSpotlightSlot}
                onStatOpChange={handleSpotlightOpChange}
                onStatPctChange={handleSpotlightValChange}
                onInspect={(variant) =>
                  setInspectTarget({
                    itemCode: variant.itemCode,
                    itemMainType: variant.mainType,
                    itemSubType: variant.subType,
                    itemNameKo: variant.nameKo,
                    initialExtra: variant.extra,
                    initialMinPrice: variant.minPrice,
                  })
                }
                onTrack={(variant) => {
                  if (watchlistKeySet.has(variant.variantId)) {
                    setInspectTarget({
                      itemCode: variant.itemCode,
                      itemMainType: variant.mainType,
                      itemSubType: variant.subType,
                      itemNameKo: variant.nameKo,
                      initialExtra: variant.extra,
                      initialMinPrice: variant.minPrice,
                    });
                    return;
                  }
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
                {market.error && (
                  <div
                    className="rounded-lg border px-3 py-2 text-xs font-medium"
                    style={{
                      borderColor: "var(--negative)",
                      color: "var(--negative)",
                      backgroundColor: "var(--bg-surface)",
                    }}
                    role="alert"
                  >
                    {market.error}
                  </div>
                )}

                <MarketCardList
                  items={market.sortedItems}
                  loading={market.loading}
                  loadingMore={market.loadingMore}
                  hasNext={market.hasNext}
                  requiresSubtype={market.categoryParams.requiresSubtype}
                  isLeafCategorySelected={isLeafCategorySelected}
                  selectedItemKey={selectedItemKey}
                  watchlistKeySet={watchlistKeySet}
                  filterChips={filterChips}
                  onClearAllFilters={clearAllFilters}
                  onRefresh={() => {
                    clearRateLimitedBenchmarks();
                    void market.reload();
                  }}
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
                      initialMinPrice: item.minPrice,
                    })
                  }
                  onTrack={(item) => {
                    const key = canonicalizeItemKey(
                      item.itemMainType,
                      item.itemSubType,
                      item.itemCode,
                      item.itemOption,
                    );
                    if (watchlistKeySet.has(key)) {
                      setInspectTarget({
                        itemCode: item.itemCode,
                        itemMainType: item.itemMainType,
                        itemSubType: item.itemSubType,
                        itemNameKo: item.itemName,
                        initialExtra: item.itemOption,
                        initialMinPrice: item.minPrice,
                      });
                      return;
                    }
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
            className="pt-1 text-left text-[11px] font-medium tabular-nums sm:hidden"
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
          escapeBlocked={
            advOpen || webhookDialogOpen || watchlistOpen || watchlist.writeKeyModalOpen
          }
          dict={dict}
          onClose={() => setInspectTarget(null)}
          onAddWatchlist={watchlist.addItem}
        />
      </div>

      {/* Watchlist Drawer opened via Header "追蹤中" pill */}
      {watchlistOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/30"
          role="dialog"
          aria-modal="true"
          aria-label="我的追蹤清單"
          onClick={() => setWatchlistOpen(false)}
        >
          <div
            className="h-full w-full max-w-sm overflow-y-auto bg-[var(--bg-surface)] shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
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
            <div className="p-3.5">
              <WatchlistSidebar
                items={watchlist.items}
                configured={watchlist.configured}
                requiresAuth={watchlist.requiresAuth}
                loading={watchlist.loading}
                hasWriteKey={watchlist.hasWriteKey}
                discordAuth={discord.auth}
                discordWebhook={discord.webhook}
                dict={dict}
                onOpenWriteKey={() => watchlist.setWriteKeyModalOpen(true)}
                onDiscordLogin={discord.login}
                onOpenDiscordWebhook={() => setWebhookDialogOpen(true)}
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
        selectedCategory={market.selectedCategory}
        categories={market.categories}
        selectedCategoryLabel={
          selectedCategoryTrail && selectedCategoryTrail.length > 0
            ? getCategoryLabelZhTw(selectedCategoryTrail[selectedCategoryTrail.length - 1])
            : null
        }
        onClose={() => setAdvOpen(false)}
        onApply={market.setOptionFilters}
      />

      <WatchlistKeyDialog
        open={watchlist.writeKeyModalOpen}
        errorMessage={watchlist.authError}
        onClose={() => watchlist.setWriteKeyModalOpen(false)}
        onSave={watchlist.saveWriteKey}
      />

      <DiscordWebhookDialog
        open={webhookDialogOpen}
        user={discord.auth.user}
        webhook={discord.webhook}
        onClose={() => setWebhookDialogOpen(false)}
        onRequestVerify={discord.requestVerify}
        onConfirmVerify={discord.confirmVerify}
        onToggleEnabled={discord.toggleEnabled}
        onRemoveWebhook={discord.removeWebhook}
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
    </div>
  );
}
