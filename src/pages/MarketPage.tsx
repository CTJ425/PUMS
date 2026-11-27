import { useCallback, useEffect, useState } from "react";
import { normalizeExtra } from "../../shared/extraKeys.ts";
import { parseOptionQuery, serializeOptionQuery } from "../../shared/optionCodes.ts";
import { AdvancedOptionsDialog } from "../components/AdvancedOptionsDialog.tsx";
import { CategorySidebar } from "../components/CategorySidebar.tsx";
import { CommandBar } from "../components/CommandBar.tsx";
import { ItemInspector, type InspectTarget } from "../components/ItemInspector.tsx";
import { MarketTable } from "../components/MarketTable.tsx";
import { WatchlistKeyDialog } from "../components/WatchlistKeyDialog.tsx";
import { WatchlistStrip } from "../components/WatchlistStrip.tsx";
import { useDictionary } from "../hooks/useDictionary.ts";
import { useMarketSearch } from "../hooks/useMarketSearch.ts";
import { useWatchlist } from "../hooks/useWatchlist.ts";

export function MarketPage() {
  const { dict, dictReady } = useDictionary();
  const market = useMarketSearch(dict);
  const watchlist = useWatchlist();

  const [advOpen, setAdvOpen] = useState(false);
  const [inspectTarget, setInspectTarget] = useState<InspectTarget | null>(null);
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
    if (market.queryText.trim()) sp.set("q", market.queryText.trim());
    if (market.selectedCategory) sp.set("cat", market.selectedCategory);
    const serialized = serializeOptionQuery(market.optionFilters);
    if (serialized) sp.set("opt", serialized);
    const nextUrl = `${window.location.pathname}${sp.toString() ? `?${sp.toString()}` : ""}`;
    window.history.replaceState(null, "", nextUrl);
  }, [market.queryText, market.selectedCategory, market.optionFilters]);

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
        onQueryChange={market.updateQueryText}
        onClearQuery={() => market.updateQueryText("")}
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

      <main className="mx-auto flex max-w-[1480px] flex-col gap-4 p-4 lg:flex-row lg:items-start">
        <CategorySidebar
          categories={market.categories}
          selectedCategory={market.selectedCategory}
          onSelectCategory={market.selectCategory}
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
          }}
        />

        <div className="min-w-0 flex-1 space-y-4">
          <WatchlistStrip
            items={watchlist.items}
            configured={watchlist.configured}
            loading={watchlist.loading}
            dict={dict}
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
        </div>

        <ItemInspector
          target={inspectTarget}
          optionFilters={market.optionFilters}
          watchlistItems={watchlist.items}
          dict={dict}
          onClose={() => setInspectTarget(null)}
          onAddWatchlist={watchlist.addItem}
        />
      </main>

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
    </div>
  );
}
