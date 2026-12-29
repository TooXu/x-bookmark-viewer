# Contract: MCP Tools (`x-bookmarks-mcp-server`)

> Server Name: `x-bookmarks-mcp-server` | Transport: `stdio`（本地默认）  
> 工具上限原则（Constitution III）：总工具数严格控制在 **≤ 9 个高内聚工具**，避免污染 Agent 上下文窗口。
>
> 下述 Phase 2–4 工具数为 001 独立规划。[002 本地学习清单](../../002-interaction-driven-learning/contracts/mcp-tools.md)（v0.2）沿用五个基线工具并增加 `xbookmarks_learn`、`xbookmarks_history` 共 7 个；长期融合规划可将 001 的 `annotate / tag / collect` 收敛为单个 `xbookmarks_organize`，使 001 与 002 在同一实例共存且总数保持 ≤ 9 个（严守宪章 ≤ 10 上限）。

---

## 1. Phase 1 工具（已实现 — [mcp/index.ts](../../../mcp/index.ts)）

### 1.1 `xbookmarks_search`（只读）
- **Annotations**: `readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false`
- **Inputs**:
  - `query: string` — 自然语言查询或内联语法（`author:`、`domain:`、`topic:`、`type:`、`"短语"`、`-排除`）
  - `author?: string` / `topic?: string` / `type?: "all" | "article" | "image" | "video" | "link"`
  - `date_from?: YYYY-MM-DD` / `date_to?: YYYY-MM-DD` / `date_field?: "bookmarked" | "posted"`
  - `match_mode?: "bm25" | "all"`（Phase 3 扩展 `"hybrid"`，默认自适应：`hybrid` 可用时走 RRF，否则自动退回 `bm25`）
  - *(Phase 2 新增可选过滤)* `custom_tag?: string` / `collection?: string` / `starred_only?: boolean` / `has_note?: boolean`
  - `limit?: number (1..30, default 10)` / `offset?: number (default 0)`
  - `response_format?: "markdown" | "json" (default "markdown")`
- **Returns**: 紧凑命中列表（`id`, `url`, `authorHandle`, `bookmarkedDate`, `postedDate`, `score`, `matchedFields`, `snippet`, `articleSnippet?`, `quotedSnippet?`, `noteSnippet?`, `hasArticleContent`, `hasQuotedTweet`, `engagement`）与分页信息。

### 1.2 `xbookmarks_get`（只读）
- **Annotations**: `readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false`
- **Inputs**:
  - `ids: string[] (1..10)` — 书签 ID 列表
  - `include_article?: boolean (default true)`
  - *(Phase 3 新增)* `include_webpage?: boolean (default false)` — 是否附带已归档的外部网页 Markdown 正文
  - `article_offset?: number (default 0)` / `max_article_chars?: number (500..30000, default 8000)`
  - `response_format?: "markdown" | "json" (default "markdown")`
- **Returns**: 完整推文正文、引用推文原文、`articleContent`（含是否截断与 `articleTotalLength`）、*(Phase 2)* 个人笔记/自定义标签/所属合集/星标状态、*(Phase 3)* 外部网页正文、外链列表与互动数据。

### 1.3 `xbookmarks_browse`（只读）
- **Annotations**: `readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false`
- **Inputs**: `sort ("bookmarked" | "posted" | "likes" | "bookmarks")`, `author?`, `topic?`, `type?`, *(Phase 2)* `custom_tag?`, `collection?`, `starred_only?`, `has_note?`, `date_from?`, `date_to?`, `date_field?`, `limit (1..30)`, `offset`, `response_format`
- **Returns**: 按时间/热度/专题浏览的书签摘要列表。

### 1.4 `xbookmarks_overview`（只读）
- **Annotations**: `readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false`
- **Inputs**: `response_format?: "markdown" | "json"`
- **Returns**: 总书签数、X 长文缓存率、引用推文数、9 大主题分布、Top 作者、Top 外链域名、本地数据更新时间；*(Phase 2+)* 附带已写笔记数、自定义标签汇总、合集列表、向量索引覆盖率。

### 1.5 `xbookmarks_sync`（触发同步）
- **Annotations**: `readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true`
- **Inputs**:
  - `mode: "pull" | "remote_sync_and_pull"`（默认 `"pull"`）
    - `"pull"`：1–2 秒轻量从 VPS 拉取 `bookmarks.jsonl` + `cache/`（Phase 2 起同步合并 `knowledge.db` 变更行）
    - `"remote_sync_and_pull"`：先触发 VPS `POST /api/sync-status/trigger`，等待完成后再拉回本地
- **Returns**: 同步前后书签条数、增量、长文缓存数与状态消息。

---

## 2. Phase 2 工具（知识沉淀层 — 规划新增 3 个写入工具）

### 2.1 `xbookmarks_annotate`（写个人笔记 / 摘要 / 星标 / 阅读状态）
- **Annotations**: `readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false`
- **Inputs**:
  - `tweet_id: string` — 必填，必须存在于书签库中
  - `note_md?: string` — Markdown 个人笔记（配合 `note_mode` 使用）
  - `note_mode?: "replace" | "append" (default "append")` — 默认追加，防止 Agent 无意覆盖用户已有手写笔记；若 `replace` 覆盖非空旧笔记，自动写入 `note_revisions` 备份
  - `summary?: string` — 一句话核心摘要（≤ 300 字符）
  - `starred?: boolean` — 是否加星标
  - `read_status?: "unread" | "reading" | "read" | "archived"`
- **Returns**: 更新后的注解快照与操作说明；立即刷新内存检索索引。

### 2.2 `xbookmarks_tag`（管理自定义标签）
- **Annotations**: `readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false`
- **Inputs**:
  - `tweet_ids: string[] (1..20)` — 支持单条或批量打标
  - `add?: string[]` — 要新增的自定义标签
  - `remove?: string[]` — 要移除的自定义标签（软删除）
- **Returns**: 每条书签变更后的标签列表。

### 2.3 `xbookmarks_collect`（管理专题合集）
- **Annotations**: `readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false`
- **Inputs**:
  - `action: "list" | "create" | "add_items" | "remove_items"`
  - `collection_id?: string` / `name?: string` / `description?: string`
  - `tweet_ids?: string[] (1..50)`
- **Returns**: 操作后的合集元数据与成员数量。

---

## 3. Phase 3–4 可选工具（按需新增，严格控制在总数 ≤ 9）

### 3.1 `xbookmarks_digest`（Phase 4：读写专题蒸馏综述）
- **Annotations**: `readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false`
- **Inputs**:
  - `action: "list" | "get" | "save"`
  - `id?: string` / `title?: string` / `topic?: string` / `body_md?: string` / `source_tweet_ids?: string[]` / `period_from?: string` / `period_to?: string`
- **Returns**: 综述列表、综述全文或保存结果。

> **为什么不单独暴露 `xbookmarks_archive_link` 占用工具位？**  
> 外部网页归档由后台脚本 `npm run prefetch:webpages` 与 VPS 定时任务批量自动完成；如确需 Agent 按需触发单条归档，可通过 `xbookmarks_get(..., fetch_webpage_if_missing: true)` 参数承载，避免工具数量膨胀。
