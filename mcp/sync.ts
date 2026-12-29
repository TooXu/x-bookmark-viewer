import { execFile } from "child_process";
import fs from "fs";
import path from "path";
import { promisify } from "util";
import { DATA_DIR, JSONL_PATH, getKnowledgeIndex } from "./knowledge.js";

const execFileAsync = promisify(execFile);

const VPS_HOST = process.env.X_VPS_HOST || "vps";
const VPS_DIR = process.env.X_VPS_DIR || "/home/ubuntu/.fieldtheory/bookmarks";
const PULL_MARKER = path.join(DATA_DIR, ".last-vps-pull");
const AUTO_PULL_MAX_AGE_MS =
  Number(process.env.X_AUTO_PULL_HOURS || "6") * 3600 * 1000;

let activePullPromise: Promise<SyncResult> | null = null;
let lastBackgroundPullAttempt = 0;

export interface SyncResult {
  ok: boolean;
  mode: "pull" | "remote_sync_and_pull";
  beforeCount: number;
  afterCount: number;
  delta: number;
  remoteMessage?: string;
  message: string;
}

function countLinesFast(): number {
  try {
    const raw = fs.readFileSync(JSONL_PATH, "utf-8");
    return raw.split("\n").filter((l) => l.trim().length > 0).length;
  } catch {
    return 0;
  }
}

function touchPullMarker(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(PULL_MARKER, new Date().toISOString() + "\n", "utf-8");
  } catch {
    // non-fatal
  }
}

export function getLastPullAgeMs(): number {
  try {
    const st = fs.statSync(PULL_MARKER);
    return Math.max(0, Date.now() - st.mtimeMs);
  } catch {
    try {
      const st = fs.statSync(JSONL_PATH);
      return Math.max(0, Date.now() - st.mtimeMs);
    } catch {
      return Number.POSITIVE_INFINITY;
    }
  }
}

async function rsyncLightweightFromVps(): Promise<void> {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const sshOpts = "ssh -o ConnectTimeout=8 -o BatchMode=yes";
  const remoteFiles = [
    `${VPS_HOST}:${VPS_DIR}/bookmarks.jsonl`,
    `${VPS_HOST}:${VPS_DIR}/bookmarks-meta.json`,
    `${VPS_HOST}:${VPS_DIR}/bookmarks-backfill-state.json`,
    `${VPS_HOST}:${VPS_DIR}/sync-status.json`,
  ];

  await execFileAsync(
    "rsync",
    ["-az", "-e", sshOpts, ...remoteFiles, `${DATA_DIR}/`],
    { timeout: 30_000 }
  );

  // Pull lightweight text caches (articles, previews, ocr) — skips 3.4GB media/
  try {
    await execFileAsync(
      "rsync",
      ["-az", "-e", sshOpts, `${VPS_HOST}:${VPS_DIR}/cache/`, `${DATA_DIR}/cache/`],
      { timeout: 30_000 }
    );
  } catch {
    // Cache directory may be empty or missing
  }

  touchPullMarker();
}

async function triggerRemoteVpsSyncAndWait(): Promise<string> {
  // Trigger quick sync on VPS (incremental bookmarks + media + X articles, ~15s)
  const triggerCmd = `curl -s --max-time 10 -X POST -H "Content-Type: application/json" -d '{"mode":"quick"}' http://127.0.0.1:8744/api/sync-status/trigger`;
  await execFileAsync(
    "ssh",
    ["-o", "ConnectTimeout=8", "-o", "BatchMode=yes", VPS_HOST, triggerCmd],
    { timeout: 15_000 }
  );

  // Poll remote status up to 90s until completed
  const deadline = Date.now() + 90_000;
  let lastMessage = "远端同步完成";
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2_500));
    const { stdout } = await execFileAsync(
      "ssh",
      [
        "-o",
        "ConnectTimeout=8",
        "-o",
        "BatchMode=yes",
        VPS_HOST,
        "curl -s --max-time 5 http://127.0.0.1:8744/api/sync-status",
      ],
      { timeout: 15_000 }
    );
    try {
      const st = JSON.parse(stdout) as { status?: string; message?: string };
      if (st.message) lastMessage = st.message;
      if (st.status && st.status !== "running") {
        if (st.status === "cookie_expired" || st.status === "error") {
          throw new Error(`VPS 同步返回 ${st.status}: ${st.message || "未知错误"}`);
        }
        return lastMessage;
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("VPS 同步返回")) {
        throw err;
      }
    }
  }
  return `${lastMessage} (仍在后台运行，已先拉取当前最新数据)`;
}

export async function syncFromVps(
  mode: "pull" | "remote_sync_and_pull" = "pull"
): Promise<SyncResult> {
  if (activePullPromise) return activePullPromise;

  activePullPromise = (async () => {
    const beforeCount = countLinesFast();
    let remoteMessage: string | undefined;
    try {
      if (mode === "remote_sync_and_pull") {
        remoteMessage = await triggerRemoteVpsSyncAndWait();
      }
      await rsyncLightweightFromVps();
      const idx = getKnowledgeIndex();
      const afterCount = idx.docs.length;
      const delta = afterCount - beforeCount;
      return {
        ok: true,
        mode,
        beforeCount,
        afterCount,
        delta,
        ...(remoteMessage ? { remoteMessage } : {}),
        message:
          mode === "remote_sync_and_pull"
            ? `已触发 VPS 同步并拉回本地：共 ${afterCount} 条书签 (${delta >= 0 ? `+${delta}` : delta})，已缓存 ${idx.docs.filter((d) => d.articleContent).length} 篇长文。`
            : `已从 VPS 拉取最新文本与长文缓存：共 ${afterCount} 条书签 (${delta >= 0 ? `+${delta}` : delta})，已缓存 ${idx.docs.filter((d) => d.articleContent).length} 篇长文。`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        mode,
        beforeCount,
        afterCount: countLinesFast(),
        delta: 0,
        ...(remoteMessage ? { remoteMessage } : {}),
        message: `从 VPS 同步失败: ${msg}`,
      };
    } finally {
      activePullPromise = null;
    }
  })();

  return activePullPromise;
}

export async function syncLocalServer(
  mode: "pull" | "remote_sync_and_pull" = "pull"
): Promise<SyncResult> {
  if (activePullPromise) return activePullPromise;

  activePullPromise = (async () => {
    const beforeCount = countLinesFast();
    let remoteMessage: string | undefined;
    try {
      if (mode === "remote_sync_and_pull") {
        const port = Number(process.env.PORT) || 8744;
        const base = `http://127.0.0.1:${port}`;
        const triggerRes = await fetch(`${base}/api/sync-status/trigger`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "quick" }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!triggerRes.ok && triggerRes.status !== 200 && triggerRes.status !== 202) {
          const text = await triggerRes.text().catch(() => "");
          throw new Error(`触发服务端同步失败 (HTTP ${triggerRes.status}): ${text.slice(0, 200)}`);
        }

        const deadline = Date.now() + 90_000;
        let lastMessage = "服务端同步完成";
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 2_500));
          const statusRes = await fetch(`${base}/api/sync-status`, {
            signal: AbortSignal.timeout(5_000),
          });
          if (!statusRes.ok) continue;
          const st = (await statusRes.json()) as { status?: string; message?: string };
          if (st.message) lastMessage = st.message;
          if (st.status && st.status !== "running") {
            if (st.status === "cookie_expired" || st.status === "error") {
              throw new Error(`服务端同步返回 ${st.status}: ${st.message || "未知错误"}`);
            }
            remoteMessage = lastMessage;
            break;
          }
        }
        if (!remoteMessage) {
          remoteMessage = `${lastMessage} (仍在后台运行，已先刷新当前最新索引)`;
        }
      }

      const idx = getKnowledgeIndex();
      const afterCount = idx.docs.length;
      const delta = afterCount - beforeCount;
      return {
        ok: true,
        mode,
        beforeCount,
        afterCount,
        delta,
        ...(remoteMessage ? { remoteMessage } : {}),
        message:
          mode === "remote_sync_and_pull"
            ? `已触发 VPS 立即同步并刷新索引：共 ${afterCount} 条书签 (${delta >= 0 ? `+${delta}` : delta})，已缓存 ${idx.docs.filter((d) => d.articleContent).length} 篇长文。`
            : `已刷新服务端书签索引：共 ${afterCount} 条书签，已缓存 ${idx.docs.filter((d) => d.articleContent).length} 篇长文。`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        mode,
        beforeCount,
        afterCount: countLinesFast(),
        delta: 0,
        ...(remoteMessage ? { remoteMessage } : {}),
        message: `服务端同步失败: ${msg}`,
      };
    } finally {
      activePullPromise = null;
    }
  })();

  return activePullPromise;
}

// Non-blocking background refresh when local mirror is older than AUTO_PULL_MAX_AGE_MS
export function maybeRefreshInBackground(): void {
  if (AUTO_PULL_MAX_AGE_MS <= 0) return;
  if (activePullPromise) return;
  const now = Date.now();
  if (now - lastBackgroundPullAttempt < 10 * 60 * 1000) return;
  if (getLastPullAgeMs() < AUTO_PULL_MAX_AGE_MS) return;

  lastBackgroundPullAttempt = now;
  syncFromVps("pull").catch((err) => {
    console.error("[x-bookmarks-mcp] background VPS pull failed:", (err as Error).message);
  });
}
