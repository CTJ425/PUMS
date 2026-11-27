import { useCallback, useEffect, useState } from "react";
import type { WatchlistItem } from "../../shared/types.ts";
import {
  addWatchlistItem,
  deleteWatchlistItem,
  fetchWatchlist,
  getStoredWatchlistKey,
  setStoredWatchlistKey,
  updateWatchlistItem,
} from "../lib/api.ts";

export function useWatchlist() {
  const [items, setItems] = useState<WatchlistItem[]>([]);
  const [configured, setConfigured] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [writeKeyModalOpen, setWriteKeyModalOpen] = useState(false);
  const [hasWriteKey, setHasWriteKey] = useState(() => Boolean(getStoredWatchlistKey()));

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchWatchlist();
      setConfigured(res.configured);
      setItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "無法載入追蹤清單");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const handleAuthError = useCallback((err: unknown): boolean => {
    const status = (err as { status?: number } | null)?.status;
    if (status === 401 || status === 403) {
      setStoredWatchlistKey("");
      setHasWriteKey(false);
      setWriteKeyModalOpen(true);
      return true;
    }
    return false;
  }, []);

  const saveWriteKey = useCallback((key: string) => {
    setStoredWatchlistKey(key);
    setHasWriteKey(Boolean(key.trim()));
    setWriteKeyModalOpen(false);
  }, []);

  const addItem = useCallback(
    async (payload: Parameters<typeof addWatchlistItem>[0]): Promise<boolean> => {
      if (!getStoredWatchlistKey()) {
        setWriteKeyModalOpen(true);
        return false;
      }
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
    [handleAuthError, reload],
  );

  const setTargetPrice = useCallback(
    async (id: string, targetPrice: number | null): Promise<boolean> => {
      if (!getStoredWatchlistKey()) {
        setWriteKeyModalOpen(true);
        return false;
      }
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
    [handleAuthError, reload],
  );

  const removeItem = useCallback(
    async (id: string): Promise<boolean> => {
      if (!getStoredWatchlistKey()) {
        setWriteKeyModalOpen(true);
        return false;
      }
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
    [handleAuthError],
  );

  return {
    items,
    configured,
    loading,
    error,
    hasWriteKey,
    writeKeyModalOpen,
    setWriteKeyModalOpen,
    saveWriteKey,
    reload,
    addItem,
    setTargetPrice,
    removeItem,
  };
}
