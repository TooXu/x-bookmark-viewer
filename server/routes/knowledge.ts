import { Request, Response, Router } from "express";
import {
  createCollection,
  deleteCollection,
  getNoteRevisions,
  listCollections,
  ReadStatus,
  setCollectionItem,
  StoreError,
  updateBookmarkTags,
  updateCollection,
  upsertBookmarkAnnotation,
} from "../lib/knowledge-store";
import { bookmarkExistsInLoader } from "../lib/loader";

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

function sendStoreError(res: Response, err: unknown): void {
  if (err instanceof StoreError) {
    const status =
      err.code === "INVALID_INPUT"
        ? 400
        : err.code === "NOT_FOUND"
          ? 404
          : err.code === "DUPLICATE_ENTRY" || err.code === "VERSION_CONFLICT" || err.code === "ID_CONFLICT"
            ? 409
            : err.code === "DISABLED" || err.code === "RECORDING_DISABLED"
              ? 403
              : 503;
    res.status(status).json(err.toPayload());
    return;
  }
  const msg = err instanceof Error ? err.message : String(err);
  res.status(500).json({ code: "STORE_UNAVAILABLE", message: msg, retryable: true });
}

router.use((_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

// PATCH /api/knowledge/bookmarks/:tweetId — update personal note, summary, starred, readStatus
router.patch("/bookmarks/:tweetId", (req: Request, res: Response) => {
  if (!isSameOriginWrite(req)) {
    res.status(403).json({ code: "RECORDING_DISABLED", message: "跨站写入请求被拒绝" });
    return;
  }
  const tweetId = String(req.params.tweetId || "").trim();
  if (!tweetId || !bookmarkExistsInLoader(tweetId)) {
    res.status(404).json({ code: "NOT_FOUND", message: `书签 '${tweetId}' 不存在` });
    return;
  }

  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
  try {
    const updated = upsertBookmarkAnnotation(tweetId, {
      ...(typeof body.noteMd === "string" ? { noteMd: body.noteMd } : {}),
      ...(typeof body.summary === "string" ? { summary: body.summary } : {}),
      ...(typeof body.starred === "boolean" ? { starred: body.starred } : {}),
      ...(typeof body.readStatus === "string" ? { readStatus: body.readStatus as ReadStatus } : {}),
      source: "web",
    });
    res.json({ ok: true, annotation: updated });
  } catch (err) {
    sendStoreError(res, err);
  }
});

// GET /api/knowledge/bookmarks/:tweetId/revisions — read note revision history
router.get("/bookmarks/:tweetId/revisions", (req: Request, res: Response) => {
  const tweetId = String(req.params.tweetId || "").trim();
  if (!tweetId || !bookmarkExistsInLoader(tweetId)) {
    res.status(404).json({ code: "NOT_FOUND", message: `书签 '${tweetId}' 不存在` });
    return;
  }
  const limit = Math.min(50, Math.max(1, Number.parseInt(String(req.query.limit || "20"), 10) || 20));
  res.json({ ok: true, tweetId, revisions: getNoteRevisions(tweetId, limit) });
});

// POST /api/knowledge/bookmarks/:tweetId/tags — add/remove custom tags
router.post("/bookmarks/:tweetId/tags", (req: Request, res: Response) => {
  if (!isSameOriginWrite(req)) {
    res.status(403).json({ code: "RECORDING_DISABLED", message: "跨站写入请求被拒绝" });
    return;
  }
  const tweetId = String(req.params.tweetId || "").trim();
  if (!tweetId || !bookmarkExistsInLoader(tweetId)) {
    res.status(404).json({ code: "NOT_FOUND", message: `书签 '${tweetId}' 不存在` });
    return;
  }

  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
  const add = Array.isArray(body.add) ? body.add.map((s) => String(s)) : [];
  const remove = Array.isArray(body.remove) ? body.remove.map((s) => String(s)) : [];

  try {
    const customTags = updateBookmarkTags(tweetId, { add, remove });
    res.json({ ok: true, tweetId, customTags });
  } catch (err) {
    sendStoreError(res, err);
  }
});

// Collections CRUD
router.get("/collections", (_req: Request, res: Response) => {
  res.json({ ok: true, collections: listCollections() });
});

router.post("/collections", (req: Request, res: Response) => {
  if (!isSameOriginWrite(req)) {
    res.status(403).json({ code: "RECORDING_DISABLED", message: "跨站写入请求被拒绝" });
    return;
  }
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
  try {
    const created = createCollection({
      name: typeof body.name === "string" ? body.name : "",
      description: typeof body.description === "string" ? body.description : "",
    });
    res.status(201).json({ ok: true, collection: created });
  } catch (err) {
    sendStoreError(res, err);
  }
});

router.patch("/collections/:id", (req: Request, res: Response) => {
  if (!isSameOriginWrite(req)) {
    res.status(403).json({ code: "RECORDING_DISABLED", message: "跨站写入请求被拒绝" });
    return;
  }
  const id = String(req.params.id || "").trim();
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
  try {
    const updated = updateCollection(id, {
      ...(typeof body.name === "string" ? { name: body.name } : {}),
      ...(typeof body.description === "string" ? { description: body.description } : {}),
    });
    res.json({ ok: true, collection: updated });
  } catch (err) {
    sendStoreError(res, err);
  }
});

router.delete("/collections/:id", (req: Request, res: Response) => {
  if (!isSameOriginWrite(req)) {
    res.status(403).json({ code: "RECORDING_DISABLED", message: "跨站写入请求被拒绝" });
    return;
  }
  const id = String(req.params.id || "").trim();
  try {
    const result = deleteCollection(id);
    res.json({ ok: true, ...result });
  } catch (err) {
    sendStoreError(res, err);
  }
});

// Add / remove bookmark membership in a collection
router.post("/collections/:id/items", (req: Request, res: Response) => {
  if (!isSameOriginWrite(req)) {
    res.status(403).json({ code: "RECORDING_DISABLED", message: "跨站写入请求被拒绝" });
    return;
  }
  const id = String(req.params.id || "").trim();
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
  const tweetId = typeof body.tweetId === "string" ? body.tweetId.trim() : "";
  if (!tweetId || !bookmarkExistsInLoader(tweetId)) {
    res.status(404).json({ code: "NOT_FOUND", message: `书签 '${tweetId}' 不存在` });
    return;
  }
  try {
    const result = setCollectionItem(id, tweetId, true);
    res.json({ ok: true, ...result });
  } catch (err) {
    sendStoreError(res, err);
  }
});

router.delete("/collections/:id/items/:tweetId", (req: Request, res: Response) => {
  if (!isSameOriginWrite(req)) {
    res.status(403).json({ code: "RECORDING_DISABLED", message: "跨站写入请求被拒绝" });
    return;
  }
  const id = String(req.params.id || "").trim();
  const tweetId = String(req.params.tweetId || "").trim();
  try {
    const result = setCollectionItem(id, tweetId, false);
    res.json({ ok: true, ...result });
  } catch (err) {
    sendStoreError(res, err);
  }
});

export default router;
