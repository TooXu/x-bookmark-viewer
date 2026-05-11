import { useState, useEffect } from "react";
import { X, Heart, Repeat, MessageCircle, Bookmark as BookmarkIcon, ExternalLink, Calendar, Link2, Loader2 } from "lucide-react";
import type { BookmarkItem } from "../lib/types";
import { fmtNum, linkify } from "../lib/utils";
import { MediaGrid } from "./MediaGrid";
import { LinkPreview } from "./LinkPreview";

interface Props {
  bm: BookmarkItem | null;
  onClose: () => void;
  onImageClick: (url: string) => void;
}

export function DetailDrawer({ bm, onClose, onImageClick }: Props) {
  const [articleLoading, setArticleLoading] = useState(false);
  const [articleContent, setArticleContent] = useState<{ title?: string; content?: string; error?: string } | null>(null);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    if (bm) window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [bm, onClose]);

  // Reset article content when bookmark changes
  useEffect(() => {
    setArticleContent(null);
  }, [bm?.id]);

  // Auto-load article content for article bookmarks
  useEffect(() => {
    if (!bm) return;
    const articleLink = bm.links.find(l => l.includes("/i/article/"));
    const isArticle = bm.text.length < 50 && bm.links.some(l => l.includes("/i/article/"));
    if (!isArticle || !articleLink || articleLoading || articleContent) return;

    setArticleLoading(true);
    fetch(`/api/article-content?url=${encodeURIComponent(articleLink)}`)
      .then(r => r.json())
      .then(setArticleContent)
      .catch(() => setArticleContent({ error: "Failed to fetch" }))
      .finally(() => setArticleLoading(false));
  }, [bm?.id]);

  if (!bm) return null;

  const isArticle = bm.text.length < 50 && bm.links.some(l => l.includes("/i/article/"));
  const articleLink = bm.links.find(l => l.includes("/i/article/"));

  const loadArticle = async () => {
    if (!articleLink || articleLoading || articleContent) return;
    setArticleLoading(true);
    try {
      const res = await fetch(`/api/article-content?url=${encodeURIComponent(articleLink)}`);
      setArticleContent(await res.json());
    } catch {
      setArticleContent({ error: "Failed to fetch" });
    } finally {
      setArticleLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Backdrop */}
      <div className="absolute inset-0 bg-black/30" onClick={onClose} />

      {/* Drawer */}
      <div className="relative w-full max-w-lg bg-white shadow-2xl overflow-y-auto border-l border-gray-200 animate-slide-in">
        {/* Header */}
        <div className="sticky top-0 bg-white border-b border-gray-200 px-5 py-3 flex items-center justify-between z-10">
          <h2 className="text-sm font-semibold text-gray-900 truncate">
            {isArticle ? "Article" : "Bookmark"} Details
          </h2>
          <button
            onClick={onClose}
            className="p-1 rounded-md hover:bg-gray-100 transition-colors text-gray-400"
          >
            <X size={18} />
          </button>
        </div>

        <div className="px-5 py-4 space-y-4">
          {/* Author */}
          <div className="flex items-center gap-3">
            <img
              src={bm.authorAvatar}
              alt=""
              className="w-12 h-12 rounded-full bg-gray-100 shrink-0"
              onError={e => { (e.target as HTMLImageElement).style.display = "none"; }}
            />
            <div>
              <div className="font-semibold">{bm.authorName}</div>
              <div className="text-sm text-gray-500">@{bm.authorHandle}</div>
              {bm.followers > 0 && (
                <div className="text-xs text-gray-400">{fmtNum(bm.followers)} followers</div>
              )}
            </div>
          </div>

          {/* Author bio */}
          {bm.authorBio && (
            <p className="text-sm text-gray-500 bg-gray-50 rounded-md p-3">{bm.authorBio}</p>
          )}

          {/* Full text */}
          {bm.text && bm.text.length > 0 && (
            <div>
              <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">Content</h3>
              <div
                className="text-sm whitespace-pre-wrap break-words leading-relaxed"
                dangerouslySetInnerHTML={{ __html: linkify(bm.text) }}
              />
            </div>
          )}

          {/* Article content */}
          {articleLink && (
            <div>
              <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">
                Article Content
              </h3>
              {articleLoading ? (
                <div className="flex items-center gap-2 text-sm text-gray-400 py-4">
                  <Loader2 size={16} className="animate-spin" />
                  Fetching article...
                </div>
              ) : articleContent?.error ? (
                <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-sm text-amber-700">
                  {articleContent.error.includes("No cookies") ? (
                    <>
                      <p className="mb-1 font-medium">Cookies required</p>
                      <p>Run <code className="bg-amber-100 px-1 rounded">~/.local/bin/x-cookies</code> to auto-extract from Chrome, then refresh.</p>
                    </>
                  ) : articleContent.error.includes("expired") ? (
                    <>
                      <p className="mb-1 font-medium">Cookies expired</p>
                      <p>Run <code className="bg-amber-100 px-1 rounded">~/.local/bin/x-cookies</code> to refresh cookies from Chrome.</p>
                    </>
                  ) : articleContent.error.includes("JavaScript") ? (
                    <div className="space-y-2">
                      <p className="font-medium">X Articles require a browser</p>
                      <p>X long-form articles are rendered with JavaScript and cannot be fetched directly. Use the button below to open in browser.</p>
                    </div>
                  ) : (
                    <p>{articleContent.error}</p>
                  )}
                  {!articleContent.error.includes("JavaScript") && (
                    <button onClick={loadArticle} className="mt-2 underline text-amber-800">Retry</button>
                  )}
                </div>
              ) : articleContent?.content ? (
                <div className="bg-gray-50 border border-gray-200 rounded-md p-3 text-sm max-h-96 overflow-y-auto whitespace-pre-wrap leading-relaxed">
                  {articleContent.title && (
                    <h4 className="font-semibold text-base mb-2">{articleContent.title}</h4>
                  )}
                  {articleContent.content}
                </div>
              ) : isArticle ? null : (
                <button
                  onClick={loadArticle}
                  className="flex items-center gap-2 bg-blue-50 border border-blue-200 rounded-lg px-4 py-3 text-blue-700 hover:bg-blue-100 transition-colors text-sm w-full"
                >
                  <Link2 size={16} />
                  Read article summary
                </button>
              )}
            </div>
          )}

          {/* Article link */}
          {isArticle && (
            <a
              href={bm.links[0] || bm.url}
              target="_blank"
              rel="noopener"
              className="flex items-center gap-2 bg-blue-50 border border-blue-200 rounded-lg px-4 py-3 text-blue-700 hover:bg-blue-100 transition-colors no-underline"
            >
              <Link2 size={16} />
              <span className="text-sm font-medium">Open article on X</span>
              <ExternalLink size={14} className="ml-auto" />
            </a>
          )}

          {/* Media */}
          {bm.media.length > 0 && (
            <div>
              <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">Media</h3>
              <MediaGrid media={bm.media} onImageClick={onImageClick} />
            </div>
          )}

          {/* Engagement */}
          <div>
            <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">Engagement</h3>
            <div className="flex gap-6 text-sm">
              <span className="flex items-center gap-1.5 text-gray-700">
                <Heart size={16} className="text-red-400" /> {fmtNum(bm.engagement.likes)}
              </span>
              <span className="flex items-center gap-1.5 text-gray-700">
                <Repeat size={16} className="text-green-500" /> {fmtNum(bm.engagement.retweets)}
              </span>
              <span className="flex items-center gap-1.5 text-gray-700">
                <MessageCircle size={16} className="text-blue-400" /> {fmtNum(bm.engagement.replies)}
              </span>
              <span className="flex items-center gap-1.5 text-gray-700">
                <BookmarkIcon size={16} className="text-yellow-500" /> {fmtNum(bm.engagement.bookmarks)}
              </span>
            </div>
          </div>

          {/* External links */}
          {bm.links.filter(l => !l.includes("x.com/i/article")).length > 0 && (
            <div>
              <h3 className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">
                External Links
              </h3>
              {bm.links.filter(l => !l.includes("x.com/i/article")).map(link => (
                <LinkPreview key={link} link={link} />
              ))}
            </div>
          )}

          {/* Meta */}
          <div className="space-y-1 text-xs text-gray-400 pt-2 border-t border-gray-100">
            <div className="flex items-center gap-2">
              <Calendar size={12} /> Bookmarked: {bm.date}
            </div>
            <div className="flex items-center gap-2">
              <ExternalLink size={12} />
              <a href={bm.url} target="_blank" rel="noopener" className="text-blue-500 hover:underline">
                Open on X
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
