# Specifications Directory (`specs/`)

本目录采用 **Spec-Driven Development（规范驱动开发）** 管理 `x-bookmark-viewer` 的重大架构设计与功能演进。所有核心产品定义、数据模型、接口契约与阶段任务均以此处作为唯一事实源（Single Source of Truth），同时服务于人类开发者与本地 AI Agent。

## 根基文档

- [constitution.md](constitution.md) — 项目工程宪章（数据主权、Agent 上下文卫生、极简架构、隐私安全红线）

## Spec 索引

| 编号 | 名称 | 状态 | 当前进度 | 说明 |
| --- | --- | --- | --- | --- |
| [001-agent-knowledge-base](001-agent-knowledge-base/spec.md) | 本地 Agent 可连接的个人知识库 | `In Progress` | Phase 1 已落地 / Phase 2–4 规划完成 | 将 X Bookmarks 升级为面向本地 Agent（Antigravity / Codex / Claude Code）的个人知识库，涵盖混合检索、MCP、个人批注/标签/合集、外链归档、语义向量与异步沉淀 |
| [002-interaction-driven-learning](002-interaction-driven-learning/spec.md) | 交互驱动的个人知识迭代 | `In Progress` | v0.2 · C1 最小可用版已落地 / C2–E 待实施 | 复用 001 的知识库与检索内核，记录追问和纠偏，按范围召回已确认的决策，支持溯源、修订与撤销。见[衔接计划](002-interaction-driven-learning/plan.md)与[验收手册](002-interaction-driven-learning/quickstart.md) |
| [003-bookmark-ai-summary](003-bookmark-ai-summary/spec.md) | 收藏内容 AI 多模态总结 | `Implemented` | T001–T009 全部落地并通过回归验证 | 基于 Google AI Studio Gemini 多模态模型为书签（含推文、引用、长文、归档网页与图片）生成结构化中文总结，独立存储于 `knowledge.db`（Schema v5），打通前端、搜索、MCP、同步与批量回填 |

## 单个 Spec 目录约定

每个 `specs/NNN-<feature-name>/` 包含以下标准文件：

1. `spec.md` — 面向用户与 Agent 的需求规范（User Stories、FR/NFR、边界条件、验收标准）
2. `research.md` — 关键技术选型与架构取舍（`R1` ~ `Rn`）
3. `data-model.md` — 存储拓扑、表结构、索引与数据流
4. `contracts/` — 对外接口契约（`mcp-tools.md`、`rest-api.md`）
5. `plan.md` — 分阶段实施计划与宪章合规检查（Constitution Check）
6. `quickstart.md` — 本地开发、测试、评测与部署验收手册
7. `tasks.md` — 按阶段编号的可执行任务清单（`T001` 起，实时勾选状态）

## 使用工作流

1. **开始开发前**：先阅读 `constitution.md` 与目标 Spec 的 `spec.md`、`plan.md`、`contracts/`。
2. **按任务推进**：在 `tasks.md` 中按 Phase 顺序认领编号任务，完成后勾选 `[x]` 并执行 `quickstart.md` 对应验证命令。
3. **变更先改 Spec**：若实现过程中推翻了某项设计或新增工具/字段，先同步更新对应 `contracts/` 或 `data-model.md` 再改代码，防止文档漂移。
