import { useState, useEffect, useCallback, useRef } from "react";
import type {
  BookmarkItem,
  BookmarksResponse,
  ContentTypeFilter,
  DateFieldMode,
  FacetsResponse,
  SortMode,
  StatsResponse,
} from "../lib/types";

export interface BookmarkFilters {
  q: string;
  from: string;
  to: string;
  dateField: DateFieldMode;
  author: string;
  type: ContentTypeFilter;
  topics: string[];
  sort: SortMode;
}

export const INITIAL_FILTERS: BookmarkFilters = {
  q: "",
  from: "",
  to: "",
  dateField: "bookmarked",
  author: "",
  type: "all",
  topics: [],
  sort: "bookmarked",
};

export function useBookmarks() {
  const [items, setItems] = useState<BookmarkItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(false);
  const [filters, setFilters] = useState<BookmarkFilters>(INITIAL_FILTERS);
  const [debouncedQ, setDebouncedQ] = useState("");
  const [highlightTerms, setHighlightTerms] = useState<string[]>([]);
  const [typeCounts, setTypeCounts] = useState<Record<ContentTypeFilter, number>>({
    all: 0,
    article: 0,
    image: 0,
    video: 0,
    link: 0,
  });
  const [topicCounts, setTopicCounts] = useState<Record<string, number>>({});
  const [refreshTick, setRefreshTick] = useState(0);
  const abortRef = useRef<AbortController | null>(null);

  // Debounce search text to avoid firing a network request on every single keystroke
  useEffect(() => {
    if (filters.q === "") {
      setDebouncedQ("");
      return;
    }
    const timer = setTimeout(() => setDebouncedQ(filters.q), 220);
    return () => clearTimeout(timer);
  }, [filters.q]);

  const fetchBookmarks = useCallback(async (p: number, f: BookmarkFilters, qValue: string) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    const effectiveSort: SortMode =
      f.sort === "relevance" && !qValue.trim() ? "bookmarked" : f.sort;

    const params = new URLSearchParams({
      q: qValue,
      from: f.from,
      to: f.to,
      dateField: f.dateField,
      author: f.author,
      type: f.type,
      sort: effectiveSort,
      page: String(p),
      limit: "20",
    });
    if (f.topics.length > 0) {
      params.set("topics", f.topics.join(","));
    }

    try {
      const res = await fetch(`/api/bookmarks?${params}`, { signal: controller.signal });
      const data: BookmarksResponse = await res.json();
      setItems(data.items);
      setTotal(data.total);
      setPage(data.page);
      setTotalPages(data.totalPages);
      setHighlightTerms(data.highlightTerms || []);
      if (data.typeCounts) setTypeCounts(data.typeCounts);
      if (data.topicCounts) setTopicCounts(data.topicCounts);
    } catch (e) {
      if ((e as Error).name !== "AbortError") {
        console.error("Failed to fetch bookmarks:", e);
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    fetchBookmarks(page, filters, debouncedQ);
  }, [
    page,
    debouncedQ,
    filters.from,
    filters.to,
    filters.dateField,
    filters.author,
    filters.type,
    filters.sort,
    filters.topics,
    refreshTick,
    fetchBookmarks,
  ]);

  const refresh = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  const updateFilters = useCallback((patch: Partial<BookmarkFilters>) => {
    setFilters((prev) => {
      const next = { ...prev, ...patch };
      // When switching between bookmarked/posted sort without explicit dateField override,
      // sync dateField to match so date filtering feels natural.
      if (patch.sort && !patch.dateField) {
        if (patch.sort === "posted") next.dateField = "posted";
        else if (patch.sort === "bookmarked") next.dateField = "bookmarked";
      }
      // If clearing query while sorted by relevance, return to default bookmarked sort
      if (patch.q !== undefined && !patch.q.trim() && next.sort === "relevance") {
        next.sort = "bookmarked";
      }
      return next;
    });
    setPage(1);
  }, []);

  const toggleTopic = useCallback((label: string) => {
    setFilters((prev) => {
      const exists = prev.topics.includes(label);
      return {
        ...prev,
        topics: exists ? prev.topics.filter((t) => t !== label) : [...prev.topics, label],
      };
    });
    setPage(1);
  }, []);

  const resetFilters = useCallback(() => {
    setFilters(INITIAL_FILTERS);
    setDebouncedQ("");
    setPage(1);
  }, []);

  const isFiltered = Boolean(
    filters.q.trim() ||
      filters.author.trim() ||
      filters.from ||
      filters.to ||
      filters.type !== "all" ||
      filters.topics.length > 0
  );

  return {
    items,
    total,
    page,
    totalPages,
    loading,
    filters,
    highlightTerms,
    typeCounts,
    topicCounts,
    isFiltered,
    updateFilters,
    toggleTopic,
    resetFilters,
    setPage,
    refresh,
  };
}

export function useFacets() {
  const [facets, setFacets] = useState<FacetsResponse | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    fetch("/api/bookmarks/facets")
      .then((r) => r.json())
      .then(setFacets)
      .catch(() => {});
  }, [refreshTick]);

  const refresh = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  return { facets, refresh };
}

export function useStats() {
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    setLoading(true);
    fetch("/api/stats")
      .then((r) => r.json())
      .then(setStats)
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [refreshTick]);

  const refresh = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  return { stats, loading, refresh };
}
