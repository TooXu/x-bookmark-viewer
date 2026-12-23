import { useState, useRef, useEffect } from "react";
import {
  Search,
  X,
  HelpCircle,
  Layers,
  FileText,
  Image,
  Video,
  Link2,
  Tag,
  RotateCcw,
  Loader2,
  SlidersHorizontal,
} from "lucide-react";
import type { AuthorFacet, ContentTypeFilter } from "../lib/types";
import type { BookmarkFilters } from "../hooks/useBookmarks";
import { SortSelect } from "./SortSelect";
import { AuthorCombobox } from "./AuthorCombobox";
import { DateRangePicker } from "./DateRangePicker";

interface Props {
  filters: BookmarkFilters;
  total: number;
  loading: boolean;
  isFiltered: boolean;
  authors: AuthorFacet[];
  topicList: string[];
  typeCounts: Record<ContentTypeFilter, number>;
  topicCounts: Record<string, number>;
  onChange: (patch: Partial<BookmarkFilters>) => void;
  onToggleTopic: (topic: string) => void;
  onReset: () => void;
}

const CONTENT_TABS: { id: ContentTypeFilter; label: string; icon: typeof Layers }[] = [
  { id: "all", label: "全部", icon: Layers },
  { id: "article", label: "长文", icon: FileText },
  { id: "image", label: "图片", icon: Image },
  { id: "video", label: "视频", icon: Video },
  { id: "link", label: "外链", icon: Link2 },
];

const SYNTAX_EXAMPLES = [
  { query: "AI 工作流", desc: "空格分隔，同时包含两个词（AND）" },
  { query: "agent -广告", desc: "前缀 - 排除包含该词的结果" },
  { query: '"Loop Engineering"', desc: "双引号精确匹配完整短语" },
  { query: "domain:github.com", desc: "限定外链域名（如 github.com）" },
  { query: "author:dotey", desc: "在搜索框内直接限定作者" },
];

export function FilterBar({
  filters,
  total,
  loading,
  isFiltered,
  authors,
  topicList,
  typeCounts,
  topicCounts,
  onChange,
  onToggleTopic,
  onReset,
}: Props) {
  const [helpOpen, setHelpOpen] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const helpRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Count secondary filters hidden in the collapsible mobile drawer
  const mobileSecondaryCount =
    (filters.author.trim() ? 1 : 0) +
    (filters.from || filters.to ? 1 : 0) +
    (filters.sort !== "bookmarked" ? 1 : 0) +
    filters.topics.length;

  useEffect(() => {
    if (!helpOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (helpRef.current && !helpRef.current.contains(e.target as Node)) {
        setHelpOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setHelpOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [helpOpen]);

  const applySyntaxExample = (q: string) => {
    onChange({ q });
    setHelpOpen(false);
    searchInputRef.current?.focus();
  };

  return (
    <section
      aria-label="书签搜索与筛选"
      className="max-w-3xl mx-auto px-3 sm:px-4 pt-3 sm:pt-4 pb-1 space-y-2.5"
    >
      {/* Main Filter Dock Card */}
      <div className="bg-white border border-slate-200/90 rounded-2xl shadow-sm shadow-slate-900/[0.03] p-3 sm:p-3.5 space-y-2.5 sm:space-y-3">
        {/* Row 1: Search (+ Mobile filter toggle on <sm; + Author & Sort inline on sm+) */}
        <div className="flex flex-col sm:flex-row gap-2 sm:gap-2.5 items-stretch sm:items-center">
          <div className="flex items-center gap-2 flex-1 min-w-0">
            {/* Command Search Input (16px font on mobile prevents iOS Safari auto-zoom) */}
            <div className="relative flex-1 min-w-0">
              <div className="h-11 sm:h-10 rounded-xl border border-slate-200 bg-slate-50/70 focus-within:bg-white focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-500/20 px-3 flex items-center gap-2 transition-colors duration-150">
                {loading && filters.q ? (
                  <Loader2 size={16} className="text-blue-600 animate-spin shrink-0" />
                ) : (
                  <Search size={16} className="text-slate-400 shrink-0" />
                )}
                <input
                  ref={searchInputRef}
                  id="bookmark-search-input"
                  type="search"
                  enterKeyHint="search"
                  aria-label="搜索书签"
                  placeholder="搜索书签、长文、外链…"
                  value={filters.q}
                  onChange={(e) => onChange({ q: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      if (filters.q) onChange({ q: "" });
                      else searchInputRef.current?.blur();
                    }
                  }}
                  className="flex-1 min-w-0 bg-transparent text-base sm:text-sm text-slate-900 placeholder:text-slate-400 outline-none [&::-webkit-search-cancel-button]:hidden"
                />

                {filters.q ? (
                  <button
                    type="button"
                    onClick={() => {
                      onChange({ q: "" });
                      searchInputRef.current?.focus();
                    }}
                    aria-label="清空搜索词"
                    className="p-1.5 sm:p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors"
                  >
                    <X size={15} />
                  </button>
                ) : (
                  <kbd
                    title="按 / 或 ⌘K 快速搜索"
                    className="hidden sm:inline-flex items-center px-1.5 py-0.5 text-[11px] font-medium text-slate-400 bg-white border border-slate-200 rounded-md select-none"
                  >
                    /
                  </kbd>
                )}

                {/* Search syntax help button */}
                <div ref={helpRef} className="relative flex items-center">
                  <button
                    type="button"
                    onClick={() => setHelpOpen((o) => !o)}
                    aria-label="搜索语法说明"
                    aria-expanded={helpOpen}
                    className={`p-1.5 sm:p-1 rounded-md cursor-pointer transition-colors ${
                      helpOpen
                        ? "bg-blue-50 text-blue-600"
                        : "text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    <HelpCircle size={15} />
                  </button>

                  {helpOpen && (
                    <div className="absolute right-0 top-9 w-[min(18rem,calc(100vw-2.5rem))] rounded-xl bg-white border border-slate-200/90 shadow-lg shadow-slate-900/5 p-3 z-30 animate-pop-in">
                      <div className="text-xs font-semibold text-slate-900 mb-2">
                        高级搜索语法（点击试用）
                      </div>
                      <div className="space-y-1.5">
                        {SYNTAX_EXAMPLES.map((ex) => (
                          <button
                            key={ex.query}
                            type="button"
                            onClick={() => applySyntaxExample(ex.query)}
                            className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-slate-50 cursor-pointer transition-colors group"
                          >
                            <div className="text-xs font-mono font-medium text-blue-600 group-hover:text-blue-700">
                              {ex.query}
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5">{ex.desc}</div>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Mobile-only collapsible filters trigger (keeps first screen clean!) */}
            <button
              type="button"
              onClick={() => setMobileFiltersOpen((o) => !o)}
              aria-expanded={mobileFiltersOpen}
              aria-label="展开或收起更多筛选条件"
              className={`sm:hidden h-11 px-3 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors ${
                mobileFiltersOpen || mobileSecondaryCount > 0
                  ? "bg-blue-50 border-blue-200 text-blue-700"
                  : "bg-white border-slate-200 text-slate-700 hover:bg-slate-50"
              }`}
            >
              <SlidersHorizontal size={15} />
              <span>筛选</span>
              {mobileSecondaryCount > 0 && (
                <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-blue-600 text-white text-[10px] font-semibold inline-flex items-center justify-center tabular-nums">
                  {mobileSecondaryCount}
                </span>
              )}
            </button>
          </div>

          {/* Desktop inline Author + Sort; Mobile shows inside collapsible panel */}
          <div className={`${mobileFiltersOpen ? "grid grid-cols-1 gap-2" : "hidden"} sm:contents`}>
            <AuthorCombobox
              value={filters.author}
              authors={authors}
              onChange={(author) => onChange({ author })}
            />
            <SortSelect
              value={filters.sort}
              hasQuery={Boolean(filters.q.trim())}
              onChange={(sort) => onChange({ sort })}
            />
          </div>
        </div>

        {/* Row 2: Horizontally swipeable Content Type Tabs + Date Range Picker */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pt-0.5">
          <div
            role="tablist"
            aria-label="内容类型筛选"
            className="flex items-center gap-0.5 bg-slate-100/90 p-1 rounded-xl overflow-x-auto no-scrollbar max-w-full"
          >
            {CONTENT_TABS.map((tab) => {
              const Icon = tab.icon;
              const active = filters.type === tab.id;
              const count = typeCounts[tab.id] ?? 0;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onChange({ type: tab.id })}
                  className={`h-8 sm:h-7 px-2.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30 ${
                    active
                      ? "bg-white text-blue-700 shadow-xs"
                      : "text-slate-600 hover:text-slate-900 hover:bg-white/60"
                  }`}
                >
                  <Icon
                    size={13}
                    className={active ? "text-blue-600 shrink-0" : "text-slate-400 shrink-0"}
                  />
                  <span>{tab.label}</span>
                  <span
                    className={`tabular-nums text-[11px] px-1.5 py-0.2 rounded-full ${
                      active ? "bg-blue-50 text-blue-700" : "text-slate-400"
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className={`${mobileFiltersOpen ? "block" : "hidden"} sm:block shrink-0`}>
            <DateRangePicker
              from={filters.from}
              to={filters.to}
              dateField={filters.dateField}
              onChange={onChange}
            />
          </div>
        </div>

        {/* Row 3: Topic Pills (collapsible on mobile, always visible on desktop) */}
        {topicList.length > 0 && (
          <div
            className={`${
              mobileFiltersOpen ? "flex" : "hidden"
            } sm:flex items-start gap-2 pt-2.5 border-t border-slate-100`}
          >
            <span
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 h-7 shrink-0"
              title="可多选组合缩小范围"
            >
              <Tag size={13} className="text-slate-400" />
              主题
            </span>
            <div className="flex flex-wrap gap-1.5">
              {topicList.map((label) => {
                const active = filters.topics.includes(label);
                const count = topicCounts[label] ?? 0;
                const dimmed = !active && count === 0;
                return (
                  <button
                    key={label}
                    type="button"
                    disabled={dimmed}
                    aria-pressed={active}
                    onClick={() => onToggleTopic(label)}
                    className={`h-8 sm:h-7 px-2.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 border cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30 disabled:opacity-35 disabled:cursor-default ${
                      active
                        ? "bg-blue-600 border-blue-600 text-white shadow-xs"
                        : "bg-slate-50/80 border-slate-200/80 text-slate-700 hover:bg-slate-100 hover:border-slate-300"
                    }`}
                  >
                    <span>{label}</span>
                    <span
                      className={`tabular-nums text-[11px] ${
                        active ? "text-blue-100" : "text-slate-400"
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Active Filter Summary Strip */}
      {isFiltered && (
        <div className="flex flex-wrap items-center gap-1.5 px-1 text-xs">
          <span className="text-slate-600 font-medium tabular-nums mr-1">
            匹配 {total} 条
          </span>

          {filters.q.trim() && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-50 border border-blue-200 text-blue-700">
              关键词: {filters.q.trim()}
              <button
                type="button"
                aria-label="移除关键词筛选"
                onClick={() => onChange({ q: "" })}
                className="hover:text-blue-900 cursor-pointer"
              >
                <X size={12} />
              </button>
            </span>
          )}

          {filters.author.trim() && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-50 border border-blue-200 text-blue-700">
              作者: @{filters.author.trim()}
              <button
                type="button"
                aria-label="移除作者筛选"
                onClick={() => onChange({ author: "" })}
                className="hover:text-blue-900 cursor-pointer"
              >
                <X size={12} />
              </button>
            </span>
          )}

          {filters.type !== "all" && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-50 border border-blue-200 text-blue-700">
              类型: {CONTENT_TABS.find((t) => t.id === filters.type)?.label}
              <button
                type="button"
                aria-label="移除类型筛选"
                onClick={() => onChange({ type: "all" })}
                className="hover:text-blue-900 cursor-pointer"
              >
                <X size={12} />
              </button>
            </span>
          )}

          {filters.topics.map((topic) => (
            <span
              key={topic}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-50 border border-blue-200 text-blue-700"
            >
              主题: {topic}
              <button
                type="button"
                aria-label={`移除主题 ${topic}`}
                onClick={() => onToggleTopic(topic)}
                className="hover:text-blue-900 cursor-pointer"
              >
                <X size={12} />
              </button>
            </span>
          ))}

          {(filters.from || filters.to) && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-50 border border-blue-200 text-blue-700 tabular-nums">
              {filters.dateField === "posted" ? "发布" : "收藏"}: {filters.from || "最早"} ~{" "}
              {filters.to || "至今"}
              <button
                type="button"
                aria-label="移除日期筛选"
                onClick={() => onChange({ from: "", to: "" })}
                className="hover:text-blue-900 cursor-pointer"
              >
                <X size={12} />
              </button>
            </span>
          )}

          <button
            type="button"
            onClick={onReset}
            className="ml-auto inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-200/60 cursor-pointer transition-colors"
          >
            <RotateCcw size={12} />
            重置全部
          </button>
        </div>
      )}
    </section>
  );
}
