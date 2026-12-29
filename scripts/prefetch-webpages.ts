import fs from "fs";
import os from "os";
import path from "path";
import { readCachedWebpage } from "../server/lib/enrichment.js";
import { getWebpageArchiveStats } from "../server/lib/knowledge-store.js";
import { archiveExternalWebpage, isArchivableExternalUrl } from "../server/lib/webpage-archiver.js";

const DATA_DIR = process.env.X_DATA_DIR || path.join(os.homedir(), ".fieldtheory/bookmarks");
const JSONL_PATH = path.join(DATA_DIR, "bookmarks.jsonl");

function parseArgs(argv: string[]) {
  let limit = 15;
  let concurrency = 3;
  let force = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--limit" && argv[i + 1]) {
      limit = Math.max(1, Number.parseInt(argv[++i], 10) || 15);
    } else if (a === "--concurrency" && argv[i + 1]) {
      concurrency = Math.min(8, Math.max(1, Number.parseInt(argv[++i], 10) || 3));
    } else if (a === "--force") {
      force = true;
    }
  }
  return { limit, concurrency, force };
}

interface RawRow {
  links?: string[];
  quotedTweet?: { links?: string[] } | null;
}

async function main(): Promise<void> {
  const { limit, concurrency, force } = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(JSONL_PATH)) {
    console.log(`[prefetch:webpages] bookmarks.jsonl not found at ${JSONL_PATH}`);
    return;
  }

  const lines = fs.readFileSync(JSONL_PATH, "utf-8").split("\n").filter((l) => l.trim());
  const candidates: string[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    let row: RawRow;
    try {
      row = JSON.parse(line) as RawRow;
    } catch {
      continue;
    }
    for (const link of row.links || []) {
      if (!link || seen.has(link)) continue;
      seen.add(link);
      if (!isArchivableExternalUrl(link)) continue;
      if (!force && readCachedWebpage(link)) continue;
      candidates.push(link);
    }
  }

  const queue = candidates.slice(0, limit);
  console.log(
    `[prefetch:webpages] unarchived external links=${candidates.length}, processing batch=${queue.length} (concurrency=${concurrency}, force=${force})`
  );

  let okCount = 0;
  let failCount = 0;
  let cooldownCount = 0;
  let cursor = 0;

  const workers = Array.from({ length: Math.min(concurrency, Math.max(1, queue.length)) }, async () => {
    while (cursor < queue.length) {
      const idx = cursor++;
      const url = queue[idx];
      const res = await archiveExternalWebpage(url, { forceRefresh: force });
      if (res.ok) {
        okCount++;
        console.log(`  [OK] (${idx + 1}/${queue.length}) ${res.webpage?.title || url}`);
      } else if (res.skippedCooldown) {
        cooldownCount++;
      } else {
        failCount++;
        console.log(`  [${res.status.toUpperCase()}] (${idx + 1}/${queue.length}) ${url} — ${res.error || ""}`);
      }
    }
  });

  await Promise.all(workers);
  const stats = getWebpageArchiveStats();
  console.log(
    `[prefetch:webpages] batch done: +${okCount} archived, ${failCount} failed/blocked, ${cooldownCount} cooldown-skipped | DB totals: ok=${stats.ok}, failed=${stats.failed}, blocked=${stats.blocked}`
  );
}

main().catch((err) => {
  console.error("[prefetch:webpages] fatal error:", err);
  process.exit(1);
});
