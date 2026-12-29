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

export const MAX_WEBPAGE_CHARS = 50_000;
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
]);

const SKIP_EXT_RE = /\.(png|jpe?g|gif|webp|svg|ico|mp4|mov|webm|mp3|wav|m4a|pdf|zip|tar|gz|tgz|7z|dmg|exe|apk|ipa)(\?|$)/i;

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

async function readBoundedText(res: Response, maxBytes = MAX_DOWNLOAD_BYTES): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return await res.text();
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
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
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
    // TEXT_NODE
    if (n.nodeType === 3) {
      return (n.nodeValue || "").replace(/[ \t]+/g, " ");
    }
    // ELEMENT_NODE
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

  const md = walk(document.body)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return md;
}

function truncateCleanly(text: string, maxChars = MAX_WEBPAGE_CHARS): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return `${chars.slice(0, maxChars).join("")}\n\n> [归档正文已按 ${maxChars} 字符上限截断]`;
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
      error: "非外部网页链接或二进制资源，已跳过",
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
              const content = truncateCleanly(mdRaw);
              const title = `${gh.owner}/${gh.repo} — README`;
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
        error: "重定向目标为站内或非网页资源，已跳过",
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
      const cleanPlain = truncateCleanly(bodyText.trim());
      if (cleanPlain.length < 40) {
        throw new Error("提取正文过短 (<40 字符)");
      }
      const hostSite = new URL(finalUrl).hostname;
      const firstLine = cleanPlain.split("\n")[0].replace(/^#+\s*/, "").slice(0, 120);
      const saved = writeCachedWebpage(rawUrl, {
        title: firstLine || hostSite,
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
    let title = parsed?.title?.trim() || rawDocTitle || new URL(finalUrl).hostname;
    const siteName = parsed?.siteName?.trim() || new URL(finalUrl).hostname;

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
      if (!title && fallbackDoc.title) title = fallbackDoc.title.trim();
    }

    if (Array.from(extractedMd).length < 60) {
      throw new Error("页面未提取到有效正文（可能为纯前端渲染或登录墙）");
    }

    const finalContent = truncateCleanly(extractedMd);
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
    const isBlocked = msg.startsWith("SSRF_BLOCKED");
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
