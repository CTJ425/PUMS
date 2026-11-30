import { useCallback, useEffect, useRef, useState } from "react";
import { Activity, Bell, LogOut, RefreshCw, Send, ShieldCheck, X } from "lucide-react";
import type { DiscordJobRuleDto, DiscordPushAdminState } from "../../shared/discordPush.ts";
import {
  SPOTLIGHT_JOBS,
  SPOTLIGHT_STAT_OP_ORDER,
  SPOTLIGHT_STAT_OP_SYMBOLS,
  maxSpotlightThreshold,
  type SpotlightJobId,
  type SpotlightStatOp,
} from "../../shared/spotlight.ts";
import {
  fetchAdminMetrics,
  fetchDiscordPushAdminState,
  saveDiscordPushAdminState,
  testDiscordPushJob,
  type AdminMetricsResponse,
} from "../lib/api.ts";
import { formatRelativeTime } from "../lib/format.ts";

interface AdminConsoleDialogProps {
  open: boolean;
  username: string | null;
  onClose: () => void;
  onLogout: () => Promise<void>;
  onSessionExpired: () => void;
}

type AdminTab = "discord" | "metrics";

interface JobDraft extends DiscordJobRuleDto {
  webhookUrlInput: string;
  clearWebhook: boolean;
  weaponMaxPriceInput: string;
  armourMaxPriceInput: string;
}

const ERROR_LABELS: Record<string, string> = {
  forum_requires_thread_id: "論壇頻道需填 Thread ID",
  thread_not_found: "子討論串不存在",
  thread_locked: "子討論串已鎖定",
  webhook_invalid: "Webhook 已失效",
  discord_rate_limited: "Discord 暫時限流",
};

function toJobDrafts(jobs: DiscordJobRuleDto[]): JobDraft[] {
  return jobs.map((j) => ({
    ...j,
    webhookUrlInput: "",
    clearWebhook: false,
    weaponMaxPriceInput: j.weaponMaxPrice != null ? String(j.weaponMaxPrice) : "",
    armourMaxPriceInput: j.armourMaxPrice != null ? String(j.armourMaxPrice) : "",
  }));
}

function parseOptionalInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
}

function isAuthFailure(err: unknown): boolean {
  const st = (err as { status?: number } | null)?.status;
  return st === 401 || st === 403;
}

export function AdminConsoleDialog({
  open,
  username,
  onClose,
  onLogout,
  onSessionExpired,
}: AdminConsoleDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const wasOpenRef = useRef(false);

  const [activeTab, setActiveTab] = useState<AdminTab>("discord");

  // Tab 1: Discord Push state
  const [loadingPush, setLoadingPush] = useState(false);
  const [savingPush, setSavingPush] = useState(false);
  const [testingJob, setTestingJob] = useState<SpotlightJobId | null>(null);
  const [pushStatusMsg, setPushStatusMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );
  const [enabled, setEnabled] = useState(false);
  const [hasDefaultWebhook, setHasDefaultWebhook] = useState(false);
  const [defaultWebhookPreview, setDefaultWebhookPreview] = useState<string | null>(null);
  const [defaultWebhookInput, setDefaultWebhookInput] = useState("");
  const [clearDefaultWebhook, setClearDefaultWebhook] = useState(false);
  const [cooldownHours, setCooldownHours] = useState("6");
  const [topN, setTopN] = useState("3");
  const [jobs, setJobs] = useState<JobDraft[]>([]);

  // Tab 2: Metrics & Logs state
  const [metrics, setMetrics] = useState<AdminMetricsResponse | null>(null);
  const [loadingMetrics, setLoadingMetrics] = useState(false);
  const [metricsError, setMetricsError] = useState<string | null>(null);
  const [logLevelFilter, setLogLevelFilter] = useState<string>("");
  const [logEventFilter, setLogEventFilter] = useState<string>("");

  const applyPushState = useCallback((state: DiscordPushAdminState) => {
    setEnabled(state.config.enabled);
    setHasDefaultWebhook(state.config.hasDefaultWebhook);
    setDefaultWebhookPreview(state.config.defaultWebhookPreview);
    setDefaultWebhookInput("");
    setClearDefaultWebhook(false);
    setCooldownHours(String(Math.max(1, Math.round(state.config.cooldownMinutes / 60))));
    setTopN(String(state.config.topN));
    setJobs(toJobDrafts(state.jobs));
  }, []);

  const loadPushState = useCallback(async () => {
    setLoadingPush(true);
    setPushStatusMsg(null);
    try {
      const state = await fetchDiscordPushAdminState();
      applyPushState(state);
    } catch (err) {
      if (isAuthFailure(err)) {
        onSessionExpired();
        onClose();
        return;
      }
      setPushStatusMsg({
        kind: "error",
        text: err instanceof Error ? err.message : "無法載入 Discord 推送設定。",
      });
    } finally {
      setLoadingPush(false);
    }
  }, [applyPushState, onClose, onSessionExpired]);

  const loadMetrics = useCallback(
    async (level = logLevelFilter, event = logEventFilter) => {
      setLoadingMetrics(true);
      setMetricsError(null);
      try {
        const res = await fetchAdminMetrics({
          level: level || undefined,
          event: event || undefined,
        });
        setMetrics(res);
      } catch (err) {
        if (isAuthFailure(err)) {
          onSessionExpired();
          onClose();
          return;
        }
        setMetricsError(err instanceof Error ? err.message : "無法載入效能與日誌資料。");
      } finally {
        setLoadingMetrics(false);
      }
    },
    [logEventFilter, logLevelFilter, onClose, onSessionExpired],
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!wasOpenRef.current) {
        void loadPushState();
        void loadMetrics("", "");
      }
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
    wasOpenRef.current = open;
  }, [open, loadPushState, loadMetrics]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.setAttribute("closedby", "any");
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
      if (pressedOutside && isOutside(e)) onClose();
      pressedOutside = false;
    };
    dialog.addEventListener("pointerdown", onDown);
    dialog.addEventListener("pointerup", onUp);
    return () => {
      dialog.removeEventListener("pointerdown", onDown);
      dialog.removeEventListener("pointerup", onUp);
    };
  }, [onClose]);

  const updateJob = (jobId: SpotlightJobId, patch: Partial<JobDraft>) => {
    setJobs((prev) => prev.map((j) => (j.jobId === jobId ? { ...j, ...patch } : j)));
  };

  const handleSavePush = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingPush) return;
    setSavingPush(true);
    setPushStatusMsg(null);
    try {
      const parsedHours = Math.max(1, Math.min(168, Math.trunc(Number(cooldownHours) || 6)));
      const parsedTopN = Math.max(1, Math.min(5, Math.trunc(Number(topN) || 3)));
      const next = await saveDiscordPushAdminState({
        config: {
          enabled,
          defaultWebhookUrl: defaultWebhookInput.trim() || undefined,
          clearDefaultWebhook: clearDefaultWebhook || undefined,
          cooldownMinutes: parsedHours * 60,
          topN: parsedTopN,
        },
        jobs: jobs.map((j) => ({
          jobId: j.jobId,
          enabled: j.enabled,
          webhookUrl: j.webhookUrlInput.trim() || undefined,
          clearWebhook: j.clearWebhook || undefined,
          threadId: j.threadId?.trim() || null,
          pushWeapon: j.pushWeapon,
          weaponOp: j.weaponOp,
          weaponThreshold: j.weaponThreshold,
          weaponMaxPrice: parseOptionalInt(j.weaponMaxPriceInput),
          pushArmour: j.pushArmour,
          armourOp: j.armourOp,
          armourThreshold: j.armourThreshold,
          armourMaxPrice: parseOptionalInt(j.armourMaxPriceInput),
        })),
      });
      applyPushState(next);
      setPushStatusMsg({ kind: "ok", text: "已儲存 Discord 自動推送規則！" });
    } catch (err) {
      if (isAuthFailure(err)) {
        onSessionExpired();
        onClose();
        return;
      }
      setPushStatusMsg({
        kind: "error",
        text: err instanceof Error ? err.message : "儲存失敗。",
      });
    } finally {
      setSavingPush(false);
    }
  };

  const handleTestJob = async (jobId: SpotlightJobId) => {
    if (testingJob) return;
    setTestingJob(jobId);
    setPushStatusMsg(null);
    try {
      const res = await testDiscordPushJob(jobId);
      setPushStatusMsg({
        kind: "ok",
        text: `已發送「${SPOTLIGHT_JOBS[jobId].labelZh}」測試通知（${res.via === "job_webhook" ? "職業獨立 Webhook" : "預設父頻道 Webhook"}）！`,
      });
      updateJob(jobId, { lastError: null, lastTestSentAt: res.sentAt });
    } catch (err) {
      if (isAuthFailure(err)) {
        onSessionExpired();
        onClose();
        return;
      }
      setPushStatusMsg({
        kind: "error",
        text: err instanceof Error ? err.message : "測試發送失敗。",
      });
    } finally {
      setTestingJob(null);
    }
  };

  const summary = metrics?.summary;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="admin-console-title"
      onClose={() => {
        if (openRef.current) onClose();
      }}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="flex h-[min(90dvh,780px)] w-[min(96vw,54rem)] flex-col overflow-hidden">
        {/* Header */}
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
          style={{ borderColor: "var(--border)" }}
        >
          <div className="flex items-center gap-2">
            <ShieldCheck size={17} aria-hidden="true" style={{ color: "var(--accent-text)" }} />
            <h1 id="admin-console-title" className="text-base font-bold">
              管理後台
            </h1>
            {username && (
              <span
                className="rounded px-2 py-0.5 text-[11px] font-medium"
                style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-secondary)" }}
              >
                {username}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                void onLogout().then(() => onClose());
              }}
              className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-xs font-medium hover:bg-[var(--bg-subtle)]"
              style={{ borderColor: "var(--border)", color: "var(--text-secondary)" }}
            >
              <LogOut size={13} aria-hidden="true" />
              <span>登出</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="關閉管理後台"
              className="rounded p-1 hover:bg-[var(--bg-subtle)]"
              style={{ color: "var(--text-secondary)" }}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div
          role="tablist"
          aria-label="管理後台功能分頁"
          className="flex shrink-0 gap-2 border-b px-4 pt-2"
          style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-subtle)" }}
        >
          <button
            id="admin-tab-discord"
            type="button"
            role="tab"
            aria-selected={activeTab === "discord"}
            aria-controls="admin-panel-discord"
            tabIndex={activeTab === "discord" ? 0 : -1}
            onClick={() => setActiveTab("discord")}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold"
            style={{
              color: activeTab === "discord" ? "var(--accent-text)" : "var(--text-secondary)",
            }}
          >
            <Bell size={13} aria-hidden="true" />
            <span>Discord 自動推送設定</span>
          </button>
          <button
            id="admin-tab-metrics"
            type="button"
            role="tab"
            aria-selected={activeTab === "metrics"}
            aria-controls="admin-panel-metrics"
            tabIndex={activeTab === "metrics" ? 0 : -1}
            onClick={() => {
              setActiveTab("metrics");
              if (!metrics && !loadingMetrics) void loadMetrics();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold"
            style={{
              color: activeTab === "metrics" ? "var(--accent-text)" : "var(--text-secondary)",
            }}
          >
            <Activity size={13} aria-hidden="true" />
            <span>效能與系統日誌（24h）</span>
          </button>
        </div>

        {/* Tab 1: Discord Push Rules */}
        {activeTab === "discord" && (
          <form
            id="admin-panel-discord"
            role="tabpanel"
            aria-labelledby="admin-tab-discord"
            onSubmit={(e) => void handleSavePush(e)}
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-xs">
              {loadingPush ? (
                <p className="py-8 text-center" style={{ color: "var(--text-secondary)" }}>
                  正在讀取推送規則...
                </p>
              ) : (
                <>
                  <section
                    className="space-y-3 rounded-lg border p-3.5"
                    style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="inline-flex cursor-pointer items-center gap-2 font-bold">
                        <input
                          type="checkbox"
                          checked={enabled}
                          onChange={(e) => setEnabled(e.target.checked)}
                        />
                        <span>啟用 Discord 自動撿便宜推送（每 5 分鐘輪詢已勾選職業）</span>
                      </label>
                      <div className="flex items-center gap-3">
                        <label className="inline-flex items-center gap-1.5">
                          <span style={{ color: "var(--text-secondary)" }}>去重冷卻</span>
                          <input
                            type="number"
                            min={1}
                            max={168}
                            value={cooldownHours}
                            onChange={(e) => setCooldownHours(e.target.value)}
                            className="tabular-nums w-14 rounded border px-1.5 py-0.5 text-center font-semibold"
                            style={{
                              borderColor: "var(--border)",
                              backgroundColor: "var(--bg-surface)",
                            }}
                          />
                          <span style={{ color: "var(--text-secondary)" }}>小時</span>
                        </label>
                        <label className="inline-flex items-center gap-1.5">
                          <span style={{ color: "var(--text-secondary)" }}>每次最便宜前</span>
                          <input
                            type="number"
                            min={1}
                            max={5}
                            value={topN}
                            onChange={(e) => setTopN(e.target.value)}
                            className="tabular-nums w-12 rounded border px-1.5 py-0.5 text-center font-semibold"
                            style={{
                              borderColor: "var(--border)",
                              backgroundColor: "var(--bg-surface)",
                            }}
                          />
                          <span style={{ color: "var(--text-secondary)" }}>筆</span>
                        </label>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <label htmlFor="admin-default-webhook" className="font-semibold">
                          預設父頻道 Webhook URL（配合下方各職業 Thread ID 分流）
                        </label>
                        {hasDefaultWebhook && !clearDefaultWebhook && (
                          <button
                            type="button"
                            onClick={() => setClearDefaultWebhook(true)}
                            className="text-[11px] hover:underline"
                            style={{ color: "var(--negative)" }}
                          >
                            清除已存 Webhook
                          </button>
                        )}
                      </div>
                      {hasDefaultWebhook && !clearDefaultWebhook && defaultWebhookPreview && (
                        <p className="font-mono text-[11px]" style={{ color: "var(--positive-ink)" }}>
                          已設定：{defaultWebhookPreview}（留空代表沿用）
                        </p>
                      )}
                      <input
                        id="admin-default-webhook"
                        type="url"
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        placeholder={
                          hasDefaultWebhook && !clearDefaultWebhook
                            ? "留空沿用既有 Webhook，或貼上新網址覆蓋..."
                            : "https://discord.com/api/webhooks/..."
                        }
                        value={defaultWebhookInput}
                        onChange={(e) => {
                          setDefaultWebhookInput(e.target.value);
                          if (clearDefaultWebhook) setClearDefaultWebhook(false);
                        }}
                        className="w-full rounded-md border px-2.5 py-1.5 text-xs"
                        style={{
                          borderColor: "var(--border)",
                          backgroundColor: "var(--bg-surface)",
                          color: "var(--text-primary)",
                        }}
                      />
                    </div>
                  </section>

                  <div className="space-y-2.5">
                    {jobs.map((job) => {
                      const cfg = SPOTLIGHT_JOBS[job.jobId];
                      const isMage = job.jobId === "magician";
                      return (
                        <section
                          key={job.jobId}
                          className="space-y-2.5 rounded-lg border p-3"
                          style={{
                            borderColor: job.enabled ? "var(--accent)" : "var(--border)",
                            backgroundColor: "var(--bg-canvas)",
                          }}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-bold">
                              <input
                                type="checkbox"
                                checked={job.enabled}
                                onChange={(e) => updateJob(job.jobId, { enabled: e.target.checked })}
                              />
                              <span>{cfg.labelZh}</span>
                              <span
                                className="text-[11px] font-normal"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                ({cfg.stats.map((s) => s.statLabel).join("/")})
                              </span>
                            </label>

                            <div className="flex flex-wrap items-center gap-2">
                              {job.lastError && (
                                <span
                                  className="rounded px-1.5 py-0.5 text-[11px] font-medium"
                                  style={{
                                    backgroundColor: "var(--negative-soft)",
                                    color: "var(--negative)",
                                  }}
                                >
                                  {ERROR_LABELS[job.lastError] ?? job.lastError}
                                </span>
                              )}
                              {(job.lastWeaponScannedAt || job.lastArmourScannedAt) && (
                                <span
                                  className="text-[11px]"
                                  style={{ color: "var(--text-secondary)" }}
                                >
                                  最近掃描：
                                  {formatRelativeTime(
                                    job.lastWeaponScannedAt && job.lastArmourScannedAt
                                      ? job.lastWeaponScannedAt > job.lastArmourScannedAt
                                        ? job.lastWeaponScannedAt
                                        : job.lastArmourScannedAt
                                      : (job.lastWeaponScannedAt ?? job.lastArmourScannedAt ?? ""),
                                  )}
                                </span>
                              )}
                              <button
                                type="button"
                                disabled={testingJob !== null || savingPush}
                                onClick={() => void handleTestJob(job.jobId)}
                                className="inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-semibold hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                                style={{
                                  borderColor: "var(--border-strong)",
                                  backgroundColor: "var(--bg-surface)",
                                }}
                              >
                                <Send size={11} aria-hidden="true" />
                                <span>{testingJob === job.jobId ? "發送中..." : "發送測試"}</span>
                              </button>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <label className="space-y-1">
                              <span
                                className="block text-[11px] font-medium"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                子討論串 Thread ID（選填，17~20 位數字）
                              </span>
                              <input
                                type="text"
                                inputMode="numeric"
                                autoCorrect="off"
                                autoCapitalize="none"
                                spellCheck={false}
                                placeholder="右鍵複製子討論串／論壇貼文 ID"
                                value={job.threadId ?? ""}
                                onChange={(e) =>
                                  updateJob(job.jobId, {
                                    threadId: e.target.value.replace(/\D/g, "").slice(0, 20),
                                  })
                                }
                                className="tabular-nums w-full rounded border px-2 py-1 text-xs"
                                style={{
                                  borderColor: "var(--border)",
                                  backgroundColor: "var(--bg-surface)",
                                }}
                              />
                            </label>

                            <label className="space-y-1">
                              <span
                                className="flex items-center justify-between text-[11px] font-medium"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                <span>
                                  獨立頻道 Webhook（選填，覆寫預設）
                                  {job.hasWebhook && !job.clearWebhook ? " · 已設定" : ""}
                                </span>
                                {job.hasWebhook && !job.clearWebhook && (
                                  <button
                                    type="button"
                                    onClick={() => updateJob(job.jobId, { clearWebhook: true })}
                                    className="hover:underline"
                                    style={{ color: "var(--negative)" }}
                                  >
                                    清除
                                  </button>
                                )}
                              </span>
                              <input
                                type="url"
                                autoCorrect="off"
                                autoCapitalize="none"
                                spellCheck={false}
                                placeholder={
                                  job.hasWebhook && !job.clearWebhook
                                    ? job.webhookPreview ?? "已設定，留空沿用"
                                    : "留空則使用上方預設父頻道 Webhook"
                                }
                                value={job.webhookUrlInput}
                                onChange={(e) =>
                                  updateJob(job.jobId, {
                                    webhookUrlInput: e.target.value,
                                    clearWebhook: false,
                                  })
                                }
                                className="w-full rounded border px-2 py-1 text-xs"
                                style={{
                                  borderColor: "var(--border)",
                                  backgroundColor: "var(--bg-surface)",
                                }}
                              />
                            </label>
                          </div>

                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <div
                              className="flex flex-wrap items-center gap-1.5 rounded border px-2.5 py-2"
                              style={{
                                borderColor: "var(--border)",
                                backgroundColor: "var(--bg-surface)",
                              }}
                            >
                              <label className="inline-flex items-center gap-1.5 font-semibold">
                                <input
                                  type="checkbox"
                                  checked={job.pushWeapon}
                                  onChange={(e) =>
                                    updateJob(job.jobId, { pushWeapon: e.target.checked })
                                  }
                                />
                                <span>{isMage ? "武器魔攻%" : "武器物攻"}</span>
                              </label>
                              <select
                                aria-label={`${cfg.labelZh}武器比較運算子`}
                                disabled={!job.pushWeapon}
                                value={job.weaponOp}
                                onChange={(e) => {
                                  const nextOp = e.target.value as SpotlightStatOp;
                                  updateJob(job.jobId, {
                                    weaponOp: nextOp,
                                    weaponThreshold:
                                      nextOp === "lt" && job.weaponThreshold < 2
                                        ? 2
                                        : job.weaponThreshold,
                                  });
                                }}
                                className="rounded border px-1.5 py-0.5 text-xs font-semibold"
                                style={{
                                  borderColor: "var(--border)",
                                  backgroundColor: "var(--bg-canvas)",
                                }}
                              >
                                {SPOTLIGHT_STAT_OP_ORDER.map((op) => (
                                  <option key={op} value={op}>
                                    {SPOTLIGHT_STAT_OP_SYMBOLS[op]}
                                  </option>
                                ))}
                              </select>
                              <input
                                type="number"
                                disabled={!job.pushWeapon}
                                min={job.weaponOp === "lt" ? 2 : 1}
                                max={maxSpotlightThreshold(job.jobId, "weapon")}
                                aria-label={`${cfg.labelZh}武器門檻`}
                                value={job.weaponThreshold}
                                onChange={(e) =>
                                  updateJob(job.jobId, {
                                    weaponThreshold: Math.max(
                                      1,
                                      Math.trunc(Number(e.target.value) || 1),
                                    ),
                                  })
                                }
                                className="tabular-nums w-14 rounded border px-1.5 py-0.5 text-center font-semibold"
                                style={{
                                  borderColor: "var(--border)",
                                  backgroundColor: "var(--bg-canvas)",
                                }}
                              />
                              <span style={{ color: "var(--text-secondary)" }}>
                                {isMage ? "%" : "物攻"}
                              </span>
                              <input
                                type="number"
                                disabled={!job.pushWeapon}
                                min={0}
                                placeholder="最高單價(選填)"
                                aria-label={`${cfg.labelZh}武器最高單價`}
                                value={job.weaponMaxPriceInput}
                                onChange={(e) =>
                                  updateJob(job.jobId, { weaponMaxPriceInput: e.target.value })
                                }
                                className="tabular-nums min-w-[100px] flex-1 rounded border px-2 py-0.5 text-xs"
                                style={{
                                  borderColor: "var(--border)",
                                  backgroundColor: "var(--bg-canvas)",
                                }}
                              />
                            </div>

                            <div
                              className="flex flex-wrap items-center gap-1.5 rounded border px-2.5 py-2"
                              style={{
                                borderColor: "var(--border)",
                                backgroundColor: "var(--bg-surface)",
                              }}
                            >
                              <label className="inline-flex items-center gap-1.5 font-semibold">
                                <input
                                  type="checkbox"
                                  checked={job.pushArmour}
                                  onChange={(e) =>
                                    updateJob(job.jobId, { pushArmour: e.target.checked })
                                  }
                                />
                                <span>防具飾品主屬%</span>
                              </label>
                              <select
                                aria-label={`${cfg.labelZh}防具比較運算子`}
                                disabled={!job.pushArmour}
                                value={job.armourOp}
                                onChange={(e) => {
                                  const nextOp = e.target.value as SpotlightStatOp;
                                  updateJob(job.jobId, {
                                    armourOp: nextOp,
                                    armourThreshold:
                                      nextOp === "lt" && job.armourThreshold < 2
                                        ? 2
                                        : job.armourThreshold,
                                  });
                                }}
                                className="rounded border px-1.5 py-0.5 text-xs font-semibold"
                                style={{
                                  borderColor: "var(--border)",
                                  backgroundColor: "var(--bg-canvas)",
                                }}
                              >
                                {SPOTLIGHT_STAT_OP_ORDER.map((op) => (
                                  <option key={op} value={op}>
                                    {SPOTLIGHT_STAT_OP_SYMBOLS[op]}
                                  </option>
                                ))}
                              </select>
                              <input
                                type="number"
                                disabled={!job.pushArmour}
                                min={job.armourOp === "lt" ? 2 : 1}
                                max={maxSpotlightThreshold(job.jobId, "armour_accessory")}
                                aria-label={`${cfg.labelZh}防具門檻`}
                                value={job.armourThreshold}
                                onChange={(e) =>
                                  updateJob(job.jobId, {
                                    armourThreshold: Math.max(
                                      1,
                                      Math.trunc(Number(e.target.value) || 1),
                                    ),
                                  })
                                }
                                className="tabular-nums w-14 rounded border px-1.5 py-0.5 text-center font-semibold"
                                style={{
                                  borderColor: "var(--border)",
                                  backgroundColor: "var(--bg-canvas)",
                                }}
                              />
                              <span style={{ color: "var(--text-secondary)" }}>%</span>
                              <input
                                type="number"
                                disabled={!job.pushArmour}
                                min={0}
                                placeholder="最高單價(選填)"
                                aria-label={`${cfg.labelZh}防具最高單價`}
                                value={job.armourMaxPriceInput}
                                onChange={(e) =>
                                  updateJob(job.jobId, { armourMaxPriceInput: e.target.value })
                                }
                                className="tabular-nums min-w-[100px] flex-1 rounded border px-2 py-0.5 text-xs"
                                style={{
                                  borderColor: "var(--border)",
                                  backgroundColor: "var(--bg-canvas)",
                                }}
                              />
                            </div>
                          </div>
                        </section>
                      );
                    })}
                  </div>
                </>
              )}
            </div>

            <div
              className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-4 py-3"
              style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
            >
              <span
                role="status"
                className="text-xs font-medium"
                style={{
                  color:
                    pushStatusMsg?.kind === "error"
                      ? "var(--negative)"
                      : pushStatusMsg?.kind === "ok"
                        ? "var(--positive-ink)"
                        : "var(--text-secondary)",
                }}
              >
                {pushStatusMsg?.text ?? "請先儲存設定，再點各職業的「發送測試」確認頻道收訊。"}
              </span>
              <button
                type="submit"
                disabled={savingPush || loadingPush}
                className="rounded px-4 py-1.5 text-xs font-semibold disabled:opacity-50"
                style={{
                  backgroundColor: "var(--accent-cta)",
                  color: "var(--accent-ink)",
                }}
              >
                {savingPush ? "儲存中..." : "儲存推送規則"}
              </button>
            </div>
          </form>
        )}

        {/* Tab 2: Performance & Structured Logs */}
        {activeTab === "metrics" && (
          <div
            id="admin-panel-metrics"
            role="tabpanel"
            aria-labelledby="admin-tab-metrics"
            className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="篩選日誌等級"
                  value={logLevelFilter}
                  onChange={(e) => {
                    const next = e.target.value;
                    setLogLevelFilter(next);
                    void loadMetrics(next, logEventFilter);
                  }}
                  className="rounded border px-2 py-1 text-xs"
                  style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
                >
                  <option value="">全部等級</option>
                  <option value="info">INFO</option>
                  <option value="warn">WARN</option>
                  <option value="error">ERROR</option>
                </select>
                <select
                  aria-label="篩選事件類型"
                  value={logEventFilter}
                  onChange={(e) => {
                    const next = e.target.value;
                    setLogEventFilter(next);
                    void loadMetrics(logLevelFilter, next);
                  }}
                  className="rounded border px-2 py-1 text-xs"
                  style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
                >
                  <option value="">全部事件</option>
                  <option value="api_proxy">API 代理回源 (api_proxy)</option>
                  <option value="api_spotlight">Spotlight 掃描</option>
                  <option value="api_benchmarks">30日均價查詢</option>
                  <option value="cron_sync">5分鐘 Cron 排程</option>
                  <option value="cron_sync_fatal">Cron 嚴重錯誤</option>
                </select>
              </div>
              <button
                type="button"
                disabled={loadingMetrics}
                onClick={() => void loadMetrics()}
                className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-xs font-medium hover:bg-[var(--bg-subtle)]"
                style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
              >
                <RefreshCw size={12} className={loadingMetrics ? "animate-spin" : ""} aria-hidden="true" />
                <span>重新整理</span>
              </button>
            </div>

            {metricsError && (
              <div
                role="status"
                className="rounded border px-3 py-2 font-medium"
                style={{
                  borderColor: "var(--negative)",
                  color: "var(--negative)",
                  backgroundColor: "var(--negative-soft)",
                }}
              >
                {metricsError}
              </div>
            )}

            {summary && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                {[
                  { label: "24h 總事件", value: String(summary.total_events) },
                  { label: "API 平均耗時", value: `${summary.avg_ms} ms` },
                  { label: "API P95 延遲", value: `${summary.p95_ms} ms` },
                  { label: "錯誤數 (4xx/5xx)", value: String(summary.error_count), bad: summary.error_count > 0 },
                  { label: "429 限流次數", value: String(summary.rate_limit_count), bad: summary.rate_limit_count > 0 },
                  { label: "Cron 排程次數", value: String(summary.cron_runs) },
                ].map((card) => (
                  <div
                    key={card.label}
                    className="rounded-lg border p-2.5"
                    style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
                  >
                    <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      {card.label}
                    </p>
                    <p
                      className="tabular-nums mt-1 text-base font-bold"
                      style={{ color: card.bad ? "var(--negative)" : "var(--text-primary)" }}
                    >
                      {card.value}
                    </p>
                  </div>
                ))}
              </div>
            )}

            {metrics && metrics.byRoute.length > 0 && (
              <section
                className="overflow-x-auto rounded-lg border"
                style={{ borderColor: "var(--border)" }}
              >
                <table className="w-full text-left text-xs">
                  <thead style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-secondary)" }}>
                    <tr>
                      <th className="px-3 py-2 font-semibold">API 路由</th>
                      <th className="px-3 py-2 text-right font-semibold">次數</th>
                      <th className="px-3 py-2 text-right font-semibold">平均耗時</th>
                      <th className="px-3 py-2 text-right font-semibold">最大耗時</th>
                      <th className="px-3 py-2 text-right font-semibold">錯誤數</th>
                    </tr>
                  </thead>
                  <tbody>
                    {metrics.byRoute.map((r) => (
                      <tr
                        key={r.route}
                        className="border-t tabular-nums"
                        style={{ borderColor: "var(--border)" }}
                      >
                        <td className="px-3 py-1.5 font-mono font-medium">{r.route}</td>
                        <td className="px-3 py-1.5 text-right">{r.count}</td>
                        <td className="px-3 py-1.5 text-right">{r.avg_ms} ms</td>
                        <td className="px-3 py-1.5 text-right">{r.max_ms} ms</td>
                        <td
                          className="px-3 py-1.5 text-right font-semibold"
                          style={{ color: r.errors > 0 ? "var(--negative)" : "var(--text-secondary)" }}
                        >
                          {r.errors}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            )}

            <section
              className="overflow-x-auto rounded-lg border"
              style={{ borderColor: "var(--border)" }}
            >
              <div
                className="border-b px-3 py-2 font-semibold"
                style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-subtle)" }}
              >
                最近 100 筆系統與 API 日誌（自動保留 7 天；快速邊緣快取命中不寫入以節省額度）
              </div>
              {!metrics || metrics.logs.length === 0 ? (
                <p className="p-4 text-center" style={{ color: "var(--text-secondary)" }}>
                  尚無符合條件的日誌紀錄。
                </p>
              ) : (
                <table className="w-full text-left text-[11px]">
                  <thead style={{ color: "var(--text-secondary)" }}>
                    <tr className="border-b" style={{ borderColor: "var(--border)" }}>
                      <th className="px-2.5 py-1.5">時間</th>
                      <th className="px-2.5 py-1.5">等級</th>
                      <th className="px-2.5 py-1.5">來源 / 路由</th>
                      <th className="px-2.5 py-1.5">狀態</th>
                      <th className="px-2.5 py-1.5 text-right">耗時</th>
                      <th className="px-2.5 py-1.5">摘要</th>
                    </tr>
                  </thead>
                  <tbody>
                    {metrics.logs.map((log) => (
                      <tr
                        key={log.id}
                        className="border-t align-top"
                        style={{ borderColor: "var(--border)" }}
                      >
                        <td className="whitespace-nowrap px-2.5 py-1.5 tabular-nums" style={{ color: "var(--text-secondary)" }}>
                          {formatRelativeTime(log.ts)}
                        </td>
                        <td className="px-2.5 py-1.5">
                          <span
                            className="rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase"
                            style={{
                              backgroundColor:
                                log.level === "error"
                                  ? "var(--negative-soft)"
                                  : log.level === "warn"
                                    ? "var(--accent-soft)"
                                    : "var(--bg-subtle)",
                              color:
                                log.level === "error"
                                  ? "var(--negative)"
                                  : log.level === "warn"
                                    ? "var(--accent-text)"
                                    : "var(--text-secondary)",
                            }}
                          >
                            {log.level}
                          </span>
                        </td>
                        <td className="px-2.5 py-1.5 font-mono">
                          {log.route || log.event}
                          {log.cache ? ` [${log.cache}]` : ""}
                        </td>
                        <td className="px-2.5 py-1.5 tabular-nums font-mono">
                          {log.status ?? "-"}
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-1.5 text-right tabular-nums">
                          {log.ms != null ? `${log.ms} ms` : "-"}
                        </td>
                        <td className="max-w-[240px] truncate px-2.5 py-1.5 font-mono" style={{ color: "var(--text-secondary)" }}>
                          {log.detail ? JSON.stringify(log.detail) : log.event}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          </div>
        )}
      </div>
    </dialog>
  );
}
