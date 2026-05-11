import { Router, Request, Response } from "express";
import { fetchXArticle, hasCookies } from "../lib/article-fetcher";

const router = Router();

router.get("/", async (req: Request, res: Response) => {
  const url = req.query.url as string;
  if (!url) return res.json({ error: "no url" });

  if (!hasCookies()) {
    return res.json({
      error: "No cookies. Create ~/.bookmark-viewer-cookies with: ct0=YOUR_CT0; auth_token=YOUR_AUTH_TOKEN",
    });
  }

  const data = await fetchXArticle(url);
  res.json(data);
});

export default router;
