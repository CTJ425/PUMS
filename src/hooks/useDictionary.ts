import { useEffect, useState } from "react";
import { fetchGameInfoItems, fetchNameLocaleDict } from "../lib/api.ts";
import { BilingualDictionary } from "../lib/dictionary.ts";

export function useDictionary() {
  const [dict, setDict] = useState<BilingualDictionary>(() => new BilingualDictionary(null, null));
  const [ready, setReady] = useState(false);
  const [dictError, setDictError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.allSettled([fetchNameLocaleDict(), fetchGameInfoItems()]).then(
      ([localeRes, itemsRes]) => {
        if (!active) return;
        const locale = localeRes.status === "fulfilled" ? localeRes.value : null;
        const items = itemsRes.status === "fulfilled" ? itemsRes.value.items : null;
        if (localeRes.status === "rejected" && itemsRes.status === "rejected") {
          setDictError("中文詞典載入失敗，搜尋將暫以英文/韓文名稱顯示。");
        } else {
          setDictError(null);
        }
        setDict(new BilingualDictionary(locale, items));
        setReady(true);
      },
    );
    return () => {
      active = false;
    };
  }, []);

  return { dict, dictReady: ready, dictError };
}
