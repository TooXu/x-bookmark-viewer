import express from "express";
import cors from "cors";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { loadBookmarks } from "./lib/loader";
import bookmarksRouter from "./routes/bookmarks";
import statsRouter from "./routes/stats";
import previewRouter from "./routes/preview";
import articleRouter from "./routes/article";
import mediaRouter from "./routes/media";
import syncStatusRouter from "./routes/sync-status";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 8744;
const HOST = process.env.HOST || "127.0.0.1";

app.use(cors());
app.use(express.json());

app.use("/api/bookmarks", bookmarksRouter);
app.use("/api/stats", statsRouter);
app.use("/api/preview", previewRouter);
app.use("/api/article-content", articleRouter);
app.use("/api/media", mediaRouter);
app.use("/api/sync-status", syncStatusRouter);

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
