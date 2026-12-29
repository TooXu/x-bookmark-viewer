import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";

export const DATA_ROOT = process.env.X_DATA_DIR || path.join(os.homedir(), ".fieldtheory/bookmarks");
export const CACHE_ROOT = path.join(DATA_ROOT, "cache");
export const ARTICLES_DIR = path.join(CACHE_ROOT, "articles");
export const PREVIEWS_DIR = path.join(CACHE_ROOT, "previews");
export const OCR_DIR = path.join(CACHE_ROOT, "ocr");
export const WEBPAGES_DIR = path.join(CACHE_ROOT, "webpages");

export interface CachedArticle {
  tweetId?: string;
  url?: string;
  title?: string;
  content?: string;
  fetchedAt?: string;
}

export interface CachedPreview {
  url?: string;
  title?: string;
  description?: string;
  image?: string;
  site?: string;
  fetchedAt?: string;
}

export interface CachedWebpage {
  urlHash: string;
  url: string;
  title: string;
  siteName: string;
  content: string;
  fetchedAt: string;
}

export interface EnrichedIndex {
  versionKey: string;
  articles: Map<string, CachedArticle>;
  previews: Map<string, CachedPreview>;
  ocr: Map<string, string>;
  webpages: Map<string, CachedWebpage>;
}

let cachedIndex: EnrichedIndex | null = null;
let localMutationNonce = 0;

export function urlHash(url: string): string {
  return crypto.createHash("sha1").update(url).digest("hex");
}

function safeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "");
}

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
  fs.renameSync(tmp, filePath);
}

function dirMtime(dir: string): number {
  try {
    return fs.statSync(dir).mtimeMs;
  } catch {
    return 0;
  }
}

export function getEnrichmentVersionKey(): string {
  return `${localMutationNonce}:${dirMtime(ARTICLES_DIR)}:${dirMtime(PREVIEWS_DIR)}:${dirMtime(OCR_DIR)}:${dirMtime(WEBPAGES_DIR)}`;
}

function parseWebpageMarkdownFile(raw: string, fallbackHash: string): CachedWebpage | null {
  if (!raw || !raw.trim()) return null;
  let url = "";
  let title = "";
  let siteName = "";
  let fetchedAt = "";
  let body = raw;

  if (raw.startsWith("---\n")) {
    const endIdx = raw.indexOf("\n---\n", 4);
    if (endIdx !== -1) {
      const fm = raw.slice(4, endIdx);
      body = raw.slice(endIdx + 5).trim();
      for (const line of fm.split("\n")) {
        const colon = line.indexOf(":");
        if (colon === -1) continue;
        const k = line.slice(0, colon).trim();
        let v = line.slice(colon + 1).trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
          try {
            v = JSON.parse(v) as string;
          } catch {
            v = v.slice(1, -1);
          }
        }
        if (k === "url") url = v;
        else if (k === "title") title = v;
        else if (k === "site_name") siteName = v;
        else if (k === "fetched_at") fetchedAt = v;
      }
    }
  }

  if (!body.trim()) return null;
  return {
    urlHash: fallbackHash,
    url,
    title,
    siteName,
    content: body,
    fetchedAt,
  };
}

export function readCachedWebpage(url: string): CachedWebpage | null {
  const hash = urlHash(url);
  const filePath = path.join(WEBPAGES_DIR, `${hash}.md`);
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf-8");
    const parsed = parseWebpageMarkdownFile(raw, hash);
    if (parsed) {
      if (!parsed.url) parsed.url = url;
      return parsed;
    }
  } catch {
    // ignore malformed or missing cache entry
  }
  return null;
}

export function writeCachedWebpage(
  url: string,
  data: { title?: string; siteName?: string; content: string; fetchedAt?: string }
): CachedWebpage {
  const hash = urlHash(url);
  const fetchedAt = data.fetchedAt || new Date().toISOString();
  const title = (data.title || "").replace(/\s+/g, " ").trim();
  const siteName = (data.siteName || "").replace(/\s+/g, " ").trim();
  const content = data.content.trim();
  const fm = [
    "---",
    `url: ${JSON.stringify(url)}`,
    `title: ${JSON.stringify(title)}`,
    `site_name: ${JSON.stringify(siteName)}`,
    `fetched_at: ${JSON.stringify(fetchedAt)}`,
    "---",
    "",
    content,
    "",
  ].join("\n");

  const filePath = path.join(WEBPAGES_DIR, `${hash}.md`);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, fm, "utf-8");
  fs.renameSync(tmp, filePath);
  localMutationNonce++;

  return {
    urlHash: hash,
    url,
    title,
    siteName,
    content,
    fetchedAt,
  };
}

export function readCachedArticle(tweetId: string): CachedArticle | null {
  const clean = safeId(tweetId);
  if (!clean) return null;
  const filePath = path.join(ARTICLES_DIR, `${clean}.json`);
  try {
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf-8")) as CachedArticle;
    if (parsed && (parsed.title || parsed.content)) return parsed;
  } catch {
    // ignore malformed or missing cache entry
  }
  return null;
}

export function writeCachedArticle(tweetId: string, data: CachedArticle): void {
  const clean = safeId(tweetId);
  if (!clean) return;
  const payload: CachedArticle = {
    tweetId: clean,
    url: data.url,
    title: data.title || "",
    content: data.content || "",
    fetchedAt: data.fetchedAt || new Date().toISOString(),
  };
  try {
    atomicWriteJson(path.join(ARTICLES_DIR, `${clean}.json`), payload);
    localMutationNonce++;
  } catch (e) {
    console.warn("Failed to write article cache:", (e as Error).message);
  }
}

export function readCachedPreview(url: string): CachedPreview | null {
  const hash = urlHash(url);
  const filePath = path.join(PREVIEWS_DIR, `${hash}.json`);
  try {
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf-8")) as CachedPreview;
    if (parsed && (parsed.title || parsed.description)) return parsed;
  } catch {
    // ignore malformed or missing cache entry
  }
  return null;
}

export function writeCachedPreview(url: string, data: CachedPreview): void {
  const hash = urlHash(url);
  const payload: CachedPreview = {
    url,
    title: data.title || "",
    description: data.description || "",
    image: data.image || "",
    site: data.site || "",
    fetchedAt: data.fetchedAt || new Date().toISOString(),
  };
  try {
    atomicWriteJson(path.join(PREVIEWS_DIR, `${hash}.json`), payload);
    localMutationNonce++;
  } catch (e) {
    console.warn("Failed to write preview cache:", (e as Error).message);
  }
}

export function loadEnrichmentIndex(): EnrichedIndex {
  const versionKey = getEnrichmentVersionKey();
  if (cachedIndex && cachedIndex.versionKey === versionKey) {
    return cachedIndex;
  }

  const articles = new Map<string, CachedArticle>();
  const previews = new Map<string, CachedPreview>();
  const ocr = new Map<string, string>();
  const webpages = new Map<string, CachedWebpage>();

  if (fs.existsSync(ARTICLES_DIR)) {
    for (const file of fs.readdirSync(ARTICLES_DIR)) {
      if (!file.endsWith(".json")) continue;
      try {
        const id = file.slice(0, -5);
        const parsed = JSON.parse(fs.readFileSync(path.join(ARTICLES_DIR, file), "utf-8")) as CachedArticle;
        if (parsed && (parsed.title || parsed.content)) {
          articles.set(id, {
            tweetId: parsed.tweetId || id,
            url: parsed.url,
            title: parsed.title || "",
            content: parsed.content || "",
            fetchedAt: parsed.fetchedAt,
          });
        }
      } catch {
    // ignore malformed or missing cache entry
  }
    }
  }

  if (fs.existsSync(PREVIEWS_DIR)) {
    for (const file of fs.readdirSync(PREVIEWS_DIR)) {
      if (!file.endsWith(".json")) continue;
      try {
        const key = file.slice(0, -5);
        const parsed = JSON.parse(fs.readFileSync(path.join(PREVIEWS_DIR, file), "utf-8")) as CachedPreview & {
          error?: string;
        };
        if (parsed && !parsed.error && (parsed.title || parsed.description)) {
          const entry: CachedPreview = {
            url: parsed.url,
            title: parsed.title || "",
            description: parsed.description || "",
            image: parsed.image || "",
            site: parsed.site || "",
            fetchedAt: parsed.fetchedAt,
          };
          previews.set(key, entry);
          if (parsed.url) previews.set(parsed.url, entry);
        }
      } catch {
    // ignore malformed or missing cache entry
  }
    }
  }

  if (fs.existsSync(OCR_DIR)) {
    for (const file of fs.readdirSync(OCR_DIR)) {
      if (!file.endsWith(".json")) continue;
      try {
        const id = file.slice(0, -5);
        const parsed = JSON.parse(fs.readFileSync(path.join(OCR_DIR, file), "utf-8")) as
          | string
          | { text?: string };
        const text = typeof parsed === "string" ? parsed : parsed?.text;
        if (text) ocr.set(id, text);
      } catch {
    // ignore malformed or missing cache entry
  }
    }
  }

  if (fs.existsSync(WEBPAGES_DIR)) {
    for (const file of fs.readdirSync(WEBPAGES_DIR)) {
      if (!file.endsWith(".md")) continue;
      try {
        const hash = file.slice(0, -3);
        const raw = fs.readFileSync(path.join(WEBPAGES_DIR, file), "utf-8");
        const parsed = parseWebpageMarkdownFile(raw, hash);
        if (parsed) {
          webpages.set(hash, parsed);
          if (parsed.url) webpages.set(parsed.url, parsed);
        }
      } catch {
    // ignore malformed or missing cache entry
  }
    }
  }

  cachedIndex = { versionKey, articles, previews, ocr, webpages };
  return cachedIndex;
}
