import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  ArrowLeft,
  Bell,
  History,
  Lock,
  LogOut,
  RefreshCw,
  Send,
  ShieldCheck,
} from "lucide-react";
import type { DiscordJobRuleDto, DiscordPushAdminState } from "../../shared/discordPush.ts";
import {
  SPOTLIGHT_JOBS,
  SPOTLIGHT_STAT_OP_ORDER,
  SPOTLIGHT_STAT_OP_SYMBOLS,
  maxSpotlightThreshold,
  type SpotlightJobId,
  type SpotlightStatOp,
} from "../../shared/spotlight.ts";
import { MetricsCharts } from "../components/MetricsCharts.tsx";
import { useAdminAuth } from "../hooks/useAdminAuth.ts";
import {
  fetchAdminMetrics,
  fetchDiscordPushAdminState,
  saveDiscordPushAdminState,
  testDiscordPushJob,
  type AdminMetricsResponse,
  type ApiLogEntry,
} from "../lib/api.ts";
import { formatMesoCompact, formatRelativeTime } from "../lib/format.ts";

interface AdminPageProps {
  onBackToMarket: () => void;
}

type AdminTab = "discord" | "pushLogs" | "metrics";

interface PushLogDisplay {
  kindLabel: string;
  targetLabel: string;
  statusLabel: string;
  statusTone: "ok" | "neutral" | "warn" | "error";
  summaryText: string;
  pushedCount: number;
}

const PUSH_REASON_LABELS: Record<string, { label: string; tone: "ok" | "neutral" | "warn" | "error" }> = {
  pushed: { label: "已推播", tone: "ok" },
  baseline_seeded: { label: "首次建檔並推播", tone: "ok" },
  all_deduped_or_filtered: { label: "無新貨（已去重略過）", tone: "neutral" },
  no_matching_variants: { label: "無達標裝備", tone: "neutral" },
  global_disabled: { label: "總開關未啟用", tone: "neutral" },
  no_eligible_job: { label: "無啟用職業", tone: "neutral" },
  scan_skipped: { label: "掃描略過", tone: "warn" },
  watchlist_rate_limited: { label: "上游限流", tone: "warn" },
  budget_exhausted: { label: "子請求額度不足", tone: "warn" },
  discord_error: { label: "Discord 發送失敗", tone: "error" },
  invalid_webhook: { label: "Webhook 無效", tone: "error" },
  config_read_error: { label: "設定讀取失敗", tone: "error" },
  rules_read_error: { label: "規則讀取失敗", tone: "error" },
  history_read_error: { label: "去重紀錄讀取失敗", tone: "error" },
  history_claim_error: { label: "推播佔位寫入失敗", tone: "error" },
};

function formatPushTarget(jobId?: string, slot?: string): string {
  if (!jobId) return "-";
  const jobLabel = jobId in SPOTLIGHT_JOBS ? SPOTLIGHT_JOBS[jobId as SpotlightJobId].labelZh : jobId;
  if (!slot) return jobLabel;
  return `${jobLabel}・${slot === "weapon" ? "武器" : "防具／飾品"}`;
}

function formatPushLogRow(log: ApiLogEntry): PushLogDisplay {
  const detail = (log.detail ?? {}) as Record<string, unknown>;

  if (log.event === "discord_push_test") {
    const jobId = typeof detail.jobId === "string" ? detail.jobId : undefined;
    const ok = (log.status ?? 500) < 400;
    const reason = typeof detail.reason === "string" ? detail.reason : "";
    const mode = detail.mode === "summary" ? "summary" : "alert";
    return {
      kindLabel: mode === "summary" ? "手動測試 (TOP 5)" : "手動測試",
      targetLabel: formatPushTarget(jobId),
      statusLabel: ok ? "測試成功" : "測試失敗",
      statusTone: ok ? "ok" : "error",
      summaryText: ok
        ? mode === "summary"
          ? "已發送 5 合 1 定時 TOP 5 排行榜看板預覽圖"
          : "已發送含楓之谷浮動框預覽圖的測試通知"
        : reason || `HTTP ${log.status ?? "-"}`,
      pushedCount: 0,
    };
  }

  if (log.event === "cron_summary") {
    const sd = (detail.summaryDispatch ?? {}) as {
      slotKey?: string;
      jobsSent?: number;
      jobsFailed?: number;
      skipped?: string;
    };
    const sent = typeof sd.jobsSent === "number" ? sd.jobsSent : 0;
    const failed = typeof sd.jobsFailed === "number" ? sd.jobsFailed : 0;
    return {
      kindLabel: "定時 TOP 5",
      targetLabel: sd.slotKey ? `${sd.slotKey} TST` : "定時看板",
      statusLabel: sd.skipped
        ? `略過（${sd.skipped}）`
        : failed > 0
          ? `成功 ${sent} / 失敗 ${failed}`
          : `已發送 ${sent} 職業`,
      statusTone: sd.skipped ? "neutral" : failed > 0 ? "warn" : "ok",
      summaryText: sd.skipped
        ? `定時排行榜未發送：${sd.skipped}`
        : `完成 ${sd.slotKey ?? ""} 定時 TOP 5 最低價看板發送（${sent} 個職業頻道）`,
      pushedCount: sent,
    };
  }

  if (log.event === "cron_sync_fatal") {
    return {
      kindLabel: "排程錯誤",
      targetLabel: "-",
      statusLabel: "嚴重錯誤",
      statusTone: "error",
      summaryText: typeof detail.error === "string" ? detail.error : "排程執行失敗",
      pushedCount: 0,
    };
  }

  const dp = (detail.discordPush ?? null) as {
    reason?: string;
    jobId?: string;
    slot?: string;
    candidates?: number;
    error?: string;
    pushedItems?: Array<{ name: string; price: number; reason: string }>;
  } | null;
  const spotlight = (detail.spotlight ?? null) as {
    scopeKey?: string;
    matches?: number;
    skipped?: string;
  } | null;

  const reason = dp?.reason ?? (spotlight?.skipped ? "scan_skipped" : "unknown");
  const meta = PUSH_REASON_LABELS[reason] ?? { label: reason, tone: "neutral" as const };
  const pushedCount =
    typeof detail.spotlightDealsPushed === "number" ? detail.spotlightDealsPushed : 0;

  let summaryText = "";
  if (
    (reason === "pushed" || reason === "baseline_seeded") &&
    Array.isArray(dp?.pushedItems) &&
    dp.pushedItems.length > 0
  ) {
    summaryText = dp.pushedItems
      .map((item) => `${item.reason === "price_drop" ? "📉 " : ""}${item.name} (${formatMesoCompact(item.price)})`)
      .join("、");
  } else if (dp?.error) {
    summaryText = `錯誤：${dp.error}`;
  } else if (spotlight?.scopeKey) {
    summaryText = `掃描 ${spotlight.scopeKey}（符合 ${spotlight.matches ?? 0} 件）`;
  } else {
    summaryText = typeof detail.skippedReason === "string" ? detail.skippedReason : "-";
  }

  return {
    kindLabel: "自動排程",
    targetLabel: formatPushTarget(dp?.jobId, dp?.slot),
    statusLabel:
      reason === "pushed"
        ? `已推播 ${pushedCount} 件`
        : reason === "baseline_seeded"
          ? `首次建檔＋推播 ${pushedCount} 件`
          : meta.label,
    statusTone: meta.tone,
    summaryText,
    pushedCount,
  };
}

interface JobDraft extends DiscordJobRuleDto {
  webhookUrlInput: string;
  clearWebhook: boolean;
  weaponMaxPriceInput: string;
  armourMaxPriceInput: string;
}

const ERROR_LABELS: Record<string, string> = {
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

export function AdminPage({ onBackToMarket }: AdminPageProps) {
  const admin = useAdminAuth();
  const { markLoggedOut } = admin;
  const [activeTab, setActiveTab] = useState<AdminTab>("discord");

  // Inline Login Form State (when visiting /admin unauthenticated)
  const [loginUser, setLoginUser] = useState("");
  const [loginPass, setLoginPass] = useState("");
  const [rememberMe, setRememberMe] = useState(true);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  // Tab 1: Discord Push State
  const [loadingPush, setLoadingPush] = useState(false);
  const [savingPush, setSavingPush] = useState(false);
  const [testingTarget, setTestingTarget] = useState<string | null>(null);
  const [pushStatusMsg, setPushStatusMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(
    null,
  );
  const [enabled, setEnabled] = useState(false);
  const [topN, setTopN] = useState("3");
  const [pushOnPriceDrop, setPushOnPriceDrop] = useState(false);
  const [minDropPct, setMinDropPct] = useState("5");
  const [summaryEnabled, setSummaryEnabled] = useState(false);
  const [summaryHoursTw, setSummaryHoursTw] = useState<number[]>([12, 21]);
  const [summaryReplacePrevious, setSummaryReplacePrevious] = useState(false);
  const [summaryTopN, setSummaryTopN] = useState<5 | 10>(10);
  const [jobs, setJobs] = useState<JobDraft[]>([]);

  // Tab 2: Metrics & Logs State
  const [metrics, setMetrics] = useState<AdminMetricsResponse | null>(null);
  const [loadingMetrics, setLoadingMetrics] = useState(false);
  const [metricsError, setMetricsError] = useState<string | null>(null);
  const [logLevelFilter, setLogLevelFilter] = useState("");
  const [logEventFilter, setLogEventFilter] = useState("");

  const applyPushState = useCallback((state: DiscordPushAdminState) => {
    setEnabled(state.config.enabled);
    setTopN(String(state.config.topN));
    setPushOnPriceDrop(Boolean(state.config.pushOnPriceDrop));
    setMinDropPct(String(state.config.minDropPct ?? 5));
    setSummaryEnabled(Boolean(state.config.summaryEnabled));
    setSummaryHoursTw(
      Array.isArray(state.config.summaryHoursTw) ? state.config.summaryHoursTw : [12, 21],
    );
    setSummaryReplacePrevious(Boolean(state.config.summaryReplacePrevious));
    setSummaryTopN(state.config.summaryTopN === 5 ? 5 : 10);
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
        markLoggedOut();
        return;
      }
      setPushStatusMsg({
        kind: "error",
        text: err instanceof Error ? err.message : "無法載入 Discord 推送設定。",
      });
    } finally {
      setLoadingPush(false);
    }
  }, [markLoggedOut, applyPushState]);

  const loadMetrics = useCallback(
    async (level = "", event = "") => {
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
          markLoggedOut();
          return;
        }
        setMetricsError(err instanceof Error ? err.message : "無法載入效能與日誌資料。");
      } finally {
        setLoadingMetrics(false);
      }
    },
    [markLoggedOut],
  );

  useEffect(() => {
    if (admin.status.authenticated) {
      void loadPushState();
      void loadMetrics("", "");
    }
  }, [admin.status.authenticated, loadPushState, loadMetrics]);

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loginUser.trim() || !loginPass || loginBusy) return;
    setLoginBusy(true);
    setLoginError(null);
    try {
      await admin.login(loginUser.trim(), loginPass, rememberMe);
      setLoginPass("");
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : "登入失敗，請檢查帳號密碼。");
    } finally {
      setLoginBusy(false);
    }
  };

  const updateJob = (jobId: SpotlightJobId, patch: Partial<JobDraft>) => {
    setJobs((prev) => prev.map((j) => (j.jobId === jobId ? { ...j, ...patch } : j)));
  };

  const toggleSummaryHour = (hour: number) => {
    setSummaryHoursTw((prev) => {
      if (prev.includes(hour)) {
        return prev.filter((h) => h !== hour);
      }
      if (prev.length >= 6) return prev;
      return [...prev, hour].sort((a, b) => a - b);
    });
  };

  const handleSavePush = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingPush) return;
    setSavingPush(true);
    setPushStatusMsg(null);
    try {
      const parsedTopN = Math.max(1, Math.min(5, Math.trunc(Number(topN) || 3)));
      const parsedMinDrop = Math.max(1, Math.min(50, Math.trunc(Number(minDropPct) || 5)));
      const next = await saveDiscordPushAdminState({
        config: {
          enabled,
          cooldownMinutes: 360,
          topN: parsedTopN,
          pushOnPriceDrop,
          minDropPct: parsedMinDrop,
          summaryEnabled,
          summaryHoursTw,
          summaryReplacePrevious,
          summaryTopN,
        },
        jobs: jobs.map((j) => ({
          jobId: j.jobId,
          enabled: j.enabled,
          webhookUrl: j.webhookUrlInput.trim() || undefined,
          clearWebhook: j.clearWebhook || undefined,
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
      setPushStatusMsg({ kind: "ok", text: "已儲存 Discord 自動推送規則！現在可直接點擊各職業的測試按鈕確認頻道收訊。" });
    } catch (err) {
      if (isAuthFailure(err)) {
        admin.markLoggedOut();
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

  const handleTestTarget = async (targetId: SpotlightJobId, mode: "alert" | "summary" = "alert") => {
    if (testingTarget) return;
    setTestingTarget(`${targetId}:${mode}`);
    setPushStatusMsg(null);
    try {
      const res = await testDiscordPushJob(targetId, mode);
      const label = mode === "summary" ? "TOP 5 看板預覽" : "單件浮動框測試通知";
      setPushStatusMsg({
        kind: "ok",
        text: `已成功發送「${SPOTLIGHT_JOBS[targetId].labelZh}」${label}至專屬 Discord 頻道！`,
      });
      updateJob(targetId, { lastError: null, lastTestSentAt: res.sentAt });
    } catch (err) {
      if (isAuthFailure(err)) {
        admin.markLoggedOut();
        return;
      }
      setPushStatusMsg({
        kind: "error",
        text: err instanceof Error ? err.message : "測試發送失敗。",
      });
    } finally {
      setTestingTarget(null);
    }
  };

  return (
    <div className="min-h-screen" style={{ backgroundColor: "var(--bg-canvas)", color: "var(--text-primary)" }}>
      {/* Sticky Top Header */}
      <header
        className="sticky top-0 z-30 border-b"
        style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
      >
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2.5 px-4 py-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onBackToMarket}
              className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold hover:bg-[var(--bg-subtle)]"
              style={{ borderColor: "var(--border)", color: "var(--text-primary)" }}
            >
              <ArrowLeft size={14} aria-hidden="true" />
              <span>返回交易所</span>
            </button>
            <div className="flex items-center gap-2">
              <ShieldCheck size={18} aria-hidden="true" style={{ color: "var(--accent-text)" }} />
              <h1 className="text-base font-bold">PUMS 管理後台</h1>
              <span
                className="hidden rounded px-2 py-0.5 text-[11px] font-medium tabular-nums sm:inline"
                style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-secondary)" }}
              >
                v{__APP_VERSION__}
              </span>
            </div>
          </div>

          {admin.status.authenticated && (
            <div className="flex items-center gap-2 text-xs">
              <span
                className="rounded-md border px-2.5 py-1 font-semibold"
                style={{
                  borderColor: "var(--positive)",
                  backgroundColor: "var(--positive-soft)",
                  color: "var(--positive-ink)",
                }}
              >
                {admin.status.username}
              </span>
              <button
                type="button"
                onClick={() => void admin.logout()}
                className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 font-medium hover:bg-[var(--bg-subtle)]"
                style={{ borderColor: "var(--border)", color: "var(--text-secondary)" }}
              >
                <LogOut size={13} aria-hidden="true" />
                <span>登出</span>
              </button>
            </div>
          )}
        </div>

        {/* Tab Bar (when authenticated) */}
        {admin.status.authenticated && (
          <div className="border-t" style={{ borderColor: "var(--border)" }}>
            <div
              role="tablist"
              aria-label="管理後台功能分頁"
              className="mx-auto flex max-w-6xl gap-5 overflow-x-auto whitespace-nowrap px-4"
            >
              <button
                id="admin-page-tab-discord"
                type="button"
                role="tab"
                aria-selected={activeTab === "discord"}
                aria-controls="admin-page-panel-discord"
                tabIndex={activeTab === "discord" ? 0 : -1}
                onClick={() => setActiveTab("discord")}
                className="inline-flex items-center gap-1.5 py-2.5 text-xs font-semibold"
                style={{
                  color: activeTab === "discord" ? "var(--accent-text)" : "var(--text-secondary)",
                }}
              >
                <Bell size={14} aria-hidden="true" />
                <span>Discord 自動推送設定</span>
              </button>
              <button
                id="admin-page-tab-push-logs"
                type="button"
                role="tab"
                aria-selected={activeTab === "pushLogs"}
                aria-controls="admin-page-panel-push-logs"
                tabIndex={activeTab === "pushLogs" ? 0 : -1}
                onClick={() => {
                  setActiveTab("pushLogs");
                  if (!metrics && !loadingMetrics) void loadMetrics();
                }}
                className="inline-flex items-center gap-1.5 py-2.5 text-xs font-semibold"
                style={{
                  color: activeTab === "pushLogs" ? "var(--accent-text)" : "var(--text-secondary)",
                }}
              >
                <History size={14} aria-hidden="true" />
                <span>推播紀錄</span>
              </button>
              <button
                id="admin-page-tab-metrics"
                type="button"
                role="tab"
                aria-selected={activeTab === "metrics"}
                aria-controls="admin-page-panel-metrics"
                tabIndex={activeTab === "metrics" ? 0 : -1}
                onClick={() => {
                  setActiveTab("metrics");
                  if (!metrics && !loadingMetrics) void loadMetrics();
                }}
                className="inline-flex items-center gap-1.5 py-2.5 text-xs font-semibold"
                style={{
                  color: activeTab === "metrics" ? "var(--accent-text)" : "var(--text-secondary)",
                }}
              >
                <Activity size={14} aria-hidden="true" />
                <span>效能圖表與系統日誌（24h）</span>
              </button>
            </div>
          </div>
        )}
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6">
        {admin.loading ? (
          <p className="py-16 text-center text-xs" style={{ color: "var(--text-secondary)" }}>
            正在檢查管理員登入狀態...
          </p>
        ) : !admin.status.authenticated ? (
          /* Standalone Admin Login Card */
          <div className="mx-auto mt-8 max-w-md rounded-xl border p-6" style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}>
            <div className="mb-4 flex items-center gap-2">
              <Lock size={18} aria-hidden="true" style={{ color: "var(--accent-text)" }} />
              <h2 className="text-base font-bold">管理員登入</h2>
            </div>
            <form onSubmit={(e) => void handleLoginSubmit(e)} className="space-y-3 text-xs">
              <label className="block space-y-1">
                <span className="font-semibold">帳號</span>
                <input
                  type="text"
                  required
                  autoComplete="username"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={loginUser}
                  onChange={(e) => setLoginUser(e.target.value)}
                  className="w-full rounded-lg border px-3 py-2 text-xs"
                  style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
                />
              </label>
              <label className="block space-y-1">
                <span className="font-semibold">密碼</span>
                <input
                  type="password"
                  required
                  autoComplete="current-password"
                  value={loginPass}
                  onChange={(e) => setLoginPass(e.target.value)}
                  className="w-full rounded-lg border px-3 py-2 text-xs"
                  style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
                />
              </label>
              <label className="flex cursor-pointer select-none items-center gap-2 pt-0.5">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                />
                <span className="font-medium">保持登入 7 天</span>
                <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  （未勾選則關閉瀏覽器後需重新登入）
                </span>
              </label>
              <div
                role="status"
                className={loginError ? "rounded border px-3 py-2 font-medium" : "visually-hidden"}
                style={{
                  borderColor: "var(--negative)",
                  color: "var(--negative)",
                  backgroundColor: "var(--negative-soft)",
                }}
              >
                {loginError ?? ""}
              </div>
              <button
                type="submit"
                disabled={loginBusy || !loginUser.trim() || !loginPass}
                className="w-full rounded-lg py-2 text-xs font-semibold disabled:opacity-50"
                style={{ backgroundColor: "var(--accent-cta)", color: "var(--accent-ink)" }}
              >
                {loginBusy ? "登入驗證中..." : "登入管理後台"}
              </button>
            </form>
          </div>
        ) : activeTab === "discord" ? (
          /* Tab 1: Spacious Discord Push Settings */
          <form
            id="admin-page-panel-discord"
            role="tabpanel"
            aria-labelledby="admin-page-tab-discord"
            onSubmit={(e) => void handleSavePush(e)}
            className="space-y-5 pb-20 text-xs"
          >
            {loadingPush ? (
              <p className="py-12 text-center" style={{ color: "var(--text-secondary)" }}>
                正在讀取推送規則...
              </p>
            ) : (
              <>
                {/* Section A: Real-time New Deal Push Config */}
                <section
                  className="space-y-4 rounded-xl border p-5"
                  style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-bold">
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={(e) => setEnabled(e.target.checked)}
                      />
                      <span>啟用 Discord 即時新貨推播（每 2 分鐘全市場差異巡檢，絕不重複推播）</span>
                    </label>

                    <label className="inline-flex items-center gap-1.5">
                      <span style={{ color: "var(--text-secondary)" }}>每次最多推最便宜前</span>
                      <input
                        type="number"
                        min={1}
                        max={5}
                        value={topN}
                        onChange={(e) => setTopN(e.target.value)}
                        className="tabular-nums w-14 rounded border px-2 py-1 text-center font-semibold"
                        style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
                      />
                      <span style={{ color: "var(--text-secondary)" }}>筆</span>
                    </label>
                  </div>

                  <div
                    className="flex flex-wrap items-center gap-4 rounded-lg border px-3.5 py-2.5"
                    style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
                  >
                    <span className="font-semibold" style={{ color: "var(--text-secondary)" }}>
                      去重策略：
                    </span>
                    <label className="inline-flex cursor-pointer items-center gap-1.5">
                      <input
                        type="radio"
                        name="dedupeMode"
                        checked={!pushOnPriceDrop}
                        onChange={() => setPushOnPriceDrop(false)}
                      />
                      <span>嚴格只推新上架（推薦，同一變體絕不重複）</span>
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1.5">
                      <input
                        type="radio"
                        name="dedupeMode"
                        checked={pushOnPriceDrop}
                        onChange={() => setPushOnPriceDrop(true)}
                      />
                      <span>新上架 ＋ 降價達</span>
                      <input
                        type="number"
                        min={1}
                        max={50}
                        disabled={!pushOnPriceDrop}
                        value={minDropPct}
                        onChange={(e) => setMinDropPct(e.target.value)}
                        className="tabular-nums w-14 rounded border px-1.5 py-0.5 text-center font-semibold disabled:opacity-50"
                        style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
                      />
                      <span>% 時再次通知</span>
                    </label>
                  </div>
                </section>

                {/* Section B: Fixed-Time Top-5 Summary Config */}
                <section
                  className="space-y-3 rounded-xl border p-5"
                  style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-bold">
                      <input
                        type="checkbox"
                        checked={summaryEnabled}
                        onChange={(e) => setSummaryEnabled(e.target.checked)}
                      />
                      <span>
                        啟用定時最低價 TOP {summaryTopN} 排行榜（台灣時間 UTC+8 整點發送，TOP 10 自動拆為 #1–#5 與 #6–#10 兩張看板）
                      </span>
                    </label>

                    <div className="flex flex-wrap items-center gap-3">
                      <label className="inline-flex items-center gap-1.5">
                        <span style={{ color: "var(--text-secondary)" }}>筆數</span>
                        <select
                          disabled={!summaryEnabled}
                          value={summaryTopN}
                          onChange={(e) => setSummaryTopN(Number(e.target.value) === 5 ? 5 : 10)}
                          className="rounded border px-2 py-0.5 text-xs font-semibold disabled:opacity-40"
                          style={{
                            borderColor: "var(--border)",
                            backgroundColor: "var(--bg-canvas)",
                            color: "var(--text-primary)",
                          }}
                        >
                          <option value={10}>TOP 10（2 張 5 合 1）</option>
                          <option value={5}>TOP 5（1 張 5 合 1）</option>
                        </select>
                      </label>

                      <label className="inline-flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          disabled={!summaryEnabled}
                          checked={summaryReplacePrevious}
                          onChange={(e) => setSummaryReplacePrevious(e.target.checked)}
                        />
                        <span style={{ color: "var(--text-secondary)" }}>
                          發送新排行榜時自動收回上一則舊訊息
                        </span>
                      </label>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      <span>選擇每日發送整點（最多勾選 6 個時段，目前選取 {summaryHoursTw.length}/6）</span>
                      <span>
                        已選：{summaryHoursTw.length > 0 ? summaryHoursTw.map((h) => `${String(h).padStart(2, "0")}:00`).join("、") : "尚未選擇"}
                      </span>
                    </div>
                    <div className="grid grid-cols-6 gap-1.5 sm:grid-cols-12">
                      {Array.from({ length: 24 }, (_, hour) => {
                        const selected = summaryHoursTw.includes(hour);
                        return (
                          <button
                            key={hour}
                            type="button"
                            disabled={!summaryEnabled || (!selected && summaryHoursTw.length >= 6)}
                            onClick={() => toggleSummaryHour(hour)}
                            className="tabular-nums rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors disabled:opacity-40"
                            style={{
                              borderColor: selected ? "var(--accent)" : "var(--border)",
                              backgroundColor: selected ? "var(--accent-soft)" : "var(--bg-canvas)",
                              color: selected ? "var(--accent-text)" : "var(--text-secondary)",
                            }}
                          >
                            {String(hour).padStart(2, "0")}:00
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </section>

                {/* 5 Job Rule Cards */}
                <div className="space-y-3">
                  {jobs.map((job) => {
                    const cfg = SPOTLIGHT_JOBS[job.jobId];
                    const isMage = job.jobId === "magician";
                    return (
                      <section
                        key={job.jobId}
                        className="space-y-3 rounded-xl border p-4"
                        style={{
                          borderColor: job.enabled ? "var(--accent)" : "var(--border)",
                          backgroundColor: "var(--bg-surface)",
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
                              className="text-xs font-normal"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              （主屬：{cfg.stats.map((s) => s.statLabel).join(" / ")}）
                            </span>
                          </label>

                          <div className="flex flex-wrap items-center gap-2.5">
                            {job.lastError && (
                              <span
                                className="rounded px-2 py-0.5 text-[11px] font-semibold"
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
                              disabled={testingTarget !== null || savingPush}
                              onClick={() => void handleTestTarget(job.jobId, "alert")}
                              className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                              style={{
                                borderColor: "var(--accent)",
                                backgroundColor: "var(--accent-soft)",
                                color: "var(--accent-text)",
                              }}
                            >
                              <Send size={12} aria-hidden="true" />
                              <span>
                                {testingTarget === `${job.jobId}:alert` ? "發送中..." : "測試單件推播"}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={testingTarget !== null || savingPush}
                              onClick={() => void handleTestTarget(job.jobId, "summary")}
                              className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                              style={{
                                borderColor: "var(--border)",
                                backgroundColor: "var(--bg-canvas)",
                                color: "var(--text-primary)",
                              }}
                            >
                              <Send size={12} aria-hidden="true" />
                              <span>
                                {testingTarget === `${job.jobId}:summary` ? "發送中..." : "測試 TOP 5 看板"}
                              </span>
                            </button>
                          </div>
                        </div>

                        <label className="block space-y-1">
                          <span className="flex items-center justify-between text-[11px] font-medium" style={{ color: "var(--text-secondary)" }}>
                            <span>
                              {cfg.labelZh}專屬頻道 Webhook URL
                              {job.hasWebhook && !job.clearWebhook ? " · 已綁定" : ""}
                            </span>
                            {job.hasWebhook && !job.clearWebhook && (
                              <button
                                type="button"
                                onClick={() => updateJob(job.jobId, { clearWebhook: true })}
                                className="hover:underline"
                                style={{ color: "var(--negative)" }}
                              >
                                清除已存 Webhook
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
                                ? `${job.webhookPreview ?? "已綁定"}（留空沿用，或貼上新網址覆蓋）`
                                : "https://discord.com/api/webhooks/..."
                            }
                            value={job.webhookUrlInput}
                            onChange={(e) =>
                              updateJob(job.jobId, {
                                webhookUrlInput: e.target.value,
                                clearWebhook: false,
                              })
                            }
                            className="w-full rounded-lg border px-3 py-1.5 text-xs"
                            style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
                          />
                        </label>

                        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                          <div
                            className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2.5"
                            style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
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
                              className="rounded border px-2 py-1 text-xs font-semibold"
                              style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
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
                              className="tabular-nums w-16 rounded border px-2 py-1 text-center font-semibold"
                              style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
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
                              className="tabular-nums min-w-[120px] flex-1 rounded border px-2.5 py-1 text-xs"
                              style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
                            />
                          </div>

                          <div
                            className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2.5"
                            style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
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
                              className="rounded border px-2 py-1 text-xs font-semibold"
                              style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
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
                              className="tabular-nums w-16 rounded border px-2 py-1 text-center font-semibold"
                              style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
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
                              className="tabular-nums min-w-[120px] flex-1 rounded border px-2.5 py-1 text-xs"
                              style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
                            />
                          </div>
                        </div>
                      </section>
                    );
                  })}
                </div>

                {/* Sticky Bottom Save Bar */}
                <div
                  className="fixed inset-x-0 bottom-0 z-20 border-t px-4 py-3"
                  style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
                >
                  <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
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
                      {pushStatusMsg?.text ?? "請先按「儲存推送規則」，再點各職業的「測試單件推播」或「測試 TOP 5 看板」確認頻道收訊。"}
                    </span>
                    <button
                      type="submit"
                      disabled={savingPush || loadingPush}
                      className="rounded-lg px-5 py-2 text-xs font-semibold disabled:opacity-50"
                      style={{ backgroundColor: "var(--accent-cta)", color: "var(--accent-ink)" }}
                    >
                      {savingPush ? "儲存中..." : "儲存推送規則"}
                    </button>
                  </div>
                </div>
              </>
            )}
          </form>
        ) : activeTab === "pushLogs" ? (
          <div
            id="admin-page-panel-push-logs"
            role="tabpanel"
            aria-labelledby="admin-page-tab-push-logs"
            className="space-y-5 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                顯示最近 50 筆 Discord 自動排程掃描與手動測試推送紀錄（保留 7 天）。
              </p>
              <button
                type="button"
                disabled={loadingMetrics}
                onClick={() => void loadMetrics(logLevelFilter, logEventFilter)}
                className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold hover:bg-[var(--bg-subtle)]"
                style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
              >
                <RefreshCw size={13} className={loadingMetrics ? "animate-spin" : ""} aria-hidden="true" />
                <span>重新整理</span>
              </button>
            </div>

            {metricsError && (
              <div
                role="status"
                className="rounded-lg border px-3 py-2 font-medium"
                style={{
                  borderColor: "var(--negative)",
                  color: "var(--negative)",
                  backgroundColor: "var(--negative-soft)",
                }}
              >
                {metricsError}
              </div>
            )}

            {(() => {
              const rows = (metrics?.pushLogs ?? []).map((log) => ({
                log,
                view: formatPushLogRow(log),
              }));
              const successRuns = rows.filter((r) => r.view.statusTone === "ok").length;
              const totalPushedItems = rows.reduce((sum, r) => sum + r.view.pushedCount, 0);
              const skippedRuns = rows.filter((r) => r.view.statusTone === "neutral").length;
              const errorRuns = rows.filter(
                (r) => r.view.statusTone === "error" || r.view.statusTone === "warn",
              ).length;

              return (
                <>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div
                      className="rounded-xl border p-3.5"
                      style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
                    >
                      <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                        成功推播／測試次數
                      </div>
                      <div className="mt-1 text-lg font-bold tabular-nums" style={{ color: "var(--positive)" }}>
                        {successRuns}
                      </div>
                    </div>
                    <div
                      className="rounded-xl border p-3.5"
                      style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
                    >
                      <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                        累計推播裝備數
                      </div>
                      <div className="mt-1 text-lg font-bold tabular-nums">{totalPushedItems}</div>
                    </div>
                    <div
                      className="rounded-xl border p-3.5"
                      style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
                    >
                      <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                        無新貨／略過次數
                      </div>
                      <div className="mt-1 text-lg font-bold tabular-nums" style={{ color: "var(--text-secondary)" }}>
                        {skippedRuns}
                      </div>
                    </div>
                    <div
                      className="rounded-xl border p-3.5"
                      style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
                    >
                      <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                        異常／警示次數
                      </div>
                      <div
                        className="mt-1 text-lg font-bold tabular-nums"
                        style={{ color: errorRuns > 0 ? "var(--negative)" : "var(--text-secondary)" }}
                      >
                        {errorRuns}
                      </div>
                    </div>
                  </div>

                  <section
                    className="overflow-x-auto rounded-xl border"
                    style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
                  >
                    <div
                      className="border-b px-4 py-2.5 font-bold"
                      style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-subtle)" }}
                    >
                      最近 50 筆 Discord 推播與排程明細
                    </div>
                    {rows.length === 0 ? (
                      <p className="p-6 text-center" style={{ color: "var(--text-secondary)" }}>
                        尚無推播紀錄，待下次 2 分鐘排程或發送測試推送後即會顯示。
                      </p>
                    ) : (
                      <table className="w-full min-w-[680px] text-left text-xs">
                        <thead style={{ color: "var(--text-secondary)" }}>
                          <tr className="border-b" style={{ borderColor: "var(--border)" }}>
                            <th className="px-3.5 py-2.5 font-semibold">時間</th>
                            <th className="px-3.5 py-2.5 font-semibold">類型</th>
                            <th className="px-3.5 py-2.5 font-semibold">職業 / 部位</th>
                            <th className="px-3.5 py-2.5 font-semibold">狀態</th>
                            <th className="px-3.5 py-2.5 text-right font-semibold">耗時</th>
                            <th className="px-3.5 py-2.5 font-semibold">推播內容／說明</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map(({ log, view }) => {
                            const badgeStyle =
                              view.statusTone === "ok"
                                ? { backgroundColor: "var(--positive-soft)", color: "var(--positive)" }
                                : view.statusTone === "error"
                                  ? { backgroundColor: "var(--negative-soft)", color: "var(--negative)" }
                                  : view.statusTone === "warn"
                                    ? { backgroundColor: "var(--accent-soft)", color: "var(--accent-text)" }
                                    : { backgroundColor: "var(--bg-subtle)", color: "var(--text-secondary)" };
                            return (
                              <tr key={log.id} className="border-t align-top" style={{ borderColor: "var(--border)" }}>
                                <td className="whitespace-nowrap px-3 py-2 tabular-nums" style={{ color: "var(--text-secondary)" }}>
                                  {formatRelativeTime(log.ts)}
                                </td>
                                <td className="whitespace-nowrap px-3 py-2 font-medium">{view.kindLabel}</td>
                                <td className="whitespace-nowrap px-3 py-2">{view.targetLabel}</td>
                                <td className="whitespace-nowrap px-3 py-2">
                                  <span
                                    className="rounded px-1.5 py-0.5 text-[10px] font-bold"
                                    style={badgeStyle}
                                  >
                                    {view.statusLabel}
                                  </span>
                                </td>
                                <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                                  {log.ms != null ? `${log.ms} ms` : "-"}
                                </td>
                                <td
                                  className="max-w-[420px] truncate px-3 py-2"
                                  style={{ color: "var(--text-secondary)" }}
                                  title={view.summaryText}
                                >
                                  {view.summaryText}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    )}
                  </section>
                </>
              );
            })()}
          </div>
        ) : (
          /* Tab 2: Chart-First Performance & Structured Logs */
          <div
            id="admin-page-panel-metrics"
            role="tabpanel"
            aria-labelledby="admin-page-tab-metrics"
            className="space-y-5 text-xs"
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
                  className="rounded-lg border px-2.5 py-1.5 text-xs"
                  style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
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
                  className="rounded-lg border px-2.5 py-1.5 text-xs"
                  style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
                >
                  <option value="">全部事件</option>
                  <option value="api_proxy">API 代理回源 (api_proxy)</option>
                  <option value="api_spotlight">Spotlight 掃描</option>
                  <option value="api_benchmarks">30日均價查詢</option>
                  <option value="cron_sync">Cron 自動排程 (cron_sync)</option>
                  <option value="cron_summary">定時 TOP 5 看板 (cron_summary)</option>
                  <option value="discord_push_test">Discord 測試推送 (discord_push_test)</option>
                  <option value="cron_sync_fatal">Cron 嚴重錯誤</option>
                </select>
              </div>
              <button
                type="button"
                disabled={loadingMetrics}
                onClick={() => void loadMetrics(logLevelFilter, logEventFilter)}
                className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold hover:bg-[var(--bg-subtle)]"
                style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
              >
                <RefreshCw size={13} className={loadingMetrics ? "animate-spin" : ""} aria-hidden="true" />
                <span>重新整理</span>
              </button>
            </div>

            {metricsError && (
              <div
                role="status"
                className="rounded-lg border px-3 py-2 font-medium"
                style={{
                  borderColor: "var(--negative)",
                  color: "var(--negative)",
                  backgroundColor: "var(--negative-soft)",
                }}
              >
                {metricsError}
              </div>
            )}

            {/* Primary Visual Charts */}
            {metrics && (
              <MetricsCharts
                summary={metrics.summary}
                hourly={metrics.hourly}
                byLevel={metrics.byLevel}
                byRoute={metrics.byRoute}
              />
            )}

            {/* Detailed Logs Table (Secondary) */}
            <section
              className="overflow-x-auto rounded-xl border"
              style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
            >
              <div
                className="border-b px-4 py-2.5 font-bold"
                style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-subtle)" }}
              >
                最近 100 筆系統與 API 明細日誌（保留 7 天）
              </div>
              {!metrics || metrics.logs.length === 0 ? (
                <p className="p-6 text-center" style={{ color: "var(--text-secondary)" }}>
                  尚無符合條件的日誌紀錄。
                </p>
              ) : (
                <table className="w-full text-left text-[11px]">
                  <thead style={{ color: "var(--text-secondary)" }}>
                    <tr className="border-b" style={{ borderColor: "var(--border)" }}>
                      <th className="px-3 py-2">時間</th>
                      <th className="px-3 py-2">等級</th>
                      <th className="px-3 py-2">來源 / 路由</th>
                      <th className="px-3 py-2">狀態</th>
                      <th className="px-3 py-2 text-right">耗時</th>
                      <th className="px-3 py-2">摘要</th>
                    </tr>
                  </thead>
                  <tbody>
                    {metrics.logs.map((log) => (
                      <tr key={log.id} className="border-t align-top" style={{ borderColor: "var(--border)" }}>
                        <td className="whitespace-nowrap px-3 py-2 tabular-nums" style={{ color: "var(--text-secondary)" }}>
                          {formatRelativeTime(log.ts)}
                        </td>
                        <td className="px-3 py-2">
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
                        <td className="px-3 py-2 font-mono">
                          {log.route || log.event}
                          {log.cache ? ` [${log.cache}]` : ""}
                        </td>
                        <td className="px-3 py-2 tabular-nums font-mono">{log.status ?? "-"}</td>
                        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                          {log.ms != null ? `${log.ms} ms` : "-"}
                        </td>
                        <td
                          className="max-w-[320px] truncate px-3 py-2 font-mono"
                          style={{ color: "var(--text-secondary)" }}
                          title={log.detail ? JSON.stringify(log.detail) : undefined}
                        >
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
      </main>
    </div>
  );
}
