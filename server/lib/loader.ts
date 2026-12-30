import { getKnowledgeIndex, type KnowledgeDoc } from "./knowledge-core.js";
import { getLearningBacklinkCounts, isLearningEnabled, isLearningUiEnabled } from "./knowledge-store";
import {
  getLocalVideoUrls,
  getMediaManifestMtime,
  resolveLocalAvatarUrl,
  resolveLocalMediaUrl,
} from "./media-map";
import { BookmarkSummary } from "./types";

function toWebBookmark(d: KnowledgeDoc, learningCount?: number): BookmarkSummary {
  const localVideos = getLocalVideoUrls(d.id);
  const ai = d.aiSummary;
  const q = d.quotedTweet;
  return {
    id: d.id,
    url: d.url,
    text: d.text,
    ...(q ? { quotedTweet: {
      ...q, text: q.text || "", authorHandle: q.authorHandle || "", authorName: q.authorName || "",
    } } : {}),
    date: d.bookmarkedDate,
    bookmarkedDate: d.bookmarkedDate,
    bookmarkedAt: d.bookmarkedAt,
    postedDate: d.postedDate,
    postedAt: d.postedAt,
    syncedAt: d.syncedAt,
    domain: d.domain,
    authorHandle: d.authorHandle,
    authorName: d.authorName,
    authorAvatar: resolveLocalAvatarUrl(d.authorProfileImageUrl),
    authorBio: d.authorBio,
    followers: d.followers,
    engagement: d.engagement,
    media: d.media.map(m => resolveLocalMediaUrl(m)),
    ...(localVideos.length ? { localVideos } : {}),
    links: d.links,
    topics: d.topics,
    isArticle: d.isArticle,
    hasImage: d.hasImage,
    hasVideo: d.hasVideo,
    hasExternalLink: d.hasExternalLink,
    ...(d.articleTitle ? { articleTitle: d.articleTitle } : {}),
    ...(d.webpages.length ? {
      hasArchivedWebpage: true,
      archivedWebpages: d.webpages.map(({ url, title, siteName }) => ({ url, title, siteName })),
    } : {}),
    ...(d.note ? { note: d.note } : {}),
    ...(d.summary ? { summary: d.summary } : {}),
    ...(ai ? { aiSummary: {
      oneLiner: ai.oneLiner,
      keyPoints: ai.keyPoints,
      keywords: ai.keywords,
      ...(ai.valueNote ? { valueNote: ai.valueNote } : {}),
      model: ai.model,
      imageCount: ai.imageCount,
      inputSources: ai.inputSources,
      updatedAt: ai.updatedAt,
    } } : {}),
    ...(d.starred ? { starred: true } : {}),
    ...(d.readStatus !== "unread" ? { readStatus: d.readStatus } : {}),
    ...(d.customTags.length ? { customTags: d.customTags } : {}),
    ...(d.collections.length ? { collections: d.collections } : {}),
    ...(learningCount ? { learningCount } : {}),
  };
}

let cache: {
  index: ReturnType<typeof getKnowledgeIndex>;
  mediaMtime: number;
  learning: boolean;
  bookmarks: BookmarkSummary[];
} | undefined;

export function loadBookmarks(index = getKnowledgeIndex()): BookmarkSummary[] {
  const mediaMtime = getMediaManifestMtime();
  const learning = isLearningEnabled() && isLearningUiEnabled();
  if (cache?.index === index && cache.mediaMtime === mediaMtime && cache.learning === learning) {
    return cache.bookmarks;
  }
  const counts = learning ? getLearningBacklinkCounts("global") : undefined;
  const bookmarks = index.docs.map(d => toWebBookmark(d, counts?.get(d.id)));
  cache = { index, mediaMtime, learning, bookmarks };
  return bookmarks;
}

export {
  bookmarkExists as bookmarkExistsInLoader,
  resolveBookmarkLookup as resolveBookmarkLookupForWeb,
} from "./knowledge-core.js";
