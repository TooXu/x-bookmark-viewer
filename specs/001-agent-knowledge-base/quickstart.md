# Quickstart & Verification Guide: `001-agent-knowledge-base`

本手册列出构建、测试、接入本地 Agent 与部署验证的标准命令，确保每个阶段交付均可客观复验。

---

## 1. 本地构建与静态检查

```bash
cd /path/to/x-bookmark-viewer

# 1) 全量类型检查 + 前端打包 + MCP 编译（产出 dist/ 与 dist-mcp/）
npm run build

# 2) 仅重新编译 MCP Server
npm run build:mcp

# 3) 检查同步脚本语法
bash -n scripts/vps-sync.sh scripts/sync-bookmarks.sh scripts/pull-from-vps.sh

# 4) 检查 MCP 与新增服务端代码风格
npx eslint mcp/*.ts server/routes/sync-status.ts
```

---

## 2. MCP Stdio 端到端冒烟验证（Phase 1+）

```bash
node --input-type=module - <<'JS'
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["dist-mcp/mcp/index.js"],
});
const client = new Client({ name: "smoke-test", version: "1.0.0" });
await client.connect(transport);

const { tools } = await client.listTools();
console.log("Tools:", tools.map((t) => t.name));

const ov = await client.callTool({ name: "xbookmarks_overview", arguments: {} });
console.log(ov.content[0].text.slice(0, 400));

const res = await client.callTool({
  name: "xbookmarks_search",
  arguments: { query: "Agent 记忆 上下文", limit: 3 },
});
console.log(res.content[0].text.slice(0, 600));

await client.close();
JS
```

**预期通过标准**：
- 无任何非 JSON-RPC 输出混入 `stdout`；
- `listTools()` 返回预期工具集合；
- `xbookmarks_overview` 准确反映本地 `bookmarks.jsonl` 与 `cache/articles/` 数量；
- `xbookmarks_search` 在 `<100ms` 内返回带相关度分数与上下文片段的结果。

---

## 3. 本地 Agent 接入配置参考

> 注意：将 `<NODE_BIN>` 替换为 `which node` 输出的绝对路径，`<REPO_DIR>` 替换为本仓库绝对路径。

### Antigravity CLI (`~/.gemini/config/mcp_config.json`)
```json
{
  "mcpServers": {
    "x-bookmarks": {
      "command": "<NODE_BIN>",
      "args": ["<REPO_DIR>/dist-mcp/mcp/index.js"]
    }
  }
}
```
在 Antigravity CLI 中执行 `/mcp` 查看或重连服务。

### Codex (`~/.codex/config.toml`)
```bash
codex mcp add x-bookmarks -- <NODE_BIN> <REPO_DIR>/dist-mcp/mcp/index.js
codex mcp get x-bookmarks
```

### Claude Code（可选）
```bash
claude mcp add x-bookmarks -- <NODE_BIN> <REPO_DIR>/dist-mcp/mcp/index.js
```

---

## 4. 数据保鲜与检索评测（Phase 2–3）

```bash
# 从 VPS 快速拉取最新文本与长文缓存（跳过 3GB+ 媒体）
npm run pull:vps

# [Phase 2] Mac ↔ VPS 行级 LWW 合并个人笔记/标签/合集
npm run sync:knowledge

# [Phase 3] 批量归档非 X 外链正文（带 SSRF 校验）
npm run prefetch:webpages -- --limit 30

# [Phase 3] 增量更新本地向量索引（通过环境变量选择 Ollama 或 API）
X_EMBED_PROVIDER=ollama X_EMBED_MODEL=bge-m3 npm run build:embeddings

# [Phase 2/3] 运行固定检索评测集，输出 Recall@5 与 MRR
npm run eval:retrieval
```

---

## 5. 隐私与公开仓库推送前必检

推送到公开 GitHub 仓库前，务必确认工作区与提交中不含本机用户名、私有域名或凭证：

```bash
git diff origin/main | grep -iE "(auth_token|ct0=|Bearer |gho_|sk-|/Users/[^/]+/)" || echo "CLEAN"
```

## 6. 私人语料验收

用本机 Ollama 拉取 `qwen3-embedding:0.6b`，将 `X_EMBED_PROVIDER=ollama` 和 `X_EMBED_MODEL=qwen3-embedding:0.6b` 写入未跟踪的 `.env.local`。执行 `npm run build:embeddings`，再次执行时未变化的分块应全部命中缓存。使用 `npm run build:embeddings -- --status` 核对模型与数量。

在仓库外的数据目录创建权限 700 的 `evals/`，将至少 15 道预先标注的问题作为 JSON 数组放在 `evals/knowledge-eval.json`。每项含 `category`、`query`、非空 `expectedIds: string[]`、可选 `forbiddenIds: string[]`。先固定题目和标注，调参与验收用例分开。模型服务仅允许回环地址，不使用真实语料运行合成测试。

运行 `npm run eval:private`，逐题首次命中名次按原题序保存在同目录 `retrieval-report.json`，控制台只输出分组指标。沿用合成集定义，Recall@5 统计前五条中命中任一标注来源的问题比例，MRR@10 对十名外的结果记零。四组共用原文向量，关闭摘要时重新计算词频。出现禁入命中、无向量或模型失败时命令非零退出。
