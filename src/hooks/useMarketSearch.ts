import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FALLBACK_CATEGORY_TREE,
  mergeCategoryTree,
  resolveCategoryApiParams,
} from "../../shared/categories.ts";
import type { SelectedOptionFilter } from "../../shared/optionCodes.ts";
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

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

export function useMarketSearch(dict: BilingualDictionary) {
  const [status, setStatus] = useState<MarketStatus | null>(null);
  const [categories, setCategories] = useState<CategoryNode[]>(FALLBACK_CATEGORY_TREE);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [queryText, setQueryText] = useState("");
  const [pickedKoName, setPickedKoName] = useState<string | null>(null);
  const [submittedMultiSearch, setSubmittedMultiSearch] = useState(false);
  const [optionFilters, setOptionFilters] = useState<SelectedOptionFilter[]>([]);
  const [pageSize, setPageSize] = useState(20);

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
  } = categoryParams;

  const searchResolution = useMemo(() => {
    if (pickedKoName) {
      return { mode: "direct" as const, apiName: pickedKoName, candidates: [], totalMatches: 1 };
    }
    if (!queryText.trim()) {
      return EMPTY_RESOLUTION;
    }
    return dict.resolveSearch(queryText, 20);
  }, [dict, pickedKoName, queryText]);

  const effectiveOptions = useMemo(
    () => (supportsOptionFilters ? optionFilters : []),
    [supportsOptionFilters, optionFilters],
  );

  const apiName = searchResolution.mode === "direct" ? searchResolution.apiName : undefined;
  const isCandidateMode = searchResolution.mode === "candidates";

  const loadInitial = useCallback(
    async (externalSignal?: AbortSignal) => {
      activeControllerRef.current?.abort();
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

      if (isCandidateMode && !submittedMultiSearch) {
        // REQ-01: keep current list visible while typing ambiguous keyword; dropdown shows options.
        setLoading(false);
        return;
      }

      setLoading(true);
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
          for (let i = 0; i < topCandidates.length; i += 2) {
            if (controller.signal.aborted) return;
            const slice = topCandidates.slice(i, i + 2);
            const chunk = await Promise.all(
              slice.map((cand) =>
                fetchGroupedItems(
                  {
                    itemCategory,
                    itemMainType,
                    itemSubType,
                    itemName: cand.koName,
                    size: 10,
                    options: effectiveOptions,
                  },
                  controller.signal,
                ).catch((err) => {
                  if (isAbortError(err)) throw err;
                  return { size: 0, hasNext: false, nextCursor: null, items: [] as GroupedItem[] };
                }),
              ),
            );
            batches.push(...chunk);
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
            size: pageSize,
            options: effectiveOptions,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setItems(res.items);
        setHasNext(res.hasNext);
        setNextCursor(res.nextCursor);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "查詢市場資料失敗");
        setItems([]);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    },
    [
      apiName,
      effectiveOptions,
      isCandidateMode,
      itemCategory,
      itemMainType,
      itemSubType,
      pageSize,
      requiresSubtype,
      searchResolution.candidates,
      submittedMultiSearch,
    ],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadInitial(controller.signal);
    return () => controller.abort();
  }, [loadInitial]);

  const loadMore = useCallback(async () => {
    if (!hasNext || !nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await fetchGroupedItems({
        itemCategory: categoryParams.itemCategory,
        itemMainType: categoryParams.itemMainType,
        itemSubType: categoryParams.itemSubType,
        itemName: searchResolution.mode === "direct" ? searchResolution.apiName : undefined,
        cursor: nextCursor,
        size: pageSize,
        options: effectiveOptions,
      });
      setItems((prev) => [...prev, ...res.items]);
      setHasNext(res.hasNext);
      setNextCursor(res.nextCursor);
    } catch (err) {
      if (isAbortError(err)) return;
      setError(err instanceof Error ? err.message : "載入更多失敗");
    } finally {
      setLoadingMore(false);
    }
  }, [categoryParams, effectiveOptions, hasNext, loadingMore, nextCursor, pageSize, searchResolution]);

  const sortedItems = useMemo(() => {
    const factor = sortDir === "ascending" ? 1 : -1;
    return items.toSorted((a, b) => {
      if (sortCol === "latestCreatedAt") {
        return factor * (Number(a.latestCreatedAt) - Number(b.latestCreatedAt));
      }
      return factor * (a[sortCol] - b[sortCol]);
    });
  }, [items, sortCol, sortDir]);

  const toggleSort = useCallback(
    (col: TableSortColumn) => {
      if (col === sortCol) {
        setSortDir((d) => (d === "ascending" ? "descending" : "ascending"));
      } else {
        setSortCol(col);
        setSortDir("ascending");
      }
    },
    [sortCol],
  );

  const selectCategory = useCallback((val: string | null) => {
    setSelectedCategory(val);
    setOptionFilters([]);
    setSubmittedMultiSearch(false);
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
    categoryParams,
    queryText,
    updateQueryText,
    pickCandidate,
    submitMultiSearch,
    searchResolution,
    optionFilters,
    setOptionFilters,
    pageSize,
    setPageSize,
    sortedItems,
    hasNext,
    loading,
    loadingMore,
    error,
    sortCol,
    sortDir,
    toggleSort,
    setSort: (col: TableSortColumn, dir: SortDirection) => {
      setSortCol(col);
      setSortDir(dir);
    },
    reload: () => loadInitial(),
    loadMore,
  };
}
