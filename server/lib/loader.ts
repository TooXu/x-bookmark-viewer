import fs from "fs";
import os from "os";
import path from "path";
import { getEnrichmentVersionKey, loadEnrichmentIndex, urlHash } from "./enrichment";
import {
  getLearningBacklinkCounts,
  getReadVersion,
  isLearningEnabled,
  isLearningUiEnabled,
  loadBookmarkKnowledgeOverlay,
} from "./knowledge-store";
import {
  getLocalVideoUrls,
  getMediaManifestMtime,
  resolveLocalAvatarUrl,
  resolveLocalMediaUrl,
} from "./media-map";
import { SearchableRecord } from "./search";
import { classifyTopics, detectContentFlags } from "./topics";
import { ArchivedWebpageMeta, BookmarkSummary, QuotedTweet, RawBookmark } from "./types";

const MIN_VALID_MS = Date.UTC(2006, 0, 1);

function getJsonlPath(): string {
  const dataDir = process.env.X_DATA_DIR || path.join(os.homedir(), ".fieldtheory/bookmarks");
  return path.join(dataDir, "bookmarks.jsonl");
}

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
    } catch {
      // ignore invalid URL
    }
  }
  try {
    const host = new URL(url).hostname;
    if (host) return host;
  } catch {
    // ignore invalid URL
  }
  return "x.com";
}

let cache: BookmarkSummary[] | null = null;
let cacheById: Map<string, BookmarkSummary> = new Map();
let searchCache: SearchableRecord[] | null = null;
let cacheJsonlPath = "";
let cacheMtimeMs = 0;
let cacheEnrichKey = "";
let cacheMediaMtimeMs = 0;
let cacheReadVersion = -1;
let cacheLearningUiFlag = false;

function ensureLoaded(): {
  bookmarks: BookmarkSummary[];
  byId: Map<string, BookmarkSummary>;
  searchable: SearchableRecord[];
} {
  const jsonlPath = getJsonlPath();
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(jsonlPath).mtimeMs;
  } catch {
    return { bookmarks: cache ?? [], byId: cacheById, searchable: searchCache ?? [] };
  }
  const enrichKey = getEnrichmentVersionKey();
  const mediaMtimeMs = getMediaManifestMtime();
  const readVersion = getReadVersion();
  const learningUiFlag = isLearningEnabled() && isLearningUiEnabled();

  if (
    cache &&
    searchCache &&
    jsonlPath === cacheJsonlPath &&
    mtimeMs === cacheMtimeMs &&
    enrichKey === cacheEnrichKey &&
    mediaMtimeMs === cacheMediaMtimeMs &&
    readVersion === cacheReadVersion &&
    learningUiFlag === cacheLearningUiFlag
  ) {
    return { bookmarks: cache, byId: cacheById, searchable: searchCache };
  }

  let raw: string;
  try {
    raw = fs.readFileSync(jsonlPath, "utf-8");
  } catch {
    return { bookmarks: cache ?? [], byId: cacheById, searchable: searchCache ?? [] };
  }

  const enriched = loadEnrichmentIndex();
  const overlay = loadBookmarkKnowledgeOverlay();
  const backlinkCounts = learningUiFlag ? getLearningBacklinkCounts("global") : new Map<string, number>();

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
      if (cache && searchCache) return { bookmarks: cache, byId: cacheById, searchable: searchCache };
      continue;
    }
    const id = rawBm.id || rawBm.tweetId || "";
    if (!id) continue;

    const eng = rawBm.engagement || ({} as RawBookmark["engagement"]);
    const media = rawBm.media || [];
    const links = rawBm.links || [];
    const text = rawBm.text || "";
    const authorHandle = rawBm.authorHandle || "";
    const authorName = rawBm.authorName || "";
    const url =
      rawBm.url ||
      (authorHandle ? `https://x.com/${authorHandle}/status/${id}` : `https://x.com/i/web/status/${id}`);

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
    const domain = extractDomain(links, url);
    const flags = detectContentFlags(text, media, links);

    const quotedRaw =
      rawBm.quotedTweet && typeof rawBm.quotedTweet === "object" ? rawBm.quotedTweet : null;
    const quotedTweet: QuotedTweet | undefined =
      quotedRaw && (quotedRaw.text || quotedRaw.url)
        ? {
            ...(quotedRaw.id ? { id: quotedRaw.id } : {}),
            ...(quotedRaw.url ? { url: quotedRaw.url } : {}),
            text: quotedRaw.text || "",
            authorHandle: quotedRaw.authorHandle || "",
            authorName: quotedRaw.authorName || "",
            ...(quotedRaw.postedAt ? { postedAt: quotedRaw.postedAt } : {}),
          }
        : undefined;
    const quotedText = quotedTweet
      ? [quotedTweet.authorHandle, quotedTweet.authorName, quotedTweet.text].filter(Boolean).join(" ")
      : "";

    // Pull cached article / link preview / archived webpages / OCR if available on disk
    const cachedArticle = enriched.articles.get(id);
    const articleTitle = cachedArticle?.title || "";
    const articleContent = cachedArticle?.content || "";
    const previewParts: string[] = [];
    const archivedWebpages: ArchivedWebpageMeta[] = [];
    const seenWpUrls = new Set<string>();
    const webpageBodyParts: string[] = [];

    for (const l of links) {
      const pv = enriched.previews.get(l) || enriched.previews.get(urlHash(l));
      if (pv) {
        if (pv.title) previewParts.push(pv.title);
        if (pv.description) previewParts.push(pv.description);
        if (pv.site) previewParts.push(pv.site);
      }
      const wp = enriched.webpages.get(l) || enriched.webpages.get(urlHash(l));
      if (wp && wp.content) {
        const resolvedUrl = wp.url || l;
        if (!seenWpUrls.has(resolvedUrl)) {
          seenWpUrls.add(resolvedUrl);
          archivedWebpages.push({
            url: resolvedUrl,
            title: wp.title || "",
            siteName: wp.siteName || "",
          });
          if (wp.title) webpageBodyParts.push(wp.title);
          webpageBodyParts.push(wp.content);
        }
      }
    }
    const previewText = previewParts.join(" ");
    const webpageText = webpageBodyParts.join("\n");
    const ocrText = enriched.ocr.get(id) || "";

    const topicCorpus = [
      text,
      quotedText,
      links.join(" "),
      articleTitle,
      articleContent.slice(0, 1500),
      webpageText.slice(0, 1500),
      previewText,
      ocrText,
    ]
      .filter(Boolean)
      .join(" ");
    const topics = classifyTopics(topicCorpus);

    const resolvedMedia = media.map((m) => resolveLocalMediaUrl(m));
    const resolvedAvatar = resolveLocalAvatarUrl(rawBm.authorProfileImageUrl || "");
    const localVideos = getLocalVideoUrls(id);

    const ann = overlay.annotations.get(id);
    const aiSum = overlay.aiSummaries.get(id);
    const customTags = overlay.tagsByTweet.get(id) || [];
    const collections = overlay.collectionsByTweet.get(id) || [];
    const learningCount = learningUiFlag ? backlinkCounts.get(id) || 0 : undefined;

    const bm: BookmarkSummary = {
      id,
      url,
      text,
      ...(quotedTweet ? { quotedTweet } : {}),
      date: bookmarkedDate,
      bookmarkedDate,
      bookmarkedAt: bookmarkedMs != null ? new Date(bookmarkedMs).toISOString() : "",
      postedDate,
      postedAt: effectivePostedMs != null ? new Date(effectivePostedMs).toISOString() : "",
      syncedAt: rawBm.syncedAt || "",
      domain,
      authorHandle,
      authorName,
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
      ...(archivedWebpages.length > 0 ? { archivedWebpages, hasArchivedWebpage: true } : {}),
      ...(ann?.noteMd ? { note: ann.noteMd } : {}),
      ...(ann?.summary ? { summary: ann.summary } : {}),
      ...(aiSum
        ? {
            aiSummary: {
              oneLiner: aiSum.oneLiner,
              keyPoints: aiSum.keyPoints,
              keywords: aiSum.keywords,
              ...(aiSum.valueNote ? { valueNote: aiSum.valueNote } : {}),
              model: aiSum.model,
              imageCount: aiSum.imageCount,
              inputSources: aiSum.inputSources,
              updatedAt: aiSum.updatedAt,
            },
          }
        : {}),
      ...(ann?.starred ? { starred: true } : {}),
      ...(ann?.readStatus && ann.readStatus !== "unread" ? { readStatus: ann.readStatus } : {}),
      ...(customTags.length > 0 ? { customTags } : {}),
      ...(collections.length > 0 ? { collections } : {}),
      ...(learningCount && learningCount > 0 ? { learningCount } : {}),
    };

    const noteCorpus = [ann?.summary || "", ann?.noteMd || ""].filter(Boolean).join(" ");
    const aiSummaryCorpus = aiSum
      ? [aiSum.oneLiner, ...aiSum.keyPoints, ...aiSum.keywords, aiSum.valueNote]
          .filter(Boolean)
          .join(" ")
      : "";
    const rec: SearchableRecord = {
      bm,
      textLower: text.toLowerCase(),
      quotedLower: quotedText.toLowerCase(),
      authorLower: `${bm.authorHandle} ${bm.authorName}`.toLowerCase(),
      bioLower: bm.authorBio.toLowerCase(),
      linksLower: links.join(" ").toLowerCase(),
      domainLower: domain.toLowerCase(),
      topicsLower: topics.map((t) => t.toLowerCase()),
      customTagsLower: customTags.map((t) => t.toLowerCase()),
      noteLower: noteCorpus.toLowerCase(),
      aiSummaryLower: aiSummaryCorpus.toLowerCase(),
      articleTitleLower: articleTitle.toLowerCase(),
      articleContentLower: articleContent.toLowerCase(),
      webpageLower: webpageText.toLowerCase(),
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

  const reloaded = cache !== null && cacheJsonlPath === jsonlPath && mtimeMs !== cacheMtimeMs;
  cache = rows.map((r) => r.bm);
  cacheById = new Map(cache.map((b) => [b.id, b]));
  searchCache = rows.map((r) => r.rec);
  cacheJsonlPath = jsonlPath;
  cacheMtimeMs = mtimeMs;
  cacheEnrichKey = enrichKey;
  cacheMediaMtimeMs = mediaMtimeMs;
  cacheReadVersion = readVersion;
  cacheLearningUiFlag = learningUiFlag;
  if (reloaded) console.log(`Reloaded ${cache.length} bookmarks (data updated)`);
  return { bookmarks: cache, byId: cacheById, searchable: searchCache };
}

export function loadBookmarks(): BookmarkSummary[] {
  return ensureLoaded().bookmarks;
}

export function loadSearchableBookmarks(): SearchableRecord[] {
  return ensureLoaded().searchable;
}

export function bookmarkExistsInLoader(id: string): boolean {
  return ensureLoaded().byId.has(id);
}

export function resolveBookmarkLookupForWeb(
  id: string
): { id: string; authorHandle: string; url: string } | null {
  const bm = ensureLoaded().byId.get(id);
  if (!bm) return null;
  return { id: bm.id, authorHandle: bm.authorHandle, url: bm.url };
}
