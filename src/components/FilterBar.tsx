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
  Star,
  StickyNote,
  Folder,
  FolderPlus,
  Hash,
  Brain,
  Sparkles,
  Trash2,
  Check,
} from "lucide-react";
import type {
  AuthorFacet,
  CollectionFacet,
  ContentTypeFilter,
  KnowledgeCounts,
  ReadStatus,
} from "../lib/types";
import type { BookmarkFilters } from "../hooks/useBookmarks";
import { SortSelect } from "./SortSelect";
import { AuthorCombobox } from "./AuthorCombobox";
import { DateRangePicker } from "./DateRangePicker";

interface Props {
  filters: BookmarkFilters;
  hybridAvailable?: boolean;
  fallback: boolean;
  total: number;
  loading: boolean;
  isFiltered: boolean;
  authors: AuthorFacet[];
  topicList: string[];
  typeCounts: Record<ContentTypeFilter, number>;
  topicCounts: Record<string, number>;
  customTags: { tag: string; count: number }[];
  collections: CollectionFacet[];
  knowledgeCounts?: KnowledgeCounts;
  learningUiEnabled?: boolean;
  onChange: (patch: Partial<BookmarkFilters>) => void;
  onToggleTopic: (topic: string) => void;
  onReset: () => void;
  onCollectionsChanged?: () => void;
}

const CONTENT_TABS: { id: ContentTypeFilter; label: string; icon: typeof Layers }[] = [
  { id: "all", label: "全部", icon: Layers },
  { id: "article", label: "长文", icon: FileText },
  { id: "image", label: "图片", icon: Image },
  { id: "video", label: "视频", icon: Video },
  { id: "link", label: "外链", icon: Link2 },
];

const READ_STATUS_LABELS: Record<ReadStatus, string> = {
  unread: "未读",
  reading: "在读",
  read: "已读",
  archived: "已归档",
};

const SYNTAX_EXAMPLES = [
  { query: "AI 工作流", desc: "按相关性检索，选择「全词」要求所有分词命中" },
  { query: "agent -广告", desc: "前缀 - 排除包含该词的结果" },
  { query: '"Loop Engineering"', desc: "双引号精确匹配完整短语" },
  { query: "domain:github.com", desc: "限定外链域名（如 github.com）" },
  { query: "tag:待实践", desc: "按主题或自定义标签筛选" },
  { query: "author:dotey", desc: "在搜索框内直接限定作者" },
];

export function FilterBar({
  filters,
  hybridAvailable,
  fallback,
  total,
  loading,
  isFiltered,
  authors,
  topicList,
  typeCounts,
  topicCounts,
  customTags,
  collections,
  knowledgeCounts,
  learningUiEnabled,
  onChange,
  onToggleTopic,
  onReset,
  onCollectionsChanged,
}: Props) {
  const [helpOpen, setHelpOpen] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [creatingCol, setCreatingCol] = useState(false);
  const [newColName, setNewColName] = useState("");
  const [colBusy, setColBusy] = useState(false);
  const [colError, setColError] = useState<string | null>(null);
  const helpRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const mobileSecondaryCount =
    (filters.author.trim() ? 1 : 0) +
    (filters.from || filters.to ? 1 : 0) +
    (filters.sort !== "bookmarked" ? 1 : 0) +
    (filters.readStatus ? 1 : 0) +
    (filters.customTag ? 1 : 0) +
    (filters.collection ? 1 : 0) +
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

  const handleCreateCollection = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newColName.trim();
    if (!name || colBusy) return;
    setColBusy(true);
    setColError(null);
    try {
      const res = await fetch("/api/knowledge/collections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const data = await res.json();
      if (!res.ok) {
        setColError(data.message || "创建合集失败");
      } else {
        setNewColName("");
        setCreatingCol(false);
        onCollectionsChanged?.();
      }
    } catch {
      setColError("网络错误，创建合集失败");
    } finally {
      setColBusy(false);
    }
  };

  const handleDeleteCollection = async (col: CollectionFacet) => {
    if (colBusy) return;
    const confirmed = window.confirm(
      `确认删除合集「${col.name}」吗？（不会删除里面的书签，仅解除合集关联）`
    );
    if (!confirmed) return;
    setColBusy(true);
    try {
      const res = await fetch(`/api/knowledge/collections/${encodeURIComponent(col.id)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        if (filters.collection === col.id) {
          onChange({ collection: "" });
        }
        onCollectionsChanged?.();
      }
    } finally {
      setColBusy(false);
    }
  };

  const activeCollection = collections.find((c) => c.id === filters.collection);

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
                  placeholder="搜索书签、AI 总结、笔记、引用、长文、外链…"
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

        {fallback && !loading && filters.matchMode === "hybrid" && filters.q.trim() && (
          <p role="status" className="text-xs text-amber-700">语义模型暂不可用，已显示关键词结果。</p>
        )}
        {/* Row 2: Content Type Tabs + Date Range Picker */}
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

        {/* Row 2.5: Personal Knowledge Quick Filters (Starred / Has Note / Learning Backlinks / Read Status) */}
        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">
          {filters.q.trim() && (
            <select
              aria-label="检索模式"
              className="h-7 px-2 rounded-full text-xs font-medium border border-blue-200 bg-blue-50 text-blue-700 cursor-pointer"
              value={filters.matchMode}
              onChange={(e) => onChange({
                matchMode: e.target.value as BookmarkFilters["matchMode"],
                sort: "relevance",
              })}
            >
              <option value="bm25">关键词</option>
              <option value="all">全词匹配</option>
              {(hybridAvailable || filters.matchMode === "hybrid") && (
                <option value="hybrid">混合检索</option>
              )}
            </select>
          )}
          <button
            type="button"
            aria-pressed={filters.starred}
            onClick={() => onChange({ starred: !filters.starred })}
            className={`h-7 px-2.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 border cursor-pointer transition-colors ${
              filters.starred
                ? "bg-amber-500 border-amber-500 text-white shadow-xs"
                : "bg-amber-50/60 border-amber-200/80 text-amber-800 hover:bg-amber-100/70"
            }`}
          >
            <Star size={12} className={filters.starred ? "fill-white" : "fill-amber-400 text-amber-500"} />
            <span>星标</span>
            <span className={`tabular-nums text-[11px] ${filters.starred ? "text-amber-100" : "text-amber-600/80"}`}>
              {knowledgeCounts?.starred ?? 0}
            </span>
          </button>

          <button
            type="button"
            aria-pressed={filters.hasNote}
            onClick={() => onChange({ hasNote: !filters.hasNote })}
            className={`h-7 px-2.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 border cursor-pointer transition-colors ${
              filters.hasNote
                ? "bg-emerald-600 border-emerald-600 text-white shadow-xs"
                : "bg-emerald-50/60 border-emerald-200/80 text-emerald-800 hover:bg-emerald-100/70"
            }`}
          >
            <StickyNote size={12} />
            <span>有笔记</span>
            <span className={`tabular-nums text-[11px] ${filters.hasNote ? "text-emerald-100" : "text-emerald-600/80"}`}>
              {knowledgeCounts?.withNote ?? 0}
            </span>
          </button>

          <button
            type="button"
            aria-pressed={filters.hasAiSummary}
            onClick={() => onChange({ hasAiSummary: !filters.hasAiSummary })}
            className={`h-7 px-2.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 border cursor-pointer transition-colors ${
              filters.hasAiSummary
                ? "bg-purple-600 border-purple-600 text-white shadow-xs"
                : "bg-purple-50/60 border-purple-200/80 text-purple-800 hover:bg-purple-100/70"
            }`}
          >
            <Sparkles size={12} />
            <span>有 AI 总结</span>
            <span className={`tabular-nums text-[11px] ${filters.hasAiSummary ? "text-purple-100" : "text-purple-600/80"}`}>
              {knowledgeCounts?.withAiSummary ?? 0}
            </span>
          </button>

          {learningUiEnabled && (
            <button
              type="button"
              aria-pressed={filters.hasLearning}
              onClick={() => onChange({ hasLearning: !filters.hasLearning })}
              className={`h-7 px-2.5 rounded-full text-xs font-medium inline-flex items-center gap-1.5 border cursor-pointer transition-colors ${
                filters.hasLearning
                  ? "bg-violet-600 border-violet-600 text-white shadow-xs"
                  : "bg-violet-50/60 border-violet-200/80 text-violet-800 hover:bg-violet-100/70"
              }`}
            >
              <Brain size={12} />
              <span>有关联决策</span>
              <span className={`tabular-nums text-[11px] ${filters.hasLearning ? "text-violet-100" : "text-violet-600/80"}`}>
                {knowledgeCounts?.withLearning ?? 0}
              </span>
            </button>
          )}

          <select
            aria-label="按阅读状态筛选"
            value={filters.readStatus}
            onChange={(e) => onChange({ readStatus: e.target.value as "" | ReadStatus })}
            className={`h-7 px-2 rounded-full text-xs font-medium border outline-none cursor-pointer transition-colors ml-auto ${
              filters.readStatus
                ? "bg-blue-50 border-blue-300 text-blue-700"
                : "bg-slate-50 border-slate-200/90 text-slate-600 hover:border-slate-300"
            }`}
          >
            <option value="">阅读状态: 全部</option>
            <option value="unread">未读 ({knowledgeCounts?.unread ?? 0})</option>
            <option value="reading">在读 ({knowledgeCounts?.reading ?? 0})</option>
            <option value="read">已读 ({knowledgeCounts?.read ?? 0})</option>
            <option value="archived">已归档 ({knowledgeCounts?.archived ?? 0})</option>
          </select>
        </div>

        {/* Row 2.8: Collections Bar (with inline create + delete active) */}
        <div
          className={`${
            mobileFiltersOpen ? "flex" : "hidden"
          } sm:flex items-start gap-2 pt-2 border-t border-slate-100`}
        >
          <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 h-7 shrink-0">
            <Folder size={13} className="text-slate-400" />
            合集
          </span>
          <div className="flex flex-wrap items-center gap-1.5 flex-1 min-w-0">
            {collections.map((col) => {
              const active = filters.collection === col.id;
              return (
                <span key={col.id} className="inline-flex items-center">
                  <button
                    type="button"
                    aria-pressed={active}
                    onClick={() => onChange({ collection: active ? "" : col.id })}
                    className={`h-7 px-2.5 text-xs font-medium inline-flex items-center gap-1.5 border cursor-pointer transition-colors ${
                      active
                        ? "rounded-l-full bg-indigo-600 border-indigo-600 text-white shadow-xs"
                        : "rounded-full bg-indigo-50/50 border-indigo-200/70 text-indigo-800 hover:bg-indigo-100/60"
                    }`}
                  >
                    <span className="truncate max-w-[140px]">{col.name}</span>
                    <span className={`tabular-nums text-[11px] ${active ? "text-indigo-100" : "text-indigo-500"}`}>
                      {col.count}
                    </span>
                  </button>
                  {active && (
                    <button
                      type="button"
                      title={`删除合集「${col.name}」`}
                      aria-label={`删除合集 ${col.name}`}
                      onClick={() => handleDeleteCollection(col)}
                      className="h-7 px-1.5 rounded-r-full bg-indigo-700 border border-l-0 border-indigo-700 text-indigo-100 hover:text-white hover:bg-rose-600 hover:border-rose-600 cursor-pointer transition-colors"
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                </span>
              );
            })}

            {creatingCol ? (
              <form onSubmit={handleCreateCollection} className="inline-flex items-center gap-1">
                <input
                  type="text"
                  autoFocus
                  maxLength={80}
                  value={newColName}
                  onChange={(e) => setNewColName(e.target.value)}
                  placeholder="输入合集名称…"
                  className="h-7 w-36 px-2 text-xs rounded-lg border border-indigo-300 bg-white outline-none focus:ring-2 focus:ring-indigo-500/20"
                />
                <button
                  type="submit"
                  disabled={colBusy || !newColName.trim()}
                  className="h-7 px-2 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 disabled:opacity-40 cursor-pointer inline-flex items-center gap-1"
                >
                  <Check size={12} /> 建好
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCreatingCol(false);
                    setNewColName("");
                    setColError(null);
                  }}
                  className="h-7 px-1.5 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
                >
                  <X size={12} />
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setCreatingCol(true);
                  setColError(null);
                }}
                className="h-7 px-2.5 rounded-full text-xs font-medium inline-flex items-center gap-1 border border-dashed border-slate-300 text-slate-500 hover:border-indigo-400 hover:text-indigo-700 hover:bg-indigo-50/40 cursor-pointer transition-colors"
              >
                <FolderPlus size={12} />
                <span>新建合集</span>
              </button>
            )}
            {colError && <span className="text-[11px] text-rose-600">{colError}</span>}
          </div>
        </div>

        {/* Custom Tags Row (only shown when user has created custom tags) */}
        {customTags.length > 0 && (
          <div
            className={`${
              mobileFiltersOpen ? "flex" : "hidden"
            } sm:flex items-start gap-2 pt-2 border-t border-slate-100`}
          >
            <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 h-7 shrink-0">
              <Hash size={13} className="text-slate-400" />
              标签
            </span>
            <div className="flex flex-wrap gap-1.5">
              {customTags.map(({ tag, count }) => {
                const active = filters.customTag.toLowerCase() === tag.toLowerCase();
                return (
                  <button
                    key={tag}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onChange({ customTag: active ? "" : tag })}
                    className={`h-7 px-2.5 rounded-full text-xs font-medium inline-flex items-center gap-1 border cursor-pointer transition-colors ${
                      active
                        ? "bg-teal-600 border-teal-600 text-white shadow-xs"
                        : "bg-teal-50/60 border-teal-200/80 text-teal-800 hover:bg-teal-100/70"
                    }`}
                  >
                    <span>#{tag}</span>
                    <span className={`tabular-nums text-[11px] ${active ? "text-teal-100" : "text-teal-600/80"}`}>
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Row 3: Auto Topic Pills */}
        {topicList.length > 0 && (
          <div
            className={`${
              mobileFiltersOpen ? "flex" : "hidden"
            } sm:flex items-start gap-2 pt-2 border-t border-slate-100`}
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

          {filters.tweetId && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-violet-50 border border-violet-200 text-violet-700">
              定位推文: {filters.tweetId}
              <button
                type="button"
                aria-label="移除推文定位"
                onClick={() => onChange({ tweetId: "" })}
                className="hover:text-violet-900 cursor-pointer"
              >
                <X size={12} />
              </button>
            </span>
          )}

          {filters.starred && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800">
              ⭐ 星标精选
              <button
                type="button"
                aria-label="取消星标筛选"
                onClick={() => onChange({ starred: false })}
                className="hover:text-amber-950 cursor-pointer"
              >
                <X size={12} />
              </button>
            </span>
          )}

          {filters.hasNote && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800">
              📝 有笔记
              <button
                type="button"
                aria-label="取消笔记筛选"
                onClick={() => onChange({ hasNote: false })}
                className="hover:text-emerald-950 cursor-pointer"
              >
                <X size={12} />
              </button>
            </span>
          )}

          {filters.hasAiSummary && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-purple-50 border border-purple-200 text-purple-800">
              ✨ 有 AI 总结
              <button
                type="button"
                aria-label="取消 AI 总结筛选"
                onClick={() => onChange({ hasAiSummary: false })}
                className="hover:text-purple-950 cursor-pointer"
              >
                <X size={12} />
              </button>
            </span>
          )}

          {filters.hasLearning && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-violet-50 border border-violet-200 text-violet-800">
              🧠 有关联决策
              <button
                type="button"
                aria-label="取消关联决策筛选"
                onClick={() => onChange({ hasLearning: false })}
                className="hover:text-violet-950 cursor-pointer"
              >
                <X size={12} />
              </button>
            </span>
          )}

          {filters.readStatus && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-50 border border-blue-200 text-blue-700">
              状态: {READ_STATUS_LABELS[filters.readStatus]}
              <button
                type="button"
                aria-label="取消阅读状态筛选"
                onClick={() => onChange({ readStatus: "" })}
                className="hover:text-blue-900 cursor-pointer"
              >
                <X size={12} />
              </button>
            </span>
          )}

          {activeCollection && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-700">
              合集: {activeCollection.name}
              <button
                type="button"
                aria-label="取消合集筛选"
                onClick={() => onChange({ collection: "" })}
                className="hover:text-indigo-900 cursor-pointer"
              >
                <X size={12} />
              </button>
            </span>
          )}

          {filters.customTag && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-teal-50 border border-teal-200 text-teal-800">
              标签: #{filters.customTag}
              <button
                type="button"
                aria-label="取消自定义标签筛选"
                onClick={() => onChange({ customTag: "" })}
                className="hover:text-teal-950 cursor-pointer"
              >
                <X size={12} />
              </button>
            </span>
          )}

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
