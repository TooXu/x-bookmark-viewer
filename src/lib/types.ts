export interface BookmarkItem {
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

export interface BookmarksResponse {
  items: BookmarkItem[];
  total: number;
  page: number;
  totalPages: number;
}

export interface StatsResponse {
  total: number;
  byDate: Record<string, number>;
  byDomain: [string, number][];
  byAuthor: [string, number][];
  totalLikes: number;
}

export interface PreviewData {
  title?: string;
  description?: string;
  image?: string;
  site?: string;
  url?: string;
  error?: string;
}
