import { Request, Response, Router } from "express";
import { readCachedWebpage } from "../lib/enrichment";
import { isSafeUrl } from "../lib/ssrf";
import { archiveExternalWebpage } from "../lib/webpage-archiver";

const router = Router();

function isSameOriginWrite(req: Request): boolean {
  const origin = req.header("origin")?.trim();
  const host = req.header("host")?.trim();
  if (!origin) return true;
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

router.get("/", async (req: Request, res: Response) => {
  const url = typeof req.query.url === "string" ? req.query.url.trim() : "";
  const fetchOnMiss = req.query.fetch === "1" || req.query.fetch === "true";
  const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";

  if (!url) {
    res.status(400).json({ error: "missing url parameter" });
    return;
  }

  if (!forceRefresh) {
    const cached = readCachedWebpage(url);
    if (cached) {
      res.json({
        ok: true,
        cached: true,
        url: cached.url || url,
        title: cached.title,
        siteName: cached.siteName,
        content: cached.content,
        fetchedAt: cached.fetchedAt,
      });
      return;
    }
  }

  if (!fetchOnMiss && !forceRefresh) {
    res.status(404).json({ ok: false, cached: false, error: "该外链尚未归档正文" });
    return;
  }

  if (!isSameOriginWrite(req)) {
    res.status(403).json({ ok: false, error: "跨站归档请求被拒绝" });
    return;
  }

  if (!(await isSafeUrl(url))) {
    res.status(403).json({ ok: false, error: "不允许访问该地址" });
    return;
  }

  const archived = await archiveExternalWebpage(url, { forceRefresh });
  if (!archived.ok || !archived.webpage) {
    res.status(502).json({
      ok: false,
      status: archived.status,
      skippedCooldown: archived.skippedCooldown ?? false,
      error: archived.error || "归档失败",
    });
    return;
  }

  res.json({
    ok: true,
    cached: Boolean(archived.cached),
    url: archived.webpage.url,
    title: archived.webpage.title,
    siteName: archived.webpage.siteName,
    content: archived.webpage.content,
    fetchedAt: archived.webpage.fetchedAt,
  });
});

export default router;
