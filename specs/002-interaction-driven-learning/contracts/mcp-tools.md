# MCP 总契约 · 002

[001 工具基线](../../001-agent-knowledge-base/contracts/mcp-tools.md) · [联合检索](xbookmarks-search.md) · [写入](xbookmarks-learn.md) · [历史](xbookmarks-history.md) · [Agent 行为](agent-memory.md)

## 1. 组合与兼容

当前 001 Phase 1 仅有五工具。未来在**同一 MCP 实例**中选择以下一套清单，不能把两套扩展全部注册。下表的组合为规范约束，不要求本次新增配置项。

| 清单 | 暴露工具 | 数量 |
| --- | --- | --- |
| 现有基线（001 Phase 1） | `xbookmarks_search / get / browse / overview / sync`（后四项省略公共前缀） | 5 |
| 002 本地学习 MVP（`X_LEARNING_MODE=1`） | 基线 + `xbookmarks_learn` + `xbookmarks_history` | 7 |
| 长期融合规划（001 + 002 共存） | 002 7 工具 + `xbookmarks_organize`（合并批注/标签/星标/合集）+ `xbookmarks_digest` | 9（≤ 10 宪章上限） |

002 复用 001 底层能力，不改变 001 基线五工具行为。长期规划将 001 的批注/标签/合集收敛为单个 `xbookmarks_organize`，使 001 与 002 能在同一 MCP 实例和平共存。关闭学习（未设 `X_LEARNING_MODE=1`）时，仅暴露旧五工具且保持纯只读行为。

## 2. 记录模式和标识

本机通过环境变量 `X_LEARNING_MODE=1` 显式启用学习模式后，才允许写本地轨迹并默认开启个人知识联合召回。常规查询只需传 `{"query": "..."}`，无需 LLM 手工构造复杂上下文。`search / browse / get` 支持可选顶层 `discussion_id`、`scope`、`record`（默认 true）以及可选细粒度 `context`（`session_id?, discussion_id?, interaction_id?, scope?, sequence?, record?`）。缺失的 `discussion_id`、`interaction_id`、`sequence` 由服务端自动生成并返回在 `trace` 中；显式传入时则严格校验格式（`[A-Za-z0-9_-]`，1–96 位）与归属，禁止不同事件占同一序号。只传顶层 `record:false` 即可跳过本次留痕。

- 本机授权划定可读写范围：未设置 `X_ALLOWED_SCOPES` 时**默认仅授权 `global`**；需读写项目级 `project:<代号>` 知识时，在可信本机配置中通过 `X_ALLOWED_SCOPES` 显式授权（如 `global,project:demo` 或 `global,project:*`），联合召回中的每个范围均独立鉴权。已启用且允许记录时自动记一次调用，返回 `trace: { discussion_id, interaction_id, sequence?, status }` 供后续追问续传 `discussion_id`。相同 `interaction_id` 与相同业务载荷（忽略 `duration_ms`）只记一次，异文或跨会话归属错误拒绝关联，返回 `ID_CONFLICT`。零命中与工具内部可识别的失败也计入，协议解析前失败不保证可见。
- `record:false` 不追加轨迹、计数或查询映射，Agent 不再为该轮补写。仍可通过显式读取使用已存资料。若还要求“别用我的记忆”，同时传 `include_memory:false`。禁写优先级高于自动记录。`overview / sync / history` 不产生学习信号。
- 启用轨迹后，如实遵守 MCP 官方 Annotation 语义：基线只读模式 `search / browse / get` 为 `readOnlyHint:true`；持久化轨迹模式下为 `readOnlyHint:false, destructiveHint:false, idempotentHint:false`；`history` 为 `readOnlyHint:true`；`learn` 为 `readOnlyHint:false, destructiveHint:true, idempotentHint:true`。在 Codex 等支持逐工具审批策略的宿主中建议为可信本地 `x-bookmarks` 配置免反复弹窗策略，并在 V11 实测宿主审批体验。新工具不发起网络访问，标准输出只传协议消息。

## 3. 扩展规则

- 旧参数、格式与字符分段见 001。扩展统一使用 `response_format: markdown / json`，默认 Markdown。JSON 沿用现有文本内容中的序列化对象。旧返回字段保留原命名；新契约字段按下列明文拼写。所有 JSON 样例均为合成数据。
- `learn / history` 失败返回工具错误 `isError:true`，内容含 `code, message, retryable`，必要时附 `current_version, conflicting_ids`。不回显私密载荷、堆栈或路径。参数非法 `INVALID_INPUT`，功能未启用 `DISABLED`，拒绝写入 `RECORDING_DISABLED`，找不到对象 `NOT_FOUND`，归属冲突 `ID_CONFLICT`，暂时锁定 `BUSY`，持久化失败 `STORE_UNAVAILABLE`。仅暂时不可用或锁冲突允许原请求重试。
- 单次调用实际成功以后才回显写入结果。未知扩展字段、未开放阶段的动作、枚举越界等拒绝处理，不可静默丢弃部分请求。日志与业务写入的失败策略分离。
