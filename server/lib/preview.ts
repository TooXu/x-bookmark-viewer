import { readCachedPreview, writeCachedPreview } from "./enrichment";

export interface PreviewResult {
  title?: string;
  description?: string;
  image?: string;
  site?: string;
  url?: string;
  cached?: boolean;
  fetchedAt?: string;
  error?: string;
}

export async function fetchPreview(
  url: string,
  options?: { forceRefresh?: boolean }
): Promise<PreviewResult> {
  if (!options?.forceRefresh) {
    const cached = readCachedPreview(url);
    if (cached && (cached.title || cached.description)) {
      return {
        title: cached.title,
        description: cached.description,
        image: cached.image,
        site: cached.site,
        url: cached.url || url,
        cached: true,
        fetchedAt: cached.fetchedAt,
      };
    }
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: controller.signal,
    });
    clearTimeout(timeout);

    const html = await res.text();
    const text = html.slice(0, 200000);

    const getMeta = (prop: string) => {
      const re = new RegExp(
        `<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`,
        "i"
      );
      const m = text.match(re);
      return m ? decodeEntities(m[1]) : "";
    };

    const rawTitle =
      getMeta("og:title") || (text.match(/<title[^>]*>([^<]+)<\/title>/i) || [])[1] || url;
    const title = decodeEntities(rawTitle).trim();
    const desc = (getMeta("og:description") || getMeta("description")).slice(0, 300).trim();
    const image = getMeta("og:image");
    const site = getMeta("og:site_name");
    const fetchedAt = new Date().toISOString();

    const result: PreviewResult = {
      title,
      description: desc,
      image,
      site,
      url,
      cached: false,
      fetchedAt,
    };

    if (title || desc) {
      writeCachedPreview(url, result);
    }

    return result;
  } catch {
    return { error: "无法访问该链接" };
  }
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'");
}
