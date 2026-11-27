import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { BookmarkPlus, Eye, RefreshCw, Shield, Sword } from "lucide-react";
import {
  SPOTLIGHT_JOBS,
  SPOTLIGHT_JOB_ORDER,
  type SpotlightJobId,
  type SpotlightResponse,
  type SpotlightSlot,
  type SpotlightVariant,
} from "../../shared/spotlight.ts";
import { fetchJobSpotlight } from "../lib/api.ts";
import type { BilingualDictionary } from "../lib/dictionary.ts";
import { formatMesoCompact, formatMesoExact, formatRelativeTime } from "../lib/format.ts";

interface JobSpotlightPanelProps {
  job: SpotlightJobId;
  slot: SpotlightSlot;
  onJobChange: (job: SpotlightJobId) => void;
  onSlotChange: (slot: SpotlightSlot) => void;
  onInspect: (variant: SpotlightVariant) => void;
  onTrack: (variant: SpotlightVariant) => void;
  dict: BilingualDictionary;
}

export function JobSpotlightPanel({
  job,
  slot,
  onJobChange,
  onSlotChange,
  onInspect,
  onTrack,
  dict,
}: JobSpotlightPanelProps) {
  const [data, setData] = useState<SpotlightResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pirateStatFilter, setPirateStatFilter] = useState<"ALL" | "STR" | "DEX">("ALL");
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const requestSeqRef = useRef(0);

  const loadSpotlight = useCallback(async (targetJob: SpotlightJobId, targetSlot: SpotlightSlot) => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fetchJobSpotlight(targetJob, targetSlot);
      if (seq !== requestSeqRef.current) return;
      setData(res);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setError(err instanceof Error ? err.message : "無法載入職業重點裝備");
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSpotlight(job, slot);
  }, [job, slot, loadSpotlight]);

  useEffect(() => {
    if (job !== "pirate" || slot !== "armour_accessory") {
      setPirateStatFilter("ALL");
    }
  }, [job, slot]);

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % SPOTLIGHT_JOB_ORDER.length;
    else if (e.key === "ArrowLeft")
      nextIdx = (idx - 1 + SPOTLIGHT_JOB_ORDER.length) % SPOTLIGHT_JOB_ORDER.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = SPOTLIGHT_JOB_ORDER.length - 1;

    if (nextIdx != null) {
      e.preventDefault();
      const nextJob = SPOTLIGHT_JOB_ORDER[nextIdx];
      onJobChange(nextJob);
      tabRefs.current[nextIdx]?.focus();
    }
  };

  const jobCfg = SPOTLIGHT_JOBS[job];
  const ruleText = slot === "weapon" ? jobCfg.weaponRuleLabel : jobCfg.armourRuleLabel;
  const activeData = data && data.job === job && data.slot === slot ? data : null;
  const isWaitingForCurrent = loading || (!activeData && !error);

  const visibleVariants = useMemo(() => {
    const list = activeData?.variants ?? [];
    if (job !== "pirate" || slot !== "armour_accessory" || pirateStatFilter === "ALL") {
      return list;
    }
    return list.filter((v) => v.matchedStats.includes(pirateStatFilter));
  }, [activeData, job, slot, pirateStatFilter]);

  return (
    <section
      className="space-y-3 rounded border p-3 sm:p-4"
      style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
      aria-label="各職業重點裝備排行榜"
    >
      {/* Job tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="職業分類"
          className="flex flex-wrap gap-1.5"
        >
          {SPOTLIGHT_JOB_ORDER.map((id, idx) => {
            const cfg = SPOTLIGHT_JOBS[id];
            const selected = job === id;
            return (
              <button
                key={id}
                ref={(el) => {
                  tabRefs.current[idx] = el;
                }}
                id={`spotlight-tab-${id}`}
                role="tab"
                type="button"
                aria-selected={selected}
                aria-controls="spotlight-tabpanel"
                tabIndex={selected ? 0 : -1}
                onClick={() => onJobChange(id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                className="rounded border px-3 py-1.5 text-xs font-semibold transition-colors"
                style={{
                  borderColor: selected ? "var(--accent)" : "var(--border)",
                  backgroundColor: selected
                    ? "color-mix(in srgb, var(--accent) 14%, transparent)"
                    : "var(--bg-canvas)",
                  color: selected ? "var(--accent)" : "var(--text-primary)",
                }}
              >
                {cfg.labelZh}
                <span
                  className="ml-1.5 text-[11px] font-normal"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {cfg.stats.map((s) => s.statLabel).join("/")}
                </span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => void loadSpotlight(job, slot)}
          disabled={loading}
          className="inline-flex items-center gap-1 rounded border px-2.5 py-1.5 text-xs font-medium"
          style={{ borderColor: "var(--border)", color: "var(--text-secondary)" }}
        >
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} aria-hidden="true" />
          <span>重新掃描</span>
        </button>
      </div>

      {/* Slot toggle + Pirate STR/DEX subfilter */}
      <div
        role="tabpanel"
        id="spotlight-tabpanel"
        aria-labelledby={`spotlight-tab-${job}`}
        className="space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              aria-pressed={slot === "weapon"}
              onClick={() => onSlotChange("weapon")}
              className="inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs font-semibold"
              style={{
                borderColor: slot === "weapon" ? "var(--accent)" : "var(--border)",
                backgroundColor:
                  slot === "weapon"
                    ? "color-mix(in srgb, var(--accent) 12%, transparent)"
                    : "transparent",
                color: slot === "weapon" ? "var(--accent)" : "var(--text-secondary)",
              }}
            >
              <Sword size={13} aria-hidden="true" />
              <span>武器重點</span>
            </button>
            <button
              type="button"
              aria-pressed={slot === "armour_accessory"}
              onClick={() => onSlotChange("armour_accessory")}
              className="inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs font-semibold"
              style={{
                borderColor: slot === "armour_accessory" ? "var(--accent)" : "var(--border)",
                backgroundColor:
                  slot === "armour_accessory"
                    ? "color-mix(in srgb, var(--accent) 12%, transparent)"
                    : "transparent",
                color: slot === "armour_accessory" ? "var(--accent)" : "var(--text-secondary)",
              }}
            >
              <Shield size={13} aria-hidden="true" />
              <span>防具與飾品（主屬 ≥ 15%）</span>
            </button>

            {job === "pirate" && slot === "armour_accessory" && (
              <div className="ml-1 flex items-center gap-1 border-l pl-2" style={{ borderColor: "var(--border)" }}>
                {(["ALL", "STR", "DEX"] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    aria-pressed={pirateStatFilter === st}
                    onClick={() => setPirateStatFilter(st)}
                    className="rounded border px-2 py-0.5 text-[11px] font-medium"
                    style={{
                      borderColor: pirateStatFilter === st ? "var(--accent)" : "var(--border)",
                      color: pirateStatFilter === st ? "var(--accent)" : "var(--text-secondary)",
                      backgroundColor:
                        pirateStatFilter === st
                          ? "color-mix(in srgb, var(--accent) 10%, transparent)"
                          : "transparent",
                    }}
                  >
                    {st === "ALL" ? "全部主屬" : `${st} ≥ 15%`}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs" style={{ color: "var(--text-secondary)" }}>
            <span
              className="rounded border px-2 py-0.5 font-medium"
              style={{ borderColor: "var(--border)", color: "var(--text-primary)" }}
            >
              篩選條件：{jobCfg.labelZh}・{ruleText}
            </span>
            {activeData && (
              <span className="tabular-nums">
                掃描 {activeData.candidatesScanned} 款基底・符合 {visibleVariants.length} 件
                {activeData.fetchedAt ? `・更新於 ${formatRelativeTime(activeData.fetchedAt)}` : ""}
              </span>
            )}
          </div>
        </div>

        {error && (
          <div
            className="rounded border px-3 py-2 text-xs font-medium"
            style={{
              borderColor: "var(--negative)",
              color: "var(--negative)",
              backgroundColor: "var(--bg-canvas)",
            }}
            role="alert"
          >
            {error}
          </div>
        )}

        <p role="status" className="visually-hidden">
          已顯示 {jobCfg.labelZh} {slot === "weapon" ? "武器重點" : "防具與飾品"} 共 {visibleVariants.length} 件，依最低價由低到高排序
        </p>

        <div
          tabIndex={0}
          role="region"
          aria-label="職業重點裝備低價排行表"
          className="table-wrapper"
        >
          <table className="market-table" role="table">
            <caption className="visually-hidden">
              {jobCfg.labelZh} 重點裝備最低價排行表（由低到高排序）
            </caption>
            <thead>
              <tr role="row">
                <th scope="col">裝備</th>
                <th scope="col">達標重點</th>
                <th scope="col">潛能明細</th>
                <th scope="col" aria-sort="ascending">
                  最低價（單價）
                </th>
                <th scope="col">在售數</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody role="rowgroup" style={{ opacity: loading && visibleVariants.length > 0 ? 0.6 : 1 }}>
              {isWaitingForCurrent && visibleVariants.length === 0 ? (
                Array.from({ length: 5 }).map((_, idx) => (
                  <tr key={`sp-skeleton-${idx}`} role="row">
                    <td colSpan={6}>
                      <div
                        className="h-9 w-full animate-pulse rounded"
                        style={{ backgroundColor: "var(--bg-subtle)" }}
                      />
                    </td>
                  </tr>
                ))
              ) : visibleVariants.length === 0 ? (
                <tr role="row">
                  <td
                    colSpan={6}
                    className="py-10 text-center text-sm"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    目前在售商品中暫無符合「{jobCfg.labelZh}・{ruleText}」的裝備。
                  </td>
                </tr>
              ) : (
                visibleVariants.map((variant) => {
                  const zhTw = dict.getZhTwName(variant.nameKo);
                  const iconUrl = dict.getItemIconUrl(variant.nameKo, variant.itemCode);
                  return (
                    <tr key={variant.variantId} role="row">
                      <th scope="row" role="rowheader" className="min-w-[155px] text-left font-normal">
                        <button
                          type="button"
                          onClick={() => onInspect(variant)}
                          className="flex items-center gap-2.5 text-left"
                        >
                          <div
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded border p-1"
                            style={{
                              borderColor: "var(--border)",
                              backgroundColor: "var(--bg-canvas)",
                            }}
                          >
                            <img
                              src={iconUrl}
                              alt={zhTw}
                              referrerPolicy="no-referrer"
                              decoding="async"
                              className="h-full w-full object-contain"
                            />
                          </div>
                          <div className="min-w-0">
                            <div className="truncate font-semibold">{zhTw}</div>
                            {zhTw !== variant.nameKo && (
                              <div className="truncate text-xs" style={{ color: "var(--text-secondary)" }}>
                                {variant.nameKo}
                              </div>
                            )}
                          </div>
                        </button>
                      </th>

                      <td data-label="達標重點" role="cell" className="min-w-[130px]">
                        <div className="flex flex-wrap items-center gap-1">
                          {variant.gradeLabel && (
                            <span
                              className="whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] font-semibold"
                              style={{
                                borderColor: "var(--border-strong)",
                                color: variant.grade === 3 ? "var(--accent)" : "var(--text-primary)",
                              }}
                            >
                              {variant.gradeLabel}
                            </span>
                          )}
                          <span
                            className="whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] font-semibold tabular-nums"
                            style={{
                              borderColor: "var(--accent)",
                              backgroundColor: "color-mix(in srgb, var(--accent) 12%, transparent)",
                              color: "var(--accent)",
                            }}
                          >
                            {variant.matchedStats.length > 1
                              ? variant.ruleSummary
                              : `${variant.metricLabel} ${variant.metricValue}`}
                          </span>
                        </div>
                      </td>

                      <td data-label="潛能明細" role="cell" className="min-w-[115px]">
                        {variant.potentials.length > 0 ? (
                          <ul className="space-y-0.5 whitespace-nowrap text-xs" style={{ color: "var(--text-secondary)" }}>
                            {variant.potentials.map((line, i) => (
                              <li key={`${variant.variantId}-pot-${i}`}>{line}</li>
                            ))}
                          </ul>
                        ) : (
                          <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
                            —
                          </span>
                        )}
                      </td>

                      <td data-label="最低價" role="cell" className="whitespace-nowrap tabular-nums">
                        <div className="font-bold" style={{ color: "var(--accent)" }}>
                          {formatMesoExact(variant.minPrice)}
                        </div>
                        {variant.minPrice >= 1e4 && (
                          <div className="text-xs" style={{ color: "var(--text-secondary)" }}>
                            {formatMesoCompact(variant.minPrice)}
                          </div>
                        )}
                      </td>

                      <td data-label="在售數" role="cell" className="whitespace-nowrap tabular-nums">
                        {variant.onSaleCount}
                      </td>

                      <td data-label="操作" role="cell" className="whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onInspect(variant)}
                            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border px-2 py-1 text-xs font-medium"
                            style={{
                              borderColor: "var(--border-strong)",
                              color: "var(--text-primary)",
                            }}
                            title="檢視最低價賣家與歷史走勢"
                          >
                            <Eye size={12} aria-hidden="true" />
                            <span>詳情</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onTrack(variant)}
                            className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border px-2 py-1 text-xs font-medium"
                            style={{
                              borderColor: "var(--border)",
                              color: "var(--text-secondary)",
                            }}
                            title="加入 5 分鐘低價追蹤"
                          >
                            <BookmarkPlus size={12} aria-hidden="true" />
                            <span>追蹤</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
