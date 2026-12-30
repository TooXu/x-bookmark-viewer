import crypto from "crypto";
import {
  ChunkUpsertItem,
  getEmbeddingStats,
  getKnowledgeDbPath,
  getReadVersion,
  getStoredChunkHashesForTweet,
  loadActiveEmbeddings,
  LoadedEmbeddingRow,
  upsertTweetChunksAndEmbeddings,
} from "./knowledge-store.js";

export type EmbedProviderKind = "none" | "ollama" | "openai" | "gemini" | "mock";

export interface EmbeddingProvider {
  provider: EmbedProviderKind;
  modelKey: string;
  dims: number;
  embed(texts: string[]): Promise<Float32Array[]>;
}

const MAX_CHUNK_CHARS = 650;
const CHUNK_OVERLAP = 80;
const MAX_ARTICLE_CHUNKS = 24;
const MAX_WEBPAGE_CHUNKS = 8;

export function l2Normalize(vec: ArrayLike<number>): Float32Array {
  const out = new Float32Array(vec.length);
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const v = Number(vec[i]) || 0;
    out[i] = v;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm > 1e-12) {
    for (let i = 0; i < out.length; i++) {
      out[i] /= norm;
    }
  }
  return out;
}

export function dotProduct(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  let s = 0;
  for (let i = 0; i < len; i++) {
    s += a[i] * b[i];
  }
  return s;
}

/**
 * Deterministic bilingual concept-hash mock provider used ONLY in isolated tests & offline evaluations
 * (`X_EMBED_PROVIDER=mock`) to verify cross-language RRF without external network dependencies.
 */
const MOCK_CONCEPT_CLUSTERS: string[][] = [
  ["越聊越笨", "上下文腐烂", "注意力稀释", "context rot", "lost in the middle", "degradation"],
  ["长对话失忆", "上下文压缩", "摘要交接", "context compaction", "handoff", "summarization"],
  ["多智能体", "多个ai协作", "编排", "multi-agent", "orchestration", "swarm", "subagent"],
  ["提示词注入", "越权指令", "防注入", "prompt injection", "untrusted input", "jailbreak"],
  ["本地优先", "离线数据库", "单文件存储", "local-first", "sqlite", "wal"],
  ["多跳推理", "知识图谱", "动态超边", "multi-hop", "graphrag", "hyperedge", "sag"],
  ["渐进式披露", "按需加载", "模块化技能", "progressive disclosure", "modular skills"],
  ["记忆防污染", "自我纠错", "反思验证", "memory governance", "self-reflection", "verification"],
];

function buildMockEmbedding(text: string, dims = 64): Float32Array {
  const lower = text.toLowerCase();
  const vec = new Float32Array(dims);

  // Concept cluster dimensions (0..15) bridge Chinese colloquial & English technical concepts
  MOCK_CONCEPT_CLUSTERS.forEach((cluster, clusterIdx) => {
    for (const phrase of cluster) {
      if (lower.includes(phrase)) {
        vec[clusterIdx * 2] += 3.0;
        vec[clusterIdx * 2 + 1] += 2.0;
      }
    }
  });

  // Character trigram / word hash dimensions (16..dims-1)
  const words = lower.split(/[\s,.;:!?()[\]{}"'“”‘’、，。！？/\\|-]+/).filter((w) => w.length >= 2);
  for (const w of words) {
    const h = crypto.createHash("md5").update(w).digest();
    const slot = 16 + (h[0] % (dims - 16));
    const sign = (h[1] & 1) === 0 ? 1 : -1;
    vec[slot] += sign * 0.6;
  }

  return l2Normalize(vec);
}

export function hasLocalEmbeddingProvider(): boolean {
  const base = process.env.X_OLLAMA_URL || "http://127.0.0.1:11434";
  return resolveEmbeddingProvider().provider === "ollama" && URL.canParse(base) &&
    ["127.0.0.1", "localhost", "[::1]"].includes(new URL(base).hostname);
}

export function resolveEmbeddingProvider(): EmbeddingProvider {
  const kindRaw = (process.env.X_EMBED_PROVIDER || "none").trim().toLowerCase();

  if (kindRaw === "mock") {
    const dims = 64;
    return {
      provider: "mock",
      modelKey: "mock:bilingual-64",
      dims,
      async embed(texts: string[]) {
        return texts.map((t) => buildMockEmbedding(t, dims));
      },
    };
  }

  if (kindRaw === "ollama") {
    const baseUrl = (process.env.X_OLLAMA_URL || "http://127.0.0.1:11434").replace(/\/+$/, "");
    const model = (process.env.X_EMBED_MODEL || "bge-m3").trim();
    const dims = Number.parseInt(process.env.X_EMBED_DIMS || "1024", 10) || 1024;
    return {
      provider: "ollama",
      modelKey: `ollama:${model}`,
      dims,
      async embed(texts: string[]) {
        const res = await fetch(`${baseUrl}/api/embed`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model, input: texts }),
          redirect: "error",
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) {
          throw new Error(`Ollama embed HTTP ${res.status}`);
        }
        const data = (await res.json()) as { embeddings?: number[][] };
        if (!Array.isArray(data.embeddings) || data.embeddings.length !== texts.length) {
          throw new Error("Ollama embed returned unexpected shape");
        }
        return data.embeddings.map((v) => l2Normalize(v));
      },
    };
  }

  if (kindRaw === "openai") {
    const baseUrl = (process.env.X_EMBED_API_BASE || "https://api.openai.com/v1").replace(/\/+$/, "");
    const apiKey = (process.env.X_EMBED_API_KEY || process.env.OPENAI_API_KEY || "").trim();
    const model = (process.env.X_EMBED_MODEL || "text-embedding-3-small").trim();
    const dims = Number.parseInt(process.env.X_EMBED_DIMS || "1536", 10) || 1536;
    if (!apiKey) {
      return {
        provider: "none",
        modelKey: "none",
        dims: 0,
        async embed() {
          return [];
        },
      };
    }
    return {
      provider: "openai",
      modelKey: `openai:${model}`,
      dims,
      async embed(texts: string[]) {
        const res = await fetch(`${baseUrl}/embeddings`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ model, input: texts }),
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) {
          throw new Error(`OpenAI-compatible embed HTTP ${res.status}`);
        }
        const data = (await res.json()) as { data?: { index: number; embedding: number[] }[] };
        if (!Array.isArray(data.data) || data.data.length !== texts.length) {
          throw new Error("OpenAI embed returned unexpected shape");
        }
        const sorted = [...data.data].sort((a, b) => a.index - b.index);
        return sorted.map((item) => l2Normalize(item.embedding));
      },
    };
  }

  if (kindRaw === "gemini") {
    const apiKey = (process.env.X_GEMINI_API_KEY || process.env.GEMINI_API_KEY || "").trim();
    const model = (process.env.X_EMBED_MODEL || "gemini-embedding-001").trim();
    const dims = Number.parseInt(process.env.X_EMBED_DIMS || "768", 10) || 768;
    if (!apiKey) {
      return {
        provider: "none",
        modelKey: "none",
        dims: 0,
        async embed() {
          return [];
        },
      };
    }
    return {
      provider: "gemini",
      modelKey: `gemini:${model}`,
      dims,
      async embed(texts: string[]) {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:batchEmbedContents`;
        const requests = texts.map((t) => ({
          model: `models/${model}`,
          content: { parts: [{ text: t }] },
          outputDimensionality: dims,
        }));
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "x-goog-api-key": apiKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ requests }),
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) {
          throw new Error(`Gemini embed HTTP ${res.status}`);
        }
        const data = (await res.json()) as { embeddings?: { values: number[] }[] };
        if (!Array.isArray(data.embeddings) || data.embeddings.length !== texts.length) {
          throw new Error("Gemini embed returned unexpected shape");
        }
        return data.embeddings.map((e) => l2Normalize(e.values));
      },
    };
  }

  return {
    provider: "none",
    modelKey: "none",
    dims: 0,
    async embed() {
      return [];
    },
  };
}

function splitSlidingChunks(text: string, maxChars: number, overlap: number, maxChunks: number): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const chars = Array.from(clean);
  if (chars.length <= maxChars) return [clean];

  const out: string[] = [];
  let start = 0;
  while (start < chars.length && out.length < maxChunks) {
    let end = Math.min(chars.length, start + maxChars);
    if (end < chars.length) {
      const windowSlice = chars.slice(start, end).join("");
      const lastBreak = Math.max(
        windowSlice.lastIndexOf("。"),
        windowSlice.lastIndexOf(". "),
        windowSlice.lastIndexOf("！"),
        windowSlice.lastIndexOf("？"),
        windowSlice.lastIndexOf("; ")
      );
      if (lastBreak > Math.floor(maxChars * 0.55)) {
        end = start + Array.from(windowSlice.slice(0, lastBreak + 1)).length;
      }
    }
    const piece = chars.slice(start, end).join("").trim();
    if (piece) out.push(piece);
    if (end >= chars.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return out;
}

export interface EmbeddableBookmarkInput {
  id: string;
  authorHandle: string;
  authorName: string;
  topics: string[];
  text: string;
  quotedText?: string;
  articleTitle?: string;
  articleContent?: string;
  webpageTitle?: string;
  webpageContent?: string;
}

export interface PreparedDocChunk {
  chunk_id: string;
  source_kind: "tweet" | "quoted" | "article" | "webpage";
  chunk_index: number;
  content_hash: string;
  text_excerpt: string;
}

export function buildBookmarkChunks(doc: EmbeddableBookmarkInput): PreparedDocChunk[] {
  const chunks: PreparedDocChunk[] = [];
  const addChunk = (sourceKind: PreparedDocChunk["source_kind"], idx: number, raw: string) => {
    const clean = raw.trim();
    if (clean.length < 8) return;
    const hash = crypto.createHash("sha1").update(clean).digest("hex");
    chunks.push({
      chunk_id: `${doc.id}:${sourceKind}:${idx}`,
      source_kind: sourceKind,
      chunk_index: idx,
      content_hash: hash,
      text_excerpt: clean,
    });
  };

  const tweetText = [
    doc.authorHandle ? `@${doc.authorHandle}` : "",
    doc.topics.length ? `[${doc.topics.join(", ")}]` : "",
    doc.text,
  ]
    .filter(Boolean)
    .join(" ");
  if (doc.text.trim()) {
    addChunk("tweet", 0, Array.from(tweetText).slice(0, 1000).join(""));
  }

  if (doc.quotedText?.trim()) {
    addChunk("quoted", 0, Array.from(doc.quotedText.trim()).slice(0, 1000).join(""));
  }

  if (doc.articleContent?.trim() || doc.articleTitle?.trim()) {
    const fullArticle = [doc.articleTitle, doc.articleContent].filter(Boolean).join("\n");
    const pieces = splitSlidingChunks(fullArticle, MAX_CHUNK_CHARS, CHUNK_OVERLAP, MAX_ARTICLE_CHUNKS);
    pieces.forEach((p, idx) => {
      const prefixed = doc.articleTitle && idx > 0 ? `${doc.articleTitle}: ${p}` : p;
      addChunk("article", idx, prefixed);
    });
  }

  if (doc.webpageContent?.trim()) {
    const fullWeb = [doc.webpageTitle, doc.webpageContent].filter(Boolean).join("\n");
    const pieces = splitSlidingChunks(fullWeb, MAX_CHUNK_CHARS, CHUNK_OVERLAP, MAX_WEBPAGE_CHUNKS);
    pieces.forEach((p, idx) => {
      const prefixed = doc.webpageTitle && idx > 0 ? `${doc.webpageTitle}: ${p}` : p;
      addChunk("webpage", idx, prefixed);
    });
  }

  return chunks;
}

export interface BuildEmbeddingsSummary {
  provider: EmbedProviderKind;
  model: string;
  dims: number;
  docsScanned: number;
  chunksTotal: number;
  chunksEmbeddedNew: number;
  chunksSkippedCached: number;
}

export async function indexBookmarksEmbeddings(
  docs: EmbeddableBookmarkInput[],
  options: { rebuild?: boolean; batchSize?: number; providerOverride?: EmbeddingProvider } = {}
): Promise<BuildEmbeddingsSummary> {
  const provider = options.providerOverride || resolveEmbeddingProvider();
  if (provider.provider === "none") {
    return {
      provider: "none",
      model: "none",
      dims: 0,
      docsScanned: 0,
      chunksTotal: 0,
      chunksEmbeddedNew: 0,
      chunksSkippedCached: 0,
    };
  }

  const batchSize = Math.min(64, Math.max(1, options.batchSize ?? 16));
  let chunksTotal = 0;
  let chunksEmbeddedNew = 0;
  let chunksSkippedCached = 0;

  let actualDims = provider.dims;

  for (const doc of docs) {
    const prepared = buildBookmarkChunks(doc);
    chunksTotal += prepared.length;
    const stored = options.rebuild
      ? new Map()
      : getStoredChunkHashesForTweet(doc.id, provider.modelKey);

    const needEmbed: PreparedDocChunk[] = [];
    for (const ch of prepared) {
      const prev = stored.get(ch.chunk_id);
      if (prev && prev.content_hash === ch.content_hash && prev.has_model_vector === 1) {
        chunksSkippedCached++;
      } else {
        needEmbed.push(ch);
      }
    }

    if (needEmbed.length === 0 && stored.size === prepared.length) {
      continue;
    }

    const vectorByChunkId = new Map<string, Float32Array>();
    for (let i = 0; i < needEmbed.length; i += batchSize) {
      const batch = needEmbed.slice(i, i + batchSize);
      const vecs = await provider.embed(batch.map((b) => b.text_excerpt));
      for (let j = 0; j < batch.length; j++) {
        const v = vecs[j];
        if (v && v.length > 0) {
          actualDims = v.length;
          vectorByChunkId.set(batch[j].chunk_id, v);
          chunksEmbeddedNew++;
        }
      }
    }

    const upsertItems: ChunkUpsertItem[] = prepared.map((ch) => ({
      ...ch,
      vector: vectorByChunkId.get(ch.chunk_id),
    }));
    upsertTweetChunksAndEmbeddings(doc.id, provider.modelKey, actualDims, upsertItems);
  }

  return {
    provider: provider.provider,
    model: provider.modelKey,
    dims: actualDims,
    docsScanned: docs.length,
    chunksTotal,
    chunksEmbeddedNew,
    chunksSkippedCached,
  };
}

let cachedVectorSnapshot: {
  dbPath: string;
  readVersion: number;
  modelKey: string;
  dims: number;
  rows: LoadedEmbeddingRow[];
  mismatchedModels: string[];
} | null = null;

function getCachedVectors(modelKey: string, dims: number) {
  const dbPath = getKnowledgeDbPath();
  const rv = getReadVersion();
  if (
    cachedVectorSnapshot &&
    cachedVectorSnapshot.dbPath === dbPath &&
    cachedVectorSnapshot.readVersion === rv &&
    cachedVectorSnapshot.modelKey === modelKey &&
    cachedVectorSnapshot.dims === dims
  ) {
    return cachedVectorSnapshot;
  }
  // If actual stored dims differ from default env dims for this model, auto-detect stored dims
  let targetDims = dims;
  const stats = getEmbeddingStats();
  const modelStat = stats.models.find((m) => m.model === modelKey);
  if (modelStat) {
    targetDims = modelStat.dims;
  }
  const loaded = loadActiveEmbeddings(modelKey, targetDims);
  cachedVectorSnapshot = {
    dbPath,
    readVersion: loaded.readVersion,
    modelKey,
    dims: targetDims,
    rows: loaded.rows,
    mismatchedModels: loaded.mismatchedModels,
  };
  return cachedVectorSnapshot;
}

export interface SemanticRankHit {
  tweetId: string;
  similarity: number;
  sourceKind: string;
}

export interface SemanticSearchResult {
  available: boolean;
  reason?: string;
  model?: string;
  mismatchedModels?: string[];
  ranked: SemanticRankHit[];
}

export async function searchSemanticRankings(
  rawQuery: string,
  options: {
    allowedTweetIds?: Set<string>;
    topK?: number;
    minSimilarity?: number;
    providerOverride?: EmbeddingProvider;
  } = {}
): Promise<SemanticSearchResult> {
  const cleanQuery = rawQuery.trim();
  if (!cleanQuery) {
    return { available: false, reason: "empty_query", ranked: [] };
  }

  const provider = options.providerOverride || resolveEmbeddingProvider();
  if (provider.provider === "none") {
    return { available: false, reason: "provider_none", ranked: [] };
  }

  const snapshot = getCachedVectors(provider.modelKey, provider.dims);
  if (snapshot.rows.length === 0) {
    return {
      available: false,
      reason: snapshot.mismatchedModels.length > 0 ? "model_mismatch" : "no_vectors",
      model: provider.modelKey,
      mismatchedModels: snapshot.mismatchedModels,
      ranked: [],
    };
  }

  try {
    const [queryVec] = await provider.embed([cleanQuery]);
    if (!queryVec || queryVec.length !== snapshot.dims) {
      return { available: false, reason: "dims_mismatch", model: provider.modelKey, ranked: [] };
    }

    const minSim = options.minSimilarity ?? 0.15;
    const bestByTweet = new Map<string, SemanticRankHit>();

    for (const row of snapshot.rows) {
      if (options.allowedTweetIds && !options.allowedTweetIds.has(row.tweet_id)) {
        continue;
      }
      const sim = dotProduct(queryVec, row.vector);
      if (sim < minSim) continue;
      const cur = bestByTweet.get(row.tweet_id);
      if (!cur || sim > cur.similarity) {
        bestByTweet.set(row.tweet_id, {
          tweetId: row.tweet_id,
          similarity: sim,
          sourceKind: row.source_kind,
        });
      }
    }

    const topK = options.topK ?? 100;
    const ranked = Array.from(bestByTweet.values())
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, topK);

    return {
      available: true,
      model: provider.modelKey,
      mismatchedModels: snapshot.mismatchedModels,
      ranked,
    };
  } catch (err) {
    console.error(
      "[x-bookmarks-embed] query embedding failed, falling back to BM25:",
      err instanceof Error ? err.message : String(err)
    );
    return { available: false, reason: "embed_error", model: provider.modelKey, ranked: [] };
  }
}
