import {
  AiSummaryError,
  getAiSummaryStatusPayload,
  listAvailableGeminiModels,
  resolveAiSummaryConfig,
  summarizeBookmarkById,
} from "../server/lib/ai-summary.js";
import { loadLocalEnv } from "../server/lib/env-loader.js";
import { getBookmarkAiSummary } from "../server/lib/knowledge-store.js";
import { loadBookmarks } from "../server/lib/loader.js";

loadLocalEnv();

interface CliOptions {
  limit: number;
  sinceHours: number | null;
  ids: string[];
  model?: string;
  force: boolean;
  includeImages?: boolean;
  delayMs: number | null;
  dryRun: boolean;
  statusOnly: boolean;
  listModels: boolean;
  help: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    limit: 20,
    sinceHours: null,
    ids: [],
    force: false,
    delayMs: null,
    dryRun: false,
    statusOnly: false,
    listModels: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--limit" && argv[i + 1]) {
      opts.limit = Math.max(1, Number.parseInt(argv[++i], 10) || 20);
    } else if (a === "--since-hours" && argv[i + 1]) {
      const h = Number.parseFloat(argv[++i]);
      if (Number.isFinite(h) && h > 0) opts.sinceHours = h;
    } else if (a === "--id" && argv[i + 1]) {
      opts.ids.push(argv[++i].trim());
    } else if (a === "--model" && argv[i + 1]) {
      opts.model = argv[++i].trim();
    } else if (a === "--delay-ms" && argv[i + 1]) {
      const ms = Number.parseInt(argv[++i], 10);
      if (Number.isFinite(ms) && ms >= 0) opts.delayMs = ms;
    } else if (a === "--force") {
      opts.force = true;
    } else if (a === "--no-images") {
      opts.includeImages = false;
    } else if (a === "--dry-run") {
      opts.dryRun = true;
    } else if (a === "--status") {
      opts.statusOnly = true;
    } else if (a === "--list-models") {
      opts.listModels = true;
    } else if (a === "-h" || a === "--help") {
      opts.help = true;
    }
  }
  return opts;
}

function printHelp(): void {
  console.log(`Usage: npm run summarize:bookmarks -- [options]

Options:
  --limit N          Max uncached bookmarks to summarize this run (default: 20)
  --since-hours H    Only consider bookmarks bookmarked within the last H hours
  --id <tweetId>     Summarize specific tweet ID (repeatable)
  --model <id>       Override Gemini model ID (default: X_SUMMARY_MODEL)
  --force            Re-generate even if a cached summary already exists
  --no-images        Disable multimodal image attachment for this run
  --delay-ms <ms>    Delay between Gemini requests in ms (default: X_SUMMARY_DELAY_MS or 4500)
  --dry-run          Preview candidate bookmarks without calling Gemini
  --status           Print current AI summary config and coverage stats as JSON
  --list-models      List Gemini generateContent models available to your API key
  -h, --help         Show this help
`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const bookmarks = loadBookmarks();
  const cfg = resolveAiSummaryConfig();

  if (opts.statusOnly) {
    console.log(JSON.stringify(getAiSummaryStatusPayload(bookmarks.length), null, 2));
    return;
  }

  if (opts.listModels) {
    const models = await listAvailableGeminiModels(true);
    console.log(
      JSON.stringify(
        {
          provider: cfg.provider,
          preferredModel: cfg.model,
          fallbackModels: cfg.fallbackModels,
          count: models.length,
          models,
        },
        null,
        2
      )
    );
    return;
  }

  if (cfg.provider === "none") {
    console.log(
      "[summarize:bookmarks] GEMINI_API_KEY is not configured. Add GEMINI_API_KEY=... to .env.local or systemd env to enable AI summaries."
    );
    return;
  }

  // Select candidate tweet IDs (bookmarks are already sorted newest-bookmarked first)
  const candidates: { id: string; authorHandle: string; bookmarkedAt: string }[] = [];
  if (opts.ids.length > 0) {
    const byId = new Map(bookmarks.map((b) => [b.id, b]));
    for (const id of opts.ids) {
      const bm = byId.get(id);
      if (!bm) {
        console.warn(`[summarize:bookmarks] bookmark not found: ${id}`);
        continue;
      }
      candidates.push({ id: bm.id, authorHandle: bm.authorHandle, bookmarkedAt: bm.bookmarkedAt });
    }
  } else {
    const cutoffMs =
      opts.sinceHours != null ? Date.now() - opts.sinceHours * 3600 * 1000 : null;
    for (const bm of bookmarks) {
      if (candidates.length >= opts.limit) break;
      if (cutoffMs != null) {
        const bmMs = bm.bookmarkedAt ? Date.parse(bm.bookmarkedAt) : 0;
        if (!bmMs || bmMs < cutoffMs) continue;
      }
      if (!opts.force && getBookmarkAiSummary(bm.id)) {
        continue;
      }
      candidates.push({ id: bm.id, authorHandle: bm.authorHandle, bookmarkedAt: bm.bookmarkedAt });
    }
  }

  if (opts.dryRun) {
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          provider: cfg.provider,
          model: opts.model || cfg.model,
          multimodal: opts.includeImages ?? cfg.multimodalEnabled,
          candidateCount: candidates.length,
          candidates,
        },
        null,
        2
      )
    );
    return;
  }

  if (candidates.length === 0) {
    console.log("[summarize:bookmarks] All matching bookmarks already have AI summaries.");
    return;
  }

  const defaultDelay =
    cfg.provider === "mock"
      ? 0
      : Math.max(0, Number.parseInt(process.env.X_SUMMARY_DELAY_MS || "4500", 10) || 4500);
  const delayMs = opts.delayMs ?? defaultDelay;

  console.log(
    `[summarize:bookmarks] processing ${candidates.length} bookmark(s) via ${cfg.provider} (model=${opts.model || cfg.model}, multimodal=${opts.includeImages ?? cfg.multimodalEnabled}, delayMs=${delayMs})`
  );

  let generated = 0;
  let cached = 0;
  let failed = 0;
  let consecutiveRateLimits = 0;

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    try {
      const res = await summarizeBookmarkById(c.id, {
        force: opts.force,
        model: opts.model,
        includeImages: opts.includeImages,
      });
      consecutiveRateLimits = 0;
      if (res.cached) {
        cached++;
        console.log(
          `  [${i + 1}/${candidates.length}] ${c.id} (@${c.authorHandle}) -> cached (${res.aiSummary.model})`
        );
      } else {
        generated++;
        console.log(
          `  [${i + 1}/${candidates.length}] ${c.id} (@${c.authorHandle}) -> OK (${res.aiSummary.model}, images=${res.aiSummary.imageCount}): ${res.aiSummary.oneLiner.slice(0, 72)}`
        );
      }
    } catch (err) {
      failed++;
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`  [${i + 1}/${candidates.length}] ${c.id} (@${c.authorHandle}) -> ERROR: ${msg}`);
      if (err instanceof AiSummaryError && err.code === "RATE_LIMITED") {
        if (process.env.X_SUMMARY_STOP_ON_QUOTA === "1") {
          console.error("[summarize:bookmarks] Paused on first quota limit.");
          process.exitCode = 2;
          break;
        }
        consecutiveRateLimits++;
        if (consecutiveRateLimits >= 3) {
          console.error(
            "[summarize:bookmarks] Aborting batch early after 3 consecutive rate-limit errors. Try increasing --delay-ms."
          );
          break;
        }
      }
    }

    if (delayMs > 0 && i < candidates.length - 1) {
      await sleep(delayMs);
    }
  }

  console.log(
    "[summarize:bookmarks] summary:",
    JSON.stringify({ processed: generated + cached + failed, generated, cached, failed }, null, 2)
  );
}

main().catch((err) => {
  console.error("[summarize:bookmarks] fatal error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
