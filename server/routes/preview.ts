import { Router, Request, Response } from "express";
import dns from "dns/promises";
import net from "net";
import { fetchPreview } from "../lib/preview";

const router = Router();

// Reject loopback / private / link-local targets so the preview endpoint
// can't be used to probe the host's internal network (SSRF).
function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith("::ffff:")) return isPrivateIp(v6.slice(7));
  return v6 === "::" || v6 === "::1" || v6.startsWith("fc") || v6.startsWith("fd") || v6.startsWith("fe80");
}

async function isSafeUrl(raw: string): Promise<boolean> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return false;
  try {
    const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
    return addrs.length > 0 && !addrs.some(a => isPrivateIp(a.address));
  } catch {
    return false;
  }
}

router.get("/", async (req: Request, res: Response) => {
  const url = req.query.url as string;
  const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
  if (!url) return res.json({ error: "no url" });
  if (!(await isSafeUrl(url))) return res.json({ error: "不允许访问该地址" });
  const data = await fetchPreview(url, { forceRefresh });
  res.json(data);
});

export default router;
