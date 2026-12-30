export type SortMode = "bookmarked" | "posted" | "likes" | "bookmarks" | "relevance";
export type DateFieldMode = "bookmarked" | "posted";
export type ContentTypeFilter = "all" | "article" | "image" | "video" | "link";
export type ReadStatus = "unread" | "reading" | "read" | "archived";
export type MatchField =
  | "semantic"
  | "text"
  | "quoted"
  | "article"
  | "webpage"
  | "preview"
  | "ocr"
  | "aiSummary"
  | "note"
  | "customTag"
  | "author"
  | "bio"
  | "link"
  | "topic";

export interface QuotedTweet {
  id?: string;
  url?: string;
  text: string;
  authorHandle: string;
  authorName: string;
  postedAt?: string;
}

export interface BookmarkCollectionRef {
  id: string;
  name: string;
}

export interface ArchivedWebpageMeta {
  url: string;
  title: string;
  siteName: string;
}

export interface BookmarkAiSummary {
  oneLiner: string;
  keyPoints: string[];
  keywords: string[];
  valueNote?: string;
  model: string;
  imageCount: number;
  inputSources: string[];
  updatedAt: string;
}

export interface BookmarkItem {
  id: string;
  url: string;
  text: string;
  quotedTweet?: QuotedTweet;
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
  archivedWebpages?: ArchivedWebpageMeta[];
  hasArchivedWebpage?: boolean;
  note?: string;
  summary?: string;
  aiSummary?: BookmarkAiSummary;
  starred?: boolean;
  readStatus?: ReadStatus;
  customTags?: string[];
  collections?: BookmarkCollectionRef[];
  learningCount?: number;
  matchedFields?: MatchField[];
}

export interface BookmarksResponse {
  items: BookmarkItem[];
  total: number;
  page: number;
  totalPages: number;
  sort?: SortMode;
  highlightTerms?: string[];
  retrievalMode?: "bm25" | "all" | "filter_only" | "hybrid_rrf" | "bm25_fallback";
  typeCounts?: Record<ContentTypeFilter, number>;
  topicCounts?: Record<string, number>;
}

export interface AuthorFacet {
  handle: string;
  name: string;
  avatar: string;
  count: number;
}

export interface CollectionFacet {
  id: string;
  name: string;
  description: string;
  count: number;
}

export interface KnowledgeCounts {
  starred: number;
  withNote: number;
  withAiSummary?: number;
  unread: number;
  reading: number;
  read: number;
  archived: number;
  withArchivedWebpage: number;
  withLearning: number;
}

export interface FacetsResponse {
  hybridAvailable?: boolean;
  authors: AuthorFacet[];
  domains: { domain: string; count: number }[];
  topics: { label: string; count: number }[];
  typeCounts: Record<ContentTypeFilter, number>;
  customTags?: { tag: string; count: number }[];
  collections?: CollectionFacet[];
  knowledgeCounts?: KnowledgeCounts;
  learningUiEnabled?: boolean;
}

export interface NoteRevisionItem {
  id: number;
  tweetId: string;
  previousNoteMd: string;
  reason: string;
  createdAt: string;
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

// === Direction A (002 T018): Learning Evolution UI Types ===

export interface LearningSourceItem {
  kind: "bookmark" | "user" | "discussion" | "experiment" | "external" | "inference";
  tweet_id?: string;
  author_handle?: string;
  url?: string;
  locator?: string;
  claim: string;
  detail?: string;
}

export interface LearningEntryItem {
  knowledge_id: string;
  scope: string;
  current_version: number;
  head_event_id: string;
  state: "active" | "withdrawn";
  role: "decision" | "caution";
  question: string;
  conclusion: string;
  topics: string[];
  acceptance: "pending" | "confirmed" | "rejected";
  evidence: "unverified" | "partially_supported" | "supported" | "verified";
  practice: "untested" | "succeeded" | "failed";
  constraints: string[];
  applies_when: string[];
  rejected_options: { option: string; reason: string }[];
  sources: LearningSourceItem[];
  created_at: string;
  updated_at: string;
}

export interface LearningAliasItem {
  alias_id: string;
  scope: string;
  intent: string;
  term: string;
  expansion: string;
  relation: "synonym" | "related" | "remedy";
  head_event_id: string;
  updated_at: string;
}

export interface LearningFeedbackItem {
  feedback_id: string;
  scope: string;
  intent: string;
  tweet_id: string;
  direction: "positive" | "negative";
  reason: string;
  learning_event_id: string;
  created_at: string;
}

export interface LearningDashboardResponse {
  ok: boolean;
  scope: string;
  stats: {
    activeEntries: number;
    confirmedDecisions: number;
    cautionEntries: number;
    withdrawnEntries: number;
    activeAliases: number;
    activeFeedback: number;
    totalEvents: number;
    undoneEvents: number;
    traces: number;
  };
  entries: LearningEntryItem[];
  aliases: LearningAliasItem[];
  feedback: LearningFeedbackItem[];
}

export interface LearningHistoryItem {
  kind: string;
  knowledge_id?: string;
  version?: number;
  learning_event_id?: string;
  previous_version?: number | null;
  state?: string;
  reason?: string;
  acceptance?: string;
  evidence?: string;
  practice?: string;
  created_at: string;
  summary: string;
  entry?: {
    question: string;
    conclusion: string;
    topics?: string[];
    constraints?: string[];
    applies_when?: string[];
    rejected_options?: { option: string; reason: string }[];
    practice_note?: string;
  };
  sources?: LearningSourceItem[];
}
