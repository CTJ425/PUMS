import { useCallback, useEffect, useMemo, useState } from "react";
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

export function useMarketSearch(dict: BilingualDictionary) {
  const [status, setStatus] = useState<MarketStatus | null>(null);
  const [categories, setCategories] = useState<CategoryNode[]>(FALLBACK_CATEGORY_TREE);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [queryText, setQueryText] = useState("");
  const [pickedKoName, setPickedKoName] = useState<string | null>(null);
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

  const loadInitial = useCallback(async () => {
    if (requiresSubtype) {
      setItems([]);
      setHasNext(false);
      setNextCursor(null);
      setError(null);
      return;
    }
    if (isCandidateMode) {
      // Wait for user to click a candidate chip (matching official UX)
      setItems([]);
      setHasNext(false);
      setNextCursor(null);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetchGroupedItems({
        itemCategory,
        itemMainType,
        itemSubType,
        itemName: apiName,
        size: pageSize,
        options: effectiveOptions,
      });
      setItems(res.items);
      setHasNext(res.hasNext);
      setNextCursor(res.nextCursor);
    } catch (err) {
      setError(err instanceof Error ? err.message : "查詢市場資料失敗");
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [
    apiName,
    effectiveOptions,
    isCandidateMode,
    itemCategory,
    itemMainType,
    itemSubType,
    pageSize,
    requiresSubtype,
  ]);

  useEffect(() => {
    void loadInitial();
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
  }, []);

  const updateQueryText = useCallback((val: string) => {
    setQueryText(val);
    setPickedKoName(null);
  }, []);

  const pickCandidate = useCallback((koName: string, zhTwName: string) => {
    setQueryText(zhTwName);
    setPickedKoName(koName);
  }, []);

  return {
    status,
    categories,
    selectedCategory,
    selectCategory,
    categoryParams,
    queryText,
    updateQueryText,
    pickCandidate,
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
    reload: loadInitial,
    loadMore,
  };
}
