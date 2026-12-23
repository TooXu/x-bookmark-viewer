import { fetchXArticle, hasCookies } from "../server/lib/article-fetcher";
import { readCachedArticle } from "../server/lib/enrichment";
import { loadBookmarks } from "../server/lib/loader";

function parseArgs() {
  const args = process.argv.slice(2);
  let limit = Infinity;
  let delayMs = 700;
  let force = false;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--limit" && args[i + 1]) {
      limit = Math.max(1, parseInt(args[++i], 10) || 10);
    } else if (args[i] === "--delay" && args[i + 1]) {
      delayMs = Math.max(200, parseInt(args[++i], 10) || 700);
    } else if (args[i] === "--force") {
      force = true;
    }
  }
  return { limit, delayMs, force };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const { limit, delayMs, force } = parseArgs();

  if (!hasCookies()) {
    console.error("Error: No X cookies found in ~/.bookmark-viewer-cookies or /tmp/x_cookies.txt");
    process.exit(1);
  }

  const all = loadBookmarks();
  const articles = all.filter((b) => b.isArticle);
  const todo = force ? articles : articles.filter((b) => !readCachedArticle(b.id));
  const batch = todo.slice(0, limit);

  console.log(
    `Found ${articles.length} X Articles total (${articles.length - todo.length} already cached, ${todo.length} remaining). Fetching ${batch.length}...`
  );

  let ok = 0;
  let fail = 0;

  for (let i = 0; i < batch.length; i++) {
    const bm = batch[i];
    const link = bm.links.find((l) => l.includes("/i/article/")) || bm.url;
    process.stdout.write(`[${i + 1}/${batch.length}] @${bm.authorHandle} (${bm.id}) ... `);

    const res = await fetchXArticle(link, bm.id, { forceRefresh: force });
    if (res.error) {
      fail++;
      console.log(`FAIL: ${res.error}`);
      if (res.error.includes("expired") || res.error.includes("401") || res.error.includes("403")) {
        console.error("Stopping early because cookies appear expired/rejected.");
        break;
      }
    } else {
      ok++;
      const title = (res.title || "").slice(0, 50);
      const len = (res.content || "").length;
      console.log(`OK (${len} chars) "${title}"`);
    }

    if (i < batch.length - 1) {
      await sleep(delayMs);
    }
  }

  console.log(`\nDone: ${ok} fetched & cached, ${fail} failed.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
