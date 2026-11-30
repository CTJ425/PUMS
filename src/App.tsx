import { useCallback, useEffect, useState } from "react";
import { AdminPage } from "./pages/AdminPage.tsx";
import { MarketPage } from "./pages/MarketPage.tsx";

function isAdminRoute(): boolean {
  try {
    const path = window.location.pathname.replace(/\/+$/, "");
    const sp = new URLSearchParams(window.location.search);
    return path === "/admin" || sp.get("view") === "admin";
  } catch {
    return false;
  }
}

export function App() {
  const [adminView, setAdminView] = useState<boolean>(() => isAdminRoute());

  useEffect(() => {
    const onPopState = () => setAdminView(isAdminRoute());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const openAdminPage = useCallback(() => {
    window.history.pushState(null, "", "/admin");
    setAdminView(true);
  }, []);

  const backToMarket = useCallback(() => {
    window.history.pushState(null, "", "/");
    setAdminView(false);
  }, []);

  if (adminView) {
    return <AdminPage onBackToMarket={backToMarket} />;
  }
  return <MarketPage onOpenAdminPage={openAdminPage} />;
}

export default App;
