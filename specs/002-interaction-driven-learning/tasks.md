# 实施任务 · 002

[范围与依赖](plan.md) · [验收编号](quickstart.md) · [需求编号](spec.md)

以下均为未来实现任务。每项先建立验收样例，再实现并附验证记录。001 的任务在其原表维护。第一版只交付 A–C。

## A · 共用基础 P0

- [x] **T001** [FR-001] 记录五工具及旧格式基线，建立无外网合成夹具和固定查询集（`scripts/test-learning-c1.mjs`）。V01、V07
- [x] **T002** [FR-001] 对照 001-T006、T008，验收单一迁移入口（`server/lib/knowledge-store.ts` 内置 `node:sqlite`）、共享加载及分词。V01
- [x] **T003** [FR-001] 新增本地学习表、索引和事务迁移，演练中断与再次启动。V01、V10
- [x] **T004** [FR-008] 确认本机启停（`X_LEARNING_MODE=1`）、授权（`X_ALLOWED_SCOPES`）、清理和保留期策略，核对所有出站允许列表。V09、V10

## B · 讨论过程 P0

- [x] **T005** [FR-002] 实现作用域与标识归属、自动分配/显式校验、请求级禁记（`record:false`）和重复检测。V02、V09
- [x] **T006** [FR-002] 覆盖 search、browse、get 轨迹、零命中及失败降级，验证日志脱敏。V02、V10
- [x] **T007** [FR-003] 约定宿主能力、片段顺序、无新检索的追问和中断提示。V03
- [ ] **T008** [FR-004] 固化认可、澄清、备选、拒绝、实践反馈与不可信资料的触发用例（已覆盖核心 C1 用例，C2 补齐多宿主全矩阵）。V03、V04

## C1 · 最小可用闭环 P0（已完成并验证）

- [x] **T009a** [FR-005] 实现来源与信号校验（含唯一 confirmation 自动推导）、`scope` 与 `topics` 正交拆分，落地 `create / extend / supersede` 与三维状态
- [x] **T010a** [FR-006] 实现原子写入、乐观锁版本冲突、`request_id` 幂等重放与基础安全 `undo`（依赖检查 + 补偿事件）
- [x] **T012** [FR-003、FR-006] 按 v0.2 契约接入 `xbookmarks_learn` 与 `xbookmarks_history`（支持自动分配 `discussion_id / interaction_id / sequence`）
- [x] **T013** [FR-007] 在 002 模式下默认开启 `xbookmarks_search` 个人层联合召回（分栏展示、避坑提醒、跨进程版本刷新与失效来源标记）
- [x] **T015** [FR-009] 交付共享 `x-bookmarks-memory` Skill（Antigravity & Codex 通用），并在本机隔离测试通过完整多轮追问、确认、跨进程复用与撤销闭环

## C1.1 · 边界缺陷加固 P0（已完成并回归验收）

- [x] **T015a** [P0-1] 收紧 `isScopeAuthorized` 默认仅授权 `global`（项目范围须经 `X_ALLOWED_SCOPES` 显式授权），并在联合召回中对 `[scope, "global"]` 逐项独立鉴权
- [x] **T015b** [P0-2/P0-3] 禁止新/替代方案继承旧版 `practice` 状态、禁止仅实践 `extend` 夹带修改决策约束、禁止未确认 `pending` 草案覆盖已确认知识
- [x] **T015c** [Med 1–5] 强制 `session_id` 讨论归属校验、自动序号为初问预留 1 号位、30 天过期日志真实过滤/清理并标注 `details_expired`、`-author:/-domain:/-tag:` 作用于个人记忆、轨迹幂等校验忽略 `duration_ms`；全部补齐至 `scripts/test-learning-c1.mjs`（10/10 通过）

## C2 · 工程加固与全矩阵验收 P0

- [ ] **T009b** [FR-005] 补齐 `reinforce / correct / conflict` 增量语义与争议候选标记。V04、V05
- [ ] **T011b** [FR-006] 补齐多对象依赖图撤销边界与同值再认可冲突测试。V06
- [ ] **T014** [FR-008] 演练到期、停用、锁定、磁盘写满及本机清除后重放。V09、V10
- [ ] **T016** [FR-001–009] 在隔离环境完成 V01–V11 全矩阵、多宿主审批体验评测、资源评测与回滚记录。

## D · 个人偏好与检索改进 P1

- [ ] **T017** [FR-010] 保存显式授权的偏好和来源关联，验证范围、回链计数和恢复。V12
- [x] **T018** [FR-010、FR-012] 实现默认关闭的 opt-in 知识演化接口（`server/routes/learning.ts`，需 `X_LEARNING_MODE=1` 且 `X_LEARNING_UI_ENABLED=1`，禁跨域、禁缓存、POST 传参）与前端「知识决策」演化页（`KnowledgePanel.tsx`）、原推回链卡片（`BookmarkKnowledgePanel.tsx`）及安全撤销入口，通过 `scripts/test-direction-a.mjs` 验收。V12
- [x] **T019** [FR-011] 实现 `query_aliases`（`synonym` 一跳扩展 / `related`、`remedy` 提示，ASCII 严格词边界匹配）与严格 `(scope, intent)` 隔离的 `retrieval_feedback`（禁止同一用户信号跨请求重复计权，最终排序单次加权默认保守上限 `±5%`，真实语料待 B.2 评测），支持独立关闭与原子撤销，通过 `scripts/test-direction-b.mjs` 与 `scripts/eval-retrieval.ts` 验收。V13

## E · 回顾与治理 P2

- [ ] **T020** [FR-013] 计算指标、知识缺口和冲突复查清单，验证定期任务的幂等、单实例及故障恢复。V14
- [ ] **T021** [FR-014] 单独评审发布副本和撤回边界，在独立契约通过前维持本机隔离。V10、V14
