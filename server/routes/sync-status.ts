import fs from "fs";
import os from "os";
import path from "path";
import { Router, Request, Response } from "express";

const router = Router();

const STATUS_FILE = path.join(os.homedir(), ".fieldtheory/bookmarks/sync-status.json");
const COOKIE_FILE = path.join(os.homedir(), ".bookmark-viewer-cookies");

export interface SyncStatusPayload {
  status: "ok" | "running" | "cookie_expired" | "error" | "unknown";
  startedAt?: string;
  finishedAt?: string;
  beforeCount?: number;
  afterCount?: number;
  delta?: number;
  remoteOnly?: number | null;
  articlesCached?: number;
  mediaDownloaded?: number;
  host?: string;
  message?: string;
  cookieFileExists: boolean;
  cookieUpdatedAt: string | null;
}

function getCookieMeta(): { cookieFileExists: boolean; cookieUpdatedAt: string | null } {
  try {
    const st = fs.statSync(COOKIE_FILE);
    return { cookieFileExists: true, cookieUpdatedAt: st.mtime.toISOString() };
  } catch {
    return { cookieFileExists: false, cookieUpdatedAt: null };
  }
}

router.get("/", (_req: Request, res: Response) => {
  const cookieMeta = getCookieMeta();
  try {
    if (fs.existsSync(STATUS_FILE)) {
      const raw = JSON.parse(fs.readFileSync(STATUS_FILE, "utf-8")) as Partial<SyncStatusPayload>;
      const payload: SyncStatusPayload = {
        status: raw.status || "unknown",
        startedAt: raw.startedAt,
        finishedAt: raw.finishedAt,
        beforeCount: raw.beforeCount,
        afterCount: raw.afterCount,
        delta: raw.delta,
        remoteOnly: raw.remoteOnly,
        articlesCached: raw.articlesCached,
        mediaDownloaded: raw.mediaDownloaded,
        host: raw.host,
        message: raw.message,
        ...cookieMeta,
      };
      res.json(payload);
      return;
    }
  } catch {}

  res.json({
    status: "unknown",
    ...cookieMeta,
  } satisfies SyncStatusPayload);
});

export default router;
