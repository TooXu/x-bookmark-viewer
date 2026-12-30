import { Router, Request, Response } from "express";
import {
  getEmbeddingStats,
  isLearningEnabled,
  isLearningUiEnabled,
  listCollections,
} from "../lib/knowledge-store";
import { hasLocalEmbeddingProvider, resolveEmbeddingProvider } from "../lib/embeddings";
import { loadBookmarks } from "../lib/loader";
import { matchesType, rankKnowledge } from "../lib/knowledge-core";
import { webMatchFields } from "../lib/search";
import { ALL_TOPIC_LABELS } from "../lib/topics";
import { ContentTypeFilter, ReadStatus, SortMode } from "../lib/types";

const router = Router();

const VALID_TYPES = new Set<ContentTypeFilter>(["all", "article", "image", "video", "link"]);
const VALID_SORTS = new Set<SortMode>(["bookmarked", "posted", "likes", "bookmarks", "relevance"]);
const VALID_READ_STATUSES = new Set<ReadStatus>(["unread", "reading", "read", "archived"]);

// Facet metadata for autocomplete & quick filter dropdowns (authors, domains, topics, types, knowledge facets)
router.get("/facets", (_req: Request, res: Response) => {
  const bms = loadBookmarks();
  const learningUiEnabled = isLearningEnabled() && isLearningUiEnabled();
  const authorMap = new Map<string, { handle: string; name: string; avatar: string; count: number }>();
  const domainMap = new Map<string, number>();
  const topicMap = new Map<string, number>();
  const customTagMap = new Map<string, { tag: string; count: number }>();
  const typeCounts: Record<ContentTypeFilter, number> = {
    all: bms.length,
    article: 0,
    image: 0,
    video: 0,
    link: 0,
  };
  const knowledgeCounts = {
    starred: 0,
    withNote: 0,
    withAiSummary: 0,
    unread: 0,
    reading: 0,
    read: 0,
    archived: 0,
    withArchivedWebpage: 0,
    withLearning: 0,
  };

  for (const label of ALL_TOPIC_LABELS) topicMap.set(label, 0);

  for (const b of bms) {
    if (b.isArticle) typeCounts.article++;
    if (b.hasImage) typeCounts.image++;
    if (b.hasVideo) typeCounts.video++;
    if (b.hasExternalLink) typeCounts.link++;

    if (b.starred) knowledgeCounts.starred++;
    if (b.note?.trim()) knowledgeCounts.withNote++;
    if (b.aiSummary?.oneLiner) knowledgeCounts.withAiSummary++;
    if (b.hasArchivedWebpage) knowledgeCounts.withArchivedWebpage++;
    if (learningUiEnabled && (b.learningCount || 0) > 0) knowledgeCounts.withLearning++;

    const rs: ReadStatus = b.readStatus || "unread";
    knowledgeCounts[rs]++;

    for (const ct of b.customTags || []) {
      const k = ct.toLowerCase();
      const cur = customTagMap.get(k);
      if (cur) cur.count++;
      else customTagMap.set(k, { tag: ct, count: 1 });
    }

    const handleKey = b.authorHandle.toLowerCase();
    const existing = authorMap.get(handleKey);
    if (existing) {
      existing.count++;
    } else {
      authorMap.set(handleKey, {
        handle: b.authorHandle,
        name: b.authorName,
        avatar: b.authorAvatar,
        count: 1,
      });
    }

    domainMap.set(b.domain, (domainMap.get(b.domain) || 0) + 1);
    for (const t of b.topics) {
      topicMap.set(t, (topicMap.get(t) || 0) + 1);
    }
  }

  const authors = Array.from(authorMap.values()).sort((a, b) => b.count - a.count);
  const domains = Array.from(domainMap.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 30)
    .map(([domain, count]) => ({ domain, count }));
  const topics = ALL_TOPIC_LABELS.map((label) => ({ label, count: topicMap.get(label) || 0 }));
  const customTags = Array.from(customTagMap.values()).sort(
    (a, b) => b.count - a.count || a.tag.localeCompare(b.tag)
  );
  const collections = listCollections().map((c) => ({
    id: c.id,
    name: c.name,
    description: c.description,
    count: c.count,
  }));

  res.setHeader("Cache-Control", "no-store");
  res.json({
    authors,
    domains,
    topics,
    typeCounts,
    customTags,
    collections,
    knowledgeCounts,
    hybridAvailable: hasLocalEmbeddingProvider() && getEmbeddingStats().models.some(
      m => m.model === resolveEmbeddingProvider().modelKey && m.count > 0
    ),
    learningUiEnabled,
  });
});

router.get("/", async (req: Request, res: Response) => {
  const learningUiEnabled = isLearningEnabled() && isLearningUiEnabled();
  const qRaw = ((req.query.q as string) || "").trim();
  const dateFrom = (req.query.from as string) || "";
  const dateTo = (req.query.to as string) || "";
  const author = ((req.query.author as string) || "").toLowerCase().trim().replace(/^@/, "");
  const rawType = ((req.query.type as string) || "all") as ContentTypeFilter;
  const type: ContentTypeFilter = VALID_TYPES.has(rawType) ? rawType : "all";
  const rawTopics = ((req.query.topics as string) || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  // Direction A: Knowledge filters
  const customTag = ((req.query.customTag as string) || "").trim().toLowerCase();
  const collectionId = ((req.query.collection as string) || "").trim();
  const starredOnly = req.query.starred === "1" || req.query.starred === "true";
  const hasNoteOnly = req.query.hasNote === "1" || req.query.hasNote === "true";
  const hasAiSummaryOnly = req.query.hasAiSummary === "1" || req.query.hasAiSummary === "true";
  const hasLearningOnly =
    learningUiEnabled && (req.query.hasLearning === "1" || req.query.hasLearning === "true");
  const rawReadStatus = ((req.query.readStatus as string) || "").trim() as ReadStatus;
  const readStatusFilter: ReadStatus | "" = VALID_READ_STATUSES.has(rawReadStatus) ? rawReadStatus : "";
  const tweetIdFilter = ((req.query.tweetId as string) || "").trim();

  const rawSort = ((req.query.sort as string) || "bookmarked") as SortMode;
  const sort: SortMode = VALID_SORTS.has(rawSort) ? rawSort : "bookmarked";
  const dateField =
    req.query.dateField === "posted"
      ? "posted"
      : req.query.dateField === "bookmarked"
        ? "bookmarked"
        : sort === "posted"
          ? "posted"
          : "bookmarked";

  const page = Math.max(1, parseInt(req.query.page as string) || 1);
  const limit = Math.min(50, Math.max(5, parseInt(req.query.limit as string) || 20));

  const matchMode = req.query.match_mode === "hybrid" || req.query.match_mode === "all"
    ? req.query.match_mode : "bm25";
  const unavailable = matchMode === "hybrid" && !hasLocalEmbeddingProvider();
  const ranked = await rankKnowledge({
    query: qRaw, author, dateFrom, dateTo, dateField,
    matchMode: unavailable ? "bm25" : matchMode,
  });
  const bookmarks = loadBookmarks(ranked.index);
  const hits = new Map(ranked.hits.map(hit => [hit.doc.id, hit]));
  const baseMatches = [];
  for (const b of bookmarks) {
    const hit = hits.get(b.id);
    if (!hit) continue;
    if (tweetIdFilter && b.id !== tweetIdFilter) continue;
    if (starredOnly && !b.starred) continue;
    if (hasNoteOnly && !b.note?.trim()) continue;
    if (hasAiSummaryOnly && !b.aiSummary?.oneLiner) continue;
    if (hasLearningOnly && !b.learningCount) continue;
    if (readStatusFilter && (b.readStatus || "unread") !== readStatusFilter) continue;
    if (customTag && !hit.doc.customTagsLower.includes(customTag)) continue;
    if (collectionId && !b.collections?.some(c => c.id === collectionId)) continue;
    baseMatches.push({ bm: b, hit });
  }

  // Compute contextual counts for Content Type (filtered by selected topics, ignoring current type)
  const typeCounts: Record<ContentTypeFilter, number> = {
    all: 0,
    article: 0,
    image: 0,
    video: 0,
    link: 0,
  };
  for (const item of baseMatches) {
    const b = item.bm;
    if (rawTopics.length > 0 && !rawTopics.every((t) => b.topics.includes(t))) continue;
    typeCounts.all++;
    if (b.isArticle) typeCounts.article++;
    if (b.hasImage) typeCounts.image++;
    if (b.hasVideo) typeCounts.video++;
    if (b.hasExternalLink) typeCounts.link++;
  }

  // Filter by content type, then compute contextual topic counts
  const afterType =
    type === "all"
      ? baseMatches
      : baseMatches.filter((item) => matchesType(item.bm, type));

  const topicCounts: Record<string, number> = {};
  for (const label of ALL_TOPIC_LABELS) topicCounts[label] = 0;

  const finalMatches =
    rawTopics.length === 0
      ? afterType
      : afterType.filter((item) => rawTopics.every((t) => item.bm.topics.includes(t)));

  for (const item of finalMatches) {
    for (const t of item.bm.topics) {
      topicCounts[t] = (topicCounts[t] || 0) + 1;
    }
  }

  // Sort results
  const sorted = [...finalMatches];
  if (sort === "posted") {
    sorted.sort(
      (a, b) =>
        b.bm.postedAt.localeCompare(a.bm.postedAt) ||
        b.bm.bookmarkedAt.localeCompare(a.bm.bookmarkedAt)
    );
  } else if (sort === "likes") {
    sorted.sort(
      (a, b) =>
        b.bm.engagement.likes - a.bm.engagement.likes ||
        b.bm.bookmarkedAt.localeCompare(a.bm.bookmarkedAt)
    );
  } else if (sort === "bookmarks") {
    sorted.sort(
      (a, b) =>
        b.bm.engagement.bookmarks - a.bm.engagement.bookmarks ||
        b.bm.bookmarkedAt.localeCompare(a.bm.bookmarkedAt)
    );
  } else if (sort === "relevance" && qRaw) {
    sorted.sort(
      (a, b) =>
        b.hit.score - a.hit.score ||
        b.bm.bookmarkedAt.localeCompare(a.bm.bookmarkedAt)
    );
  }

  const total = sorted.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(page, totalPages);
  const start = (safePage - 1) * limit;
  const items = sorted.slice(start, start + limit).map(({ bm, hit }) => {
    const matchedFields = webMatchFields(hit);
    return matchedFields.length ? { ...bm, matchedFields } : bm;
  });

  res.setHeader("Cache-Control", "no-store");
  res.json({
    items,
    total,
    page: safePage,
    totalPages,
    limit,
    sort,
    highlightTerms: [...ranked.pq.phrases, ...ranked.queryTerms],
    retrievalMode: unavailable ? "bm25_fallback" : ranked.retrievalMode,
    typeCounts,
    topicCounts,
  });
});

export default router;
