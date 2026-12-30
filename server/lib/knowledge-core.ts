import fs from "fs";
import os from "os";
import path from "path";
import { EmbeddingProvider, searchSemanticRankings } from "./embeddings.js";
import { getEnrichmentVersionKey, loadEnrichmentIndex, urlHash } from "./enrichment.js";
import {
  BookmarkAiSummaryRecord,
  FeedbackAdjustment,
  getAiSummaryStats,
  getEmbeddingStats,
  getReadVersion,
  getWebpageArchiveStats,
  loadBookmarkKnowledgeOverlay,
  ReadStatus,
} from "./knowledge-store.js";
import { ALL_TOPIC_LABELS, classifyTopics, detectContentFlags } from "./topics.js";

export const DATA_DIR = process.env.X_DATA_DIR || path.join(os.homedir(), ".fieldtheory/bookmarks");
export const JSONL_PATH = path.join(DATA_DIR, "bookmarks.jsonl");
export const STATUS_FILE = path.join(DATA_DIR, "sync-status.json");

const MIN_VALID_MS = Date.UTC(2006, 0, 1);

export interface QuotedTweet {
  id?: string;
  url?: string;
  text?: string;
  authorHandle?: string;
  authorName?: string;
  postedAt?: string;
}

interface RawBookmarkRow {
  id: string;
  tweetId?: string;
  url?: string;
  text?: string;
  authorHandle?: string;
  authorName?: string;
  author?: {
    bio?: string;
    followerCount?: number;
  };
  postedAt?: string;
  bookmarkedAt?: string | null;
  syncedAt?: string;
  sortIndex?: string;
  engagement?: {
    likeCount?: number;
    repostCount?: number;
    replyCount?: number;
    quoteCount?: number;
    bookmarkCount?: number;
  };
  authorProfileImageUrl?: string;
  media?: string[];
  links?: string[];
  quotedTweet?: QuotedTweet | null;
}

export type KnowledgeTypeFilter = "all" | "article" | "image" | "video" | "link";
export type KnowledgeSortMode = "relevance" | "bookmarked" | "posted" | "likes" | "bookmarks";

export interface ArchivedWebpageEntry {
  url: string;
  title: string;
  siteName: string;
  content: string;
}

export interface KnowledgeDoc {
  id: string;
  url: string;
  text: string;
  media: string[];
  authorProfileImageUrl: string;
  quotedTweet: QuotedTweet | null;
  articleTitle: string;
  articleContent: string;
  webpages: ArchivedWebpageEntry[];
  webpageTitle: string;
  webpageContent: string;
  webpageUrl: string;
  previewText: string;
  ocrText: string;
  note: string;
  summary: string;
  aiSummary: BookmarkAiSummaryRecord | null;
  starred: boolean;
  readStatus: ReadStatus;
  customTags: string[];
  collections: { id: string; name: string }[];
  authorHandle: string;
  authorName: string;
  authorBio: string;
  followers: number;
  bookmarkedDate: string;
  bookmarkedAt: string;
  postedDate: string;
  postedAt: string;
  syncedAt: string;
  domain: string;
  links: string[];
  topics: string[];
  isArticle: boolean;
  hasImage: boolean;
  hasVideo: boolean;
  hasExternalLink: boolean;
  engagement: {
    likes: number;
    retweets: number;
    replies: number;
    quotes: number;
    bookmarks: number;
  };
  // Precomputed lowercase fields for fast filter & phrase matching
  textLower: string;
  quotedLower: string;
  authorLower: string;
  domainLower: string;
  linksLower: string;
  topicsLower: string[];
  customTagsLower: string[];
  noteLower: string;
  aiSummaryLower: string;
  articleTitleLower: string;
  articleContentLower: string;
  webpageTitleLower: string;
  webpageContentLower: string;
  previewTextLower: string;
  ocrTextLower: string;
  // Precomputed BM25 field term frequencies and lengths
  fieldTf: {
    personal: Map<string, number>;
    aiSummary: Map<string, number>;
    articleTitle: Map<string, number>;
    text: Map<string, number>;
    quoted: Map<string, number>;
    meta: Map<string, number>;
    enrichment: Map<string, number>;
    articleContent: Map<string, number>;
    webpageContent: Map<string, number>;
  };
  fieldLen: {
    personal: number;
    aiSummary: number;
    articleTitle: number;
    text: number;
    quoted: number;
    meta: number;
    enrichment: number;
    articleContent: number;
    webpageContent: number;
  };
  _bmMs: number;
  _sort: bigint;
}

interface KnowledgeIndex {
  docs: KnowledgeDoc[];
  byId: Map<string, KnowledgeDoc>;
  df: Map<string, number>;
  avgLen: {
    personal: number;
    aiSummary: number;
    articleTitle: number;
    text: number;
    quoted: number;
    meta: number;
    enrichment: number;
    articleContent: number;
    webpageContent: number;
  };
  mtimeMs: number;
  enrichKey: string;
  readVersion: number;
}

const STOPWORDS = new Set([
  // English common stopwords
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "have", "has",
  "had", "not", "but", "you", "your", "can", "will", "just", "into", "about", "how", "what",
  "why", "when", "where", "which", "who", "all", "any", "more", "some", "out", "use", "using",
  "been", "being", "than", "then", "also", "its", "it", "is", "in", "on", "at", "to", "of",
  "by", "as", "or", "be", "an", "do", "if", "so", "my", "we", "our", "they", "their", "them",
  // Chinese common question/function stopwords
  "的", "了", "是", "在", "我", "有", "和", "就", "不", "人", "都", "一", "一个", "上", "也",
  "很", "到", "说", "要", "去", "你", "会", "着", "没有", "看", "好", "自己", "这", "那",
  "怎么", "如何", "什么", "哪些", "哪个", "为什么", "可以", "能否", "一下", "关于", "请问",
  "帮我", "帮忙", "给我", "结合", "根据", "之前", "收藏", "书签", "推文", "里面", "相关",
  "问题", "答案", "方案", "建议", "吗", "呢", "啊", "吧", "呀", "么", "与", "及", "或", "把",
  "被", "让", "对", "给", "从", "向", "以", "为", "而", "但", "但是", "如果", "因为", "所以",
]);

const segmenter = new Intl.Segmenter("zh-CN", { granularity: "word" });
const CJK_RE = /[\u4e00-\u9fff]/;
const ONLY_CJK_RE = /^[\u4e00-\u9fff]+$/;
const ALNUM_RE = /[a-z0-9]/;

export function tokenizeText(input: string, includeCjkBigrams = true): string[] {
  if (!input) return [];
  const lower = input.toLowerCase();
  const tokens: string[] = [];
  const singleCjkFallbacks: string[] = [];

  // Track adjacent CJK segments inside the same contiguous Han run so words that
  // Intl.Segmenter splits into single chars (e.g. 优+化, 工作+流) still produce
  // accurate 2-char/3-char phrases without flooding the index with noisy 1-char tokens.
  let prevCjkWord = "";
  let prevCjkEnd = -1;

  for (const part of segmenter.segment(lower)) {
    if (!part.isWordLike) {
      prevCjkWord = "";
      prevCjkEnd = -1;
      continue;
    }
    const w = part.segment.trim();
    if (!w) continue;

    if (ONLY_CJK_RE.test(w)) {
      const contiguous = prevCjkEnd === part.index && prevCjkWord.length > 0;
      if (contiguous && (prevCjkWord.length === 1 || w.length === 1)) {
        const merged = prevCjkWord + w;
        if (!STOPWORDS.has(merged)) tokens.push(merged);
        if (merged.length >= 3) {
          const tailBg = merged.slice(-2);
          if (!STOPWORDS.has(tailBg)) tokens.push(tailBg);
        }
      }

      if (w.length >= 2) {
        if (!STOPWORDS.has(w)) tokens.push(w);
        if (includeCjkBigrams && w.length >= 3) {
          for (let i = 0; i < w.length - 1; i++) {
            const bg = w.slice(i, i + 2);
            if (!STOPWORDS.has(bg)) tokens.push(bg);
          }
        }
      } else if (!STOPWORDS.has(w)) {
        singleCjkFallbacks.push(w);
      }

      if (STOPWORDS.has(w)) {
        prevCjkWord = "";
        prevCjkEnd = -1;
      } else {
        prevCjkWord = w;
        prevCjkEnd = part.index + part.segment.length;
      }
    } else {
      prevCjkWord = "";
      prevCjkEnd = -1;
      if (ALNUM_RE.test(w)) {
        if (w.length >= 2 && !STOPWORDS.has(w)) {
          tokens.push(w);
        }
      } else if (CJK_RE.test(w) && !STOPWORDS.has(w)) {
        tokens.push(w);
      }
    }
  }

  return tokens.length > 0 ? tokens : singleCjkFallbacks;
}

function buildTfMap(text: string): { tf: Map<string, number>; len: number } {
  const tokens = tokenizeText(text, true);
  const tf = new Map<string, number>();
  for (const t of tokens) {
    tf.set(t, (tf.get(t) || 0) + 1);
  }
  return { tf, len: tokens.length };
}

function parseMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const t = new Date(raw).getTime();
  return Number.isNaN(t) ? null : t;
}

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

let cachedIndex: KnowledgeIndex | null = null;

export function getKnowledgeIndex(): KnowledgeIndex {
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(JSONL_PATH).mtimeMs;
  } catch {
    if (cachedIndex) return cachedIndex;
    return {
      docs: [],
      byId: new Map(),
      df: new Map(),
      avgLen: {
        personal: 1,
        aiSummary: 1,
        articleTitle: 1,
        text: 1,
        quoted: 1,
        meta: 1,
        enrichment: 1,
        articleContent: 1,
        webpageContent: 1,
      },
      mtimeMs: 0,
      enrichKey: "",
      readVersion: 0,
    };
  }

  const enrichKey = getEnrichmentVersionKey();
  const readVersion = getReadVersion();
  if (
    cachedIndex &&
    cachedIndex.mtimeMs === mtimeMs &&
    cachedIndex.enrichKey === enrichKey &&
    cachedIndex.readVersion === readVersion
  ) {
    return cachedIndex;
  }

  let raw: string;
  try {
    raw = fs.readFileSync(JSONL_PATH, "utf-8");
  } catch {
    if (cachedIndex) return cachedIndex;
    return {
      docs: [],
      byId: new Map(),
      df: new Map(),
      avgLen: {
        personal: 1,
        aiSummary: 1,
        articleTitle: 1,
        text: 1,
        quoted: 1,
        meta: 1,
        enrichment: 1,
        articleContent: 1,
        webpageContent: 1,
      },
      mtimeMs: 0,
      enrichKey: "",
      readVersion: 0,
    };
  }

  const enriched = loadEnrichmentIndex();
  const overlay = loadBookmarkKnowledgeOverlay();
  const docs: KnowledgeDoc[] = [];

  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let row: RawBookmarkRow;
    try {
      row = JSON.parse(line) as RawBookmarkRow;
    } catch {
      if (cachedIndex) return cachedIndex;
      continue;
    }

    const id = row.id || row.tweetId || "";
    if (!id) continue;

    const eng = row.engagement || {};
    const media = row.media || [];
    const links = row.links || [];
    const text = row.text || "";
    const authorHandle = row.authorHandle || "";
    const authorName = row.authorName || "";
    const url =
      row.url ||
      (authorHandle ? `https://x.com/${authorHandle}/status/${id}` : `https://x.com/i/web/status/${id}`);

    const postedMs = parseMs(row.postedAt);
    const syncedMs = parseMs(row.syncedAt);
    const bookmarkedMs =
      parseMs(row.bookmarkedAt) ??
      decodeSortIndexMs(row.sortIndex) ??
      syncedMs ??
      postedMs;
    const effectivePostedMs = postedMs ?? bookmarkedMs;

    const bookmarkedDate = formatBeijingDate(bookmarkedMs);
    const postedDate = formatBeijingDate(effectivePostedMs);
    const domain = extractDomain(links, url);
    const flags = detectContentFlags(text, media, links);

    const quotedRaw = row.quotedTweet && typeof row.quotedTweet === "object" ? row.quotedTweet : null;
    const quotedTweet: QuotedTweet | null =
      quotedRaw && (quotedRaw.text || quotedRaw.url)
        ? {
            id: quotedRaw.id,
            url: quotedRaw.url,
            text: quotedRaw.text || "",
            authorHandle: quotedRaw.authorHandle || "",
            authorName: quotedRaw.authorName || "",
            postedAt: quotedRaw.postedAt || "",
          }
        : null;
    const quotedText = quotedTweet
      ? [quotedTweet.authorHandle, quotedTweet.authorName, quotedTweet.text].filter(Boolean).join(" ")
      : "";

    const cachedArticle = enriched.articles.get(id);
    const articleTitle = cachedArticle?.title || "";
    const articleContent = cachedArticle?.content || "";

    const previewParts: string[] = [];
    const webpages: ArchivedWebpageEntry[] = [];
    const seenWebpageUrl = new Set<string>();
    const webpageTitleParts: string[] = [];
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
        if (!seenWebpageUrl.has(resolvedUrl)) {
          seenWebpageUrl.add(resolvedUrl);
          webpages.push({
            url: resolvedUrl,
            title: wp.title || "",
            siteName: wp.siteName || "",
            content: wp.content,
          });
          if (wp.title) webpageTitleParts.push(wp.title);
          webpageBodyParts.push(wp.content);
        }
      }
    }
    const primaryWebpageUrl = webpages.length === 1 ? webpages[0].url : "";
    const previewText = previewParts.join(" ");
    const webpageTitle = webpageTitleParts.join(" · ");
    const webpageContent = webpageBodyParts.join("\n\n---\n\n");
    const ocrText = enriched.ocr.get(id) || "";

    const topicCorpus = [
      text,
      quotedText,
      links.join(" "),
      articleTitle,
      articleContent.slice(0, 1500),
      webpageTitle,
      webpageContent.slice(0, 1500),
      previewText,
      ocrText,
    ]
      .filter(Boolean)
      .join(" ");
    const topics = classifyTopics(topicCorpus);

    const ann = overlay.annotations.get(id);
    const aiSummary = overlay.aiSummaries.get(id) || null;
    const note = ann?.noteMd || "";
    const summary = ann?.summary || "";
    const starred = Boolean(ann?.starred);
    const readStatus: ReadStatus = ann?.readStatus || "unread";
    const customTags = overlay.tagsByTweet.get(id) || [];
    const collections = overlay.collectionsByTweet.get(id) || [];
    const personalCorpus = [summary, note, customTags.join(" ")].filter(Boolean).join(" ");
    const aiSummaryCorpus = aiSummary
      ? [aiSummary.oneLiner, ...aiSummary.keyPoints, ...aiSummary.keywords, aiSummary.valueNote]
          .filter(Boolean)
          .join(" ")
      : "";

    const tfPersonal = buildTfMap(personalCorpus);
    const tfAiSummary = buildTfMap(aiSummaryCorpus);
    const tfArticleTitle = buildTfMap(articleTitle);
    const tfText = buildTfMap(text);
    const tfQuoted = buildTfMap(quotedText);
    const tfMeta = buildTfMap([authorHandle, authorName, topics.join(" "), domain, links.join(" ")].join(" "));
    const tfEnrichment = buildTfMap([previewText, webpageTitle, ocrText].join(" "));
    const tfArticleContent = buildTfMap(articleContent);
    const tfWebpageContent = buildTfMap(webpageContent);

    docs.push({
      id,
      url,
      text,
      media,
      authorProfileImageUrl: row.authorProfileImageUrl || "",
      quotedTweet,
      articleTitle,
      articleContent,
      webpages,
      webpageTitle,
      webpageContent,
      webpageUrl: primaryWebpageUrl,
      previewText,
      ocrText,
      note,
      summary,
      aiSummary,
      starred,
      readStatus,
      customTags,
      collections,
      authorHandle,
      authorName,
      authorBio: row.author?.bio || "",
      followers: row.author?.followerCount || 0,
      bookmarkedDate,
      bookmarkedAt: bookmarkedMs != null ? new Date(bookmarkedMs).toISOString() : "",
      postedDate,
      postedAt: effectivePostedMs != null ? new Date(effectivePostedMs).toISOString() : "",
      syncedAt: row.syncedAt || "",
      domain,
      links,
      topics,
      ...flags,
      engagement: {
        likes: eng.likeCount || 0,
        retweets: eng.repostCount || 0,
        replies: eng.replyCount || 0,
        quotes: eng.quoteCount || 0,
        bookmarks: eng.bookmarkCount || 0,
      },
      textLower: text.toLowerCase(),
      quotedLower: quotedText.toLowerCase(),
      authorLower: `${authorHandle} ${authorName}`.toLowerCase(),
      domainLower: domain.toLowerCase(),
      linksLower: links.join(" ").toLowerCase(),
      topicsLower: topics.map((t) => t.toLowerCase()),
      customTagsLower: customTags.map((t) => t.toLowerCase()),
      noteLower: [summary, note].filter(Boolean).join(" ").toLowerCase(),
      aiSummaryLower: aiSummaryCorpus.toLowerCase(),
      articleTitleLower: articleTitle.toLowerCase(),
      articleContentLower: articleContent.toLowerCase(),
      webpageTitleLower: webpageTitle.toLowerCase(),
      webpageContentLower: webpageContent.toLowerCase(),
      previewTextLower: previewText.toLowerCase(),
      ocrTextLower: ocrText.toLowerCase(),
      fieldTf: {
        personal: tfPersonal.tf,
        aiSummary: tfAiSummary.tf,
        articleTitle: tfArticleTitle.tf,
        text: tfText.tf,
        quoted: tfQuoted.tf,
        meta: tfMeta.tf,
        enrichment: tfEnrichment.tf,
        articleContent: tfArticleContent.tf,
        webpageContent: tfWebpageContent.tf,
      },
      fieldLen: {
        personal: tfPersonal.len,
        aiSummary: tfAiSummary.len,
        articleTitle: tfArticleTitle.len,
        text: tfText.len,
        quoted: tfQuoted.len,
        meta: tfMeta.len,
        enrichment: tfEnrichment.len,
        articleContent: tfArticleContent.len,
        webpageContent: tfWebpageContent.len,
      },
      _bmMs: bookmarkedMs ?? 0,
      _sort: sortKey(row.sortIndex),
    });
  }

  docs.sort((a, b) => {
    if (b._bmMs !== a._bmMs) return b._bmMs - a._bmMs;
    if (b._sort !== a._sort) return b._sort > a._sort ? 1 : -1;
    return b.postedAt.localeCompare(a.postedAt);
  });

  cachedIndex = indexDocuments(docs, mtimeMs, enrichKey, readVersion);
  return cachedIndex;
}

// Recompute document frequencies for the private no-summary control group.
export function withoutAiSummaries(index: KnowledgeIndex): KnowledgeIndex {
  const docs = index.docs.map(d => d.aiSummary ? {
    ...d,
    aiSummary: null,
    aiSummaryLower: "",
    fieldTf: { ...d.fieldTf, aiSummary: new Map<string, number>() },
    fieldLen: { ...d.fieldLen, aiSummary: 0 },
  } : d);
  return indexDocuments(docs, index.mtimeMs, index.enrichKey, index.readVersion);
}

function indexDocuments(docs: KnowledgeDoc[], mtimeMs: number, enrichKey: string, readVersion: number): KnowledgeIndex {
  const byId = new Map<string, KnowledgeDoc>();
  const df = new Map<string, number>();
  const sumLen = {
    personal: 0,
    aiSummary: 0,
    articleTitle: 0,
    text: 0,
    quoted: 0,
    meta: 0,
    enrichment: 0,
    articleContent: 0,
    webpageContent: 0,
  };

  for (const d of docs) {
    byId.set(d.id, d);
    sumLen.personal += d.fieldLen.personal;
    sumLen.aiSummary += d.fieldLen.aiSummary;
    sumLen.articleTitle += d.fieldLen.articleTitle;
    sumLen.text += d.fieldLen.text;
    sumLen.quoted += d.fieldLen.quoted;
    sumLen.meta += d.fieldLen.meta;
    sumLen.enrichment += d.fieldLen.enrichment;
    sumLen.articleContent += d.fieldLen.articleContent;
    sumLen.webpageContent += d.fieldLen.webpageContent;

    const seen = new Set<string>();
    for (const tfMap of Object.values(d.fieldTf)) {
      for (const term of tfMap.keys()) {
        seen.add(term);
      }
    }
    for (const term of seen) {
      df.set(term, (df.get(term) || 0) + 1);
    }
  }

  const n = Math.max(1, docs.length);
  return {
    docs,
    byId,
    df,
    avgLen: {
      personal: Math.max(1, sumLen.personal / n),
      aiSummary: Math.max(1, sumLen.aiSummary / n),
      articleTitle: Math.max(1, sumLen.articleTitle / n),
      text: Math.max(1, sumLen.text / n),
      quoted: Math.max(1, sumLen.quoted / n),
      meta: Math.max(1, sumLen.meta / n),
      enrichment: Math.max(1, sumLen.enrichment / n),
      articleContent: Math.max(1, sumLen.articleContent / n),
      webpageContent: Math.max(1, sumLen.webpageContent / n),
    },
    mtimeMs,
    enrichKey,
    readVersion,
  };
}

export interface ParsedSearchQuery {
  phrases: string[];
  freeText: string;
  excludedTerms: string[];
  authors: string[];
  excludedAuthors: string[];
  domains: string[];
  excludedDomains: string[];
  tags: string[];
  excludedTags: string[];
  typeFilter: KnowledgeTypeFilter | null;
}

export function parseSearchQuery(raw: string): ParsedSearchQuery {
  const res: ParsedSearchQuery = {
    phrases: [],
    freeText: "",
    excludedTerms: [],
    authors: [],
    excludedAuthors: [],
    domains: [],
    excludedDomains: [],
    tags: [],
    excludedTags: [],
    typeFilter: null,
  };
  if (!raw || !raw.trim()) return res;

  const freeParts: string[] = [];
  const tokenRe = /(-?)(?:(author|from|domain|site|tag|topic|type):)?(?:"([^"]+)"|'([^']+)'|(\S+))/gi;
  let m: RegExpExecArray | null;

  while ((m = tokenRe.exec(raw)) !== null) {
    const neg = m[1] === "-";
    const field = (m[2] || "").toLowerCase();
    const quoted = m[3] ?? m[4];
    const bare = m[5];
    const value = (quoted ?? bare ?? "").trim().toLowerCase();
    if (!value) continue;

    if (field === "author" || field === "from") {
      const clean = value.replace(/^@/, "");
      if (clean) (neg ? res.excludedAuthors : res.authors).push(clean);
    } else if (field === "domain" || field === "site") {
      (neg ? res.excludedDomains : res.domains).push(value);
    } else if (field === "tag" || field === "topic") {
      (neg ? res.excludedTags : res.tags).push(value);
    } else if (field === "type" && !neg) {
      if (value === "article" || value === "长文") res.typeFilter = "article";
      else if (value === "image" || value === "图片") res.typeFilter = "image";
      else if (value === "video" || value === "视频") res.typeFilter = "video";
      else if (value === "link" || value === "外链") res.typeFilter = "link";
    } else if (neg) {
      res.excludedTerms.push(value);
    } else if (quoted !== undefined) {
      res.phrases.push(value);
      freeParts.push(value);
    } else {
      freeParts.push(value);
    }
  }

  res.freeText = freeParts.join(" ");
  return res;
}

export function matchesType(doc: Pick<KnowledgeDoc, "isArticle" | "hasImage" | "hasVideo" | "hasExternalLink">, type: KnowledgeTypeFilter): boolean {
  switch (type) {
    case "article":
      return doc.isArticle;
    case "image":
      return doc.hasImage;
    case "video":
      return doc.hasVideo;
    case "link":
      return doc.hasExternalLink;
    case "all":
    default:
      return true;
  }
}

function bm25Field(tf: number, len: number, avgLen: number, idf: number, k1 = 1.2, b = 0.6): number {
  if (tf <= 0) return 0;
  return idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * len) / Math.max(1, avgLen))));
}

function extractExcerpt(source: string, terms: string[], maxLen = 260): string {
  const clean = source.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  if (clean.length <= maxLen) return clean;

  const lower = clean.toLowerCase();
  let bestPos = -1;
  for (const term of terms) {
    if (!term || term.length < 2) continue;
    const idx = lower.indexOf(term);
    if (idx !== -1 && (bestPos === -1 || idx < bestPos)) {
      bestPos = idx;
    }
  }

  if (bestPos === -1) {
    return `${clean.slice(0, maxLen - 1)}…`;
  }

  const lead = Math.floor(maxLen * 0.35);
  const start = Math.max(0, bestPos - lead);
  const end = Math.min(clean.length, start + maxLen);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < clean.length ? "…" : "";
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
}

export interface SearchParams {
  index?: KnowledgeIndex;
  query: string;
  author?: string;
  topic?: string;
  type?: KnowledgeTypeFilter;
  dateFrom?: string;
  dateTo?: string;
  dateField?: "bookmarked" | "posted";
  matchMode?: "bm25" | "hybrid" | "all";
  limit?: number;
  offset?: number;
  aliasExpansions?: string[];
  feedbackByTweet?: Map<string, FeedbackAdjustment>;
  providerOverride?: EmbeddingProvider;
}

export interface SearchHitItem {
  id: string;
  url: string;
  authorHandle: string;
  authorName: string;
  bookmarkedDate: string;
  postedDate: string;
  topics: string[];
  isArticle: boolean;
  hasArticleContent: boolean;
  hasWebpageContent: boolean;
  hasQuotedTweet: boolean;
  hasAiSummary?: boolean;
  aiSummaryOneLiner?: string;
  articleTitle?: string;
  webpageTitle?: string;
  score: number;
  matchedFields: string[];
  matchedTerms: string[];
  snippet: string;
  articleSnippet?: string;
  webpageSnippet?: string;
  quotedSnippet?: string;
  feedbackMultiplier?: number;
  links: string[];
  engagement: KnowledgeDoc["engagement"];
}

export interface SearchResultPayload {
  total: number;
  count: number;
  offset: number;
  hasMore: boolean;
  nextOffset?: number;
  queryTerms: string[];
  expandedTerms?: string[];
  retrievalMode?: "bm25" | "hybrid_rrf" | "bm25_fallback" | "all" | "filter_only";
  feedbackAdjustedIds?: string[];
  items: SearchHitItem[];
}

export interface InternalRankedHit {
  doc: KnowledgeDoc;
  score: number;
  matchedFields: string[];
  matchedTerms: string[];
  feedbackMultiplier?: number;
}

function runLexicalSearchInternal(params: SearchParams): {
  index: KnowledgeIndex;
  pq: ParsedSearchQuery;
  queryTerms: string[];
  expandedTerms: string[];
  eligibleDocIds: Set<string>;
  hits: InternalRankedHit[];
  feedbackAdjustedIds: string[];
} {
  const index = params.index ?? getKnowledgeIndex();
  const pq = parseSearchQuery(params.query || "");

  const effectiveType: KnowledgeTypeFilter =
    params.type && params.type !== "all" ? params.type : pq.typeFilter || "all";
  const authorFilter = (params.author || "").trim().toLowerCase().replace(/^@/, "");
  const topicFilter = (params.topic || "").trim().toLowerCase();
  const dateField = params.dateField === "posted" ? "posted" : "bookmarked";
  const matchMode = params.matchMode === "all" ? "all" : "bm25";

  const rawTokens = tokenizeText(pq.freeText, true);
  const queryTerms = Array.from(new Set(rawTokens));
  if (queryTerms.length === 0 && pq.freeText.trim()) {
    for (const part of pq.freeText.toLowerCase().split(/\s+/).filter(Boolean)) {
      if (!queryTerms.includes(part)) queryTerms.push(part);
    }
  }

  // 1-hop synonym expansions (NEVER applied in matchMode='all')
  const queryTermSet = new Set(queryTerms);
  const expandedTerms: string[] = [];
  if (matchMode !== "all" && params.aliasExpansions?.length) {
    for (const phrase of params.aliasExpansions.slice(0, 3)) {
      const expTokens = tokenizeText(phrase.toLowerCase(), true);
      if (expTokens.length === 0) {
        for (const p of phrase.toLowerCase().split(/\s+/).filter(Boolean)) {
          if (!queryTermSet.has(p) && !expandedTerms.includes(p)) expandedTerms.push(p);
        }
      } else {
        for (const t of expTokens) {
          if (!queryTermSet.has(t) && !expandedTerms.includes(t)) expandedTerms.push(t);
        }
      }
    }
  }

  const allScoringTerms = [...queryTerms, ...expandedTerms];
  const N = Math.max(1, index.docs.length);
  const idfMap = new Map<string, number>();
  for (const t of allScoringTerms) {
    const dfVal = index.df.get(t) || 0;
    idfMap.set(t, Math.log(1 + (N - dfVal + 0.5) / (dfVal + 0.5)));
  }

  const eligibleDocIds = new Set<string>();
  const hits: InternalRankedHit[] = [];
  const feedbackAdjustedIds: string[] = [];

  const scoreSingleTerm = (doc: KnowledgeDoc, term: string, idf: number, matchedFields: Set<string>): number => {
    let termScore = 0;

    // Personal notes & custom tags carry the highest signal-to-noise weight (4.5)
    const tfPersonal = doc.fieldTf.personal.get(term) || 0;
    if (tfPersonal > 0) {
      termScore += 4.5 * bm25Field(tfPersonal, doc.fieldLen.personal, index.avgLen.personal, idf);
      matchedFields.add("note");
    }

    const tfTitle = doc.fieldTf.articleTitle.get(term) || 0;
    if (tfTitle > 0) {
      termScore += 4.0 * bm25Field(tfTitle, doc.fieldLen.articleTitle, index.avgLen.articleTitle, idf);
      matchedFields.add("article_title");
    }

    const tfAiSummary = doc.fieldTf.aiSummary.get(term) || 0;
    if (tfAiSummary > 0) {
      termScore += 3.2 * bm25Field(tfAiSummary, doc.fieldLen.aiSummary, index.avgLen.aiSummary, idf);
      matchedFields.add("ai_summary");
    }

    const tfText = doc.fieldTf.text.get(term) || 0;
    if (tfText > 0) {
      termScore += 3.0 * bm25Field(tfText, doc.fieldLen.text, index.avgLen.text, idf);
      matchedFields.add("text");
    }

    const tfQuoted = doc.fieldTf.quoted.get(term) || 0;
    if (tfQuoted > 0) {
      termScore += 2.4 * bm25Field(tfQuoted, doc.fieldLen.quoted, index.avgLen.quoted, idf);
      matchedFields.add("quoted_tweet");
    }

    const tfMeta = doc.fieldTf.meta.get(term) || 0;
    if (tfMeta > 0) {
      termScore += 1.8 * bm25Field(tfMeta, doc.fieldLen.meta, index.avgLen.meta, idf);
      matchedFields.add("meta");
    }

    const tfEnrich = doc.fieldTf.enrichment.get(term) || 0;
    if (tfEnrich > 0) {
      termScore += 2.0 * bm25Field(tfEnrich, doc.fieldLen.enrichment, index.avgLen.enrichment, idf);
      matchedFields.add("enrichment");
    }

    const tfArt = doc.fieldTf.articleContent.get(term) || 0;
    if (tfArt > 0) {
      termScore += 1.6 * bm25Field(tfArt, doc.fieldLen.articleContent, index.avgLen.articleContent, idf);
      matchedFields.add("article");
    }

    const tfWeb = doc.fieldTf.webpageContent.get(term) || 0;
    if (tfWeb > 0) {
      termScore += 1.6 * bm25Field(tfWeb, doc.fieldLen.webpageContent, index.avgLen.webpageContent, idf);
      matchedFields.add("webpage");
    }

    if (termScore === 0 && term.length >= 2) {
      if (doc.noteLower.includes(term) || doc.customTagsLower.some((ct) => ct.includes(term))) {
        termScore += 3.5 * idf;
        matchedFields.add("note");
      } else if (doc.articleTitleLower.includes(term)) {
        termScore += 3.0 * idf;
        matchedFields.add("article_title");
      } else if (doc.aiSummaryLower.includes(term)) {
        termScore += 2.4 * idf;
        matchedFields.add("ai_summary");
      } else if (doc.textLower.includes(term)) {
        termScore += 2.2 * idf;
        matchedFields.add("text");
      } else if (doc.quotedLower.includes(term)) {
        termScore += 1.8 * idf;
        matchedFields.add("quoted_tweet");
      } else if (doc.articleContentLower.includes(term)) {
        termScore += 1.2 * idf;
        matchedFields.add("article");
      } else if (doc.webpageTitleLower.includes(term) || doc.webpageContentLower.includes(term)) {
        termScore += 1.2 * idf;
        matchedFields.add("webpage");
      } else if (doc.authorLower.includes(term) || doc.linksLower.includes(term)) {
        termScore += 1.2 * idf;
        matchedFields.add("meta");
      }
    }

    return termScore;
  };

  for (const doc of index.docs) {
    if (effectiveType !== "all" && !matchesType(doc, effectiveType)) continue;
    if (authorFilter && !doc.authorLower.includes(authorFilter)) continue;
    if (topicFilter && !doc.topicsLower.some((tp) => tp.includes(topicFilter))) continue;

    if (params.dateFrom || params.dateTo) {
      const d = dateField === "posted" ? doc.postedDate : doc.bookmarkedDate;
      if (params.dateFrom && d < params.dateFrom) continue;
      if (params.dateTo && d > params.dateTo) continue;
    }

    let failed = false;
    for (const a of pq.authors) {
      if (!doc.authorLower.includes(a)) {
        failed = true;
        break;
      }
    }
    if (failed) continue;

    for (const a of pq.excludedAuthors) {
      if (doc.authorLower.includes(a)) {
        failed = true;
        break;
      }
    }
    if (failed) continue;

    for (const d of pq.domains) {
      if (!doc.domainLower.includes(d) && !doc.linksLower.includes(d)) {
        failed = true;
        break;
      }
    }
    if (failed) continue;

    for (const d of pq.excludedDomains) {
      if (doc.domainLower.includes(d) || doc.linksLower.includes(d)) {
        failed = true;
        break;
      }
    }
    if (failed) continue;

    for (const t of pq.tags) {
      if (!doc.topicsLower.some((tp) => tp.includes(t)) && !doc.customTagsLower.some((ct) => ct.includes(t))) {
        failed = true;
        break;
      }
    }
    if (failed) continue;

    for (const t of pq.excludedTags) {
      if (doc.topicsLower.some((tp) => tp.includes(t)) || doc.customTagsLower.some((ct) => ct.includes(t))) {
        failed = true;
        break;
      }
    }
    if (failed) continue;

    for (const ex of pq.excludedTerms) {
      if (
        doc.textLower.includes(ex) ||
        doc.noteLower.includes(ex) ||
        doc.aiSummaryLower.includes(ex) ||
        doc.customTagsLower.some((ct) => ct.includes(ex)) ||
        doc.quotedLower.includes(ex) ||
        doc.articleTitleLower.includes(ex) ||
        doc.articleContentLower.includes(ex) ||
        doc.webpageTitleLower.includes(ex) ||
        doc.webpageContentLower.includes(ex) ||
        doc.previewTextLower.includes(ex) ||
        doc.ocrTextLower.includes(ex) ||
        doc.authorLower.includes(ex)
      ) {
        failed = true;
        break;
      }
    }
    if (failed) continue;

    for (const ph of pq.phrases) {
      const hasPh =
        doc.textLower.includes(ph) ||
        doc.noteLower.includes(ph) ||
        doc.aiSummaryLower.includes(ph) ||
        doc.customTagsLower.some((ct) => ct.includes(ph)) ||
        doc.quotedLower.includes(ph) ||
        doc.articleTitleLower.includes(ph) ||
        doc.articleContentLower.includes(ph) ||
        doc.webpageTitleLower.includes(ph) ||
        doc.webpageContentLower.includes(ph) ||
        doc.previewTextLower.includes(ph) ||
        doc.ocrTextLower.includes(ph);
      if (!hasPh) {
        failed = true;
        break;
      }
    }
    if (failed) continue;

    // Document passed ALL hard filters, phrases, and exclusions
    eligibleDocIds.add(doc.id);

    if (queryTerms.length === 0) {
      hits.push({ doc, score: 1, matchedFields: [], matchedTerms: [] });
      continue;
    }

    let literalScore = 0;
    let expandedScore = 0;
    const matchedFields = new Set<string>();
    const matchedLiteralTerms: string[] = [];
    const matchedExpandedTerms: string[] = [];

    for (const term of queryTerms) {
      const idf = idfMap.get(term) || 1;
      const ts = scoreSingleTerm(doc, term, idf, matchedFields);
      if (ts > 0) {
        literalScore += ts;
        matchedLiteralTerms.push(term);
      }
    }

    for (const expTerm of expandedTerms) {
      const idf = idfMap.get(expTerm) || 1;
      const ts = scoreSingleTerm(doc, expTerm, idf, matchedFields);
      if (ts > 0) {
        expandedScore += 0.85 * ts;
        matchedExpandedTerms.push(expTerm);
      }
    }

    if (matchedLiteralTerms.length === 0 && matchedExpandedTerms.length === 0) continue;
    if (matchMode === "all" && matchedLiteralTerms.length < queryTerms.length) continue;

    let score = literalScore + expandedScore;
    if (matchedLiteralTerms.length > 0) {
      const coverage = matchedLiteralTerms.length / Math.max(1, queryTerms.length);
      score *= 0.4 + 0.6 * Math.pow(coverage, 1.3);
    } else {
      // Matched strictly via 1-hop synonym alias bridging
      const expCov = matchedExpandedTerms.length / Math.max(1, expandedTerms.length);
      score *= 0.45 + 0.45 * Math.pow(expCov, 1.1);
    }

    for (const ph of pq.phrases) {
      if (doc.articleTitleLower.includes(ph) || doc.textLower.includes(ph)) {
        score += 4.0;
      } else if (doc.aiSummaryLower.includes(ph)) {
        score += 3.0;
      } else if (doc.articleContentLower.includes(ph) || doc.webpageContentLower.includes(ph)) {
        score += 2.0;
      }
    }

    score += 0.08 * Math.log10(doc.engagement.likes + doc.engagement.bookmarks + 1);

    // Bounded intent-scoped feedback multiplier (never promotes 0-score documents)
    let feedbackMultiplier: number | undefined;
    const fb = params.feedbackByTweet?.get(doc.id);
    if (fb && score > 0 && fb.multiplier !== 1) {
      score *= fb.multiplier;
      feedbackMultiplier = Math.round(fb.multiplier * 1000) / 1000;
      feedbackAdjustedIds.push(doc.id);
    }

    hits.push({
      doc,
      score: Math.round(score * 100) / 100,
      matchedFields: Array.from(matchedFields),
      matchedTerms: [...matchedLiteralTerms, ...matchedExpandedTerms],
      ...(feedbackMultiplier !== undefined ? { feedbackMultiplier } : {}),
    });
  }

  if (queryTerms.length > 0) {
    hits.sort((a, b) => b.score - a.score || b.doc._bmMs - a.doc._bmMs);
  }

  return {
    index,
    pq,
    queryTerms,
    expandedTerms,
    eligibleDocIds,
    hits,
    feedbackAdjustedIds,
  };
}

function formatSearchResultsPage(
  hits: InternalRankedHit[],
  pq: ParsedSearchQuery,
  queryTerms: string[],
  expandedTerms: string[],
  limit: number,
  offset: number,
  retrievalMode: SearchResultPayload["retrievalMode"],
  feedbackAdjustedIds: string[]
): SearchResultPayload {
  const total = hits.length;
  const pageHits = hits.slice(offset, offset + limit);
  const highlightLookup = [...pq.phrases, ...queryTerms, ...expandedTerms];

  const items: SearchHitItem[] = pageHits.map(
    ({ doc, score, matchedFields, matchedTerms, feedbackMultiplier }) => {
      const snippet = extractExcerpt(doc.text, highlightLookup, 260);
      const articleSnippet =
        doc.articleContent &&
        (matchedFields.includes("article") || matchedFields.includes("article_title") || doc.text.length < 80)
          ? extractExcerpt(doc.articleContent, highlightLookup, 320)
          : undefined;
      const webpageSnippet =
        doc.webpageContent && matchedFields.includes("webpage")
          ? extractExcerpt(doc.webpageContent, highlightLookup, 280)
          : undefined;
      const quotedSnippet =
        doc.quotedTweet?.text && matchedFields.includes("quoted_tweet")
          ? extractExcerpt(doc.quotedTweet.text, highlightLookup, 220)
          : undefined;

      return {
        id: doc.id,
        url: doc.url,
        authorHandle: doc.authorHandle,
        authorName: doc.authorName,
        bookmarkedDate: doc.bookmarkedDate,
        postedDate: doc.postedDate,
        topics: doc.topics,
        isArticle: doc.isArticle,
        hasArticleContent: Boolean(doc.articleContent),
        hasWebpageContent: Boolean(doc.webpageContent),
        hasQuotedTweet: Boolean(doc.quotedTweet?.text),
        ...(doc.aiSummary
          ? { hasAiSummary: true, aiSummaryOneLiner: doc.aiSummary.oneLiner }
          : {}),
        ...(doc.articleTitle ? { articleTitle: doc.articleTitle } : {}),
        ...(doc.webpageTitle ? { webpageTitle: doc.webpageTitle } : {}),
        score,
        matchedFields,
        matchedTerms,
        snippet,
        ...(articleSnippet ? { articleSnippet } : {}),
        ...(webpageSnippet ? { webpageSnippet } : {}),
        ...(quotedSnippet ? { quotedSnippet } : {}),
        ...(feedbackMultiplier !== undefined ? { feedbackMultiplier } : {}),
        links: doc.links.filter((l) => !l.includes("/i/article/")).slice(0, 5),
        engagement: doc.engagement,
      };
    }
  );

  const hasMore = offset + items.length < total;
  return {
    total,
    count: items.length,
    offset,
    hasMore,
    ...(hasMore ? { nextOffset: offset + items.length } : {}),
    queryTerms,
    ...(expandedTerms.length > 0 ? { expandedTerms } : {}),
    retrievalMode,
    ...(feedbackAdjustedIds.length > 0 ? { feedbackAdjustedIds } : {}),
    items,
  };
}

export function searchKnowledge(params: SearchParams): SearchResultPayload {
  const limit = Math.min(30, Math.max(1, params.limit ?? 10));
  const offset = Math.max(0, params.offset ?? 0);
  const lex = runLexicalSearchInternal(params);
  const mode: SearchResultPayload["retrievalMode"] =
    lex.queryTerms.length === 0 ? "filter_only" : params.matchMode === "all" ? "all" : "bm25";
  return formatSearchResultsPage(
    lex.hits,
    lex.pq,
    lex.queryTerms,
    lex.expandedTerms,
    limit,
    offset,
    mode,
    lex.feedbackAdjustedIds
  );
}

function applyFeedbackOnceToHits(
  hits: InternalRankedHit[],
  feedbackByTweet?: Map<string, FeedbackAdjustment>
): { hits: InternalRankedHit[]; adjustedIds: string[] } {
  if (!feedbackByTweet || feedbackByTweet.size === 0) {
    return { hits, adjustedIds: [] };
  }
  const adjustedIds: string[] = [];
  const nextHits = hits.map((h) => {
    const fb = feedbackByTweet.get(h.doc.id);
    if (!fb || h.score <= 0 || fb.multiplier === 1) return h;
    adjustedIds.push(h.doc.id);
    return {
      ...h,
      score: Math.round(h.score * fb.multiplier * 100) / 100,
      feedbackMultiplier: Math.round(fb.multiplier * 1000) / 1000,
    };
  });
  if (adjustedIds.length > 0) {
    nextHits.sort((a, b) => b.score - a.score || b.doc._bmMs - a.doc._bmMs);
  }
  return { hits: nextHits, adjustedIds };
}

/**
 * Async search supporting BM25 + Vector Cosine RRF (`matchMode: "hybrid"`),
 * seamlessly degrading to pure BM25 whenever embeddings are unconfigured or offline.
 *
 * Feedback multiplier is ALWAYS applied at most ONCE at the final ranking stage
 * (never pre-applied to BM25 ranks before RRF fusion).
 */
export async function searchKnowledgeAsync(params: SearchParams): Promise<SearchResultPayload> {
  const limit = Math.min(30, Math.max(1, params.limit ?? 10));
  const offset = Math.max(0, params.offset ?? 0);

  const result = await rankKnowledge(params);
  return formatSearchResultsPage(
    result.hits, result.pq, result.queryTerms, result.expandedTerms,
    limit, offset, result.retrievalMode, result.feedbackAdjustedIds
  );
}

// Rank once before either surface paginates or formats results.
export async function rankKnowledge(params: SearchParams) {
  const mode = params.matchMode ??
    (process.env.X_DEFAULT_MATCH_MODE === "hybrid" ? "hybrid" : "bm25");
  const lexRaw = runLexicalSearchInternal(
    mode === "hybrid" ? { ...params, feedbackByTweet: undefined } : params
  );
  if (lexRaw.queryTerms.length === 0) {
    return { ...lexRaw, retrievalMode: "filter_only" as const };
  }
  if (mode !== "hybrid") return { ...lexRaw, retrievalMode: mode };

  // Never send learned aliases to the embedding provider.
  const sem = await searchSemanticRankings(lexRaw.pq.freeText, {
    allowedTweetIds: lexRaw.eligibleDocIds,
    topK: 100,
    providerOverride: params.providerOverride,
  });

  if (!sem.available || sem.ranked.length === 0) {
    const fallback = applyFeedbackOnceToHits(lexRaw.hits, params.feedbackByTweet);
    return {
      ...lexRaw,
      hits: fallback.hits,
      retrievalMode: sem.available ? "hybrid_rrf" as const : "bm25_fallback" as const,
      feedbackAdjustedIds: fallback.adjustedIds,
    };
  }

  const RRF_K = 60;
  const bm25RankById = new Map<string, { rank: number; hit: InternalRankedHit }>();
  lexRaw.hits.forEach((h, idx) => {
    bm25RankById.set(h.doc.id, { rank: idx + 1, hit: h });
  });

  const vecRankById = new Map<string, { rank: number; similarity: number; sourceKind: string }>();
  sem.ranked.forEach((r, idx) => {
    vecRankById.set(r.tweetId, { rank: idx + 1, similarity: r.similarity, sourceKind: r.sourceKind });
  });

  const unionIds = new Set<string>([...bm25RankById.keys(), ...vecRankById.keys()]);
  const fusedHits: InternalRankedHit[] = [];
  const fusedFeedbackIds: string[] = [];

  for (const tid of unionIds) {
    const doc = lexRaw.index.byId.get(tid);
    if (!doc) continue;

    const bm = bm25RankById.get(tid);
    const vc = vecRankById.get(tid);

    let rrfScore = 0;
    if (bm) rrfScore += 1.0 / (RRF_K + bm.rank);
    if (vc) rrfScore += 1.0 / (RRF_K + vc.rank);

    // Scale RRF (~0.01..0.033) to readable ~10..33 range with tiny engagement tie-breaker
    let displayScore = rrfScore * 1000 + 0.02 * Math.log10(doc.engagement.likes + doc.engagement.bookmarks + 1);

    // Apply bounded intent-scoped feedback ONCE at the final post-RRF stage
    let feedbackMultiplier: number | undefined;
    const fb = params.feedbackByTweet?.get(tid);
    if (fb && displayScore > 0 && fb.multiplier !== 1) {
      displayScore *= fb.multiplier;
      feedbackMultiplier = Math.round(fb.multiplier * 1000) / 1000;
      fusedFeedbackIds.push(tid);
    }

    const fields = new Set<string>(bm?.hit.matchedFields || []);
    if (vc) {
      fields.add("semantic");
      if (vc.sourceKind === "webpage") fields.add("webpage");
      else if (vc.sourceKind === "article") fields.add("article");
      else if (vc.sourceKind === "quoted") fields.add("quoted_tweet");
    }

    fusedHits.push({
      doc,
      score: Math.round(displayScore * 100) / 100,
      matchedFields: Array.from(fields),
      matchedTerms: bm?.hit.matchedTerms || [],
      ...(feedbackMultiplier !== undefined ? { feedbackMultiplier } : {}),
    });
  }

  fusedHits.sort((a, b) => b.score - a.score || b.doc._bmMs - a.doc._bmMs);

  return {
    ...lexRaw,
    hits: fusedHits,
    retrievalMode: "hybrid_rrf" as const,
    feedbackAdjustedIds: fusedFeedbackIds,
  };
}

export interface BrowseParams {
  sort?: Exclude<KnowledgeSortMode, "relevance">;
  author?: string;
  topic?: string;
  type?: KnowledgeTypeFilter;
  dateFrom?: string;
  dateTo?: string;
  dateField?: "bookmarked" | "posted";
  limit?: number;
  offset?: number;
}

export function browseKnowledge(params: BrowseParams) {
  const index = getKnowledgeIndex();
  const sort = params.sort || "bookmarked";
  const type: KnowledgeTypeFilter = params.type || "all";
  const authorFilter = (params.author || "").trim().toLowerCase().replace(/^@/, "");
  const topicFilter = (params.topic || "").trim().toLowerCase();
  const dateField = params.dateField || (sort === "posted" ? "posted" : "bookmarked");
  const limit = Math.min(30, Math.max(1, params.limit ?? 15));
  const offset = Math.max(0, params.offset ?? 0);

  const filtered = index.docs.filter((doc) => {
    if (type !== "all" && !matchesType(doc, type)) return false;
    if (authorFilter && !doc.authorLower.includes(authorFilter)) return false;
    if (topicFilter && !doc.topicsLower.some((tp) => tp.includes(topicFilter))) return false;
    if (params.dateFrom || params.dateTo) {
      const d = dateField === "posted" ? doc.postedDate : doc.bookmarkedDate;
      if (params.dateFrom && d < params.dateFrom) return false;
      if (params.dateTo && d > params.dateTo) return false;
    }
    return true;
  });

  const sorted = [...filtered];
  if (sort === "posted") {
    sorted.sort((a, b) => b.postedAt.localeCompare(a.postedAt) || b._bmMs - a._bmMs);
  } else if (sort === "likes") {
    sorted.sort((a, b) => b.engagement.likes - a.engagement.likes || b._bmMs - a._bmMs);
  } else if (sort === "bookmarks") {
    sorted.sort((a, b) => b.engagement.bookmarks - a.engagement.bookmarks || b._bmMs - a._bmMs);
  }

  const total = sorted.length;
  const pageDocs = sorted.slice(offset, offset + limit);
  const items = pageDocs.map((doc) => ({
    id: doc.id,
    url: doc.url,
    authorHandle: doc.authorHandle,
    authorName: doc.authorName,
    bookmarkedDate: doc.bookmarkedDate,
    postedDate: doc.postedDate,
    topics: doc.topics,
    isArticle: doc.isArticle,
    hasArticleContent: Boolean(doc.articleContent),
    hasQuotedTweet: Boolean(doc.quotedTweet?.text),
    ...(doc.articleTitle ? { articleTitle: doc.articleTitle } : {}),
    snippet: extractExcerpt(doc.text || doc.articleContent, [], 220),
    engagement: doc.engagement,
  }));

  const hasMore = offset + items.length < total;
  return {
    total,
    count: items.length,
    offset,
    hasMore,
    ...(hasMore ? { nextOffset: offset + items.length } : {}),
    sort,
    items,
  };
}

export interface BookmarkWebpageDetail {
  url: string;
  title: string;
  siteName: string;
  content: string;
  totalLength: number;
  truncated: boolean;
}

export interface BookmarkDetailItem {
  id: string;
  url: string;
  authorHandle: string;
  authorName: string;
  authorBio: string;
  followers: number;
  bookmarkedAt: string;
  bookmarkedDate: string;
  postedAt: string;
  postedDate: string;
  topics: string[];
  text: string;
  quotedTweet?: QuotedTweet;
  articleTitle?: string;
  articleContent?: string;
  articleTotalLength?: number;
  articleTruncated?: boolean;
  webpages?: BookmarkWebpageDetail[];
  webpageTitle?: string;
  webpageUrl?: string;
  webpageContent?: string;
  webpageTotalLength?: number;
  webpageTruncated?: boolean;
  note?: string;
  summary?: string;
  aiSummary?: {
    oneLiner: string;
    keyPoints: string[];
    keywords: string[];
    valueNote?: string;
    model: string;
    imageCount: number;
    inputSources: string[];
    updatedAt: string;
  };
  starred?: boolean;
  readStatus?: ReadStatus;
  customTags?: string[];
  collections?: { id: string; name: string }[];
  previewText?: string;
  ocrText?: string;
  links: string[];
  engagement: KnowledgeDoc["engagement"];
}

export function getBookmarkDetails(
  ids: string[],
  options: {
    includeArticle?: boolean;
    articleOffset?: number;
    maxArticleChars?: number;
    includeWebpage?: boolean;
    webpageOffset?: number;
    maxWebpageChars?: number;
  } = {}
): { found: BookmarkDetailItem[]; notFound: string[] } {
  const index = getKnowledgeIndex();
  const includeArticle = options.includeArticle ?? true;
  const articleOffset = Math.max(0, options.articleOffset ?? 0);
  const maxArticleChars = Math.min(30_000, Math.max(500, options.maxArticleChars ?? 8_000));
  const includeWebpage = options.includeWebpage ?? true;
  const webpageOffset = Math.max(0, options.webpageOffset ?? 0);
  const maxWebpageChars = Math.min(30_000, Math.max(500, options.maxWebpageChars ?? 8_000));

  const found: BookmarkDetailItem[] = [];
  const notFound: string[] = [];

  for (const rawId of ids) {
    const cleanId = rawId.trim();
    const doc = index.byId.get(cleanId);
    if (!doc) {
      notFound.push(cleanId);
      continue;
    }

    let articleSlice: string | undefined;
    let articleTruncated = false;
    if (includeArticle && doc.articleContent) {
      const slice = doc.articleContent.slice(articleOffset, articleOffset + maxArticleChars);
      articleSlice = slice;
      articleTruncated = articleOffset + maxArticleChars < doc.articleContent.length;
    }

    let webpageDetails: BookmarkWebpageDetail[] | undefined;
    if (includeWebpage && doc.webpages.length > 0) {
      webpageDetails = doc.webpages.map((wp) => {
        const slice = wp.content.slice(webpageOffset, webpageOffset + maxWebpageChars);
        return {
          url: wp.url,
          title: wp.title,
          siteName: wp.siteName,
          content: slice,
          totalLength: wp.content.length,
          truncated: webpageOffset + maxWebpageChars < wp.content.length,
        };
      });
    }

    // Preserve legacy single-webpage fields ONLY when exactly 1 webpage exists (prevents multi-URL misattribution!)
    const singleWp = webpageDetails && webpageDetails.length === 1 ? webpageDetails[0] : undefined;

    found.push({
      id: doc.id,
      url: doc.url,
      authorHandle: doc.authorHandle,
      authorName: doc.authorName,
      authorBio: doc.authorBio,
      followers: doc.followers,
      bookmarkedAt: doc.bookmarkedAt,
      bookmarkedDate: doc.bookmarkedDate,
      postedAt: doc.postedAt,
      postedDate: doc.postedDate,
      topics: doc.topics,
      text: doc.text,
      ...(doc.quotedTweet ? { quotedTweet: doc.quotedTweet } : {}),
      ...(doc.articleTitle ? { articleTitle: doc.articleTitle } : {}),
      ...(articleSlice !== undefined
        ? {
            articleContent: articleSlice,
            articleTotalLength: doc.articleContent.length,
            articleTruncated,
          }
        : {}),
      ...(webpageDetails && webpageDetails.length > 0 ? { webpages: webpageDetails } : {}),
      ...(singleWp
        ? {
            ...(singleWp.title ? { webpageTitle: singleWp.title } : {}),
            webpageUrl: singleWp.url,
            webpageContent: singleWp.content,
            webpageTotalLength: singleWp.totalLength,
            webpageTruncated: singleWp.truncated,
          }
        : {}),
      ...(doc.note ? { note: doc.note } : {}),
      ...(doc.summary ? { summary: doc.summary } : {}),
      ...(doc.aiSummary
        ? {
            aiSummary: {
              oneLiner: doc.aiSummary.oneLiner,
              keyPoints: doc.aiSummary.keyPoints,
              keywords: doc.aiSummary.keywords,
              ...(doc.aiSummary.valueNote ? { valueNote: doc.aiSummary.valueNote } : {}),
              model: doc.aiSummary.model,
              imageCount: doc.aiSummary.imageCount,
              inputSources: doc.aiSummary.inputSources,
              updatedAt: doc.aiSummary.updatedAt,
            },
          }
        : {}),
      ...(doc.starred ? { starred: true } : {}),
      ...(doc.readStatus !== "unread" ? { readStatus: doc.readStatus } : {}),
      ...(doc.customTags.length > 0 ? { customTags: doc.customTags } : {}),
      ...(doc.collections.length > 0 ? { collections: doc.collections } : {}),
      ...(doc.previewText ? { previewText: doc.previewText } : {}),
      ...(doc.ocrText ? { ocrText: doc.ocrText } : {}),
      links: doc.links,
      engagement: doc.engagement,
    });
  }

  return { found, notFound };
}

export function getKnowledgeOverview() {
  const index = getKnowledgeIndex();
  const topicCounts = new Map<string, number>();
  for (const label of ALL_TOPIC_LABELS) topicCounts.set(label, 0);

  const authorCounts = new Map<string, { handle: string; name: string; count: number }>();
  const domainCounts = new Map<string, number>();
  let articlesTotal = 0;
  let articlesCached = 0;
  let webpagesCached = 0;
  let externalLinksTotal = 0;
  let quotedCount = 0;
  let aiSummariesTotal = 0;
  const archivedUniqueUrls = new Set<string>();

  for (const doc of index.docs) {
    if (doc.isArticle) articlesTotal++;
    if (doc.articleContent) articlesCached++;
    if (doc.hasExternalLink) externalLinksTotal++;
    if (doc.webpages.length > 0) {
      webpagesCached++;
      for (const wp of doc.webpages) archivedUniqueUrls.add(wp.url);
    }
    if (doc.quotedTweet?.text) quotedCount++;
    if (doc.aiSummary) aiSummariesTotal++;

    for (const t of doc.topics) {
      topicCounts.set(t, (topicCounts.get(t) || 0) + 1);
    }

    const key = doc.authorHandle.toLowerCase();
    const cur = authorCounts.get(key);
    if (cur) cur.count++;
    else authorCounts.set(key, { handle: doc.authorHandle, name: doc.authorName, count: 1 });

    if (doc.domain && doc.domain !== "x.com" && doc.domain !== "twitter.com") {
      domainCounts.set(doc.domain, (domainCounts.get(doc.domain) || 0) + 1);
    }
  }

  let syncStatus: Record<string, unknown> | null = null;
  try {
    if (fs.existsSync(STATUS_FILE)) {
      syncStatus = JSON.parse(fs.readFileSync(STATUS_FILE, "utf-8")) as Record<string, unknown>;
    }
  } catch {
    syncStatus = null;
  }

  let localUpdatedAt: string | null;
  try {
    localUpdatedAt = fs.statSync(JSONL_PATH).mtime.toISOString();
  } catch {
    localUpdatedAt = null;
  }

  const newest = index.docs[0];
  const oldest = index.docs[index.docs.length - 1];

  const embeddings = getEmbeddingStats();
  const webpageArchiveStats = getWebpageArchiveStats();
  const aiSummaryStats = getAiSummaryStats();
  const webpagesArchivedUrls = Math.max(archivedUniqueUrls.size, webpageArchiveStats.ok);

  return {
    totalBookmarks: index.docs.length,
    articlesTotal,
    articlesCached,
    externalLinksTotal,
    webpagesCached,
    webpagesArchivedUrls,
    webpageArchiveStats,
    quotedTweetsIndexed: quotedCount,
    aiSummariesTotal,
    aiSummaryStats,
    embeddings,
    dateRange: {
      newestBookmarkedDate: newest?.bookmarkedDate || null,
      oldestBookmarkedDate: oldest?.bookmarkedDate || null,
    },
    localUpdatedAt,
    syncStatus,
    topics: ALL_TOPIC_LABELS.map((label) => ({
      label,
      count: topicCounts.get(label) || 0,
    })).sort((a, b) => b.count - a.count),
    topAuthors: Array.from(authorCounts.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 15),
    topExternalDomains: Array.from(domainCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15)
      .map(([domain, count]) => ({ domain, count })),
  };
}

export function resolveBookmarkLookup(tweetId: string): { id: string; authorHandle: string; url: string } | null {
  const doc = getKnowledgeIndex().byId.get(tweetId);
  if (!doc) return null;
  return { id: doc.id, authorHandle: doc.authorHandle, url: doc.url };
}

export function bookmarkExists(tweetId: string): boolean {
  return getKnowledgeIndex().byId.has(tweetId);
}

export function bookmarkMatchesFilters(
  tweetId: string,
  filters: {
    author?: string;
    topic?: string;
    type?: KnowledgeTypeFilter;
    dateFrom?: string;
    dateTo?: string;
    dateField?: "bookmarked" | "posted";
    inlineAuthors?: string[];
    inlineDomains?: string[];
    inlineTags?: string[];
  }
): boolean {
  const doc = getKnowledgeIndex().byId.get(tweetId);
  if (!doc) return false;
  if (filters.type && filters.type !== "all" && !matchesType(doc, filters.type)) return false;
  const author = (filters.author || "").trim().toLowerCase().replace(/^@/, "");
  if (author && !doc.authorLower.includes(author)) return false;
  const topic = (filters.topic || "").trim().toLowerCase();
  if (topic && !doc.topicsLower.some((tp) => tp.includes(topic))) return false;
  if (filters.dateFrom || filters.dateTo) {
    const d = filters.dateField === "posted" ? doc.postedDate : doc.bookmarkedDate;
    if (filters.dateFrom && d < filters.dateFrom) return false;
    if (filters.dateTo && d > filters.dateTo) return false;
  }
  for (const a of filters.inlineAuthors || []) {
    if (!doc.authorLower.includes(a)) return false;
  }
  for (const dom of filters.inlineDomains || []) {
    if (!doc.domainLower.includes(dom) && !doc.linksLower.includes(dom)) return false;
  }
  for (const tg of filters.inlineTags || []) {
    if (!doc.topicsLower.some((tp) => tp.includes(tg))) return false;
  }
  return true;
}

export function bookmarkMatchesExclusions(
  tweetId: string,
  exclusions: {
    excludedAuthors?: string[];
    excludedDomains?: string[];
    excludedTags?: string[];
  }
): boolean {
  const doc = getKnowledgeIndex().byId.get(tweetId);
  if (!doc) return false;
  for (const a of exclusions.excludedAuthors || []) {
    if (doc.authorLower.includes(a)) return true;
  }
  for (const dom of exclusions.excludedDomains || []) {
    if (doc.domainLower.includes(dom) || doc.linksLower.includes(dom)) return true;
  }
  for (const tg of exclusions.excludedTags || []) {
    if (doc.topicsLower.some((tp) => tp.includes(tg))) return true;
  }
  return false;
}
