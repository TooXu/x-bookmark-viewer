# 联合检索契约 · xbookmarks_search

[001 查询参数](../../001-agent-knowledge-base/contracts/mcp-tools.md) · [公共规则](mcp-tools.md) · [知识详情](xbookmarks-history.md)

## 1. 向后兼容的读路径

- 001 的 query、过滤语法、日期基准、match_mode、limit、offset 与 response_format 继续有效。**在 001 基线实例下仅检索原始书签；在显式启用的 002 本地学习模式（`X_LEARNING_MODE=1`）下，`include_memory` 默认为 `true`**（显式传 `false` 可仅查原始书签）。接受 `memory_limit`（1–5，默认 3）、可选顶层 `discussion_id` / `scope` / `record` 或细粒度 `context`。未传 `scope` 时查已授权的 `global`（含任意 `topics` 领域知识）。`record:false` 独立控制写轨迹。
- `total / count / offset / hasMore / nextOffset / queryTerms / items` 仅指书签。P0 保持原始顺序和计数。个人结果独立取前 K 条，不占书签名额；翻页时可传 `include_memory: false` 避免重复。没有任何书签命中时也须返回适用 memory。若本地资料源暂不可读，标注原因，允许独立读取已有个人历史。
- 扩展 JSON 另含 `memory`（`status: ok / disabled / unavailable`, `items`, `has_more`）与 `trace`（`discussion_id`, `interaction_id`, `sequence?`, `status`）。每条 memory 包含 `knowledge_id, version, scope, topics, snippet, role, acceptance, evidence, practice, warnings, source_tweet_ids`。片段 ≤240 字符，来源最多 3 个，按 ID 从 history 取完整版本。Markdown 分「个人决策 / 适用提醒 / 原始书签」，明确标注个人陈述、未实践和来源缺失，并在末尾附极简 `discussion_id` 方便多轮续传。原推作答必须有作者与链接。
- 常规查询可极简到只传 `{"query": "长任务 交接"}`；需要绑定项目或续接讨论时再传 `scope` / `discussion_id`。

```json
{"query":"长任务 交接","include_memory":true,"context":{"session_id":"S2","discussion_id":"D2","interaction_id":"I2","sequence":1,"scope":"project:demo"},"response_format":"json"}
```

## 2. 资格和排序

1. 先按 001 原逻辑检索书签；独立从当前快照中筛选完全匹配的 `scope`（`project:*` 仅对应项目可见）及 `global`（`topics` 标签随内容相关性自由召回，不按 topic 隔离）。普通查询不查日志、未确认草案、已替代版本和撤销对象。全局选择与项目选择冲突时，项目优先且解释差异。
2. 个人层沿用 001 分词、排除、短语和 all 语义，在问题、结论、`topics`、约束、被否方案及原因中匹配自由词。没有自由词或正向短语时不倾倒私人数据。涉及作者、时间、类型等书签过滤时，个人条目至少要有一个来源满足所有书签过滤条件，否则不显示。
3. 在相关候选中按精确 scope 优先、文本相关性降序、更新时间降序、ID 升序稳定截取。`role: decision` 限 confirmed 且未失败的当前版本；有待判冲突、适用前提不明、唯一资料已失效时降为 `caution`。已否定或实践失败只作 caution 并给理由。被排除场景不得推荐。适用条件无法机械判断时必须展示条件，由 Agent 核对后再建议。P1 增加 `preference`。
4. 查看历史不得把过往结论当新事实。没有足够支持时说明缺口。原始来源与个人结论矛盾时并列说明，不自动覆盖。个人层故障返回 unavailable 和可用原始书签。

## 3. P1 词汇与反馈（分开评测，默认关闭）

仅显式 `personalize:true`、已启用、提供 `intent` 与 context、include_memory 为 true 才应用。原始查询与扩展词分列说明。规则仅影响同 scope、同意图的自由词 BM25。精确短语、排除条件、结构化过滤和 all 不放宽。混合召回仍走 001，需独立评测后才扩展。

- `synonym` 可用于查询扩展，`related / remedy` 仅提示。最多扩展 3 项、一跳、去重，不用别名递归扩展。新候选仍须满足所有硬过滤。
- 仅明确针对书签相关性的反馈有效，按意图聚合未撤销的正负事件。分数按有界比例调整，乘数为 1 加上封顶后的净反馈贡献。上限取 [V13](../quickstart.md) 评测选出的最小有效值，未验证时为 0。零相关性不得靠反馈入榜，不跨意图降权。
- P1 返回 `personalization`，解释是否应用、扩展词、作用意图和调整原因。不向远端向量提供方发送私有词汇、问题历史或偏好。

## 4. 其他读工具

P0 的 get、browse 只增加可选轨迹参数。P1 显式 `include_memory:true` 时，get 针对返回的每个 ID 附至多 3 个适用回链及总数；browse 在每条书签增加适用关联数，不改变书签排序；overview 仅在本地授权时附有效条目、待复查、撤销数，省略讨论内容。范围判定同上。sync 始终遵循 001 允许列表。
