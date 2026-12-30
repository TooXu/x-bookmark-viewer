# Implementation Plan: `001-agent-knowledge-base`

**Spec**: [spec.md](spec.md)  
**Research**: [research.md](research.md)  
**Data Model**: [data-model.md](data-model.md)  
**Contracts**: [contracts/mcp-tools.md](contracts/mcp-tools.md) | [contracts/rest-api.md](contracts/rest-api.md)

---

## 1. Technical Context

| 维度 | 现状与目标约束 |
| --- | --- |
| **Runtime** | Node.js（Mac v26 / VPS Node ≥ 20，需在 Phase 2 实施前确认 VPS Node 版本决定 `node:sqlite` 或 `better-sqlite3`） |
| **Language** | TypeScript 严格模式（`tsconfig.app.json`、`tsconfig.server.json`、`tsconfig.mcp.json`） |
| **Frontend** | React 19 + Vite 8 + Tailwind CSS v4 + Lucide Icons |
| **Backend & MCP** | Express 5 (`:8744`) + `@modelcontextprotocol/sdk` (`^1.32`) + `zod` (`^4`) |
| **Storage** | 上游只读 `bookmarks.jsonl` + `cache/`；知识层独立 SQLite `knowledge.db`（WAL 模式） |
| **Scale** | 1,000–10,000 条书签、200–2,000 篇长文/外链正文、3,000–15,000 向量切片 |
| **Host Constraints** | VPS 为 1 vCPU / 5.8GB RAM / 25GB 可用磁盘 / 无 Docker；Mac 本地直连 stdio MCP（Antigravity + Codex） |

---

## 2. Constitution Check

| 原则 | 合规状态 | 说明 |
| --- | --- | --- |
| I. 数据主权与上游不可变 | **Pass** | 上游 `bookmarks.jsonl` 全程只读；个人笔记/标签/合集/向量全部存 `knowledge.db` 与 `cache/webpages/` |
| II. 单一核心，多端共享 | **Pass（Phase 2 收敛）** | Phase 1 独立验证了 `mcp/knowledge.ts`；Phase 2 将检索/加载/知识层下沉为 `server/lib/knowledge-core.ts` 与 `server/lib/knowledge-store.ts`，Web API 与 MCP 彻底共用 |
| III. Agent 上下文卫生 | **Pass** | 工具数控制在 5（Phase 1）→ 8（Phase 2）→ 9（Phase 4）；搜索返回 Snippet，详情按 ID 批量按需拉取；`stdout` 零杂音 |
| IV. 务实极简 | **Pass** | 零外部数据库进程，纯 SQLite + 内存余弦向量 + 可无缝降级至纯 BM25 |
| V. 隐私与公开仓库安全 | **Pass** | 零硬编码用户名/域名/IP/凭证；写接口强制同源校验；外链抓取强制 SSRF 防护 |
| VI. 可验证与可回退 | **Pass** | 笔记覆写留痕 `note_revisions`；Phase 2 起引入 `evals/` 自动化评测与单元测试 |

---

## 3. 目标目录结构演变

```text
x-bookmark-viewer/
├── AGENTS.md
├── specs/
│   ├── constitution.md
│   ├── README.md
│   └── 001-agent-knowledge-base/       # 本规范套件
├── server/
│   ├── lib/
│   │   ├── knowledge-store.ts          # [Phase 2] SQLite knowledge.db CRUD + LWW 合并 + revisions
│   │   ├── knowledge-core.ts           # [Phase 2] 共享文档加载 + BM25/RRF 混合检索（Web & MCP 共用）
│   │   ├── webpage-archiver.ts         # [Phase 3] SSRF 防护 + Readability 外链正文归档
│   │   ├── embeddings.ts               # [Phase 3] 可插拔 EmbeddingProvider + SQLite 向量分块检索
│   │   ├── loader.ts / search.ts       # [Phase 2] 精简委托至 knowledge-core.ts
│   │   ├── enrichment.ts / topics.ts   # 现有富化缓存与主题分类
│   │   └── ...
│   └── routes/
│       ├── knowledge.ts                # [Phase 2] 笔记/标签/合集/增量合并 REST 路由
│       └── webpage.ts                  # [Phase 3] 外链归档正文读取路由
├── mcp/
│   ├── index.ts                        # [Phase 1 已完成 → Phase 2/4 扩展写入与 Digest 工具]
│   ├── knowledge.ts                    # [Phase 1 已完成 → Phase 2 改为薄封装复用 server/lib/knowledge-core.ts]
│   └── sync.ts                         # [Phase 1 已完成 → Phase 2 增加 knowledge.db 行级增量双向同步]
├── src/
│   └── components/
│       ├── BookmarkCard.tsx            # [Phase 2] 展示 quotedTweet 引用卡片 + 星标/笔记/自定义标签编辑抽屉或内联面板
│       ├── FilterBar.tsx               # [Phase 2] 增加合集/自定义标签/星标/有笔记筛选
│       └── ...
├── scripts/
│   ├── sync-knowledge-db.ts            # [Phase 2] Mac ↔ VPS 行级 LWW 知识层同步脚本
│   ├── prefetch-webpages.ts            # [Phase 3] 批量归档非 X 外链正文
│   ├── build-embeddings.ts             # [Phase 3] 增量生成/更新向量索引
│   ├── eval-retrieval.ts               # [Phase 2/3] 自动化召回率 Recall@5 / MRR 评测
│   └── export-obsidian.ts              # [Phase 4] 精选知识单向导出到 Obsidian
└── evals/
    └── knowledge-eval.example.json     # 脱敏评测集模板（真实个人评测集放在 ~/.fieldtheory/bookmarks/evals/）
```

---

## 4. 分阶段交付路线图

### Phase 1：本地 Agent 只读知识库 MVP（**已完成**）
- **目标**：让 Antigravity 与 Codex 立刻可以毫秒级检索并深度阅读全部推文、引用推文与 X 长文，并保持与 VPS 同步。
- **核心交付**：`mcp/{index,knowledge,sync}.ts`、`tsconfig.mcp.json`、5 个 MCP 工具、Antigravity & Codex 配置接入、本地数据拉齐（946 书签 / 198 长文 / 172 引用推文）。

### Phase 2：个人知识沉淀层 + Web/MCP 统一内核（**下一优先阶段**）
- **目标**：从“只读收藏夹”升级为“可批注、可打标、可建合集的双向知识库”，并消除 Web 与 MCP 的逻辑重复。
- **核心交付**：
  1. `knowledge.db`（SQLite WAL）表结构初始化与 `knowledge-store.ts`；
  2. 共享 `knowledge-core.ts`（纳入笔记/自定义标签高权重检索，并向 Web 端暴露 `quotedTweet`）；
  3. 3 个 MCP 写入工具（`xbookmarks_annotate` / `xbookmarks_tag` / `xbookmarks_collect`）；
  4. Web 端卡片引用推文展示 + 内联笔记/星标/标签/合集 UI；
  5. Mac ↔ VPS `knowledge.db` LWW 增量同步整合进 `sync.ts` 与 `pull-from-vps.sh`。

### Phase 3：外链正文归档 + 跨语言混合检索（BM25 + 向量 RRF）
- **目标**：补齐 140+ 条外部博客/GitHub 正文盲区，并打通中英文跨语言语义召回。
- **核心交付**：
  1. `webpage-archiver.ts` + `prefetch-webpages.ts`（含 SSRF 校验与 7 天失败退避）；
  2. `embeddings.ts`（支持 Ollama `bge-m3` / OpenAI / Gemini，无配置自动降级纯 BM25）+ `build-embeddings.ts`；
  3. `knowledge-core.ts` 接入 RRF 融合排序；
  4. `eval-retrieval.ts` 对比 Phase 1 与 Phase 3 的 Recall@5 / MRR 量化指标。

### Phase 4：选择性知识蒸馏（Janitor / Digest）与 Obsidian 导出
- **目标**：形成「收藏 → 问答 → 批注 → 定期专题沉淀」的长期复利循环。
- **核心交付**：`knowledge_digests` 表与 `xbookmarks_digest` 工具、周度高价值筛选提示词/脚本、Obsidian YAML Frontmatter 单向导出脚本。

### P0 验收补充 · T008 与 T020

- Web 和 MCP 统一使用 `server/lib/knowledge-core.ts` 加载书签、叠加知识、解析查询、过滤、BM25 排序及可选 RRF 融合。Web 单独映射媒体、命中标签、决策回链和分页，MCP 单独生成片段。相同条件下按相关性比较完整候选集，覆盖超过 30 条的分页。
- 私人题集存于数据目录 `evals/`，与仓库合成回归隔离。冻结题目、预期来源和禁入来源后，交叉比较 BM25 / 混合检索与包含 / 排除 AI 总结四组。只在本机调用回环 Ollama，真实评测不得静默使用 mock 或降级结果。报告首条命中排名、Recall@5、MRR@10 和硬过滤违规数。
- 真实向量只索引原始收藏与公开来源缓存，排除个人笔记、学习历史和 AI 总结，保证对照实验独立。未配置服务时继续使用 BM25。
