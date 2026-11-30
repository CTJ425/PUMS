import { useCallback, useEffect, useRef, useState } from "react";
import type { WatchlistItem } from "../../shared/types.ts";
import {
  addWatchlistItem,
  deleteWatchlistItem,
  fetchWatchlist,
  getStoredWatchlistKey,
  setStoredWatchlistKey,
  updateWatchlistItem,
} from "../lib/api.ts";

export interface UseWatchlistAuthOptions {
  discordConfigured?: boolean;
  discordAuthenticated?: boolean;
  onRequireDiscordLogin?: () => void;
}

export function useWatchlist(authOpts: UseWatchlistAuthOptions = {}) {
  const { discordConfigured = false, discordAuthenticated = false, onRequireDiscordLogin } = authOpts;
  const [items, setItems] = useState<WatchlistItem[]>([]);
  const [configured, setConfigured] = useState(true);
  const [requiresAuth, setRequiresAuth] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [writeKeyModalOpen, setWriteKeyModalOpen] = useState(false);
  const [hasWriteKey, setHasWriteKey] = useState(() => Boolean(getStoredWatchlistKey()));
  const reloadSeqRef = useRef(0);

  const reload = useCallback(async () => {
    const seq = ++reloadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fetchWatchlist();
      if (seq !== reloadSeqRef.current) return;
      setConfigured(res.configured);
      setRequiresAuth(Boolean(res.requiresAuth));
      setItems(res.items);
    } catch (err) {
      if (seq !== reloadSeqRef.current) return;
      setError(err instanceof Error ? err.message : "無法載入追蹤清單");
    } finally {
      if (seq === reloadSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload, discordAuthenticated]);

  const handleAuthError = useCallback(
    (err: unknown): boolean => {
      const status = (err as { status?: number } | null)?.status;
      if (status === 401 || status === 403) {
        if (discordConfigured) {
          setRequiresAuth(true);
          onRequireDiscordLogin?.();
          return true;
        }
        setStoredWatchlistKey("");
        setHasWriteKey(false);
        setAuthError(
          status === 403 ? "密鑰驗證失敗，請確認密碼是否正確。" : "請先設定管理密鑰後再操作。",
        );
        setWriteKeyModalOpen(true);
        return true;
      }
      return false;
    },
    [discordConfigured, onRequireDiscordLogin],
  );

  const ensureCanWrite = useCallback((): boolean => {
    if (discordConfigured) {
      if (!discordAuthenticated) {
        onRequireDiscordLogin?.();
        return false;
      }
      return true;
    }
    if (!getStoredWatchlistKey()) {
      setAuthError(null);
      setWriteKeyModalOpen(true);
      return false;
    }
    return true;
  }, [discordConfigured, discordAuthenticated, onRequireDiscordLogin]);

  const saveWriteKey = useCallback((key: string) => {
    setStoredWatchlistKey(key);
    setHasWriteKey(Boolean(key.trim()));
    setAuthError(null);
    setWriteKeyModalOpen(false);
  }, []);

  const setWriteKeyDialogOpen = useCallback((open: boolean) => {
    if (!open) setAuthError(null);
    setWriteKeyModalOpen(open);
  }, []);

  const addItem = useCallback(
    async (payload: Parameters<typeof addWatchlistItem>[0]): Promise<boolean> => {
      if (!ensureCanWrite()) return false;
      setError(null);
      try {
        await addWatchlistItem(payload);
        await reload();
        return true;
      } catch (err) {
        if (!handleAuthError(err)) {
          setError(err instanceof Error ? err.message : "加入追蹤失敗");
        }
        return false;
      }
    },
    [ensureCanWrite, handleAuthError, reload],
  );

  const setTargetPrice = useCallback(
    async (id: string, targetPrice: number | null): Promise<boolean> => {
      if (!ensureCanWrite()) return false;
      setError(null);
      try {
        await updateWatchlistItem(id, { target_price: targetPrice });
        await reload();
        return true;
      } catch (err) {
        if (!handleAuthError(err)) {
          setError(err instanceof Error ? err.message : "更新目標價失敗");
        }
        return false;
      }
    },
    [ensureCanWrite, handleAuthError, reload],
  );

  const removeItem = useCallback(
    async (id: string): Promise<boolean> => {
      if (!ensureCanWrite()) return false;
      setError(null);
      try {
        await deleteWatchlistItem(id);
        setItems((prev) => prev.filter((item) => item.id !== id));
        return true;
      } catch (err) {
        if (!handleAuthError(err)) {
          setError(err instanceof Error ? err.message : "移除追蹤失敗");
        }
        return false;
      }
    },
    [ensureCanWrite, handleAuthError],
  );

  return {
    items,
    configured,
    requiresAuth,
    loading,
    error,
    authError,
    hasWriteKey,
    writeKeyModalOpen,
    setWriteKeyModalOpen: setWriteKeyDialogOpen,
    saveWriteKey,
    reload,
    addItem,
    setTargetPrice,
    removeItem,
  };
}
