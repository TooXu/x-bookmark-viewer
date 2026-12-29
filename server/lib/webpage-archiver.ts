import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import {
  CachedWebpage,
  readCachedWebpage,
  urlHash,
  writeCachedWebpage,
} from "./enrichment.js";
import {
  getWebpageArchiveRecord,
  upsertWebpageArchiveRecord,
} from "./knowledge-store.js";
import { fetchSafeWithRedirects } from "./ssrf.js";

export const MAX_WEBPAGE_BYTES = 50 * 1024;
export const FAILURE_COOLDOWN_MS = 7 * 24 * 3600 * 1000;
const MAX_DOWNLOAD_BYTES = 1_500_000;

const SKIP_HOSTS = new Set([
  "x.com",
  "www.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
  "pbs.twimg.com",
  "video.twimg.com",
  "pic.twitter.com",
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "accounts.google.com",
  "login.microsoftonline.com",
]);

const SKIP_EXT_RE = /\.(png|jpe?g|gif|webp|svg|ico|mp4|mov|webm|mp3|wav|m4a|pdf|zip|tar|gz|tgz|7z|dmg|exe|apk|ipa)(\?|$)/i;

const REJECT_INTERSTITIAL_TITLE_RE =
  /^(sign in|log in|login|sign up|just a moment|attention required|access denied|403 forbidden|verifying you are human|are you a robot|security check|please wait|redirecting|-\s*youtube|youtube)(\b|$)/i;
const REJECT_NOT_FOUND_TITLE_RE = /^(404\b|page not found|not found|页面不存在|404\s*错误)/i;
const REJECT_ZH_INTERSTITIAL_RE = /^(登录|请登录|账号登录|安全验证|访问受限|人机验证)$/;
const PUNCTUATION_ONLY_RE = /^[-_=*~·•|/:.\s]+$/;

export function isArchivableExternalUrl(rawUrl: string): boolean {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  const host = u.hostname.toLowerCase();
  if (SKIP_HOSTS.has(host)) return false;
  if (SKIP_EXT_RE.test(u.pathname)) return false;
  return true;
}

function parseGitHubRepoTarget(rawUrl: string): { owner: string; repo: string; ref?: string } | null {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  if (u.hostname.toLowerCase() !== "github.com") return null;
  const parts = u.pathname
    .replace(/\/+$/, "")
    .split("/")
    .filter(Boolean);
  if (parts.length === 2) {
    return { owner: parts[0], repo: parts[1].replace(/\.git$/i, "") };
  }
  if (parts.length === 4 && parts[2] === "tree") {
    return { owner: parts[0], repo: parts[1].replace(/\.git$/i, ""), ref: parts[3] };
  }
  return null;
}

function normalizeCharsetLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const c = raw.trim().toLowerCase().replace(/^["']|["']$/g, "");
  if (!c) return null;
  if (c === "utf8" || c === "utf-8") return "utf-8";
  if (
    c === "gbk" ||
    c === "gb2312" ||
    c === "gb_2312" ||
    c === "gb_2312-80" ||
    c === "x-gbk" ||
    c === "cp936" ||
    c === "gb18030"
  ) {
    return "gb18030";
  }
  if (c === "big5" || c === "big5-hkscs") return "big5";
  if (c === "shift_jis" || c === "shift-jis" || c === "sjis") return "shift-jis";
  if (c === "euc-jp") return "euc-jp";
  if (c === "euc-kr") return "euc-kr";
  if (c === "iso-8859-1" || c === "latin1" || c === "windows-1252") return "windows-1252";
  return c;
}

function detectCharsetFromResponse(res: Response, bytes: Uint8Array): string | null {
  const ct = res.headers.get("content-type") || "";
  const ctMatch = ct.match(/charset\s*=\s*([^\s;"']+)/i);
  const fromHeader = normalizeCharsetLabel(ctMatch?.[1]);
  if (fromHeader) return fromHeader;

  // Peek first 4KB as latin1 to locate HTML <meta charset=...> or XML encoding="..."
  const headSlice = bytes.subarray(0, Math.min(4096, bytes.byteLength));
  const headAscii = Buffer.from(headSlice).toString("latin1");
  const metaMatch =
    headAscii.match(/<meta[^>]+charset\s*=\s*["']?\s*([a-zA-Z0-9._-]+)/i) ||
    headAscii.match(/<meta[^>]+content\s*=\s*["'][^"']*charset\s*=\s*([a-zA-Z0-9._-]+)/i) ||
    headAscii.match(/<\?xml[^>]+encoding\s*=\s*["']([a-zA-Z0-9._-]+)["']/i);
  return normalizeCharsetLabel(metaMatch?.[1]);
}

function countReplacementChars(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) === 0xfffd) n++;
  }
  return n;
}

function decodeWithCharsetFallback(bytes: Uint8Array, declaredCharset: string | null): string {
  if (declaredCharset && declaredCharset !== "utf-8") {
    try {
      return new TextDecoder(declaredCharset, { fatal: false }).decode(bytes);
    } catch {
      // Unsupported charset label; fall through to UTF-8
    }
  }
  const utf8Text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  // If no explicit charset was declared and UTF-8 produced significant replacement chars, try gb18030
  if (!declaredCharset) {
    const utf8Bad = countReplacementChars(utf8Text);
    if (utf8Bad >= 10 || (utf8Text.length > 0 && utf8Bad / utf8Text.length > 0.02)) {
      try {
        const gbText = new TextDecoder("gb18030", { fatal: false }).decode(bytes);
        const gbBad = countReplacementChars(gbText);
        if (gbBad < utf8Bad * 0.2) {
          return gbText;
        }
      } catch {
        // ignore if gb18030 unavailable
      }
    }
  }
  return utf8Text;
}

async function readBoundedText(res: Response, maxBytes = MAX_DOWNLOAD_BYTES): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) {
    const ab = await res.arrayBuffer();
    const bytes = new Uint8Array(ab.slice(0, maxBytes));
    return decodeWithCharsetFallback(bytes, detectCharsetFromResponse(res, bytes));
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          chunks.push(value.subarray(0, Math.max(0, value.byteLength - (total - maxBytes))));
          void reader.cancel().catch(() => {});
          break;
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(chunks.reduce((acc, c) => acc + c.byteLength, 0));
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  const declaredCharset = detectCharsetFromResponse(res, merged);
  return decodeWithCharsetFallback(merged, declaredCharset);
}

function htmlFragmentToMarkdown(html: string): string {
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);

  for (const sel of ["script", "style", "noscript", "svg", "iframe", "nav", "footer", "form"]) {
    for (const el of Array.from(document.querySelectorAll(sel))) {
      (el as { remove(): void }).remove();
    }
  }

  const walk = (node: unknown): string => {
    const n = node as {
      nodeType?: number;
      nodeValue?: string;
      tagName?: string;
      childNodes?: ArrayLike<unknown>;
      getAttribute?: (name: string) => string | null;
      textContent?: string;
    };
    if (!n) return "";
    if (n.nodeType === 3) {
      return (n.nodeValue || "").replace(/[ \t]+/g, " ");
    }
    if (n.nodeType !== 1) {
      return "";
    }

    const tag = (n.tagName || "").toLowerCase();
    const childrenText = Array.from(n.childNodes || [])
      .map(walk)
      .join("");

    switch (tag) {
      case "h1":
        return `\n\n# ${childrenText.trim()}\n\n`;
      case "h2":
        return `\n\n## ${childrenText.trim()}\n\n`;
      case "h3":
        return `\n\n### ${childrenText.trim()}\n\n`;
      case "h4":
      case "h5":
      case "h6":
        return `\n\n#### ${childrenText.trim()}\n\n`;
      case "p":
      case "section":
      case "article":
        return `\n\n${childrenText.trim()}\n\n`;
      case "div":
        return `\n${childrenText.trim()}\n`;
      case "br":
        return "\n";
      case "hr":
        return "\n\n---\n\n";
      case "li":
        return `\n- ${childrenText.replace(/\s+/g, " ").trim()}`;
      case "ul":
      case "ol":
        return `\n${childrenText}\n`;
      case "blockquote": {
        const quoted = childrenText
          .trim()
          .split("\n")
          .map((l) => `> ${l.trim()}`)
          .join("\n");
        return `\n\n${quoted}\n\n`;
      }
      case "pre": {
        const rawCode = (n.textContent || "").trim();
        return rawCode ? `\n\n\`\`\`\n${rawCode}\n\`\`\`\n\n` : "";
      }
      case "code": {
        const inline = (n.textContent || "").replace(/\s+/g, " ").trim();
        return inline ? `\`${inline}\`` : "";
      }
      case "strong":
      case "b":
        return childrenText.trim() ? `**${childrenText.trim()}**` : "";
      case "em":
      case "i":
        return childrenText.trim() ? `*${childrenText.trim()}*` : "";
      case "a": {
        const href = n.getAttribute?.("href")?.trim() || "";
        const label = childrenText.replace(/\s+/g, " ").trim();
        if (!label) return "";
        if (href && /^https?:\/\//i.test(href) && label !== href) {
          return `[${label}](${href})`;
        }
        return label;
      }
      default:
        return childrenText;
    }
  };

  return walk(document.body)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function truncateCleanlyByBytes(text: string, maxBytes = MAX_WEBPAGE_BYTES): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const kbLabel = Math.max(1, Math.floor(maxBytes / 1024));
  const footer = `\n\n> [归档正文已按 ${kbLabel}KB UTF-8 上限截断]`;
  const footerBytes = Buffer.byteLength(footer, "utf8");
  const budget = Math.max(256, maxBytes - footerBytes);
  let used = 0;
  const out: string[] = [];
  for (const ch of text) {
    const b = Buffer.byteLength(ch, "utf8");
    if (used + b > budget) break;
    out.push(ch);
    used += b;
  }
  return `${out.join("").trimEnd()}${footer}`;
}

function sanitizeArchivedTitle(rawTitle: string, extractedMd: string, fallbackSite: string): string {
  const clean = rawTitle.replace(/\s+/g, " ").trim();
  if (clean && !PUNCTUATION_ONLY_RE.test(clean)) {
    return clean;
  }
  // Try first Markdown heading if page title was missing or bogus (e.g. "---")
  for (const line of extractedMd.split("\n")) {
    const m = line.match(/^#{1,3}\s+(.+)$/);
    if (m) {
      const candidate = m[1].replace(/\s+/g, " ").trim();
      if (candidate && !PUNCTUATION_ONLY_RE.test(candidate)) {
        return candidate.slice(0, 160);
      }
    }
  }
  return fallbackSite;
}

function assertArchivedQuality(title: string, content: string): void {
  const cleanTitle = title.replace(/\s+/g, " ").trim();
  if (REJECT_INTERSTITIAL_TITLE_RE.test(cleanTitle) || REJECT_ZH_INTERSTITIAL_RE.test(cleanTitle)) {
    throw new Error(`BLOCKED_INTERSTITIAL: 页面疑似登录墙、验证页或视频空壳 (${cleanTitle})`);
  }
  if (REJECT_NOT_FOUND_TITLE_RE.test(cleanTitle)) {
    throw new Error(`页面不存在 (${cleanTitle})`);
  }
  const combined = `${cleanTitle}\n${content}`;
  const badChars = countReplacementChars(combined);
  if (badChars > 15 || (combined.length > 0 && badChars / combined.length > 0.03)) {
    throw new Error(`页面编码解码异常（乱码替换字符 ${badChars} 处），拒绝入库`);
  }
}

export interface ArchiveWebpageResult {
  ok: boolean;
  url: string;
  urlHash: string;
  status: "ok" | "failed" | "blocked" | "skipped";
  cached?: boolean;
  skippedCooldown?: boolean;
  webpage?: CachedWebpage;
  error?: string;
}

export async function archiveExternalWebpage(
  rawUrl: string,
  options: { forceRefresh?: boolean; timeoutMs?: number } = {}
): Promise<ArchiveWebpageResult> {
  const hash = urlHash(rawUrl);

  if (!isArchivableExternalUrl(rawUrl)) {
    return {
      ok: false,
      url: rawUrl,
      urlHash: hash,
      status: "skipped",
      error: "非外部网页链接、视频空壳、登录页或二进制资源，已跳过",
    };
  }

  if (!options.forceRefresh) {
    const cached = readCachedWebpage(rawUrl);
    if (cached && cached.content) {
      return {
        ok: true,
        url: rawUrl,
        urlHash: hash,
        status: "ok",
        cached: true,
        webpage: cached,
      };
    }

    const prev = getWebpageArchiveRecord(hash);
    if (prev && (prev.status === "failed" || prev.status === "blocked")) {
      const ageMs = Date.now() - new Date(prev.fetched_at).getTime();
      if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < FAILURE_COOLDOWN_MS) {
        return {
          ok: false,
          url: rawUrl,
          urlHash: hash,
          status: prev.status,
          skippedCooldown: true,
          error: prev.error_message || "7 天冷却期内跳过重试",
        };
      }
    }
  }

  const nowIso = new Date().toISOString();

  // 1. GitHub repository root -> prefer raw README.md directly
  const gh = parseGitHubRepoTarget(rawUrl);
  if (gh) {
    const refs = gh.ref ? [gh.ref] : ["HEAD", "main", "master"];
    const filenames = ["README.md", "readme.md", "README.MD"];
    for (const ref of refs) {
      for (const fname of filenames) {
        const rawReadmeUrl = `https://raw.githubusercontent.com/${gh.owner}/${gh.repo}/${ref}/${fname}`;
        try {
          const { response } = await fetchSafeWithRedirects(rawReadmeUrl, {
            timeoutMs: options.timeoutMs ?? 10_000,
          });
          if (response.ok) {
            const mdRaw = (await readBoundedText(response)).trim();
            if (mdRaw.length >= 40) {
              const content = truncateCleanlyByBytes(mdRaw);
              const title = `${gh.owner}/${gh.repo} — README`;
              assertArchivedQuality(title, content);
              const saved = writeCachedWebpage(rawUrl, {
                title,
                siteName: "GitHub",
                content,
                fetchedAt: nowIso,
              });
              upsertWebpageArchiveRecord({
                url_hash: hash,
                url: rawUrl,
                title,
                site_name: "GitHub",
                status: "ok",
                content_chars: Array.from(content).length,
                error_message: null,
                fetched_at: nowIso,
              });
              return { ok: true, url: rawUrl, urlHash: hash, status: "ok", cached: false, webpage: saved };
            }
          } else {
            void response.body?.cancel().catch(() => {});
          }
        } catch {
          // fall through to next candidate or normal HTML fetch
        }
      }
    }
  }

  // 2. General HTML / Markdown webpage extraction with SSRF redirect validation
  try {
    const { response, finalUrl } = await fetchSafeWithRedirects(rawUrl, {
      timeoutMs: options.timeoutMs ?? 12_000,
    });

    if (!isArchivableExternalUrl(finalUrl)) {
      void response.body?.cancel().catch(() => {});
      return {
        ok: false,
        url: rawUrl,
        urlHash: hash,
        status: "skipped",
        error: "重定向目标为站内、登录页或非网页资源，已跳过",
      };
    }

    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      const statusKind: "blocked" | "failed" =
        response.status === 401 || response.status === 403 || response.status === 429 ? "blocked" : "failed";
      const errMsg = `HTTP ${response.status}`;
      upsertWebpageArchiveRecord({
        url_hash: hash,
        url: rawUrl,
        title: "",
        site_name: "",
        status: statusKind,
        content_chars: 0,
        error_message: errMsg,
        fetched_at: nowIso,
      });
      return { ok: false, url: rawUrl, urlHash: hash, status: statusKind, error: errMsg };
    }

    const ct = (response.headers.get("content-type") || "").toLowerCase();
    if (
      ct &&
      !ct.includes("text/html") &&
      !ct.includes("application/xhtml+xml") &&
      !ct.includes("text/plain") &&
      !ct.includes("text/markdown")
    ) {
      void response.body?.cancel().catch(() => {});
      const errMsg = `不支持的 Content-Type: ${ct.split(";")[0]}`;
      upsertWebpageArchiveRecord({
        url_hash: hash,
        url: rawUrl,
        title: "",
        site_name: "",
        status: "failed",
        content_chars: 0,
        error_message: errMsg,
        fetched_at: nowIso,
      });
      return { ok: false, url: rawUrl, urlHash: hash, status: "failed", error: errMsg };
    }

    const bodyText = await readBoundedText(response);

    if (ct.includes("text/markdown") || (ct.includes("text/plain") && !bodyText.trim().startsWith("<"))) {
      const cleanPlain = truncateCleanlyByBytes(bodyText.trim());
      if (cleanPlain.length < 40) {
        throw new Error("提取正文过短 (<40 字符)");
      }
      const hostSite = new URL(finalUrl).hostname;
      const firstLine = cleanPlain.split("\n")[0].replace(/^#+\s*/, "").slice(0, 120);
      const title = sanitizeArchivedTitle(firstLine, cleanPlain, hostSite);
      assertArchivedQuality(title, cleanPlain);
      const saved = writeCachedWebpage(rawUrl, {
        title,
        siteName: hostSite,
        content: cleanPlain,
        fetchedAt: nowIso,
      });
      upsertWebpageArchiveRecord({
        url_hash: hash,
        url: rawUrl,
        title: saved.title,
        site_name: saved.siteName,
        status: "ok",
        content_chars: Array.from(cleanPlain).length,
        error_message: null,
        fetched_at: nowIso,
      });
      return { ok: true, url: rawUrl, urlHash: hash, status: "ok", cached: false, webpage: saved };
    }

    const { document } = parseHTML(bodyText);
    const rawDocTitle = (document.title || "").trim();
    const reader = new Readability(
      document as unknown as ConstructorParameters<typeof Readability>[0]
    );
    const parsed = reader.parse();

    let extractedMd = "";
    const hostSite = new URL(finalUrl).hostname;
    const rawTitle = parsed?.title?.trim() || rawDocTitle || hostSite;
    const siteName = parsed?.siteName?.trim() || hostSite;

    if (parsed?.content) {
      extractedMd = htmlFragmentToMarkdown(parsed.content);
    }
    if (extractedMd.length < 80) {
      // Fallback for concise technical docs where Readability heuristics under-select
      const fallbackDoc = parseHTML(bodyText).document;
      const mainEl =
        fallbackDoc.querySelector("article") ||
        fallbackDoc.querySelector("main") ||
        fallbackDoc.body;
      if (mainEl) {
        const candidate = htmlFragmentToMarkdown(mainEl.innerHTML || "");
        if (candidate.length > extractedMd.length) {
          extractedMd = candidate;
        }
      }
    }

    if (Array.from(extractedMd).length < 60) {
      throw new Error("页面未提取到有效正文（可能为纯前端渲染或登录墙）");
    }

    const title = sanitizeArchivedTitle(rawTitle, extractedMd, siteName);
    const finalContent = truncateCleanlyByBytes(extractedMd);
    assertArchivedQuality(title, finalContent);

    const saved = writeCachedWebpage(rawUrl, {
      title,
      siteName,
      content: finalContent,
      fetchedAt: nowIso,
    });
    upsertWebpageArchiveRecord({
      url_hash: hash,
      url: rawUrl,
      title: saved.title,
      site_name: saved.siteName,
      status: "ok",
      content_chars: Array.from(finalContent).length,
      error_message: null,
      fetched_at: nowIso,
    });
    return { ok: true, url: rawUrl, urlHash: hash, status: "ok", cached: false, webpage: saved };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isBlocked = msg.startsWith("SSRF_BLOCKED") || msg.startsWith("BLOCKED_INTERSTITIAL");
    upsertWebpageArchiveRecord({
      url_hash: hash,
      url: rawUrl,
      title: "",
      site_name: "",
      status: isBlocked ? "blocked" : "failed",
      content_chars: 0,
      error_message: msg.slice(0, 300),
      fetched_at: nowIso,
    });
    return {
      ok: false,
      url: rawUrl,
      urlHash: hash,
      status: isBlocked ? "blocked" : "failed",
      error: msg,
    };
  }
}
