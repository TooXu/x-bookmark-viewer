# 写入契约 · xbookmarks_learn

[公共规则](mcp-tools.md) · [版本与撤销语义](../data-model.md) · [触发条件](agent-memory.md)

本地写工具，`readOnlyHint:false, destructiveHint:true, idempotentHint:true, openWorldHint:false`。所有动作都需要明确的本机学习授权。一次请求一项主要变更，支持原子附带相关影响。以 `request_id` 作为重试键。

## 1. 输入

公共必填 `action, request_id`。`request_id` 必须由调用方在首次发送前生成并在重试时复用，确保断线重发幂等。`scope` 默认 `"global"`（可传 `"project:<slug>"`）；`session_id`、`discussion_id` 可选（缺省由服务端自动生成并返回，建议续传上次检索返回的 `discussion_id`）。可选 `response_format`、`record`；显式 false 拒绝本次写入，不落任何事件。

| action | 增量与必填字段 | 约束 |
| --- | --- | --- |
| `record` | `turns`，隐含 `no_change` | 只记转折，可含用户的疑问和对回答的反馈；不更新主索引 |
| `commit` | `delta, reason`，字段见下 | C1 支持 `create / extend / supersede`；C2 补齐 `reinforce / correct / conflict`。可一起提交未记的 `turns` |
| `undo` | `target_event_id, reason` | 不接收 turns 或 entry；目标同范围。仅按事件整体撤销 |

- `turns` 为 1–20 个有序片段，每项必填 `kind, summary`，`interaction_id` 与 `sequence` **可选**（省略时由服务端按数组顺序自动在当前讨论后接续分配，显式传入时严格校验唯一性与冲突）。`kind` 取 `question / initial_answer / objection / constraint / revision / confirmation / practice / rejection`。摘要 1–500 字符，只允许用户可见信息。
- `reason` 为本次变化理由，1–500 字符。`create` 要求 `entry`，禁止指定目标。`extend / correct / supersede / conflict` 必须给 `knowledge_id, expected_version` 和完整 `entry`。`reinforce`（C2）仅给目标及预期版本、理由与确认依据，沿用快照。版本为正整数。所有目标的 scope 必须匹配。
- `confirmation_id`：若省略且本次 `turns` 中恰有唯一一条 `kind="confirmation"` 片段，服务端自动推导绑定；存在多个确认片段或引用此前已提交信号时显式传入 `confirmation_id`。首次确认或改变已确认决策需 confirmation，否定需 rejection，实践结果需 practice。仅补充同一方案的实践反馈时，保留原个人态度，提交新 practice 信号即可。草案首次获认可用 extend（预期版本、完整 confirmed 快照和确认信号）。
- `entry` 必填 `question`（≤500）、`conclusion`（≤4000）、`acceptance, evidence, practice, sources`，枚举见数据模型。可选 `topics`（0–8 个领域主题标签，与 `scope` 正交）、`initial_solution, user_note, verification, practice_note`（每项 ≤1000）、`objections, constraints, applies_when, excludes, rejected_options`（每组 ≤10 项，每项 ≤300 字符，拒绝项为 `{option, reason}`）。有实际核验或实践时分别必填 `verification` 或 `practice_note`。
- `sources` 为 1–20 项，每项含 `kind, claim`（≤500）。bookmark 必填 `tweet_id`，`locator` 可选（如 `article 第 2 段`，推荐提供）；服务端从本地核对 `tweet_id` 并补全作者和 URL，新提交的虚构书签拒绝。其他类型提供 `detail`（≤500，描述依据）；external 另给来源 URL，不联网抓取。纯个人经验可以无推文。仅 inference 不得标 supported 或 verified。
- P1 可在 commit 附带 `preferences`（key、value、reason、confirmation_id）、`aliases`（intent、term、expansion、relation）、`feedback`（intent、tweet_id、direction、reason、signal_id）。各数组 ≤5 项，同 scope。关联信号必须明确指向该对象。需要独立反馈时 P1 允许 `action:feedback`，仅含 feedback 和相关 turns，主增量 no_change。direction 取 positive 或 negative，relation 取 synonym、related 或 remedy。同一信号禁止跨请求重复计权。P0 遇到这些参数明确拒绝。

## 2. 一次追问，单次提交

合成夹具 `B1` 提供原始建议，补充条件来自用户。Agent 在没有新的 search 时也可以提交。示例中 search 与 get 已占用序号 2、3。

```json
{
  "action": "commit",
  "request_id": "R1",
  "session_id": "S1",
  "discussion_id": "D1",
  "scope": "project:demo",
  "delta": "create",
  "reason": "用户确认本项目采用调整后的方案",
  "turns": [
    {"interaction_id":"U1","sequence":1,"kind":"question","summary":"长任务怎么交接？"},
    {"interaction_id":"U2","sequence":4,"kind":"initial_answer","summary":"保存执行摘要"},
    {"interaction_id":"U3","sequence":5,"kind":"objection","summary":"还需要知道哪些办法试过了"},
    {"interaction_id":"U4","sequence":6,"kind":"constraint","summary":"不手写交接记录"},
    {"interaction_id":"U5","sequence":7,"kind":"revision","summary":"自动附上失败路径和证据位置"},
    {"interaction_id":"U6","sequence":8,"kind":"confirmation","summary":"本项目按第二版来"}
  ],
  "confirmation_id": "U6",
  "entry": {
    "question": "长任务怎么交接？",
    "initial_solution": "保存执行摘要",
    "constraints": ["自动记录"],
    "rejected_options": [{"option":"只留摘要","reason":"无法排除已失败的办法"}],
    "conclusion": "交接时自动保留摘要、失败路径和证据位置",
    "acceptance": "confirmed",
    "evidence": "partially_supported",
    "practice": "untested",
    "sources": [
      {"kind":"bookmark","tweet_id":"B1","locator":"text 第一段","claim":"保留执行摘要"},
      {"kind":"user","claim":"自动记录","detail":"本项目的补充条件"}
    ]
  },
  "response_format": "json"
}
```

成功回执示例，ID 由服务端分配。无主对象的事件允许 knowledge_id 和 version 为 null。撤销使用目标事件的 delta 并以 undo_of 区分；撤销新建时返回被撤销的版本，撤销修订时返回新补偿版本。撤销另返回 `undo_of`。`affected` 为本次各类别实际变化数。

```json
{"learning_event_id":"E1","knowledge_id":"K1","version":1,"delta":"create","replayed":false,"affected":{"entries":1,"sources":2,"turns":6}}
```

```json
{"action":"undo","request_id":"R2","session_id":"S2","discussion_id":"D2","scope":"project:demo","target_event_id":"E1","reason":"用户撤销刚才的项目决策"}
```

## 3. 失败和重试

| 错误码 | 处理 |
| --- | --- |
| `IDEMPOTENCY_CONFLICT` | 相同请求键不同载荷，保留原事件。超时重试必须复用原键和内容 |
| `VERSION_CONFLICT` | 当前版本变化，先查 history，重新比较；新决定使用新请求键 |
| `DUPLICATE_ENTRY` | 给出同 scope 的既有 ID，确认是否仅增加一次认可 |
| `SOURCE_NOT_FOUND / SIGNAL_REQUIRED` | 新引用无效或缺少有效用户信号，补证据后再提交 |
| `UNDO_CONFLICT / ALREADY_UNDONE` | 提示后续依赖或既有补偿回执，禁止部分撤销或重复扣减 |

检查失败、锁超时、中途崩溃均不得产生半份结果。写入成功但回执丢失按原键重试。未知提交结果时不得自动换键。相同撤销键重试重放原回执，新键再次撤销同一目标返回 ALREADY_UNDONE，均不再生成补偿版本。
