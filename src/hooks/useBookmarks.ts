import { useState, useEffect, useCallback, useRef } from "react";
import type {
  BookmarkItem,
  BookmarksResponse,
  ContentTypeFilter,
  DateFieldMode,
  FacetsResponse,
  ReadStatus,
  SortMode,
  StatsResponse,
} from "../lib/types";

export interface BookmarkFilters {
  q: string;
  matchMode: "bm25" | "all" | "hybrid";
  from: string;
  to: string;
  dateField: DateFieldMode;
  author: string;
  type: ContentTypeFilter;
  topics: string[];
  sort: SortMode;
  starred: boolean;
  hasNote: boolean;
  hasAiSummary: boolean;
  hasLearning: boolean;
  readStatus: "" | ReadStatus;
  customTag: string;
  collection: string;
  tweetId: string;
}

export const INITIAL_FILTERS: BookmarkFilters = {
  q: "",
  matchMode: "bm25",
  from: "",
  to: "",
  dateField: "bookmarked",
  author: "",
  type: "all",
  topics: [],
  sort: "bookmarked",
  starred: false,
  hasNote: false,
  hasAiSummary: false,
  hasLearning: false,
  readStatus: "",
  customTag: "",
  collection: "",
  tweetId: "",
};

export function useBookmarks() {
  const [items, setItems] = useState<BookmarkItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(false);
  const [filters, setFilters] = useState<BookmarkFilters>(INITIAL_FILTERS);
  const [debouncedQ, setDebouncedQ] = useState("");
  const [fallback, setFallback] = useState(false);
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

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(filters.q), filters.q === "" ? 0 : 220);
    return () => clearTimeout(timer);
  }, [filters.q]);

  const {
    from,
    to,
    dateField,
    author,
    type,
    sort,
    matchMode,
    topics,
    starred,
    hasNote,
    hasAiSummary,
    hasLearning,
    readStatus,
    customTag,
    collection,
    tweetId,
  } = filters;

  useEffect(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const effectiveSort: SortMode =
      sort === "relevance" && !debouncedQ.trim() ? "bookmarked" : sort;

    const params = new URLSearchParams({
      q: debouncedQ,
      from,
      to,
      dateField,
      author,
      type,
      sort: effectiveSort,
      match_mode: matchMode,
      page: String(page),
      limit: "20",
    });
    if (topics.length > 0) params.set("topics", topics.join(","));
    if (starred) params.set("starred", "1");
    if (hasNote) params.set("hasNote", "1");
    if (hasAiSummary) params.set("hasAiSummary", "1");
    if (hasLearning) params.set("hasLearning", "1");
    if (readStatus) params.set("readStatus", readStatus);
    if (customTag) params.set("customTag", customTag);
    if (collection) params.set("collection", collection);
    if (tweetId) params.set("tweetId", tweetId);

    void Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      setLoading(true);
      try {
        const res = await fetch(`/api/bookmarks?${params}`, { signal: controller.signal });
        const data: BookmarksResponse = await res.json();
        if (controller.signal.aborted) return;
        setItems(data.items);
        setTotal(data.total);
        setPage(data.page);
        setTotalPages(data.totalPages);
        setFallback(data.retrievalMode === "bm25_fallback");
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
    });

    return () => {
      controller.abort();
    };
  }, [
    page,
    debouncedQ,
    from,
    to,
    dateField,
    author,
    type,
    sort,
    matchMode,
    topics,
    starred,
    hasNote,
    hasAiSummary,
    hasLearning,
    readStatus,
    customTag,
    collection,
    tweetId,
    refreshTick,
  ]);

  const refresh = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  const patchBookmarkItem = useCallback((id: string, patch: Partial<BookmarkItem>) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  }, []);

  const updateFilters = useCallback((patch: Partial<BookmarkFilters>) => {
    setFilters((prev) => {
      const next = { ...prev, ...patch };
      if (patch.sort && !patch.dateField) {
        if (patch.sort === "posted") next.dateField = "posted";
        else if (patch.sort === "bookmarked") next.dateField = "bookmarked";
      }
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
      filters.topics.length > 0 ||
      filters.starred ||
      filters.hasNote ||
      filters.hasAiSummary ||
      filters.hasLearning ||
      filters.readStatus ||
      filters.customTag ||
      filters.collection ||
      filters.tweetId
  );

  return {
    items,
    total,
    page,
    totalPages,
    loading,
    filters,
    highlightTerms,
    fallback,
    typeCounts,
    topicCounts,
    isFiltered,
    updateFilters,
    toggleTopic,
    resetFilters,
    setPage,
    refresh,
    patchBookmarkItem,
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
  const [loading, setLoading] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/stats")
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled) setStats(d);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshTick]);

  const refresh = useCallback(() => {
    setLoading(true);
    setRefreshTick((t) => t + 1);
  }, []);

  return { stats, loading, refresh };
}
