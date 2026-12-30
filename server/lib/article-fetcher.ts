import fs from "fs";
import os from "os";
import path from "path";
import { fetch as undiciFetch, ProxyAgent, type RequestInit as UndiciRequestInit } from "undici";
import { readCachedArticle, writeCachedArticle } from "./enrichment";
import { loadBookmarks } from "./loader";

const COOKIE_FILE = path.join(os.homedir(), ".bookmark-viewer-cookies");
const TMP_COOKIE_FILE = "/tmp/x_cookies.txt";
const PROXY =
  process.env.https_proxy ||
  process.env.HTTPS_PROXY ||
  process.env.all_proxy ||
  (process.platform === "darwin" ? "http://127.0.0.1:7898" : undefined);
const proxyAgent = PROXY ? new ProxyAgent({ uri: PROXY }) : undefined;

const FALLBACK_QUERY_ID = "fHLDP3qFEjnTqhWBVvsREg";
const FALLBACK_BEARER =
  "AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA";

interface GraphQLTweetResult {
  article?: {
    title?: string | null;
    plain_text?: string | null;
    content_state?: ArticleContentState | null;
    article_results?: {
      result?: {
        title?: string | null;
        plain_text?: string | null;
        content_state?: ArticleContentState | null;
      };
    };
  };
  note_tweet?: {
    note_tweet_results?: {
      result?: {
        text?: string;
      };
    };
  };
  legacy?: {
    full_text?: string;
  };
}

interface ArticleBlock {
  text?: string | { text?: string } | Record<string, string>;
}

interface ArticleContentState {
  title?: string | null;
  blocks?: ArticleBlock[] | Record<string, ArticleBlock>;
}

interface GraphQLResponse {
  errors?: Array<{ message?: string; code?: number }>;
  data?: {
    tweetResult?: {
      result?: GraphQLTweetResult;
    };
  };
}

export interface ArticleFetchResult {
  title?: string;
  content?: string;
  cached?: boolean;
  fetchedAt?: string;
  error?: string;
}

function readCliSource(): string | null {
  try {
    const srcPath = path.join(os.homedir(), "fieldtheory-cli/src/graphql-bookmarks.ts");
    if (fs.existsSync(srcPath)) {
      return fs.readFileSync(srcPath, "utf8");
    }
  } catch {
    // ignore missing local CLI source
  }
  return null;
}

function getBearer(): string {
  const src = readCliSource();
  if (src) {
    const m = src.match(/const X_PUBLIC_BEARER\s*=\s*'([^']+)'/);
    if (m) return m[1];
  }
  return FALLBACK_BEARER;
}

function getQueryId(): string {
  const src = readCliSource();
  if (src) {
    const m = src.match(/TWEET_RESULT_BY_REST_ID_QUERY_ID\s*=\s*'([^']+)'/);
    if (m) return m[1];
  }
  return FALLBACK_QUERY_ID;
}

function getCookies(): { ct0: string; authToken: string; cookieHeader: string } | null {
  // Primary: ~/.bookmark-viewer-cookies ("ct0=...; auth_token=...")
  try {
    if (fs.existsSync(COOKIE_FILE)) {
      const content = fs.readFileSync(COOKIE_FILE, "utf8").trim();
      const ct0Match = content.match(/ct0=([a-f0-9]+)/i);
      const authMatch = content.match(/auth_token=([a-f0-9]+)/i);
      if (ct0Match && authMatch) {
        return {
          ct0: ct0Match[1],
          authToken: authMatch[1],
          cookieHeader: `ct0=${ct0Match[1]}; auth_token=${authMatch[1]}`,
        };
      }
    }
  } catch {
    // ignore unreadable primary cookie file
  }

  // Fallback: /tmp/x_cookies.txt (line 1 = ct0, line 2 = auth_token)
  try {
    if (fs.existsSync(TMP_COOKIE_FILE)) {
      const lines = fs
        .readFileSync(TMP_COOKIE_FILE, "utf8")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length >= 2 && /^[a-f0-9]+$/i.test(lines[0]) && /^[a-f0-9]+$/i.test(lines[1])) {
        return {
          ct0: lines[0],
          authToken: lines[1],
          cookieHeader: `ct0=${lines[0]}; auth_token=${lines[1]}`,
        };
      }
    }
  } catch {
    // ignore unreadable fallback cookie file
  }

  return null;
}

export function hasCookies(): boolean {
  return getCookies() !== null;
}

function extractTweetIdFromUrl(url: string): string | null {
  const matches = [url.match(/\/status\/([0-9]+)/), url.match(/\/article\/([0-9]+)/)];
  for (const match of matches) {
    if (match) return match[1];
  }
  return null;
}

function findParentTweetId(urlOrId: string): string | null {
  try {
    const bms = loadBookmarks();
    for (const bm of bms) {
      if (bm.id === urlOrId) return bm.id;
      if (bm.url === urlOrId) return bm.id;
      if (bm.links && bm.links.some((l) => l.includes(urlOrId))) return bm.id;
    }
  } catch {
    // ignore bookmark lookup failures
  }
  return null;
}

function extractBlockText(block: ArticleBlock | null | undefined): string {
  if (!block || block.text == null) return "";
  if (typeof block.text === "string") return block.text;
  if (typeof block.text === "object") {
    if (typeof block.text.text === "string") return block.text.text;
    return Object.values(block.text)
      .filter((v): v is string => typeof v === "string")
      .join("");
  }
  return "";
}

function extractContentFromState(contentState: ArticleContentState | null | undefined): string {
  if (!contentState || !contentState.blocks) return "";
  const blocks = Array.isArray(contentState.blocks)
    ? contentState.blocks
    : Object.values(contentState.blocks);
  return blocks.map(extractBlockText).filter(Boolean).join("\n\n");
}

async function queryTweetById(
  tweetId: string,
  cookies: { ct0: string; authToken: string; cookieHeader: string },
  bearer: string
): Promise<ArticleFetchResult> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);

    const features = {
      creator_subscriptions_tweet_preview_api_enabled: true,
      premium_content_api_read_enabled: true,
      communities_web_enable_tweet_community_results_fetch: true,
      c9s_tweet_anatomy_moderator_badge_enabled: true,
      responsive_web_grok_analyze_button_fetch_trends_enabled: false,
      responsive_web_grok_analyze_post_followups_enabled: false,
      responsive_web_jetfuel_frame: false,
      responsive_web_grok_share_attachment_enabled: false,
      responsive_web_grok_annotations_enabled: false,
      articles_preview_enabled: true,
      responsive_web_edit_tweet_api_enabled: true,
      graphql_is_translatable_rweb_tweet_is_translatable_enabled: true,
      view_counts_everywhere_api_enabled: true,
      longform_notetweets_consumption_enabled: true,
      responsive_web_twitter_article_tweet_consumption_enabled: true,
      content_disclosure_indicator_enabled: false,
      content_disclosure_ai_generated_indicator_enabled: false,
      responsive_web_grok_show_grok_translated_post: false,
      responsive_web_grok_analysis_button_from_backend: false,
      post_ctas_fetch_enabled: false,
      rweb_cashtags_enabled: true,
      freedom_of_speech_not_reach_fetch_enabled: true,
      standardized_nudges_misinfo: true,
      tweet_with_visibility_results_prefer_gql_limited_actions_policy_enabled: true,
      longform_notetweets_rich_text_read_enabled: true,
      longform_notetweets_inline_media_enabled: true,
      profile_label_improvements_pcf_label_in_post_enabled: true,
      responsive_web_profile_redirect_enabled: false,
      rweb_tipjar_consumption_enabled: true,
      verified_phone_label_enabled: false,
      responsive_web_grok_image_annotation_enabled: false,
      responsive_web_grok_imagine_annotation_enabled: false,
      responsive_web_grok_community_note_auto_translation_is_enabled: false,
      responsive_web_graphql_skip_user_profile_image_extensions_enabled: false,
      responsive_web_graphql_timeline_navigation_enabled: true,
      responsive_web_enhance_cards_enabled: false,
    };

    const fieldToggles = {
      withArticleRichContentState: true,
      withArticlePlainText: true,
      withArticleSummaryText: true,
      withArticleVoiceOver: false,
      withGrokAnalyze: false,
      withDisallowedReplyControls: false,
      withPayments: false,
      withAuxiliaryUserLabels: false,
    };

    const variables = {
      tweetId,
      withCommunity: true,
      includePromotedContent: false,
      withVoice: true,
    };
    const params = new URLSearchParams({
      variables: JSON.stringify(variables),
      features: JSON.stringify(features),
      fieldToggles: JSON.stringify(fieldToggles),
    });

    const queryId = getQueryId();
    const url = `https://x.com/i/api/graphql/${queryId}/TweetResultByRestId?${params.toString()}`;

    const headers: Record<string, string> = {
      authorization: "Bearer " + bearer,
      "x-csrf-token": cookies.ct0,
      "x-twitter-auth-type": "OAuth2Session",
      "x-twitter-active-user": "yes",
      "content-type": "application/json",
      "user-agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36",
      cookie: cookies.cookieHeader,
    };

    const fetchOptions: UndiciRequestInit = {
      headers,
      signal: controller.signal,
      ...(proxyAgent ? { dispatcher: proxyAgent } : {}),
    };

    const res = await undiciFetch(url, fetchOptions);
    clearTimeout(timeout);

    if (!res.ok) {
      const text = await res.text();
      if (res.status === 401 || res.status === 403) {
        return { error: `Cookie expired or unauthorized (HTTP ${res.status})` };
      }
      return { error: `HTTP ${res.status} — ${text.slice(0, 200)}` };
    }

    const data = (await res.json()) as GraphQLResponse;
    if (data.errors && data.errors.length > 0) {
      return { error: `GraphQL error: ${JSON.stringify(data.errors[0])}` };
    }

    const result = data.data?.tweetResult?.result;
    if (!result) {
      return { error: "No result returned from GraphQL" };
    }

    // Check for X Article content (prefer article.article_results.result, fallback to article directly)
    const article = result.article?.article_results?.result || result.article;
    if (article && (article.plain_text || article.content_state)) {
      const title = article.title || article.content_state?.title || "X Article";
      const content = article.plain_text || extractContentFromState(article.content_state);
      if (content) {
        return { title, content };
      }
    }

    // Check for note_tweet (long form tweet)
    const note = result.note_tweet?.note_tweet_results?.result;
    if (note?.text) {
      const legacy = result.legacy || {};
      return {
        title: legacy.full_text?.split("\n")[0] || "X Note",
        content: note.text,
      };
    }

    // Fallback to tweet text
    const legacy = result.legacy || {};
    if (legacy.full_text) {
      return {
        title: "Tweet",
        content: legacy.full_text,
      };
    }

    return { error: "No result returned from GraphQL" };
  } catch (e) {
    return { error: `Failed to fetch: ${(e as Error).message}` };
  }
}

export async function fetchXArticle(
  articleUrl: string,
  fallbackTweetId?: string,
  options?: { forceRefresh?: boolean }
): Promise<ArticleFetchResult> {
  const extractedId = articleUrl ? extractTweetIdFromUrl(articleUrl) : null;
  const parentId =
    (articleUrl ? findParentTweetId(articleUrl) : null) ||
    (extractedId ? findParentTweetId(extractedId) : null) ||
    (fallbackTweetId ? findParentTweetId(fallbackTweetId) : null);

  const cacheKey = parentId || fallbackTweetId || extractedId;

  // Serve from persistent disk cache first (no cookies or network needed!)
  if (cacheKey && !options?.forceRefresh) {
    const cached = readCachedArticle(cacheKey);
    if (cached && cached.content) {
      return {
        title: cached.title || "X Article",
        content: cached.content,
        cached: true,
        fetchedAt: cached.fetchedAt,
      };
    }
  }

  const cookies = getCookies();
  if (!cookies) {
    return {
      error:
        "No cookies configured. Create ~/.bookmark-viewer-cookies with ct0=<value>; auth_token=<value>",
    };
  }

  const bearer = getBearer();
  const candidateIds = Array.from(
    new Set([fallbackTweetId, parentId, extractedId].filter((x): x is string => Boolean(x)))
  );

  if (candidateIds.length === 0) {
    return { error: "Could not extract tweet ID from URL" };
  }

  let lastError = "No result returned from GraphQL";
  for (const tid of candidateIds) {
    const res = await queryTweetById(tid, cookies, bearer);
    if (!res.error && res.content) {
      const fetchedAt = new Date().toISOString();
      if (cacheKey) {
        writeCachedArticle(cacheKey, {
          tweetId: cacheKey,
          url: articleUrl,
          title: res.title,
          content: res.content,
          fetchedAt,
        });
      }
      return { ...res, cached: false, fetchedAt };
    }
    if (res.error && !res.error.includes("No result") && !res.error.includes("Could not")) {
      return res;
    }
    lastError = res.error || lastError;
  }

  return { error: lastError };
}
