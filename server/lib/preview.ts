export async function fetchPreview(url: string) {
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

    const title = getMeta("og:title") || (text.match(/<title[^>]*>([^<]+)<\/title>/i) || [])[1] || url;
    const desc = (getMeta("og:description") || getMeta("description")).slice(0, 300);
    const image = getMeta("og:image");
    const site = getMeta("og:site_name");

    return { title: decodeEntities(title), description: desc, image, site, url };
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
