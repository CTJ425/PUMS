import { Bookmark, LayoutList, Sword } from "lucide-react";

export type MobileNavTab = "market" | "spotlight" | "watchlist";

interface MobileBottomNavProps {
  activeTab: MobileNavTab;
  watchlistCount: number;
  onSelectTab: (tab: MobileNavTab) => void;
}

export function MobileBottomNav({
  activeTab,
  watchlistCount,
  onSelectTab,
}: MobileBottomNavProps) {
  const tabs: Array<{
    id: MobileNavTab;
    label: string;
    icon: typeof LayoutList;
    badge?: number;
  }> = [
    { id: "market", label: "全部商品", icon: LayoutList },
    { id: "spotlight", label: "職業重點", icon: Sword },
    { id: "watchlist", label: "盯盤追蹤", icon: Bookmark, badge: watchlistCount },
  ];

  return (
    <nav
      aria-label="行動版主導覽"
      className="fixed inset-x-0 bottom-0 z-30 border-t lg:hidden"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border-strong)",
        paddingBottom: "env(safe-area-inset-bottom)",
      }}
    >
      <div className="grid grid-cols-3">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => onSelectTab(tab.id)}
              className="flex min-h-[52px] flex-col items-center justify-center gap-0.5 px-2 py-1.5 text-[11px] font-semibold transition-colors"
              style={{
                color: active ? "var(--accent-text)" : "var(--text-secondary)",
                backgroundColor: active
                  ? "color-mix(in srgb, var(--accent) 8%, transparent)"
                  : "transparent",
              }}
            >
              <span className="relative inline-flex items-center">
                <Icon size={18} aria-hidden="true" />
                {tab.badge != null && tab.badge > 0 && (
                  <span
                    className="tabular-nums ml-1 rounded-full px-1.5 py-0.5 text-[10px] leading-none font-bold"
                    style={{
                      backgroundColor: "var(--accent-cta)",
                      color: "var(--accent-ink)",
                    }}
                  >
                    {tab.badge}
                  </span>
                )}
              </span>
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
