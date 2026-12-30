import { useState, useEffect, useCallback, useRef } from "react";
import {
  Heart,
  Repeat,
  MessageCircle,
  Bookmark,
  Calendar,
  ExternalLink,
  FileText,
  Sparkles,
  ChevronDown,
  ChevronUp,
  Loader2,
  Globe,
  RefreshCw,
  Copy,
  Check,
  Star,
  StickyNote,
  Folder,
  Brain,
  Quote,
  Image as ImageIcon,
  Film,
} from "lucide-react";
import type { BookmarkItem, CollectionFacet, MatchField, SortMode } from "../lib/types";
import { fmtNum, formatMinute, formatTime, linkify } from "../lib/utils";
import { MediaGrid } from "./MediaGrid";
import { LinkPreview } from "./LinkPreview";
import { BookmarkKnowledgePanel } from "./BookmarkKnowledgePanel";

interface Props {
  bm: BookmarkItem;
  sort?: SortMode;
  highlightTerms?: string[];
  activeTopics?: string[];
  allCollections?: CollectionFacet[];
  allCustomTags?: { tag: string; count: number }[];
  learningUiEnabled?: boolean;
  onTopicClick?: (topic: string) => void;
  onCustomTagClick?: (tag: string) => void;
  onCollectionClick?: (collectionId: string) => void;
  onOpenLearningTab?: (knowledgeId?: string) => void;
  onPatched?: (id: string, patch: Partial<BookmarkItem>) => void;
  onKnowledgeMutated?: () => void;
  onImageClick: (url: string) => void;
}

interface ArticleData {
  title?: string;
  content?: string;
  cached?: boolean;
  fetchedAt?: string;
  error?: string;
}

const MATCH_LABELS: Partial<Record<MatchField, string>> = {
  semantic: "语义匹配",
  note: "个人笔记",
  aiSummary: "AI 总结",
  customTag: "自定义标签",
  quoted: "引用推文",
  article: "长文全文",
  webpage: "归档外链",
  preview: "外链摘要",
  ocr: "图片文字",
  author: "作者",
  bio: "作者简介",
  link: "外链",
  topic: "主题标签",
};

export function BookmarkCard({
  bm,
  sort = "bookmarked",
  highlightTerms = [],
  activeTopics = [],
  allCollections = [],
  allCustomTags = [],
  learningUiEnabled = false,
  onTopicClick,
  onCustomTagClick,
  onCollectionClick,
  onOpenLearningTab,
  onPatched,
  onKnowledgeMutated,
  onImageClick,
}: Props) {
  const [expanded, setExpanded] = useState(false);
  const [articleLoading, setArticleLoading] = useState(false);
  const [articleContent, setArticleContent] = useState<ArticleData | null>(null);
  const [copied, setCopied] = useState(false);
  const [starBusy, setStarBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const cardRef = useRef<HTMLElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  const tweetUrl =
    bm.url ||
    (bm.authorHandle
      ? `https://x.com/${bm.authorHandle}/status/${bm.id}`
      : `https://x.com/i/web/status/${bm.id}`);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleToggleStar = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation();
      if (starBusy) return;
      const nextStarred = !bm.starred;
      setStarBusy(true);
      onPatched?.(bm.id, { starred: nextStarred || undefined });
      try {
        const res = await fetch(`/api/knowledge/bookmarks/${encodeURIComponent(bm.id)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ starred: nextStarred }),
        });
        if (!res.ok) {
          onPatched?.(bm.id, { starred: bm.starred });
        } else {
          onKnowledgeMutated?.();
        }
      } catch {
        onPatched?.(bm.id, { starred: bm.starred });
      } finally {
        setStarBusy(false);
      }
    },
    [bm.id, bm.starred, starBusy, onPatched, onKnowledgeMutated]
  );

  const handleCopyLink = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation();
      let ok = false;
      try {
        if (navigator.clipboard && window.isSecureContext) {
          await navigator.clipboard.writeText(tweetUrl);
          ok = true;
        }
      } catch {
        // Fall back to execCommand below
      }
      if (!ok) {
        try {
          const ta = document.createElement("textarea");
          ta.value = tweetUrl;
          ta.setAttribute("readonly", "");
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          ta.style.pointerEvents = "none";
          document.body.appendChild(ta);
          ta.select();
          ok = document.execCommand("copy");
          document.body.removeChild(ta);
        } catch {
          ok = false;
        }
      }
      if (ok) {
        setCopied(true);
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          setCopied(false);
          copyTimerRef.current = null;
        }, 1800);
      }
    },
    [tweetUrl]
  );

  const articleLink = bm.links.find((l) => l.includes("/i/article/"));
  const externalLinks = bm.links.filter((l) => !l.includes("/i/article/"));
  const isBareArticle = bm.text.length < 50 && bm.isArticle;
  const isLongText = bm.text.length > 180 || bm.text.split("\n").length > 5;
  const secondaryMatches = (bm.matchedFields || []).filter((f) => f !== "text");

  const fetchArticle = useCallback(
    async (forceRefresh = false) => {
      if (!articleLink) return;
      setArticleLoading(true);
      try {
        const refreshParam = forceRefresh ? "&refresh=1" : "";
        const res = await fetch(
          `/api/article-content?url=${encodeURIComponent(articleLink)}&tweetId=${encodeURIComponent(bm.id)}${refreshParam}`
        );
        setArticleContent(await res.json());
      } catch {
        setArticleContent({ error: "获取长文失败，请稍后重试" });
      } finally {
        setArticleLoading(false);
      }
    },
    [articleLink, bm.id]
  );

  const openCard = useCallback(() => {
    setExpanded(true);
    if (articleLink && !articleContent && !articleLoading) {
      void fetchArticle();
    }
  }, [articleLink, articleContent, articleLoading, fetchArticle]);

  const handleQuickAiSummary = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation();
      if (aiBusy) return;
      if (bm.aiSummary) {
        openCard();
        return;
      }
      setAiBusy(true);
      setAiError(null);
      try {
        const res = await fetch(`/api/ai-summary/bookmarks/${encodeURIComponent(bm.id)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        const data = await res.json();
        if (!res.ok || !data.aiSummary) {
          setAiError(data.message || "生成 AI 总结失败");
          return;
        }
        onPatched?.(bm.id, { aiSummary: data.aiSummary });
        onKnowledgeMutated?.();
        openCard();
      } catch {
        setAiError("网络错误，无法生成 AI 总结");
      } finally {
        setAiBusy(false);
      }
    },
    [aiBusy, bm.aiSummary, bm.id, onPatched, onKnowledgeMutated, openCard]
  );

  const handleCardClick = () => {
    if (!expanded) {
      openCard();
    }
  };

  const collapseCard = useCallback(() => {
    const rect = cardRef.current?.getBoundingClientRect();
    setExpanded(false);
    if (rect && rect.top < 72) {
      const targetTop = Math.max(0, window.scrollY + rect.top - 72);
      requestAnimationFrame(() => {
        window.scrollTo({ top: targetTop, behavior: "smooth" });
      });
    }
  }, []);

  const toggleExpand = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (expanded) collapseCard();
    else openCard();
  };

  const expandLabel = articleLink ? "展开长文" : isLongText ? "展开全文" : "笔记 / 详情";
  const visibleTopics = expanded ? bm.topics : (bm.topics || []).slice(0, 3);
  const hasCollapsedKnowledgeStrip =
    !expanded &&
    Boolean(
      bm.aiSummary ||
        bm.note ||
        bm.summary ||
        (bm.customTags && bm.customTags.length > 0) ||
        (bm.collections && bm.collections.length > 0) ||
        bm.hasArchivedWebpage ||
        (learningUiEnabled && (bm.learningCount || 0) > 0)
    );

  return (
    <article
      ref={cardRef}
      onClick={handleCardClick}
      className={`bg-white border rounded-2xl p-3.5 sm:p-4 transition-all duration-150 ${
        expanded
          ? "border-blue-300 ring-1 ring-blue-500/15 shadow-md shadow-slate-900/[0.05]"
          : bm.starred
            ? "border-amber-200/90 shadow-xs hover:border-amber-300 hover:shadow-md hover:shadow-slate-900/[0.04] cursor-pointer"
            : "border-slate-200/90 shadow-xs hover:border-blue-300 hover:shadow-md hover:shadow-slate-900/[0.04] cursor-pointer"
      }`}
    >
      {/* Author header */}
      <div
        onClick={expanded ? toggleExpand : undefined}
        className={`flex items-start gap-2.5 sm:gap-3 mb-2.5 ${expanded ? "cursor-pointer group" : ""}`}
      >
        <img
          src={bm.authorAvatar}
          alt={bm.authorName || bm.authorHandle}
          className="w-9 h-9 rounded-full bg-slate-100 shrink-0 object-cover"
          onError={(e) => {
            (e.target as HTMLImageElement).style.display = "none";
          }}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="font-semibold text-sm text-slate-900 truncate leading-snug group-hover:text-blue-700 transition-colors">
              {bm.authorName}
            </span>
            {bm.starred && <Star size={12} className="fill-amber-400 text-amber-500 shrink-0" />}
          </div>
          <div className="text-slate-500 text-xs truncate">
            @{bm.authorHandle}
            {bm.followers > 0 && (
              <span className="hidden sm:inline"> · {fmtNum(bm.followers)} followers</span>
            )}
          </div>
        </div>
        <div className="text-right text-[11px] text-slate-500 shrink-0 leading-tight space-y-0.5 tabular-nums">
          <div
            title={`收藏时间: ${formatTime(bm.bookmarkedAt)}`}
            className={`inline-flex items-center justify-end gap-1 ${
              sort === "bookmarked" ? "text-slate-800 font-medium" : "text-slate-500"
            }`}
          >
            <Bookmark
              size={11}
              className={sort === "bookmarked" ? "text-blue-600" : "text-slate-400"}
            />
            <span>收藏 {formatMinute(bm.bookmarkedAt) || bm.bookmarkedDate || bm.date}</span>
          </div>
          {(bm.postedAt || bm.postedDate) && (
            <div
              title={`原文发布: ${formatTime(bm.postedAt)}`}
              className={`flex items-center justify-end gap-1 ${
                sort === "posted" ? "text-slate-800 font-medium" : "text-slate-500"
              }`}
            >
              <Calendar
                size={11}
                className={sort === "posted" ? "text-blue-600" : "text-slate-400"}
              />
              <span>发布 {formatMinute(bm.postedAt) || bm.postedDate}</span>
            </div>
          )}
        </div>
      </div>

      {/* Author bio (expanded) */}
      {expanded && bm.authorBio && (
        <p className="text-xs text-slate-600 bg-slate-50 border border-slate-100 rounded-xl px-3 py-2 mb-2.5 leading-relaxed">
          {bm.authorBio}
        </p>
      )}

      {/* Match source hint */}
      {secondaryMatches.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 mb-2 text-[11px]">
          <span className="inline-flex items-center gap-1 text-amber-700 bg-amber-50 border border-amber-200/80 px-2 py-0.5 rounded-full font-medium">
            <Sparkles size={11} />
            命中: {secondaryMatches.map((f) => MATCH_LABELS[f] || f).join(" · ")}
          </span>
        </div>
      )}

      {/* Tweet text / Bare article banner */}
      {isBareArticle ? (
        !expanded && (
          <div className="flex items-center gap-2 text-sm text-slate-600 mb-2.5 bg-slate-50 border border-slate-200/70 rounded-xl px-3 py-2">
            <FileText size={15} className="text-blue-600 shrink-0" />
            <span className="font-medium text-slate-800 truncate">
              {bm.articleTitle || articleContent?.title || "X 长文（点击展开阅读全文）"}
            </span>
            <span className="ml-auto text-[11px] bg-blue-50 text-blue-700 px-2 py-0.5 rounded-full shrink-0 font-medium">
              Article
            </span>
          </div>
        )
      ) : (
        <div
          className={`text-sm text-slate-800 whitespace-pre-wrap break-words mb-2.5 leading-relaxed ${
            expanded ? "" : "line-clamp-6"
          }`}
          dangerouslySetInnerHTML={{ __html: linkify(bm.text || "", highlightTerms) }}
        />
      )}

      {/* Quoted Tweet Card (Phase 2 T011) */}
      {bm.quotedTweet && (bm.quotedTweet.text || bm.quotedTweet.url) && (
        <div className="mb-2.5 rounded-xl border border-slate-200/90 border-l-[3px] border-l-blue-400 bg-slate-50/75 px-3 py-2.5">
          <div className="flex items-center justify-between gap-2 mb-1">
            <div className="flex items-center gap-1.5 min-w-0 text-xs">
              <Quote size={12} className="text-blue-500 shrink-0" />
              <span className="font-semibold text-slate-800 truncate">
                {bm.quotedTweet.authorName || bm.quotedTweet.authorHandle || "引用推文"}
              </span>
              {bm.quotedTweet.authorHandle && (
                <span className="text-slate-500 truncate">@{bm.quotedTweet.authorHandle}</span>
              )}
            </div>
            {bm.quotedTweet.url && (
              <a
                href={bm.quotedTweet.url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="inline-flex items-center gap-0.5 text-[11px] text-blue-600 hover:underline shrink-0"
              >
                原推 <ExternalLink size={10} />
              </a>
            )}
          </div>
          {bm.quotedTweet.text && (
            <div
              className={`text-xs text-slate-700 whitespace-pre-wrap break-words leading-relaxed ${
                expanded ? "" : "line-clamp-4"
              }`}
              dangerouslySetInnerHTML={{ __html: linkify(bm.quotedTweet.text, highlightTerms) }}
            />
          )}
        </div>
      )}

      {/* Expanded inline X Article reader */}
      {expanded && articleLink && (
        <div className="mb-3 rounded-xl border border-slate-200/90 bg-slate-50/80 overflow-hidden">
          <div className="px-3 sm:px-3.5 py-2 border-b border-slate-200/70 bg-white/70 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 whitespace-nowrap shrink-0">
              <FileText size={13} className="text-blue-600 shrink-0" />
              <span>X 长文</span>
              {articleContent?.cached && (
                <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/70 whitespace-nowrap">
                  已缓存
                </span>
              )}
            </span>
            <div className="flex items-center gap-2.5 shrink-0">
              {articleContent?.content && !articleLoading && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    fetchArticle(true);
                  }}
                  title="重新从 X 抓取最新版本"
                  className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800 whitespace-nowrap cursor-pointer transition-colors"
                >
                  <RefreshCw size={11} className="shrink-0" /> 刷新
                </button>
              )}
              <a
                href={articleLink}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs text-blue-600 hover:text-blue-700 hover:underline whitespace-nowrap no-underline"
              >
                <span className="hidden sm:inline">在 X 上打开</span>原文 <ExternalLink size={11} className="shrink-0" />
              </a>
            </div>
          </div>

          <div className="p-3.5">
            {articleLoading ? (
              <div className="flex items-center gap-2 text-xs text-slate-500 py-3">
                <Loader2 size={15} className="animate-spin text-blue-600" />
                正在获取长文正文…
              </div>
            ) : articleContent?.error ? (
              <div className="bg-amber-50 border border-amber-200/80 rounded-lg p-3 text-xs text-amber-800 space-y-1.5">
                {articleContent.error.includes("No cookies") ? (
                  <>
                    <p className="font-medium">需要 X 登录 Cookie 才能抓取长文</p>
                    <p>
                      请先提取 Cookie 到{" "}
                      <code className="bg-amber-100 px-1 py-0.5 rounded">~/.bookmark-viewer-cookies</code>{" "}
                      后重试。
                    </p>
                  </>
                ) : articleContent.error.includes("expired") ? (
                  <>
                    <p className="font-medium">Cookie 已过期</p>
                    <p>请重新提取 Chrome 中的 X Cookie 后再点击重试。</p>
                  </>
                ) : (
                  <p>{articleContent.error}</p>
                )}
                <button
                  type="button"
                  onClick={() => fetchArticle(true)}
                  className="inline-flex items-center gap-1 text-amber-900 font-medium underline hover:no-underline cursor-pointer pt-0.5"
                >
                  <RefreshCw size={11} /> 重新获取
                </button>
              </div>
            ) : articleContent?.content ? (
              <div>
                {articleContent.title && (
                  <h4 className="font-semibold text-base text-slate-900 mb-2 leading-snug">
                    {articleContent.title}
                  </h4>
                )}
                <div
                  className="text-sm text-slate-800 whitespace-pre-wrap break-words leading-7"
                  dangerouslySetInnerHTML={{
                    __html: linkify(articleContent.content, highlightTerms),
                  }}
                />
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* Local video player when expanded */}
      {expanded && bm.localVideos && bm.localVideos.length > 0 && (
        <div className="space-y-2 mb-2.5" onClick={(e) => e.stopPropagation()}>
          {bm.localVideos.map((src, idx) => (
            <video
              key={src}
              src={src}
              poster={bm.media[idx] || bm.media[0]}
              controls
              preload="metadata"
              className="w-full max-h-[420px] rounded-xl border border-slate-200/80 bg-black"
            />
          ))}
        </div>
      )}

      {/* Media */}
      {!(expanded && bm.localVideos && bm.localVideos.length > 0 && bm.media.length <= bm.localVideos.length) && (
        <MediaGrid
          media={bm.media}
          maxItems={expanded ? 0 : 4}
          onImageClick={onImageClick}
        />
      )}

      {/* External link previews */}
      {externalLinks.map((link) => (
        <LinkPreview key={link} link={link} />
      ))}

      {/* Collapsed Personal Knowledge Summary Strip */}
      {hasCollapsedKnowledgeStrip && (
        <div className="mt-2.5 pt-2 border-t border-slate-100 space-y-1.5">
          {bm.aiSummary && (
            <div className="flex items-start gap-1.5 text-xs text-purple-950 bg-purple-50/70 border border-purple-200/75 rounded-lg px-2.5 py-1.5">
              <Sparkles size={13} className="text-purple-600 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1 space-y-1">
                <span className="line-clamp-2 leading-relaxed font-medium">
                  {bm.aiSummary.oneLiner}
                </span>
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-purple-700/90">
                  {bm.aiSummary.inputSources.some((s) => s.startsWith("video(")) && (
                    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded-full bg-white/80 border border-purple-200/70">
                      <Film size={9} /> 已看视频
                    </span>
                  )}
                  {bm.aiSummary.imageCount > 0 && (
                    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded-full bg-white/80 border border-purple-200/70">
                      <ImageIcon size={9} /> 含 {bm.aiSummary.imageCount} 图
                    </span>
                  )}
                  {(bm.aiSummary.keywords || []).slice(0, 3).map((kw) => (
                    <span
                      key={kw}
                      className="px-1.5 py-0.2 rounded-full bg-white/70 border border-purple-200/60"
                    >
                      {kw}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          )}

          {(bm.summary || bm.note) && (
            <div className="flex items-start gap-1.5 text-xs text-emerald-900 bg-emerald-50/60 border border-emerald-200/70 rounded-lg px-2.5 py-1.5">
              <StickyNote size={13} className="text-emerald-600 shrink-0 mt-0.5" />
              <span className="line-clamp-2 leading-relaxed">
                {bm.summary || bm.note}
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            {(bm.collections || []).map((col) => (
              <button
                key={col.id}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCollectionClick?.(col.id);
                }}
                className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-200/80 text-indigo-700 hover:bg-indigo-100/70 cursor-pointer transition-colors"
              >
                <Folder size={10} /> {col.name}
              </button>
            ))}

            {(bm.customTags || []).map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCustomTagClick?.(tag);
                }}
                className="inline-flex items-center text-[11px] font-medium px-2 py-0.5 rounded-full bg-teal-50 border border-teal-200/80 text-teal-800 hover:bg-teal-100/70 cursor-pointer transition-colors"
              >
                #{tag}
              </button>
            ))}

            {bm.hasArchivedWebpage && (
              <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-sky-50 border border-sky-200/80 text-sky-700">
                <Globe size={10} /> 已归档外链
                {(bm.archivedWebpages?.length || 0) > 1 ? ` ×${bm.archivedWebpages!.length}` : ""}
              </span>
            )}

            {learningUiEnabled && (bm.learningCount || 0) > 0 && (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-violet-50 border border-violet-200/80 text-violet-700">
                <Brain size={10} /> {bm.learningCount} 条知识决策
              </span>
            )}
          </div>
        </div>
      )}

      {/* Expanded Personal Knowledge Workbench (Note / Tags / Collections / Archived Webpages / Learning Backlinks) */}
      {expanded && (
        <BookmarkKnowledgePanel
          key={bm.id}
          bm={bm}
          allCollections={allCollections}
          allCustomTags={allCustomTags}
          learningUiEnabled={learningUiEnabled}
          onPatched={(id, patch) => onPatched?.(id, patch)}
          onKnowledgeMutated={() => onKnowledgeMutated?.()}
          onCustomTagClick={onCustomTagClick}
          onCollectionClick={onCollectionClick}
          onOpenLearningTab={onOpenLearningTab}
        />
      )}

      {/* Extra details metadata strip + full topic tags when expanded */}
      {expanded && (
        <div className="mt-3 pt-2.5 border-t border-slate-100 space-y-2">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 tabular-nums">
            <span className="inline-flex items-center gap-1.5">
              <Bookmark size={12} className="text-slate-400" />
              收藏于 {formatTime(bm.bookmarkedAt) || bm.bookmarkedDate || bm.date}
            </span>
            {(bm.postedAt || bm.postedDate) && (
              <span className="inline-flex items-center gap-1.5">
                <Calendar size={12} className="text-slate-400" />
                发布于 {formatTime(bm.postedAt) || bm.postedDate}
              </span>
            )}
            {bm.domain && bm.domain !== "x.com" && (
              <span className="inline-flex items-center gap-1">
                <Globe size={12} className="text-slate-400" />
                {bm.domain}
              </span>
            )}
          </div>
          {bm.topics && bm.topics.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {bm.topics.map((topic) => {
                const active = activeTopics.includes(topic);
                return (
                  <button
                    key={topic}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onTopicClick?.(topic);
                    }}
                    className={`text-[11px] px-2 py-0.5 rounded-full border cursor-pointer transition-colors duration-150 ${
                      active
                        ? "bg-blue-600 border-blue-600 text-white"
                        : "bg-slate-50 border-slate-200/80 text-slate-600 hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700"
                    }`}
                  >
                    {topic}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Inline quick AI summary error (when collapsed) */}
      {!expanded && aiError && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="mt-2.5 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs text-rose-700 flex items-center justify-between gap-2"
        >
          <span className="truncate">{aiError}</span>
          <button
            type="button"
            onClick={() => setAiError(null)}
            className="text-rose-500 hover:text-rose-800 shrink-0 cursor-pointer text-[11px]"
          >
            关闭
          </button>
        </div>
      )}

      {/* Topic tags (collapsed only): own row, left-aligned, muted */}
      {!expanded && visibleTopics.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 mt-3">
          {visibleTopics.map((topic) => {
            const active = activeTopics.includes(topic);
            return (
              <button
                key={topic}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onTopicClick?.(topic);
                }}
                className={`text-[11px] px-2 py-0.5 rounded-full border cursor-pointer transition-colors duration-150 ${
                  active
                    ? "bg-blue-600 border-blue-600 text-white"
                    : "bg-slate-50 border-slate-200/80 text-slate-600 hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700"
                }`}
              >
                {topic}
              </button>
            );
          })}
        </div>
      )}

      {/* Footer: single row — stats left, actions right */}
      <div
        className={`flex items-center justify-between gap-2 mt-3 ${
          expanded
            ? "sticky bottom-0 z-10 -mx-3.5 sm:-mx-4 -mb-3.5 sm:-mb-4 px-3.5 sm:px-4 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] rounded-b-2xl bg-white/95 backdrop-blur-md border-t border-slate-200/80 shadow-[0_-8px_20px_-10px_rgba(15,23,42,0.16)]"
            : "pt-2.5 border-t border-slate-100"
        }`}
      >
        <div className="flex items-center gap-2.5 sm:gap-3.5 text-xs text-slate-500 tabular-nums min-w-0">
          <span className="flex items-center gap-1" title="点赞">
            <Heart size={13} className="text-slate-400" /> {fmtNum(bm.engagement.likes)}
          </span>
          <span className="flex items-center gap-1" title="转推">
            <Repeat size={13} className="text-slate-400" /> {fmtNum(bm.engagement.retweets)}
          </span>
          <span className="flex items-center gap-1" title="回复">
            <MessageCircle size={13} className="text-slate-400" /> {fmtNum(bm.engagement.replies)}
          </span>
          <span className="flex items-center gap-1" title="收藏">
            <Bookmark size={13} className="text-slate-400" /> {fmtNum(bm.engagement.bookmarks)}
          </span>
        </div>

        <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
          <button
            type="button"
            disabled={aiBusy}
            onClick={handleQuickAiSummary}
            title={bm.aiSummary ? "查看完整 AI 多模态总结" : "使用 Gemini 生成多模态 AI 总结"}
            aria-label="AI 总结"
            className={`inline-flex items-center justify-center gap-1 h-9 w-9 sm:h-8 sm:w-auto sm:px-2 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer transition-colors duration-150 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500/30 ${
              bm.aiSummary
                ? "bg-purple-50 text-purple-700 hover:bg-purple-100/70"
                : "text-slate-500 hover:bg-purple-50 hover:text-purple-700"
            }`}
          >
            {aiBusy ? (
              <>
                <Loader2 size={14} className="animate-spin text-purple-600 shrink-0" />
                <span className="hidden sm:inline">总结中…</span>
              </>
            ) : (
              <>
                <Sparkles size={14} className={bm.aiSummary ? "text-purple-600 shrink-0" : "shrink-0"} />
                <span className="hidden sm:inline">AI 总结</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={starBusy}
            onClick={handleToggleStar}
            title={bm.starred ? "取消星标" : "加星标精选"}
            aria-label={bm.starred ? "取消星标" : "加星标精选"}
            aria-pressed={Boolean(bm.starred)}
            className={`inline-flex items-center justify-center h-9 w-9 sm:h-8 sm:w-8 rounded-lg cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/30 ${
              bm.starred
                ? "text-amber-500 bg-amber-50 hover:bg-amber-100/70"
                : "text-slate-400 hover:text-amber-500 hover:bg-slate-100/80"
            }`}
          >
            <Star size={15} className={bm.starred ? "fill-amber-400" : ""} />
          </button>

          <button
            type="button"
            onClick={handleCopyLink}
            title={copied ? "已复制链接" : "复制链接"}
            aria-label={copied ? "已复制推文链接" : "复制推文链接"}
            className={`inline-flex items-center justify-center h-9 w-9 sm:h-8 sm:w-8 rounded-lg cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30 ${
              copied
                ? "text-emerald-600 bg-emerald-50"
                : "text-slate-500 hover:text-blue-600 hover:bg-slate-100/80"
            }`}
          >
            {copied ? <Check size={14} className="shrink-0" /> : <Copy size={14} className="shrink-0" />}
          </button>

          <a
            href={tweetUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            title="在 X 打开原推"
            aria-label="在 X 打开原推"
            className="inline-flex items-center justify-center h-9 w-9 sm:h-8 sm:w-8 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-slate-100/80 no-underline cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30"
          >
            <ExternalLink size={14} />
          </a>

          <span className="mx-1 h-4 w-px bg-slate-200 hidden sm:block" aria-hidden="true" />

          <button
            type="button"
            aria-expanded={expanded}
            onClick={toggleExpand}
            className={`inline-flex items-center justify-center gap-1 text-xs font-medium h-9 sm:h-8 px-3 rounded-lg border whitespace-nowrap cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30 ${
              expanded
                ? "bg-slate-900 border-slate-900 text-white hover:bg-slate-800"
                : "bg-blue-50/70 border-blue-200/70 text-blue-700 hover:bg-blue-100/70"
            }`}
          >
            {expanded ? (
              <>
                收起 <ChevronUp size={13} />
              </>
            ) : (
              <>
                {expandLabel} <ChevronDown size={13} />
              </>
            )}
          </button>
        </div>
      </div>
    </article>
  );
}
