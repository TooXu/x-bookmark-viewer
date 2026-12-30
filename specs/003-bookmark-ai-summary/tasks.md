# Tasks: 003-bookmark-ai-summary

- [x] **T001** [P0] 编写 `specs/003-bookmark-ai-summary/` 规范、数据模型、部署手册并更新 `specs/README.md`；补充 `.gitignore`（`.env`）与 `.env.example`。
- [x] **T002** [P0] 实现零依赖 `.env.local` 加载器 `server/lib/env-loader.ts`，保证进程环境变量优先级高于本地文件。
- [x] **T003** [P0] 在 `server/lib/knowledge-store.ts` 新增 Schema v5 迁移（`bookmark_ai_summaries` 表与索引）、CRUD（`upsertBookmarkAiSummary` / `getBookmarkAiSummary` / `deleteBookmarkAiSummary` / `getAiSummaryStats`）并接入 `loadBookmarkKnowledgeOverlay`。
- [x] **T004** [P0] 实现共享核心引擎 `server/lib/ai-summary.ts`：多模态上下文组装（推文/引用/长文/归档外链/预览/OCR + 本地安全图片与可选 `pbs.twimg.com` 回源）、Gemini API 结构化 JSON 输出、代理支持、404 模型自动降级、429 指数退避重试、内容哈希去重、并发锁与 `mock` 测试模式。
- [x] **T005** [P0] 新增 REST 路由 `server/routes/ai-summary.ts` 并挂载至 `server/index.ts`（`status` / `models` / `GET/POST/DELETE /bookmarks/:tweetId`）；同步在 `server/routes/bookmarks.ts` 支持 `hasAiSummary=1` 筛选与 `withAiSummary` 计数。
- [x] **T006** [P0] 将 AI 总结接入站内搜索（`server/lib/types.ts`、`server/lib/loader.ts`、`server/lib/search.ts`）与 MCP 检索/详情（`mcp/knowledge.ts`、`mcp/server.ts`），零新增 MCP 工具。
- [x] **T007** [P0] 新增批量回填脚本 `scripts/summarize-bookmarks.ts`（`npm run summarize:bookmarks`），在 `scripts/vps-sync.sh` 与 `scripts/sync-bookmarks.sh` 接入可选 Step 5c 自动增量总结，并提供安全参数化 `scripts/deploy-vps.sh`（`npm run deploy:vps`）。
- [x] **T008** [P0] 前端实现：`src/lib/types.ts`、`src/components/BookmarkCard.tsx`（收起态 AI 一句话总结条 + 快捷生成按钮 + 命中标签）、`src/components/BookmarkKnowledgePanel.tsx`（完整结构化 AI 总结卡片：结论/要点/关键词/价值点/模型来源/重生成/清除）与 `src/components/FilterBar.tsx` / `src/App.tsx`（「有 AI 总结」筛选芯片）。
- [x] **T009** [P0] 新增离线端到端回归测试 `scripts/test-ai-summary.mjs`（`npm run test:ai-summary`），跑通 `npm run build`、全量测试与 `bash -n scripts/*.sh`。
