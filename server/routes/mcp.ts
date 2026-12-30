import crypto from "crypto";
import fs from "fs";
import { NextFunction, Request, Response, Router } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createXBookmarksMcpServer, McpAccessLevel } from "../../mcp/server.js";

const MIN_TOKEN_LENGTH = 32;
const AUTH_FAIL_WINDOW_MS = 10 * 60 * 1000;
const MAX_AUTH_FAILS_PER_WINDOW = 20;
const MAX_TRACKED_IPS = 1000;

const authFailuresByIp = new Map<string, number[]>();
const tokenFileCache = new Map<string, { mtimeMs: number; token: string | null }>();

export function isRemoteMcpEnabled(): boolean {
  const v = (process.env.X_MCP_ENABLED || "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "on";
}

function readTokenFromFile(filePath: string): string | null {
  try {
    const st = fs.statSync(filePath);
    const cached = tokenFileCache.get(filePath);
    if (cached && cached.mtimeMs === st.mtimeMs) {
      return cached.token;
    }
    const raw = fs.readFileSync(filePath, "utf-8");
    const token =
      raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0 && !line.startsWith("#")) || "";
    const resolved = token.length >= MIN_TOKEN_LENGTH ? token : null;
    tokenFileCache.set(filePath, { mtimeMs: st.mtimeMs, token: resolved });
    return resolved;
  } catch {
    tokenFileCache.set(filePath, { mtimeMs: -1, token: null });
    return null;
  }
}

export function resolveMcpAuthToken(): string | null {
  const fromEnv = (process.env.X_MCP_AUTH_TOKEN || "").trim();
  if (fromEnv) {
    return fromEnv.length >= MIN_TOKEN_LENGTH ? fromEnv : null;
  }
  const tokenFile = (process.env.X_MCP_AUTH_TOKEN_FILE || "").trim();
  if (tokenFile) {
    return readTokenFromFile(tokenFile);
  }
  return null;
}

export function resolveMcpReadonlyToken(): string | null {
  const fromEnv = (process.env.X_MCP_READONLY_TOKEN || "").trim();
  if (fromEnv) {
    return fromEnv.length >= MIN_TOKEN_LENGTH ? fromEnv : null;
  }
  const tokenFile = (process.env.X_MCP_READONLY_TOKEN_FILE || "").trim();
  if (tokenFile) {
    return readTokenFromFile(tokenFile);
  }
  return null;
}

function isLoopbackAddress(addr: string | undefined): boolean {
  if (!addr) return false;
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

function getClientIp(req: Request): string {
  const peer = req.socket?.remoteAddress;
  if (isLoopbackAddress(peer)) {
    const cfIp = req.header("cf-connecting-ip")?.trim();
    if (cfIp) return cfIp;
  }
  return peer || req.ip || "unknown";
}

function isRateLimited(ip: string, now: number): boolean {
  const list = authFailuresByIp.get(ip);
  if (!list) return false;
  while (list.length > 0 && now - list[0] > AUTH_FAIL_WINDOW_MS) {
    list.shift();
  }
  if (list.length === 0) {
    authFailuresByIp.delete(ip);
    return false;
  }
  return list.length >= MAX_AUTH_FAILS_PER_WINDOW;
}

function recordAuthFailure(ip: string, now: number): void {
  if (authFailuresByIp.size >= MAX_TRACKED_IPS && !authFailuresByIp.has(ip)) {
    for (const [k, tsList] of authFailuresByIp.entries()) {
      while (tsList.length > 0 && now - tsList[0] > AUTH_FAIL_WINDOW_MS) {
        tsList.shift();
      }
      if (tsList.length === 0) authFailuresByIp.delete(k);
    }
    if (authFailuresByIp.size >= MAX_TRACKED_IPS) {
      const oldestKey = authFailuresByIp.keys().next().value;
      if (oldestKey) authFailuresByIp.delete(oldestKey);
    }
  }
  const list = authFailuresByIp.get(ip) || [];
  while (list.length > 0 && now - list[0] > AUTH_FAIL_WINDOW_MS) {
    list.shift();
  }
  list.push(now);
  authFailuresByIp.set(ip, list);
}

function constantTimeTokenMatch(provided: string, expected: string): boolean {
  const a = crypto.createHash("sha256").update(provided).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function isAllowedOrigin(req: Request): boolean {
  const origin = req.header("origin")?.trim();
  if (!origin) return true; // Non-browser MCP clients do not send Origin

  const configured = (process.env.X_MCP_ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (configured.includes(origin)) return true;

  const host = req.header("host")?.trim();
  if (!host) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host === host;
  } catch {
    return false;
  }
}

function sendJsonRpcError(res: Response, status: number, code: number, message: string): void {
  res.status(status).json({
    jsonrpc: "2.0",
    error: { code, message },
    id: null,
  });
}

const router = Router();

router.use((req: Request, res: Response, next: NextFunction) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Vary", "Origin, Authorization");
  res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "Authorization, Content-Type, Accept, Mcp-Session-Id, Last-Event-ID, MCP-Protocol-Version, CF-Access-Client-Id, CF-Access-Client-Secret"
  );
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");

  if (!isAllowedOrigin(req)) {
    sendJsonRpcError(res, 403, -32000, "Origin not allowed");
    return;
  }

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  const expectedToken = resolveMcpAuthToken();
  const readonlyToken = resolveMcpReadonlyToken();
  if (!expectedToken) {
    sendJsonRpcError(
      res,
      503,
      -32000,
      "Remote MCP auth token is not configured (set X_MCP_AUTH_TOKEN or X_MCP_AUTH_TOKEN_FILE, >=32 chars)"
    );
    return;
  }

  const clientIp = getClientIp(req);
  const now = Date.now();
  if (isRateLimited(clientIp, now)) {
    res.setHeader("Retry-After", "600");
    sendJsonRpcError(res, 429, -32000, "Too many failed authentication attempts");
    return;
  }

  const authHeader = req.header("authorization") || "";
  const match = authHeader.match(/^Bearer\s+(\S+)$/i);
  const provided = match ? match[1] : "";

  let accessLevel: McpAccessLevel | null = null;
  if (provided && constantTimeTokenMatch(provided, expectedToken)) {
    accessLevel = "full";
  } else if (provided && readonlyToken && constantTimeTokenMatch(provided, readonlyToken)) {
    accessLevel = "readonly";
  }

  if (!accessLevel) {
    recordAuthFailure(clientIp, now);
    res.setHeader("WWW-Authenticate", 'Bearer realm="x-bookmarks-mcp"');
    sendJsonRpcError(res, 401, -32000, "Unauthorized: valid Bearer token required");
    return;
  }

  res.locals.mcpAccessLevel = accessLevel;
  next();
});

router.post("/", async (req: Request, res: Response) => {
  const accessLevel: McpAccessLevel =
    res.locals.mcpAccessLevel === "readonly" ? "readonly" : "full";
  const server = createXBookmarksMcpServer({ runtime: "http", accessLevel });
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    void transport.close().catch(() => {});
    void server.close().catch(() => {});
  };

  res.on("close", cleanup);
  res.on("finish", cleanup);

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    cleanup();
    console.error("[x-bookmarks-mcp-http] request error:", err instanceof Error ? err.message : String(err));
    if (!res.headersSent) {
      sendJsonRpcError(res, 500, -32603, "Internal MCP server error");
    }
  }
});

router.all("/", (_req: Request, res: Response) => {
  res.setHeader("Allow", "POST, OPTIONS");
  sendJsonRpcError(res, 405, -32000, "Method not allowed: stateless MCP endpoint accepts POST only");
});

export default router;
