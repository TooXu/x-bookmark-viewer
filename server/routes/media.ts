import express, { Router } from "express";
import { MEDIA_DIR } from "../lib/media-map";

const router = Router();

// Serve cached local media files (images, avatars, mp4 videos with Range support)
router.use(
  "/",
  express.static(MEDIA_DIR, {
    maxAge: "30d",
    immutable: true,
    dotfiles: "deny",
    fallthrough: false,
  })
);

router.use((_err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  void _next;
  res.status(404).json({ error: "Media file not found" });
});

export default router;
