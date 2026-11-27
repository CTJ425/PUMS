import { useEffect, useState } from "react";
import { fetchGameInfoItems, fetchNameLocaleDict } from "../lib/api.ts";
import { BilingualDictionary } from "../lib/dictionary.ts";

export function useDictionary() {
  const [dict, setDict] = useState<BilingualDictionary>(() => new BilingualDictionary(null, null));
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.allSettled([fetchNameLocaleDict(), fetchGameInfoItems()]).then(
      ([localeRes, itemsRes]) => {
        if (!active) return;
        const locale = localeRes.status === "fulfilled" ? localeRes.value : null;
        const items = itemsRes.status === "fulfilled" ? itemsRes.value.items : null;
        setDict(new BilingualDictionary(locale, items));
        setReady(true);
      },
    );
    return () => {
      active = false;
    };
  }, []);

  return { dict, dictReady: ready };
}
