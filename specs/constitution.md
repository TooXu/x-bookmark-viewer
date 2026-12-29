# Project Constitution: X Bookmarks Personal Knowledge Base

> 本文档定义 `x-bookmark-viewer` 从「只读书签浏览器」演进为「本地 Agent 可连接的个人知识库」过程中不可妥协的工程原则。任何新 Spec、重构或 PR 若与下列原则冲突，必须在对应 `specs/NNN-<name>/research.md` 中显式声明例外理由与影响范围。

---

## I. 数据主权与非侵入式上游（Upstream Immutability）

- **上游原始数据只读**：`~/.fieldtheory/bookmarks/bookmarks.jsonl`、`bookmarks-meta.json`、`media/` 由 `fieldtheory-cli` 同步管线独占写入。知识库功能（笔记、标签、合集、向量索引、外链正文缓存）**严禁修改或重写 `bookmarks.jsonl` 结构**。
- **叠加层独立存储**：所有用户主动沉淀的知识资产（个人批注、自定义标签、收藏夹、阅读状态）存储在独立的本地 SQLite 数据库（`~/.fieldtheory/bookmarks/knowledge.db`）或独立缓存目录（`cache/webpages/`），即使上游重跑 `--rebuild` 全量重抓，个人知识资产零丢失。
- **100% 本地/自托管掌控**：不依赖闭源 SaaS 云存储，核心数据始终保存在用户自有 VPS 与本机磁盘。

## II. 单一核心引擎，多端共享（Shared Core, Thin Surfaces）

- Web Viewer（Express REST API）与本地 Agent（MCP Server）必须复用同一套领域逻辑（数据加载、主题分类、混合检索、知识层读写），禁止在 Web 与 MCP 之间复制粘贴两套行为漂移的业务逻辑。
- 所有写入操作均通过原子写（SQLite 事务或 temp file + rename）完成，保证并发读不产生半写脏数据。

## III. Agent-First 上下文卫生（Context Hygiene & Progressive Disclosure）

- **工具少而精**：MCP 工具总数严格克制（目标 ≤ 10 个高内聚工具），绝不把内部 CRUD 膨胀成上百个工具污染 Agent 上下文窗口。
- **两段式渐进读取**：搜索/浏览类工具只返回紧凑元数据 + 围绕命中词提取的上下文片段（Snippet）；完整推文、引用推文与 X 长文/外链正文仅在 Agent 明确调用详情工具（`xbookmarks_get`）时按需加载，并支持超长内容分段续读。
- **零 Stdout 污染**：Stdio MCP 模式下所有日志强制输出到 `stderr`，严禁任何模块向 `stdout` 打印非 JSON-RPC 内容。
- **可追溯出处**：Agent 基于知识库生成的答案必须可回溯至具体 `tweetId`、作者 `@handle` 与原推 URL。

## IV. 务实极简，按规模演进（Pragmatic Simplicity）

- 当前数据规模为千级书签（~1,000–10,000 条）与百级长文，**禁止引入重型外部基础设施**（如独立向量数据库集群、Elasticsearch、Redis、Docker 编排依赖），保持单机 1 vCPU VPS 与 Mac 本机均可极速运行的轻量形态。
- 检索演进遵循「先做好中英文 BM25 + 结构化过滤，再按需叠加 SQLite 本地向量 + RRF 混合召回」，向量层缺失或离线时必须无缝降级为纯 BM25，不可阻塞核心检索。

## V. 隐私与公开仓库安全红线（Security & Privacy）

- 本代码仓库为**公开仓库**：代码中、Spec 中、脚本中严禁出现真实个人用户名路径、私有域名、VPS IP、Cookie（`ct0`/`auth_token`）、API Key 或真实书签隐私内容。
- 网络抓取接口（外链预览、外链正文归档）必须经过 SSRF 内网地址拦截；触发写操作或同步操作的 Web 接口必须具备同源校验、并发锁与频率限制。

## VI. 可验证与可回退（Verifiable & Reversible）

- 检索算法改动必须通过固定评测集（`evals/`）验证召回质量，而非凭主观感受判断。
- 自动同步与数据整理任务必须具备幂等性、单实例锁与异常退出状态兜底，任何失败都不能破坏已有可用数据。
- 所有核心逻辑修改须通过 `npm run build`（前端 + 服务端 + MCP 严格 TypeScript 检查）与对应冒烟测试。
