import fs from "fs";
import os from "os";
import path from "path";

function getDataDir(): string {
  return process.env.X_DATA_DIR || path.join(os.homedir(), ".fieldtheory/bookmarks");
}

export function getMediaDir(): string {
  return path.join(getDataDir(), "media");
}

function getManifestPath(): string {
  return path.join(getDataDir(), "media-manifest.json");
}

export const MEDIA_DIR = getMediaDir();

interface ManifestEntry {
  bookmarkId?: string;
  sourceUrl?: string;
  localPath?: string;
  contentType?: string;
  status?: string;
}

interface MediaLookup {
  manifestPath: string;
  mtimeMs: number;
  byExactUrl: Map<string, string>;
  byNormalizedAvatarUrl: Map<string, string>;
  videosByBookmarkId: Map<string, string[]>;
  downloadedCount: number;
}

let cachedLookup: MediaLookup | null = null;

function normalizeAvatarUrl(url: string): string {
  return url.replace(/_(normal|bigger|mini|400x400|200x200)(\.[a-z0-9]+)$/i, "$2");
}

export function getMediaManifestMtime(): number {
  try {
    return fs.statSync(getManifestPath()).mtimeMs;
  } catch {
    return 0;
  }
}

export function loadMediaLookup(): MediaLookup {
  const manifestPath = getManifestPath();
  const mediaDir = getMediaDir();
  const mtimeMs = getMediaManifestMtime();
  if (
    cachedLookup &&
    cachedLookup.manifestPath === manifestPath &&
    cachedLookup.mtimeMs === mtimeMs
  ) {
    return cachedLookup;
  }

  const byExactUrl = new Map<string, string>();
  const byNormalizedAvatarUrl = new Map<string, string>();
  const videosByBookmarkId = new Map<string, string[]>();
  let downloadedCount = 0;

  if (mtimeMs > 0 && fs.existsSync(mediaDir)) {
    try {
      const existingFiles = new Set(fs.readdirSync(mediaDir));
      const raw = JSON.parse(fs.readFileSync(manifestPath, "utf-8")) as {
        entries?: ManifestEntry[];
      };

      for (const entry of raw.entries || []) {
        if (entry.status !== "downloaded" || !entry.localPath || !entry.sourceUrl) continue;
        const filename = path.basename(entry.localPath);
        if (!existingFiles.has(filename)) continue;

        const localUrl = `/api/media/${encodeURIComponent(filename)}`;
        downloadedCount++;

        byExactUrl.set(entry.sourceUrl, localUrl);

        if (entry.sourceUrl.includes("/profile_images/")) {
          const norm = normalizeAvatarUrl(entry.sourceUrl);
          if (!byNormalizedAvatarUrl.has(norm)) {
            byNormalizedAvatarUrl.set(norm, localUrl);
          }
        }

        if (
          entry.bookmarkId &&
          (filename.endsWith(".mp4") || entry.contentType?.startsWith("video/"))
        ) {
          const list = videosByBookmarkId.get(entry.bookmarkId) || [];
          if (!list.includes(localUrl)) {
            list.push(localUrl);
            videosByBookmarkId.set(entry.bookmarkId, list);
          }
        }
      }
    } catch (e) {
      console.warn("Could not load media-manifest.json:", (e as Error).message);
    }
  }

  cachedLookup = {
    manifestPath,
    mtimeMs,
    byExactUrl,
    byNormalizedAvatarUrl,
    videosByBookmarkId,
    downloadedCount,
  };
  return cachedLookup;
}

export function resolveLocalMediaUrl(remoteUrl: string): string {
  if (!remoteUrl) return remoteUrl;
  return loadMediaLookup().byExactUrl.get(remoteUrl) || remoteUrl;
}

export function resolveLocalAvatarUrl(remoteUrl: string): string {
  if (!remoteUrl) return remoteUrl;
  const lookup = loadMediaLookup();
  return (
    lookup.byExactUrl.get(remoteUrl) ||
    lookup.byNormalizedAvatarUrl.get(normalizeAvatarUrl(remoteUrl)) ||
    remoteUrl
  );
}

export function getLocalVideoUrls(bookmarkId: string): string[] {
  return loadMediaLookup().videosByBookmarkId.get(bookmarkId) || [];
}
