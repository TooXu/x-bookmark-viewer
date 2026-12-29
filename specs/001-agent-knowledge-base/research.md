# Architecture Research & Decisions: `001-agent-knowledge-base`

> 记录从「X Bookmarks 浏览器」升级为「本地 Agent 个人知识库」过程中的关键架构取舍（`R1`–`R8`），避免后续迭代重复踩坑或引入过度设计。

---

## R1. 为什么在现有 `x-bookmark-viewer` 上演进，而不是引入 Monica / Karakeep 等外部系统？

- **决策**：直接在 `x-bookmark-viewer` 内演进个人知识库层与 MCP Server。
- **依据**：
  - 调研 `monicahq/monica` v6 源码后发现其定位是 Personal CRM + 家庭资产管理，其 Knowledge 子模块仅为纯文本笔记/清单（不支持双链、标签、媒体、长文抓取与语义检索），且技术栈为重型 PHP/Laravel/MariaDB/Queue/Cron，与当前 1 vCPU 无 Docker 的 VPS 格格不入。
  - Karakeep / Readeck 等通用稍后读工具均无法原生承接 X Bookmarks 增量同步、GraphQL X Articles 正文抓取与 `sortIndex` 精准收藏时间还原。
  - 现有项目已在 TypeScript 生态内完成 946+ 条推文、198 篇 X 长文与 1,585 个本地媒体的全链条采集，向知识库演进成本最低、控制权最高。
- **借鉴之处**：吸收 Monica v6 最有价值的理念——**不做重型内置聊天壳，而是把结构化个人数据通过标准 MCP Server 开放给外部 AI Agent**；但工具数严格收敛在 ≤ 10 个（避免 Monica 317 个工具带来的上下文污染）。

---

## R2. MCP 传输模式：本地 Stdio 优先 vs 远端 Streamable HTTP

- **决策**：Phase 1–3 默认采用 **本地 Stdio MCP Server**（编译产物 `dist-mcp/mcp/index.js`，直接接入 Antigravity / Codex / Claude Code）；远端 HTTP `/mcp` 留作未来移动端/网页端可选扩展。
- **依据**：
  - 线上 Web Viewer 位于 Cloudflare Access 零信任认证墙后，本地 Agent 若走公网 HTTP 需额外维护 Service Token / OAuth 刷新，且受网络往返延迟影响。
  - 核心文本数据（`bookmarks.jsonl` + `cache/` + `knowledge.db`）去除 3.4GB 媒体后仅约 **5–15 MB**，本地加载 + 检索在 **50ms 以内**，且离线可用。
  - Mac 到 VPS 已有免密 SSH，通过 `rsync -az` 增量拉取文本与缓存仅需 **1–2 秒**，在时效性与稳定性间取得最佳平衡。

---

## R3. 中英文检索方案：先零依赖 BM25，再叠加轻量本地向量 + RRF

- **决策**：
  - **Phase 1**：使用 Node.js 内置 `Intl.Segmenter("zh-CN", { granularity: "word" })` + 连续汉字二元组合并 + 中英停用词过滤，实现多字段加权 BM25（长文标题 4.0、个人笔记/标签 4.5、推文正文 3.0、引用推文 2.4、元信息/预览/OCR 1.8–2.0、长文正文 1.6），叠加覆盖率加权与精确短语加分。
  - **Phase 3**：增加可选的语义向量层，使用 **RRF（Reciprocal Rank Fusion，`1 / (k + rank)`，`k = 60`）** 融合 BM25 排名与余弦相似度排名。
- **拒绝方案**：
  - 仅用 SQLite FTS5 默认分词器：对中文分词支持差，无法切分连续中文短语。
  - 引入 Qdrant / Milvus / pgvector：千级文档切块后仅 2,500–4,000 个向量，存在 SQLite BLOB 中仅 ~15–25 MB，Node.js 内存线性扫描 Float32 余弦相似度耗时 **< 5ms**，无需维护独立数据库进程。

---

## R4. 个人知识叠加层存储：独立 SQLite (`knowledge.db`)，严禁修改 `bookmarks.jsonl`

- **决策**：新建 `~/.fieldtheory/bookmarks/knowledge.db`（WAL 模式，采用 Node.js 22+ 原生内置 `node:sqlite` 或 `better-sqlite3`），保存笔记、自定义标签、合集、阅读状态、外链归档元数据、Embedding 向量与专题 Digest。
- **关键选型（SQLite 驱动）**：
  - 本机 Node.js 为 v26（VPS 需确认 Node 版本 ≥ 22.5 才内置 `node:sqlite`；若 VPS 为 Node 20，则选用成熟的 `better-sqlite3` 或纯 JS/WASM SQLite 并在构建时核对）。实施 Phase 2 前先检查 VPS `node -v`，优先 `node:sqlite` 零原生编译依赖，否则用 `better-sqlite3`。
- **为何绝不写入 `bookmarks.jsonl`**：
  - `fieldtheory-cli sync --rebuild` 会整文件重写 `bookmarks.jsonl`；将个人沉淀与上游采集物理隔离，可保证无论上游怎么重抓、升级 CLI，用户写的每一条笔记与标签绝对安全。

---

## R5. Mac ↔ VPS 知识层同步策略：行级 LWW 合并（不整库覆盖）

- **决策**：`bookmarks.jsonl` 与 `cache/` 维持「VPS 为主 → Mac 单向拉取」；而用户可能在 **Mac 本地 Agent** 与 **VPS Web 端** 两处同时编辑的 `knowledge.db`，采用**行级增量同步（基于 `updated_at` UTC 时间戳的 Last-Write-Wins + 软删除 `deleted_at` + 覆盖前写入 `note_revisions`）**。
- **依据**：
  - 直接 `rsync knowledge.db` 会在双端都改过笔记时丢失其中一端修改，且存在 WAL 文件拷贝一致性风险。
  - 利用简单的 JSON 增量同步包（导出 `updated_at > last_sync_cursor` 的变更行，通过 SSH 交换并事务合并）代码不足 150 行，安全、幂等、可审计。

---

## R6. 外部网页正文归档策略：Readability 离线化 + SSRF 严格防护

- **决策**：新增 `scripts/prefetch-webpages.ts` 与可选 MCP 工具，使用 `@mozilla/readability` + `linkedom`（轻量 DOM，远轻于 JSDOM/Puppeteer）将非 X 外链提取为纯 Markdown 存入 `cache/webpages/<sha1>.md`（单篇截断上限 50KB）。
- **安全与礼貌边界**：
  - 复用 `/api/preview` 的私有 IP / 回环 / Link-Local SSRF 拦截逻辑（含重定向目标校验）。
  - 对 403/反爬/超时站点写入 `webpage_archives` 失败状态并设置 7 天冷却期，不死循环重试。
  - GitHub 仓库链接优先抓取 `README.md`（或保留仓库元信息），避免抓取 GitHub HTML 杂讯。

---

## R7. Embedding 提供方设计：接口可插拔，零配置可降级

- **决策**：定义统一接口 `EmbeddingProvider { model: string; dims: number; embed(texts: string[]): Promise<Float32Array[]> }`，通过环境变量选择：
  1. `X_EMBED_PROVIDER=ollama`（默认推荐本地隐私路线，如 `bge-m3` 1024 维，中英跨语言极强且零 API 费用）；
  2. `X_EMBED_PROVIDER=openai` / `gemini`（支持 OpenAI-compatible Endpoint，适合无本地 GPU/想在 1 vCPU VPS 直接建索引的场景）；
  3. `X_EMBED_PROVIDER=none`（未配置时完全回退到纯 BM25）。
- **模型变更处理**：`chunks_embeddings` 表记录 `model` 字段；切换模型时自动检测维度/模型变化并提示重建索引，不混算不同空间向量。

---

## R8. 检索质量保障与防噪音沉淀（借鉴 Compound Engineering + Dream 模式）

- **评测先行**：建立 `evals/knowledge-eval.json`（不进公开仓库或使用脱敏查询/公开高赞技术推文 ID 夹具），覆盖中文精准词、英文术语、跨语言语义、引用推文、长文内部段落 5 类场景，每次调优分词/权重/RRF 前后跑一次 Recall@5 & MRR 对比。
- **选择性蒸馏（Janitor 原则）**：不把每一条碎片推文都自动生成长总结，只针对高互动/长文/标星书签按周或按主题提炼 Digest，防止低质 AI 生成文本反过来稀释真实书签的搜索权重。
