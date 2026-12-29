import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, "..");

interface EvalBookmark {
  id: string;
  authorHandle: string;
  authorName: string;
  postedAt: string;
  bookmarkedAt: string;
  text: string;
  links: string[];
  quotedTweet?: {
    id: string;
    authorHandle: string;
    authorName: string;
    url: string;
    text: string;
  };
  articleTitle?: string;
  articleContent?: string;
  webpageTitle?: string;
  webpageContent?: string;
}

interface EvalQuery {
  id: string;
  split: "dev" | "holdout";
  category: string;
  intent?: string;
  query: string;
  expectedIds: string[];
  forbiddenIds?: string[];
}

interface EvalSuite {
  version: string;
  bookmarks: EvalBookmark[];
  aliases: { intent: string; term: string; expansion: string; relation: "synonym" | "related" | "remedy" }[];
  feedback: { intent: string; tweet_id: string; direction: "positive" | "negative"; reason: string }[];
  queries: EvalQuery[];
}

interface EvalMetrics {
  count: number;
  recallAt5: number;
  mrr: number;
  hardFilterViolations: number;
}

async function main(): Promise<void> {
  const fixturePath =
    process.argv[2] && !process.argv[2].startsWith("--")
      ? path.resolve(process.argv[2])
      : path.join(PROJECT_ROOT, "evals/knowledge-eval.example.json");

  const suite = JSON.parse(fs.readFileSync(fixturePath, "utf-8")) as EvalSuite;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xbm-eval-"));
  process.env.X_DATA_DIR = tmpDir;
  process.env.X_LEARNING_MODE = "1";
  process.env.X_EMBED_PROVIDER = "mock";

  try {
    // Write isolated fixture files BEFORE importing modules that bind DATA_DIR
    const jsonlLines = suite.bookmarks.map((bm) =>
      JSON.stringify({
        id: bm.id,
        url: `https://x.com/${bm.authorHandle}/status/${bm.id}`,
        text: bm.text,
        authorHandle: bm.authorHandle,
        authorName: bm.authorName,
        postedAt: bm.postedAt,
        bookmarkedAt: bm.bookmarkedAt,
        links: bm.links,
        media: [],
        engagement: { likeCount: 30, repostCount: 4, replyCount: 1, bookmarkCount: 20 },
        ...(bm.quotedTweet ? { quotedTweet: bm.quotedTweet } : {}),
      })
    );
    fs.writeFileSync(path.join(tmpDir, "bookmarks.jsonl"), jsonlLines.join("\n") + "\n", "utf-8");

    const enrichment = await import("../server/lib/enrichment.js");
    for (const bm of suite.bookmarks) {
      if (bm.articleContent || bm.articleTitle) {
        enrichment.writeCachedArticle(bm.id, {
          tweetId: bm.id,
          title: bm.articleTitle || "",
          content: bm.articleContent || "",
        });
      }
      if (bm.webpageContent && bm.links[0]) {
        enrichment.writeCachedWebpage(bm.links[0], {
          title: bm.webpageTitle || "",
          siteName: "example.org",
          content: bm.webpageContent,
        });
      }
    }

    const store = await import("../server/lib/knowledge-store.js");
    const knowledge = await import("../mcp/knowledge.js");
    const embeddings = await import("../server/lib/embeddings.js");

    // Seed aliases & feedback via executeLearn
    store.executeLearn(
      {
        action: "feedback",
        request_id: "req_eval_seed_aliases_1",
        scope: "global",
        turns: [{ kind: "confirmation", summary: "确认评测集跨语言专业术语映射" }],
        aliases: suite.aliases.slice(0, 5),
      },
      knowledge.resolveBookmarkLookup
    );
    if (suite.aliases.length > 5) {
      store.executeLearn(
        {
          action: "feedback",
          request_id: "req_eval_seed_aliases_2",
          scope: "global",
          turns: [{ kind: "confirmation", summary: "补充剩余术语映射" }],
          aliases: suite.aliases.slice(5, 10),
        },
        knowledge.resolveBookmarkLookup
      );
    }

    for (let i = 0; i < suite.feedback.length; i++) {
      const fb = suite.feedback[i];
      store.executeLearn(
        {
          action: "feedback",
          request_id: `req_eval_seed_fb_${i + 1}`,
          scope: "global",
          turns: [
            {
              kind: fb.direction === "positive" ? "confirmation" : "objection",
              summary: fb.reason,
            },
          ],
          feedback: [fb],
        },
        knowledge.resolveBookmarkLookup
      );
    }

    // Build mock embeddings index
    const idx = knowledge.getKnowledgeIndex();
    await embeddings.indexBookmarksEmbeddings(
      idx.docs.map((d) => ({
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
      }))
    );

    const evaluateMode = async (
      queries: EvalQuery[],
      opts: {
        matchMode: "bm25" | "hybrid";
        enableAliases: boolean;
        enableFeedback: boolean;
        feedbackCap: number;
      }
    ): Promise<EvalMetrics> => {
      let hitsAt5 = 0;
      let rrSum = 0;
      let violations = 0;

      for (const q of queries) {
        const pq = knowledge.parseSearchQuery(q.query);
        const aliasTerms = Array.from(
          new Set([
            ...pq.freeText.toLowerCase().split(/\s+/).filter(Boolean),
            ...knowledge.tokenizeText(pq.freeText, true),
          ])
        );
        const pers = store.resolveQueryPersonalization({
          scope: "global",
          intent: q.intent,
          freeText: pq.freeText,
          queryTerms: aliasTerms,
          enableAliases: opts.enableAliases,
          enableFeedback: opts.enableFeedback,
          feedbackCap: opts.feedbackCap,
        });

        const res = await knowledge.searchKnowledgeAsync({
          query: q.query,
          matchMode: opts.matchMode,
          limit: 10,
          aliasExpansions: opts.enableAliases ? pers.expandedPhrases : undefined,
          feedbackByTweet: opts.enableFeedback ? pers.feedbackByTweet : undefined,
        });

        const returnedIds = res.items.map((it) => it.id);
        for (const bad of q.forbiddenIds || []) {
          if (returnedIds.includes(bad)) violations++;
        }

        let bestRank = Infinity;
        for (const exp of q.expectedIds) {
          const pos = returnedIds.indexOf(exp);
          if (pos !== -1 && pos + 1 < bestRank) {
            bestRank = pos + 1;
          }
        }
        if (bestRank <= 5) hitsAt5++;
        if (Number.isFinite(bestRank)) rrSum += 1 / bestRank;
      }

      const n = Math.max(1, queries.length);
      return {
        count: queries.length,
        recallAt5: Math.round((hitsAt5 / n) * 1000) / 1000,
        mrr: Math.round((rrSum / n) * 1000) / 1000,
        hardFilterViolations: violations,
      };
    };

    const allQueries = suite.queries;
    const crossLangQueries = allQueries.filter((q) => q.category === "cross_lang");
    const holdoutQueries = allQueries.filter((q) => q.split === "holdout");

    const mBaseline = await evaluateMode(allQueries, {
      matchMode: "bm25",
      enableAliases: false,
      enableFeedback: false,
      feedbackCap: 0,
    });
    const mAliases = await evaluateMode(allQueries, {
      matchMode: "bm25",
      enableAliases: true,
      enableFeedback: false,
      feedbackCap: 0,
    });
    const mHybridNoAlias = await evaluateMode(allQueries, {
      matchMode: "hybrid",
      enableAliases: false,
      enableFeedback: false,
      feedbackCap: 0,
    });
    const mFull = await evaluateMode(allQueries, {
      matchMode: "hybrid",
      enableAliases: true,
      enableFeedback: true,
      feedbackCap: 0.05,
    });
    const mCrossLangFull = await evaluateMode(crossLangQueries, {
      matchMode: "hybrid",
      enableAliases: true,
      enableFeedback: true,
      feedbackCap: 0.05,
    });

    // V13 Cap Sweep on Holdout (0%, 5%, 10%, 20%)
    const capSweep: { cap: number; metrics: EvalMetrics }[] = [];
    for (const cap of [0, 0.05, 0.10, 0.20]) {
      const hm = await evaluateMode(holdoutQueries, {
        matchMode: "bm25",
        enableAliases: true,
        enableFeedback: cap > 0,
        feedbackCap: cap,
      });
      capSweep.push({ cap, metrics: hm });
    }

    console.log("# Offline Synthetic Retrieval Regression Report (001 T020 & 002 V13)\n");
    console.log("> Note: Uses deterministic `mock:bilingual-64` embeddings on a small sanitized fixture to validate");
    console.log("> RRF fusion, alias bridging, feedback bounds, and hard filters offline. Real-corpus generalization");
    console.log("> across all personal bookmarks requires a private real-model benchmark (Direction B.2).\n");
    console.log(`- Queries: ${allQueries.length} total (${crossLangQueries.length} cross-language, ${holdoutQueries.length} holdout)`);
    console.log(`- Corpus: ${suite.bookmarks.length} synthetic bookmarks (incl. X Article, Quoted Tweet, Archived Webpage)\n`);
    console.log("| Mode | Recall@5 | MRR | Hard-Filter Violations |");
    console.log("| --- | ---: | ---: | ---: |");
    console.log(`| 1. Pure BM25 Baseline | ${(mBaseline.recallAt5 * 100).toFixed(1)}% | ${mBaseline.mrr.toFixed(3)} | ${mBaseline.hardFilterViolations} |`);
    console.log(`| 2. BM25 + Query Aliases (002) | ${(mAliases.recallAt5 * 100).toFixed(1)}% | ${mAliases.mrr.toFixed(3)} | ${mAliases.hardFilterViolations} |`);
    console.log(`| 3. Hybrid BM25 + Vector RRF (001) | ${(mHybridNoAlias.recallAt5 * 100).toFixed(1)}% | ${mHybridNoAlias.mrr.toFixed(3)} | ${mHybridNoAlias.hardFilterViolations} |`);
    console.log(`| 4. Full Direction B (RRF + Aliases + 5% Feedback) | ${(mFull.recallAt5 * 100).toFixed(1)}% | ${mFull.mrr.toFixed(3)} | ${mFull.hardFilterViolations} |`);
    console.log(`| └─ Cross-Language Subset (${crossLangQueries.length} Qs) | ${(mCrossLangFull.recallAt5 * 100).toFixed(1)}% | ${mCrossLangFull.mrr.toFixed(3)} | ${mCrossLangFull.hardFilterViolations} |\n`);

    console.log("## V13 Holdout Feedback Cap Sweep\n");
    console.log("| Cap | Holdout Recall@5 | Holdout MRR | Violations |");
    console.log("| ---: | ---: | ---: | ---: |");
    for (const s of capSweep) {
      console.log(
        `| ${(s.cap * 100).toFixed(0)}% | ${(s.metrics.recallAt5 * 100).toFixed(1)}% | ${s.metrics.mrr.toFixed(3)} | ${s.metrics.hardFilterViolations} |`
      );
    }

    // Assert 001 & 002 V13 quality gates
    assert.equal(mFull.hardFilterViolations, 0, "Hard-filter violations must be 0");
    assert.ok(mCrossLangFull.recallAt5 >= 0.85, `Cross-language Recall@5 (${mCrossLangFull.recallAt5}) must be >= 0.85`);
    const mrrGain = (mFull.mrr - mBaseline.mrr) / Math.max(0.001, mBaseline.mrr);
    assert.ok(mrrGain >= 0.15, `Overall MRR relative improvement (${(mrrGain * 100).toFixed(1)}%) must be >= 15%`);

    const holdout0 = capSweep[0].metrics;
    let selectedCap = 0;
    for (const cand of capSweep.slice(1)) {
      const m = cand.metrics;
      const noRegress = m.recallAt5 >= holdout0.recallAt5 && m.mrr >= holdout0.mrr;
      const improved = m.recallAt5 > holdout0.recallAt5 || m.mrr > holdout0.mrr;
      if (m.hardFilterViolations === 0 && noRegress && improved) {
        selectedCap = cand.cap;
        break;
      }
    }

    console.log(`\n- V13 Minimum Effective Feedback Cap Selected: ${(selectedCap * 100).toFixed(0)}%`);
    assert.ok(selectedCap > 0, "V13 gate: expected a positive minimum effective feedback cap on holdout");
    console.log(
      `ALL QUALITY GATES PASSED: Cross-lang Recall@5=${(mCrossLangFull.recallAt5 * 100).toFixed(1)}% (>=85%), MRR gain=+${(mrrGain * 100).toFixed(1)}% (>=15%), Selected Cap=${(selectedCap * 100).toFixed(0)}%, Hard-filter violations=0.`
    );
    store.closeKnowledgeDb();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("[eval:retrieval] FAILED:", err);
  process.exit(1);
});
