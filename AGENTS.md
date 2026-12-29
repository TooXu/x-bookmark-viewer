# AGENTS.md — X Bookmarks Viewer & Knowledge Base

> 本文件仅保留项目核心事实与开发约束（遵循 `<200 行` 事实原则）；详细架构设计与任务规范见 `specs/`。

## 项目概览

- **定位**：自托管的 X (Twitter) 书签浏览器 + 本地 AI Agent 可连接的个人知识库（MCP Server）。
- **技术栈**：
  - Frontend: React 19 + TypeScript + Vite 8 + Tailwind CSS v4 + Recharts + Lucide
  - Backend: Express 5 + TypeScript (`tsx` 运行，生产态单端口 `:8744` 同时提供 API 与 `dist/` 静态资源)
  - MCP Server: `@modelcontextprotocol/sdk` + `zod`（Stdio 传输，编译产物 `dist-mcp/mcp/index.js`）
  - 数据源（上游只读）: `~/.fieldtheory/bookmarks/bookmarks.jsonl`、`media/`、`cache/{articles,previews,ocr}/`
  - 知识叠加层（Phase 2 规划）: `~/.fieldtheory/bookmarks/knowledge.db`（SQLite）

## 目录结构

- `src/` — React 前端（Feed、筛选条、统计面板、同步状态徽章）
- `server/` — Express API（`lib/` 数据加载/搜索/主题/缓存/媒体映射，`routes/` API 路由）
- `mcp/` — 本地 Stdio MCP Server（`index.ts`、`knowledge.ts`、`sync.ts`）
- `scripts/` — 同步与运维脚本（`vps-sync.sh`、`sync-bookmarks.sh`、`pull-from-vps.sh`、`prefetch-articles.ts`、`verify_sync_coverage.py`）
- `specs/` — Spec-Driven Development 规范文档（见 `specs/constitution.md` 与 `specs/README.md`）

## 常用命令

- `npm run dev:all` — 本地启动后端 (`:8744`) + Vite 前端 (`:5173`)
- `npm run build` — 全量检查与构建（前端 TS + 服务端严格 TS + MCP 编译 + Vite 打包）
- `npm run build:mcp` — 仅编译 MCP Server 到 `dist-mcp/`
- `npm run mcp` — 以 stdio 模式启动 MCP Server（`node dist-mcp/mcp/index.js`）
- `npm run pull:vps` — 从 VPS 拉取最新书签、索引与缓存到本机（加 `--with-media` 含媒体）

## 开发红线

1. **严禁修改 `bookmarks.jsonl` 格式或直接写入它**；个人笔记/标签/向量等一律落在独立存储层。
2. **Stdio MCP 严禁向 `stdout` 打印日志**（所有调试日志走 `console.error`）。
3. **本仓库为公开仓库**：禁止提交本机用户名绝对路径、私人域名、VPS IP、Cookie、Token 或真实书签数据。
4. 改动后端、MCP 或脚本后，必须通过 `npm run build` 及 `bash -n scripts/*.sh`。
5. 涉及架构调整、新增 MCP 工具或新增存储表时，必须先对照并更新 `specs/` 对应文档。
