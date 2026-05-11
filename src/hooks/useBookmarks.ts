import { useState, useEffect, useCallback } from "react";
import type { BookmarkItem, BookmarksResponse, StatsResponse } from "../lib/types";

export function useBookmarks() {
  const [items, setItems] = useState<BookmarkItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(false);
  const [filters, setFilters] = useState({ q: "", from: "", to: "", author: "" });

  const fetchBookmarks = useCallback(async (p: number, f: typeof filters) => {
    setLoading(true);
    const params = new URLSearchParams({
      q: f.q,
      from: f.from,
      to: f.to,
      author: f.author,
      page: String(p),
      limit: "20",
    });
    try {
      const res = await fetch(`/api/bookmarks?${params}`);
      const data: BookmarksResponse = await res.json();
      setItems(data.items);
      setTotal(data.total);
      setPage(data.page);
      setTotalPages(data.totalPages);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchBookmarks(page, filters);
  }, [page, filters, fetchBookmarks]);

  const updateFilters = (f: Partial<typeof filters>) => {
    setFilters(prev => ({ ...prev, ...f }));
    setPage(1);
  };

  return { items, total, page, totalPages, loading, filters, updateFilters, setPage };
}

export function useStats() {
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setLoading(true);
    fetch("/api/stats")
      .then(r => r.json())
      .then(setStats)
      .finally(() => setLoading(false));
  }, []);

  return { stats, loading };
}
