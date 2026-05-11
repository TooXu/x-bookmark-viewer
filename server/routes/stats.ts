import { Router, Request, Response } from "express";
import { loadBookmarks } from "../lib/loader";

const router = Router();

router.get("/", (_req: Request, res: Response) => {
  const bms = loadBookmarks();

  const byDate: Record<string, number> = {};
  const byDomain: Record<string, number> = {};
  const byAuthor: Record<string, number> = {};
  let totalLikes = 0;

  for (const b of bms) {
    byDate[b.date] = (byDate[b.date] || 0) + 1;
    byDomain[b.domain] = (byDomain[b.domain] || 0) + 1;
    const key = `${b.authorHandle} | ${b.authorName}`;
    byAuthor[key] = (byAuthor[key] || 0) + 1;
    totalLikes += b.engagement.likes;
  }

  const sortByValue = (obj: Record<string, number>) =>
    Object.entries(obj).sort((a, b) => b[1] - a[1]);

  res.json({
    total: bms.length,
    byDate: Object.fromEntries(Object.entries(byDate).sort()),
    byDomain: sortByValue(byDomain).slice(0, 20),
    byAuthor: sortByValue(byAuthor).slice(0, 15),
    totalLikes,
  });
});

export default router;
