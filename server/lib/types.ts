export interface BookmarkAuthor {
  id: string;
  handle: string;
  name: string;
  profileImageUrl: string;
  bio: string;
  followerCount: number;
  followingCount: number;
  isVerified: boolean;
  location: string;
}

export interface BookmarkEngagement {
  likeCount: number;
  repostCount: number;
  replyCount: number;
  quoteCount: number;
  bookmarkCount: number;
}

export interface BookmarkMedia {
  type: string;
  url: string;
  expandedUrl: string;
  width: number;
  height: number;
}

export interface QuotedTweet {
  id?: string;
  url?: string;
  text: string;
  authorHandle: string;
  authorName: string;
  postedAt?: string;
}

export type ReadStatus = "unread" | "reading" | "read" | "archived";

export interface BookmarkCollectionRef {
  id: string;
  name: string;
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

export interface ArchivedWebpageMeta {
  url: string;
  title: string;
  siteName: string;
}

export interface RawBookmark {
  id: string;
  tweetId: string;
  url: string;
  text: string;
  authorHandle: string;
  authorName: string;
  authorProfileImageUrl: string;
  author: BookmarkAuthor;
  postedAt: string;
  bookmarkedAt: string | null;
  syncedAt: string;
  conversationId: string;
  language: string;
  engagement: BookmarkEngagement;
  media: string[];
  mediaObjects: BookmarkMedia[];
  links: string[];
  tags: string[];
  ingestedVia: string;
  sortIndex: string;
  quotedTweet?: QuotedTweet | null;
}

export type ContentTypeFilter = "all" | "article" | "image" | "video" | "link";
export type SortMode = "bookmarked" | "posted" | "likes" | "bookmarks" | "relevance";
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

export interface BookmarkSummary {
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
