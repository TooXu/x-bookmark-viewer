import fs from "fs";
import os from "os";
import path from "path";
import { RawBookmark, BookmarkSummary } from "./types";

const JSONL_PATH = path.join(os.homedir(), ".fieldtheory/bookmarks/bookmarks.jsonl");

function parseDate(raw: string | null): string {
  if (!raw) return "";
  try {
    return new Date(raw).toISOString().slice(0, 10);
  } catch {
    return "";
  }
}

function extractDomain(links: string[], url: string): string {
  for (const link of links) {
    try {
      const host = new URL(link).hostname;
      if (!host.includes("x.com") && !host.includes("twitter.com")) return host;
    } catch {}
  }
  return "x.com";
}

let cache: BookmarkSummary[] | null = null;

export function loadBookmarks(): BookmarkSummary[] {
  if (cache) return cache;

  const raw = fs.readFileSync(JSONL_PATH, "utf-8");
  const bookmarks: BookmarkSummary[] = [];

  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    const bm: RawBookmark = JSON.parse(line);
    const eng = bm.engagement;

    bookmarks.push({
      id: bm.id,
      url: bm.url,
      text: bm.text,
      date: parseDate(bm.bookmarkedAt) || bm.syncedAt.slice(0, 10),
      syncedAt: bm.syncedAt,
      domain: extractDomain(bm.links, bm.url),
      authorHandle: bm.authorHandle,
      authorName: bm.authorName,
      authorAvatar: bm.authorProfileImageUrl,
      authorBio: bm.author.bio || "",
      followers: bm.author.followerCount || 0,
      engagement: {
        likes: eng.likeCount || 0,
        retweets: eng.repostCount || 0,
        replies: eng.replyCount || 0,
        quotes: eng.quoteCount || 0,
        bookmarks: eng.bookmarkCount || 0,
      },
      media: bm.media || [],
      links: bm.links || [],
    });
  }

  bookmarks.sort((a, b) => b.date.localeCompare(a.date));
  cache = bookmarks;
  return bookmarks;
}
