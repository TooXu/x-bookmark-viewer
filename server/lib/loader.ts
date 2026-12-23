import fs from "fs";
import os from "os";
import path from "path";
import { getEnrichmentVersionKey, loadEnrichmentIndex, urlHash } from "./enrichment";
import {
  getLocalVideoUrls,
  getMediaManifestMtime,
  resolveLocalAvatarUrl,
  resolveLocalMediaUrl,
} from "./media-map";
import { SearchableRecord } from "./search";
import { classifyTopics, detectContentFlags } from "./topics";
import { RawBookmark, BookmarkSummary } from "./types";

const JSONL_PATH = path.join(os.homedir(), ".fieldtheory/bookmarks/bookmarks.jsonl");
const MIN_VALID_MS = Date.UTC(2006, 0, 1);

function parseMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const t = new Date(raw).getTime();
  return Number.isNaN(t) ? null : t;
}

// X's GraphQL bookmark sortIndex encodes the exact bookmark creation timestamp
// in the upper bits: Unix epoch milliseconds << 20.
function decodeSortIndexMs(sortIndex: string | null | undefined): number | null {
  if (!sortIndex || !/^\d+$/.test(sortIndex)) return null;
  try {
    const ms = Number(BigInt(sortIndex) >> 20n);
    const maxValidMs = Date.now() + 365 * 24 * 3600 * 1000;
    if (ms >= MIN_VALID_MS && ms <= maxValidMs) return ms;
    return null;
  } catch {
    return null;
  }
}

// Format a UTC ms timestamp as YYYY-MM-DD in Beijing time (UTC+8).
function formatBeijingDate(ms: number | null): string {
  if (ms == null) return "";
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function sortKey(s: string | undefined): bigint {
  try {
    return s && /^\d+$/.test(s) ? BigInt(s) : 0n;
  } catch {
    return 0n;
  }
}

function extractDomain(links: string[], url: string): string {
  for (const link of links) {
    try {
      const host = new URL(link).hostname;
      if (!host.includes("x.com") && !host.includes("twitter.com")) return host;
    } catch {}
  }
  try {
    const host = new URL(url).hostname;
    if (host) return host;
  } catch {}
  return "x.com";
}

let cache: BookmarkSummary[] | null = null;
let searchCache: SearchableRecord[] | null = null;
let cacheMtimeMs = 0;
let cacheEnrichKey = "";
let cacheMediaMtimeMs = 0;

function ensureLoaded(): { bookmarks: BookmarkSummary[]; searchable: SearchableRecord[] } {
  let mtimeMs = 0;
  try {
    mtimeMs = fs.statSync(JSONL_PATH).mtimeMs;
  } catch {
    return { bookmarks: cache ?? [], searchable: searchCache ?? [] };
  }
  const enrichKey = getEnrichmentVersionKey();
  const mediaMtimeMs = getMediaManifestMtime();
  if (
    cache &&
    searchCache &&
    mtimeMs === cacheMtimeMs &&
    enrichKey === cacheEnrichKey &&
    mediaMtimeMs === cacheMediaMtimeMs
  ) {
    return { bookmarks: cache, searchable: searchCache };
  }

  let raw: string;
  try {
    raw = fs.readFileSync(JSONL_PATH, "utf-8");
  } catch {
    return { bookmarks: cache ?? [], searchable: searchCache ?? [] };
  }

  const enriched = loadEnrichmentIndex();
  const rows: {
    bm: BookmarkSummary;
    rec: SearchableRecord;
    _bmMs: number;
    _sort: bigint;
  }[] = [];

  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let rawBm: RawBookmark;
    try {
      rawBm = JSON.parse(line);
    } catch {
      // A partially written file (sync in progress): keep serving the previous cache.
      if (cache && searchCache) return { bookmarks: cache, searchable: searchCache };
      continue;
    }
    const eng = rawBm.engagement || ({} as RawBookmark["engagement"]);
    const media = rawBm.media || [];
    const links = rawBm.links || [];
    const text = rawBm.text || "";

    const postedMs = parseMs(rawBm.postedAt);
    const syncedMs = parseMs(rawBm.syncedAt);
    const bookmarkedMs =
      parseMs(rawBm.bookmarkedAt) ??
      decodeSortIndexMs(rawBm.sortIndex) ??
      syncedMs ??
      postedMs;

    const effectivePostedMs = postedMs ?? bookmarkedMs;
    const bookmarkedDate = formatBeijingDate(bookmarkedMs);
    const postedDate = formatBeijingDate(effectivePostedMs);
    const domain = extractDomain(links, rawBm.url);
    const flags = detectContentFlags(text, media, links);

    // Pull cached article / link preview / OCR if available on disk
    const cachedArticle = enriched.articles.get(rawBm.id);
    const articleTitle = cachedArticle?.title || "";
    const articleContent = cachedArticle?.content || "";
    const previewParts: string[] = [];
    for (const l of links) {
      const pv = enriched.previews.get(l) || enriched.previews.get(urlHash(l));
      if (pv) {
        if (pv.title) previewParts.push(pv.title);
        if (pv.description) previewParts.push(pv.description);
        if (pv.site) previewParts.push(pv.site);
      }
    }
    const previewText = previewParts.join(" ");
    const ocrText = enriched.ocr.get(rawBm.id) || "";

    const topicCorpus = [text, links.join(" "), articleTitle, articleContent.slice(0, 1500), previewText, ocrText]
      .filter(Boolean)
      .join(" ");
    const topics = classifyTopics(topicCorpus);

    const resolvedMedia = media.map((m) => resolveLocalMediaUrl(m));
    const resolvedAvatar = resolveLocalAvatarUrl(rawBm.authorProfileImageUrl || "");
    const localVideos = getLocalVideoUrls(rawBm.id);

    const bm: BookmarkSummary = {
      id: rawBm.id,
      url: rawBm.url,
      text,
      date: bookmarkedDate,
      bookmarkedDate,
      bookmarkedAt: bookmarkedMs != null ? new Date(bookmarkedMs).toISOString() : "",
      postedDate,
      postedAt: effectivePostedMs != null ? new Date(effectivePostedMs).toISOString() : "",
      syncedAt: rawBm.syncedAt,
      domain,
      authorHandle: rawBm.authorHandle || "",
      authorName: rawBm.authorName || "",
      authorAvatar: resolvedAvatar,
      authorBio: rawBm.author?.bio || "",
      followers: rawBm.author?.followerCount || 0,
      engagement: {
        likes: eng.likeCount || 0,
        retweets: eng.repostCount || 0,
        replies: eng.replyCount || 0,
        quotes: eng.quoteCount || 0,
        bookmarks: eng.bookmarkCount || 0,
      },
      media: resolvedMedia,
      ...(localVideos.length > 0 ? { localVideos } : {}),
      links,
      topics,
      ...flags,
      ...(articleTitle ? { articleTitle } : {}),
    };

    const rec: SearchableRecord = {
      bm,
      textLower: text.toLowerCase(),
      authorLower: `${bm.authorHandle} ${bm.authorName}`.toLowerCase(),
      bioLower: bm.authorBio.toLowerCase(),
      linksLower: links.join(" ").toLowerCase(),
      domainLower: domain.toLowerCase(),
      topicsLower: topics.map((t) => t.toLowerCase()),
      articleTitleLower: articleTitle.toLowerCase(),
      articleContentLower: articleContent.toLowerCase(),
      previewTextLower: previewText.toLowerCase(),
      ocrTextLower: ocrText.toLowerCase(),
    };

    rows.push({
      bm,
      rec,
      _bmMs: bookmarkedMs ?? 0,
      _sort: sortKey(rawBm.sortIndex),
    });
  }

  // Default order: newest bookmarked first (exact timestamp, tie-break by sortIndex).
  rows.sort((a, b) => {
    if (b._bmMs !== a._bmMs) return b._bmMs - a._bmMs;
    if (b._sort !== a._sort) return b._sort > a._sort ? 1 : -1;
    return b.bm.postedAt.localeCompare(a.bm.postedAt);
  });

  const reloaded = cache !== null;
  cache = rows.map((r) => r.bm);
  searchCache = rows.map((r) => r.rec);
  cacheMtimeMs = mtimeMs;
  cacheEnrichKey = enrichKey;
  cacheMediaMtimeMs = mediaMtimeMs;
  if (reloaded) console.log(`Reloaded ${cache.length} bookmarks (data updated)`);
  return { bookmarks: cache, searchable: searchCache };
}

export function loadBookmarks(): BookmarkSummary[] {
  return ensureLoaded().bookmarks;
}

export function loadSearchableBookmarks(): SearchableRecord[] {
  return ensureLoaded().searchable;
}
