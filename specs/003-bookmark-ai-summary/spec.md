# Spec 003: 收藏内容 AI 多模态总结（Bookmark AI Summary）

- **状态**: `Implemented`
- **前置规范**: [constitution.md](../constitution.md)、[001-agent-knowledge-base](../001-agent-knowledge-base/spec.md)
- **适用范围**: Web Viewer（Express + React）、本地/远端 MCP Server、批量回填与同步脚本

---

## 1. 背景与目标

收藏的 X 书签中包含大量英文长帖、X 长文（Article）、技术博客外链以及**纯截图推文**（正文寥寥数字，核心信息全在图片里）。用户浏览或通过 Agent 检索时，需要快速判断每条收藏的核心结论与价值。

本特性在不侵入上游 `bookmarks.jsonl`、不覆盖用户个人手写笔记的前提下，基于 **Google AI Studio Gemini API**（支持最新 Gemini 4 / 滚动最新多模态模型，可环境变量灵活指定）为书签生成结构化中文 AI 总结，并打通前端展示、站内检索与 MCP 召回。

---

## 2. 用户故事与功能需求（FR）

### FR-1 多模态上下文采集与结构化中文总结
- 汇总单条书签的可用语料：作者信息、推文正文、引用推文、已缓存 X 长文全文、已归档外链网页正文、外链预览摘要、已有 OCR 文本。
- 开启多模态（默认开启）时，自动读取该书签本地已缓存媒体图片（限 `MEDIA_DIR` 内安全路径，最多 4 张、单张 ≤ 4MB、校验魔数）；若本地缺失且显式允许远程回源，仅允许从 `pbs.twimg.com` 拉取（防 SSRF）。
- 调用 Gemini `generateContent`（结构化 JSON Schema 输出），产出固定中文结构：
  - `oneLiner`：一句话核心结论（≤ 120 字）
  - `keyPoints`：3～5 条具体要点
  - `keywords`：3～6 个中英文检索关键词
  - `valueNote`：一句话适用场景/收藏价值说明
- 记录实际生效模型 ID（`model`）、读取图片数量（`imageCount`）与实际输入来源标签（`inputSources`，如 `tweet/article/webpage/images(2)`），确保可追溯。

### FR-2 混合触发模式
1. **前端按需生成与刷新**：
   - 列表卡片收起态直接展示 `oneLiner` 与来源/图片角标，提供快捷「AI 总结」按钮。
   - 展开态详情工作台展示完整「AI 多模态总结」卡片（一句话结论、要点列表、关键词、价值点、模型/来源元信息），支持「生成 / 重新生成 / 清除」。
2. **增量同步可选自动总结**：
   - `scripts/vps-sync.sh` 与 `scripts/sync-bookmarks.sh` 增加可选非阻断步骤（默认仅在 `X_AUTO_SUMMARY=1` 且已配置 Key 时触发），自动总结新入库书签，失败不影响同步主流程。
3. **存量批量回填脚本**：
   - 提供 `npm run summarize:bookmarks`（`scripts/summarize-bookmarks.ts`），支持 `--limit`、`--since-hours`、`--id`、`--model`、`--force`、`--no-images`、`--delay-ms`、`--dry-run`、`--status`、`--list-models`，内置内容哈希去重、限速与 429 指数退避重试。

### FR-3 独立持久化与知识库/MCP 联动
- 总结持久化在 `~/.fieldtheory/bookmarks/knowledge.db` 的独立表 `bookmark_ai_summaries`（Schema v5），与 `bookmark_annotations`（用户手写笔记/个人摘要）完全隔离，绝不覆写用户笔记。
- 接入站内搜索（`server/lib/search.ts`）与筛选（`GET /api/bookmarks?hasAiSummary=1`、`facets.knowledgeCounts.withAiSummary`），命中时返回 `matchedFields` 包含 `aiSummary`。
- 接入 MCP 检索内核（`mcp/knowledge.ts`、`mcp/server.ts`）：不新增 MCP 工具，保持工具数精简；`xbookmarks_search` 联合检索 AI 总结并在结果中返回紧凑 `aiSummaryOneLiner`；`xbookmarks_get` 返回完整结构化 `aiSummary`。

### FR-4 模型灵活性、配额保护与安全合规
- 密钥按 `X_SUMMARY_API_KEY` → `X_GEMINI_API_KEY` → `GEMINI_API_KEY` 顺序从环境变量或本机 `.env.local`（已 gitignore）读取，严禁明文入库、严禁出现在接口响应或日志中。
- 默认优先尝试最新 Gemini 模型并支持 404 模型不可用时按 `X_SUMMARY_FALLBACK_MODELS` 自动降级（并缓存有效模型）；提供 `GET /api/ai-summary/models` 查询当前 Key 实际可用模型列表。
- 写接口（`POST/DELETE /api/ai-summary/bookmarks/:tweetId`）强制同源校验与单条并发去重锁，防止重复点击浪费配额。

---

## 3. 非功能需求与验收标准（NFR）

- **零新增重型依赖**：复用项目已有 `undici`、`node:sqlite`、`zod`。
- **可离线验证**：支持 `X_SUMMARY_PROVIDER=mock`，通过 `npm run test:ai-summary` 离线验证 Schema v5、REST 接口、检索、MCP 与批量 CLI 全部契约。
- **构建与脚本检查**：`npm run build`（前端 + 服务端 + MCP 严格 TypeScript）及 `bash -n scripts/*.sh` 全部通过。
- **公开仓库合规**：代码、Spec、部署脚本中不包含私有域名、本机绝对路径、VPS IP、Cookie 或 API Key。
