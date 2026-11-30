import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, Send, X } from "lucide-react";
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
  fetchDiscordPushAdminState,
  saveDiscordPushAdminState,
  testDiscordPushJob,
} from "../lib/api.ts";
import { formatRelativeTime } from "../lib/format.ts";

interface DiscordPushSettingsDialogProps {
  open: boolean;
  onClose: () => void;
  onAuthError: (err: unknown) => boolean;
}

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

export function DiscordPushSettingsDialog({
  open,
  onClose,
  onAuthError,
}: DiscordPushSettingsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const wasOpenRef = useRef(false);

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingJob, setTestingJob] = useState<SpotlightJobId | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const [enabled, setEnabled] = useState(false);
  const [hasDefaultWebhook, setHasDefaultWebhook] = useState(false);
  const [defaultWebhookPreview, setDefaultWebhookPreview] = useState<string | null>(null);
  const [defaultWebhookInput, setDefaultWebhookInput] = useState("");
  const [clearDefaultWebhook, setClearDefaultWebhook] = useState(false);
  const [cooldownHours, setCooldownHours] = useState("6");
  const [topN, setTopN] = useState("3");
  const [jobs, setJobs] = useState<JobDraft[]>([]);

  const applyState = useCallback((state: DiscordPushAdminState) => {
    setEnabled(state.config.enabled);
    setHasDefaultWebhook(state.config.hasDefaultWebhook);
    setDefaultWebhookPreview(state.config.defaultWebhookPreview);
    setDefaultWebhookInput("");
    setClearDefaultWebhook(false);
    setCooldownHours(String(Math.max(1, Math.round(state.config.cooldownMinutes / 60))));
    setTopN(String(state.config.topN));
    setJobs(toJobDrafts(state.jobs));
  }, []);

  const loadState = useCallback(async () => {
    setLoading(true);
    setStatusMsg(null);
    try {
      const state = await fetchDiscordPushAdminState();
      applyState(state);
    } catch (err) {
      if (onAuthError(err)) {
        onClose();
        return;
      }
      setStatusMsg({
        kind: "error",
        text: err instanceof Error ? err.message : "無法載入 Discord 推送設定。",
      });
    } finally {
      setLoading(false);
    }
  }, [applyState, onAuthError, onClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!wasOpenRef.current) {
        void loadState();
      }
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
    wasOpenRef.current = open;
  }, [open, loadState]);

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

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setStatusMsg(null);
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
      applyState(next);
      setStatusMsg({ kind: "ok", text: "已儲存 Discord 自動推送規則！Cron 排程將於下次輪詢生效。" });
    } catch (err) {
      if (onAuthError(err)) {
        onClose();
        return;
      }
      setStatusMsg({
        kind: "error",
        text: err instanceof Error ? err.message : "儲存失敗。",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (jobId: SpotlightJobId) => {
    if (testingJob) return;
    setTestingJob(jobId);
    setStatusMsg(null);
    try {
      const res = await testDiscordPushJob(jobId);
      setStatusMsg({
        kind: "ok",
        text: `已成功發送「${SPOTLIGHT_JOBS[jobId].labelZh}」測試通知（${res.via === "job_webhook" ? "職業獨立 Webhook" : "預設父頻道 Webhook"}）！`,
      });
      updateJob(jobId, { lastError: null, lastTestSentAt: res.sentAt });
    } catch (err) {
      if (onAuthError(err)) {
        onClose();
        return;
      }
      setStatusMsg({
        kind: "error",
        text: err instanceof Error ? err.message : "測試發送失敗。",
      });
    } finally {
      setTestingJob(null);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="dc-push-dialog-title"
      onClose={() => {
        if (openRef.current) onClose();
      }}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <form
        onSubmit={(e) => void handleSave(e)}
        className="flex h-[min(88dvh,760px)] w-[min(95vw,48rem)] flex-col overflow-hidden"
      >
        <div
          className="flex shrink-0 items-center justify-between border-b px-4 py-3"
          style={{ borderColor: "var(--border)" }}
        >
          <div className="flex items-center gap-2">
            <Bell size={16} aria-hidden="true" style={{ color: "var(--accent-text)" }} />
            <h1 id="dc-push-dialog-title" className="text-base font-bold">
              Discord 職業重點裝備自動推送設定
            </h1>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉 Discord 推送設定視窗"
            className="rounded p-1 hover:bg-[var(--bg-subtle)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-xs">
          {loading ? (
            <p className="py-8 text-center" style={{ color: "var(--text-secondary)" }}>
              正在讀取推送規則...
            </p>
          ) : (
            <>
              {/* Global Settings Card */}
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
                    <label htmlFor="dc-default-webhook" className="font-semibold">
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
                      已加密儲存：{defaultWebhookPreview}（留空代表沿用）
                    </p>
                  )}
                  <input
                    id="dc-default-webhook"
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

              {/* Per-Job Rules */}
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
                          <span className="text-[11px] font-normal" style={{ color: "var(--text-secondary)" }}>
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
                            <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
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
                            disabled={testingJob !== null || saving}
                            onClick={() => void handleTest(job.jobId)}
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

                      {/* Target Routing: Thread ID + Optional Per-Job Webhook */}
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <label className="space-y-1">
                          <span className="block text-[11px] font-medium" style={{ color: "var(--text-secondary)" }}>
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
                          <span className="flex items-center justify-between text-[11px] font-medium" style={{ color: "var(--text-secondary)" }}>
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

                      {/* Weapon & Armour Conditions */}
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {/* Weapon Row */}
                        <div
                          className="flex flex-wrap items-center gap-1.5 rounded border px-2.5 py-2"
                          style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
                        >
                          <label className="inline-flex items-center gap-1.5 font-semibold">
                            <input
                              type="checkbox"
                              checked={job.pushWeapon}
                              onChange={(e) => updateJob(job.jobId, { pushWeapon: e.target.checked })}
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
                            style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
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
                                weaponThreshold: Math.max(1, Math.trunc(Number(e.target.value) || 1)),
                              })
                            }
                            className="tabular-nums w-14 rounded border px-1.5 py-0.5 text-center font-semibold"
                            style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
                          />
                          <span style={{ color: "var(--text-secondary)" }}>{isMage ? "%" : "物攻"}</span>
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
                            style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
                          />
                        </div>

                        {/* Armour Row */}
                        <div
                          className="flex flex-wrap items-center gap-1.5 rounded border px-2.5 py-2"
                          style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
                        >
                          <label className="inline-flex items-center gap-1.5 font-semibold">
                            <input
                              type="checkbox"
                              checked={job.pushArmour}
                              onChange={(e) => updateJob(job.jobId, { pushArmour: e.target.checked })}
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
                            style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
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
                                armourThreshold: Math.max(1, Math.trunc(Number(e.target.value) || 1)),
                              })
                            }
                            className="tabular-nums w-14 rounded border px-1.5 py-0.5 text-center font-semibold"
                            style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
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
                            style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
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
                statusMsg?.kind === "error"
                  ? "var(--negative)"
                  : statusMsg?.kind === "ok"
                    ? "var(--positive-ink)"
                    : "var(--text-secondary)",
            }}
          >
            {statusMsg?.text ?? "請先儲存設定，再點各職業的「發送測試」確認頻道收訊。"}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded border px-3 py-1.5 text-xs font-medium"
              style={{ borderColor: "var(--border)" }}
            >
              關閉
            </button>
            <button
              type="submit"
              disabled={saving || loading}
              className="rounded px-4 py-1.5 text-xs font-semibold disabled:opacity-50"
              style={{
                backgroundColor: "var(--accent-cta)",
                color: "var(--accent-ink)",
              }}
            >
              {saving ? "儲存中..." : "儲存推送規則"}
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
}
