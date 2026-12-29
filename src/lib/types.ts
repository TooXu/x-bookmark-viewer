export type SortMode = "bookmarked" | "posted" | "likes" | "bookmarks" | "relevance";
export type DateFieldMode = "bookmarked" | "posted";
export type ContentTypeFilter = "all" | "article" | "image" | "video" | "link";
export type MatchField = "text" | "article" | "preview" | "ocr" | "author" | "bio" | "link" | "topic";

export interface BookmarkItem {
  id: string;
  url: string;
  text: string;
  date: string;
  bookmarkedDate: string;
  bookmarkedAt: string;
  postedDate: string;
  postedAt: string;
  syncedAt: string;
  domain: string;
  authorHandle: string;
  authorName: string;
  authorAvatar: string;
  authorBio: string;
  followers: number;
  engagement: {
    likes: number;
    retweets: number;
    replies: number;
    quotes: number;
    bookmarks: number;
  };
  media: string[];
  localVideos?: string[];
  links: string[];
  topics: string[];
  isArticle: boolean;
  hasImage: boolean;
  hasVideo: boolean;
  hasExternalLink: boolean;
  articleTitle?: string;
  matchedFields?: MatchField[];
}

export interface BookmarksResponse {
  items: BookmarkItem[];
  total: number;
  page: number;
  totalPages: number;
  sort?: SortMode;
  highlightTerms?: string[];
  typeCounts?: Record<ContentTypeFilter, number>;
  topicCounts?: Record<string, number>;
}

export interface AuthorFacet {
  handle: string;
  name: string;
  avatar: string;
  count: number;
}

export interface FacetsResponse {
  authors: AuthorFacet[];
  domains: { domain: string; count: number }[];
  topics: { label: string; count: number }[];
  typeCounts: Record<ContentTypeFilter, number>;
}

export interface CacheStats {
  cachedArticles: number;
  totalArticles: number;
  cachedPreviews: number;
  localMediaMatched: number;
  totalMedia: number;
  localAvatarsMatched: number;
  localVideoBookmarks: number;
  localMediaFiles: number;
}

export interface StatsResponse {
  total: number;
  byDate: Record<string, number>;
  byBookmarkedDate?: Record<string, number>;
  byPostedDate?: Record<string, number>;
  byDomain: [string, number][];
  byAuthor: [string, number][];
  totalLikes: number;
  cacheStats?: CacheStats;
}

export interface SyncStatusResponse {
  status: "ok" | "running" | "cookie_expired" | "error" | "unknown";
  startedAt?: string;
  finishedAt?: string;
  beforeCount?: number;
  afterCount?: number;
  delta?: number;
  remoteOnly?: number | null;
  articlesCached?: number;
  mediaDownloaded?: number;
  host?: string;
  message?: string;
  cookieFileExists: boolean;
  cookieUpdatedAt: string | null;
  canTriggerSync?: boolean;
}

export interface SyncTriggerResponse {
  triggered: boolean;
  alreadyRunning: boolean;
  mode?: "quick" | "full";
  syncStatus?: SyncStatusResponse;
  error?: string;
}

export interface PreviewData {
  title?: string;
  description?: string;
  image?: string;
  site?: string;
  url?: string;
  error?: string;
}
