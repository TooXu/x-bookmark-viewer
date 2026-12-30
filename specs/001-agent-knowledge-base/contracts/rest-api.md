# Contract: Web Viewer REST API Extensions

> 现有端点（`/api/bookmarks`, `/api/bookmarks/facets`, `/api/stats`, `/api/preview`, `/api/article-content`, `/api/media`, `/api/sync-status`, `/api/sync-status/trigger`）保持完全向后兼容。以下为 Phase 2–3 面向 Web 知识库能力的增量契约。

---

## 1. 现有端点向后兼容扩展

### `GET /api/bookmarks`
- **新增可选 Query 参数（Phase 2）**：
  - `customTag?: string` — 按自定义标签过滤
  - `collection?: string` — 按专题合集 ID 过滤
  - `starred?: "1"` — 仅返回星标精选
  - `hasNote?: "1"` — 仅返回含个人笔记的书签
  - `readStatus?: "unread" | "reading" | "read" | "archived"`
- **每条 `BookmarkItem` 新增可选返回字段**：
  - `quotedTweet?: { id?: string; url?: string; text: string; authorHandle: string; authorName: string; postedAt?: string }`
  - `note?: string` / `summary?: string` / `starred?: boolean` / `readStatus?: string`
  - `customTags?: string[]`
  - `collections?: { id: string; name: string }[]`
  - `hasArchivedWebpage?: boolean`（Phase 3）

### `GET /api/bookmarks/facets`
- 新增返回字段（Phase 2）：
  - `customTags: { tag: string; count: number }[]`
  - `collections: { id: string; name: string; description: string; count: number }[]`
  - `knowledgeCounts: { starred: number; withNote: number; unread: number }`

---

## 2. 知识沉淀写接口（Phase 2，所有 `POST`/`PATCH`/`DELETE` 强制同源校验）

### `PATCH /api/knowledge/bookmarks/:tweetId`
更新单条书签的个人笔记、摘要、星标与阅读状态。
- **Body**:
  ```json
  {
    "noteMd": "## 核心观点\n- ...",
    "summary": "一句话总结",
    "starred": true,
    "readStatus": "read"
  }
  ```
- **Response (`200`)**: 更新后的注解对象；若 `noteMd` 覆盖非空旧值，自动记录 `note_revisions`。
- **Errors**: `403`（跨站请求）、`404`（书签不存在）、`400`（超长或非法状态值）。

### `POST /api/knowledge/bookmarks/:tweetId/tags`
- **Body**: `{ "add": ["Agent记忆"], "remove": ["待整理"] }`
- **Response (`200`)**: `{ "tweetId": "...", "customTags": ["Agent记忆"] }`

### `GET /api/knowledge/collections` & `POST /api/knowledge/collections`
- `GET`: 列出全部未删除合集与包含条数。
- `POST`: 创建合集 `{ "name": "VPS 实战", "description": "..." }` → `201`。

### `POST /api/knowledge/collections/:id/items` & `DELETE /api/knowledge/collections/:id/items/:tweetId`
- 添加或软移除合集内书签成员。

### `GET /api/knowledge/export-delta?since=<ISO8601>` & `POST /api/knowledge/merge-delta`
用于 Mac ↔ VPS 之间行级 LWW 增量同步（仅限本机 `127.0.0.1` 或 SSH 隧道调用，不对外暴露无鉴权同步）：
同步只处理下列明确列出的业务表。[002 的本机数据](../../002-interaction-driven-learning/contracts/rest-api.md)及其派生字段不参与导入、导出或合并，即使它们位于同一个数据库。

- `export-delta`: 导出 `updated_at > since` 的 `bookmark_annotations`、`bookmark_tags`、`collections`、`collection_items`、`knowledge_digests` 变更集。
- `merge-delta`: 在单一 SQLite 事务内按 `updated_at` LWW 合并，冲突旧笔记自动归档到 `note_revisions`，返回 `{ applied, skipped, conflicts }`。

---

## 3. 外链正文读取（Phase 3）

### `GET /api/webpage-content?url=<encoded>&refresh=0|1`
- 优先读取 `cache/webpages/<sha1>.md`；未命中且允许在线抓取时，经 SSRF 校验后使用 Readability 提取 Markdown 并落盘缓存返回 `{ title, siteName, content, cached, fetchedAt }`。

### 共享检索补充

`GET /api/bookmarks` 增加可选 `match_mode=bm25|all|hybrid`，默认 bm25。与 MCP 共享查询语法、候选与评分。相关性排序使用 `sort=relevance`，原有日期排序与筛选保持兼容。响应的 `retrievalMode` 表示实际执行模式，含向量不可用时的 `bm25_fallback`。不启用学习轨迹、私有别名或反馈。

`GET /api/bookmarks/facets` 的 `hybridAvailable` 表示本机回环 Ollama 已配置匹配的向量索引。Web 搜索框允许切换关键词、全词与混合模式，混合检索仅使用回环模型，默认不发送查询给云端模型。不可用时显示关键词回退提示。
