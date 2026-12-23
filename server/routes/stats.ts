import { Router, Request, Response } from "express";
import { loadEnrichmentIndex } from "../lib/enrichment";
import { loadBookmarks } from "../lib/loader";
import { loadMediaLookup } from "../lib/media-map";

const router = Router();

router.get("/", (_req: Request, res: Response) => {
  const bms = loadBookmarks();
  const enriched = loadEnrichmentIndex();
  const mediaLookup = loadMediaLookup();

  const byBookmarkedDate: Record<string, number> = {};
  const byPostedDate: Record<string, number> = {};
  const byDomain: Record<string, number> = {};
  const byAuthor: Record<string, number> = {};
  let totalLikes = 0;
  let totalArticles = 0;
  let totalMedia = 0;
  let localMediaMatched = 0;
  let localAvatarsMatched = 0;
  let localVideoBookmarks = 0;

  for (const b of bms) {
    if (b.bookmarkedDate) {
      byBookmarkedDate[b.bookmarkedDate] = (byBookmarkedDate[b.bookmarkedDate] || 0) + 1;
    }
    if (b.postedDate) {
      byPostedDate[b.postedDate] = (byPostedDate[b.postedDate] || 0) + 1;
    }
    byDomain[b.domain] = (byDomain[b.domain] || 0) + 1;
    const key = `${b.authorHandle} | ${b.authorName}`;
    byAuthor[key] = (byAuthor[key] || 0) + 1;
    totalLikes += b.engagement.likes;

    if (b.isArticle) totalArticles++;
    totalMedia += b.media.length;
    localMediaMatched += b.media.filter((m) => m.startsWith("/api/media/")).length;
    if (b.authorAvatar.startsWith("/api/media/")) localAvatarsMatched++;
    if (b.localVideos && b.localVideos.length > 0) localVideoBookmarks++;
  }

  // Count unique cached preview URLs (previews map indexes by both hash and URL)
  const uniquePreviewUrls = new Set<string>();
  for (const pv of enriched.previews.values()) {
    if (pv.url) uniquePreviewUrls.add(pv.url);
  }

  const sortByValue = (obj: Record<string, number>) =>
    Object.entries(obj).sort((a, b) => b[1] - a[1]);

  const sortedBookmarked = Object.fromEntries(Object.entries(byBookmarkedDate).sort());
  const sortedPosted = Object.fromEntries(Object.entries(byPostedDate).sort());

  res.json({
    total: bms.length,
    byDate: sortedBookmarked,
    byBookmarkedDate: sortedBookmarked,
    byPostedDate: sortedPosted,
    byDomain: sortByValue(byDomain).slice(0, 20),
    byAuthor: sortByValue(byAuthor).slice(0, 15),
    totalLikes,
    cacheStats: {
      cachedArticles: enriched.articles.size,
      totalArticles,
      cachedPreviews: uniquePreviewUrls.size,
      localMediaMatched,
      totalMedia,
      localAvatarsMatched,
      localVideoBookmarks,
      localMediaFiles: mediaLookup.downloadedCount,
    },
  });
});

export default router;
