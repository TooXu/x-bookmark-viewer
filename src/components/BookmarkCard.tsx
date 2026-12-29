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
} from "lucide-react";
import type { BookmarkItem, MatchField, SortMode } from "../lib/types";
import { fmtNum, formatMinute, formatTime, linkify } from "../lib/utils";
import { MediaGrid } from "./MediaGrid";
import { LinkPreview } from "./LinkPreview";

interface Props {
  bm: BookmarkItem;
  sort?: SortMode;
  highlightTerms?: string[];
  activeTopics?: string[];
  onTopicClick?: (topic: string) => void;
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
  article: "长文全文",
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
  onTopicClick,
  onImageClick,
}: Props) {
  const [expanded, setExpanded] = useState(false);
  const [articleLoading, setArticleLoading] = useState(false);
  const [articleContent, setArticleContent] = useState<ArticleData | null>(null);
  const [copied, setCopied] = useState(false);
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

  // Auto-fetch X Article content the first time the card is expanded
  useEffect(() => {
    if (expanded && articleLink && !articleContent && !articleLoading) {
      fetchArticle();
    }
  }, [expanded, articleLink, articleContent, articleLoading, fetchArticle]);

  const handleCardClick = () => {
    // When collapsed, clicking anywhere on the card expands it.
    // When already expanded, leave body clicks alone so users can freely select & copy text.
    if (!expanded) {
      setExpanded(true);
    }
  };

  const collapseCard = useCallback(() => {
    const rect = cardRef.current?.getBoundingClientRect();
    setExpanded(false);
    // Zhihu-style scroll restore: if the user scrolled past the card's top while
    // reading a tall expanded card, bring the collapsed card cleanly back into view.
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
    else setExpanded(true);
  };

  const expandLabel = articleLink
    ? "展开长文"
    : isLongText
      ? "展开全文"
      : "展开详情";

  const visibleTopics = expanded ? bm.topics : (bm.topics || []).slice(0, 3);

  return (
    <article
      ref={cardRef}
      onClick={handleCardClick}
      className={`bg-white border rounded-2xl p-3.5 sm:p-4 transition-all duration-150 ${
        expanded
          ? "border-blue-300 ring-1 ring-blue-500/15 shadow-md shadow-slate-900/[0.05]"
          : "border-slate-200/90 shadow-xs hover:border-blue-300 hover:shadow-md hover:shadow-slate-900/[0.04] cursor-pointer"
      }`}
    >
      {/* Author header (clicking header toggles collapse when expanded) */}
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
          <div className="font-semibold text-sm text-slate-900 truncate leading-snug group-hover:text-blue-700 transition-colors">
            {bm.authorName}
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

      {/* Author bio (shown inline when expanded) */}
      {expanded && bm.authorBio && (
        <p className="text-xs text-slate-600 bg-slate-50 border border-slate-100 rounded-xl px-3 py-2 mb-2.5 leading-relaxed">
          {bm.authorBio}
        </p>
      )}

      {/* Match source hint when query hit non-text fields */}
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

      {/* Local video player when expanded & mp4 cached locally */}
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

      {/* Media (skip duplicate thumbnails when local video players are shown in expanded view) */}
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

      {/* Footer: sticks to viewport bottom (Zhihu-style) whenever an expanded card exceeds the viewport */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 mt-3 ${
          expanded
            ? "sticky bottom-0 z-10 -mx-3.5 sm:-mx-4 -mb-3.5 sm:-mb-4 px-3.5 sm:px-4 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] rounded-b-2xl bg-white/95 backdrop-blur-md border-t border-slate-200/80 shadow-[0_-8px_20px_-10px_rgba(15,23,42,0.16)]"
            : "pt-2.5 border-t border-slate-100"
        }`}
      >
        <div className="flex items-center gap-3.5 text-xs text-slate-500 tabular-nums">
          <span className="flex items-center gap-1">
            <Heart size={13} className="text-slate-400" /> {fmtNum(bm.engagement.likes)}
          </span>
          <span className="flex items-center gap-1">
            <Repeat size={13} className="text-slate-400" /> {fmtNum(bm.engagement.retweets)}
          </span>
          <span className="flex items-center gap-1">
            <MessageCircle size={13} className="text-slate-400" /> {fmtNum(bm.engagement.replies)}
          </span>
          <span className="flex items-center gap-1">
            <Bookmark size={13} className="text-slate-400" /> {fmtNum(bm.engagement.bookmarks)}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {!expanded &&
            visibleTopics.map((topic) => {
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

          <button
            type="button"
            onClick={handleCopyLink}
            title={copied ? "已复制链接" : "复制链接"}
            aria-label={copied ? "已复制推文链接" : "复制推文链接"}
            className={`inline-flex items-center justify-center p-1.5 rounded-lg cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30 ${
              copied
                ? "text-emerald-600 bg-emerald-50"
                : "text-slate-500 hover:text-blue-600 hover:bg-slate-100/80"
            }`}
          >
            {copied ? (
              <Check size={13} className="shrink-0" />
            ) : (
              <Copy size={13} className="shrink-0" />
            )}
          </button>

          <a
            href={tweetUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-blue-600 px-1.5 py-0.5 no-underline transition-colors"
          >
            <ExternalLink size={12} /> X
          </a>

          <button
            type="button"
            aria-expanded={expanded}
            onClick={toggleExpand}
            className={`inline-flex items-center gap-1 text-xs font-medium px-3 sm:px-2.5 py-1.5 sm:py-1 rounded-lg border whitespace-nowrap cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30 ${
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
