# Data Model & Contracts: 003-bookmark-ai-summary

## 1. SQLite Schema Migration (v5: `005_bookmark_ai_summaries`)

在 `~/.fieldtheory/bookmarks/knowledge.db` 中新增独立表，不修改上游 `bookmarks.jsonl`，也不覆盖 `bookmark_annotations` 中的用户手写笔记：

```sql
CREATE TABLE IF NOT EXISTS bookmark_ai_summaries (
  tweet_id TEXT PRIMARY KEY,
  one_liner TEXT NOT NULL,
  key_points_json TEXT NOT NULL DEFAULT '[]',
  keywords_json TEXT NOT NULL DEFAULT '[]',
  value_note TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  image_count INTEGER NOT NULL DEFAULT 0,
  input_sources_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_summaries_updated
  ON bookmark_ai_summaries (updated_at DESC);
```

- 每次写入/软删除均调用 `bumpReadVersion(db)`，使 Web Viewer（`loader.ts`）与 MCP（`mcp/knowledge.ts`）内存索引自动失效重载。
- `source_hash = sha256(promptVersion + normalizedTextCorpus + imageDigests)`，用于幂等去重；`force=true` 时强制重算覆盖。

---

## 2. Shared TypeScript Structure

```ts
export interface BookmarkAiSummary {
  oneLiner: string;
  keyPoints: string[];
  keywords: string[];
  valueNote?: string;
  model: string;
  imageCount: number;
  inputSources: string[];
  updatedAt: string;
}
```

- `BookmarkSummary` / `BookmarkItem` 新增可选字段 `aiSummary?: BookmarkAiSummary`。
- `MatchField` 新增 `"aiSummary"`。
- `KnowledgeCounts` 新增 `withAiSummary: number`。

---

## 3. REST API Contract (`/api/ai-summary`)

| Method & Path | 鉴权/约束 | 说明与响应 |
| --- | --- | --- |
| `GET /api/ai-summary/status` | 只读，不返回 Key | 返回 `{ ok, configured, provider, model, fallbackModels, multimodalEnabled, totalBookmarks, totalSummarized, coverageRate }` |
| `GET /api/ai-summary/models` | 只读 | 查询当前 Key 在 Google AI Studio 可用于 `generateContent` 的 Gemini 模型列表（缓存 5 分钟） |
| `GET /api/ai-summary/bookmarks/:tweetId` | 只读 | 返回单条已持久化的 `aiSummary`（无则返回 `null`） |
| `POST /api/ai-summary/bookmarks/:tweetId` | 同源写校验 + 单条并发去重锁 | Body: `{ force?: boolean, model?: string, includeImages?: boolean }`；返回 `{ ok: true, cached: boolean, aiSummary }` |
| `DELETE /api/ai-summary/bookmarks/:tweetId` | 同源写校验 | 软删除单条 AI 总结，返回 `{ ok: true, deleted: boolean }` |

现有接口增量兼容：
- `GET /api/bookmarks?hasAiSummary=1`：筛选已有 AI 总结的书签。
- `GET /api/bookmarks/facets`：`knowledgeCounts.withAiSummary` 返回已总结数量。

---

## 4. MCP Surface Contract（零新增工具）

- `xbookmarks_search`：将 `aiSummary`（`oneLiner + keyPoints + keywords + valueNote`）纳入检索与打分；命中结果附带 `aiSummaryOneLiner`（若存在）与 `aiSummary` 命中标记。
- `xbookmarks_get`：在 JSON 响应中返回 `aiSummary` 对象，在 Markdown 响应中展示 `### AI 多模态总结` 区块（一句话结论、核心要点、关键词、参考价值、模型与输入来源）。
- `xbookmarks_overview`：统计输出新增 `aiSummariesTotal`。

---

## 5. 环境变量契约

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `GEMINI_API_KEY` / `X_GEMINI_API_KEY` / `X_SUMMARY_API_KEY` | 空 | Google AI Studio API Key（后覆盖前；本机放 `.env.local`，VPS 放 systemd drop-in） |
| `X_SUMMARY_PROVIDER` | `auto` | `auto`（有 Key 即用 `gemini`）/ `gemini` / `mock` / `none` |
| `X_SUMMARY_MODEL` | `gemini-helium` | 首选模型 ID（如 `gemini-4-neon`、`gemini-flash-latest`、`gemini-2.5-flash`） |
| `X_SUMMARY_FALLBACK_MODELS` | `gemini-flash-latest,gemini-2.5-flash` | 首选模型 404 时按序自动降级的候选模型（逗号分隔） |
| `X_SUMMARY_MULTIMODAL` | `1` | `1` 开启多模态看图，`0` 仅文本总结 |
| `X_SUMMARY_MAX_IMAGES` | `4` | 单条书签最多附带图片张数（1～6） |
| `X_SUMMARY_FETCH_REMOTE_IMAGES` | `1` | 本地缺失缓存图时是否从 `pbs.twimg.com` 安全回源下载图片 |
| `X_SUMMARY_DELAY_MS` | `4500` | 批量脚本默认请求间隔（ms），保护 Free Tier RPM 配额 |
| `X_AUTO_SUMMARY` | `0` | 设为 `1` 时同步脚本自动总结新入库书签（受 `SUMMARY_LIMIT` 上限约束，默认 10） |
