import express, { NextFunction, Request, Response } from "express";
import cors from "cors";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { loadLocalEnv } from "./lib/env-loader";
loadLocalEnv();
import { loadBookmarks } from "./lib/loader";
import { isLearningEnabled, isLearningUiEnabled } from "./lib/knowledge-store";
import bookmarksRouter from "./routes/bookmarks";
import knowledgeRouter from "./routes/knowledge";
import aiSummaryRouter from "./routes/ai-summary";
import learningRouter from "./routes/learning";
import statsRouter from "./routes/stats";
import previewRouter from "./routes/preview";
import articleRouter from "./routes/article";
import webpageRouter from "./routes/webpage";
import mediaRouter from "./routes/media";
import syncStatusRouter from "./routes/sync-status";
import mcpRouter, { isRemoteMcpEnabled, resolveMcpAuthTokens, resolveMcpReadonlyTokens } from "./routes/mcp";
import { isMcpOAuthEnabled } from "./lib/mcp-oauth-store";
import { getOAuthOwnerMode, oauthRouter, wellKnownRouter } from "./routes/oauth";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 8744;
const HOST = process.env.HOST || "127.0.0.1";

// Disable permissive CORS on /api/learning per 002 privacy contract
app.use("/api", (req: Request, res: Response, next: NextFunction) => {
  if (req.path.startsWith("/learning")) {
    next();
    return;
  }
  cors()(req, res, next);
});
app.use(express.json({ limit: "1mb" }));

// Return JSON-RPC parse error instead of HTML if malformed JSON hits /mcp
app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  if (
    isRemoteMcpEnabled() &&
    req.path === "/mcp" &&
    err &&
    typeof err === "object" &&
    "type" in err &&
    (err as { type?: string }).type === "entity.parse.failed"
  ) {
    res.status(400).json({
      jsonrpc: "2.0",
      error: { code: -32700, message: "Parse error: Invalid JSON" },
      id: null,
    });
    return;
  }
  next(err);
});

app.use("/api/bookmarks", bookmarksRouter);
app.use("/api/knowledge", knowledgeRouter);
app.use("/api/ai-summary", aiSummaryRouter);
if (isLearningEnabled() && isLearningUiEnabled()) {
  app.use("/api/learning", learningRouter);
}
app.use("/api/stats", statsRouter);
app.use("/api/preview", previewRouter);
app.use("/api/article-content", articleRouter);
app.use("/api/webpage-content", webpageRouter);
app.use("/api/media", mediaRouter);
app.use("/api/sync-status", syncStatusRouter);

if (isRemoteMcpEnabled()) {
  const oauthEnabled = isMcpOAuthEnabled();
  if (oauthEnabled) {
    app.use("/.well-known", wellKnownRouter);
    app.use("/oauth", oauthRouter);
  }
  app.use("/mcp", mcpRouter);
  const authCount = resolveMcpAuthTokens().length;
  const readonlyCount = resolveMcpReadonlyTokens().length;
  const oauthTag = oauthEnabled ? `on(${getOAuthOwnerMode()})` : "off";
  console.log(
    `Remote MCP Streamable HTTP mounted at /mcp (learning=${isLearningEnabled() ? "on" : "off"}, auth=${authCount > 0 ? `configured(${authCount})` : "MISSING-FAIL-CLOSED"}, readonlyToken=${readonlyCount > 0 ? `configured(${readonlyCount})` : "off"}, oauth=${oauthTag})`
  );
}

// Serve Vite build in production (single-port mode)
const distPath = path.resolve(__dirname, "../dist");
if (process.env.NODE_ENV === "production") {
  if (!fs.existsSync(path.join(distPath, "index.html"))) {
    console.warn("dist/index.html not found — run `npm run build` before production start");
  }
  app.use(
    express.static(distPath, {
      maxAge: "7d",
      setHeaders: (res, filePath) => {
        if (filePath.endsWith("index.html")) {
          res.setHeader("Cache-Control", "no-cache");
        }
      },
    })
  );
  app.get("/*splat", (_req, res) => {
    res.sendFile(path.join(distPath, "index.html"));
  });
}

const bms = loadBookmarks();
console.log(`Loaded ${bms.length} bookmarks`);

app.listen(PORT, HOST, () => {
  const mode = process.env.NODE_ENV === "production" ? "production" : "dev-api";
  console.log(`\n  X Bookmarks Viewer (${mode})  →  http://${HOST === "127.0.0.1" ? "localhost" : HOST}:${PORT}\n`);
});
