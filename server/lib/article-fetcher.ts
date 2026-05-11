import fs from "fs";
import os from "os";
import path from "path";
import { ProxyAgent } from "undici";

const COOKIE_FILE = path.join(os.homedir(), ".bookmark-viewer-cookies");
const PROXY = process.env.https_proxy || "http://127.0.0.1:7897";
const proxyAgent = new ProxyAgent({ uri: PROXY });
// Use undici's fetch which supports ProxyAgent dispatcher
import { fetch as undiciFetch } from "undici";

function getCookies(): string | null {
  try {
    if (fs.existsSync(COOKIE_FILE)) {
      return fs.readFileSync(COOKIE_FILE, "utf-8").trim();
    }
  } catch {}
  return null;
}

export function hasCookies(): boolean {
  return getCookies() !== null;
}

export async function fetchXArticle(articleUrl: string): Promise<{
  title?: string;
  content?: string;
  error?: string;
}> {
  const cookieHeader = getCookies();
  if (!cookieHeader) {
    return { error: "No cookies configured. Create ~/.bookmark-viewer-cookies with ct0=<value>; auth_token=<value>" };
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);

    const res = await undiciFetch(articleUrl, {
      dispatcher: proxyAgent,
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
        Cookie: cookieHeader,
        "X-Csrf-Token": extractCt0(cookieHeader),
        Accept: "text/html,application/json",
      },
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!res.ok) {
      return { error: `HTTP ${res.status} — cookies may have expired. Update ~/.bookmark-viewer-cookies` };
    }

    const html = await res.text();

    // Try to find the article content in the page
    const title = extractMeta(html, "og:title") || "X Article";
    const content = extractArticleContent(html);

    return { title, content: content || "Could not extract article content. The page may require JavaScript." };
  } catch (e: any) {
    return { error: `Failed to fetch: ${e.message}` };
  }
}

function extractCt0(cookieHeader: string): string {
  const m = cookieHeader.match(/ct0=([a-f0-9]+)/i);
  return m ? m[1] : "";
}

function extractMeta(html: string, prop: string): string {
  const re = new RegExp(
    `<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`,
    "i"
  );
  const m = html.match(re);
  return m ? decodeEntities(m[1]) : "";
}

function extractArticleContent(html: string): string {
  // X articles put content in various data attributes or script tags
  // Try to find the article text in the page

  // Method 1: Look for JSON-LD or article data in script tags
  const scriptMatch = html.match(
    /<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi
  );
  if (scriptMatch) {
    for (const script of scriptMatch) {
      const json = script.replace(/<[^>]*>/g, "");
      try {
        const data = JSON.parse(json);
        if (data?.articleBody) return data.articleBody;
        if (data?.text) return data.text;
      } catch {}
    }
  }

  // Method 2: Look for article body in markup
  const articleMatch = html.match(
    /<article[^>]*>([\s\S]*?)<\/article>/i
  );
  if (articleMatch) {
    return stripHtml(articleMatch[1]).trim();
  }

  // Method 3: Extract from data attributes or div blocks with article class
  const divMatch = html.match(
    /<div[^>]+(?:data-testid="articleParagraph"|class="[^"]*article[^"]*")[^>]*>([\s\S]*?)<\/div>/gi
  );
  if (divMatch) {
    const parts = divMatch.map(d => stripHtml(d.replace(/<[^>]*>/g, ""))).filter(Boolean);
    if (parts.length) return parts.join("\n\n");
  }

  // Method 4: Fallback — try to extract visible text from the body
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  if (bodyMatch) {
    const bodyText = stripHtml(bodyMatch[1])
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    // Take up to 5000 chars of body text
    return bodyText.slice(0, 5000) || "";
  }

  return "";
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/\n\s*\n/g, "\n\n")
    .replace(/\n{3,}/g, "\n\n");
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"');
}
