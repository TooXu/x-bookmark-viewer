import { Request, Response, Router } from "express";
import { readCachedWebpage } from "../lib/enrichment";
import { checkUrlSafety } from "../lib/ssrf";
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

/**
 * Pure read-only cache lookup. Never triggers network fetches or DB writes on GET.
 */
router.get("/", (req: Request, res: Response) => {
  const url = typeof req.query.url === "string" ? req.query.url.trim() : "";

  if (!url) {
    res.status(400).json({ error: "missing url parameter" });
    return;
  }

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

  res.status(404).json({ ok: false, cached: false, error: "该外链尚未归档正文" });
});

/**
 * Explicit write endpoint to fetch and archive an external webpage on demand.
 */
router.post("/archive", async (req: Request, res: Response) => {
  if (!isSameOriginWrite(req)) {
    res.status(403).json({ ok: false, error: "跨站归档请求被拒绝" });
    return;
  }

  const body = (req.body && typeof req.body === "object" ? req.body : {}) as {
    url?: unknown;
    forceRefresh?: unknown;
  };
  const url = typeof body.url === "string" ? body.url.trim() : "";
  const forceRefresh = body.forceRefresh === true;

  if (!url) {
    res.status(400).json({ ok: false, error: "missing url in request body" });
    return;
  }

  const safety = await checkUrlSafety(url);
  if (!safety.safe) {
    const code = safety.reason === "ssrf" ? 403 : safety.reason === "invalid_url" ? 400 : 502;
    res.status(code).json({ ok: false, reason: safety.reason, error: safety.detail });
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
