import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";

export const DATA_ROOT = process.env.X_DATA_DIR || path.join(os.homedir(), ".fieldtheory/bookmarks");
export const CACHE_ROOT = path.join(DATA_ROOT, "cache");
export const ARTICLES_DIR = path.join(CACHE_ROOT, "articles");
export const PREVIEWS_DIR = path.join(CACHE_ROOT, "previews");
export const OCR_DIR = path.join(CACHE_ROOT, "ocr");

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

export interface EnrichedIndex {
  versionKey: string;
  articles: Map<string, CachedArticle>;
  previews: Map<string, CachedPreview>;
  ocr: Map<string, string>;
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
  return `${localMutationNonce}:${dirMtime(ARTICLES_DIR)}:${dirMtime(PREVIEWS_DIR)}:${dirMtime(OCR_DIR)}`;
}

export function readCachedArticle(tweetId: string): CachedArticle | null {
  const clean = safeId(tweetId);
  if (!clean) return null;
  const filePath = path.join(ARTICLES_DIR, `${clean}.json`);
  try {
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf-8")) as CachedArticle;
    if (parsed && (parsed.title || parsed.content)) return parsed;
  } catch {}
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
  } catch {}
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
      } catch {}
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
      } catch {}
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
      } catch {}
    }
  }

  cachedIndex = { versionKey, articles, previews, ocr };
  return cachedIndex;
}
