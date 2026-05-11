import { useState, useCallback, useEffect } from "react";
import { Bookmark, BarChart3 } from "lucide-react";
import { FilterBar } from "./components/FilterBar";
import { BookmarkCard } from "./components/BookmarkCard";
import { Pagination } from "./components/Pagination";
import { StatsPanel } from "./components/StatsPanel";
import { ImageOverlay } from "./components/ImageOverlay";
import { DetailDrawer } from "./components/DetailDrawer";
import { useBookmarks, useStats } from "./hooks/useBookmarks";
import type { BookmarkItem } from "./lib/types";

type View = "feed" | "stats";

export default function App() {
  const [view, setView] = useState<View>("feed");
  const [overlayUrl, setOverlayUrl] = useState<string | null>(null);
  const [selectedBm, setSelectedBm] = useState<BookmarkItem | null>(null);
  const { items, total, page, totalPages, loading, filters, updateFilters, setPage } = useBookmarks();
  const { stats, loading: statsLoading } = useStats();

  const onImageClick = useCallback((url: string) => setOverlayUrl(url), []);
  const onCloseOverlay = useCallback(() => setOverlayUrl(null), []);
  const onSelectBm = useCallback((bm: BookmarkItem) => setSelectedBm(bm), []);
  const onCloseDrawer = useCallback(() => setSelectedBm(null), []);

  // Keyboard shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "/" && document.activeElement === document.body && view === "feed") {
        e.preventDefault();
        document.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
      }
      if (e.key === "ArrowLeft" && !(e.target as HTMLElement).closest("input") && page > 1) {
        setPage(page - 1);
      }
      if (e.key === "ArrowRight" && !(e.target as HTMLElement).closest("input") && page < totalPages) {
        setPage(page + 1);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [view, page, totalPages, setPage]);

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header */}
      <header className="sticky top-0 z-10 bg-white border-b border-gray-200 px-6 py-3 flex items-center gap-4 flex-wrap">
        <div className="flex items-center gap-2">
          <Bookmark size={20} className="text-blue-600" />
          <h1 className="text-lg font-semibold text-gray-900">X Bookmarks</h1>
          {view === "feed" && (
            <span className="text-sm text-gray-400 ml-1">· {total} bookmarks</span>
          )}
        </div>
        <nav className="flex gap-1 ml-auto">
          <button
            onClick={() => setView("feed")}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-md border transition-colors ${
              view === "feed"
                ? "bg-blue-50 border-blue-300 text-blue-700"
                : "border-gray-200 text-gray-600 hover:bg-gray-100"
            }`}
          >
            <Bookmark size={14} /> Feed
          </button>
          <button
            onClick={() => setView("stats")}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-md border transition-colors ${
              view === "stats"
                ? "bg-blue-50 border-blue-300 text-blue-700"
                : "border-gray-200 text-gray-600 hover:bg-gray-100"
            }`}
          >
            <BarChart3 size={14} /> Stats
          </button>
        </nav>
      </header>

      {/* Filters (feed only) */}
      {view === "feed" && <FilterBar filters={filters} onChange={updateFilters} />}

      {/* Content */}
      <main className="max-w-2xl mx-auto px-4 py-4">
        {view === "feed" ? (
          <>
            {loading ? (
              <div className="flex justify-center py-20">
                <div className="w-7 h-7 border-2 border-gray-200 border-t-blue-500 rounded-full animate-spin" />
              </div>
            ) : items.length === 0 ? (
              <div className="text-center py-20 text-gray-400">
                <h3 className="text-lg mb-2">No bookmarks found</h3>
                <p className="text-sm">Try a different search or filter</p>
              </div>
            ) : (
              <div className="space-y-3">
                {items.map(bm => (
                  <BookmarkCard key={bm.id} bm={bm} onImageClick={onImageClick} onSelect={onSelectBm} />
                ))}
              </div>
            )}
            <Pagination page={page} totalPages={totalPages} onPage={setPage} />
          </>
        ) : (
          <>
            {statsLoading ? (
              <div className="flex justify-center py-20">
                <div className="w-7 h-7 border-2 border-gray-200 border-t-blue-500 rounded-full animate-spin" />
              </div>
            ) : stats ? (
              <StatsPanel stats={stats} />
            ) : (
              <div className="text-center py-20 text-gray-400">Failed to load stats</div>
            )}
          </>
        )}
      </main>

      <ImageOverlay url={overlayUrl} onClose={onCloseOverlay} />
      <DetailDrawer bm={selectedBm} onClose={onCloseDrawer} onImageClick={onImageClick} />
    </div>
  );
}
