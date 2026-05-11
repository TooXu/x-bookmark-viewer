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
}

export interface BookmarkSummary {
  id: string;
  url: string;
  text: string;
  date: string;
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
  links: string[];
}
