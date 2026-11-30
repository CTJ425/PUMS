import { useCallback, useEffect, useRef, useState } from "react";
import type { WatchlistItem } from "../../shared/types.ts";
import {
  addWatchlistItem,
  deleteWatchlistItem,
  fetchWatchlist,
  updateWatchlistItem,
} from "../lib/api.ts";

export interface UseWatchlistOptions {
  isAdmin: boolean;
  onRequireLogin: (reason?: string) => void;
}

export function useWatchlist({ isAdmin, onRequireLogin }: UseWatchlistOptions) {
  const [items, setItems] = useState<WatchlistItem[]>([]);
  const [configured, setConfigured] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const reloadSeqRef = useRef(0);

  const reload = useCallback(async () => {
    const seq = ++reloadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fetchWatchlist();
      if (seq !== reloadSeqRef.current) return;
      setConfigured(res.configured);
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
  }, [reload]);

  const handleAuthError = useCallback(
    (err: unknown): boolean => {
      const status = (err as { status?: number } | null)?.status;
      if (status === 401 || status === 403) {
        onRequireLogin("管理員登入已逾時，請重新登入。");
        return true;
      }
      return false;
    },
    [onRequireLogin],
  );

  const ensureCanWrite = useCallback((): boolean => {
    if (!isAdmin) {
      onRequireLogin();
      return false;
    }
    return true;
  }, [isAdmin, onRequireLogin]);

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
    loading,
    error,
    reload,
    addItem,
    setTargetPrice,
    removeItem,
  };
}
