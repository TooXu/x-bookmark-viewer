import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { DatabaseSync } from "node:sqlite";
import type { McpAccessLevel } from "../../mcp/server.js";

const ACCESS_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const REFRESH_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days
const AUTH_CODE_TTL_MS = 120 * 1000; // 2 minutes
const STALE_CLIENT_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_CLIENTS = 200;
const LAST_USED_THROTTLE_MS = 60 * 1000;
const JWKS_CACHE_TTL_MS = 10 * 60 * 1000;

const DEFAULT_ALLOWED_REDIRECT_DOMAINS = [
  "chatgpt.com",
  "openai.com",
  "claude.ai",
  "anthropic.com",
];

export interface OAuthClientRecord {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
  token_endpoint_auth_method: "none" | "client_secret_post" | "client_secret_basic";
  client_secret_hash: string | null;
  created_at: string;
  last_used_at: string | null;
}

export interface OAuthTokenListItem {
  token_id: string;
  family_id: string;
  client_id: string;
  client_name: string;
  resource: string;
  access_level: McpAccessLevel;
  owner_email: string;
  created_at: string;
  expires_at: number;
  refresh_expires_at: number;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface VerifiedOAuthToken {
  tokenId: string;
  familyId: string;
  clientId: string;
  clientName: string;
  accessLevel: McpAccessLevel;
  ownerEmail: string;
}

export interface OAuthErrorPayload {
  error:
    | "invalid_request"
    | "invalid_client"
    | "invalid_grant"
    | "unauthorized_client"
    | "unsupported_grant_type"
    | "invalid_scope"
    | "invalid_redirect_uri"
    | "invalid_client_metadata"
    | "server_error";
  error_description: string;
}

export class OAuthError extends Error {
  status: number;
  payload: OAuthErrorPayload;

  constructor(status: number, error: OAuthErrorPayload["error"], description: string) {
    super(description);
    this.status = status;
    this.payload = { error, error_description: description };
  }
}

let dbInstance: DatabaseSync | null = null;
let dbInstancePath: string | null = null;
const lastUsedWriteAt = new Map<string, number>();

interface JwksCacheEntry {
  fetchedAt: number;
  keys: Array<{ kid?: string; kty: string; n?: string; e?: string; alg?: string; use?: string }>;
}
const jwksCache = new Map<string, JwksCacheEntry>();

export function isMcpOAuthEnabled(): boolean {
  const v = (process.env.X_MCP_OAUTH_ENABLED || "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "on";
}

export function getOAuthDbPath(): string {
  const explicit = (process.env.X_MCP_OAUTH_DB_PATH || "").trim();
  if (explicit) return explicit;
  const dataDir = process.env.X_DATA_DIR || path.join(os.homedir(), ".fieldtheory/bookmarks");
  return path.join(dataDir, "mcp-oauth.db");
}

function openOAuthDb(): DatabaseSync {
  const targetPath = getOAuthDbPath();
  if (dbInstance && dbInstancePath === targetPath) {
    return dbInstance;
  }
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore close error
    }
    dbInstance = null;
    dbInstancePath = null;
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 });
  const existed = fs.existsSync(targetPath);
  const db = new DatabaseSync(targetPath);
  if (!existed) {
    try {
      fs.chmodSync(targetPath, 0o600);
    } catch {
      // ignore chmod errors on unsupported fs
    }
  }
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS oauth_clients (
      client_id TEXT PRIMARY KEY,
      client_name TEXT NOT NULL,
      redirect_uris_json TEXT NOT NULL,
      token_endpoint_auth_method TEXT NOT NULL,
      client_secret_hash TEXT,
      created_at TEXT NOT NULL,
      last_used_at TEXT
    );

    CREATE TABLE IF NOT EXISTS oauth_codes (
      code_hash TEXT PRIMARY KEY,
      client_id TEXT NOT NULL,
      redirect_uri TEXT NOT NULL,
      code_challenge TEXT NOT NULL,
      resource TEXT,
      access_level TEXT NOT NULL,
      owner_email TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS oauth_tokens (
      token_id TEXT PRIMARY KEY,
      family_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      client_name TEXT NOT NULL,
      access_token_hash TEXT NOT NULL UNIQUE,
      refresh_token_hash TEXT UNIQUE,
      resource TEXT NOT NULL,
      access_level TEXT NOT NULL,
      owner_email TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      refresh_expires_at INTEGER NOT NULL,
      last_used_at TEXT,
      revoked_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_oauth_tokens_family ON oauth_tokens(family_id);
    CREATE INDEX IF NOT EXISTS idx_oauth_tokens_client ON oauth_tokens(client_id);
  `);

  dbInstance = db;
  dbInstancePath = targetPath;
  return db;
}

export function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf-8").digest("hex");
}

function constantTimeHexEqual(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, "utf-8");
  const b = Buffer.from(bHex, "utf-8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyPkceS256(codeVerifier: string, expectedChallenge: string): boolean {
  if (!codeVerifier || codeVerifier.length < 43 || codeVerifier.length > 128) return false;
  if (!/^[A-Za-z0-9._~-]+$/.test(codeVerifier)) return false;
  const computed = crypto.createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
  const a = Buffer.from(computed, "utf-8");
  const b = Buffer.from(expectedChallenge, "utf-8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function normalizeResourceUri(uri: string): string {
  return uri.trim().replace(/\/+$/, "");
}

export function isMatchingResource(requested: string | null | undefined, expectedMcpResource: string): boolean {
  if (!requested) return true;
  const normReq = normalizeResourceUri(requested);
  const normExpected = normalizeResourceUri(expectedMcpResource);
  if (normReq === normExpected) return true;
  // Also tolerate origin-level resource indicator (e.g. https://example.com)
  try {
    const parsedExpected = new URL(normExpected);
    if (normReq === parsedExpected.origin) return true;
  } catch {
    return false;
  }
  return false;
}

export function isAllowedRedirectUri(rawUri: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUri);
  } catch {
    return false;
  }
  if (parsed.hash) return false;

  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol === "http:" && (host === "localhost" || host === "127.0.0.1")) {
    return true;
  }
  if (parsed.protocol !== "https:") {
    return false;
  }

  const extraHosts = (process.env.X_MCP_OAUTH_ALLOWED_REDIRECT_HOSTS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const allowedDomains = [...DEFAULT_ALLOWED_REDIRECT_DOMAINS, ...extraHosts];

  return allowedDomains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

export function registerOAuthClient(input: {
  client_name?: string;
  redirect_uris: string[];
  token_endpoint_auth_method?: string;
}): {
  client_id: string;
  client_secret?: string;
  client_id_issued_at: number;
  client_name: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: "none" | "client_secret_post" | "client_secret_basic";
} {
  if (!Array.isArray(input.redirect_uris) || input.redirect_uris.length === 0 || input.redirect_uris.length > 10) {
    throw new OAuthError(400, "invalid_redirect_uri", "redirect_uris must be a non-empty array (1-10 entries)");
  }
  const uniqueUris = Array.from(new Set(input.redirect_uris.map((u) => String(u || "").trim())));
  for (const uri of uniqueUris) {
    if (!isAllowedRedirectUri(uri)) {
      throw new OAuthError(
        400,
        "invalid_redirect_uri",
        `redirect_uri is not on the allowed HTTPS host allowlist: ${uri}`
      );
    }
  }

  const rawMethod = (input.token_endpoint_auth_method || "none").trim();
  const authMethod: "none" | "client_secret_post" | "client_secret_basic" =
    rawMethod === "client_secret_post" || rawMethod === "client_secret_basic" ? rawMethod : "none";

  const clientName = String(input.client_name || "MCP OAuth Client").trim().slice(0, 100) || "MCP OAuth Client";
  const clientId = `xbm_cli_${crypto.randomBytes(16).toString("hex")}`;
  const clientSecret = authMethod === "none" ? undefined : `xbm_sec_${crypto.randomBytes(32).toString("hex")}`;
  const clientSecretHash = clientSecret ? sha256Hex(clientSecret) : null;
  const nowIso = new Date().toISOString();
  const issuedAtSec = Math.floor(Date.now() / 1000);

  const db = openOAuthDb();

  // Prune stale clients without tokens before enforcing cap
  const staleCutoffIso = new Date(Date.now() - STALE_CLIENT_TTL_MS).toISOString();
  db.prepare(
    `DELETE FROM oauth_clients
     WHERE created_at < ?
       AND client_id NOT IN (SELECT DISTINCT client_id FROM oauth_tokens WHERE revoked_at IS NULL)`
  ).run(staleCutoffIso);

  const countRow = db.prepare(`SELECT COUNT(*) AS cnt FROM oauth_clients`).get() as { cnt: number };
  if ((countRow?.cnt || 0) >= MAX_CLIENTS) {
    throw new OAuthError(400, "invalid_client_metadata", "Registered OAuth client limit reached");
  }

  db.prepare(
    `INSERT INTO oauth_clients (
      client_id, client_name, redirect_uris_json, token_endpoint_auth_method, client_secret_hash, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)`
  ).run(clientId, clientName, JSON.stringify(uniqueUris), authMethod, clientSecretHash, nowIso);

  return {
    client_id: clientId,
    ...(clientSecret ? { client_secret: clientSecret } : {}),
    client_id_issued_at: issuedAtSec,
    client_name: clientName,
    redirect_uris: uniqueUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: authMethod,
  };
}

export function getOAuthClient(clientId: string): OAuthClientRecord | null {
  if (!clientId) return null;
  const db = openOAuthDb();
  const row = db
    .prepare(
      `SELECT client_id, client_name, redirect_uris_json, token_endpoint_auth_method, client_secret_hash, created_at, last_used_at
       FROM oauth_clients WHERE client_id = ?`
    )
    .get(clientId) as
    | {
        client_id: string;
        client_name: string;
        redirect_uris_json: string;
        token_endpoint_auth_method: "none" | "client_secret_post" | "client_secret_basic";
        client_secret_hash: string | null;
        created_at: string;
        last_used_at: string | null;
      }
    | undefined;
  if (!row) return null;
  let redirectUris: string[];
  try {
    redirectUris = JSON.parse(row.redirect_uris_json);
  } catch {
    redirectUris = [];
  }
  return {
    client_id: row.client_id,
    client_name: row.client_name,
    redirect_uris: redirectUris,
    token_endpoint_auth_method: row.token_endpoint_auth_method,
    client_secret_hash: row.client_secret_hash,
    created_at: row.created_at,
    last_used_at: row.last_used_at,
  };
}

function assertClientAuth(client: OAuthClientRecord, providedSecret: string | undefined): void {
  if (client.token_endpoint_auth_method === "none") return;
  if (!client.client_secret_hash || !providedSecret) {
    throw new OAuthError(401, "invalid_client", "Client authentication required");
  }
  if (!constantTimeHexEqual(sha256Hex(providedSecret), client.client_secret_hash)) {
    throw new OAuthError(401, "invalid_client", "Invalid client_secret");
  }
}

export function createAuthorizationCode(input: {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  resource: string | null;
  accessLevel: McpAccessLevel;
  ownerEmail: string;
}): string {
  const db = openOAuthDb();
  const now = Date.now();
  db.prepare(`DELETE FROM oauth_codes WHERE expires_at < ? OR used_at IS NOT NULL`).run(now - 60_000);

  const rawCode = `xbm_code_${crypto.randomBytes(32).toString("hex")}`;
  const codeHash = sha256Hex(rawCode);
  const expiresAt = now + AUTH_CODE_TTL_MS;

  db.prepare(
    `INSERT INTO oauth_codes (
      code_hash, client_id, redirect_uri, code_challenge, resource, access_level, owner_email, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    codeHash,
    input.clientId,
    input.redirectUri,
    input.codeChallenge,
    input.resource,
    input.accessLevel,
    input.ownerEmail,
    expiresAt
  );

  return rawCode;
}

export function exchangeAuthorizationCode(input: {
  code: string;
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
  codeVerifier: string;
  resource?: string;
  expectedMcpResource: string;
}): {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
} {
  const client = getOAuthClient(input.clientId);
  if (!client) {
    throw new OAuthError(401, "invalid_client", "Unknown client_id");
  }
  assertClientAuth(client, input.clientSecret);

  const db = openOAuthDb();
  const codeHash = sha256Hex(input.code);
  const now = Date.now();

  const row = db
    .prepare(
      `SELECT code_hash, client_id, redirect_uri, code_challenge, resource, access_level, owner_email, expires_at, used_at
       FROM oauth_codes WHERE code_hash = ?`
    )
    .get(codeHash) as
    | {
        code_hash: string;
        client_id: string;
        redirect_uri: string;
        code_challenge: string;
        resource: string | null;
        access_level: McpAccessLevel;
        owner_email: string;
        expires_at: number;
        used_at: number | null;
      }
    | undefined;

  if (!row) {
    throw new OAuthError(400, "invalid_grant", "Invalid authorization code");
  }
  if (row.used_at !== null) {
    throw new OAuthError(400, "invalid_grant", "Authorization code has already been used");
  }
  if (row.expires_at < now) {
    throw new OAuthError(400, "invalid_grant", "Authorization code has expired");
  }
  if (row.client_id !== client.client_id) {
    throw new OAuthError(400, "invalid_grant", "Authorization code client mismatch");
  }
  if (row.redirect_uri !== input.redirectUri) {
    throw new OAuthError(400, "invalid_grant", "redirect_uri mismatch");
  }
  if (!verifyPkceS256(input.codeVerifier, row.code_challenge)) {
    throw new OAuthError(400, "invalid_grant", "Invalid PKCE code_verifier");
  }
  if (input.resource && !isMatchingResource(input.resource, input.expectedMcpResource)) {
    throw new OAuthError(400, "invalid_grant", "Requested resource does not match this MCP server");
  }
  if (row.resource && input.resource && normalizeResourceUri(row.resource) !== normalizeResourceUri(input.resource)) {
    throw new OAuthError(400, "invalid_grant", "Resource indicator mismatch between authorize and token requests");
  }

  // Atomically mark code as consumed
  const consumed = db
    .prepare(`UPDATE oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL`)
    .run(now, codeHash);
  if (Number(consumed.changes) !== 1) {
    throw new OAuthError(400, "invalid_grant", "Authorization code already consumed");
  }

  const accessToken = `xbm_oa_${crypto.randomBytes(36).toString("hex")}`;
  const refreshToken = `xbm_or_${crypto.randomBytes(36).toString("hex")}`;
  const tokenId = `tok_${crypto.randomBytes(12).toString("hex")}`;
  const familyId = `fam_${crypto.randomBytes(12).toString("hex")}`;
  const nowIso = new Date(now).toISOString();
  const expiresAt = now + ACCESS_TOKEN_TTL_MS;
  const refreshExpiresAt = now + REFRESH_TOKEN_TTL_MS;
  const boundResource = normalizeResourceUri(input.expectedMcpResource);

  db.prepare(
    `INSERT INTO oauth_tokens (
      token_id, family_id, client_id, client_name, access_token_hash, refresh_token_hash,
      resource, access_level, owner_email, created_at, expires_at, refresh_expires_at, last_used_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    tokenId,
    familyId,
    client.client_id,
    client.client_name,
    sha256Hex(accessToken),
    sha256Hex(refreshToken),
    boundResource,
    row.access_level,
    row.owner_email,
    nowIso,
    expiresAt,
    refreshExpiresAt,
    nowIso
  );

  db.prepare(`UPDATE oauth_clients SET last_used_at = ? WHERE client_id = ?`).run(nowIso, client.client_id);

  return {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
    refresh_token: refreshToken,
    scope: row.access_level === "readonly" ? "mcp:readonly" : "mcp:full",
  };
}

export function exchangeRefreshToken(input: {
  refreshToken: string;
  clientId?: string;
  clientSecret?: string;
  resource?: string;
  expectedMcpResource: string;
}): {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
} {
  const db = openOAuthDb();
  const refreshHash = sha256Hex(input.refreshToken);
  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  const row = db
    .prepare(
      `SELECT token_id, family_id, client_id, client_name, resource, access_level, owner_email, refresh_expires_at, revoked_at
       FROM oauth_tokens WHERE refresh_token_hash = ?`
    )
    .get(refreshHash) as
    | {
        token_id: string;
        family_id: string;
        client_id: string;
        client_name: string;
        resource: string;
        access_level: McpAccessLevel;
        owner_email: string;
        refresh_expires_at: number;
        revoked_at: string | null;
      }
    | undefined;

  if (!row) {
    throw new OAuthError(400, "invalid_grant", "Invalid refresh_token");
  }

  // OAuth 2.1 refresh token replay protection: replaying a revoked/rotated refresh token invalidates the entire family
  if (row.revoked_at !== null) {
    db.prepare(`UPDATE oauth_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE family_id = ?`).run(
      nowIso,
      row.family_id
    );
    throw new OAuthError(400, "invalid_grant", "Refresh token has been revoked or rotated");
  }

  if (row.refresh_expires_at < now) {
    throw new OAuthError(400, "invalid_grant", "Refresh token has expired");
  }

  if (input.clientId && row.client_id !== input.clientId) {
    throw new OAuthError(400, "invalid_grant", "Refresh token client_id mismatch");
  }

  const client = getOAuthClient(row.client_id);
  if (!client) {
    throw new OAuthError(401, "invalid_client", "Associated client no longer exists");
  }
  assertClientAuth(client, input.clientSecret);

  if (input.resource && !isMatchingResource(input.resource, input.expectedMcpResource)) {
    throw new OAuthError(400, "invalid_grant", "Requested resource does not match this MCP server");
  }

  // Atomically rotate: mark old token row revoked, issue replacement in same family
  const rotated = db
    .prepare(`UPDATE oauth_tokens SET revoked_at = ? WHERE token_id = ? AND revoked_at IS NULL`)
    .run(nowIso, row.token_id);
  if (Number(rotated.changes) !== 1) {
    db.prepare(`UPDATE oauth_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE family_id = ?`).run(
      nowIso,
      row.family_id
    );
    throw new OAuthError(400, "invalid_grant", "Refresh token rotation race detected");
  }

  const accessToken = `xbm_oa_${crypto.randomBytes(36).toString("hex")}`;
  const newRefreshToken = `xbm_or_${crypto.randomBytes(36).toString("hex")}`;
  const tokenId = `tok_${crypto.randomBytes(12).toString("hex")}`;
  const expiresAt = now + ACCESS_TOKEN_TTL_MS;
  const refreshExpiresAt = now + REFRESH_TOKEN_TTL_MS;

  db.prepare(
    `INSERT INTO oauth_tokens (
      token_id, family_id, client_id, client_name, access_token_hash, refresh_token_hash,
      resource, access_level, owner_email, created_at, expires_at, refresh_expires_at, last_used_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    tokenId,
    row.family_id,
    row.client_id,
    row.client_name,
    sha256Hex(accessToken),
    sha256Hex(newRefreshToken),
    row.resource,
    row.access_level,
    row.owner_email,
    nowIso,
    expiresAt,
    refreshExpiresAt,
    nowIso
  );

  db.prepare(`UPDATE oauth_clients SET last_used_at = ? WHERE client_id = ?`).run(nowIso, row.client_id);

  return {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
    refresh_token: newRefreshToken,
    scope: row.access_level === "readonly" ? "mcp:readonly" : "mcp:full",
  };
}

export function verifyOAuthAccessToken(rawToken: string, expectedMcpResource: string): VerifiedOAuthToken | null {
  if (!rawToken || !rawToken.startsWith("xbm_oa_")) return null;
  try {
    const db = openOAuthDb();
    const tokenHash = sha256Hex(rawToken);
    const now = Date.now();
    const row = db
      .prepare(
        `SELECT token_id, family_id, client_id, client_name, resource, access_level, owner_email, expires_at, revoked_at
         FROM oauth_tokens WHERE access_token_hash = ?`
      )
      .get(tokenHash) as
      | {
          token_id: string;
          family_id: string;
          client_id: string;
          client_name: string;
          resource: string;
          access_level: McpAccessLevel;
          owner_email: string;
          expires_at: number;
          revoked_at: string | null;
        }
      | undefined;

    if (!row) return null;
    if (row.revoked_at !== null) return null;
    if (row.expires_at < now) return null;
    if (!isMatchingResource(row.resource, expectedMcpResource)) return null;

    const prevTouch = lastUsedWriteAt.get(row.token_id) || 0;
    if (now - prevTouch >= LAST_USED_THROTTLE_MS) {
      lastUsedWriteAt.set(row.token_id, now);
      db.prepare(`UPDATE oauth_tokens SET last_used_at = ? WHERE token_id = ?`).run(
        new Date(now).toISOString(),
        row.token_id
      );
    }

    return {
      tokenId: row.token_id,
      familyId: row.family_id,
      clientId: row.client_id,
      clientName: row.client_name,
      accessLevel: row.access_level === "readonly" ? "readonly" : "full",
      ownerEmail: row.owner_email,
    };
  } catch {
    return null;
  }
}

export function revokeOAuthTokenByValue(rawToken: string): boolean {
  if (!rawToken) return false;
  const db = openOAuthDb();
  const hash = sha256Hex(rawToken);
  const nowIso = new Date().toISOString();
  const row = db
    .prepare(`SELECT family_id FROM oauth_tokens WHERE access_token_hash = ? OR refresh_token_hash = ?`)
    .get(hash, hash) as { family_id: string } | undefined;
  if (!row) return false;
  const res = db
    .prepare(`UPDATE oauth_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE family_id = ?`)
    .run(nowIso, row.family_id);
  return Number(res.changes) > 0;
}

export function revokeOAuthFamily(familyId: string): boolean {
  if (!familyId) return false;
  const db = openOAuthDb();
  const nowIso = new Date().toISOString();
  const res = db
    .prepare(`UPDATE oauth_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE family_id = ?`)
    .run(nowIso, familyId);
  return Number(res.changes) > 0;
}

export function listOAuthTokens(limit = 50): OAuthTokenListItem[] {
  const db = openOAuthDb();
  return db
    .prepare(
      `SELECT token_id, family_id, client_id, client_name, resource, access_level, owner_email,
              created_at, expires_at, refresh_expires_at, last_used_at, revoked_at
       FROM oauth_tokens
       ORDER BY (revoked_at IS NULL) DESC, created_at DESC
       LIMIT ?`
    )
    .all(limit) as unknown as OAuthTokenListItem[];
}

async function fetchJwks(jwksUrl: string, forceRefresh = false): Promise<JwksCacheEntry["keys"]> {
  const cached = jwksCache.get(jwksUrl);
  const now = Date.now();
  if (!forceRefresh && cached && now - cached.fetchedAt < JWKS_CACHE_TTL_MS) {
    return cached.keys;
  }
  const res = await fetch(jwksUrl, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`JWKS fetch failed (${res.status})`);
  }
  const body = (await res.json()) as { keys?: JwksCacheEntry["keys"] };
  const keys = Array.isArray(body.keys) ? body.keys : [];
  jwksCache.set(jwksUrl, { fetchedAt: now, keys });
  return keys;
}

export async function verifyCloudflareAccessJwt(
  jwtToken: string,
  opts: {
    teamDomain: string;
    expectedAud: string;
    expectedEmail?: string;
    jwksUrlOverride?: string;
  }
): Promise<{ ok: true; email: string } | { ok: false; reason: string }> {
  const parts = jwtToken.trim().split(".");
  if (parts.length !== 3) {
    return { ok: false, reason: "Malformed Cloudflare Access JWT" };
  }
  const [headerB64, payloadB64, sigB64] = parts;

  let header: { alg?: string; kid?: string };
  let payload: { aud?: string | string[]; iss?: string; exp?: number; nbf?: number; email?: string; sub?: string };
  try {
    header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf-8"));
    payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf-8"));
  } catch {
    return { ok: false, reason: "Invalid JWT JSON payload" };
  }

  if (header.alg !== "RS256" || !header.kid) {
    return { ok: false, reason: "Unsupported JWT algorithm or missing kid" };
  }

  const normalizedDomain = opts.teamDomain.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  const expectedIssuer = `https://${normalizedDomain}`;
  if (payload.iss !== expectedIssuer) {
    return { ok: false, reason: "Cloudflare Access JWT issuer mismatch" };
  }

  const audList = Array.isArray(payload.aud) ? payload.aud : payload.aud ? [payload.aud] : [];
  if (!audList.includes(opts.expectedAud)) {
    return { ok: false, reason: "Cloudflare Access JWT audience mismatch" };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp + 30 < nowSec) {
    return { ok: false, reason: "Cloudflare Access JWT expired" };
  }
  if (typeof payload.nbf === "number" && payload.nbf - 30 > nowSec) {
    return { ok: false, reason: "Cloudflare Access JWT not yet valid" };
  }

  const jwksUrl = opts.jwksUrlOverride || `${expectedIssuer}/cdn-cgi/access/certs`;
  let keys: JwksCacheEntry["keys"];
  try {
    keys = await fetchJwks(jwksUrl, false);
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "Failed to fetch Cloudflare JWKS" };
  }

  let matchingJwk = keys.find((k) => k.kid === header.kid && k.kty === "RSA");
  if (!matchingJwk) {
    try {
      keys = await fetchJwks(jwksUrl, true);
      matchingJwk = keys.find((k) => k.kid === header.kid && k.kty === "RSA");
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message : "Failed to refresh Cloudflare JWKS" };
    }
  }
  if (!matchingJwk) {
    return { ok: false, reason: "No matching signing key found in Cloudflare JWKS" };
  }

  try {
    const publicKey = crypto.createPublicKey({ key: matchingJwk as crypto.JsonWebKey, format: "jwk" });
    const verified = crypto.verify(
      "RSA-SHA256",
      Buffer.from(`${headerB64}.${payloadB64}`, "ascii"),
      publicKey,
      Buffer.from(sigB64, "base64url")
    );
    if (!verified) {
      return { ok: false, reason: "Invalid Cloudflare Access JWT signature" };
    }
  } catch {
    return { ok: false, reason: "Cloudflare Access JWT cryptographic verification failed" };
  }

  const email = (payload.email || "").trim().toLowerCase();
  if (!email) {
    return { ok: false, reason: "Cloudflare Access JWT missing email claim" };
  }
  if (opts.expectedEmail && email !== opts.expectedEmail.trim().toLowerCase()) {
    return { ok: false, reason: "Authenticated email does not match owner" };
  }

  return { ok: true, email };
}
