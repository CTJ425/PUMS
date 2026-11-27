import { useEffect, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import {
  MAX_OPTION_FILTERS,
  OPTION_CODE_DEFS,
  getOptionMaxBound,
  hasAllStatConflict,
  isValidOptionFilter,
  type OptionGroup,
  type SelectedOptionFilter,
} from "../../shared/optionCodes.ts";

interface AdvancedOptionsDialogProps {
  open: boolean;
  initialFilters: SelectedOptionFilter[];
  onClose: () => void;
  onApply: (filters: SelectedOptionFilter[]) => void;
}

const GROUPS: { key: OptionGroup; label: string }[] = [
  { key: "BASIC", label: "基礎能力值" },
  { key: "POTENTIAL", label: "潛在能力" },
  { key: "ENHANCE", label: "強化狀態" },
  { key: "REQUIRE", label: "裝備條件" },
];

export function AdvancedOptionsDialog({
  open,
  initialFilters,
  onClose,
  onApply,
}: AdvancedOptionsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [activeGroup, setActiveGroup] = useState<OptionGroup>("BASIC");
  const [searchQuery, setSearchQuery] = useState("");
  const [draft, setDraft] = useState<SelectedOptionFilter[]>(initialFilters);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      setDraft(initialFilters);
      setSearchQuery("");
      setErrorMsg(null);
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open, initialFilters]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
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

  const visibleDefs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return OPTION_CODE_DEFS.filter((d) => d.group === activeGroup);
    }
    return OPTION_CODE_DEFS.filter(
      (d) =>
        d.labelZhTw.toLowerCase().includes(q) ||
        d.name.toLowerCase().includes(q) ||
        String(d.code).includes(q),
    );
  }, [activeGroup, searchQuery]);

  const upsertFilter = (code: number, next: SelectedOptionFilter | null) => {
    setErrorMsg(null);
    setDraft((prev) => {
      const without = prev.filter((item) => item.code !== code);
      if (!next) return without;
      if (without.length >= MAX_OPTION_FILTERS) {
        setErrorMsg(`最多僅能同時設定 ${MAX_OPTION_FILTERS} 個詳細條件。`);
        return prev;
      }
      return [...without, next].sort((a, b) => a.code - b.code);
    });
  };

  const handleApply = () => {
    const invalid = draft.find((f) => !isValidOptionFilter(f));
    if (invalid) {
      setErrorMsg("請確認最小值不大於最大值，且數值在合法範圍內。");
      return;
    }
    onApply(draft);
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="adv-options-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="flex max-h-[85dvh] flex-col">
        <div
          className="flex items-center justify-between border-b px-4 py-3"
          style={{ borderColor: "var(--border)" }}
        >
          <h2 id="adv-options-title" className="text-base font-bold">
            詳細能力／潛能條件（{draft.length}/{MAX_OPTION_FILTERS}）
          </h2>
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

        {/* Keyword search bar across all 67 official options */}
        <div
          className="border-b px-4 py-2.5"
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
            className="flex flex-nowrap gap-1 overflow-x-auto border-b px-4 pt-2"
            style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-subtle)" }}
            role="tablist"
            aria-label="條件分組"
          >
            {GROUPS.map((g, idx) => {
              const count = draft.filter(
                (f) => OPTION_CODE_DEFS.find((d) => d.code === f.code)?.group === g.key,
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
                  onClick={(e) => {
                    setActiveGroup(g.key);
                    e.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
                  }}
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
                    nextBtn?.scrollIntoView({ block: "nearest", inline: "nearest" });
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
          role={searchQuery.trim() ? "region" : "tabpanel"}
          aria-labelledby={searchQuery.trim() ? undefined : `adv-tab-${activeGroup}`}
          aria-label={searchQuery.trim() ? "能力搜尋結果" : undefined}
          className="grid flex-1 grid-cols-1 gap-2 overflow-y-auto p-4 sm:grid-cols-2"
        >
          {visibleDefs.length === 0 ? (
            <p className="col-span-full py-6 text-center text-xs" style={{ color: "var(--text-secondary)" }}>
              找不到符合「{searchQuery}」的能力項目。
            </p>
          ) : (
            visibleDefs.map((def) => {
              const current = draftMap.get(def.code);
              const conflict = !current && hasAllStatConflict(def.code, existingCodes);
              const atLimit = !current && draft.length >= MAX_OPTION_FILTERS;
              const disabled = conflict || atLimit;
              const maxBound = getOptionMaxBound(def);

              return (
                <div
                  key={def.code}
                  className="flex flex-col justify-between gap-2 rounded-lg border p-2.5 text-xs"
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
                        className="tabular-nums w-full rounded border px-2 py-1"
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
                        className="tabular-nums w-full rounded border px-2 py-1"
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

        <div
          className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3"
          style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
        >
          <span className="text-xs" style={{ color: "var(--negative)" }}>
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
