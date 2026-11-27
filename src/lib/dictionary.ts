import type {
  GameInfoItem,
  NameLocaleDictionary,
} from "../../shared/types.ts";

export function normalizeLookupText(text: string): string {
  return text.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
}

export function compactKoKey(koName: string): string {
  return koName.replace(/\s+/g, "").trim();
}

export interface SearchCandidate {
  koName: string;
  zhTwName: string;
  enName?: string;
  itemCode?: string;
  mainType?: string;
  subType?: string;
  imgUrl?: string;
}

interface SearchIndexEntry {
  ko: string;
  zhTw: string;
  norms: string[];
  item?: GameInfoItem;
}

export class BilingualDictionary {
  private readonly localeByCompactKo = new Map<string, string>();
  private readonly enByCompactKo = new Map<string, string>();
  private readonly itemByKoCompact = new Map<string, GameInfoItem>();
  private readonly itemByCode = new Map<string, GameInfoItem>();
  private readonly searchEntries: SearchIndexEntry[] = [];

  constructor(
    nameLocale: NameLocaleDictionary | null,
    gameInfoItems: GameInfoItem[] | null,
  ) {
    if (gameInfoItems) {
      for (const item of gameInfoItems) {
        const code = item.mainType === "Extended" && item.marketItemId ? item.marketItemId : item.itemId;
        this.itemByCode.set(code, item);
        const compact = compactKoKey(item.name);
        if (!this.itemByKoCompact.has(compact)) {
          this.itemByKoCompact.set(compact, item);
        }
        if (item.loc?.zhTw) {
          this.localeByCompactKo.set(compact, item.loc.zhTw);
        }
        if (item.loc?.en) {
          this.enByCompactKo.set(compact, item.loc.en);
        }
      }
    }

    const seenKo = new Set<string>();
    if (nameLocale) {
      for (const [compactKey, entry] of Object.entries(nameLocale)) {
        const ko = entry.ko || compactKey;
        const compact = compactKoKey(ko);
        const zhTw = entry.zhTw || this.localeByCompactKo.get(compact) || ko;
        this.localeByCompactKo.set(compact, zhTw);
        if (entry.en && !this.enByCompactKo.has(compact)) {
          this.enByCompactKo.set(compact, entry.en);
        }
        seenKo.add(compact);

        const norms = [ko, entry.zhTw, entry.zhCn, entry.en, entry.ja]
          .filter((v): v is string => Boolean(v))
          .map(normalizeLookupText);

        this.searchEntries.push({
          ko,
          zhTw,
          norms,
          item: this.itemByKoCompact.get(compactKoKey(ko)),
        });
      }
    }

    if (gameInfoItems) {
      for (const item of gameInfoItems) {
        const compact = compactKoKey(item.name);
        if (seenKo.has(compact)) continue;
        seenKo.add(compact);
        const zhTw = item.loc?.zhTw || item.name;
        const norms = [item.name, item.loc?.zhTw, item.loc?.zhCn, item.loc?.en, item.loc?.ja]
          .filter((v): v is string => Boolean(v))
          .map(normalizeLookupText);
        this.searchEntries.push({ ko: item.name, zhTw, norms, item });
      }
    }
  }

  getZhTwName(koName: string): string {
    return this.localeByCompactKo.get(compactKoKey(koName)) ?? koName;
  }

  getNameByCode(itemCode: string): string | null {
    const found = this.itemByCode.get(itemCode);
    if (!found) return null;
    const resolved = found.loc?.zhTw || this.getZhTwName(found.name);
    if (/[가-힣]/.test(resolved)) {
      return found.loc?.en && !/[가-힣]/.test(found.loc.en) ? found.loc.en : null;
    }
    return resolved;
  }

  /** Returns English subtitle when available (never exposes raw Korean Hangul). */
  getDisplaySubtitle(koName: string, itemCode?: string): string | null {
    const byCode = itemCode ? this.itemByCode.get(itemCode)?.loc?.en : undefined;
    const en = byCode || this.enByCompactKo.get(compactKoKey(koName)) || null;
    if (!en || /[가-힣]/.test(en)) return null;
    return en === this.getZhTwName(koName) ? null : en;
  }

  getItemIconUrl(koName: string, itemCode?: string): string {
    const byCode = itemCode ? this.itemByCode.get(itemCode) : undefined;
    const byName = this.itemByKoCompact.get(compactKoKey(koName));
    const imgPath = byCode?.img ?? byName?.img;
    let fileName = `${koName}.png`;
    if (imgPath) {
      const cleanPath = imgPath.replace(/^https?:\/\/[^/]+/i, "").replace(/^\/images\/items\//, "");
      const base = cleanPath.split("/").pop();
      if (base) fileName = base;
    }
    return `/api/dict/image?file=${encodeURIComponent(fileName)}`;
  }

  searchCandidates(rawQuery: string, limit = 15): SearchCandidate[] {
    const q = normalizeLookupText(rawQuery);
    if (!q) return [];

    const scored: Array<{
      rank: number;
      len: number;
      entry: SearchIndexEntry;
    }> = [];

    for (const entry of this.searchEntries) {
      if (!entry.norms.some((n) => n.includes(q))) continue;
      const exact = entry.norms.some((n) => n === q);
      const prefix = entry.norms.some((n) => n.startsWith(q));
      scored.push({
        rank: exact ? 0 : prefix ? 1 : 2,
        len: entry.zhTw.length,
        entry,
      });
    }

    scored.sort((a, b) => a.rank - b.rank || a.len - b.len);
    return scored.slice(0, limit).map((s) => this.toCandidate(s.entry));
  }

  resolveSearch(rawQuery: string, maxCandidates = 20): {
    mode: "empty" | "direct" | "candidates";
    apiName?: string;
    candidates: SearchCandidate[];
    totalMatches: number;
  } {
    const q = normalizeLookupText(rawQuery);
    if (!q) {
      return { mode: "empty", candidates: [], totalMatches: 0 };
    }

    const scored: Array<{
      rank: number;
      len: number;
      entry: SearchIndexEntry;
    }> = [];

    for (const entry of this.searchEntries) {
      if (!entry.norms.some((n) => n.includes(q))) continue;
      const exact = entry.norms.some((n) => n === q);
      const prefix = entry.norms.some((n) => n.startsWith(q));
      scored.push({
        rank: exact ? 0 : prefix ? 1 : 2,
        len: entry.zhTw.length,
        entry,
      });
    }

    if (scored.length === 0) {
      // Fallback: pass raw text directly to upstream (works for raw Korean queries)
      return {
        mode: "direct",
        apiName: rawQuery.trim(),
        candidates: [],
        totalMatches: 0,
      };
    }

    scored.sort((a, b) => a.rank - b.rank || a.len - b.len);

    if (scored.length === 1 || scored[0].rank === 0) {
      const top = scored[0].entry;
      return {
        mode: "direct",
        apiName: top.ko,
        candidates: scored.slice(0, maxCandidates).map((s) => this.toCandidate(s.entry)),
        totalMatches: scored.length,
      };
    }

    return {
      mode: "candidates",
      candidates: scored.slice(0, maxCandidates).map((s) => this.toCandidate(s.entry)),
      totalMatches: scored.length,
    };
  }

  private toCandidate(entry: SearchIndexEntry): SearchCandidate {
    const item = entry.item;
    const isExt = item?.mainType === "Extended";
    const itemCode = isExt && item?.marketItemId ? item.marketItemId : item?.itemId;
    const enName = this.getDisplaySubtitle(entry.ko, itemCode) ?? undefined;
    return {
      koName: entry.ko,
      zhTwName: entry.zhTw,
      enName,
      itemCode,
      mainType: isExt ? "EXTENDED" : item?.mainType?.toUpperCase(),
      subType: isExt ? "Extended" : item?.subType,
      imgUrl: this.getItemIconUrl(entry.ko, itemCode),
    };
  }
}
