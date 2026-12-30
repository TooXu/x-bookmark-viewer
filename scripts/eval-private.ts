import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { loadLocalEnv } from "../server/lib/env-loader.js";
import { hasLocalEmbeddingProvider, resolveEmbeddingProvider } from "../server/lib/embeddings.js";
import { DATA_DIR, getKnowledgeIndex, rankKnowledge, withoutAiSummaries } from "../server/lib/knowledge-core.js";

loadLocalEnv();
const dir = path.join(DATA_DIR, "evals");
const questions = z.array(z.object({
  category: z.string().min(1),
  query: z.string().trim().min(1),
  expectedIds: z.array(z.string().min(1)).min(1),
  forbiddenIds: z.array(z.string()).default([]),
})).min(15);

async function main() {
  const provider = resolveEmbeddingProvider();
  if (!hasLocalEmbeddingProvider()) {
    throw new Error("Private evaluation requires a loopback Ollama provider");
  }
  const raw = fs.readFileSync(path.join(dir, "knowledge-eval.json"), "utf8");
  const suite = questions.parse(JSON.parse(raw));
  const full = getKnowledgeIndex();
  for (const [i, q] of suite.entries()) {
    if ([...q.expectedIds, ...q.forbiddenIds].some(id => !full.byId.has(id)) ||
        q.expectedIds.some(id => q.forbiddenIds.includes(id))) {
      throw new Error(`Unknown or contradictory reference in question ${i + 1}`);
    }
  }

  const report = {
    suiteHash: createHash("sha256").update(raw).digest("hex"),
    model: provider.modelKey,
    documents: full.docs.length,
    summaries: full.docs.filter(d => d.aiSummary).length,
    results: [] as { mode: string; ranks: (number | null)[]; violations: number }[],
  };
  console.log(`Evaluating ${suite.length} questions on ${report.documents} documents (${report.summaries} summaries)`);
  for (const index of [withoutAiSummaries(full), full]) {
    for (const matchMode of ["bm25", "hybrid"] as const) {
      const mode = matchMode + (index === full ? "+summaries" : "");
      const ranks: (number | null)[] = [];
      let violations = 0;
      for (const q of suite) {
        const r = await rankKnowledge({ index, query: q.query, matchMode, providerOverride: provider });
        if (matchMode === "hybrid" && r.retrievalMode !== "hybrid_rrf") {
          throw new Error(`No hybrid result for question ${ranks.length + 1}: ${r.retrievalMode}`);
        }
        const rank = r.hits.findIndex(h => q.expectedIds.includes(h.doc.id));
        ranks.push(rank === -1 ? null : rank + 1);
        violations += r.hits.filter(h => q.forbiddenIds.includes(h.doc.id)).length;
      }
      report.results.push({ mode, ranks, violations });
      for (const category of ["all", ...new Set(suite.map(q => q.category))]) {
        const subset = ranks.filter((_, i) => category === "all" || suite[i].category === category);
        const recall = subset.filter(n => n && n <= 5).length / subset.length;
        const mrr = subset.reduce<number>((sum, n) => sum + (n && n <= 10 ? 1 / n : 0), 0) / subset.length;
        console.log(`${mode} ${category} n=${subset.length} Recall@5=${recall.toFixed(3)} MRR@10=${mrr.toFixed(3)}`);
      }
      console.log(`Forbidden hits: ${violations}`);
      if (violations) process.exitCode = 1;
    }
  }
  const file = path.join(dir, "retrieval-report.json");
  const tmp = file + "." + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(report, null, 2), { mode: 0o600, flag: "wx" });
  fs.renameSync(tmp, file);
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : "Private evaluation failed");
  process.exitCode = 1;
});
