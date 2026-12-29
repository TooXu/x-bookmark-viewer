# Data Model: `001-agent-knowledge-base`

## 1. 存储拓扑总览

所有运行期个人数据统一存放在 `~/.fieldtheory/bookmarks/`（VPS 与 Mac 路径结构一致），按职责严格划分为 **只读上游层**、**文本富化缓存层** 与 **个人知识叠加层**：

```text
~/.fieldtheory/bookmarks/
├── [上游只读层 — fieldtheory-cli 独占维护]
│   ├── bookmarks.jsonl                 # 全量书签原始记录（含 text、quotedTweet、links、sortIndex）
│   ├── bookmarks-meta.json             # 同步元数据
│   ├── bookmarks-backfill-state.json   # 回填断点
│   ├── bookmarks.db                    # CLI 自带基础索引
│   ├── media-manifest.json             # 媒体映射表
│   └── media/                          # 本地图片/头像/mp4（~3.4GB，MCP 拉取时跳过）
│
├── [富化缓存层 — 文本类轻量缓存，VPS ↔ Mac 增量同步]
│   ├── sync-status.json                # 最近同步状态与实时阶段进度
│   └── cache/
│       ├── articles/<tweetId>.json     # X Articles 完整纯文本正文（Phase 1 已用）
│       ├── previews/<sha1(url)>.json   # 外链 OG 标题与摘要（Phase 1 已用）
│       ├── ocr/<tweetId>.json          # 图片 OCR 文本（Phase 1 已预留）
│       └── webpages/<sha1(url)>.md     # 外部网页 Readability 正文归档（Phase 3 新增）
│
└── [个人知识叠加层 — Phase 2+ 新增，独立 SQLite WAL]
    └── knowledge.db                    # 笔记、标签、合集、阅读态、外链状态、向量块、Digest
```

---

## 2. 上游核心实体映射（内存只读模型 `KnowledgeDoc`）

来自 `bookmarks.jsonl` + `cache/` 组合加载（现已在 [mcp/knowledge.ts](../../mcp/knowledge.ts) 实现，Phase 2 起抽至共享层 `server/lib/knowledge-core.ts`）：

| 字段 | 类型 | 来源 | 说明 |
| --- | --- | --- | --- |
| `id` | `string` | `bookmarks.jsonl` | Tweet ID（全局主键，与 `knowledge.db` 所有表的外键关联锚点） |
| `url` | `string` | `bookmarks.jsonl` | 原推链接（缺失时按 `authorHandle` + `id` 自动兜底拼接） |
| `text` | `string` | `bookmarks.jsonl` | 完整推文/长推正文（Note Tweet 未截断） |
| `quotedTweet` | `QuotedTweet \| null` | `bookmarks.jsonl` | 引用推文完整原文、作者与链接 |
| `articleTitle` / `articleContent` | `string` | `cache/articles/<id>.json` | X 长文标题与纯文本全文 |
| `previewText` | `string` | `cache/previews/<sha1>.json` | 外链 OG 标题/描述/站点名 |
| `webpageContent` | `string` | `cache/webpages/<sha1>.md` | Phase 3：外部网页正文 Markdown |
| `ocrText` | `string` | `cache/ocr/<id>.json` | 图片 OCR 文字 |
| `bookmarkedAt` / `postedAt` | `ISO8601 string` | `sortIndex >> 20` / `postedAt` | 精确收藏时间与原推发布时间 |
| `topics` | `string[]` | `classifyTopics()` | 自动归类的 9 大主题标签 |
| `note` / `customTags` / `collections` / `starred` / `readStatus` | 见下表 | `knowledge.db` | Phase 2：叠加的用户知识属性 |

---

## 3. 个人知识叠加层表结构（`knowledge.db` — Phase 2 & 3）

001 中参与行级同步的可变业务表采用 **UTC ISO-8601 时间戳（`updated_at`）+ 软删除（`deleted_at`）**。同库的 [002 私有表与版本记录](../002-interaction-driven-learning/data-model.md)共用迁移入口，排除在 001 同步范围之外。

### 3.1 `bookmark_annotations`（个人笔记、星标与阅读状态）

| 列名 | 类型 | 约束 / 说明 |
| --- | --- | --- |
| `tweet_id` | `TEXT` | `PRIMARY KEY`（对应 `KnowledgeDoc.id`） |
| `note_md` | `TEXT` | `NOT NULL DEFAULT ''`，Markdown 格式个人批注/总结（上限 50,000 字符） |
| `summary` | `TEXT` | `NOT NULL DEFAULT ''`，一句话核心摘要（人工或 Agent 提炼） |
| `starred` | `INTEGER` | `NOT NULL DEFAULT 0`（`0` 否 / `1` 星标精选） |
| `read_status` | `TEXT` | `NOT NULL DEFAULT 'unread'`（`unread` / `reading` / `read` / `archived`） |
| `source` | `TEXT` | `NOT NULL DEFAULT 'web'`（最后修改来源：`web` / `mcp` / `cli`） |
| `created_at` | `TEXT` | `NOT NULL`，UTC ISO8601 |
| `updated_at` | `TEXT` | `NOT NULL`，LWW 同步基准 |
| `deleted_at` | `TEXT` | `NULL`，软删除标记 |

### 3.2 `note_revisions`（笔记版本保护表，防覆盖丢内容）

| 列名 | 类型 | 约束 / 说明 |
| --- | --- | --- |
| `id` | `INTEGER` | `PRIMARY KEY AUTOINCREMENT` |
| `tweet_id` | `TEXT` | `NOT NULL`，索引 `idx_note_rev_tweet` |
| `previous_note_md` | `TEXT` | `NOT NULL`，覆盖前旧文本 |
| `reason` | `TEXT` | `NOT NULL`（`edit` / `sync_conflict` / `mcp_overwrite`） |
| `created_at` | `TEXT` | `NOT NULL` |

### 3.3 `bookmark_tags`（用户自定义标签，区别于自动 9 主题）

| 列名 | 类型 | 约束 / 说明 |
| --- | --- | --- |
| `tweet_id` | `TEXT` | `NOT NULL` |
| `tag` | `TEXT` | `NOT NULL`（规范化 trim，保留大小写，索引按 `COLLATE NOCASE` 去重） |
| `created_at` | `TEXT` | `NOT NULL` |
| `updated_at` | `TEXT` | `NOT NULL` |
| `deleted_at` | `TEXT` | `NULL`（移除标签时软删除以便同步） |
| 联合主键 | — | `PRIMARY KEY (tweet_id, tag)`；索引 `idx_tags_tag (tag)` |

### 3.4 `collections` 与 `collection_items`（专题合集 / 知识文件夹）

**`collections`**：

| 列名 | 类型 | 约束 / 说明 |
| --- | --- | --- |
| `id` | `TEXT` | `PRIMARY KEY`（稳定 slug 或 ULID，如 `agent-memory`） |
| `name` | `TEXT` | `NOT NULL`（显示名称，如 `Agent 记忆架构`） |
| `description` | `TEXT` | `NOT NULL DEFAULT ''`（合集说明） |
| `position` | `INTEGER` | `NOT NULL DEFAULT 0` |
| `created_at` / `updated_at` / `deleted_at` | `TEXT` | 同步时间戳与软删除 |

**`collection_items`**：

| 列名 | 类型 | 约束 / 说明 |
| --- | --- | --- |
| `collection_id` | `TEXT` | `NOT NULL REFERENCES collections(id)` |
| `tweet_id` | `TEXT` | `NOT NULL` |
| `position` | `INTEGER` | `NOT NULL DEFAULT 0` |
| `added_at` / `updated_at` / `deleted_at` | `TEXT` | 同步时间戳与软删除 |
| 联合主键 | — | `PRIMARY KEY (collection_id, tweet_id)` |

### 3.5 `webpage_archives`（Phase 3：外部网页归档状态追踪）

| 列名 | 类型 | 约束 / 说明 |
| --- | --- | --- |
| `url_hash` | `TEXT` | `PRIMARY KEY`（`sha1(url)`，对应 `cache/webpages/<url_hash>.md`） |
| `url` | `TEXT` | `NOT NULL` |
| `title` | `TEXT` | `NOT NULL DEFAULT ''` |
| `site_name` | `TEXT` | `NOT NULL DEFAULT ''` |
| `status` | `TEXT` | `NOT NULL`（`ok` / `failed` / `blocked`） |
| `content_chars` | `INTEGER` | `NOT NULL DEFAULT 0` |
| `error_message` | `TEXT` | `NULL` |
| `fetched_at` | `TEXT` | `NOT NULL`（失败条目 7 天冷却判断基准） |

### 3.6 `knowledge_chunks` & `chunk_embeddings`（Phase 3：增量语义向量表）

**`knowledge_chunks`**：

| 列名 | 类型 | 约束 / 说明 |
| --- | --- | --- |
| `chunk_id` | `TEXT` | `PRIMARY KEY`（`<tweet_id>:<source>:<seq>`，如 `2038957626:article:0`） |
| `tweet_id` | `TEXT` | `NOT NULL`，索引 `idx_chunks_tweet` |
| `source_kind` | `TEXT` | `NOT NULL`（`tweet` / `quoted` / `article` / `note` / `webpage`） |
| `chunk_index` | `INTEGER` | `NOT NULL DEFAULT 0` |
| `content_hash` | `TEXT` | `NOT NULL`（SHA-1，内容未变则跳过重新计算 Embedding） |
| `text_excerpt` | `TEXT` | `NOT NULL`（切片正文，~500–800 字，重叠 80 字） |
| `updated_at` | `TEXT` | `NOT NULL` |

**`chunk_embeddings`**：

| 列名 | 类型 | 约束 / 说明 |
| --- | --- | --- |
| `chunk_id` | `TEXT` | `PRIMARY KEY REFERENCES knowledge_chunks(chunk_id) ON DELETE CASCADE` |
| `model` | `TEXT` | `NOT NULL`（如 `ollama:bge-m3` / `openai:text-embedding-3-small`） |
| `dims` | `INTEGER` | `NOT NULL`（如 `1024` / `1536`） |
| `vector` | `BLOB` | `NOT NULL`（L2 归一化后的 `Float32Array` 字节流，查询时点积即余弦相似度） |
| `created_at` | `TEXT` | `NOT NULL` |

### 3.7 `knowledge_digests`（Phase 4：定期专题蒸馏综述）

| 列名 | 类型 | 约束 / 说明 |
| --- | --- | --- |
| `id` | `TEXT` | `PRIMARY KEY`（如 `digest-2026-w52-agent-memory`） |
| `title` | `TEXT` | `NOT NULL` |
| `topic` | `TEXT` | `NOT NULL DEFAULT ''` |
| `body_md` | `TEXT` | `NOT NULL`（带原推引用链接的结构化 Markdown 综述） |
| `source_tweet_ids_json` | `TEXT` | `NOT NULL`（JSON 字符串数组，追溯出处） |
| `period_from` / `period_to` | `TEXT` | `NULL`（覆盖收藏时间区间） |
| `created_at` / `updated_at` / `deleted_at` | `TEXT` | 时间戳与软删除 |

---

## 4. BM25 与 RRF 混合检索权重模型

| 字段来源 | Phase | BM25 权重 | 说明 |
| --- | --- | --- | --- |
| 个人笔记 & 自定义标签 (`note_md`, `customTags`) | Phase 2 | `4.5` | 用户主动提炼的高信噪比知识，优先级最高 |
| X 长文标题 (`articleTitle`) | Phase 1 | `4.0` | 核心主旨浓缩 |
| 推文正文 (`text`) | Phase 1 | `3.0` | 核心推文信息 |
| 引用推文 (`quotedTweet.text`) | Phase 1 | `2.4` | 被评论/转发的核心原上下文 |
| 外链预览 & OCR (`previewText`, `ocrText`) | Phase 1 | `2.0` | 补充图/链语义 |
| 作者 / 主题 / 域名 (`meta`) | Phase 1 | `1.8` | 实体定位 |
| X 长文正文 (`articleContent`) & 外链正文 (`webpageContent`) | Phase 1 / 3 | `1.6` | 长文本配合 BM25 长度归一化（`b = 0.6`），防止长文刷屏 |

**Phase 3 RRF 融合公式**（仅在向量索引可用且存在自由词查询时生效）：
$$\text{RRF}(d) = \frac{w_{\text{bm25}}}{60 + \text{rank}_{\text{bm25}}(d)} + \frac{w_{\text{vec}}}{60 + \text{rank}_{\text{vec}}(d)}$$
默认权重 $w_{\text{bm25}} = 1.0,\; w_{\text{vec}} = 1.0$（跨语言概念检索与专有名词检索兼顾）。
