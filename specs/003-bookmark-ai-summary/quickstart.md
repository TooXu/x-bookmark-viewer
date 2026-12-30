# Quickstart & Deployment Guide: 003-bookmark-ai-summary

## 1. 本地配置 API Key（绝不入库）

在仓库根目录创建 `.env.local`（已被 `.gitignore` 的 `*.local` 规则忽略）：

```bash
GEMINI_API_KEY=你的_Google_AI_Studio_API_Key
# 可选：指定你想使用的最新 Gemini 模型（默认优先尝试 gemini-helium，若 404 自动降级到 gemini-flash-latest / gemini-2.5-flash）
# X_SUMMARY_MODEL=gemini-flash-latest
# X_SUMMARY_MULTIMODAL=1
```

> 本地网络位于中国大陆时，服务会自动复用环境变量 `HTTPS_PROXY` / `https_proxy`，macOS 未设置时默认回退 `http://127.0.0.1:7898` 代理访问 Google AI Studio。

## 2. 本地启动与验证

```bash
# 1) 查看当前配置的模型与覆盖率
npm run summarize:bookmarks -- --status

# 2) 探测当前 API Key 实际可用的 Gemini 模型列表（含最新 Gemini 4 / Flash / Pro）
npm run summarize:bookmarks -- --list-models

# 3) 对最新 3 条收藏试跑 AI 多模态总结（带图片）
npm run summarize:bookmarks -- --limit 3

# 4) 启动本地前后端验证页面交互
npm run dev:all
# 访问 http://localhost:5173 ，在卡片或展开详情中点击「AI 总结」
```

## 3. 自动化离线回归测试

```bash
npm run build
npm run test:ai-summary
bash -n scripts/*.sh
```

## 4. 一键部署到远端 VPS

### 4.1 首次在 VPS 上配置 systemd 环境变量（一次性）

在 VPS 上创建 systemd drop-in（权限 `600`，严禁写入仓库目录）：

```bash
ssh <your-vps-host> 'sudo mkdir -p /etc/systemd/system/x-bookmark-viewer.service.d && sudo tee /etc/systemd/system/x-bookmark-viewer.service.d/ai-summary.conf >/dev/null <<EOF
[Service]
Environment="GEMINI_API_KEY=<YOUR_GOOGLE_AI_STUDIO_API_KEY>"
Environment="X_SUMMARY_MODEL=gemini-flash-latest"
Environment="X_SUMMARY_MULTIMODAL=1"
EOF
sudo chmod 600 /etc/systemd/system/x-bookmark-viewer.service.d/ai-summary.conf
sudo systemctl daemon-reload'
```

如需在定时同步后自动总结新收藏，在 VPS 同步环境或 cron 中增加 `X_AUTO_SUMMARY=1 SUMMARY_LIMIT=10`。

### 4.2 执行部署脚本

```bash
# 默认读取环境变量 VPS_HOST（默认 vps）与 VPS_APP_DIR（默认 /home/ubuntu/x-bookmark-viewer）
VPS_HOST=vps npm run deploy:vps
```

脚本会自动同步代码（排除 `.env.local`、`node_modules`、本地数据）、在远端执行 `npm run build`、重启 `x-bookmark-viewer.service` 并校验 `/api/stats` 与 `/api/ai-summary/status`。

## 5. 分批回填与限额保护

先用 `--dry-run` 确认范围，抽检 10 条的输入来源、摘要事实、要点及关键词，再按批次运行。使用 `X_SUMMARY_INCLUDE_VIDEO=0` 禁用视频上传，`X_SUMMARY_STOP_ON_QUOTA=1` 令首次 Gemini 429 立即中止请求与后续队列，退出码 2。保留已落库结果，恢复时不传 `--force`。不得把逐条输出、私有题集或密钥放进公开仓库。
