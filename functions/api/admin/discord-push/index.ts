import { encryptSecret, parseDiscordWebhookUrl } from "../../../../shared/discord.ts";
import {
  parseDiscordThreadId,
  type DiscordJobRuleDto,
  type DiscordPushAdminState,
  type DiscordPushConfigDto,
} from "../../../../shared/discordPush.ts";
import {
  SPOTLIGHT_JOB_ORDER,
  defaultSpotlightThreshold,
  isSpotlightJobId,
  isSpotlightStatOp,
  maxSpotlightThreshold,
  type SpotlightJobId,
  type SpotlightStatOp,
} from "../../../../shared/spotlight.ts";
import {
  getWebhookEncryptionKey,
  isSupabaseConfigured,
  supabaseFetch,
  verifySameOrigin,
  verifyWatchlistWriteKey,
} from "../../_lib/supabase.ts";
import { jsonResponse, type PagesEnv } from "../../_lib/upstream.ts";

const MAX_PRICE_BOUND = 9_000_000_000_000;

export interface DiscordPushConfigRow {
  id: string;
  default_webhook_url_enc: string | null;
  default_webhook_preview: string | null;
  enabled: boolean;
  cooldown_minutes: number;
  top_n: number;
  updated_at: string | null;
}

export interface DiscordJobRuleRow {
  job_id: SpotlightJobId;
  enabled: boolean;
  webhook_url_enc: string | null;
  webhook_preview: string | null;
  thread_id: string | null;
  push_weapon: boolean;
  weapon_op: SpotlightStatOp;
  weapon_threshold: number;
  weapon_max_price: number | null;
  push_armour: boolean;
  armour_op: SpotlightStatOp;
  armour_threshold: number;
  armour_max_price: number | null;
  last_weapon_scanned_at: string | null;
  last_armour_scanned_at: string | null;
  last_test_sent_at: string | null;
  last_error: string | null;
  updated_at: string | null;
}

function defaultJobDto(jobId: SpotlightJobId): DiscordJobRuleDto {
  return {
    jobId,
    enabled: false,
    hasWebhook: false,
    webhookPreview: null,
    threadId: null,
    pushWeapon: true,
    weaponOp: "gte",
    weaponThreshold: defaultSpotlightThreshold(jobId, "weapon"),
    weaponMaxPrice: null,
    pushArmour: true,
    armourOp: "gte",
    armourThreshold: defaultSpotlightThreshold(jobId, "armour_accessory"),
    armourMaxPrice: null,
    lastWeaponScannedAt: null,
    lastArmourScannedAt: null,
    lastTestSentAt: null,
    lastError: null,
    updatedAt: null,
  };
}

function toConfigDto(row: DiscordPushConfigRow | null): DiscordPushConfigDto {
  if (!row) {
    return {
      enabled: false,
      hasDefaultWebhook: false,
      defaultWebhookPreview: null,
      cooldownMinutes: 360,
      topN: 3,
      updatedAt: null,
    };
  }
  return {
    enabled: Boolean(row.enabled),
    hasDefaultWebhook: Boolean(row.default_webhook_url_enc),
    defaultWebhookPreview: row.default_webhook_preview,
    cooldownMinutes: row.cooldown_minutes,
    topN: row.top_n,
    updatedAt: row.updated_at,
  };
}

function toJobDto(row: DiscordJobRuleRow): DiscordJobRuleDto {
  return {
    jobId: row.job_id,
    enabled: Boolean(row.enabled),
    hasWebhook: Boolean(row.webhook_url_enc),
    webhookPreview: row.webhook_preview,
    threadId: row.thread_id,
    pushWeapon: Boolean(row.push_weapon),
    weaponOp: row.weapon_op,
    weaponThreshold: row.weapon_threshold,
    weaponMaxPrice: row.weapon_max_price,
    pushArmour: Boolean(row.push_armour),
    armourOp: row.armour_op,
    armourThreshold: row.armour_threshold,
    armourMaxPrice: row.armour_max_price,
    lastWeaponScannedAt: row.last_weapon_scanned_at,
    lastArmourScannedAt: row.last_armour_scanned_at,
    lastTestSentAt: row.last_test_sent_at,
    lastError: row.last_error,
    updatedAt: row.updated_at,
  };
}

async function readAdminState(
  env: PagesEnv,
): Promise<{
  ok: true;
  configRow: DiscordPushConfigRow | null;
  jobRowsById: Map<SpotlightJobId, DiscordJobRuleRow>;
  state: DiscordPushAdminState;
} | { ok: false; error: string }> {
  const [cfgRes, jobsRes] = await Promise.all([
    supabaseFetch<DiscordPushConfigRow[]>(
      env,
      "discord_push_config?select=*&id=eq.default&limit=1",
    ),
    supabaseFetch<DiscordJobRuleRow[]>(env, "discord_job_rules?select=*"),
  ]);

  if (!cfgRes.ok || !jobsRes.ok) {
    return { ok: false, error: "無法讀取 Discord 推送設定（請確認已執行 0004 migration）。" };
  }

  const configRow = cfgRes.data?.[0] ?? null;
  const jobRowsById = new Map<SpotlightJobId, DiscordJobRuleRow>();
  for (const r of jobsRes.data ?? []) {
    if (isSpotlightJobId(r.job_id)) {
      jobRowsById.set(r.job_id, r);
    }
  }

  const jobs = SPOTLIGHT_JOB_ORDER.map((jobId) => {
    const existing = jobRowsById.get(jobId);
    return existing ? toJobDto(existing) : defaultJobDto(jobId);
  });

  return {
    ok: true,
    configRow,
    jobRowsById,
    state: {
      config: toConfigDto(configRow),
      jobs,
    },
  };
}

function validateMaxPrice(raw: unknown): { ok: true; value: number | null } | { ok: false } {
  if (raw == null || raw === "") return { ok: true, value: null };
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 0 || raw > MAX_PRICE_BOUND) {
    return { ok: false };
  }
  return { ok: true, value: raw };
}

function validateThreshold(
  raw: unknown,
  op: SpotlightStatOp,
  jobId: SpotlightJobId,
  slot: "weapon" | "armour_accessory",
): { ok: true; value: number } | { ok: false; error: string } {
  const maxVal = maxSpotlightThreshold(jobId, slot);
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1 || raw > maxVal) {
    return { ok: false, error: `門檻數值須介於 1 ~ ${maxVal} 之間。` };
  }
  if (op === "lt" && raw <= 1) {
    return { ok: false, error: "使用「<」比較時，門檻數值至少須為 2。" };
  }
  return { ok: true, value: raw };
}

export const onRequestGet: PagesFunction<PagesEnv> = async ({ request, env }) => {
  const auth = await verifyWatchlistWriteKey(request, env);
  if (!auth.ok) {
    return jsonResponse({ error: auth.reason }, auth.status);
  }
  if (!isSupabaseConfigured(env)) {
    return jsonResponse({ error: "Supabase is not configured" }, 503);
  }

  const loaded = await readAdminState(env);
  if (!loaded.ok) {
    return jsonResponse({ error: loaded.error }, 502);
  }
  return jsonResponse(loaded.state, 200);
};

interface PutPayload {
  config?: {
    enabled?: unknown;
    defaultWebhookUrl?: unknown;
    clearDefaultWebhook?: unknown;
    cooldownMinutes?: unknown;
    topN?: unknown;
  };
  jobs?: Array<{
    jobId?: unknown;
    enabled?: unknown;
    webhookUrl?: unknown;
    clearWebhook?: unknown;
    threadId?: unknown;
    pushWeapon?: unknown;
    weaponOp?: unknown;
    weaponThreshold?: unknown;
    weaponMaxPrice?: unknown;
    pushArmour?: unknown;
    armourOp?: unknown;
    armourThreshold?: unknown;
    armourMaxPrice?: unknown;
  }>;
}

export const onRequestPut: PagesFunction<PagesEnv> = async ({ request, env }) => {
  if (!verifySameOrigin(request)) {
    return jsonResponse({ error: "Invalid request origin" }, 403);
  }
  const auth = await verifyWatchlistWriteKey(request, env);
  if (!auth.ok) {
    return jsonResponse({ error: auth.reason }, auth.status);
  }
  if (!isSupabaseConfigured(env)) {
    return jsonResponse({ error: "Supabase is not configured" }, 503);
  }

  let body: PutPayload;
  try {
    body = (await request.json()) as PutPayload;
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  const current = await readAdminState(env);
  if (!current.ok) {
    return jsonResponse({ error: current.error }, 502);
  }

  const encKey = getWebhookEncryptionKey(env);
  const cfgIn = body.config ?? {};
  const enabled = typeof cfgIn.enabled === "boolean" ? cfgIn.enabled : current.state.config.enabled;
  const cooldownMinutes =
    typeof cfgIn.cooldownMinutes === "number"
      ? cfgIn.cooldownMinutes
      : current.state.config.cooldownMinutes;
  const topN = typeof cfgIn.topN === "number" ? cfgIn.topN : current.state.config.topN;

  if (!Number.isInteger(cooldownMinutes) || cooldownMinutes < 5 || cooldownMinutes > 10080) {
    return jsonResponse({ error: "冷卻時間須為 5 ~ 10080 分鐘之間的整數。" }, 400);
  }
  if (!Number.isInteger(topN) || topN < 1 || topN > 5) {
    return jsonResponse({ error: "單次推送筆數須介於 1 ~ 5 之間。" }, 400);
  }

  let nextDefaultEnc = current.configRow?.default_webhook_url_enc ?? null;
  let nextDefaultPreview = current.configRow?.default_webhook_preview ?? null;

  if (cfgIn.clearDefaultWebhook === true) {
    nextDefaultEnc = null;
    nextDefaultPreview = null;
  } else if (typeof cfgIn.defaultWebhookUrl === "string" && cfgIn.defaultWebhookUrl.trim()) {
    if (!encKey) {
      return jsonResponse(
        { error: "伺服器尚未設定 WEBHOOK_ENCRYPTION_KEY，無法加密儲存 Webhook。" },
        503,
      );
    }
    const parsed = parseDiscordWebhookUrl(cfgIn.defaultWebhookUrl);
    if (!parsed.ok) {
      return jsonResponse({ error: `預設父頻道 Webhook 無效：${parsed.error}` }, 400);
    }
    nextDefaultEnc = await encryptSecret(parsed.url, encKey);
    nextDefaultPreview = parsed.preview;
  }

  // Validate and build per-job rule rows
  const jobsInput = Array.isArray(body.jobs) ? body.jobs : [];
  const jobUpserts: Record<string, unknown>[] = [];

  for (const item of jobsInput) {
    if (typeof item.jobId !== "string" || !isSpotlightJobId(item.jobId)) {
      return jsonResponse({ error: "包含不支援的職業代碼。" }, 400);
    }
    const jobId = item.jobId;
    const prevRow = current.jobRowsById.get(jobId);

    const weaponOp = isSpotlightStatOp(typeof item.weaponOp === "string" ? item.weaponOp : null)
      ? (item.weaponOp as SpotlightStatOp)
      : (prevRow?.weapon_op ?? "gte");
    const armourOp = isSpotlightStatOp(typeof item.armourOp === "string" ? item.armourOp : null)
      ? (item.armourOp as SpotlightStatOp)
      : (prevRow?.armour_op ?? "gte");

    const wThreshold = validateThreshold(
      item.weaponThreshold ?? prevRow?.weapon_threshold ?? defaultSpotlightThreshold(jobId, "weapon"),
      weaponOp,
      jobId,
      "weapon",
    );
    if (!wThreshold.ok) {
      return jsonResponse({ error: `${jobId} 武器門檻錯誤：${wThreshold.error}` }, 400);
    }

    const aThreshold = validateThreshold(
      item.armourThreshold ??
        prevRow?.armour_threshold ??
        defaultSpotlightThreshold(jobId, "armour_accessory"),
      armourOp,
      jobId,
      "armour_accessory",
    );
    if (!aThreshold.ok) {
      return jsonResponse({ error: `${jobId} 防具門檻錯誤：${aThreshold.error}` }, 400);
    }

    const wMaxPrice = validateMaxPrice(
      "weaponMaxPrice" in item ? item.weaponMaxPrice : prevRow?.weapon_max_price ?? null,
    );
    const aMaxPrice = validateMaxPrice(
      "armourMaxPrice" in item ? item.armourMaxPrice : prevRow?.armour_max_price ?? null,
    );
    if (!wMaxPrice.ok || !aMaxPrice.ok) {
      return jsonResponse({ error: "單價上限須為非負整數或留空。" }, 400);
    }

    const threadRes = parseDiscordThreadId(
      "threadId" in item ? (item.threadId as string | null | undefined) : prevRow?.thread_id,
    );
    if (!threadRes.ok) {
      return jsonResponse({ error: threadRes.error }, 400);
    }

    let jobWebhookEnc = prevRow?.webhook_url_enc ?? null;
    let jobWebhookPreview = prevRow?.webhook_preview ?? null;

    if (item.clearWebhook === true) {
      jobWebhookEnc = null;
      jobWebhookPreview = null;
    } else if (typeof item.webhookUrl === "string" && item.webhookUrl.trim()) {
      if (!encKey) {
        return jsonResponse(
          { error: "伺服器尚未設定 WEBHOOK_ENCRYPTION_KEY，無法加密儲存 Webhook。" },
          503,
        );
      }
      const parsed = parseDiscordWebhookUrl(item.webhookUrl);
      if (!parsed.ok) {
        return jsonResponse({ error: `${jobId} 獨立 Webhook 無效：${parsed.error}` }, 400);
      }
      jobWebhookEnc = await encryptSecret(parsed.url, encKey);
      jobWebhookPreview = parsed.preview;
    }

    jobUpserts.push({
      job_id: jobId,
      enabled: typeof item.enabled === "boolean" ? item.enabled : (prevRow?.enabled ?? false),
      webhook_url_enc: jobWebhookEnc,
      webhook_preview: jobWebhookPreview,
      thread_id: threadRes.threadId,
      push_weapon:
        typeof item.pushWeapon === "boolean" ? item.pushWeapon : (prevRow?.push_weapon ?? true),
      weapon_op: weaponOp,
      weapon_threshold: wThreshold.value,
      weapon_max_price: wMaxPrice.value,
      push_armour:
        typeof item.pushArmour === "boolean" ? item.pushArmour : (prevRow?.push_armour ?? true),
      armour_op: armourOp,
      armour_threshold: aThreshold.value,
      armour_max_price: aMaxPrice.value,
      last_error: null,
    });
  }

  const cfgUpsertRes = await supabaseFetch<unknown>(
    env,
    "discord_push_config?on_conflict=id",
    {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify([
        {
          id: "default",
          default_webhook_url_enc: nextDefaultEnc,
          default_webhook_preview: nextDefaultPreview,
          enabled,
          cooldown_minutes: cooldownMinutes,
          top_n: topN,
        },
      ]),
    },
  );
  if (!cfgUpsertRes.ok) {
    return jsonResponse({ error: "儲存全域推送設定失敗。" }, 502);
  }

  if (jobUpserts.length > 0) {
    const jobsUpsertRes = await supabaseFetch<unknown>(
      env,
      "discord_job_rules?on_conflict=job_id",
      {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify(jobUpserts),
      },
    );
    if (!jobsUpsertRes.ok) {
      return jsonResponse({ error: "儲存各職業規則失敗。" }, 502);
    }
  }

  const refreshed = await readAdminState(env);
  if (!refreshed.ok) {
    return jsonResponse({ error: refreshed.error }, 502);
  }
  return jsonResponse(refreshed.state, 200);
};
