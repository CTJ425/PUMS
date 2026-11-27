import { useState } from "react";
import { ChevronDown, ChevronRight, Filter, RotateCcw, SlidersHorizontal } from "lucide-react";
import { getCategoryLabelZhTw } from "../../shared/categories.ts";
import {
  OPTION_DEF_MAP,
  type SelectedOptionFilter,
} from "../../shared/optionCodes.ts";
import type { CategoryNode } from "../../shared/types.ts";

interface CategorySidebarProps {
  categories: CategoryNode[];
  selectedCategory: string | null;
  onSelectCategory: (val: string | null) => void;
  supportsOptionFilters: boolean;
  optionFilters: SelectedOptionFilter[];
  onRemoveOptionFilter: (code: number) => void;
  onOpenOptionsDialog: () => void;
  onResetAll: () => void;
}

export function CategorySidebar({
  categories,
  selectedCategory,
  onSelectCategory,
  supportsOptionFilters,
  optionFilters,
  onRemoveOptionFilter,
  onOpenOptionsDialog,
  onResetAll,
}: CategorySidebarProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(["EQUIPMENT", "CONSUME"]));

  const toggleExpand = (val: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(val)) next.delete(val);
      else next.add(val);
      return next;
    });
  };

  const renderNode = (node: CategoryNode, depth = 0) => {
    const hasChildren = Boolean(node.children && node.children.length > 0);
    const isExpanded = expanded.has(node.value);
    const isSelected = selectedCategory === node.value;

    return (
      <li key={node.value}>
        <div
          className="flex items-center justify-between rounded px-2 py-1 text-sm"
          style={{
            paddingLeft: `${depth * 12 + 8}px`,
            backgroundColor: isSelected
              ? "color-mix(in srgb, var(--accent) 14%, transparent)"
              : "transparent",
            color: isSelected ? "var(--accent)" : "var(--text-primary)",
          }}
        >
          <button
            type="button"
            onClick={() => {
              onSelectCategory(node.value);
              if (hasChildren && !isExpanded) toggleExpand(node.value);
            }}
            className="flex-1 text-left font-medium"
          >
            {getCategoryLabelZhTw(node)}
          </button>
          {hasChildren && (
            <button
              type="button"
              onClick={() => toggleExpand(node.value)}
              aria-label={isExpanded ? "收合分類" : "展開分類"}
              aria-expanded={isExpanded}
              className="p-0.5"
              style={{ color: "var(--text-secondary)" }}
            >
              {isExpanded ? (
                <ChevronDown size={14} aria-hidden="true" />
              ) : (
                <ChevronRight size={14} aria-hidden="true" />
              )}
            </button>
          )}
        </div>
        {hasChildren && isExpanded && (
          <ul className="mt-0.5 space-y-0.5">
            {node.children!.map((child) => renderNode(child, depth + 1))}
          </ul>
        )}
      </li>
    );
  };

  return (
    <aside
      className="w-full shrink-0 rounded border p-3 lg:w-64"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border)",
      }}
      aria-label="分類與進階篩選"
    >
      <div className="mb-2 flex items-center justify-between">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold">
          <Filter size={14} aria-hidden="true" />
          <span>商品分類</span>
        </h2>
        {(selectedCategory || optionFilters.length > 0) && (
          <button
            type="button"
            onClick={onResetAll}
            className="inline-flex items-center gap-1 text-xs font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            <RotateCcw size={12} aria-hidden="true" />
            <span>重設</span>
          </button>
        )}
      </div>

      <ul className="space-y-0.5">
        <li>
          <button
            type="button"
            onClick={() => onSelectCategory(null)}
            className="w-full rounded px-2 py-1 text-left text-sm font-medium"
            style={{
              backgroundColor:
                selectedCategory === null
                  ? "color-mix(in srgb, var(--accent) 14%, transparent)"
                  : "transparent",
              color: selectedCategory === null ? "var(--accent)" : "var(--text-primary)",
            }}
          >
            全部分類
          </button>
        </li>
        {categories.map((node) => renderNode(node, 0))}
      </ul>

      <div
        className="mt-4 border-t pt-3"
        style={{ borderColor: "var(--border)" }}
      >
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
            裝備詳細條件 ({optionFilters.length}/5)
          </span>
        </div>

        <button
          type="button"
          disabled={!supportsOptionFilters}
          onClick={onOpenOptionsDialog}
          className="flex w-full items-center justify-center gap-1.5 rounded border px-3 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50"
          style={{
            borderColor: supportsOptionFilters ? "var(--border-strong)" : "var(--border)",
            backgroundColor: "var(--bg-subtle)",
          }}
        >
          <SlidersHorizontal size={13} aria-hidden="true" />
          <span>設定 67 項能力／潛能條件</span>
        </button>

        {!supportsOptionFilters && (
          <p className="mt-1.5 text-xs" style={{ color: "var(--text-secondary)" }}>
            選擇「裝備」下的武器、防具或飾品子分類即可啟用能力值與潛能篩選。
          </p>
        )}

        {optionFilters.length > 0 && (
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {optionFilters.map((f) => {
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
              return (
                <li key={f.code}>
                  <button
                    type="button"
                    onClick={() => onRemoveOptionFilter(f.code)}
                    className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs"
                    style={{
                      borderColor: "var(--accent)",
                      color: "var(--accent)",
                    }}
                    title="點擊移除此條件"
                  >
                    <span>
                      {label}: {valText}
                    </span>
                    <span aria-hidden="true">×</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
