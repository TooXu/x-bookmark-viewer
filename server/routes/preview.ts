import { Router, Request, Response } from "express";
import { fetchPreview } from "../lib/preview";
import { isSafeUrl } from "../lib/ssrf";

const router = Router();

router.get("/", async (req: Request, res: Response) => {
  const url = req.query.url as string;
  const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
  if (!url) return res.json({ error: "no url" });
  if (!(await isSafeUrl(url))) return res.json({ error: "不允许访问该地址" });
  const data = await fetchPreview(url, { forceRefresh });
  res.json(data);
});

export default router;
