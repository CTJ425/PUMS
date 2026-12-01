import {
  classifyDiscordError,
  getTaiwanTimeParts,
  resolveJobWebhookTarget,
} from "../../../../shared/discordPush.ts";
import { SPOTLIGHT_JOBS, isSpotlightJobId, type SpotlightJobId } from "../../../../shared/spotlight.ts";
import {
  buildSignedBoardUrl,
  buildSignedTooltipUrl,
  type TooltipCardPayload,
  type Top5BoardPayload,
} from "../../../../shared/tooltipCard.ts";
import { emitLog } from "../../_lib/logger.ts";
import {
  isSupabaseConfigured,
  privateJsonResponse,
  supabaseFetch,
  verifyAdminSession,
  verifySameOrigin,
} from "../../_lib/supabase.ts";
import type { PagesEnv } from "../../_lib/upstream.ts";
import type { DiscordJobRuleRow } from "./index.ts";

const TEST_COOLDOWN_MS = 30_000;
const DISCORD_FETCH_TIMEOUT_MS = 8_000;
const DISCORD_USER_AGENT = "PUMS-Market-Companion/1.0";

function redactErrorSummary(err: unknown): string {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return raw.replace(/https?:\/\/\S+/gi, "[redacted-url]").slice(0, 200);
}

function buildSampleTestTooltipPayload(jobId: SpotlightJobId): TooltipCardPayload {
  const presets: Record<
    SpotlightJobId,
    { t: string; st: string; j: string[]; m: string; bs: string[]; pt: string[]; ic: string }
  > = {
    warrior: {
      t: "測試範例・雙手劍 (+2)",
      st: "雙手劍",
      j: ["Warrior"],
      m: "物攻 +32",
      bs: ["物攻 +118", "STR +16", "DEX +6"],
      pt: ["物攻 +16", "物攻 +16", "STR +6%"],
      ic: "나무 야구 방망이_1402009.png",
    },
    archer: {
      t: "測試範例・長弓 (+2)",
      st: "弓",
      j: ["Archer"],
      m: "物攻 +30",
      bs: ["物攻 +105", "DEX +18"],
      pt: ["物攻 +15", "物攻 +15", "DEX +6%"],
      ic: "워 보우_1452002.png",
    },
    thief: {
      t: "測試範例・拳套 (+2)",
      st: "拳套",
      j: ["Thief"],
      m: "物攻 +30",
      bs: ["物攻 +68", "LUK +15"],
      pt: ["物攻 +15", "物攻 +15", "LUK +6%"],
      ic: "가니어_1472000.png",
    },
    magician: {
      t: "測試範例・長杖 (+2)",
      st: "長杖",
      j: ["Magician"],
      m: "魔攻 +12%",
      bs: ["魔攻 +132", "INT +14", "LUK +6"],
      pt: ["魔攻 +6%", "魔攻 +6%", "INT +6%"],
      ic: "나무 스태프_1382000.png",
    },
    pirate: {
      t: "測試範例・火槍 (+2)",
      st: "火槍",
      j: ["Pirate"],
      m: "物攻 +30",
      bs: ["物攻 +92", "DEX +14"],
      pt: ["物攻 +15", "物攻 +15", "DEX +6%"],
      ic: "피스톨_1492000.png",
    },
  };
  const preset = presets[jobId];
  return {
    ...preset,
    g: "罕見",
    p: 88_000_000,
    pp: 110_000_000,
    a: 120_000_000,
    c: 2,
    sc: "可用 2 卷・已衝 +5・結晶加工 2 顆",
    cr: true,
  };
}

function buildSampleTestBoardPayload(jobId: SpotlightJobId, nowMs: number): Top5BoardPayload {
  const sample = buildSampleTestTooltipPayload(jobId);
  const jobLabel = SPOTLIGHT_JOBS[jobId].labelZh;
  const { timeLabel } = getTaiwanTimeParts(nowMs);
  return {
    jb: jobLabel,
    sl: "武器",
    ru: jobId === "magician" ? "魔攻 ≥ 12%" : "物攻 ≥ 28",
    ts: timeLabel,
    it: [
      {
        r: 1,
        t: sample.t,
        g: "傳說",
        st: sample.st,
        p: 68_000_000,
        a: 92_000_000,
        c: 2,
        m: sample.m,
        sc: "餘2卷/+5/加工",
        pt: sample.pt.slice(0, 2).join(" / "),
        tag: "CROWN",
        ic: sample.ic,
      },
      {
        r: 2,
        t: `${sample.st} 範例二 (+1)`,
        g: "罕見",
        st: sample.st,
        p: 75_000_000,
        a: 90_000_000,
        c: 1,
        m: sample.m,
        sc: "餘3卷/+3/加工",
        pt: sample.pt.slice(0, 2).join(" / "),
        tag: "DROP",
        dropPct: 12,
        ic: sample.ic,
      },
      {
        r: 3,
        t: `${sample.st} 範例三`,
        g: "稀有",
        st: sample.st,
        p: 88_000_000,
        c: 3,
        m: sample.m,
        sc: "餘5卷/未加工",
        pt: sample.pt[0] ?? "",
        tag: "NEW",
        ic: sample.ic,
      },
    ],
  };
}

export const onRequestPost: PagesFunction<PagesEnv> = async ({ request, env, waitUntil }) => {
  const startedAt = Date.now();
  try {
    if (!verifySameOrigin(request)) {
      return privateJsonResponse({ error: "Invalid request origin" }, 403);
    }
    const auth = await verifyAdminSession(request, env);
    if (!auth.ok) {
      return privateJsonResponse({ error: auth.reason }, auth.status);
    }
    if (!isSupabaseConfigured(env)) {
      return privateJsonResponse({ error: "Supabase is not configured" }, 503);
    }

    let body: { jobId?: unknown; mode?: unknown };
    try {
      body = (await request.json()) as { jobId?: unknown; mode?: unknown };
    } catch {
      return privateJsonResponse({ error: "Invalid JSON body" }, 400);
    }
    const rawJobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
    if (!isSpotlightJobId(rawJobId)) {
      return privateJsonResponse({ error: "無效的職業代碼。" }, 400);
    }
    const jobId = rawJobId;
    const mode: "alert" | "summary" = body.mode === "summary" ? "summary" : "alert";

    const jobRes = await supabaseFetch<DiscordJobRuleRow[]>(
      env,
      `discord_job_rules?select=job_id,webhook_url,last_test_sent_at&job_id=eq.${encodeURIComponent(jobId)}&limit=1`,
    );
    if (!jobRes.ok) {
      return privateJsonResponse({ error: "無法讀取設定資料。" }, 502);
    }

    const jobRow = jobRes.data?.[0] ?? null;
    if (!jobRow) {
      return privateJsonResponse({ error: "找不到該職業規則設定，請先儲存一次設定。" }, 404);
    }

    if (jobRow.last_test_sent_at) {
      const elapsed = Date.now() - Date.parse(jobRow.last_test_sent_at);
      if (Number.isFinite(elapsed) && elapsed < TEST_COOLDOWN_MS) {
        const waitSec = Math.ceil((TEST_COOLDOWN_MS - elapsed) / 1000);
        return privateJsonResponse({ error: `發送過於頻繁，請於 ${waitSec} 秒後再試。` }, 429);
      }
    }

    const targetUrl = resolveJobWebhookTarget(jobRow.webhook_url);
    if (!targetUrl) {
      return privateJsonResponse(
        { error: "尚未設定此職業的 Discord Webhook URL，請先貼上並儲存後再測試。" },
        400,
      );
    }

    const nowIso = new Date().toISOString();
    const jobLabel = SPOTLIGHT_JOBS[jobId].labelZh;
    const origin = new URL(request.url).origin;
    const secret = env.SUPABASE_SERVICE_ROLE_KEY!.trim();
    const sampleImageUrl =
      mode === "summary"
        ? await buildSignedBoardUrl(origin, buildSampleTestBoardPayload(jobId, startedAt), secret)
        : await buildSignedTooltipUrl(origin, buildSampleTestTooltipPayload(jobId), secret);

    const embedTitle =
      mode === "summary"
        ? `📊 測試 TOP 5 看板預覽｜${jobLabel}專屬推送頻道`
        : `✅ 測試連線成功｜${jobLabel}專屬推送頻道`;
    const embedDesc =
      mode === "summary"
        ? `此頻道定時 TOP 5 最低價看板預覽（實際定時發送將讀取全市場最新快照）。`
        : `此頻道已成功綁定 **${jobLabel}** 的職業重點裝備自動推送（下方為楓之谷浮動框卡片預覽）。`;

    let discordRes: Response;
    let discordText = "";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DISCORD_FETCH_TIMEOUT_MS);
    try {
      discordRes = await fetch(targetUrl, {
        method: "POST",
        redirect: "manual",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": DISCORD_USER_AGENT,
        },
        body: JSON.stringify({
          username: "PUMS 交易所撿便宜機器人",
          embeds: [
            {
              title: embedTitle,
              description: embedDesc,
              color: mode === "summary" ? 0xd97706 : 0x15803d,
              image: { url: sampleImageUrl },
              timestamp: nowIso,
            },
          ],
        }),
        signal: controller.signal,
      });

      if (discordRes.status >= 300 && discordRes.status < 400) {
        await discordRes.body?.cancel().catch(() => {});
        console.error(
          `[discord-push/test] rejected redirect status=${discordRes.status} job=${jobId}`,
        );
        emitLog(
          "warn",
          {
            event: "discord_push_test",
            route: "admin/discord-push/test",
            status: 502,
            ms: Date.now() - startedAt,
            jobId,
            reason: "discord_redirect_blocked",
          },
          env,
          { waitUntil },
        );
        return privateJsonResponse(
          {
            error: "Discord Webhook 回傳了非預期的重新導向，已基於安全考量中止發送。",
            code: "discord_redirect_blocked",
          },
          502,
        );
      }

      if (discordRes.ok) {
        await discordRes.body?.cancel().catch(() => {});
      } else {
        discordText = await discordRes.text().catch(() => "");
      }
    } catch (err) {
      const isTimeout =
        err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError");
      console.error(
        `[discord-push/test] fetch failed job=${jobId} timeout=${isTimeout}: ${redactErrorSummary(err)}`,
      );
      const code = isTimeout ? "discord_timeout" : "discord_network_error";
      const status = isTimeout ? 504 : 502;
      emitLog(
        "warn",
        {
          event: "discord_push_test",
          route: "admin/discord-push/test",
          status,
          ms: Date.now() - startedAt,
          jobId,
          reason: code,
        },
        env,
        { waitUntil },
      );
      return privateJsonResponse(
        {
          error: isTimeout
            ? "連線至 Discord Webhook 逾時（超過 8 秒），請稍後再試。"
            : "無法連線至 Discord Webhook，請確認網址是否正確或稍後再試。",
          code,
        },
        status,
      );
    } finally {
      clearTimeout(timer);
    }

    if (!discordRes.ok) {
      const classified = classifyDiscordError(discordRes.status, discordText);
      await supabaseFetch<unknown>(
        env,
        `discord_job_rules?job_id=eq.${encodeURIComponent(jobId)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ last_error: classified.codeKey }),
        },
      );
      emitLog(
        "warn",
        {
          event: "discord_push_test",
          route: "admin/discord-push/test",
          status: 400,
          ms: Date.now() - startedAt,
          jobId,
          reason: classified.codeKey,
        },
        env,
        { waitUntil },
      );
      return privateJsonResponse({ error: classified.userMessageZh, code: classified.codeKey }, 400);
    }

    await supabaseFetch<unknown>(
      env,
      `discord_job_rules?job_id=eq.${encodeURIComponent(jobId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ last_test_sent_at: nowIso, last_error: null }),
      },
    );

    emitLog(
      "info",
      {
        event: "discord_push_test",
        route: "admin/discord-push/test",
        status: 200,
        ms: Date.now() - startedAt,
        jobId,
        mode,
        reason: "ok",
      },
      env,
      { waitUntil },
    );

    return privateJsonResponse({ ok: true, sentAt: nowIso }, 200);
  } catch (err) {
    console.error(`[discord-push/test] unhandled error: ${redactErrorSummary(err)}`);
    return privateJsonResponse(
      { error: "伺服器處理測試推送時發生未預期錯誤，請稍後再試。", code: "internal_error" },
      500,
    );
  }
};
