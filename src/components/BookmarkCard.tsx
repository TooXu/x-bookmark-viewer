import { Heart, Repeat, MessageCircle, Bookmark, ExternalLink } from "lucide-react";
import type { BookmarkItem } from "../lib/types";
import { fmtNum, linkify } from "../lib/utils";
import { MediaGrid } from "./MediaGrid";
import { LinkPreview } from "./LinkPreview";

interface Props {
  bm: BookmarkItem;
  onImageClick: (url: string) => void;
  onSelect: (bm: BookmarkItem) => void;
}

export function BookmarkCard({ bm, onImageClick, onSelect }: Props) {
  const isArticle = bm.text.length < 50 && bm.links.some(l => l.includes("/i/article/"));

  return (
    <div
      onClick={() => onSelect(bm)}
      className="bg-white border border-gray-200 rounded-lg p-4 shadow-sm hover:border-blue-300 hover:shadow-md transition-all cursor-pointer"
    >
      {/* Author header */}
      <div className="flex items-center gap-3 mb-2">
        <img
          src={bm.authorAvatar}
          alt=""
          className="w-9 h-9 rounded-full bg-gray-100 shrink-0"
          onError={e => { (e.target as HTMLImageElement).style.display = "none"; }}
        />
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-sm truncate">{bm.authorName}</div>
          <div className="text-gray-500 text-xs">
            @{bm.authorHandle}
            {bm.followers > 0 && <span> · {fmtNum(bm.followers)} followers</span>}
          </div>
        </div>
        <span className="text-gray-400 text-xs shrink-0">📌 {bm.date}</span>
      </div>

      {/* Text */}
      {isArticle ? (
        <div className="flex items-center gap-2 text-sm text-gray-400 mb-2">
          <span className="bg-gray-100 text-gray-500 text-xs px-2 py-0.5 rounded-full">Article</span>
          Click to view details
        </div>
      ) : (
        <div
          className="text-sm whitespace-pre-wrap break-words mb-2 leading-relaxed max-h-32 overflow-hidden relative"
          dangerouslySetInnerHTML={{ __html: linkify(bm.text || "") }}
        />
      )}

      {/* Media */}
      <MediaGrid media={bm.media} onImageClick={onImageClick} />

      {/* Engagement */}
      <div className="flex gap-4 text-xs text-gray-500 mb-2">
        <span className="flex items-center gap-1"><Heart size={14} /> {fmtNum(bm.engagement.likes)}</span>
        <span className="flex items-center gap-1"><Repeat size={14} /> {fmtNum(bm.engagement.retweets)}</span>
        <span className="flex items-center gap-1"><MessageCircle size={14} /> {fmtNum(bm.engagement.replies)}</span>
        <span className="flex items-center gap-1"><Bookmark size={14} /> {fmtNum(bm.engagement.bookmarks)}</span>
      </div>

      {/* Link previews */}
      {bm.links.map(link => (
        <LinkPreview key={link} link={link} />
      ))}

      {/* Open on X */}
      <a
        href={bm.url}
        target="_blank"
        rel="noopener"
        className="inline-flex items-center gap-1 text-xs text-gray-400 hover:text-blue-600 mt-2 no-underline"
      >
        <ExternalLink size={12} /> Open on X
      </a>
    </div>
  );
}
