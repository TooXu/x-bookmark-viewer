import { Request, Response, Router } from "express";
import {
  AiSummaryError,
  getAiSummaryStatusPayload,
  listAvailableGeminiModels,
  summarizeBookmarkById,
  toBookmarkAiSummaryDto,
} from "../lib/ai-summary.js";
import { deleteBookmarkAiSummary, getBookmarkAiSummary } from "../lib/knowledge-store.js";
import { bookmarkExistsInLoader, loadBookmarks } from "../lib/loader.js";

const router = Router();

function isSameOriginWrite(req: Request): boolean {
  const host = req.header("host")?.trim();
  const origin = req.header("origin")?.trim();
  const referer = req.header("referer")?.trim();
  if (origin) {
    if (!host) return false;
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  if (referer) {
    if (!host) return false;
    try {
      return new URL(referer).host === host;
    } catch {
      return false;
    }
  }
  return true;
}

function sendAiSummaryError(res: Response, err: unknown): void {
  if (err instanceof AiSummaryError) {
    res.status(err.statusCode).json({
      ok: false,
      code: err.code,
      message: err.message,
      retryable: err.retryable,
    });
    return;
  }
  const msg = err instanceof Error ? err.message : String(err);
  res.status(500).json({ ok: false, code: "UPSTREAM_ERROR", message: msg, retryable: true });
}

router.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

// GET /api/ai-summary/status — config & coverage overview (never returns API key)
router.get("/status", (_req: Request, res: Response) => {
  const total = loadBookmarks().length;
  res.json({ ok: true, ...getAiSummaryStatusPayload(total) });
});

// GET /api/ai-summary/models — inspect available Gemini models for current API key
router.get("/models", async (req: Request, res: Response) => {
  try {
    const refresh = req.query.refresh === "1" || req.query.refresh === "true";
    const models = await listAvailableGeminiModels(refresh);
    res.json({ ok: true, models });
  } catch (err) {
    sendAiSummaryError(res, err);
  }
});

// GET /api/ai-summary/bookmarks/:tweetId — read stored AI summary
router.get("/bookmarks/:tweetId", (req: Request, res: Response) => {
  const tweetId = String(req.params.tweetId || "").trim();
  if (!tweetId || !bookmarkExistsInLoader(tweetId)) {
    res.status(404).json({ ok: false, code: "NOT_FOUND", message: `书签 '${tweetId}' 不存在` });
    return;
  }
  const existing = getBookmarkAiSummary(tweetId);
  res.json({
    ok: true,
    tweetId,
    aiSummary: existing ? toBookmarkAiSummaryDto(existing) : null,
  });
});

// POST /api/ai-summary/bookmarks/:tweetId — generate or refresh AI multimodal summary
router.post("/bookmarks/:tweetId", async (req: Request, res: Response) => {
  if (!isSameOriginWrite(req)) {
    res.status(403).json({ ok: false, code: "FORBIDDEN", message: "跨站写入请求被拒绝" });
    return;
  }
  const tweetId = String(req.params.tweetId || "").trim();
  if (!tweetId || !bookmarkExistsInLoader(tweetId)) {
    res.status(404).json({ ok: false, code: "NOT_FOUND", message: `书签 '${tweetId}' 不存在` });
    return;
  }

  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
  try {
    const result = await summarizeBookmarkById(tweetId, {
      force: body.force === true,
      model: typeof body.model === "string" && body.model.trim() ? body.model.trim() : undefined,
      includeImages: typeof body.includeImages === "boolean" ? body.includeImages : undefined,
    });
    res.json({
      ok: true,
      tweetId,
      cached: result.cached,
      aiSummary: result.aiSummary,
    });
  } catch (err) {
    sendAiSummaryError(res, err);
  }
});

// DELETE /api/ai-summary/bookmarks/:tweetId — soft-delete stored AI summary
router.delete("/bookmarks/:tweetId", (req: Request, res: Response) => {
  if (!isSameOriginWrite(req)) {
    res.status(403).json({ ok: false, code: "FORBIDDEN", message: "跨站写入请求被拒绝" });
    return;
  }
  const tweetId = String(req.params.tweetId || "").trim();
  if (!tweetId || !bookmarkExistsInLoader(tweetId)) {
    res.status(404).json({ ok: false, code: "NOT_FOUND", message: `书签 '${tweetId}' 不存在` });
    return;
  }
  const result = deleteBookmarkAiSummary(tweetId);
  res.json({ ok: true, tweetId, ...result });
});

export default router;
