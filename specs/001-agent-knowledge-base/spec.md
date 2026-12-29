# Feature Specification: Local Agent Personal Knowledge Base (`001-agent-knowledge-base`)

**Spec ID**: `001-agent-knowledge-base`  
**Status**: `In Progress`（Phase 1 已落地，Phase 2–4 规划就绪）  
**Created**: `2026-12-28`  
**Constitution**: [../constitution.md](../constitution.md)

> **后续规范**　[002 交互驱动的个人知识迭代](../002-interaction-driven-learning/spec.md) 复用本规范的 SQLite 迁移与共享检索内核。001 管理原始书签及可同步的个人批注，002 管理默认仅本机可见的讨论、决策和反馈。[任务依赖与交付边界](../002-interaction-driven-learning/plan.md)独立跟踪，不改变下方完成状态。

---

## 1. 背景与目标

用户长期在 X (Twitter) 上收藏高价值内容（当前已积累约 950+ 条书签、200 篇 X 长文、170+ 条引用推文与 140+ 条外部技术/文章链接），并通过 `x-bookmark-viewer` 在 VPS 上实现了自动增量抓取、全文缓存与 Web 浏览。

但目前它仍停留在**「被动查阅的收藏夹」**阶段，尚未成为**「能直接辅助日常思考与解决问题的个人知识库」**。本规范旨在将 `x-bookmark-viewer` 升级为一套**本地 AI Agent（Antigravity / Codex / Claude Code 等）可直接连接的个人知识库**：

1. **用积累回答问题**：当用户在本地 Agent 中提出技术、架构、工具选型或领域问题时，Agent 能主动检索全部书签、引用推文、X 长文与外链原文，结合个人历史积累给出有理有据、附带原推链接的答案。
2. **让知识持续沉淀**：用户或 Agent 在消化书签后，可以将个人批注、总结、自定义标签与专题合集写回知识库，并在 Web 端与各 Agent 间共享，形成「收藏 → 检索问答 → 批注沉淀 → 下次复用」的复利闭环。
3. **多端极简协同**：VPS 负责 7×24 自动抓取与 Web 浏览，本地 Mac 通过轻量增量同步保持文本与知识库毫秒级可用，无需跨越公网鉴权墙，也无需引入重型数据库集群。

### 非目标（Out of Scope）

- 不做多用户协作、社交分享或公开社区。
- 不引入独立向量数据库服务（Qdrant/Milvus/Weaviate）或重型 ORM/微服务拆分。
- 不在 Web 端内嵌独立聊天机器人壳子（智能推理交给用户正在使用的本地 Agent，遵循 Monica v6 的克制原则）。
- 不同步/上传任何个人书签数据或知识库内容到公开 Git 仓库。

---

## 2. 用户故事与优先级（User Scenarios）

### US1 [P0 — 已完成]：本地 Agent 毫秒级检索并引用我的书签与 X 长文回答问题

**场景**：用户在 Antigravity 或 Codex 中提问*“结合我之前收藏的内容，总结 Agent 记忆和上下文管理的最佳实践”*。

**验收条件**：
1. **Given** 用户提出自然语言问题（中英混排或纯中文），**When** Agent 调用 `xbookmarks_search`，**Then** 引擎对问题进行中英文分词与停用词过滤，在推文正文、引用推文（`quotedTweet`）、X 长文标题/正文、外链预览、OCR 文字上执行加权 BM25 软匹配（不因单个词未命中而返回空结果），并在 `<100ms` 内返回 Top-K 紧凑结果及围绕命中词提取的上下文片段。
2. **Given** 搜索结果中包含多篇 X 长文，**When** Agent 对最相关的 2–5 条 ID 调用 `xbookmarks_get`，**Then** 返回完整未截断的推文正文、引用推文原文、完整 X 长文正文（超长支持 `article_offset` 分段续读）以及原始 URL，Agent 最终回答附带作者 `@handle` 与原推链接。
3. **Given** 用户想盘点近期收藏或某主题高赞内容，**When** Agent 调用 `xbookmarks_browse` 或 `xbookmarks_overview`，**Then** 返回按收藏时间/发布时间/点赞/收藏数排序的列表，或全库 9 大主题分布与 Top 作者概览。

### US2 [P0 — 已完成]：本地知识库与云端 VPS 自动保鲜

**场景**：用户在手机刷 X 刚收藏了一篇长文，或几小时前 VPS 定时任务拉取了新书签，随后在 Mac 上向 Agent 提问。

**验收条件**：
1. **Given** 本地数据距上次拉取超过阈值（默认 6 小时），**When** Agent 调用任意只读检索工具，**Then** 后台触发非阻塞增量拉取（仅同步 `bookmarks.jsonl` 与 `cache/` 文本缓存，跳过 3GB+ 媒体目录），不阻塞当前回答。
2. **Given** 用户明确提到刚收藏的推文，**When** Agent 调用 `xbookmarks_sync(mode="pull")` 或 `mode="remote_sync_and_pull"`，**Then** `pull` 模式 1–2 秒拉回最新文本缓存；`remote_sync_and_pull` 先触发 VPS 立即抓取 X 最新收藏再拉回本机，并自动热重载索引。
3. **Given** 本机离线或 VPS 暂不可达，**When** 自动保鲜失败，**Then** 静默降级使用本地已有缓存，不影响查询可用性。

### US3 [P1 — 规划中]：给书签沉淀个人批注、自定义标签、专题合集与阅读状态

**场景**：用户在 Web 端看完一篇书签，或让 Agent 总结了 5 篇关于「VPS 运维」的书签后，说*“把这几条归入『VPS 实战』合集，并把刚才的核心结论写成笔记存下来”*。

**验收条件**：
1. **Given** 任意一条书签，**When** 用户在 Web 端或 Agent 通过 MCP（`xbookmarks_annotate` / `xbookmarks_tag` / `xbookmarks_collect`）为其写入 Markdown 个人笔记、自定义标签、星标/已读状态或加入专题合集，**Then** 数据以原子事务写入独立 SQLite（`knowledge.db`），绝不修改 `bookmarks.jsonl`。
2. **Given** 某条书签已保存个人笔记或自定义标签，**When** 后续进行 `xbookmarks_search`（或 Web 端搜索），**Then** 个人笔记与自定义标签作为最高权重字段参与检索，并可在 Web 端按自定义标签、专题合集或「仅看有笔记/星标」筛选。
3. **Given** 推文包含 `quotedTweet` 引用原文，**When** 用户在 Web 端查看该卡片，**Then** 卡片内直接展示被引用推文的作者、原文与链接。
4. **Given** 在 Mac 本地通过 Agent 写了笔记，或在 VPS Web 端写了笔记，**When** 执行同步，**Then** `knowledge.db` 可按记录级 `updated_at`（LWW 合并策略）在 Mac 与 VPS 间安全同步，不互相整库覆盖丢失修改。

### US4 [P2 — 规划中]：外部网页正文归档，消除“链接失效”盲区

**场景**：推文只写了一句推荐语并附带外部博客或 GitHub README 链接（当前库内约 140 条外链推文），用户提问时希望直接命中外部文章正文，且即使原网页日后 404 也不丢内容。

**验收条件**：
1. **Given** 一条包含非 X 外部链接的书签，**When** 后台归档任务或按需抓取工具（`xbookmarks_archive_link` / CLI `prefetch:webpages`）执行，**Then** 经过 SSRF 内网校验后抓取页面正文并提取干净 Markdown（标题、正文、抓取时间、来源 URL），缓存至 `cache/webpages/<sha1>.md`（单篇上限 50KB，剔除脚本/导航噪声）。
2. **Given** 外链正文已归档，**When** Agent 调用 `xbookmarks_search` 与 `xbookmarks_get`，**Then** 外链正文进入全文索引，命中时返回外链片段，并支持在 `xbookmarks_get` 读取正文。

### US5 [P2 — 规划中]：跨语言语义检索（BM25 + 本地轻量向量 + RRF 混合召回）

**场景**：用户用中文提问*“怎么降低长对话下的模型幻觉和注意力稀释”*，希望不仅命中中文书签，也能精准召回纯英文书签（如 `context rot`、`lost in the middle`、`compaction`）。

**验收条件**：
1. **Given** 知识库启用了可选的向量索引（支持本地 Ollama 如 `bge-m3` / `nomic-embed-text` 或配置外部 Embedding API），**When** 后台增量索引任务运行，**Then** 仅对新增/变更的推文、长文分块（Chunk）和个人笔记计算 Embedding，以 `Float32Array` BLOB 存入 `knowledge.db`（单库总增量 < 30MB）。
2. **Given** 向量索引就绪，**When** Agent 调用 `xbookmarks_search`，**Then** 并行执行 BM25 词法召回与余弦相似度语义召回，使用 **RRF（Reciprocal Rank Fusion）** 融合排序；关键词专有名词与跨语言语义概念同时保持高召回率。
3. **Given** 未配置 Embedding 提供方或离线无模型服务，**When** 执行查询，**Then** 自动无缝回退到纯 BM25 检索，不报错、不阻塞。

### US6 [P3 — 规划中]：选择性知识蒸馏（Digest / Janitor）与 Obsidian 单向导出

**场景**：用户不想让知识库变成只进不出的信息堆，希望定期把一周内的高价值收藏提炼成专题综述，并可将精选笔记同步到 Obsidian 做二次写作。

**验收条件**：
1. **Given** 过去 7 天新增一批书签，**When** 用户通过 Agent 触发或运行周度整理命令，**Then** 仅筛选高价值/高互动/带长文或用户标星的书签（跳过低信息量碎片，避免噪音稀释），生成带引用链接的专题 Digest 存入知识库（`digests` 表），可供后续检索。
2. **Given** 用户希望在 Obsidian 中深度编辑，**When** 运行导出脚本 `npm run export:obsidian`，**Then** 将标星/含笔记/指定合集的书签连同 X 长文与个人批注按统一 YAML Frontmatter 导出为只读 Markdown 文件。

---

## 3. 功能需求清单（Functional Requirements）

| 编号 | 需求描述 | 优先级 | 状态 |
| --- | --- | --- | --- |
| FR-001 | 提供基于 Stdio 传输的本地 MCP Server，可直接接入 Antigravity、Codex、Claude Code | P0 | 已完成 |
| FR-002 | 实现中英文混合分词 + 停用词过滤 + 多字段加权 BM25 检索，覆盖推文、引用推文、X 长文、预览与 OCR | P0 | 已完成 |
| FR-003 | 支持内联精准过滤语法（`author:`、`domain:`、`topic:`、`type:`、`"短语"`、`-排除`）及日期范围过滤 | P0 | 已完成 |
| FR-004 | 实现两段式渐进读取：搜索返回紧凑 Snippet，`xbookmarks_get` 批量返回完整内容及长文分段续读 | P0 | 已完成 |
| FR-005 | 实现本地与 VPS 轻量文本/缓存增量拉取（跳过 `media/`）及过期自动后台保鲜 | P0 | 已完成 |
| FR-006 | 建立独立 `knowledge.db`（SQLite），支持书签个人笔记（Markdown）、自定义标签、专题合集、星标与已读状态 | P1 | 待实施 |
| FR-007 | 扩展 MCP 写入工具（`xbookmarks_annotate`、`xbookmarks_tag`、`xbookmarks_collect`）与 Web 端对应编辑界面 | P1 | 待实施 |
| FR-008 | 将个人笔记、自定义标签与专题合集纳入检索高权重字段，并在 Web 端展示 `quotedTweet` 引用推文 | P1 | 待实施 |
| FR-009 | 实现 Mac ↔ VPS 之间 `knowledge.db` 记录级（LWW by `updated_at`）安全双向同步脚本 | P1 | 待实施 |
| FR-010 | 实现外部网页正文抓取归档（Readability → Markdown 缓存至 `cache/webpages/`），带 SSRF 校验并纳入全文检索 | P2 | 待实施 |
| FR-011 | 实现增量分块 Embedding 与 BM25 + 向量 RRF 混合检索（可插拔 Ollama / API，支持纯 BM25 零配置降级） | P2 | 待实施 |
| FR-012 | 建立固定检索评测集（`evals/knowledge-eval.json`，≥15 条中英/跨语言真实问题），提供自动化 Recall@5 / MRR 评测脚本 | P2 | 待实施 |
| FR-013 | 支持专题 Digest 知识综述沉淀与 Obsidian YAML Frontmatter 单向导出 | P3 | 待实施 |

---

## 4. 非功能需求（Non-Functional Requirements）

- **检索延迟**：纯 BM25 查询 `< 50ms`；BM25 + 4,000 chunks 内存余弦向量检索（不含外部 Embedding API 网络往返）`< 20ms`；MCP 冷启动 `< 200ms`。
- **资源占用**：常驻内存 `< 150MB`（1 vCPU VPS 与 Mac 均无压力）；本地文本 + 知识库 + 向量索引总磁盘增量 `< 50MB`。
- **数据完整性**：上游 `bookmarks.jsonl` 只读不改；所有 SQLite 写入使用 WAL 模式与事务保护；`knowledge.db` 同步采用行级时间戳合并而非粗暴文件覆盖。
- **兼容性**：完全兼容现有 Web 端所有功能（书签流、统计面板、本地媒体 `/api/media`、立即同步按钮、VPS 6 小时定时同步）。

---

## 5. 边界条件与异常处理（Edge Cases）

1. **空库 / 首次运行**：若 `~/.fieldtheory/bookmarks/bookmarks.jsonl` 尚不存在，MCP 工具返回明确中文引导（提示运行 `xbookmarks_sync(mode="pull")`），不崩溃。
2. **半写文件并发读**：VPS/本地正在写入 `bookmarks.jsonl` 时若某行 JSON 解析失败，自动继续服务上一份内存缓存直至写入完成。
3. **超长 X 长文（>30,000 字）**：`xbookmarks_get` 默认截取前 8,000 字并明确提示总长度与 `article_offset` 续读参数，避免单次调用撑爆 Agent 上下文。
4. **外链反爬 / 404 / SSRF 攻击**：外链归档拒绝内网/保留 IP（同 `/api/preview` 策略），对失败 URL 记录失败时间戳与退避冷却（7 天内不重复重试）。
5. **双端同时编辑同一条笔记**：以 `updated_at`（UTC ISO 时间戳）较新者胜出，并将被覆盖的旧版本保留在 `note_revisions` 审计表防止误丢内容。
6. **公开仓库脱敏**：任何脚本、测试夹具与文档禁止包含个人真实路径或真实私密书签原文。

---

## 6. 量化成功指标（Success Criteria）

- **可用性**：在 Antigravity 与 Codex 中，用户直接用自然语言提问，Agent 能在 2–3 次工具调用内完成「检索 → 读长文 → 附原推链接作答」。
- **检索质量**：在 `evals/knowledge-eval.json`（涵盖中文精准词、英文术语、跨语言概念、引用推文、长文内部细节 5 类测试题）上：
  - Phase 1（BM25）：中文/同语言查询 Recall@5 `≥ 80%`；
  - Phase 3（BM25 + 向量 RRF）：跨语言概念查询 Recall@5 `≥ 85%`，综合 MRR 较 Phase 1 提升 `≥ 15%`。
- **沉淀闭环**：从 Web 端或 Agent 写入的个人笔记/标签，能在 `≤ 1 秒` 内被检索命中，并在双端同步后保持一致无丢失。
