import { Router, Request, Response } from "express";
import { loadBookmarks, loadSearchableBookmarks } from "../lib/loader";
import { matchRecord, matchesContentType, parseQuery, SearchableRecord } from "../lib/search";
import { ALL_TOPIC_LABELS } from "../lib/topics";
import { ContentTypeFilter, MatchField, SortMode } from "../lib/types";

const router = Router();

const VALID_TYPES = new Set<ContentTypeFilter>(["all", "article", "image", "video", "link"]);
const VALID_SORTS = new Set<SortMode>(["bookmarked", "posted", "likes", "bookmarks", "relevance"]);

// Facet metadata for autocomplete & quick filter dropdowns (authors, domains, topics, types)
router.get("/facets", (_req: Request, res: Response) => {
  const bms = loadBookmarks();
  const authorMap = new Map<string, { handle: string; name: string; avatar: string; count: number }>();
  const domainMap = new Map<string, number>();
  const topicMap = new Map<string, number>();
  const typeCounts: Record<ContentTypeFilter, number> = {
    all: bms.length,
    article: 0,
    image: 0,
    video: 0,
    link: 0,
  };

  for (const label of ALL_TOPIC_LABELS) topicMap.set(label, 0);

  for (const b of bms) {
    if (b.isArticle) typeCounts.article++;
    if (b.hasImage) typeCounts.image++;
    if (b.hasVideo) typeCounts.video++;
    if (b.hasExternalLink) typeCounts.link++;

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

  res.json({ authors, domains, topics, typeCounts });
});

router.get("/", (req: Request, res: Response) => {
  const records = loadSearchableBookmarks();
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

  const pq = parseQuery(qRaw);
  const hasQuery = Boolean(qRaw);

  // Stage 1: apply query, author, date filters first (before type & topic) so we can compute
  // contextual facet counts for type tabs & topic pills.
  const baseMatches: { rec: SearchableRecord; score: number; matchedFields: MatchField[] }[] = [];

  for (const rec of records) {
    const b = rec.bm;
    if (dateFrom || dateTo) {
      const d = dateField === "posted" ? b.postedDate : b.bookmarkedDate;
      if (dateFrom && d < dateFrom) continue;
      if (dateTo && d > dateTo) continue;
    }
    if (author && !rec.authorLower.includes(author)) {
      continue;
    }
    if (hasQuery) {
      const m = matchRecord(rec, pq);
      if (!m.matched) continue;
      baseMatches.push({ rec, score: m.score, matchedFields: m.matchedFields });
    } else {
      baseMatches.push({ rec, score: 0, matchedFields: [] });
    }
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
    const b = item.rec.bm;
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
      : baseMatches.filter((item) => matchesContentType(item.rec.bm, type));

  const topicCounts: Record<string, number> = {};
  for (const label of ALL_TOPIC_LABELS) topicCounts[label] = 0;

  // Apply topic filter (intersection AND: selecting multiple topics narrows results)
  const finalMatches =
    rawTopics.length === 0
      ? afterType
      : afterType.filter((item) => rawTopics.every((t) => item.rec.bm.topics.includes(t)));

  for (const item of finalMatches) {
    for (const t of item.rec.bm.topics) {
      topicCounts[t] = (topicCounts[t] || 0) + 1;
    }
  }

  // Sort results
  const sorted = [...finalMatches];
  if (sort === "posted") {
    sorted.sort(
      (a, b) =>
        b.rec.bm.postedAt.localeCompare(a.rec.bm.postedAt) ||
        b.rec.bm.bookmarkedAt.localeCompare(a.rec.bm.bookmarkedAt)
    );
  } else if (sort === "likes") {
    sorted.sort(
      (a, b) =>
        b.rec.bm.engagement.likes - a.rec.bm.engagement.likes ||
        b.rec.bm.bookmarkedAt.localeCompare(a.rec.bm.bookmarkedAt)
    );
  } else if (sort === "bookmarks") {
    sorted.sort(
      (a, b) =>
        b.rec.bm.engagement.bookmarks - a.rec.bm.engagement.bookmarks ||
        b.rec.bm.bookmarkedAt.localeCompare(a.rec.bm.bookmarkedAt)
    );
  } else if (sort === "relevance" && hasQuery) {
    sorted.sort(
      (a, b) =>
        b.score - a.score ||
        b.rec.bm.bookmarkedAt.localeCompare(a.rec.bm.bookmarkedAt)
    );
  }
  // For "bookmarked", records are already pre-sorted by bookmarkedAt descending.

  const total = sorted.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(page, totalPages);
  const start = (safePage - 1) * limit;
  const items = sorted.slice(start, start + limit).map(({ rec, matchedFields }) =>
    matchedFields.length > 0 ? { ...rec.bm, matchedFields } : rec.bm
  );

  res.json({
    items,
    total,
    page: safePage,
    totalPages,
    limit,
    sort,
    highlightTerms: pq.positiveTerms,
    typeCounts,
    topicCounts,
  });
});

export default router;
