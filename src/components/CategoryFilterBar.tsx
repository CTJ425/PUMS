import { useEffect, useRef, useState } from "react";
import { ChevronDown, RotateCcw, SlidersHorizontal, X } from "lucide-react";
import { getCategoryLabelZhTw } from "../../shared/categories.ts";
import {
  OPTION_DEF_MAP,
  type SelectedOptionFilter,
} from "../../shared/optionCodes.ts";
import type { CategoryNode } from "../../shared/types.ts";

interface CategoryFilterBarProps {
  categories: CategoryNode[];
  selectedCategory: string | null;
  onSelectCategory: (val: string | null) => void;
  supportsOptionFilters: boolean;
  optionFilters: SelectedOptionFilter[];
  onRemoveOptionFilter: (code: number) => void;
  onOpenOptionsDialog: () => void;
  onResetAll: () => void;
}

function findCategoryLabel(nodes: CategoryNode[], value: string | null): string | null {
  if (!value) return null;
  for (const node of nodes) {
    if (node.value === value) return getCategoryLabelZhTw(node);
    if (node.children) {
      const nested = findCategoryLabel(node.children, value);
      if (nested) return nested;
    }
  }
  return value;
}

export function CategoryFilterBar({
  categories,
  selectedCategory,
  onSelectCategory,
  supportsOptionFilters,
  optionFilters,
  onRemoveOptionFilter,
  onOpenOptionsDialog,
  onResetAll,
}: CategoryFilterBarProps) {
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenu(null);
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  const activeCategoryLabel = findCategoryLabel(categories, selectedCategory);
  const hasFilters = Boolean(selectedCategory || optionFilters.length > 0);

  return (
    <div
      ref={barRef}
      className="relative flex flex-wrap items-center justify-between gap-2 rounded border px-3 py-2"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border)",
      }}
      aria-label="分類與進階篩選列"
    >
      {/* Left: Category pills + dropdowns */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          aria-pressed={selectedCategory === null}
          onClick={() => {
            onSelectCategory(null);
            setOpenMenu(null);
          }}
          className="rounded border px-2.5 py-1 text-xs font-semibold transition-colors"
          style={{
            borderColor: selectedCategory === null ? "var(--accent)" : "var(--border)",
            backgroundColor:
              selectedCategory === null
                ? "color-mix(in srgb, var(--accent) 14%, transparent)"
                : "var(--bg-canvas)",
            color: selectedCategory === null ? "var(--accent)" : "var(--text-primary)",
          }}
        >
          全部
        </button>

        {categories.map((node) => {
          const hasChildren = Boolean(node.children && node.children.length > 0);
          const isOpen = openMenu === node.value;
          const isNodeOrChildSelected =
            selectedCategory === node.value ||
            Boolean(
              node.children?.some(
                (c) =>
                  c.value === selectedCategory ||
                  c.children?.some((gc) => gc.value === selectedCategory),
              ),
            );
          const label = getCategoryLabelZhTw(node);

          return (
            <div key={node.value} className="relative">
              <button
                type="button"
                aria-expanded={hasChildren ? isOpen : undefined}
                aria-pressed={!hasChildren ? isNodeOrChildSelected : undefined}
                onClick={() => {
                  if (hasChildren) {
                    setOpenMenu((prev) => (prev === node.value ? null : node.value));
                  } else {
                    onSelectCategory(node.value);
                    setOpenMenu(null);
                  }
                }}
                className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-xs font-semibold transition-colors"
                style={{
                  borderColor:
                    isNodeOrChildSelected || isOpen ? "var(--accent)" : "var(--border)",
                  backgroundColor: isNodeOrChildSelected
                    ? "color-mix(in srgb, var(--accent) 14%, transparent)"
                    : "var(--bg-canvas)",
                  color: isNodeOrChildSelected ? "var(--accent)" : "var(--text-primary)",
                }}
              >
                <span>{label}</span>
                {hasChildren && <ChevronDown size={13} aria-hidden="true" />}
              </button>

              {hasChildren && isOpen && (
                <div
                  role="region"
                  aria-label={`${label} 子分類選單`}
                  className="absolute left-0 top-full z-30 mt-1.5 max-h-[70dvh] w-[min(90vw,460px)] overflow-y-auto rounded border p-3"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border-strong)",
                  }}
                >
                  <div className="mb-2 flex items-center justify-between gap-2 border-b pb-2" style={{ borderColor: "var(--border)" }}>
                    <button
                      type="button"
                      onClick={() => {
                        onSelectCategory(node.value);
                        setOpenMenu(null);
                      }}
                      className="rounded border px-2 py-0.5 text-xs font-semibold"
                      style={{
                        borderColor:
                          selectedCategory === node.value ? "var(--accent)" : "var(--border-strong)",
                        color:
                          selectedCategory === node.value ? "var(--accent)" : "var(--text-primary)",
                      }}
                    >
                      查看全部「{label}」
                    </button>
                    <button
                      type="button"
                      onClick={() => setOpenMenu(null)}
                      aria-label="關閉分類選單"
                      className="rounded p-1"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  </div>

                  <div className="space-y-3">
                    {node.children!.map((group) => {
                      const groupLabel = getCategoryLabelZhTw(group);
                      const leaves = group.children ?? [];
                      if (leaves.length === 0) {
                        return (
                          <button
                            key={group.value}
                            type="button"
                            onClick={() => {
                              onSelectCategory(group.value);
                              setOpenMenu(null);
                            }}
                            className="mr-1.5 inline-flex rounded border px-2.5 py-1 text-xs font-medium"
                            style={{
                              borderColor:
                                selectedCategory === group.value
                                  ? "var(--accent)"
                                  : "var(--border)",
                              backgroundColor:
                                selectedCategory === group.value
                                  ? "color-mix(in srgb, var(--accent) 14%, transparent)"
                                  : "var(--bg-canvas)",
                              color:
                                selectedCategory === group.value
                                  ? "var(--accent)"
                                  : "var(--text-primary)",
                            }}
                          >
                            {groupLabel}
                          </button>
                        );
                      }

                      return (
                        <div key={group.value} className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <button
                              type="button"
                              onClick={() => {
                                onSelectCategory(group.value);
                                setOpenMenu(null);
                              }}
                              className="text-xs font-semibold"
                              style={{
                                color:
                                  selectedCategory === group.value
                                    ? "var(--accent)"
                                    : "var(--text-secondary)",
                              }}
                            >
                              {groupLabel}
                            </button>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {leaves.map((leaf) => {
                              const leafLabel = getCategoryLabelZhTw(leaf);
                              const active = selectedCategory === leaf.value;
                              return (
                                <button
                                  key={leaf.value}
                                  type="button"
                                  onClick={() => {
                                    onSelectCategory(leaf.value);
                                    setOpenMenu(null);
                                  }}
                                  className="rounded border px-2.5 py-1 text-xs font-medium"
                                  style={{
                                    borderColor: active ? "var(--accent)" : "var(--border)",
                                    backgroundColor: active
                                      ? "color-mix(in srgb, var(--accent) 14%, transparent)"
                                      : "var(--bg-canvas)",
                                    color: active ? "var(--accent)" : "var(--text-primary)",
                                  }}
                                >
                                  {leafLabel}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          );
        })}

        {activeCategoryLabel && (
          <span
            className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs font-medium"
            style={{
              borderColor: "var(--accent)",
              color: "var(--accent)",
              backgroundColor: "color-mix(in srgb, var(--accent) 10%, transparent)",
            }}
          >
            <span>目前：{activeCategoryLabel}</span>
            <button
              type="button"
              onClick={() => onSelectCategory(null)}
              aria-label="清除分類"
              className="rounded p-0.5"
            >
              <X size={11} aria-hidden="true" />
            </button>
          </span>
        )}
      </div>

      {/* Right: Advanced 67-code option filters + Reset */}
      <div className="flex flex-wrap items-center gap-1.5">
        {optionFilters.map((f) => {
          const def = OPTION_DEF_MAP.get(f.code);
          const label = def?.labelZhTw ?? String(f.code);
          return (
            <span
              key={f.code}
              className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs font-medium"
              style={{
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-subtle)",
              }}
            >
              <span>
                {label}
                {f.min != null || f.max != null ? ` ${f.min ?? ""}~${f.max ?? ""}` : ""}
              </span>
              <button
                type="button"
                onClick={() => onRemoveOptionFilter(f.code)}
                aria-label={`移除 ${label}`}
                style={{ color: "var(--text-secondary)" }}
              >
                ×
              </button>
            </span>
          );
        })}

        <button
          type="button"
          disabled={!supportsOptionFilters}
          onClick={onOpenOptionsDialog}
          title={
            supportsOptionFilters
              ? "設定 67 項裝備能力／潛能條件（最多 5 項）"
              : "選擇「裝備」下的武器、防具或飾品子分類即可啟用"
          }
          className="inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs font-semibold disabled:opacity-45"
          style={{
            borderColor: optionFilters.length > 0 ? "var(--accent)" : "var(--border-strong)",
            backgroundColor: "var(--bg-canvas)",
            color: optionFilters.length > 0 ? "var(--accent)" : "var(--text-primary)",
          }}
        >
          <SlidersHorizontal size={13} aria-hidden="true" />
          <span>進階能力篩選 ({optionFilters.length}/5)</span>
        </button>

        {hasFilters && (
          <button
            type="button"
            onClick={onResetAll}
            className="inline-flex items-center gap-1 rounded border px-2 py-1 text-xs font-medium"
            style={{
              borderColor: "var(--border)",
              color: "var(--text-secondary)",
            }}
          >
            <RotateCcw size={12} aria-hidden="true" />
            <span>重設</span>
          </button>
        )}
      </div>
    </div>
  );
}
