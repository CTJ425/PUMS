import { useCallback, useEffect, useMemo, useState } from "react";
import {
  adminLogin,
  adminLogout,
  fetchAdminMe,
  type AdminAuthStatus,
} from "../lib/api.ts";

const EMPTY_AUTH: AdminAuthStatus = {
  configured: false,
  authenticated: false,
  username: null,
};

export function useAdminAuth() {
  const [status, setStatus] = useState<AdminAuthStatus>(EMPTY_AUTH);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchAdminMe();
      setStatus(res);
    } catch {
      setStatus(EMPTY_AUTH);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const login = useCallback(async (username: string, password: string, rememberMe = true) => {
    const res = await adminLogin(username, password, rememberMe);
    setStatus({ configured: true, authenticated: true, username: res.username });
    return res;
  }, []);

  const logout = useCallback(async () => {
    await adminLogout().catch(() => {});
    setStatus((prev) => ({ ...prev, authenticated: false, username: null }));
  }, []);

  const markLoggedOut = useCallback(() => {
    setStatus((prev) => ({ ...prev, authenticated: false, username: null }));
  }, []);

  return useMemo(
    () => ({
      status,
      loading,
      login,
      logout,
      markLoggedOut,
      reload,
    }),
    [status, loading, login, logout, markLoggedOut, reload],
  );
}
