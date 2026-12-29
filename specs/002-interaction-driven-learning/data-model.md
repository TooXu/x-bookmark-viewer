# 数据模型 · 002

[001 数据模型](../001-agent-knowledge-base/data-model.md) · [写入契约](contracts/xbookmarks-learn.md) · [历史契约](contracts/xbookmarks-history.md)

## 1. 存储边界

沿用 `~/.fieldtheory/bookmarks/knowledge.db` 与 001 的单一迁移序列、WAL 和事务管理。所有表均为规划。以下表只属于本机，不能凭列名或时间戳自动加入同步。001 的 `bookmark_annotations`、`note_revisions`、标签、合集、向量与 Digest 保持各自语义。

标识均为不含个人信息的 TEXT，时间为服务端 UTC ISO-8601，序号为 INTEGER。必填列除标注 `?` 外不得为空。枚举、范围和数组上限服从契约。JSON 列写入前校验结构。可变业务行有 `created_at / updated_at / deleted_at?`，历史与事件只追加，含 `created_at`。开启外键，禁止因日志清理级联删除知识。

## 2. 标识与关系

| 标识 | 分配者与生命周期 |
| --- | --- |
| `session_id` | 宿主或 Agent 传入（缺省时服务端按当前 MCP 实例默认会话标识兜底，不强迫 LLM 手工维护） |
| `discussion_id` | 宿主或服务端在首次检索/写入时自动生成并返回，后续追问可续传关联；换题则不传或换新 ID |
| `interaction_id` | 服务端默认自动生成，调用方显式传入时校验唯一性；缺失时也能完整留痕 |
| `request_id` | **调用方为一次逻辑写入生成的幂等键**（重试必须复用原键，不交给服务端自动生成以防响应丢失写重） |
| `learning_event_id` | 服务端给每次成功写入的永久回执。撤销生成新事件，引用原事件 |
| `knowledge_id / version` | 跨会话稳定的知识对象及单调递增版本号。复用时引用确切版本 |

一个会话可有多个讨论，一个讨论可影响多条知识，同一知识可经多次讨论修订。一个事件至多更新一个主知识对象，可关联多条来源及辅助变化。ID 绑定不符拒绝关联，不做时间窗口聚类。

## 3. P0 表及索引

| 表 | 主键、主要列与约束 | 索引 / 用途 |
| --- | --- | --- |
| `discussions` | `discussion_id` 主键，`session_id, scope, coverage`。范围创建后不可变 | `(session_id, updated_at)`；coverage 取 `tools_only / summarized / host_verified` |
| `interaction_logs` | `interaction_id` 主键，`discussion_id?` 外键，`sequence?, kind, payload_json, created_at, expires_at`。空讨论仅允许独立工具轨迹 | `(discussion_id, sequence)` 唯一，有讨论必有序号，孤立事件无序号、`expires_at` |
| `learning_events` | `learning_event_id` 主键，`request_id` 唯一，`request_fingerprint, discussion_id, action, delta, receipt_json, turn_ids_json, signal_ids_json, undo_of?`。讨论外键；`undo_of` 自引用且非空唯一 | `(discussion_id, created_at)`；回执只含 ID、计数、版本与状态。两个有序 ID 列表分别保存本次提交的片段与实际采用的用户信号（含 confirmation_id）。校验信号复用时计入所有成功的主变更，撤销不恢复信号资格。日志到期后只保留标识，不级联删事件 |
| `knowledge_entries` | `knowledge_id` 主键，`scope, topics_json, current_version, head_event_id`。生效内容取当前版本，撤销新建时软删除 | `(scope, deleted_at, updated_at)`；`topics_json` 为领域主题标签数组，与访问范围 `scope` 正交 |
| `knowledge_revisions` | `(knowledge_id, version)` 主键，`learning_event_id, previous_version?, snapshot_json, reason`。关联条目、事件及同条前版 | `learning_event_id`、同对象版本唯一；首版从 1 开始 |
| `knowledge_sources` | `(knowledge_id, version, ordinal)` 主键，版本复合外键，`kind, tweet_id?, author_handle?, url?, locator?, claim, detail?` | `(tweet_id, knowledge_id, version)`；外部 tweet ID 只作逻辑引用 |
| `learning_changes` | `(learning_event_id, object_type, object_id)` 主键，`previous_effective_event_id?, before_ref?, after_ref` 指向版本或辅助对象快照，首次创建前值为空 | `(object_type, object_id, learning_event_id)`；记录受影响的可变对象，支撑撤销 |

- 工具 payload 保存调用类型、脱敏查询（至多 256 字符）、过滤类别、实际返回 ID 或读取 ID、页偏移、总数、结果状态和耗时。类别区分 `search / browse / get`。不复制推文、整段 Prompt、密钥、文件路径或原始工具输出。可识别敏感查询只记类别和数量。
- 讨论 payload 采用 [learn 的 turns](contracts/xbookmarks-learn.md)，只留必要的用户可见摘要。`coverage` 表示已知证据，只有宿主能校验完整轮次时才用 `host_verified`。超过日志保留期要标示明细可能不全。
- 版本快照保存完整的 `entry`（来源由同版本 sources 表承载）、变化原因、采纳范围和证据，不靠旧日志重建。被拒方案存于相应版本中，不能自动给原推负分。待决冲突存为关联当前版本的 `conflict` 事件与 changes 中的候选快照（after_ref 指向该候选，候选随事件以可选 candidate_json 保存），历史可查，不能直接替换现行版本。
- 来源类型为 `bookmark / user / discussion / experiment / external / inference`。原推必须在提交时解析出 ID、作者、URL 与支持位置；非原推须注明依据及其限制。来源后续失效保留版本和标识，标记 `unavailable`，不伪造当前正文。存储的是与结论相关的必要描述。

## 4. 状态、增量与修订

| 维度 | 允许值 | 解释 |
| --- | --- | --- |
| 用户态度 `acceptance` | `pending / confirmed / rejected` | 只针对该判断及范围。已否定的条目仅作避坑提示 |
| 证据 `evidence` | `unverified / partially_supported / supported / verified` | 有书签不代表核实。`verified` 需有可追查的核验方法与结果 |
| 实践 `practice` | `untested / succeeded / failed` | 记录本人明确反馈或实际实验，不从赞同推断成功 |
| 版本效力 | `current / superseded / withdrawn` | 由当前指针、软删除与撤销事件派生，不回写旧快照 |
| 适用范围 `scope` | `global` 或 `project:<代号>` | 仅控制访问边界：`global` 在本机所有授权会话可见，`project:*` 仅在对应项目可见 |
| 领域主题 `topics` | 字符串数组（0–8 项，如 `["agent-memory", "sqlite"]`） | 与 `scope` 正交，描述所属知识领域，不阻断普通会话按内容相关性召回 |

| delta | 何时执行 | 生效结果 |
| --- | --- | --- |
| `create` | 同范围无对应条目 | 创建 v1 |
| `reinforce` | 同一结论再次获明确认可 | 新增佐证事件，不复制正文、不提升证据等级 |
| `extend` | 增加条件、来源或实践结果 | 新快照 v+1 |
| `correct` | 修正明确错误、记录否定 | 新快照 v+1，说明错因 |
| `supersede` | 用户明确采用替代方案 | 同一 knowledge_id 下新快照 v+1，记录旧方案和替代理由 |
| `conflict` | 同条件出现矛盾且用户还未裁定 | 仅记录候选与争议，默认召回带风险标记 |
| `no_change` | 无新内容或只记录过程 | 无主版本变化，不能当一次认可 |

同 scope 内以规范化问题和结论（Unicode NFC、首尾及连续空白归一）检测完全重复。重复 create 返回已有 ID 供显式 reinforce；内容相同但证据或实践发生变化时改用 extend。范围不同可并存。冲突候选仅在所指版本仍为当前且未撤销时显示；确认后以新版本明确解决，历史保留；撤销修订恢复前一有效事件时，按有效事件的原始版本重新关联仍未处理的争议。旧版的实践结果不得自动赋给内容已变的新版本。

## 5. 写入、并发与撤销

1. 检查本机启用态、讨论归属与隐私策略。规范化完整语义请求生成指纹，不包含返回格式。相同 request_id 同指纹返回原回执并标示重放，异文拒绝。重放优先于当前版本检查，不会复活已撤销事件。
2. 在同一写事务内复查幂等键、信号是否被占用、范围、引用完整性及目标当前版本；写事件、交互、版本、来源、辅助变化、回执。记录前后引用，更新读视图版本标记，任一失败全部回滚。record 只影响本次新增片段的可用性，撤销后在历史标记失效；已有主变更使用其信号时先处理依赖。短期工具轨迹是独立事件，允许先于 learn 存在。
3. 提交后其他进程下次查询检查共享版本标记，缓存过旧时直接读库。不得用只监测上游文件的刷新机制判断个人知识是否更新。
4. 撤销检查所有受影响目标。锁内比较每个对象的有效事件 ID 与未撤销的依赖，不能只比较快照内容或版本。只要任一已有后续依赖或有效事件不再是原事件，整体返回 `UNDO_CONFLICT` 和冲突 ID。先撤销依赖或另作修订；不自动连锁删除。独立事件互不阻塞。
5. 通过检查后写入补偿事件。新建条目被撤销则软删除；修订被撤销则复制前一快照和来源为新版本，版本号不倒退。每个对象的有效事件指针恢复到 previous_effective_event_id，补偿事件仅保留为审计和新版本来源。佐证、冲突、反馈、计数和关联排除已撤销影响。不可撤销补偿事件，重复撤销不得再次计数。撤销保留审计事实，不等同隐私清除。

## 6. P1 扩展与生命周期

| 对象 | 约束与查询 |
| --- | --- |
| `user_preferences` | `id, scope, key, value, reason, learning_event_id`；有效 `(scope,key)` 唯一，更具体范围优先，撤销可恢复前值 |
| `query_aliases` | `id, scope, intent, term, expansion, relation, learning_event_id`；按前五个业务字段去重，关系分同义、相关和处理手段 |
| `retrieval_feedback` | `id, scope, intent, tweet_id, direction, reason, learning_event_id`；同事件同意图同来源最多一次，按作用域和意图聚合 |
| 原推回链 | 联结当前版本与来源，按知识 ID 去重；历史引用与有效引用分开统计，不向 001 的批注、标签或 Digest 追加文本 |

本地短期日志默认保留 30 天，清理只删过期轨迹和无依赖的空讨论，保留长期事件、关联讨论及有效知识，清理任务可重入且单实例。关闭学习不删除历史。显式清除全部 002 数据须本机确认范围，按依赖顺序清除事件、日志、关联、快照和派生缓存，保留 001 表并让旧客户端请求失效。清除时停用学习并废止旧宿主授权，重新启用须重新绑定会话且禁止补投旧队列。清除为逻辑层保证，不承诺抹除用户自行保留的备份。
