import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Plus, SlidersHorizontal } from "lucide-react";
import { findCategoryPath, getCategoryLabelZhTw } from "../../shared/categories.ts";
import {
  ALL_STAT_PERCENT_CODE,
  MAX_OPTION_FILTERS,
  POTENTIAL_GRADE_CODE,
  getSelectedPotentialGrade,
  hasAllStatConflict,
  isOptionAvailableForContext,
  pruneUnavailableOptionFilters,
  type SelectedOptionFilter,
} from "../../shared/optionCodes.ts";
import {
  SPOTLIGHT_JOBS,
  SPOTLIGHT_JOB_ORDER,
  type SpotlightJobId,
} from "../../shared/spotlight.ts";
import type { CategoryNode } from "../../shared/types.ts";

const QUICK_METRIC_CHOICES: ReadonlyArray<{ code: number; label: string }> = [
  { code: 10011, label: "基礎物理攻擊力" },
  { code: 10012, label: "基礎魔法攻擊力" },
  { code: 20111, label: "潛能物理攻擊力 %" },
  { code: 20112, label: "潛能魔法攻擊力 %" },
  { code: ALL_STAT_PERCENT_CODE, label: "潛能全屬性 %" },
  { code: 20101, label: "潛能 STR %" },
  { code: 20102, label: "潛能 DEX %" },
  { code: 20103, label: "潛能 INT %" },
  { code: 20104, label: "潛能 LUK %" },
  { code: 20149, label: "BOSS 傷害 %" },
  { code: 20141, label: "無視防禦率 %" },
  { code: 20145, label: "道具掉落率 %" },
  { code: 20146, label: "楓幣掉落率 %" },
  { code: 10001, label: "基礎 STR" },
  { code: 10002, label: "基礎 DEX" },
  { code: 10003, label: "基礎 INT" },
  { code: 10004, label: "基礎 LUK" },
  { code: 10035, label: "武器攻擊速度" },
];

interface DraftRange {
  min: string;
  max: string;
}

interface CategorySidebarProps {
  categories: CategoryNode[];
  selectedCategory: string | null;
  onSelectCategory: (val: string | null) => void;
  selectedJob: SpotlightJobId | null;
  supportsJobFilter: boolean;
  onSelectJob: (val: SpotlightJobId | null) => void;
  supportsOptionFilters: boolean;
  optionFilters: SelectedOptionFilter[];
  onChangeOptionFilters: (
    next:
      | SelectedOptionFilter[]
      | ((prev: SelectedOptionFilter[]) => SelectedOptionFilter[]),
  ) => void;
  onOpenOptionsDialog: () => void;
}

export function CategorySidebar({
  categories,
  selectedCategory,
  onSelectCategory,
  selectedJob,
  supportsJobFilter,
  onSelectJob,
  supportsOptionFilters,
  optionFilters,
  onChangeOptionFilters,
  onOpenOptionsDialog,
}: CategorySidebarProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [slot1Code, setSlot1Code] = useState<number>(10011);
  const [slot2Code, setSlot2Code] = useState<number>(ALL_STAT_PERCENT_CODE);
  const [slot1Draft, setSlot1Draft] = useState<DraftRange>({ min: "", max: "" });
  const [slot2Draft, setSlot2Draft] = useState<DraftRange>({ min: "", max: "" });
  const debounceSlot1Ref = useRef<number | null>(null);
  const debounceSlot2Ref = useRef<number | null>(null);

  // Auto-expand ancestors only if a deep category was selected via URL/external action
  useEffect(() => {
    if (!selectedCategory) return;
    const trail = findCategoryPath(categories, selectedCategory);
    if (!trail || trail.length <= 1) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      for (let i = 0; i < trail.length - 1; i++) {
        next.add(trail[i].value);
      }
      return next;
    });
  }, [categories, selectedCategory]);

  const gradeFilter = optionFilters.find((f) => f.code === POTENTIAL_GRADE_CODE);
  const selectedPotentialGrade = getSelectedPotentialGrade(optionFilters);

  const availableQuickChoices = useMemo(
    () =>
      QUICK_METRIC_CHOICES.filter((m) =>
        isOptionAvailableForContext(m.code, selectedCategory, categories, selectedPotentialGrade),
      ),
    [selectedCategory, categories, selectedPotentialGrade],
  );

  const categoryFamily = useMemo(() => {
    if (!selectedCategory) return "other";
    const trail = findCategoryPath(categories, selectedCategory);
    return trail?.[1]?.value === "WEAPON" ? "weapon" : "non_weapon";
  }, [categories, selectedCategory]);
  const prevFamilyRef = useRef<string>(categoryFamily);

  // Auto-switch quick slot defaults when switching category family or when active metric becomes unavailable
  useEffect(() => {
    const validCodes = new Set(availableQuickChoices.map((m) => m.code));
    const familyChanged = prevFamilyRef.current !== categoryFamily;
    prevFamilyRef.current = categoryFamily;

    const preferred1 =
      categoryFamily === "weapon"
        ? 10011
        : validCodes.has(ALL_STAT_PERCENT_CODE)
          ? ALL_STAT_PERCENT_CODE
          : 10001;
    const preferred2 =
      categoryFamily === "weapon"
        ? validCodes.has(20111)
          ? 20111
          : ALL_STAT_PERCENT_CODE
        : 10001;

    const hasCommitted1 = optionFilters.some((f) => f.code === slot1Code);
    const hasCommitted2 = optionFilters.some((f) => f.code === slot2Code);

    const next1 =
      validCodes.has(slot1Code) && (!familyChanged || hasCommitted1)
        ? slot1Code
        : !hasCommitted1 && validCodes.has(preferred1)
          ? preferred1
          : (availableQuickChoices.find((m) => m.code !== slot2Code)?.code ??
            availableQuickChoices[0]?.code ??
            10001);
    if (next1 !== slot1Code) {
      if (debounceSlot1Ref.current != null) {
        window.clearTimeout(debounceSlot1Ref.current);
        debounceSlot1Ref.current = null;
      }
      setSlot1Code(next1);
    }

    const next2 =
      validCodes.has(slot2Code) && slot2Code !== next1 && (!familyChanged || hasCommitted2)
        ? slot2Code
        : !hasCommitted2 && validCodes.has(preferred2) && preferred2 !== next1
          ? preferred2
          : (availableQuickChoices.find((m) => m.code !== next1)?.code ??
            availableQuickChoices[0]?.code ??
            10002);
    if (next2 !== slot2Code) {
      if (debounceSlot2Ref.current != null) {
        window.clearTimeout(debounceSlot2Ref.current);
        debounceSlot2Ref.current = null;
      }
      setSlot2Code(next2);
    }
  }, [availableQuickChoices, categoryFamily, optionFilters, slot1Code, slot2Code]);

  // Sync local draft strings whenever external filters change (chips removed, reset, or dialog applied)
  useEffect(() => {
    const f1 = optionFilters.find((f) => f.code === slot1Code);
    setSlot1Draft({
      min: f1?.min != null ? String(f1.min) : "",
      max: f1?.max != null ? String(f1.max) : "",
    });
    const f2 = optionFilters.find((f) => f.code === slot2Code);
    setSlot2Draft({
      min: f2?.min != null ? String(f2.min) : "",
      max: f2?.max != null ? String(f2.max) : "",
    });
  }, [optionFilters, slot1Code, slot2Code]);

  useEffect(() => {
    return () => {
      if (debounceSlot1Ref.current != null) window.clearTimeout(debounceSlot1Ref.current);
      if (debounceSlot2Ref.current != null) window.clearTimeout(debounceSlot2Ref.current);
    };
  }, []);

  const commitSlotRange = useCallback(
    (code: number, draft: DraftRange, replaceCode?: number) => {
      const parseNum = (s: string) => {
        const trimmed = s.trim();
        if (!trimmed) return undefined;
        const n = Number(trimmed);
        return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : undefined;
      };
      const min = parseNum(draft.min);
      const max = parseNum(draft.max);
      const normalizedMin = min != null && max != null && min > max ? max : min;
      const normalizedMax = min != null && max != null && min > max ? min : max;

      onChangeOptionFilters((prev) => {
        const stripSet = new Set<number>([code]);
        if (replaceCode != null) stripSet.add(replaceCode);
        const base = prev.filter((item) => !stripSet.has(item.code));
        const grade = getSelectedPotentialGrade(base);
        let next: SelectedOptionFilter[];
        if (normalizedMin == null && normalizedMax == null) {
          next = base;
        } else if (
          !isOptionAvailableForContext(code, selectedCategory, categories, grade) ||
          hasAllStatConflict(code, base.map((i) => i.code)) ||
          base.length >= MAX_OPTION_FILTERS
        ) {
          return prev;
        } else {
          next = [...base, { code, min: normalizedMin, max: normalizedMax }].toSorted(
            (a, b) => a.code - b.code,
          );
        }
        // Preserve referential equality if values are identical (prevents redundant fetch on blur/Enter)
        if (
          next.length === prev.length &&
          next.every(
            (item, idx) =>
              item.code === prev[idx].code &&
              item.min === prev[idx].min &&
              item.max === prev[idx].max,
          )
        ) {
          return prev;
        }
        return next;
      });
    },
    [onChangeOptionFilters, selectedCategory, categories],
  );

  const scheduleCommit = (slotIdx: 1 | 2, code: number, nextDraft: DraftRange) => {
    const ref = slotIdx === 1 ? debounceSlot1Ref : debounceSlot2Ref;
    if (ref.current != null) window.clearTimeout(ref.current);
    ref.current = window.setTimeout(() => {
      ref.current = null;
      commitSlotRange(code, nextDraft);
    }, 650);
  };

  const commitImmediately = (
    slotIdx: 1 | 2,
    code: number,
    nextDraft: DraftRange,
    replaceCode?: number,
  ) => {
    const ref = slotIdx === 1 ? debounceSlot1Ref : debounceSlot2Ref;
    if (ref.current != null) {
      window.clearTimeout(ref.current);
      ref.current = null;
    }
    commitSlotRange(code, nextDraft, replaceCode);
  };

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
          className="flex items-center justify-between rounded-md px-2 py-1.5 text-sm transition-colors"
          style={{
            paddingLeft: `${depth * 14 + 8}px`,
            backgroundColor: isSelected ? "var(--accent-soft)" : "transparent",
            color: isSelected ? "var(--accent-text)" : "var(--text-primary)",
          }}
        >
          <button
            type="button"
            onClick={() => {
              onSelectCategory(node.value);
              if (hasChildren && !isExpanded) {
                toggleExpand(node.value);
              }
            }}
            className="flex-1 text-left"
            style={{ fontWeight: isSelected ? 600 : 500 }}
          >
            {getCategoryLabelZhTw(node)}
          </button>
          {hasChildren && (
            <button
              type="button"
              onClick={() => toggleExpand(node.value)}
              aria-label={isExpanded ? "收合分類" : "展開分類"}
              aria-expanded={isExpanded}
              className="rounded p-0.5 hover:bg-[var(--bg-subtle)]"
              style={{ color: isSelected ? "var(--accent-text)" : "var(--text-secondary)" }}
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

  const renderQuickSlot = (
    slotIdx: 1 | 2,
    code: number,
    otherCode: number,
    draft: DraftRange,
    setCode: (c: number) => void,
    setDraft: (d: DraftRange) => void,
  ) => (
    <div className="space-y-1.5">
      <select
        aria-label={`快速屬性條件 ${slotIdx}`}
        value={code}
        onChange={(e) => {
          const nextCode = Number(e.target.value);
          if (nextCode === otherCode) return;
          const remainingCodes = optionFilters
            .filter((f) => f.code !== code)
            .map((f) => f.code);
          if (hasAllStatConflict(nextCode, remainingCodes)) return;
          setCode(nextCode);
          commitImmediately(slotIdx, nextCode, draft, code);
        }}
        className="w-full rounded-md border px-2 py-1 text-xs font-medium"
        style={{
          borderColor: "var(--border)",
          backgroundColor: "var(--bg-canvas)",
          color: "var(--text-primary)",
        }}
      >
        {availableQuickChoices.filter((m) => m.code !== otherCode).map((m) => (
          <option key={m.code} value={m.code}>
            {m.label}
          </option>
        ))}
      </select>

      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1.5">
        <input
          type="number"
          min={0}
          value={draft.min}
          onChange={(e) => {
            const next = { ...draft, min: e.target.value };
            setDraft(next);
            scheduleCommit(slotIdx, code, next);
          }}
          onBlur={() => commitImmediately(slotIdx, code, draft)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter") {
              e.preventDefault();
              commitImmediately(slotIdx, code, draft);
            }
          }}
          placeholder="最小"
          aria-label={`屬性條件 ${slotIdx} 最小值`}
          className="tabular-nums w-full rounded-md border px-2 py-1 text-center text-xs"
          style={{
            borderColor: "var(--border)",
            backgroundColor: "var(--bg-canvas)",
            color: "var(--text-primary)",
          }}
        />
        <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
          ~
        </span>
        <input
          type="number"
          min={0}
          value={draft.max}
          onChange={(e) => {
            const next = { ...draft, max: e.target.value };
            setDraft(next);
            scheduleCommit(slotIdx, code, next);
          }}
          onBlur={() => commitImmediately(slotIdx, code, draft)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter") {
              e.preventDefault();
              commitImmediately(slotIdx, code, draft);
            }
          }}
          placeholder="最大"
          aria-label={`屬性條件 ${slotIdx} 最大值`}
          className="tabular-nums w-full rounded-md border px-2 py-1 text-center text-xs"
          style={{
            borderColor: "var(--border)",
            backgroundColor: "var(--bg-canvas)",
            color: "var(--text-primary)",
          }}
        />
      </div>
    </div>
  );

  return (
    <aside
      aria-label="商品分類與屬性篩選"
      className="w-full shrink-0 rounded-[10px] border lg:sticky lg:top-[112px] lg:flex lg:max-h-[calc(100dvh-128px)] lg:w-[252px] lg:flex-col lg:overflow-hidden"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border)",
      }}
    >
      {/* Section 0: Job Filter Pills */}
      <section
        className="shrink-0 border-b px-3.5 py-2.5"
        style={{ borderColor: "var(--border)" }}
        aria-label="職業篩選"
      >
        <div className="mb-1.5 flex items-center justify-between">
          <h2 className="text-xs font-bold tracking-wide" style={{ color: "var(--text-primary)" }}>
            職業篩選
          </h2>
          {!supportsJobFilter && (
            <span className="text-[10px]" style={{ color: "var(--text-muted)" }}>
              非裝備不適用
            </span>
          )}
        </div>
        <div
          className={`grid grid-cols-3 gap-1 ${!supportsJobFilter ? "opacity-50" : ""}`}
          role="group"
          aria-label="選擇職業"
        >
          <button
            type="button"
            disabled={!supportsJobFilter}
            aria-pressed={selectedJob === null}
            onClick={() => onSelectJob(null)}
            className="rounded-md border px-1.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed"
            style={{
              borderColor: selectedJob === null ? "var(--accent)" : "var(--border)",
              backgroundColor: selectedJob === null ? "var(--accent-soft)" : "var(--bg-canvas)",
              color: selectedJob === null ? "var(--accent-text)" : "var(--text-secondary)",
            }}
          >
            全部
          </button>
          {SPOTLIGHT_JOB_ORDER.map((jobId) => {
            const active = selectedJob === jobId;
            return (
              <button
                key={jobId}
                type="button"
                disabled={!supportsJobFilter}
                aria-pressed={active}
                onClick={() => onSelectJob(active ? null : jobId)}
                className="rounded-md border px-1.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed"
                style={{
                  borderColor: active ? "var(--accent)" : "var(--border)",
                  backgroundColor: active ? "var(--accent-soft)" : "var(--bg-canvas)",
                  color: active ? "var(--accent-text)" : "var(--text-secondary)",
                }}
              >
                {SPOTLIGHT_JOBS[jobId].labelZh}
              </button>
            );
          })}
        </div>
      </section>

      {/* Section 1: Category Tree */}
      <section className="flex min-h-0 flex-1 flex-col p-3.5">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-xs font-bold tracking-wide" style={{ color: "var(--text-primary)" }}>
            商品分類
          </h2>
          {selectedCategory !== null && (
            <button
              type="button"
              onClick={() => onSelectCategory(null)}
              className="text-[11px] font-medium hover:underline"
              style={{ color: "var(--text-secondary)" }}
            >
              回到全部
            </button>
          )}
        </div>
        <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-0.5">
          <li>
            <button
              type="button"
              onClick={() => onSelectCategory(null)}
              className="w-full rounded-md px-2 py-1.5 text-left text-sm transition-colors"
              style={{
                backgroundColor:
                  selectedCategory === null ? "var(--accent-soft)" : "transparent",
                color: selectedCategory === null ? "var(--accent-text)" : "var(--text-primary)",
                fontWeight: selectedCategory === null ? 600 : 500,
              }}
            >
              全部分類
            </button>
          </li>
          {categories.map((node) => renderNode(node, 0))}
        </ul>
      </section>

      {/* Section 2: Dynamic Option Filters (auto-collapsed on non-equipment categories) */}
      <section
        className="shrink-0 border-t p-3.5"
        style={{ borderColor: "var(--border)" }}
        aria-label="屬性篩選"
      >
        {!supportsOptionFilters ? (
          <div className="flex items-start gap-2 text-[11px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            <SlidersHorizontal size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>選擇武器／防具／飾品子分類後，可設定能力與潛能條件。</span>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-bold tracking-wide" style={{ color: "var(--text-primary)" }}>
                裝備屬性篩選
              </h2>
              <span className="tabular-nums text-[11px]" style={{ color: "var(--text-secondary)" }}>
                {optionFilters.length}/{MAX_OPTION_FILTERS}
              </span>
            </div>

            {/* Potential Grade Dropdown */}
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="sidebar-pot-grade"
                className="shrink-0 text-xs font-medium"
                style={{ color: "var(--text-primary)" }}
              >
                潛能階級
              </label>
              <select
                id="sidebar-pot-grade"
                value={gradeFilter?.min != null ? String(gradeFilter.min) : ""}
                onChange={(e) => {
                  const raw = e.target.value;
                  onChangeOptionFilters((prev) => {
                    const base = prev.filter((f) => f.code !== POTENTIAL_GRADE_CODE);
                    if (!raw) return base;
                    const val = Number(raw);
                    const prunedBase = pruneUnavailableOptionFilters(
                      [...base, { code: POTENTIAL_GRADE_CODE, min: val, max: val }],
                      selectedCategory,
                      categories,
                    );
                    if (prunedBase.length > MAX_OPTION_FILTERS) return prev;
                    return prunedBase.toSorted((a, b) => a.code - b.code);
                  });
                }}
                className="w-32 rounded-md border px-2 py-1 text-xs"
                style={{
                  borderColor: "var(--border)",
                  backgroundColor: "var(--bg-canvas)",
                  color: "var(--text-primary)",
                }}
              >
                <option value="">全部階級</option>
                <option value="3">罕見</option>
                <option value="2">稀有</option>
                <option value="1">特殊</option>
                <option value="0">無潛能</option>
              </select>
            </div>

            {/* Two customizable quick option range filters */}
            {renderQuickSlot(1, slot1Code, slot2Code, slot1Draft, setSlot1Code, setSlot1Draft)}
            {renderQuickSlot(2, slot2Code, slot1Code, slot2Draft, setSlot2Code, setSlot2Draft)}

            <button
              type="button"
              onClick={onOpenOptionsDialog}
              className="flex w-full items-center justify-center gap-1 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors hover:bg-[var(--bg-subtle)]"
              style={{
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-surface)",
                color: "var(--text-primary)",
              }}
            >
              <Plus size={13} aria-hidden="true" />
              <span>進階能力與潛能條件</span>
            </button>
          </div>
        )}
      </section>
    </aside>
  );
}
