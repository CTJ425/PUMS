import { useEffect, useRef, useState } from "react";
import { ChevronDown, RotateCcw, SlidersHorizontal, X } from "lucide-react";
import { getCategoryLabelZhTw } from "../../shared/categories.ts";
import {
  ALL_STAT_PERCENT_CODE,
  MAX_OPTION_FILTERS,
  OPTION_DEF_MAP,
  hasAllStatConflict,
  type SelectedOptionFilter,
} from "../../shared/optionCodes.ts";
import type { CategoryNode } from "../../shared/types.ts";

interface CategoryFilterBarProps {
  categories: CategoryNode[];
  selectedCategory: string | null;
  onSelectCategory: (val: string | null) => void;
  supportsOptionFilters: boolean;
  optionFilters: SelectedOptionFilter[];
  onChangeOptionFilters: (
    next:
      | SelectedOptionFilter[]
      | ((prev: SelectedOptionFilter[]) => SelectedOptionFilter[]),
  ) => void;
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
  onChangeOptionFilters,
  onRemoveOptionFilter,
  onOpenOptionsDialog,
  onResetAll,
}: CategoryFilterBarProps) {
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [mainStatCode, setMainStatCode] = useState<number>(ALL_STAT_PERCENT_CODE);
  const barRef = useRef<HTMLDivElement>(null);

  const upsertQuickFilter = (code: number, minVal: number | undefined, replaceCodes: number[] = []) => {
    onChangeOptionFilters((prev) => {
      const stripSet = new Set([code, ...replaceCodes]);
      const base = prev.filter((item) => !stripSet.has(item.code));
      if (minVal == null || !Number.isFinite(minVal)) return base;
      const existingCodes = base.map((i) => i.code);
      if (hasAllStatConflict(code, existingCodes) || base.length >= MAX_OPTION_FILTERS) {
        return prev;
      }
      return [...base, { code, min: minVal }].toSorted((a, b) => a.code - b.code);
    });
  };

  const setChoiceFilter = (code: number, choiceVal: number | undefined) => {
    onChangeOptionFilters((prev) => {
      const base = prev.filter((item) => item.code !== code);
      if (choiceVal == null || !Number.isFinite(choiceVal)) return base;
      if (base.length >= MAX_OPTION_FILTERS) return prev;
      return [...base, { code, min: choiceVal, max: choiceVal }].toSorted((a, b) => a.code - b.code);
    });
  };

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
              : "請先選擇武器／防具／飾品分類"
          }
          className="inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs font-semibold disabled:opacity-45"
          style={{
            borderColor: optionFilters.length > 0 ? "var(--accent)" : "var(--border-strong)",
            backgroundColor: "var(--bg-canvas)",
            color: optionFilters.length > 0 ? "var(--accent)" : "var(--text-primary)",
          }}
        >
          <SlidersHorizontal size={13} aria-hidden="true" />
          <span>+ 進階 67 項能力條件 ({optionFilters.length}/5)</span>
        </button>

        {!supportsOptionFilters && (
          <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
            請先選擇武器／防具／飾品分類
          </span>
        )}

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

      {supportsOptionFilters && (
        <div
          className="flex w-full flex-wrap items-center gap-2 border-t pt-2 text-xs"
          style={{ borderColor: "var(--border)" }}
          aria-label="動態屬性條件"
        >
          <span className="font-semibold" style={{ color: "var(--text-secondary)" }}>
            動態屬性條件：
          </span>

          <label className="inline-flex items-center gap-1">
            <span style={{ color: "var(--text-secondary)" }}>物攻</span>
            <input
              type="number"
              min={0}
              placeholder="最小"
              aria-label="物攻最小值"
              value={optionFilters.find((f) => f.code === 10011)?.min ?? ""}
              onChange={(e) => {
                const raw = e.target.value;
                upsertQuickFilter(10011, raw === "" ? undefined : Number(raw));
              }}
              className="tabular-nums w-16 rounded border px-2 py-0.5 text-xs"
              style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
            />
          </label>

          <label className="inline-flex items-center gap-1">
            <span style={{ color: "var(--text-secondary)" }}>魔攻</span>
            <input
              type="number"
              min={0}
              placeholder="最小"
              aria-label="魔攻最小值"
              value={optionFilters.find((f) => f.code === 10012)?.min ?? ""}
              onChange={(e) => {
                const raw = e.target.value;
                upsertQuickFilter(10012, raw === "" ? undefined : Number(raw));
              }}
              className="tabular-nums w-16 rounded border px-2 py-0.5 text-xs"
              style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
            />
          </label>

          <div className="inline-flex items-center gap-1">
            <select
              aria-label="快捷主屬性百分比"
              value={mainStatCode}
              onChange={(e) => {
                const nextCode = Number(e.target.value);
                const prevFilter = optionFilters.find((f) => f.code === mainStatCode);
                setMainStatCode(nextCode);
                if (prevFilter?.min != null) {
                  upsertQuickFilter(nextCode, prevFilter.min, [20105, 20101, 20102, 20103, 20104]);
                }
              }}
              className="rounded border px-1.5 py-0.5 text-xs"
              style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
            >
              <option value={20105}>全屬 %</option>
              <option value={20101}>STR %</option>
              <option value={20102}>DEX %</option>
              <option value={20103}>INT %</option>
              <option value={20104}>LUK %</option>
            </select>
            <input
              type="number"
              min={0}
              max={100}
              placeholder="最小"
              aria-label="主屬性百分比最小值"
              value={optionFilters.find((f) => f.code === mainStatCode)?.min ?? ""}
              onChange={(e) => {
                const raw = e.target.value;
                upsertQuickFilter(
                  mainStatCode,
                  raw === "" ? undefined : Number(raw),
                  [20105, 20101, 20102, 20103, 20104],
                );
              }}
              className="tabular-nums w-16 rounded border px-2 py-0.5 text-xs"
              style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
            />
          </div>

          <label className="inline-flex items-center gap-1">
            <span style={{ color: "var(--text-secondary)" }}>潛能階級</span>
            <select
              aria-label="潛能階級"
              value={optionFilters.find((f) => f.code === 20301)?.min ?? ""}
              onChange={(e) => {
                const raw = e.target.value;
                setChoiceFilter(20301, raw === "" ? undefined : Number(raw));
              }}
              className="rounded border px-1.5 py-0.5 text-xs"
              style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
            >
              <option value="">不限</option>
              <option value="1">特殊</option>
              <option value="2">稀有</option>
              <option value="3">罕見</option>
            </select>
          </label>
        </div>
      )}
    </div>
  );
}
