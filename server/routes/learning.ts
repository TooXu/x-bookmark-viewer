import crypto from "crypto";
import { Request, Response, Router } from "express";
import {
  executeLearn,
  getLearningDashboard,
  HistoryQueryParams,
  isLearningEnabled,
  isLearningUiEnabled,
  queryHistory,
  StoreError,
} from "../lib/knowledge-store";
import { bookmarkExistsInLoader, resolveBookmarkLookupForWeb } from "../lib/loader";

const router = Router();

function isSameOriginStrict(req: Request): boolean {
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

function sendLearningError(res: Response, err: unknown): void {
  if (err instanceof StoreError) {
    const status =
      err.code === "INVALID_INPUT" || err.code === "SIGNAL_REQUIRED"
        ? 400
        : err.code === "DISABLED" || err.code === "RECORDING_DISABLED"
          ? 403
          : err.code === "NOT_FOUND"
            ? 404
            : err.code === "VERSION_CONFLICT" ||
                err.code === "ID_CONFLICT" ||
                err.code === "IDEMPOTENCY_CONFLICT" ||
                err.code === "DUPLICATE_ENTRY" ||
                err.code === "UNDO_CONFLICT" ||
                err.code === "ALREADY_UNDONE"
              ? 409
              : 503;
    res.status(status).json(err.toPayload());
    return;
  }
  const msg = err instanceof Error ? err.message : String(err);
  res.status(503).json({ code: "STORE_UNAVAILABLE", message: msg, retryable: true });
}

// Guard all /api/learning routes: opt-in only, no-store, no cross-origin access
router.use((req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  if (!isLearningEnabled() || !isLearningUiEnabled()) {
    res.status(404).json({ code: "NOT_FOUND", message: "未启用知识演化视图", retryable: false });
    return;
  }
  if (!isSameOriginStrict(req)) {
    res.status(403).json({ code: "RECORDING_DISABLED", message: "跨站访问知识演化接口被拒绝", retryable: false });
    return;
  }
  next();
});

// GET /api/learning/overview — dashboard KPIs, active/withdrawn decisions, aliases, feedback
router.get("/overview", (req: Request, res: Response) => {
  const scope = typeof req.query.scope === "string" && req.query.scope.trim() ? req.query.scope.trim() : "global";
  try {
    const data = getLearningDashboard(scope);
    res.json({ ok: true, ...data });
  } catch (err) {
    sendLearningError(res, err);
  }
});

// POST /api/learning/history — sensitive queries/selectors stay in JSON body (never URL)
router.post("/history", (req: Request, res: Response) => {
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
  const params: HistoryQueryParams = {
    scope: typeof body.scope === "string" ? body.scope : "global",
    ...(typeof body.knowledge_id === "string" ? { knowledge_id: body.knowledge_id } : {}),
    ...(typeof body.discussion_id === "string" ? { discussion_id: body.discussion_id } : {}),
    ...(typeof body.learning_event_id === "string" ? { learning_event_id: body.learning_event_id } : {}),
    ...(typeof body.tweet_id === "string" ? { tweet_id: body.tweet_id } : {}),
    ...(typeof body.query === "string" ? { query: body.query } : {}),
    ...(typeof body.version === "number" ? { version: body.version } : {}),
    detail: body.detail === "full" ? "full" : "summary",
    ...(typeof body.limit === "number" ? { limit: body.limit } : {}),
    ...(typeof body.offset === "number" ? { offset: body.offset } : {}),
  };

  try {
    const result = queryHistory(params, bookmarkExistsInLoader);
    res.json({ ok: true, ...result });
  } catch (err) {
    sendLearningError(res, err);
  }
});

// POST /api/learning/undo — compensating undo with explicit reason
router.post("/undo", (req: Request, res: Response) => {
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
  const targetEventId = typeof body.target_event_id === "string" ? body.target_event_id.trim() : "";
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  const scope = typeof body.scope === "string" && body.scope.trim() ? body.scope.trim() : "global";
  const requestId =
    typeof body.request_id === "string" && body.request_id.trim()
      ? body.request_id.trim()
      : `web_undo_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;

  try {
    const receipt = executeLearn(
      {
        action: "undo",
        request_id: requestId,
        scope,
        target_event_id: targetEventId,
        reason,
      },
      resolveBookmarkLookupForWeb
    );
    res.json({ ok: true, receipt });
  } catch (err) {
    sendLearningError(res, err);
  }
});

export default router;
