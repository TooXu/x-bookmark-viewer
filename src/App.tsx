import { useState, useCallback, useEffect, lazy, Suspense } from "react";
import { Bookmark, BarChart3, Brain, SearchX, RotateCcw } from "lucide-react";
import { FilterBar } from "./components/FilterBar";
import { BookmarkCard } from "./components/BookmarkCard";
import { Pagination } from "./components/Pagination";
import { ImageOverlay } from "./components/ImageOverlay";
import { SyncStatusBadge } from "./components/SyncStatusBadge";
import { useBookmarks, useFacets, useStats } from "./hooks/useBookmarks";

const StatsPanel = lazy(() =>
  import("./components/StatsPanel").then((m) => ({ default: m.StatsPanel }))
);
const KnowledgePanel = lazy(() =>
  import("./components/KnowledgePanel").then((m) => ({ default: m.KnowledgePanel }))
);

type View = "feed" | "knowledge" | "stats";

const QUICK_SUGGESTIONS = [
  { label: "AI 工作流", q: "AI 工作流" },
  { label: "Claude Skills", q: "skills" },
  { label: "GitHub 开源", q: "domain:github.com" },
  { label: "VPS 运维", q: "VPS" },
];

export default function App() {
  const [view, setView] = useState<View>("feed");
  const [overlayUrl, setOverlayUrl] = useState<string | null>(null);
  const {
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
    refresh: refreshBookmarks,
    patchBookmarkItem,
  } = useBookmarks();
  const { facets, refresh: refreshFacets } = useFacets();
  const { stats, loading: statsLoading, refresh: refreshStats } = useStats();

  const learningUiEnabled = Boolean(facets?.learningUiEnabled);

  const handleSyncComplete = useCallback(() => {
    refreshBookmarks();
    refreshFacets();
    refreshStats();
  }, [refreshBookmarks, refreshFacets, refreshStats]);

  const handleKnowledgeMutated = useCallback(() => {
    refreshFacets();
  }, [refreshFacets]);

  const handleJumpToBookmark = useCallback(
    (tweetId: string) => {
      resetFilters();
      updateFilters({ tweetId });
      setView("feed");
      window.scrollTo({ top: 0, behavior: "smooth" });
    },
    [resetFilters, updateFilters]
  );

  const onImageClick = useCallback((url: string) => setOverlayUrl(url), []);
  const onCloseOverlay = useCallback(() => setOverlayUrl(null), []);

  const topicList = facets?.topics.map((t) => t.label) || Object.keys(topicCounts);

  // Keyboard shortcuts: '/' or Cmd/Ctrl+K focuses search, arrows paginate
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput = Boolean(target?.closest("input, textarea, select"));

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && view === "feed") {
        e.preventDefault();
        document.getElementById("bookmark-search-input")?.focus();
        return;
      }
      if (e.key === "/" && !inInput && view === "feed") {
        e.preventDefault();
        document.getElementById("bookmark-search-input")?.focus();
        return;
      }
      if (e.key === "ArrowLeft" && !inInput && !overlayUrl && view === "feed" && page > 1) {
        setPage(page - 1);
      }
      if (e.key === "ArrowRight" && !inInput && !overlayUrl && view === "feed" && page < totalPages) {
        setPage(page + 1);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [view, page, totalPages, overlayUrl, setPage]);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Header */}
      <header className="sticky top-0 z-20 bg-white/90 backdrop-blur-md border-b border-slate-200/80 pt-[env(safe-area-inset-top)]">
        <div className="max-w-3xl mx-auto px-3 sm:px-4 h-14 flex items-center gap-2 sm:gap-3">
          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-xs shrink-0">
              <Bookmark size={16} />
            </div>
            <div className="flex items-baseline gap-1.5 sm:gap-2 min-w-0">
              <h1 className="text-sm sm:text-base font-semibold text-slate-900 tracking-tight whitespace-nowrap">
                X Bookmarks
              </h1>
              {view === "feed" && (
                <span className="text-xs font-medium text-slate-500 tabular-nums shrink-0 whitespace-nowrap">
                  {total}
                  <span className="hidden sm:inline"> 条</span>
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 ml-auto shrink-0">
            <SyncStatusBadge onSyncComplete={handleSyncComplete} />
            <nav aria-label="视图切换" className="inline-flex rounded-xl bg-slate-100 p-1 shrink-0">
              <button
                type="button"
                onClick={() => setView("feed")}
                className={`h-8 flex items-center gap-1 sm:gap-1.5 px-2 sm:px-3 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30 ${
                  view === "feed"
                    ? "bg-white text-blue-700 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <Bookmark size={13} className="shrink-0" /> 书签流
              </button>
              {learningUiEnabled && (
                <button
                  type="button"
                  onClick={() => setView("knowledge")}
                  className={`h-8 flex items-center gap-1 sm:gap-1.5 px-2 sm:px-3 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-500/30 ${
                    view === "knowledge"
                      ? "bg-white text-violet-700 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <Brain size={13} className="shrink-0" /> 知识决策
                </button>
              )}
              <button
                type="button"
                onClick={() => setView("stats")}
                className={`h-8 flex items-center gap-1 sm:gap-1.5 px-2 sm:px-3 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30 ${
                  view === "stats"
                    ? "bg-white text-blue-700 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <BarChart3 size={13} className="shrink-0" /> 统计
              </button>
            </nav>
          </div>
        </div>
      </header>

      {/* Filters (feed only) */}
      {view === "feed" && (
        <FilterBar
          filters={filters}
          hybridAvailable={facets?.hybridAvailable}
          fallback={fallback}
          total={total}
          loading={loading}
          isFiltered={isFiltered}
          authors={facets?.authors || []}
          topicList={topicList}
          typeCounts={typeCounts}
          topicCounts={topicCounts}
          customTags={facets?.customTags || []}
          collections={facets?.collections || []}
          knowledgeCounts={facets?.knowledgeCounts}
          learningUiEnabled={learningUiEnabled}
          onChange={updateFilters}
          onToggleTopic={toggleTopic}
          onReset={resetFilters}
          onCollectionsChanged={() => {
            refreshFacets();
            refreshBookmarks();
          }}
        />
      )}

      {/* Content */}
      <main className="max-w-3xl mx-auto px-3 sm:px-4 py-3 sm:py-3.5 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {view === "feed" ? (
          <>
            {loading && items.length === 0 ? (
              <div className="flex justify-center py-20">
                <div className="w-7 h-7 border-2 border-slate-200 border-t-blue-600 rounded-full animate-spin" />
              </div>
            ) : items.length === 0 ? (
              <div className="bg-white border border-slate-200/90 rounded-2xl py-14 px-6 text-center shadow-xs">
                <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto mb-3">
                  <SearchX size={22} />
                </div>
                <h3 className="text-base font-semibold text-slate-900 mb-1">
                  没有找到匹配的书签
                </h3>
                <p className="text-sm text-slate-500 mb-4">
                  可以放宽时间范围、取消部分主题或知识筛选条件，或尝试更简短的关键词
                </p>
                {isFiltered && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="inline-flex items-center gap-1.5 h-9 px-4 rounded-xl bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 cursor-pointer transition-colors mb-5"
                  >
                    <RotateCcw size={14} /> 清除全部筛选条件
                  </button>
                )}
                <div className="flex flex-wrap justify-center gap-1.5 pt-3 border-t border-slate-100">
                  <span className="text-xs text-slate-400 self-center mr-1">试试搜索:</span>
                  {QUICK_SUGGESTIONS.map((s) => (
                    <button
                      key={s.q}
                      type="button"
                      onClick={() => {
                        resetFilters();
                        updateFilters({ q: s.q });
                      }}
                      className="px-2.5 py-1 rounded-full text-xs bg-slate-100 text-slate-700 hover:bg-blue-50 hover:text-blue-700 cursor-pointer transition-colors"
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div
                className={`space-y-3 transition-opacity duration-150 ${
                  loading ? "opacity-60" : "opacity-100"
                }`}
              >
                {items.map((bm) => (
                  <BookmarkCard
                    key={bm.id}
                    bm={bm}
                    sort={filters.sort}
                    highlightTerms={highlightTerms}
                    activeTopics={filters.topics}
                    allCollections={facets?.collections || []}
                    allCustomTags={facets?.customTags || []}
                    learningUiEnabled={learningUiEnabled}
                    onTopicClick={toggleTopic}
                    onCustomTagClick={(tag) => updateFilters({ customTag: tag })}
                    onCollectionClick={(colId) => updateFilters({ collection: colId })}
                    onOpenLearningTab={() => setView("knowledge")}
                    onPatched={patchBookmarkItem}
                    onKnowledgeMutated={handleKnowledgeMutated}
                    onImageClick={onImageClick}
                  />
                ))}
              </div>
            )}
            <Pagination page={page} totalPages={totalPages} onPage={setPage} />
          </>
        ) : view === "knowledge" && learningUiEnabled ? (
          <Suspense
            fallback={
              <div className="flex justify-center py-20">
                <div className="w-7 h-7 border-2 border-slate-200 border-t-violet-600 rounded-full animate-spin" />
              </div>
            }
          >
            <KnowledgePanel
              onJumpToBookmark={handleJumpToBookmark}
              onKnowledgeChanged={() => {
                refreshBookmarks();
                refreshFacets();
              }}
            />
          </Suspense>
        ) : (
          <>
            {statsLoading ? (
              <div className="flex justify-center py-20">
                <div className="w-7 h-7 border-2 border-slate-200 border-t-blue-600 rounded-full animate-spin" />
              </div>
            ) : stats ? (
              <Suspense
                fallback={
                  <div className="flex justify-center py-20">
                    <div className="w-7 h-7 border-2 border-slate-200 border-t-blue-600 rounded-full animate-spin" />
                  </div>
                }
              >
                <StatsPanel stats={stats} />
              </Suspense>
            ) : (
              <div className="text-center py-20 text-slate-500">Failed to load stats</div>
            )}
          </>
        )}
      </main>

      <ImageOverlay url={overlayUrl} onClose={onCloseOverlay} />
    </div>
  );
}
