import { useState } from "react";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { getCategoryLabelZhTw } from "../../shared/categories.ts";
import {
  ALL_STAT_PERCENT_CODE,
  MAX_OPTION_FILTERS,
  hasAllStatConflict,
  type SelectedOptionFilter,
} from "../../shared/optionCodes.ts";
import type { CategoryNode } from "../../shared/types.ts";

export type JobShortcutId = "warrior" | "archer" | "magician" | "thief" | "pirate";

export interface JobShortcutConfig {
  id: JobShortcutId;
  pillLabel: string;
  chipLabel: string;
  color: string;
  attCode: number;
  attLabel: string;
  pctCode: number;
  pctLabel: string;
}

export const JOB_SHORTCUTS: readonly JobShortcutConfig[] = [
  {
    id: "warrior",
    pillLabel: "劍士 STR",
    chipLabel: "劍士 STR",
    color: "#E84C2B",
    attCode: 10011,
    attLabel: "物攻",
    pctCode: 20101,
    pctLabel: "STR %",
  },
  {
    id: "archer",
    pillLabel: "弓箭手 DEX",
    chipLabel: "弓箭手 DEX",
    color: "#2E9E47",
    attCode: 10011,
    attLabel: "物攻",
    pctCode: 20102,
    pctLabel: "DEX %",
  },
  {
    id: "magician",
    pillLabel: "法師 INT",
    chipLabel: "法師 INT",
    color: "#2B8CE8",
    attCode: 10012,
    attLabel: "魔攻",
    pctCode: 20103,
    pctLabel: "INT %",
  },
  {
    id: "thief",
    pillLabel: "盜賊 LUK",
    chipLabel: "盜賊 LUK",
    color: "#C78A1A",
    attCode: 10011,
    attLabel: "物攻",
    pctCode: 20104,
    pctLabel: "LUK %",
  },
  {
    id: "pirate",
    pillLabel: "海盜",
    chipLabel: "海盜",
    color: "#7C3AED",
    attCode: 10011,
    attLabel: "物攻",
    pctCode: 20101,
    pctLabel: "STR/DEX %",
  },
] as const;

export const JOB_SHORTCUT_MAP = new Map<JobShortcutId, JobShortcutConfig>(
  JOB_SHORTCUTS.map((j) => [j.id, j]),
);

const POTENTIAL_GRADE_CODE = 20301;
const ALL_ATT_CODES = [10011, 10012] as const;
const ALL_PCT_CODES = [20101, 20102, 20103, 20104, ALL_STAT_PERCENT_CODE] as const;

interface CategorySidebarProps {
  categories: CategoryNode[];
  selectedCategory: string | null;
  onSelectCategory: (val: string | null) => void;
  activeJob: JobShortcutId | null;
  onSelectJob: (job: JobShortcutId | null) => void;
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
  activeJob,
  onSelectJob,
  supportsOptionFilters,
  optionFilters,
  onChangeOptionFilters,
  onOpenOptionsDialog,
}: CategorySidebarProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(["EQUIPMENT", "WEAPON"]));
  const [piratePctCode, setPiratePctCode] = useState<20101 | 20102>(20101);

  const jobCfg = activeJob ? JOB_SHORTCUT_MAP.get(activeJob) ?? null : null;
  const attCode = jobCfg?.attCode ?? 10011;
  const attLabel = jobCfg?.attLabel ?? "物攻";
  const pctCode =
    activeJob === "pirate"
      ? piratePctCode
      : (jobCfg?.pctCode ?? ALL_STAT_PERCENT_CODE);
  const pctLabel =
    activeJob === "pirate"
      ? "STR/DEX %"
      : (jobCfg?.pctLabel ?? "主屬 %");

  const attFilter = optionFilters.find((f) => f.code === attCode);
  const pctFilter = optionFilters.find((f) => f.code === pctCode);
  const gradeFilter = optionFilters.find((f) => f.code === POTENTIAL_GRADE_CODE);

  const updateRangeFilter = (
    code: number,
    bound: "min" | "max",
    raw: string,
    replaceCodes: readonly number[],
  ) => {
    const parsed = raw.trim() === "" ? undefined : Number(raw.trim());
    const valid = parsed != null && Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;

    onChangeOptionFilters((prev) => {
      const stripSet = new Set<number>(replaceCodes.filter((c) => c !== code));
      const existing = prev.find((f) => f.code === code);
      const nextMin = bound === "min" ? valid : existing?.min;
      const nextMax = bound === "max" ? valid : existing?.max;
      const base = prev.filter((f) => f.code !== code && !stripSet.has(f.code));

      if (nextMin == null && nextMax == null) {
        return base;
      }
      if (hasAllStatConflict(code, base.map((i) => i.code)) || base.length >= MAX_OPTION_FILTERS) {
        return prev;
      }
      return [...base, { code, min: nextMin, max: nextMax }].toSorted((a, b) => a.code - b.code);
    });
  };

  const handleJobToggle = (id: JobShortcutId) => {
    const nextJob = activeJob === id ? null : id;
    onSelectJob(nextJob);

    if (!nextJob) return;
    const nextCfg = JOB_SHORTCUT_MAP.get(nextJob)!;
    const nextPctCode = nextJob === "pirate" ? piratePctCode : nextCfg.pctCode;

    // Migrate active att / main stat % filters cleanly to the newly chosen job's option codes
    onChangeOptionFilters((prev) => {
      let migrated = prev;
      const prevAtt = migrated.find((f) => f.code === 10011 || f.code === 10012);
      if (prevAtt && prevAtt.code !== nextCfg.attCode) {
        migrated = migrated
          .filter((f) => f.code !== 10011 && f.code !== 10012)
          .concat({ ...prevAtt, code: nextCfg.attCode });
      }
      const prevPct = migrated.find((f) =>
        (ALL_PCT_CODES as readonly number[]).includes(f.code),
      );
      if (prevPct && prevPct.code !== nextPctCode) {
        migrated = migrated
          .filter((f) => !(ALL_PCT_CODES as readonly number[]).includes(f.code))
          .concat({ ...prevPct, code: nextPctCode });
      }
      return migrated.toSorted((a, b) => a.code - b.code);
    });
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

  return (
    <aside
      aria-label="職業快捷、商品分類與動態屬性篩選"
      className="w-full rounded-[10px] border lg:max-h-[calc(100dvh-158px)] lg:overflow-y-auto"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border)",
      }}
    >
      {/* Section 1: 職業主屬快捷 */}
      <section className="border-b p-3.5" style={{ borderColor: "var(--border)" }}>
        <div className="mb-2.5 flex items-center justify-between">
          <h2 className="text-xs font-bold tracking-wide" style={{ color: "var(--text-primary)" }}>
            職業主屬快捷
          </h2>
          {activeJob && (
            <button
              type="button"
              onClick={() => onSelectJob(null)}
              className="text-[11px] font-medium hover:underline"
              style={{ color: "var(--text-secondary)" }}
            >
              清除
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {JOB_SHORTCUTS.map((job) => {
            const selected = activeJob === job.id;
            return (
              <button
                key={job.id}
                type="button"
                aria-pressed={selected}
                onClick={() => handleJobToggle(job.id)}
                className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors"
                style={{
                  backgroundColor: selected ? job.color : "var(--bg-surface)",
                  borderColor: selected ? job.color : "var(--border)",
                  color: selected ? "#ffffff" : "var(--text-primary)",
                }}
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: selected ? "#ffffff" : job.color }}
                  aria-hidden="true"
                />
                <span>{job.pillLabel}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Section 2: 商品分類 */}
      <section className="border-b p-3.5" style={{ borderColor: "var(--border)" }}>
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
              全部
            </button>
          )}
        </div>
        <ul className="max-h-72 space-y-0.5 overflow-y-auto pr-0.5">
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

      {/* Section 3: 動態屬性條件 */}
      <section className="p-3.5">
        <div className="mb-2.5 flex items-center justify-between">
          <h2 className="text-xs font-bold tracking-wide" style={{ color: "var(--text-primary)" }}>
            動態屬性條件
          </h2>
          <span className="tabular-nums text-[11px]" style={{ color: "var(--text-secondary)" }}>
            {optionFilters.length}/{MAX_OPTION_FILTERS}
          </span>
        </div>

        <div className={`space-y-3 ${!supportsOptionFilters ? "opacity-55" : ""}`}>
          {/* Primary Attack Power */}
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label
                htmlFor="sidebar-att-min"
                className="text-xs font-medium"
                style={{ color: "var(--text-primary)" }}
              >
                {attLabel}
              </label>
            </div>
            <div className="grid grid-cols-[1fr_auto_1fr] items-start gap-1.5">
              <div>
                <input
                  id="sidebar-att-min"
                  type="number"
                  min={0}
                  disabled={!supportsOptionFilters}
                  value={attFilter?.min ?? ""}
                  onChange={(e) =>
                    updateRangeFilter(attCode, "min", e.target.value, ALL_ATT_CODES)
                  }
                  placeholder="0"
                  className="tabular-nums w-full rounded-md border px-2 py-1 text-center text-xs disabled:cursor-not-allowed"
                  style={{
                    borderColor: "var(--border)",
                    backgroundColor: "var(--bg-canvas)",
                    color: "var(--text-primary)",
                  }}
                />
                <div className="mt-0.5 text-center text-[10px]" style={{ color: "var(--text-secondary)" }}>
                  最小
                </div>
              </div>
              <span className="pt-1 text-xs" style={{ color: "var(--text-secondary)" }}>
                ~
              </span>
              <div>
                <input
                  id="sidebar-att-max"
                  type="number"
                  min={0}
                  disabled={!supportsOptionFilters}
                  value={attFilter?.max ?? ""}
                  onChange={(e) =>
                    updateRangeFilter(attCode, "max", e.target.value, ALL_ATT_CODES)
                  }
                  placeholder="不限"
                  aria-label={`${attLabel} 最大值`}
                  className="tabular-nums w-full rounded-md border px-2 py-1 text-center text-xs disabled:cursor-not-allowed"
                  style={{
                    borderColor: "var(--border)",
                    backgroundColor: "var(--bg-canvas)",
                    color: "var(--text-primary)",
                  }}
                />
                <div className="mt-0.5 text-center text-[10px]" style={{ color: "var(--text-secondary)" }}>
                  最大
                </div>
              </div>
            </div>
          </div>

          {/* Main Stat % */}
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label
                htmlFor="sidebar-pct-min"
                className="text-xs font-medium"
                style={{ color: "var(--text-primary)" }}
              >
                {pctLabel}
              </label>
              {activeJob === "pirate" && (
                <div className="flex rounded border p-0.5 text-[10px]" style={{ borderColor: "var(--border)" }}>
                  {([
                    { code: 20101 as const, label: "STR" },
                    { code: 20102 as const, label: "DEX" },
                  ]).map((opt) => (
                    <button
                      key={opt.code}
                      type="button"
                      disabled={!supportsOptionFilters}
                      onClick={() => {
                        setPiratePctCode(opt.code);
                        const curr = optionFilters.find((f) => f.code === 20101 || f.code === 20102);
                        if (curr) {
                          onChangeOptionFilters((prev) =>
                            prev
                              .filter((f) => f.code !== 20101 && f.code !== 20102)
                              .concat({ ...curr, code: opt.code })
                              .toSorted((a, b) => a.code - b.code),
                          );
                        }
                      }}
                      className="rounded px-1.5 py-0.5 font-semibold"
                      style={{
                        backgroundColor:
                          piratePctCode === opt.code ? "var(--accent-soft)" : "transparent",
                        color:
                          piratePctCode === opt.code
                            ? "var(--accent-text)"
                            : "var(--text-secondary)",
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="grid grid-cols-[1fr_auto_1fr] items-start gap-1.5">
              <div>
                <input
                  id="sidebar-pct-min"
                  type="number"
                  min={0}
                  disabled={!supportsOptionFilters}
                  value={pctFilter?.min ?? ""}
                  onChange={(e) =>
                    updateRangeFilter(pctCode, "min", e.target.value, ALL_PCT_CODES)
                  }
                  placeholder="0"
                  className="tabular-nums w-full rounded-md border px-2 py-1 text-center text-xs disabled:cursor-not-allowed"
                  style={{
                    borderColor: "var(--border)",
                    backgroundColor: "var(--bg-canvas)",
                    color: "var(--text-primary)",
                  }}
                />
                <div className="mt-0.5 text-center text-[10px]" style={{ color: "var(--text-secondary)" }}>
                  最小
                </div>
              </div>
              <span className="pt-1 text-xs" style={{ color: "var(--text-secondary)" }}>
                ~
              </span>
              <div>
                <input
                  id="sidebar-pct-max"
                  type="number"
                  min={0}
                  disabled={!supportsOptionFilters}
                  value={pctFilter?.max ?? ""}
                  onChange={(e) =>
                    updateRangeFilter(pctCode, "max", e.target.value, ALL_PCT_CODES)
                  }
                  placeholder="不限"
                  aria-label={`${pctLabel} 最大值`}
                  className="tabular-nums w-full rounded-md border px-2 py-1 text-center text-xs disabled:cursor-not-allowed"
                  style={{
                    borderColor: "var(--border)",
                    backgroundColor: "var(--bg-canvas)",
                    color: "var(--text-primary)",
                  }}
                />
                <div className="mt-0.5 text-center text-[10px]" style={{ color: "var(--text-secondary)" }}>
                  最大
                </div>
              </div>
            </div>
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
              disabled={!supportsOptionFilters}
              value={gradeFilter?.min != null ? String(gradeFilter.min) : ""}
              onChange={(e) => {
                const raw = e.target.value;
                onChangeOptionFilters((prev) => {
                  const base = prev.filter((f) => f.code !== POTENTIAL_GRADE_CODE);
                  if (!raw) return base;
                  if (base.length >= MAX_OPTION_FILTERS) return prev;
                  const val = Number(raw);
                  return [...base, { code: POTENTIAL_GRADE_CODE, min: val, max: val }].toSorted(
                    (a, b) => a.code - b.code,
                  );
                });
              }}
              className="w-32 rounded-md border px-2 py-1 text-xs disabled:cursor-not-allowed"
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

          {/* + 進階 67 項能力條件 */}
          <button
            type="button"
            disabled={!supportsOptionFilters}
            onClick={onOpenOptionsDialog}
            className="flex w-full items-center justify-center gap-1 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed"
            style={{
              borderColor: supportsOptionFilters ? "var(--border-strong)" : "var(--border)",
              backgroundColor: "var(--bg-surface)",
              color: "var(--text-primary)",
            }}
          >
            <Plus size={13} aria-hidden="true" />
            <span>進階 67 項能力條件</span>
          </button>
        </div>

        {!supportsOptionFilters && (
          <p className="mt-2 text-[11px] leading-relaxed" style={{ color: "var(--text-secondary)" }}>
            請先選擇武器／防具／飾品分類
          </p>
        )}
      </section>
    </aside>
  );
}
