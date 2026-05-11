import { Router, Request, Response } from "express";
import { loadBookmarks } from "../lib/loader";

const router = Router();

router.get("/", (req: Request, res: Response) => {
  const bms = loadBookmarks();
  const q = (req.query.q as string || "").toLowerCase().trim();
  const dateFrom = req.query.from as string || "";
  const dateTo = req.query.to as string || "";
  const author = (req.query.author as string || "").toLowerCase().trim();
  const page = Math.max(1, parseInt(req.query.page as string) || 1);
  const limit = Math.min(50, Math.max(5, parseInt(req.query.limit as string) || 20));

  let filtered = bms;

  if (q) {
    filtered = filtered.filter(b =>
      b.text.toLowerCase().includes(q) ||
      b.authorHandle.toLowerCase().includes(q) ||
      b.authorName.toLowerCase().includes(q) ||
      b.url.toLowerCase().includes(q)
    );
  }
  if (dateFrom) filtered = filtered.filter(b => b.date >= dateFrom);
  if (dateTo) filtered = filtered.filter(b => b.date <= dateTo);
  if (author) {
    filtered = filtered.filter(b =>
      b.authorHandle.toLowerCase().includes(author) ||
      b.authorName.toLowerCase().includes(author)
    );
  }

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const start = (page - 1) * limit;
  const items = filtered.slice(start, start + limit);

  res.json({ items, total, page, totalPages, limit });
});

export default router;
