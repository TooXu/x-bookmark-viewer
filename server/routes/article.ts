import { Router, Request, Response } from "express";
import { fetchXArticle } from "../lib/article-fetcher";

const router = Router();

router.get("/", async (req: Request, res: Response) => {
  const url = (req.query.url as string) || "";
  const tweetId = (req.query.tweetId as string) || undefined;
  const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";

  if (!url && !tweetId) return res.json({ error: "no url" });

  // fetchXArticle checks disk cache first before requiring cookies
  const data = await fetchXArticle(url, tweetId, { forceRefresh });
  res.json(data);
});

export default router;
