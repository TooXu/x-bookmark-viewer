import crypto from "crypto";
import express, { Request, Response, Router } from "express";
import type { McpAccessLevel } from "../../mcp/server.js";
import {
  createAuthorizationCode,
  exchangeAuthorizationCode,
  exchangeRefreshToken,
  getOAuthClient,
  isMatchingResource,
  listOAuthTokens,
  normalizeResourceUri,
  OAuthError,
  registerOAuthClient,
  revokeOAuthFamily,
  revokeOAuthTokenByValue,
  verifyCloudflareAccessJwt,
} from "../lib/mcp-oauth-store.js";

const RATE_WINDOW_MS = 10 * 60 * 1000;
const MAX_REGISTER_PER_WINDOW = 20;
const MAX_TOKEN_FAILS_PER_WINDOW = 30;
const CSRF_COOKIE_NAME = "xbm_oauth_csrf";
const CSRF_SECRET = crypto.randomBytes(32);

const registerRateByIp = new Map<string, number[]>();
const tokenFailRateByIp = new Map<string, number[]>();

function isLoopback(addr: string | undefined): boolean {
  if (!addr) return false;
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

function getClientIp(req: Request): string {
  const peer = req.socket?.remoteAddress;
  if (isLoopback(peer)) {
    const cfIp = req.header("cf-connecting-ip")?.trim();
    if (cfIp) return cfIp;
  }
  return peer || req.ip || "unknown";
}

function checkAndRecordRate(map: Map<string, number[]>, ip: string, max: number, recordNow: boolean): boolean {
  const now = Date.now();
  const list = map.get(ip) || [];
  while (list.length > 0 && now - list[0] > RATE_WINDOW_MS) list.shift();
  if (list.length >= max) {
    map.set(ip, list);
    return true;
  }
  if (recordNow) {
    list.push(now);
    map.set(ip, list);
  }
  return false;
}

export function getMcpPublicOrigin(req: Request): string {
  const configured = (process.env.X_MCP_PUBLIC_ORIGIN || "").trim().replace(/\/+$/, "");
  if (configured) return configured;
  const proto = req.header("x-forwarded-proto")?.split(",")[0]?.trim() || req.protocol || "http";
  const host = req.header("host")?.trim() || "127.0.0.1:8744";
  return `${proto}://${host}`;
}

export function getExpectedMcpResource(req: Request): string {
  return `${getMcpPublicOrigin(req)}/mcp`;
}

export function getOAuthOwnerMode(): "cf-jwt" | "local-dev" | "unconfigured" {
  const teamDomain = (process.env.X_MCP_OAUTH_CF_TEAM_DOMAIN || "").trim();
  const aud = (process.env.X_MCP_OAUTH_CF_AUD || "").trim();
  if (teamDomain && aud) return "cf-jwt";
  const allowLocal = (process.env.X_MCP_OAUTH_ALLOW_LOCAL_DEV || "").trim().toLowerCase();
  if (allowLocal === "1" || allowLocal === "true") return "local-dev";
  return "unconfigured";
}

function parseCookies(req: Request): Record<string, string> {
  const header = req.header("cookie") || "";
  const out: Record<string, string> = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function issueCsrfToken(res: Response, isHttps: boolean): string {
  const nonce = crypto.randomBytes(24).toString("hex");
  const sig = crypto.createHmac("sha256", CSRF_SECRET).update(nonce).digest("hex");
  const combined = `${nonce}.${sig}`;
  const attrs = [
    `${CSRF_COOKIE_NAME}=${encodeURIComponent(combined)}`,
    "Path=/oauth",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=600",
  ];
  if (isHttps) attrs.push("Secure");
  res.setHeader("Set-Cookie", attrs.join("; "));
  return combined;
}

function verifyCsrfToken(req: Request, submittedToken: string): boolean {
  const cookies = parseCookies(req);
  const cookieToken = cookies[CSRF_COOKIE_NAME] || "";
  if (!cookieToken || !submittedToken || cookieToken !== submittedToken) return false;
  const [nonce, sig] = cookieToken.split(".");
  if (!nonce || !sig) return false;
  const expectedSig = crypto.createHmac("sha256", CSRF_SECRET).update(nonce).digest("hex");
  const a = Buffer.from(sig, "utf-8");
  const b = Buffer.from(expectedSig, "utf-8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function authenticateOwner(
  req: Request
): Promise<{ ok: true; email: string } | { ok: false; status: number; message: string }> {
  const teamDomain = (process.env.X_MCP_OAUTH_CF_TEAM_DOMAIN || "").trim();
  const expectedAud = (process.env.X_MCP_OAUTH_CF_AUD || "").trim();
  const expectedEmail = (process.env.X_MCP_OAUTH_OWNER_EMAIL || "").trim() || undefined;
  const jwksUrlOverride = (process.env.X_MCP_OAUTH_CF_JWKS_URL || "").trim() || undefined;

  if (teamDomain && expectedAud) {
    const jwt = req.header("cf-access-jwt-assertion")?.trim() || parseCookies(req)["CF_Authorization"] || "";
    if (!jwt) {
      return {
        ok: false,
        status: 403,
        message: "Cloudflare Access authentication required (missing Cf-Access-Jwt-Assertion)",
      };
    }
    const verified = await verifyCloudflareAccessJwt(jwt, {
      teamDomain,
      expectedAud,
      expectedEmail,
      jwksUrlOverride,
    });
    if (!verified.ok) {
      return { ok: false, status: 403, message: verified.reason };
    }
    return { ok: true, email: verified.email };
  }

  const allowLocal = (process.env.X_MCP_OAUTH_ALLOW_LOCAL_DEV || "").trim().toLowerCase();
  if ((allowLocal === "1" || allowLocal === "true") && isLoopback(req.socket?.remoteAddress)) {
    return { ok: true, email: "local-dev@localhost" };
  }

  return {
    ok: false,
    status: 403,
    message:
      "OAuth owner authentication is not configured (set X_MCP_OAUTH_CF_TEAM_DOMAIN and X_MCP_OAUTH_CF_AUD)",
  };
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderHtmlPage(title: string, bodyHtml: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
      background: #0b1020; color: #e2e8f0; padding: 24px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .card {
      width: 100%; max-width: 560px; background: #131a2e; border: 1px solid #26324f;
      border-radius: 14px; padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,0.45);
    }
    .wide { max-width: 820px; }
    h1 { margin: 0 0 8px; font-size: 20px; color: #f8fafc; }
    .sub { margin: 0 0 20px; font-size: 13px; color: #94a3b8; line-height: 1.5; }
    .meta { background: #0d1426; border: 1px solid #1e293b; border-radius: 10px; padding: 14px 16px; margin-bottom: 18px; font-size: 13px; }
    .meta div { margin: 6px 0; word-break: break-all; }
    .meta strong { color: #94a3b8; font-weight: 500; margin-right: 6px; }
    .option {
      display: block; background: #0d1426; border: 1px solid #26324f; border-radius: 10px;
      padding: 12px 14px; margin-bottom: 10px; cursor: pointer;
    }
    .option:hover { border-color: #3b82f6; }
    .option input { margin-right: 8px; }
    .option .desc { display: block; margin-left: 22px; margin-top: 4px; font-size: 12px; color: #94a3b8; }
    .actions { display: flex; gap: 10px; margin-top: 20px; }
    button {
      flex: 1; padding: 11px 16px; border-radius: 9px; border: none; font-size: 14px; font-weight: 600; cursor: pointer;
    }
    .btn-primary { background: #2563eb; color: #fff; }
    .btn-primary:hover { background: #1d4ed8; }
    .btn-secondary { background: #1e293b; color: #cbd5e1; }
    .btn-secondary:hover { background: #334155; }
    .btn-danger { background: #991b1b; color: #fecaca; padding: 6px 12px; font-size: 12px; flex: 0; }
    .btn-danger:hover { background: #b91c1c; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; }
    .badge-full { background: rgba(37,99,235,0.2); color: #93c5fd; }
    .badge-ro { background: rgba(16,185,129,0.2); color: #6ee7b7; }
    .badge-revoked { background: rgba(148,163,184,0.15); color: #94a3b8; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 12px; }
    th, td { text-align: left; padding: 10px 8px; border-bottom: 1px solid #1e293b; vertical-align: middle; }
    th { color: #94a3b8; font-weight: 500; font-size: 12px; }
    .foot { margin-top: 16px; font-size: 12px; color: #64748b; display: flex; justify-content: space-between; }
    a { color: #60a5fa; text-decoration: none; }
    a:hover { text-decoration: underline; }
    .err { background: rgba(185,28,28,0.2); border: 1px solid #991b1b; color: #fecaca; padding: 12px; border-radius: 8px; font-size: 13px; }
  </style>
</head>
<body>
  ${bodyHtml}
</body>
</html>`;
}

function setDiscoveryCors(res: Response): void {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, MCP-Protocol-Version");
  res.setHeader("Cache-Control", "no-store");
}

function setOAuthApiCors(res: Response): void {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
}

function extractClientBasicAuth(req: Request): { clientId?: string; clientSecret?: string } {
  const auth = req.header("authorization") || "";
  const m = auth.match(/^Basic\s+([A-Za-z0-9+/=]+)$/i);
  if (!m) return {};
  try {
    const decoded = Buffer.from(m[1], "base64").toString("utf-8");
    const idx = decoded.indexOf(":");
    if (idx < 0) return {};
    return {
      clientId: decodeURIComponent(decoded.slice(0, idx)),
      clientSecret: decodeURIComponent(decoded.slice(idx + 1)),
    };
  } catch {
    return {};
  }
}

export const wellKnownRouter = Router();

wellKnownRouter.options("/*splat", (_req: Request, res: Response) => {
  setDiscoveryCors(res);
  res.status(204).end();
});

function sendProtectedResourceMetadata(req: Request, res: Response): void {
  setDiscoveryCors(res);
  const origin = getMcpPublicOrigin(req);
  res.json({
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    scopes_supported: ["mcp:full", "mcp:readonly"],
    bearer_methods_supported: ["header"],
  });
}

wellKnownRouter.get("/oauth-protected-resource", sendProtectedResourceMetadata);
wellKnownRouter.get("/oauth-protected-resource/*splat", sendProtectedResourceMetadata);

function sendAuthorizationServerMetadata(req: Request, res: Response): void {
  setDiscoveryCors(res);
  const origin = getMcpPublicOrigin(req);
  res.json({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    scopes_supported: ["mcp:full", "mcp:readonly"],
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
  });
}

wellKnownRouter.get("/oauth-authorization-server", sendAuthorizationServerMetadata);
wellKnownRouter.get("/oauth-authorization-server/*splat", sendAuthorizationServerMetadata);
wellKnownRouter.get("/openid-configuration", sendAuthorizationServerMetadata);
wellKnownRouter.get("/openid-configuration/*splat", sendAuthorizationServerMetadata);

export const oauthRouter = Router();
oauthRouter.use(express.urlencoded({ extended: false, limit: "32kb" }));

oauthRouter.options("/register", (_req, res) => {
  setOAuthApiCors(res);
  res.status(204).end();
});
oauthRouter.options("/token", (_req, res) => {
  setOAuthApiCors(res);
  res.status(204).end();
});
oauthRouter.options("/revoke", (_req, res) => {
  setOAuthApiCors(res);
  res.status(204).end();
});

// RFC 7591 Dynamic Client Registration (public, allowlist-guarded)
oauthRouter.post("/register", (req: Request, res: Response) => {
  setOAuthApiCors(res);
  const ip = getClientIp(req);
  if (checkAndRecordRate(registerRateByIp, ip, MAX_REGISTER_PER_WINDOW, true)) {
    res.status(429).json({ error: "invalid_request", error_description: "Too many client registrations" });
    return;
  }

  try {
    const body = (req.body || {}) as {
      client_name?: string;
      redirect_uris?: string[];
      token_endpoint_auth_method?: string;
    };
    const created = registerOAuthClient({
      client_name: body.client_name,
      redirect_uris: body.redirect_uris || [],
      token_endpoint_auth_method: body.token_endpoint_auth_method,
    });
    res.status(201).json(created);
  } catch (err) {
    if (err instanceof OAuthError) {
      res.status(err.status).json(err.payload);
      return;
    }
    res.status(500).json({ error: "server_error", error_description: "Failed to register OAuth client" });
  }
});

function validateAuthorizeParams(req: Request, source: Record<string, unknown>) {
  const responseType = String(source.response_type || "").trim();
  const clientId = String(source.client_id || "").trim();
  const redirectUri = String(source.redirect_uri || "").trim();
  const state = String(source.state || "");
  const codeChallenge = String(source.code_challenge || "").trim();
  const codeChallengeMethod = String(source.code_challenge_method || "").trim();
  const scope = String(source.scope || "").trim();
  const resource = String(source.resource || "").trim() || null;

  if (responseType !== "code") {
    throw new OAuthError(400, "invalid_request", "response_type must be 'code'");
  }
  const client = getOAuthClient(clientId);
  if (!client) {
    throw new OAuthError(400, "invalid_client", "Unknown client_id");
  }
  if (!redirectUri || !client.redirect_uris.includes(redirectUri)) {
    throw new OAuthError(400, "invalid_redirect_uri", "redirect_uri does not match registered client");
  }
  if (!codeChallenge || codeChallenge.length < 43 || codeChallenge.length > 128) {
    throw new OAuthError(400, "invalid_request", "PKCE code_challenge is required");
  }
  if (codeChallengeMethod !== "S256") {
    throw new OAuthError(400, "invalid_request", "PKCE code_challenge_method must be 'S256'");
  }
  if (resource && !isMatchingResource(resource, getExpectedMcpResource(req))) {
    throw new OAuthError(400, "invalid_request", "resource indicator does not match this MCP server");
  }

  return {
    client,
    redirectUri,
    state,
    codeChallenge,
    scope,
    resource: resource ? normalizeResourceUri(resource) : null,
  };
}

// Owner-protected Consent Page (must sit behind Cloudflare Access Allow Owner!)
oauthRouter.get("/authorize", async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'");

  const owner = await authenticateOwner(req);
  if (!owner.ok) {
    res.status(owner.status).type("html").send(
      renderHtmlPage(
        "访问被拒绝",
        `<div class="card"><h1>访问被拒绝 (${owner.status})</h1><div class="err">${escapeHtml(owner.message)}</div></div>`
      )
    );
    return;
  }

  let params;
  try {
    params = validateAuthorizeParams(req, req.query as Record<string, unknown>);
  } catch (err) {
    const msg = err instanceof OAuthError ? err.payload.error_description : "Invalid authorization request";
    res.status(400).type("html").send(
      renderHtmlPage("授权参数无效", `<div class="card"><h1>授权参数无效</h1><div class="err">${escapeHtml(msg)}</div></div>`)
    );
    return;
  }

  // Browsers apply form-action to the redirect that follows a form POST, so the
  // validated (pre-registered) redirect_uri origin must be allowed explicitly.
  const redirectOrigin = new URL(params.redirectUri).origin;
  res.setHeader(
    "Content-Security-Policy",
    `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${redirectOrigin}`
  );

  const isHttps = getMcpPublicOrigin(req).startsWith("https://");
  const csrfToken = issueCsrfToken(res, isHttps);
  const preferReadonly = params.scope === "mcp:readonly";

  const html = renderHtmlPage(
    "授权 MCP 客户端接入 X Bookmarks",
    `<div class="card">
      <h1>授权接入个人知识库 (MCP)</h1>
      <p class="sub">检测到远程 AI 客户端请求通过 OAuth 2.1 连接你的 X Bookmarks 个人知识库，请确认客户端信息并选择授予权限范围。</p>
      <div class="meta">
        <div><strong>当前登录所有者:</strong> ${escapeHtml(owner.email)}</div>
        <div><strong>请求客户端:</strong> ${escapeHtml(params.client.client_name)}</div>
        <div><strong>回调地址:</strong> ${escapeHtml(params.redirectUri)}</div>
        <div><strong>目标资源:</strong> ${escapeHtml(params.resource || getExpectedMcpResource(req))}</div>
      </div>
      <form method="POST" action="/oauth/authorize">
        <input type="hidden" name="_csrf" value="${escapeHtml(csrfToken)}" />
        <input type="hidden" name="response_type" value="code" />
        <input type="hidden" name="client_id" value="${escapeHtml(params.client.client_id)}" />
        <input type="hidden" name="redirect_uri" value="${escapeHtml(params.redirectUri)}" />
        <input type="hidden" name="state" value="${escapeHtml(params.state)}" />
        <input type="hidden" name="code_challenge" value="${escapeHtml(params.codeChallenge)}" />
        <input type="hidden" name="code_challenge_method" value="S256" />
        <input type="hidden" name="scope" value="${escapeHtml(params.scope)}" />
        <input type="hidden" name="resource" value="${escapeHtml(params.resource || "")}" />

        <label class="option">
          <input type="radio" name="access_level" value="full" ${preferReadonly ? "" : "checked"} />
          <strong>完整读写与学习模式（7 工具，推荐）</strong>
          <span class="desc">支持联合检索、读取长文/外链、沉淀与修订个人知识决策（xbookmarks_learn）、查看演化历史与刷新同步。</span>
        </label>
        <label class="option">
          <input type="radio" name="access_level" value="readonly" ${preferReadonly ? "checked" : ""} />
          <strong>纯只读检索模式（4 工具）</strong>
          <span class="desc">仅开放书签检索与浏览，不暴露个人学习记忆、不留交互轨迹、无法写入或同步。</span>
        </label>

        <div class="actions">
          <button type="submit" name="decision" value="deny" class="btn-secondary">拒绝</button>
          <button type="submit" name="decision" value="approve" class="btn-primary">确认授权</button>
        </div>
      </form>
      <div class="foot">
        <span>OAuth 2.1 + PKCE S256 · Cloudflare Access 保护</span>
        <a href="/oauth/manage">管理已授权连接 →</a>
      </div>
    </div>`
  );

  res.status(200).type("html").send(html);
});

oauthRouter.post("/authorize", async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Frame-Options", "DENY");

  const owner = await authenticateOwner(req);
  if (!owner.ok) {
    res.status(owner.status).json({ error: "access_denied", error_description: owner.message });
    return;
  }

  const body = (req.body || {}) as Record<string, unknown>;
  if (!verifyCsrfToken(req, String(body._csrf || ""))) {
    res.status(403).type("html").send(
      renderHtmlPage(
        "CSRF 校验失败",
        `<div class="card"><h1>授权会话已过期</h1><div class="err">CSRF 校验失败，请返回客户端重新发起授权。</div></div>`
      )
    );
    return;
  }

  let params;
  try {
    params = validateAuthorizeParams(req, body);
  } catch (err) {
    const msg = err instanceof OAuthError ? err.payload.error_description : "Invalid authorization request";
    res.status(400).type("html").send(
      renderHtmlPage("授权参数无效", `<div class="card"><h1>授权参数无效</h1><div class="err">${escapeHtml(msg)}</div></div>`)
    );
    return;
  }

  const redirect = new URL(params.redirectUri);
  if (String(body.decision || "") !== "approve") {
    redirect.searchParams.set("error", "access_denied");
    redirect.searchParams.set("error_description", "Owner denied authorization request");
    if (params.state) redirect.searchParams.set("state", params.state);
    res.redirect(302, redirect.toString());
    return;
  }

  const accessLevel: McpAccessLevel = String(body.access_level || "") === "readonly" ? "readonly" : "full";
  const code = createAuthorizationCode({
    clientId: params.client.client_id,
    redirectUri: params.redirectUri,
    codeChallenge: params.codeChallenge,
    resource: params.resource,
    accessLevel,
    ownerEmail: owner.email,
  });

  redirect.searchParams.set("code", code);
  if (params.state) redirect.searchParams.set("state", params.state);
  res.redirect(302, redirect.toString());
});

// OAuth 2.1 Token Endpoint (authorization_code + refresh_token rotation)
oauthRouter.post("/token", (req: Request, res: Response) => {
  setOAuthApiCors(res);
  const ip = getClientIp(req);
  if (checkAndRecordRate(tokenFailRateByIp, ip, MAX_TOKEN_FAILS_PER_WINDOW, false)) {
    res.status(429).json({ error: "invalid_request", error_description: "Too many failed token requests" });
    return;
  }

  const body = (req.body || {}) as Record<string, unknown>;
  const basic = extractClientBasicAuth(req);
  const grantType = String(body.grant_type || "").trim();
  const clientId = String(body.client_id || basic.clientId || "").trim();
  const clientSecret = String(body.client_secret || basic.clientSecret || "").trim() || undefined;
  const resource = String(body.resource || "").trim() || undefined;
  const expectedMcpResource = getExpectedMcpResource(req);

  try {
    if (grantType === "authorization_code") {
      const code = String(body.code || "").trim();
      const redirectUri = String(body.redirect_uri || "").trim();
      const codeVerifier = String(body.code_verifier || "").trim();
      if (!code || !redirectUri || !codeVerifier || !clientId) {
        throw new OAuthError(
          400,
          "invalid_request",
          "code, redirect_uri, client_id, and code_verifier are required"
        );
      }
      const result = exchangeAuthorizationCode({
        code,
        clientId,
        clientSecret,
        redirectUri,
        codeVerifier,
        resource,
        expectedMcpResource,
      });
      res.status(200).json(result);
      return;
    }

    if (grantType === "refresh_token") {
      const refreshToken = String(body.refresh_token || "").trim();
      if (!refreshToken) {
        throw new OAuthError(400, "invalid_request", "refresh_token is required");
      }
      const result = exchangeRefreshToken({
        refreshToken,
        clientId: clientId || undefined,
        clientSecret,
        resource,
        expectedMcpResource,
      });
      res.status(200).json(result);
      return;
    }

    throw new OAuthError(400, "unsupported_grant_type", `Unsupported grant_type: ${grantType}`);
  } catch (err) {
    checkAndRecordRate(tokenFailRateByIp, ip, MAX_TOKEN_FAILS_PER_WINDOW, true);
    if (err instanceof OAuthError) {
      res.status(err.status).json(err.payload);
      return;
    }
    res.status(500).json({ error: "server_error", error_description: "Token exchange failed" });
  }
});

// RFC 7009 Token Revocation
oauthRouter.post("/revoke", (req: Request, res: Response) => {
  setOAuthApiCors(res);
  const body = (req.body || {}) as Record<string, unknown>;
  const token = String(body.token || "").trim();
  if (token) {
    revokeOAuthTokenByValue(token);
  }
  res.status(200).json({ revoked: true });
});

// Owner-protected Management & One-Click Revocation Dashboard
oauthRouter.get("/manage", async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'");

  const owner = await authenticateOwner(req);
  if (!owner.ok) {
    res.status(owner.status).type("html").send(
      renderHtmlPage(
        "访问被拒绝",
        `<div class="card"><h1>访问被拒绝 (${owner.status})</h1><div class="err">${escapeHtml(owner.message)}</div></div>`
      )
    );
    return;
  }

  const isHttps = getMcpPublicOrigin(req).startsWith("https://");
  const csrfToken = issueCsrfToken(res, isHttps);
  const tokens = listOAuthTokens(50);

  const rowsHtml =
    tokens.length === 0
      ? `<tr><td colspan="5" style="color:#94a3b8;text-align:center;padding:24px;">暂无已授权的 OAuth 2.1 客户端</td></tr>`
      : tokens
          .map((t) => {
            const isRevoked = Boolean(t.revoked_at);
            const badge = isRevoked
              ? `<span class="badge badge-revoked">已吊销</span>`
              : t.access_level === "readonly"
                ? `<span class="badge badge-ro">只读 4 工具</span>`
                : `<span class="badge badge-full">读写 7 工具</span>`;
            const actionCell = isRevoked
              ? `<span style="color:#64748b;font-size:12px;">${escapeHtml(t.revoked_at!.slice(0, 16).replace("T", " "))}</span>`
              : `<form method="POST" action="/oauth/manage/revoke" style="margin:0;">
                   <input type="hidden" name="_csrf" value="${escapeHtml(csrfToken)}" />
                   <input type="hidden" name="family_id" value="${escapeHtml(t.family_id)}" />
                   <button type="submit" class="btn-danger">吊销</button>
                 </form>`;
            return `<tr>
              <td><strong>${escapeHtml(t.client_name)}</strong><br/><span style="color:#64748b;font-size:11px;">${escapeHtml(t.token_id)}</span></td>
              <td>${badge}</td>
              <td>${escapeHtml(t.created_at.slice(0, 16).replace("T", " "))}</td>
              <td>${escapeHtml((t.last_used_at || "-").slice(0, 16).replace("T", " "))}</td>
              <td>${actionCell}</td>
            </tr>`;
          })
          .join("");

  const html = renderHtmlPage(
    "OAuth 2.1 授权管理 — X Bookmarks",
    `<div class="card wide">
      <h1>已授权的 MCP OAuth 连接</h1>
      <p class="sub">当前登录：${escapeHtml(owner.email)}。吊销将立即终止对应客户端的 Access Token 与 Refresh Token 家族，不影响静态 Bearer 客户端。</p>
      <table>
        <thead>
          <tr><th>客户端</th><th>权限</th><th>授权时间 (UTC)</th><th>最近使用</th><th>操作</th></tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <div class="foot">
        <a href="/">← 返回 X Bookmarks 网页端</a>
        <span>OAuth 2.1 Token Registry</span>
      </div>
    </div>`
  );
  res.status(200).type("html").send(html);
});

oauthRouter.post("/manage/revoke", async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  const owner = await authenticateOwner(req);
  if (!owner.ok) {
    res.status(owner.status).json({ error: "access_denied", error_description: owner.message });
    return;
  }
  const body = (req.body || {}) as Record<string, unknown>;
  if (!verifyCsrfToken(req, String(body._csrf || ""))) {
    res.status(403).json({ error: "invalid_request", error_description: "Invalid CSRF token" });
    return;
  }
  const familyId = String(body.family_id || "").trim();
  if (familyId) {
    revokeOAuthFamily(familyId);
  }
  res.redirect(303, "/oauth/manage");
});
