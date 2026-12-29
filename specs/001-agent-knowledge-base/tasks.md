# Implementation Tasks: `001-agent-knowledge-base`

**Spec**: [spec.md](spec.md) | **Plan**: [plan.md](plan.md) | **Contracts**: [mcp-tools.md](contracts/mcp-tools.md) / [rest-api.md](contracts/rest-api.md)

> 状态说明：`[x]` 已完成并验证；`[ ]` 待实施。按 Phase 顺序逐项推进，每完成一项在对应验证通过后勾选。

---

## Phase 1: 本地 Agent 只读知识库 MVP（US1, US2 — P0）

**独立验收标准**：Antigravity 与 Codex 均能通过 stdio MCP 检索全部推文、引用推文与 X 长文全文，并能 1–2 秒从 VPS 拉取最新数据。

- [x] **T001** [US1] 安装 `@modelcontextprotocol/sdk` 与 `zod`，新增 `tsconfig.mcp.json` 与 `package.json` 中的 `build:mcp` / `mcp` 脚本，`.gitignore` 忽略 `dist-mcp`
- [x] **T002** [US1] 实现 `mcp/knowledge.ts`：加载 `bookmarks.jsonl`（含 `quotedTweet`）与 `cache/{articles,previews,ocr}/`，实现 `Intl.Segmenter("zh-CN")` + 连续汉字合并 + 停用词过滤的多字段加权 BM25 引擎与命中上下文片段（Snippet）提取
- [x] **T003** [US2] 实现 `mcp/sync.ts`：支持 `pull`（仅 `rsync` 轻量文本与 `cache/`，跳过 `media/`）、`remote_sync_and_pull`（触发 VPS `POST /api/sync-status/trigger` 后拉回）及 6 小时非阻塞后台保鲜
- [x] **T004** [US1][US2] 实现 `mcp/index.ts`：注册 `xbookmarks_search`、`xbookmarks_get`、`xbookmarks_browse`、`xbookmarks_overview`、`xbookmarks_sync` 5 个工具，强制重定向 `console.log` 到 `stderr`
- [x] **T005** [US1][US2] 完成 stdio MCP 协议 E2E 测试，注册到 Antigravity（`~/.gemini/config/mcp_config.json`）与 Codex（`~/.codex/config.toml`），并完成真实中文问题端到端问答验证

---

## Phase 2: 个人知识沉淀层 + Web/MCP 共享内核（US3 — P1）

**独立验收标准**：可在 Web 端与本地 Agent 两处为任意书签写 Markdown 笔记、加星标、打自定义标签、归入专题合集；笔记/标签立刻进入高权重搜索；Web 端可见 `quotedTweet` 引用原文；Mac 与 VPS 间 `knowledge.db` 行级合并零丢失。

- [x] **T006** [Infra] 确认 VPS Node.js 版本并选定 SQLite 驱动（采用 Node 内置 `node:sqlite`），在 `server/lib/knowledge-store.ts` 实现 `knowledge.db` 自动初始化（WAL 模式）与 schema 迁移版本管理（v1–v3）
- [x] **T007** [US3] 在 `server/lib/knowledge-store.ts` 升级 schema v4 并实现 `bookmark_annotations`、`note_revisions`、`bookmark_tags`、`collections`、`collection_items` 的事务 CRUD（含覆盖旧笔记前自动留痕 `note_revisions`）与只读叠加加载（远程单库共享模式下 LWW 合并脚本待需要离线双向同步时按需补充）
- [ ] **T008** [Infra] 抽离共享内核 `server/lib/knowledge-core.ts`：统一上游加载 + `knowledge.db` 叠加 + BM25 检索（目前已在 `server/lib/loader.ts` + `server/lib/search.ts` 与 `mcp/knowledge.ts` 两端双双接入个人笔记/标签权重 `4.5` 与归档外链，后续可再做代码合并去重）
- [ ] **T009** [US3] 在 `mcp/index.ts` 注册统一的 `xbookmarks_organize`（批注/星标/标签/合集写工具），并扩展 `xbookmarks_search` / `xbookmarks_browse` 筛选参数（读路径已全量接入 `note` / `starred` / `customTags` / `collections` 与 `4.5` 权重检索）
- [x] **T010** [US3] 新增 `server/routes/knowledge.ts`（实现 `contracts/rest-api.md` 中的笔记/历史版本/标签/合集接口，写操作强制同源校验），扩展 `GET /api/bookmarks` 与 `/api/bookmarks/facets` 返回 `quotedTweet`、归档外链与知识层字段
- [x] **T011** [US3] 升级前端 `src/components/BookmarkCard.tsx` 与 `src/components/BookmarkKnowledgePanel.tsx`：渲染 `quotedTweet` 引用推文卡片；在卡片操作栏与展开区增加一键星标、自定义标签编辑、所属合集选择、Markdown 笔记编辑与历史版本恢复、外链归档阅读器与 002 关联决策回链卡片
- [x] **T012** [US3] 升级前端 `src/components/FilterBar.tsx` 与 `src/hooks/useBookmarks.ts`：新增「星标 / 有笔记 / 有关联决策 / 阅读状态 / 专题合集（含新建删除） / 自定义标签」筛选入口
- [ ] **T013** [US3] 编写 `scripts/sync-knowledge-db.ts` 并在 `mcp/sync.ts` 与 `scripts/pull-from-vps.sh` 中集成 Mac ↔ VPS 行级增量双向同步；编写冲突合并单元测试（双端并发编辑同一条笔记验证 LWW + `note_revisions` 留痕）
- [ ] **T014** [Verify] 部署 Phase 2 到 VPS，验证 Web 端写笔记 → Mac Agent `xbookmarks_sync` 立即搜到；Mac Agent `xbookmarks_annotate` → 同步后 Web 端立即可见

---

## Phase 3: 外链正文归档 + 跨语言语义混合检索（US4, US5 — P2）

**独立验收标准**：非 X 外部链接正文自动归档进 `cache/webpages/` 并可被检索与读取；中文提问可稳定召回纯英文高相关书签与长文；未配置 Embedding 时零报错无缝回退纯 BM25；评测集 Recall@5 达标。

- [x] **T015** [US4] 实现 `server/lib/ssrf.ts` 与 `server/lib/webpage-archiver.ts`：复用 SSRF 私有网络拦截（含逐跳重定向校验与 DNS 故障分流，同时覆盖 `preview.ts`），使用 `@mozilla/readability` + `linkedom` 与编码自适应解码（UTF-8 / GB18030）提取干净 Markdown 写入 `cache/webpages/<sha1>.md`（单篇 ≤ 50KB UTF-8 字节），过滤视频空壳/登录墙/乱码页，GitHub 仓库优先抓取 README，失败记录写入 `webpage_archives`（7 天冷却）
- [x] **T016** [US4] 新增 `scripts/prefetch-webpages.ts`（`npm run prefetch:webpages`，在限额切片前先过滤冷却 URL 防止队列饥饿）与 `server/routes/webpage.ts`（只读 `GET /api/webpage-content` + 同源写接口 `POST /api/webpage-content/archive`），接入 `scripts/vps-sync.sh` 定时增量归档（默认每次 `--limit 15`）
- [x] **T017** [US4] 将 `cache/webpages/` 接入 MCP 全文索引（权重 `1.6`），在 `xbookmarks_get` 按独立 URL 返回 `webpages[]` 与分页偏移避免多外链来源混归；Web 端全文检索待 Phase 2 T008 抽离 `knowledge-core.ts` 后统一接入
- [x] **T018** [US5] 设计并实现 `server/lib/embeddings.ts`：定义可插拔 `EmbeddingProvider`（支持 `ollama`、`openai`、`gemini`、`none`），实现长文（最多 24 块）/推文/引用/外链滑窗分块（`knowledge_chunks`）与 `content_hash` 增量缓存、L2 归一化 Float32 向量存储（`chunk_embeddings`）及按 `dbPath + readVersion` 隔离的内存余弦检索
- [x] **T019** [US5] 新增 `scripts/build-embeddings.ts`（`npm run build:embeddings`），支持增量更新与模型切换检测；接入 BM25 + 向量 **RRF 融合排序**（`match_mode="hybrid"`，反馈乘数仅在融合后应用一次，无向量或离线自动回退 `bm25`）
- [x] **T020** [US5] 建立脱敏合成工程回归评测集 `evals/knowledge-eval.example.json`（18 题 / 14 合成书签）与脚本 `scripts/eval-retrieval.ts`（`npm run eval:retrieval`，使用确定性 `mock:bilingual-64` 离线验证 RRF、别名扩展、5% 反馈边界与硬过滤零违规；真实全量书签泛化效果待私有 B.2 评测）

---

## Phase 4: 选择性知识蒸馏（Digest / Janitor）与 Obsidian 导出（US6 — P3）

**独立验收标准**：可按周或按专题筛选高价值书签沉淀为结构化 Digest 存入知识库并参与检索；可一键将精选书签与笔记按 YAML Frontmatter 导出到 Obsidian 目录。

- [ ] **T021** [US6] 在 `server/lib/knowledge-store.ts` 补齐 `knowledge_digests` 表的 CRUD 与 LWW 同步，并将 Digest 纳入 `knowledge-core.ts` 检索范围
- [ ] **T022** [US6] 在 `mcp/index.ts` 注册 `xbookmarks_digest`（`list` / `get` / `save`），支持本地 Agent 定期执行「高价值筛选 → 专题综述 → 写回知识库」工作流（遵循 Janitor 防噪音原则）
- [ ] **T023** [US6] 编写 `scripts/export-obsidian.ts`（`npm run export:obsidian -- --out <vault_dir>`）：支持仅导出星标/含笔记/指定合集的书签，输出含 `tweet_id / author / url / bookmarked_at / topics / custom_tags` YAML Frontmatter + 推文 + 引用推文 + X 长文 + 个人笔记的规范 Markdown 文件
- [ ] **T024** [Docs] 同步更新项目 `README.md` 与 `specs/README.md`，记录完整知识库与 MCP 使用说明
