import { useCallback, useEffect, useState } from "react";
import type { DiscordAuthStatus, DiscordWebhookStatus } from "../../shared/types.ts";
import {
  confirmDiscordWebhookVerify,
  deleteDiscordWebhook,
  fetchDiscordAuthStatus,
  fetchDiscordWebhookStatus,
  logoutDiscord,
  requestDiscordWebhookVerify,
  setDiscordWebhookEnabled,
} from "../lib/api.ts";

const EMPTY_AUTH: DiscordAuthStatus = {
  configured: false,
  authenticated: false,
  user: null,
  guildRestricted: false,
};

const EMPTY_WEBHOOK: DiscordWebhookStatus = {
  configured: false,
  verified: false,
  enabled: false,
  preview: null,
  invalidReason: null,
  pendingVerification: false,
  lastVerifySentAt: null,
};

const AUTH_ERROR_MESSAGES: Record<string, string> = {
  not_configured: "伺服器尚未設定 Discord OAuth2。",
  invalid_state: "Discord 登入驗證已逾時，請重新點擊登入。",
  token_exchange_failed: "與 Discord 交換驗證憑證失敗，請稍後再試。",
  profile_fetch_failed: "無法讀取您的 Discord 帳號資訊。",
  guild_check_failed: "無法確認您的 Discord 伺服器成員資格。",
  guild_not_member: "您的 Discord 帳號尚未加入指定伺服器，無法使用此功能。",
};

export function useDiscordAuth() {
  const [auth, setAuth] = useState<DiscordAuthStatus>(EMPTY_AUTH);
  const [webhook, setWebhook] = useState<DiscordWebhookStatus>(EMPTY_WEBHOOK);
  const [loading, setLoading] = useState(true);
  const [authBannerError, setAuthBannerError] = useState<string | null>(() => {
    try {
      const code = new URLSearchParams(window.location.search).get("auth_error");
      if (code) {
        return AUTH_ERROR_MESSAGES[code] ?? `Discord 登入失敗（${code}）。`;
      }
    } catch {}
    return null;
  });

  const reloadWebhook = useCallback(async () => {
    try {
      const next = await fetchDiscordWebhookStatus();
      setWebhook(next);
    } catch {
      setWebhook(EMPTY_WEBHOOK);
    }
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const status = await fetchDiscordAuthStatus();
      setAuth(status);
      if (status.authenticated) {
        await reloadWebhook();
      } else {
        setWebhook(EMPTY_WEBHOOK);
      }
    } catch {
      setAuth(EMPTY_AUTH);
      setWebhook(EMPTY_WEBHOOK);
    } finally {
      setLoading(false);
    }
  }, [reloadWebhook]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const login = useCallback(() => {
    window.location.href = "/api/auth/discord/login";
  }, []);

  const logout = useCallback(async () => {
    await logoutDiscord().catch(() => {});
    setAuth((prev) => ({ ...prev, authenticated: false, user: null }));
    setWebhook(EMPTY_WEBHOOK);
  }, []);

  const requestVerify = useCallback(async (webhookUrl: string) => {
    const next = await requestDiscordWebhookVerify(webhookUrl);
    setWebhook(next);
    return next;
  }, []);

  const confirmVerify = useCallback(async (code: string) => {
    const next = await confirmDiscordWebhookVerify(code);
    setWebhook(next);
    return next;
  }, []);

  const toggleEnabled = useCallback(async (enabled: boolean) => {
    const next = await setDiscordWebhookEnabled(enabled);
    setWebhook(next);
    return next;
  }, []);

  const removeWebhook = useCallback(async () => {
    const next = await deleteDiscordWebhook();
    setWebhook(next);
    return next;
  }, []);

  return {
    auth,
    webhook,
    loading,
    authBannerError,
    dismissAuthBannerError: () => setAuthBannerError(null),
    login,
    logout,
    reload,
    requestVerify,
    confirmVerify,
    toggleEnabled,
    removeWebhook,
  };
}
