import { useEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import {
  MAX_OPTION_FILTERS,
  OPTION_CODE_DEFS,
  OPTION_DEF_MAP,
  POTENTIAL_GRADE_CODE,
  getOptionMaxBound,
  getSelectedPotentialGrade,
  hasAllStatConflict,
  isOptionAvailableForContext,
  isValidOptionFilter,
  pruneUnavailableOptionFilters,
  resolveAllowedPotentialSlotTypes,
  type OptionGroup,
  type SelectedOptionFilter,
} from "../../shared/optionCodes.ts";
import type { CategoryNode } from "../../shared/types.ts";

interface AdvancedOptionsDialogProps {
  open: boolean;
  initialFilters: SelectedOptionFilter[];
  selectedCategory: string | null;
  categories: CategoryNode[];
  selectedCategoryLabel?: string | null;
  onClose: () => void;
  onApply: (filters: SelectedOptionFilter[]) => void;
}

const GROUPS: { key: OptionGroup; label: string }[] = [
  { key: "BASIC", label: "基礎能力值" },
  { key: "POTENTIAL", label: "潛在能力" },
  { key: "ENHANCE", label: "強化狀態" },
  { key: "REQUIRE", label: "裝備條件" },
];

const TOTAL_POTENTIAL_LINES = OPTION_CODE_DEFS.filter(
  (d) => d.group === "POTENTIAL" && d.code !== POTENTIAL_GRADE_CODE,
).length;

const GRADE_LABEL_MAP: Record<number, string> = {
  0: "無潛能",
  1: "特殊",
  2: "稀有",
  3: "罕見",
};

export function AdvancedOptionsDialog({
  open,
  initialFilters,
  selectedCategory,
  categories,
  selectedCategoryLabel,
  onClose,
  onApply,
}: AdvancedOptionsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const wasOpenRef = useRef(false);
  const [activeGroup, setActiveGroup] = useState<OptionGroup>("BASIC");
  const [searchQuery, setSearchQuery] = useState("");
  const [draft, setDraft] = useState<SelectedOptionFilter[]>(initialFilters);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!wasOpenRef.current) {
        setDraft(pruneUnavailableOptionFilters(initialFilters, selectedCategory, categories));
        setSearchQuery("");
        setErrorMsg(null);
      }
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
    wasOpenRef.current = open;
  }, [open, initialFilters, selectedCategory, categories]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.setAttribute("closedby", "any");
    // Progressive enhancement: skip manual backdrop click listener when native closedby is supported
    if ("closedBy" in HTMLDialogElement.prototype) return;

    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        onClose();
      }
      pressedOutside = false;
    };
    dialog.addEventListener("pointerdown", onDown);
    dialog.addEventListener("pointerup", onUp);
    return () => {
      dialog.removeEventListener("pointerdown", onDown);
      dialog.removeEventListener("pointerup", onUp);
    };
  }, [onClose]);

  const draftMap = useMemo(
    () => new Map(draft.map((f) => [f.code, f])),
    [draft],
  );

  const existingCodes = useMemo(() => draft.map((f) => f.code), [draft]);
  const draftPotentialGrade = useMemo(() => getSelectedPotentialGrade(draft), [draft]);

  const availableDefs = useMemo(
    () =>
      OPTION_CODE_DEFS.filter((d) =>
        isOptionAvailableForContext(d.code, selectedCategory, categories, draftPotentialGrade),
      ),
    [selectedCategory, categories, draftPotentialGrade],
  );

  const availablePotentialLineCount = useMemo(
    () =>
      availableDefs.filter(
        (d) => d.group === "POTENTIAL" && d.code !== POTENTIAL_GRADE_CODE,
      ).length,
    [availableDefs],
  );

  const hasSlotFilter = useMemo(
    () => resolveAllowedPotentialSlotTypes(selectedCategory, categories) !== null,
    [selectedCategory, categories],
  );

  const visibleDefs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return availableDefs.filter((d) => d.group === activeGroup);
    }
    return availableDefs.filter(
      (d) =>
        d.labelZhTw.toLowerCase().includes(q) ||
        d.name.toLowerCase().includes(q) ||
        String(d.code).includes(q),
    );
  }, [availableDefs, activeGroup, searchQuery]);

  const potentialScopeNotice = useMemo(() => {
    if (!hasSlotFilter && draftPotentialGrade == null) return null;
    if (draftPotentialGrade === 0) {
      return "目前已選擇「無潛能」，因此不顯示潛能詞條。";
    }
    const parts: string[] = [];
    if (hasSlotFilter && selectedCategoryLabel) parts.push(selectedCategoryLabel);
    if (draftPotentialGrade != null) parts.push(GRADE_LABEL_MAP[draftPotentialGrade] ?? "");
    const scopeLabel = parts.filter(Boolean).join("・");
    return `已依「${scopeLabel}」過濾出 ${availablePotentialLineCount} / ${TOTAL_POTENTIAL_LINES} 項可洗潛能`;
  }, [hasSlotFilter, selectedCategoryLabel, draftPotentialGrade, availablePotentialLineCount]);

  const upsertFilter = (code: number, next: SelectedOptionFilter | null) => {
    const without = draft.filter((item) => item.code !== code);
    if (!next) {
      setErrorMsg(null);
      setDraft(without);
      return;
    }

    if (code === POTENTIAL_GRADE_CODE) {
      const candidate = [...without, next].sort((a, b) => a.code - b.code);
      const pruned = pruneUnavailableOptionFilters(candidate, selectedCategory, categories);
      if (pruned.length > MAX_OPTION_FILTERS) {
        setErrorMsg(`最多僅能同時設定 ${MAX_OPTION_FILTERS} 個詳細條件。`);
        return;
      }
      setErrorMsg(
        pruned.length < candidate.length
          ? "已自動移除與新潛能階級不相容的潛能條件。"
          : null,
      );
      setDraft(pruned);
      return;
    }

    if (without.length >= MAX_OPTION_FILTERS) {
      setErrorMsg(`最多僅能同時設定 ${MAX_OPTION_FILTERS} 個詳細條件。`);
      return;
    }
    setErrorMsg(null);
    setDraft([...without, next].sort((a, b) => a.code - b.code));
  };

  const handleApply = () => {
    const pruned = pruneUnavailableOptionFilters(draft, selectedCategory, categories);
    const invalid = pruned.find((f) => !isValidOptionFilter(f));
    if (invalid) {
      setErrorMsg("請確認最小值不大於最大值，且數值在合法範圍內。");
      return;
    }
    onApply(pruned);
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="adv-options-title"
      onClose={() => {
        if (openRef.current) onClose();
      }}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="flex h-[min(85dvh,700px)] w-[min(92vw,44rem)] flex-col overflow-hidden">
        <div
          className="flex shrink-0 items-center justify-between border-b px-4 py-3"
          style={{ borderColor: "var(--border)" }}
        >
          <h1 id="adv-options-title" className="text-base font-bold">
            詳細能力／潛能條件（{draft.length}/{MAX_OPTION_FILTERS}）
          </h1>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉詳細條件視窗"
            className="rounded p-1 hover:bg-[var(--bg-subtle)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {/* Keyword search bar across currently eligible options */}
        <div
          className="shrink-0 border-b px-4 py-2.5"
          style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
        >
          <div className="relative">
            <Search
              size={14}
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2"
              style={{ color: "var(--text-secondary)" }}
            />
            <input
              type="search"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜尋能力名稱（例如：物攻、BOSS、掉寶、無視防禦、STR）..."
              aria-label="搜尋詳細能力項目"
              className="w-full rounded-lg border py-1.5 pl-8 pr-8 text-xs"
              style={{
                borderColor: "var(--border)",
                backgroundColor: "var(--bg-canvas)",
                color: "var(--text-primary)",
              }}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="清除搜尋文字"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5"
                style={{ color: "var(--text-secondary)" }}
              >
                <X size={13} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {!searchQuery.trim() && (
          <div
            className="flex shrink-0 flex-nowrap gap-1 overflow-x-auto border-b px-4 pt-2"
            style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-subtle)" }}
            role="tablist"
            aria-label="條件分組"
          >
            {GROUPS.map((g, idx) => {
              const count = draft.filter(
                (f) => OPTION_DEF_MAP.get(f.code)?.group === g.key,
              ).length;
              const active = activeGroup === g.key;
              return (
                <button
                  key={g.key}
                  id={`adv-tab-${g.key}`}
                  type="button"
                  role="tab"
                  tabIndex={active ? 0 : -1}
                  aria-selected={active}
                  aria-controls="adv-options-tabpanel"
                  onClick={() => setActiveGroup(g.key)}
                  onKeyDown={(e) => {
                    if (
                      e.key !== "ArrowRight" &&
                      e.key !== "ArrowLeft" &&
                      e.key !== "Home" &&
                      e.key !== "End"
                    ) {
                      return;
                    }
                    e.preventDefault();
                    const nextIdx =
                      e.key === "ArrowRight"
                        ? (idx + 1) % GROUPS.length
                        : e.key === "ArrowLeft"
                          ? (idx - 1 + GROUPS.length) % GROUPS.length
                          : e.key === "Home"
                            ? 0
                            : GROUPS.length - 1;
                    const nextGroup = GROUPS[nextIdx].key;
                    setActiveGroup(nextGroup);
                    const nextBtn = document.getElementById(`adv-tab-${nextGroup}`);
                    nextBtn?.focus();
                  }}
                  className="shrink-0 px-3 py-2 text-xs font-semibold transition-colors"
                  style={{
                    color: active ? "var(--accent-text)" : "var(--text-secondary)",
                  }}
                >
                  {g.label}
                  {count > 0 ? ` (${count})` : ""}
                </button>
              );
            })}
          </div>
        )}

        <div
          id={searchQuery.trim() ? undefined : "adv-options-tabpanel"}
          role={searchQuery.trim() ? "region" : "tabpanel"}
          aria-labelledby={searchQuery.trim() ? undefined : `adv-tab-${activeGroup}`}
          aria-label={searchQuery.trim() ? "能力搜尋結果" : undefined}
          className="min-h-0 flex-1 overflow-y-auto p-4"
        >
          <div
            role="status"
            className={
              potentialScopeNotice && (activeGroup === "POTENTIAL" || searchQuery.trim() !== "")
                ? "mb-3 rounded-lg border px-3 py-2 text-xs font-medium"
                : "visually-hidden"
            }
            style={{
              borderColor: "var(--border)",
              backgroundColor: "var(--accent-soft)",
              color: "var(--accent-text)",
            }}
          >
            {potentialScopeNotice && (activeGroup === "POTENTIAL" || searchQuery.trim() !== "")
              ? potentialScopeNotice
              : ""}
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {visibleDefs.length === 0 ? (
            <p className="col-span-full py-6 text-center text-xs" style={{ color: "var(--text-secondary)" }}>
              找不到符合「{searchQuery}」的能力項目。
            </p>
          ) : (
            visibleDefs.map((def) => {
              const current = draftMap.get(def.code);
              const conflict = !current && hasAllStatConflict(def.code, existingCodes);
              const atLimit =
                !current &&
                def.code !== POTENTIAL_GRADE_CODE &&
                draft.length >= MAX_OPTION_FILTERS;
              const disabled = conflict || atLimit;
              const maxBound = getOptionMaxBound(def);

              return (
                <div
                  key={def.code}
                  className="flex min-w-0 flex-col justify-between gap-2 rounded-lg border p-2.5 text-xs"
                  style={{
                    borderColor: current ? "var(--accent)" : "var(--border)",
                    backgroundColor: "var(--bg-canvas)",
                    opacity: disabled ? 0.55 : 1,
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">{def.labelZhTw}</span>
                    {searchQuery.trim() && (
                      <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                        {GROUPS.find((g) => g.key === def.group)?.label}
                      </span>
                    )}
                  </div>

                  {def.kind === "choice" && (
                    <select
                      disabled={disabled}
                      aria-label={def.labelZhTw}
                      value={current?.min ?? ""}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === "") {
                          upsertFilter(def.code, null);
                        } else {
                          const num = Number(val);
                          upsertFilter(def.code, { code: def.code, min: num, max: num });
                        }
                      }}
                      className="rounded border px-2 py-1 text-xs"
                      style={{
                        borderColor: "var(--border)",
                        backgroundColor: "var(--bg-surface)",
                      }}
                    >
                      <option value="">不限</option>
                      {(def.choices ?? []).map((c) => (
                        <option key={c} value={c}>
                          {def.choiceLabelsZhTw?.[c] ?? c}
                        </option>
                      ))}
                    </select>
                  )}

                  {def.kind === "toggle" && (
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        disabled={disabled}
                        checked={Boolean(current)}
                        onChange={(e) =>
                          upsertFilter(
                            def.code,
                            e.target.checked ? { code: def.code, min: 1, max: 1 } : null,
                          )
                        }
                      />
                      <span>必須包含此條目</span>
                    </label>
                  )}

                  {def.kind === "range" && (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        min={0}
                        max={maxBound}
                        disabled={disabled}
                        placeholder="最小"
                        aria-label={`${def.labelZhTw}最小值`}
                        value={current?.min ?? ""}
                        onChange={(e) => {
                          const raw = e.target.value;
                          const min = raw === "" ? undefined : Number(raw);
                          const max = current?.max;
                          if (min == null && max == null) {
                            upsertFilter(def.code, null);
                          } else {
                            upsertFilter(def.code, { code: def.code, min, max });
                          }
                        }}
                        className="tabular-nums min-w-0 flex-1 rounded border px-2 py-1"
                        style={{
                          borderColor: "var(--border)",
                          backgroundColor: "var(--bg-surface)",
                        }}
                      />
                      <span style={{ color: "var(--text-secondary)" }}>~</span>
                      <input
                        type="number"
                        min={0}
                        max={maxBound}
                        disabled={disabled}
                        placeholder="最大"
                        aria-label={`${def.labelZhTw}最大值`}
                        value={current?.max ?? ""}
                        onChange={(e) => {
                          const raw = e.target.value;
                          const max = raw === "" ? undefined : Number(raw);
                          const min = current?.min;
                          if (min == null && max == null) {
                            upsertFilter(def.code, null);
                          } else {
                            upsertFilter(def.code, { code: def.code, min, max });
                          }
                        }}
                        className="tabular-nums min-w-0 flex-1 rounded border px-2 py-1"
                        style={{
                          borderColor: "var(--border)",
                          backgroundColor: "var(--bg-surface)",
                        }}
                      />
                    </div>
                  )}

                  {conflict && (
                    <p style={{ color: "var(--negative)" }}>
                      全屬性 % 與 STR~LUK % 不可同時設定
                    </p>
                  )}
                </div>
              );
            })
          )}
          </div>
        </div>

        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-4 py-3"
          style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
        >
          <span role="status" className="text-xs" style={{ color: "var(--negative)" }}>
            {errorMsg ?? ""}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setDraft([]);
                setErrorMsg(null);
              }}
              className="rounded border px-3 py-1.5 text-xs font-medium"
              style={{ borderColor: "var(--border)" }}
            >
              全部清除
            </button>
            <button
              type="button"
              onClick={handleApply}
              className="rounded px-4 py-1.5 text-xs font-semibold"
              style={{
                backgroundColor: "var(--accent-cta)",
                color: "var(--accent-ink)",
              }}
            >
              套用篩選
            </button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
