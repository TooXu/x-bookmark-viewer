import { Router, Request, Response } from "express";
import { fetchPreview } from "../lib/preview";

const router = Router();

router.get("/", async (req: Request, res: Response) => {
  const url = req.query.url as string;
  if (!url) return res.json({ error: "no url" });
  const data = await fetchPreview(url);
  res.json(data);
});

export default router;
