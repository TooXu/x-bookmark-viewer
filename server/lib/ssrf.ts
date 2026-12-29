import dns from "dns/promises";
import net from "net";

export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith("::ffff:")) return isPrivateIp(v6.slice(7));
  return (
    v6 === "::" ||
    v6 === "::1" ||
    v6.startsWith("fc") ||
    v6.startsWith("fd") ||
    v6.startsWith("fe80")
  );
}

export type UrlSafetyResult =
  | { safe: true }
  | { safe: false; reason: "ssrf" | "dns_error" | "invalid_url"; detail: string };

export async function checkUrlSafety(raw: string): Promise<UrlSafetyResult> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { safe: false, reason: "invalid_url", detail: `无效 URL: '${raw}'` };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return { safe: false, reason: "invalid_url", detail: `不支持的协议 '${u.protocol}'` };
  }

  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const allowLoopbackForTest = process.env.X_ALLOW_LOOPBACK_FOR_TEST === "1";
  if (allowLoopbackForTest && (host === "127.0.0.1" || host === "localhost")) {
    return { safe: true };
  }

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return { safe: false, reason: "ssrf", detail: `禁止访问本机或内网主机 '${host}'` };
  }

  if (net.isIP(host)) {
    if (isPrivateIp(host)) {
      return { safe: false, reason: "ssrf", detail: `禁止访问私网 IP '${host}'` };
    }
    return { safe: true };
  }

  try {
    const addrs = await dns.lookup(host, { all: true });
    if (addrs.length === 0) {
      return { safe: false, reason: "dns_error", detail: `DNS 未解析到任何记录 (${host})` };
    }
    if (addrs.some((a) => isPrivateIp(a.address))) {
      return { safe: false, reason: "ssrf", detail: `域名 '${host}' 解析到私网地址` };
    }
    return { safe: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { safe: false, reason: "dns_error", detail: `DNS 解析失败 (${host}): ${msg}` };
  }
}

export async function isSafeUrl(raw: string): Promise<boolean> {
  return (await checkUrlSafety(raw)).safe;
}

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
}

export interface SafeFetchResponse {
  response: Response;
  finalUrl: string;
}

/**
 * Fetches an external URL while validating EVERY redirect hop against SSRF rules.
 * Distinguishes true SSRF blocks (`SSRF_BLOCKED:`) from DNS failures (`DNS_ERROR:`)
 * and invalid URLs (`INVALID_URL:`).
 */
export async function fetchSafeWithRedirects(
  initialUrl: string,
  options: SafeFetchOptions = {}
): Promise<SafeFetchResponse> {
  const timeoutMs = options.timeoutMs ?? 12_000;
  const maxRedirects = options.maxRedirects ?? 5;
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const safety = await checkUrlSafety(currentUrl);
    if (!safety.safe) {
      if (safety.reason === "ssrf") {
        throw new Error(`SSRF_BLOCKED: ${safety.detail}`);
      }
      if (safety.reason === "dns_error") {
        throw new Error(`DNS_ERROR: ${safety.detail}`);
      }
      throw new Error(`INVALID_URL: ${safety.detail}`);
    }

    const res = await fetch(currentUrl, {
      method: "GET",
      redirect: "manual",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,text/markdown,text/plain;q=0.9,*/*;q=0.5",
        ...(options.headers || {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      // Cancel unread body before following redirect
      void res.body?.cancel().catch(() => {});
      if (!location) {
        throw new Error(`Redirect HTTP ${res.status} without Location header`);
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    return { response: res, finalUrl: currentUrl };
  }

  throw new Error(`Too many redirects (>${maxRedirects})`);
}
