# 历史契约 · xbookmarks_history

[公共规则](mcp-tools.md) · [版本模型](../data-model.md) · [撤销入口](xbookmarks-learn.md)

本机只读工具。`readOnlyHint:true, destructiveHint:false, idempotentHint:true, openWorldHint:false`。不记录学习反馈，不触发同步。

| 输入 | 语义 |
| --- | --- |
| `scope` | 必填，历史严格匹配一个范围。跨范围未知对象统一 NOT_FOUND。只在授权的本地实例读取 |
| `knowledge_id / discussion_id / learning_event_id / tweet_id / query` | 五选一。按条目、讨论、变更回执、原推或主题查。query 为 1–200 字符，限知识问题和结论，不全文搜索日志 |
| `version` | 可选正整数，仅配 knowledge_id；指定后只取该版本 |
| `detail` | 默认 `summary`。`full` 限确定版本、单个事件或指定讨论，禁止全库明细导出 |
| `limit / offset` | 默认 10 / 0，范围 1–30 / 非负整数；讨论 full 每页最多 10 项 |
| `response_format` | Markdown 或 JSON，遵守公共契约 |

**结果**　`items, count, offset, has_more, next_offset?`。条目查版本，主题和原推查关联条目，事件查变更，讨论按 sequence 正序展示片段与检索，提交事件附在本次最后一个片段后（无片段则在独立回执区按提交顺序列出），不按补交时间重排过程；其余按时间倒序，同时间按 ID 稳定排序。不存在的单对象返回 NOT_FOUND，集合无匹配返回空页。

- 摘要提供 `kind, created_at, summary`（≤240 字符）及适用的 `knowledge_id, version, discussion_id, learning_event_id, state, delta, undo_of`。历史明确标注失效、待决、撤销、补偿事件和当前指针。讨论附 `coverage` 及 `details_expired`。主题结果只列条目摘要，不重新激活旧版。
- 版本 full 含 entry、变更理由、前版、完整来源及可用状态。事件 full 含影响对象、撤销状态、关联版本、片段 ID、信号 ID 及争议候选。讨论 full 含已记录的用户可见摘要、获准保留的工具轨迹及其来源 ID，不返回其他讨论、隐私指令、原始聊天或内部推理。已到期明细提示缺口。
- 跨会话查证依次按主题找到条目、按条目查版本、指定版本取证据。若要撤销，先查看事件影响范围，再由 learn 处理。history 调用本身不作认可。

```json
{"scope":"project:demo","knowledge_id":"K1","version":1,"detail":"full","response_format":"json"}
```
