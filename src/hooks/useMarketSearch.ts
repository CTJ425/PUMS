import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FALLBACK_CATEGORY_TREE,
  mergeCategoryTree,
  resolveCategoryApiParams,
} from "../../shared/categories.ts";
import { canonicalizeItemKey } from "../../shared/itemKey.ts";
import { toEpochMs } from "../../shared/marketMath.ts";
import {
  pruneUnavailableOptionFilters,
  type SelectedOptionFilter,
} from "../../shared/optionCodes.ts";
import { SPOTLIGHT_JOBS, type SpotlightJobId } from "../../shared/spotlight.ts";
import type { CategoryNode, GroupedItem, MarketStatus } from "../../shared/types.ts";
import { fetchCategories, fetchGroupedItems, fetchMarketStatus } from "../lib/api.ts";
import type { BilingualDictionary } from "../lib/dictionary.ts";

export type TableSortColumn = "minPrice" | "maxPrice" | "onSaleCount" | "latestCreatedAt";
export type SortDirection = "ascending" | "descending";

const EMPTY_RESOLUTION = {
  mode: "empty" as const,
  candidates: [],
  totalMatches: 0,
};

const EMPTY_OPTIONS: SelectedOptionFilter[] = [];
const MULTI_SEARCH_GAP_MS = 200;

function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function isRateLimitError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { status?: number; reason?: string };
  return e.status === 429 || e.reason === "circuit_open" || e.reason === "rate_limited";
}

interface ClientSearchCacheEntry {
  fetchedAt: number;
  items: GroupedItem[];
  hasNext: boolean;
  nextCursor: string | null;
}

const CLIENT_SEARCH_FRESH_MS = 45_000;
const CLIENT_SEARCH_STALE_MS = 5 * 60_000;
const CLIENT_SEARCH_MAX_ENTRIES = 40;
const clientSearchCache = new Map<string, ClientSearchCacheEntry>();

function putClientSearchCache(key: string, entry: ClientSearchCacheEntry) {
  clientSearchCache.delete(key);
  clientSearchCache.set(key, entry);
  if (clientSearchCache.size > CLIENT_SEARCH_MAX_ENTRIES) {
    const oldest = clientSearchCache.keys().next().value;
    if (oldest) clientSearchCache.delete(oldest);
  }
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

export interface InitialMarketSearchState {
  category?: string | null;
  job?: SpotlightJobId | null;
  query?: string;
  options?: SelectedOptionFilter[];
}

export function useMarketSearch(
  dict: BilingualDictionary,
  dictReady = true,
  initial?: InitialMarketSearchState,
) {
  const [status, setStatus] = useState<MarketStatus | null>(null);
  const [categories, setCategories] = useState<CategoryNode[]>(FALLBACK_CATEGORY_TREE);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(
    () => initial?.category ?? null,
  );
  const [selectedJob, setSelectedJob] = useState<SpotlightJobId | null>(
    () => initial?.job ?? null,
  );
  const [queryText, setQueryText] = useState(() => initial?.query ?? "");
  const [pickedKoName, setPickedKoName] = useState<string | null>(null);
  const [submittedMultiSearch, setSubmittedMultiSearch] = useState(() =>
    Boolean(initial?.query?.trim()),
  );
  const [optionFilters, setOptionFilters] = useState<SelectedOptionFilter[]>(
    () => initial?.options ?? [],
  );
  const pageSize = 20;

  const [items, setItems] = useState<GroupedItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasNext, setHasNext] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Default sort: lowest price first (PRICE_ASC)
  const [sortCol, setSortCol] = useState<TableSortColumn>("minPrice");
  const [sortDir, setSortDir] = useState<SortDirection>("ascending");
  const activeControllerRef = useRef<AbortController | null>(null);
  const loadMoreControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    void fetchMarketStatus().then(setStatus).catch(() => {});
    void fetchCategories()
      .then((res) => setCategories(mergeCategoryTree(res.categories)))
      .catch(() => {});
  }, []);

  const categoryParams = useMemo(
    () => resolveCategoryApiParams(categories, selectedCategory),
    [categories, selectedCategory],
  );
  const {
    itemCategory,
    itemMainType,
    itemSubType,
    requiresSubtype,
    supportsOptionFilters,
    supportsJobFilter,
  } = categoryParams;

  const effectiveJobId = supportsJobFilter ? selectedJob : null;
  const upstreamJob = effectiveJobId ? SPOTLIGHT_JOBS[effectiveJobId].upstreamJob : undefined;

  const searchResolution = useMemo(() => {
    if (pickedKoName) {
      return { mode: "direct" as const, apiName: pickedKoName, candidates: [], totalMatches: 1 };
    }
    if (!queryText.trim()) {
      return EMPTY_RESOLUTION;
    }
    return dict.resolveSearch(queryText, 20);
  }, [dict, pickedKoName, queryText]);

  const effectiveOptions = useMemo(() => {
    if (!supportsOptionFilters || optionFilters.length === 0) {
      return EMPTY_OPTIONS;
    }
    const pruned = pruneUnavailableOptionFilters(optionFilters, selectedCategory, categories);
    return pruned.length === 0 ? EMPTY_OPTIONS : pruned;
  }, [supportsOptionFilters, optionFilters, selectedCategory, categories]);

  const apiName = searchResolution.mode === "direct" ? searchResolution.apiName : undefined;
  const isCandidateMode = searchResolution.mode === "candidates";

  const loadInitial = useCallback(
    async (externalSignal?: AbortSignal, forceRefresh = false) => {
      activeControllerRef.current?.abort();
      loadMoreControllerRef.current?.abort();
      setLoadingMore(false);
      const controller = new AbortController();
      activeControllerRef.current = controller;

      if (externalSignal) {
        if (externalSignal.aborted) {
          controller.abort();
          return;
        }
        externalSignal.addEventListener("abort", () => controller.abort(), { once: true });
      }

      if (requiresSubtype) {
        setItems([]);
        setHasNext(false);
        setNextCursor(null);
        setError(null);
        setLoading(false);
        return;
      }

      if (queryText.trim() && !pickedKoName && !dictReady) {
        setLoading(true);
        return;
      }

      if (isCandidateMode && !submittedMultiSearch) {
        // REQ-01: keep current list visible while typing ambiguous keyword; dropdown shows options.
        setLoading(false);
        return;
      }

      const cacheKey =
        !isCandidateMode
          ? JSON.stringify({
              c: itemCategory ?? "",
              m: itemMainType ?? "",
              s: itemSubType ?? "",
              j: upstreamJob ?? "",
              n: apiName ?? "",
              o: effectiveOptions,
            })
          : null;

      let staleEntry: ClientSearchCacheEntry | null = null;
      if (cacheKey) {
        const hit = clientSearchCache.get(cacheKey);
        if (hit) {
          const age = Date.now() - hit.fetchedAt;
          if (!forceRefresh && age < CLIENT_SEARCH_FRESH_MS) {
            setItems(hit.items);
            setHasNext(hit.hasNext);
            setNextCursor(hit.nextCursor);
            setError(null);
            setLoading(false);
            return;
          }
          if (age < CLIENT_SEARCH_STALE_MS) {
            staleEntry = hit;
            setItems(hit.items);
            setHasNext(hit.hasNext);
            setNextCursor(hit.nextCursor);
          }
        }
      }

      setLoading(!staleEntry);
      setError(null);

      try {
        if (isCandidateMode && submittedMultiSearch) {
          setItems([]);
          const topCandidates = searchResolution.candidates.slice(0, 4);
          if (topCandidates.length === 0) {
            setItems([]);
            setHasNext(false);
            setNextCursor(null);
            return;
          }
          const batches: Array<{ items: GroupedItem[] }> = [];
          let failedCount = 0;
          let rateLimited = false;
          for (let i = 0; i < topCandidates.length; i++) {
            if (controller.signal.aborted) return;
            if (i > 0) {
              await sleepWithSignal(MULTI_SEARCH_GAP_MS, controller.signal);
              if (controller.signal.aborted) return;
            }
            const cand = topCandidates[i];
            try {
              const res = await fetchGroupedItems(
                {
                  itemCategory,
                  itemMainType,
                  itemSubType,
                  itemName: cand.koName,
                  job: upstreamJob,
                  size: 10,
                  options: effectiveOptions,
                },
                controller.signal,
              );
              batches.push(res);
            } catch (err) {
              if (isAbortError(err)) throw err;
              failedCount += 1;
              if (isRateLimitError(err)) {
                rateLimited = true;
                break;
              }
            }
          }
          if (controller.signal.aborted) return;

          const deduped = new Map<string, GroupedItem>();
          for (const batch of batches) {
            for (const row of batch.items) {
              const key = `${row.itemMainType}:${row.itemSubType ?? ""}:${row.itemCode}`;
              const existing = deduped.get(key);
              if (!existing || row.minPrice < existing.minPrice) {
                deduped.set(key, row);
              }
            }
          }
          if (deduped.size === 0 && (rateLimited || failedCount === topCandidates.length)) {
            setError("官方交易所查詢較頻繁，請稍候幾秒後重試。");
          }
          setItems([...deduped.values()].toSorted((a, b) => a.minPrice - b.minPrice));
          setHasNext(false);
          setNextCursor(null);
          return;
        }

        const res = await fetchGroupedItems(
          {
            itemCategory,
            itemMainType,
            itemSubType,
            itemName: apiName,
            job: upstreamJob,
            size: pageSize,
            options: effectiveOptions,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setItems(res.items);
        setHasNext(res.hasNext);
        setNextCursor(res.nextCursor);
        if (cacheKey) {
          putClientSearchCache(cacheKey, {
            fetchedAt: Date.now(),
            items: res.items,
            hasNext: res.hasNext,
            nextCursor: res.nextCursor,
          });
        }
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        if (staleEntry) {
          // Keep stale results visible instead of wiping to an empty error screen
          setError("上游交易所暫時忙碌，目前顯示稍早的快取結果。");
        } else {
          setError(err instanceof Error ? err.message : "查詢市場資料失敗");
          setItems([]);
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [
      apiName,
      dictReady,
      effectiveOptions,
      isCandidateMode,
      itemCategory,
      itemMainType,
      itemSubType,
      pageSize,
      pickedKoName,
      queryText,
      requiresSubtype,
      searchResolution.candidates,
      submittedMultiSearch,
      upstreamJob,
    ],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadInitial(controller.signal);
    return () => {
      controller.abort();
      loadMoreControllerRef.current?.abort();
    };
  }, [loadInitial]);

  const loadMore = useCallback(async () => {
    if (!hasNext || !nextCursor || loadingMore) return;
    loadMoreControllerRef.current?.abort();
    const controller = new AbortController();
    loadMoreControllerRef.current = controller;
    setLoadingMore(true);
    try {
      const res = await fetchGroupedItems(
        {
          itemCategory: categoryParams.itemCategory,
          itemMainType: categoryParams.itemMainType,
          itemSubType: categoryParams.itemSubType,
          itemName: searchResolution.mode === "direct" ? searchResolution.apiName : undefined,
          job: upstreamJob,
          cursor: nextCursor,
          size: pageSize,
          options: effectiveOptions,
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setItems((prev) => {
        const seen = new Set(
          prev.map((it) =>
            canonicalizeItemKey(it.itemMainType, it.itemSubType, it.itemCode, it.itemOption),
          ),
        );
        const merged = [...prev];
        for (const it of res.items) {
          const key = canonicalizeItemKey(
            it.itemMainType,
            it.itemSubType,
            it.itemCode,
            it.itemOption,
          );
          if (!seen.has(key)) {
            seen.add(key);
            merged.push(it);
          }
        }
        return merged;
      });
      setHasNext(res.hasNext);
      setNextCursor(res.nextCursor);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : "載入更多失敗");
    } finally {
      if (!controller.signal.aborted) {
        setLoadingMore(false);
      }
    }
  }, [categoryParams, effectiveOptions, hasNext, loadingMore, nextCursor, pageSize, searchResolution, upstreamJob]);

  const sortedItems = useMemo(() => {
    const factor = sortDir === "ascending" ? 1 : -1;
    return items.toSorted((a, b) => {
      if (sortCol === "latestCreatedAt") {
        const ta = toEpochMs(a.latestCreatedAt);
        const tb = toEpochMs(b.latestCreatedAt);
        const va = Number.isFinite(ta) ? ta : 0;
        const vb = Number.isFinite(tb) ? tb : 0;
        return factor * (va - vb);
      }
      return factor * (a[sortCol] - b[sortCol]);
    });
  }, [items, sortCol, sortDir]);

  const selectCategory = useCallback((val: string | null) => {
    setSelectedCategory(val);
    setOptionFilters([]);
    setSubmittedMultiSearch(false);
    setItems([]);
    setHasNext(false);
    setNextCursor(null);
  }, []);

  const selectJob = useCallback((val: SpotlightJobId | null) => {
    setSelectedJob(val);
    // Avoid silent 0-result conflict with advanced option 11307 (要求職業)
    if (val !== null) {
      setOptionFilters((prev) => {
        const next = prev.filter((f) => f.code !== 11307);
        return next.length === prev.length ? prev : next;
      });
    }
    setItems([]);
    setHasNext(false);
    setNextCursor(null);
  }, []);

  const updateQueryText = useCallback((val: string) => {
    setQueryText(val);
    setPickedKoName(null);
    setSubmittedMultiSearch(false);
  }, []);

  const pickCandidate = useCallback((koName: string, zhTwName: string) => {
    setQueryText(zhTwName);
    setPickedKoName(koName);
    setSubmittedMultiSearch(false);
  }, []);

  const submitMultiSearch = useCallback(() => {
    if (!queryText.trim()) return;
    setPickedKoName(null);
    setSubmittedMultiSearch(true);
  }, [queryText]);

  return {
    status,
    categories,
    selectedCategory,
    selectCategory,
    selectedJob,
    effectiveJobId,
    selectJob,
    categoryParams,
    queryText,
    updateQueryText,
    pickCandidate,
    submitMultiSearch,
    searchResolution,
    optionFilters: effectiveOptions,
    setOptionFilters,
    sortedItems,
    hasNext,
    loading,
    loadingMore,
    error,
    sortCol,
    sortDir,
    setSort: (col: TableSortColumn, dir: SortDirection) => {
      setSortCol(col);
      setSortDir(dir);
    },
    reload: () => loadInitial(undefined, true),
    loadMore,
  };
}
