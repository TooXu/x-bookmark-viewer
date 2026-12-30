import { getKnowledgeIndex } from "../server/lib/knowledge-core.js";
import { loadLocalEnv } from "../server/lib/env-loader.js";
import {
  EmbeddableBookmarkInput,
  indexBookmarksEmbeddings,
  resolveEmbeddingProvider,
} from "../server/lib/embeddings.js";
import { getEmbeddingStats } from "../server/lib/knowledge-store.js";

function parseArgs(argv: string[]) {
  let limit = Number.POSITIVE_INFINITY;
  let batchSize = 16;
  let rebuild = false;
  let statusOnly = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--limit" && argv[i + 1]) {
      limit = Math.max(1, Number.parseInt(argv[++i], 10) || 50);
    } else if (a === "--batch-size" && argv[i + 1]) {
      batchSize = Math.min(64, Math.max(1, Number.parseInt(argv[++i], 10) || 16));
    } else if (a === "--rebuild") {
      rebuild = true;
    } else if (a === "--status") {
      statusOnly = true;
    }
  }
  return { limit, batchSize, rebuild, statusOnly };
}

async function main(): Promise<void> {
  loadLocalEnv();
  const { limit, batchSize, rebuild, statusOnly } = parseArgs(process.argv.slice(2));
  const provider = resolveEmbeddingProvider();
  const currentStats = getEmbeddingStats();

  if (statusOnly) {
    console.log(
      JSON.stringify(
        {
          configuredProvider: provider.provider,
          configuredModel: provider.modelKey,
          ...currentStats,
        },
        null,
        2
      )
    );
    return;
  }

  if (provider.provider === "none") {
    console.log(
      "[build:embeddings] X_EMBED_PROVIDER is not configured (default 'none'). Set X_EMBED_PROVIDER=ollama|openai|gemini to build semantic vectors."
    );
    return;
  }

  const index = getKnowledgeIndex();
  const slice = Number.isFinite(limit) ? index.docs.slice(0, limit) : index.docs;
  const inputs: EmbeddableBookmarkInput[] = slice.map((d) => ({
    id: d.id,
    authorHandle: d.authorHandle,
    authorName: d.authorName,
    topics: d.topics,
    text: d.text,
    quotedText: d.quotedTweet?.text,
    articleTitle: d.articleTitle,
    articleContent: d.articleContent,
    webpageTitle: d.webpageTitle,
    webpageContent: d.webpageContent,
  }));

  console.log(
    `[build:embeddings] indexing ${inputs.length} bookmarks with ${provider.modelKey} (rebuild=${rebuild}, batchSize=${batchSize})...`
  );
  const summary = await indexBookmarksEmbeddings(inputs, { rebuild, batchSize });
  console.log("[build:embeddings] complete:", JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error("[build:embeddings] fatal error:", err);
  process.exit(1);
});
