import express from "express";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";
import { loadBookmarks } from "./lib/loader";
import bookmarksRouter from "./routes/bookmarks";
import statsRouter from "./routes/stats";
import previewRouter from "./routes/preview";
import articleRouter from "./routes/article";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 8744;

app.use(cors());
app.use(express.json());

app.use("/api/bookmarks", bookmarksRouter);
app.use("/api/stats", statsRouter);
app.use("/api/preview", previewRouter);
app.use("/api/article-content", articleRouter);

// Serve Vite build in production
const distPath = path.resolve(__dirname, "../dist");
if (process.env.NODE_ENV === "production") {
  app.use(express.static(distPath));
  app.get("/*splat", (_req, res) => {
    res.sendFile(path.join(distPath, "index.html"));
  });
}

const bms = loadBookmarks();
console.log(`Loaded ${bms.length} bookmarks`);

app.listen(PORT, "127.0.0.1", () => {
  console.log(`\n  X Bookmarks Viewer  →  http://localhost:${PORT}\n`);
});
