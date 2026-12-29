import { spawn, ChildProcess } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { Router, Request, Response } from "express";

const router = Router();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, "../..");

const DATA_DIR = path.join(os.homedir(), ".fieldtheory/bookmarks");
const STATUS_FILE = path.join(DATA_DIR, "sync-status.json");
const JSONL_FILE = path.join(DATA_DIR, "bookmarks.jsonl");
const COOKIE_FILE = path.join(os.homedir(), ".bookmark-viewer-cookies");

const RATE_WINDOW_MS = 10 * 60 * 1000;
const MAX_TRIGGERS_PER_WINDOW = 6;
const RUNNING_GRACE_MS = 15_000;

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
  canTriggerSync: boolean;
}

interface SyncRunnerInfo {
  scriptPath: string;
  lockDirs: string[];
  hostLabel: string;
  available: boolean;
  unavailableReason?: string;
}

let activeChild: ChildProcess | null = null;
let spawnStartedAt = 0;
const triggerTimestamps: number[] = [];

function resolveSyncRunner(): SyncRunnerInfo {
  const customScript = process.env.X_SYNC_SCRIPT?.trim();
  const isLinux = process.platform === "linux";
  const scriptPath = customScript
    ? path.resolve(customScript)
    : path.join(PROJECT_ROOT, "scripts", isLinux ? "vps-sync.sh" : "sync-bookmarks.sh");
  const lockDirs = isLinux
    ? ["/tmp/x-bookmarks-vps-sync.lock"]
    : ["/tmp/x-bookmarks-sync.lock", "/tmp/x-bookmarks-vps-sync.lock"];
  const hostLabel = isLinux ? "VPS" : "Mac";

  const cliDir = process.env.X_CLI_DIR || path.join(os.homedir(), "fieldtheory-cli");
  const cliEntry = path.join(cliDir, "dist/cli.js");

  if (!fs.existsSync(scriptPath)) {
    return {
      scriptPath,
      lockDirs,
      hostLabel,
      available: false,
      unavailableReason: "未找到同步脚本",
    };
  }
  if (!fs.existsSync(cliEntry)) {
    return {
      scriptPath,
      lockDirs,
      hostLabel,
      available: false,
      unavailableReason: "未找到 fieldtheory-cli 构建产物",
    };
  }
  return { scriptPath, lockDirs, hostLabel, available: true };
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function isLockActive(lockDirs: string[]): boolean {
  for (const dir of lockDirs) {
    try {
      const pidText = fs.readFileSync(path.join(dir, "pid"), "utf-8").trim();
      const pid = Number.parseInt(pidText, 10);
      if (isPidAlive(pid)) return true;
    } catch {
      // Lock missing or unreadable
    }
  }
  return false;
}

function isSyncProcessRunning(lockDirs: string[]): boolean {
  if (
    activeChild &&
    activeChild.exitCode === null &&
    activeChild.signalCode === null &&
    !activeChild.killed
  ) {
    return true;
  }
  return isLockActive(lockDirs);
}

function countLocalBookmarks(): number {
  try {
    const raw = fs.readFileSync(JSONL_FILE, "utf-8");
    let count = 0;
    let start = 0;
    while (start < raw.length) {
      const nl = raw.indexOf("\n", start);
      const end = nl === -1 ? raw.length : nl;
      if (end > start) {
        if (raw.slice(start, end).trim().length > 0) count++;
      }
      if (nl === -1) break;
      start = nl + 1;
    }
    return count;
  } catch {
    return 0;
  }
}

function writeStatusAtomic(data: Record<string, unknown>): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${STATUS_FILE}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
    fs.renameSync(tmp, STATUS_FILE);
  } catch {
    // Non-fatal: the spawned script will also write status
  }
}

function getCookieMeta(): { cookieFileExists: boolean; cookieUpdatedAt: string | null } {
  try {
    const st = fs.statSync(COOKIE_FILE);
    return { cookieFileExists: true, cookieUpdatedAt: st.mtime.toISOString() };
  } catch {
    return { cookieFileExists: false, cookieUpdatedAt: null };
  }
}

function readSyncStatus(): SyncStatusPayload {
  const runner = resolveSyncRunner();
  const cookieMeta = getCookieMeta();
  const running = isSyncProcessRunning(runner.lockDirs);

  try {
    if (fs.existsSync(STATUS_FILE)) {
      const raw = JSON.parse(fs.readFileSync(STATUS_FILE, "utf-8")) as Partial<SyncStatusPayload>;
      let status: SyncStatusPayload["status"] = raw.status || "unknown";
      let message = raw.message;

      if (running) {
        const finishedMs = raw.finishedAt ? new Date(raw.finishedAt).getTime() : 0;
        const alreadyFinishedThisRun =
          raw.status !== "running" &&
          spawnStartedAt > 0 &&
          !Number.isNaN(finishedMs) &&
          finishedMs >= spawnStartedAt;
        if (!alreadyFinishedThisRun) {
          status = "running";
          if (!message || raw.status !== "running") message = "正在同步 X 书签…";
        }
      } else if (status === "running") {
        const startedMs = raw.startedAt ? new Date(raw.startedAt).getTime() : 0;
        const recentlySpawned = Date.now() - spawnStartedAt < RUNNING_GRACE_MS;
        const recentlyStarted = !Number.isNaN(startedMs) && Date.now() - startedMs < RUNNING_GRACE_MS;
        if (!recentlySpawned && !recentlyStarted) {
          status = "error";
          message = "上次同步意外中断，请重试";
        }
      }

      return {
        status,
        startedAt: raw.startedAt,
        finishedAt: raw.finishedAt || undefined,
        beforeCount: raw.beforeCount,
        afterCount: raw.afterCount,
        delta: raw.delta,
        remoteOnly: raw.remoteOnly,
        articlesCached: raw.articlesCached,
        mediaDownloaded: raw.mediaDownloaded,
        host: raw.host,
        message,
        ...cookieMeta,
        canTriggerSync: runner.available,
      };
    }
  } catch {
    // Fall through to default payload
  }

  return {
    status: running ? "running" : "unknown",
    host: running ? runner.hostLabel : undefined,
    message: running ? "正在同步 X 书签…" : undefined,
    ...cookieMeta,
    canTriggerSync: runner.available,
  };
}

function extractHostname(rawHost: string): string {
  const first = rawHost.split(",")[0]?.trim() || "";
  if (first.startsWith("[")) {
    const end = first.indexOf("]");
    return (end > 0 ? first.slice(1, end) : first).toLowerCase();
  }
  return first.split(":")[0].toLowerCase();
}

function isAllowedOrigin(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const originHost = new URL(origin).hostname.toLowerCase();
    const rawHost = String(req.headers["x-forwarded-host"] || req.headers.host || "");
    const reqHost = extractHostname(rawHost);
    const isLoopback = (h: string) => h === "localhost" || h === "127.0.0.1" || h === "::1";
    if (originHost && reqHost && originHost === reqHost) return true;
    if (isLoopback(originHost) && isLoopback(reqHost)) return true;
    return false;
  } catch {
    return false;
  }
}

router.get("/", (_req: Request, res: Response) => {
  res.json(readSyncStatus());
});

router.post("/trigger", (req: Request, res: Response) => {
  if (!isAllowedOrigin(req)) {
    res.status(403).json({ error: "跨站同步请求被拒绝" });
    return;
  }

  const runner = resolveSyncRunner();
  if (!runner.available) {
    res.status(503).json({
      error: runner.unavailableReason || "当前环境不支持触发同步",
    });
    return;
  }

  if (isSyncProcessRunning(runner.lockDirs)) {
    res.status(200).json({
      triggered: false,
      alreadyRunning: true,
      syncStatus: readSyncStatus(),
    });
    return;
  }

  const now = Date.now();
  while (triggerTimestamps.length > 0 && now - triggerTimestamps[0] > RATE_WINDOW_MS) {
    triggerTimestamps.shift();
  }
  if (triggerTimestamps.length >= MAX_TRIGGERS_PER_WINDOW) {
    res.status(429).json({ error: "触发过于频繁，请稍后再试" });
    return;
  }

  const body = (req.body && typeof req.body === "object" ? req.body : {}) as { mode?: unknown };
  const mode: "quick" | "full" = body.mode === "full" ? "full" : "quick";
  const args = mode === "quick" ? ["--no-verify"] : [];

  const beforeCount = countLocalBookmarks();
  const startedAt = new Date(now).toISOString();
  writeStatusAtomic({
    status: "running",
    startedAt,
    finishedAt: null,
    beforeCount,
    afterCount: beforeCount,
    delta: 0,
    remoteOnly: null,
    host: runner.hostLabel,
    message: mode === "full" ? "正在启动完整校验同步…" : "正在启动立即同步…",
  });

  const home = os.homedir();
  const pathParts = [
    path.join(home, ".local/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    process.env.PATH || "",
  ].filter(Boolean);

  try {
    const child = spawn("/bin/bash", [runner.scriptPath, ...args], {
      cwd: PROJECT_ROOT,
      env: {
        ...process.env,
        PATH: pathParts.join(":"),
      },
      detached: true,
      stdio: "ignore",
    });

    activeChild = child;
    spawnStartedAt = now;
    triggerTimestamps.push(now);

    child.on("error", (err) => {
      if (activeChild === child) activeChild = null;
      writeStatusAtomic({
        status: "error",
        startedAt,
        finishedAt: new Date().toISOString(),
        beforeCount,
        afterCount: beforeCount,
        delta: 0,
        remoteOnly: null,
        host: runner.hostLabel,
        message: `启动同步脚本失败: ${err.message}`,
      });
    });

    child.on("exit", () => {
      if (activeChild === child) activeChild = null;
    });

    child.unref();

    res.status(202).json({
      triggered: true,
      alreadyRunning: false,
      mode,
      syncStatus: readSyncStatus(),
    });
  } catch (err) {
    activeChild = null;
    const msg = err instanceof Error ? err.message : String(err);
    writeStatusAtomic({
      status: "error",
      startedAt,
      finishedAt: new Date().toISOString(),
      beforeCount,
      afterCount: beforeCount,
      delta: 0,
      remoteOnly: null,
      host: runner.hostLabel,
      message: `启动同步失败: ${msg}`,
    });
    res.status(500).json({ error: `启动同步失败: ${msg}` });
  }
});

export default router;
