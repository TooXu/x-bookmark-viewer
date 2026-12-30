import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, "..");
const TSX_BIN = path.join(PROJECT_ROOT, "node_modules/.bin/tsx");
const SERVER_ENTRY = path.join(PROJECT_ROOT, "server/index.ts");

async function getFreePort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForServer(port, proc, stderrBuf) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`Server exited early (${proc.exitCode}): ${stderrBuf.join("")}`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/stats`);
      if (res.ok) return;
    } catch {
      // booting
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Server did not become ready on port ${port}: ${stderrBuf.join("")}`);
}

function startServer(env) {
  const stderrBuf = [];
  const proc = spawn(TSX_BIN, [SERVER_ENTRY], {
    cwd: PROJECT_ROOT,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stderr.on("data", (d) => stderrBuf.push(String(d)));
  proc.stdout.on("data", (d) => stderrBuf.push(String(d)));
  return { proc, stderrBuf };
}

async function stopServer(proc) {
  if (proc.exitCode !== null) return;
  proc.kill("SIGTERM");
  await new Promise((resolve) => {
    const t = setTimeout(() => {
      proc.kill("SIGKILL");
      resolve();
    }, 3000);
    proc.once("exit", () => {
      clearTimeout(t);
      resolve();
    });
  });
}

function signRs256Jwt(privateKey, kid, payload) {
  const headerB64 = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid })).toString("base64url");
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${headerB64}.${payloadB64}`, "ascii"), privateKey);
  return `${headerB64}.${payloadB64}.${sig.toString("base64url")}`;
}

function generatePkce() {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier, "ascii").digest("base64url");
  return { verifier, challenge };
}

function extractCsrfAndCookie(res, html) {
  const setCookie = res.headers.get("set-cookie") || "";
  const cookiePair = setCookie.split(";")[0];
  const m = html.match(/name="_csrf"\s+value="([^"]+)"/);
  assert.ok(cookiePair.startsWith("xbm_oauth_csrf="), `Missing CSRF cookie: ${setCookie}`);
  assert.ok(m && m[1], "Missing _csrf hidden field");
  return { cookiePair, csrfToken: m[1] };
}

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xbm-mcp-oauth-"));
  const dataDir = path.join(tmpDir, "bookmarks");
  fs.mkdirSync(dataDir, { recursive: true });

  const fixtureBookmarks = [
    {
      id: "9100000000000000001",
      url: "https://x.com/oauthauthor/status/9100000000000000001",
      text: "OAuth 2.1 with PKCE S256 and RFC 9728 enables remote MCP connectors in ChatGPT and Claude.",
      authorHandle: "oauthauthor",
      authorName: "OAuth Author",
      postedAt: "2026-12-28T08:00:00.000Z",
      bookmarkedAt: "2026-12-29T08:00:00.000Z",
      engagement: { likeCount: 88, repostCount: 11, replyCount: 3, bookmarkCount: 40 },
      links: [],
      media: [],
    },
  ];
  fs.writeFileSync(
    path.join(dataDir, "bookmarks.jsonl"),
    fixtureBookmarks.map((b) => JSON.stringify(b)).join("\n") + "\n",
    "utf-8"
  );

  const staticToken = crypto.randomBytes(32).toString("hex");
  const tokenFile = path.join(tmpDir, "mcp-token");
  fs.writeFileSync(tokenFile, `${staticToken}\n`, { mode: 0o600 });

  // Spin up an in-process mock Cloudflare Access JWKS server with a real RSA-2048 keypair
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicJwk = { ...publicKey.export({ format: "jwk" }), kid: "test-cf-kid-1", alg: "RS256", use: "sig" };
  const jwksServer = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ keys: [publicJwk] }));
  });
  const jwksPort = await getFreePort();
  await new Promise((resolve) => jwksServer.listen(jwksPort, "127.0.0.1", resolve));

  const teamDomain = "test-team.cloudflareaccess.com";
  const expectedAud = "test-cf-aud-1234567890abcdef";
  const ownerEmail = "owner@example.test";
  const nowSec = Math.floor(Date.now() / 1000);
  const validOwnerJwt = signRs256Jwt(privateKey, "test-cf-kid-1", {
    aud: [expectedAud],
    iss: `https://${teamDomain}`,
    email: ownerEmail,
    iat: nowSec - 10,
    exp: nowSec + 3600,
  });
  const wrongEmailJwt = signRs256Jwt(privateKey, "test-cf-kid-1", {
    aud: [expectedAud],
    iss: `https://${teamDomain}`,
    email: "intruder@example.test",
    iat: nowSec - 10,
    exp: nowSec + 3600,
  });

  const port = await getFreePort();
  const origin = `http://127.0.0.1:${port}`;
  const mcpUrl = `${origin}/mcp`;

  const { proc, stderrBuf } = startServer({
    PORT: String(port),
    HOST: "127.0.0.1",
    NODE_ENV: "development",
    X_DATA_DIR: dataDir,
    X_MCP_ENABLED: "1",
    X_LEARNING_MODE: "1",
    X_MCP_AUTH_TOKEN_FILE: tokenFile,
    X_MCP_OAUTH_ENABLED: "1",
    X_MCP_PUBLIC_ORIGIN: origin,
    X_MCP_ALLOWED_ORIGINS: "https://chatgpt.com,https://claude.ai",
    X_MCP_OAUTH_CF_TEAM_DOMAIN: teamDomain,
    X_MCP_OAUTH_CF_AUD: expectedAud,
    X_MCP_OAUTH_OWNER_EMAIL: ownerEmail,
    X_MCP_OAUTH_CF_JWKS_URL: `http://127.0.0.1:${jwksPort}/cdn-cgi/access/certs`,
  });

  let passed = 0;
  const check = async (name, fn) => {
    await fn();
    passed += 1;
    console.log(`PASS [${passed}]: ${name}`);
  };

  try {
    await waitForServer(port, proc, stderrBuf);

    await check("1. Unauthenticated /mcp returns 401 with RFC 9728 resource_metadata challenge", async () => {
      const res = await fetch(mcpUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      assert.equal(res.status, 401);
      const wwwAuth = res.headers.get("www-authenticate") || "";
      assert.match(wwwAuth, /resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource"/);
    });

    await check("2. Discovery endpoints return RFC 9728 & RFC 8414 metadata with PKCE S256", async () => {
      for (const p of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
        const res = await fetch(`${origin}${p}`);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.resource, mcpUrl);
        assert.deepEqual(body.authorization_servers, [origin]);
      }

      for (const p of [
        "/.well-known/oauth-authorization-server",
        "/.well-known/oauth-authorization-server/mcp",
        "/.well-known/openid-configuration",
      ]) {
        const res = await fetch(`${origin}${p}`);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.issuer, origin);
        assert.equal(body.authorization_endpoint, `${origin}/oauth/authorize`);
        assert.equal(body.token_endpoint, `${origin}/oauth/token`);
        assert.equal(body.registration_endpoint, `${origin}/oauth/register`);
        assert.ok(body.code_challenge_methods_supported.includes("S256"));
        assert.ok(body.token_endpoint_auth_methods_supported.includes("none"));
      }
    });

    let chatgptClientId = "";
    const chatgptRedirect = "https://chatgpt.com/connector/oauth/callback";

    await check("3. DCR allows ChatGPT/Claude redirect URIs and blocks rogue redirect hosts", async () => {
      const bad = await fetch(`${origin}/oauth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "Evil",
          redirect_uris: ["https://evil.example/steal"],
          token_endpoint_auth_method: "none",
        }),
      });
      assert.equal(bad.status, 400);

      const ok = await fetch(`${origin}/oauth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "ChatGPT Dot",
          redirect_uris: [chatgptRedirect],
          token_endpoint_auth_method: "none",
        }),
      });
      assert.equal(ok.status, 201);
      const reg = await ok.json();
      assert.ok(reg.client_id.startsWith("xbm_cli_"));
      assert.equal(reg.token_endpoint_auth_method, "none");
      chatgptClientId = reg.client_id;
    });

    await check("4. /oauth/authorize enforces cryptographic Cloudflare Access JWT & CSRF protection", async () => {
      const pkce = generatePkce();
      const qs = new URLSearchParams({
        response_type: "code",
        client_id: chatgptClientId,
        redirect_uri: chatgptRedirect,
        code_challenge: pkce.challenge,
        code_challenge_method: "S256",
        state: "st_sec_1",
        resource: mcpUrl,
      });

      const noJwt = await fetch(`${origin}/oauth/authorize?${qs}`);
      assert.equal(noJwt.status, 403);

      const badJwt = await fetch(`${origin}/oauth/authorize?${qs}`, {
        headers: { "Cf-Access-Jwt-Assertion": "not.a.validjwt" },
      });
      assert.equal(badJwt.status, 403);

      const wrongEmail = await fetch(`${origin}/oauth/authorize?${qs}`, {
        headers: { "Cf-Access-Jwt-Assertion": wrongEmailJwt },
      });
      assert.equal(wrongEmail.status, 403);

      // Valid JWT renders consent screen, but POST without matching CSRF cookie fails 403
      const goodGet = await fetch(`${origin}/oauth/authorize?${qs}`, {
        headers: { "Cf-Access-Jwt-Assertion": validOwnerJwt },
      });
      assert.equal(goodGet.status, 200);
      const csp = goodGet.headers.get("content-security-policy") || "";
      assert.match(csp, /form-action 'self' https:\/\/chatgpt\.com(;|$)/, "CSP form-action must allow the registered redirect origin");
      const html = await goodGet.text();
      assert.match(html, /ChatGPT Dot/);
      assert.match(html, /owner@example\.test/);

      const noCsrfPost = await fetch(`${origin}/oauth/authorize`, {
        method: "POST",
        redirect: "manual",
        headers: {
          "Cf-Access-Jwt-Assertion": validOwnerJwt,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          _csrf: "forged",
          response_type: "code",
          client_id: chatgptClientId,
          redirect_uri: chatgptRedirect,
          code_challenge: pkce.challenge,
          code_challenge_method: "S256",
          decision: "approve",
          access_level: "full",
        }),
      });
      assert.equal(noCsrfPost.status, 403);
    });

    let fullAccessToken = "";
    let fullRefreshToken = "";

    await check("5. Full OAuth 2.1 PKCE S256 flow grants 7-tool MCP access and blocks code replay", async () => {
      const pkce = generatePkce();
      const qs = new URLSearchParams({
        response_type: "code",
        client_id: chatgptClientId,
        redirect_uri: chatgptRedirect,
        code_challenge: pkce.challenge,
        code_challenge_method: "S256",
        state: "st_full_1",
        resource: mcpUrl,
      });

      const getRes = await fetch(`${origin}/oauth/authorize?${qs}`, {
        headers: { "Cf-Access-Jwt-Assertion": validOwnerJwt },
      });
      assert.equal(getRes.status, 200);
      const { cookiePair, csrfToken } = extractCsrfAndCookie(getRes, await getRes.text());

      const approveRes = await fetch(`${origin}/oauth/authorize`, {
        method: "POST",
        redirect: "manual",
        headers: {
          "Cf-Access-Jwt-Assertion": validOwnerJwt,
          Cookie: cookiePair,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          _csrf: csrfToken,
          response_type: "code",
          client_id: chatgptClientId,
          redirect_uri: chatgptRedirect,
          state: "st_full_1",
          code_challenge: pkce.challenge,
          code_challenge_method: "S256",
          resource: mcpUrl,
          decision: "approve",
          access_level: "full",
        }),
      });
      assert.equal(approveRes.status, 302);
      const loc = new URL(approveRes.headers.get("location"));
      assert.equal(loc.origin + loc.pathname, chatgptRedirect);
      assert.equal(loc.searchParams.get("state"), "st_full_1");
      const code = loc.searchParams.get("code");
      assert.ok(code && code.startsWith("xbm_code_"));

      // Wrong PKCE verifier fails
      const badPkce = await fetch(`${origin}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          client_id: chatgptClientId,
          redirect_uri: chatgptRedirect,
          code_verifier: "wrong_verifier_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          resource: mcpUrl,
        }),
      });
      assert.equal(badPkce.status, 400);

      // Valid PKCE exchange succeeds
      const tokenRes = await fetch(`${origin}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          client_id: chatgptClientId,
          redirect_uri: chatgptRedirect,
          code_verifier: pkce.verifier,
          resource: mcpUrl,
        }),
      });
      assert.equal(tokenRes.status, 200);
      const tok = await tokenRes.json();
      assert.equal(tok.token_type, "Bearer");
      assert.equal(tok.scope, "mcp:full");
      assert.ok(tok.access_token.startsWith("xbm_oa_"));
      assert.ok(tok.refresh_token.startsWith("xbm_or_"));
      fullAccessToken = tok.access_token;
      fullRefreshToken = tok.refresh_token;

      // Replaying the same authorization code must fail
      const replayRes = await fetch(`${origin}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          client_id: chatgptClientId,
          redirect_uri: chatgptRedirect,
          code_verifier: pkce.verifier,
          resource: mcpUrl,
        }),
      });
      assert.equal(replayRes.status, 400);

      // Use the OAuth access token with official MCP SDK client (including ChatGPT Origin header!)
      const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
        requestInit: {
          headers: {
            Authorization: `Bearer ${fullAccessToken}`,
            Origin: "https://chatgpt.com",
          },
        },
      });
      const client = new Client({ name: "chatgpt-dot-oauth", version: "1.0.0" });
      await client.connect(transport);
      try {
        const listed = await client.listTools();
        assert.equal(listed.tools.length, 7);
        const searchRes = await client.callTool({
          name: "xbookmarks_search",
          arguments: { query: "PKCE", record: false, response_format: "json" },
        });
        const payload = JSON.parse(searchRes.content[0].text);
        assert.equal(payload.total, 1);
        assert.equal(payload.memory?.status, "ok");
      } finally {
        await client.close();
      }
    });

    await check("6. OAuth consent 'readonly' strictly scopes MCP client to 4 read-only tools", async () => {
      const pkce = generatePkce();
      const qs = new URLSearchParams({
        response_type: "code",
        client_id: chatgptClientId,
        redirect_uri: chatgptRedirect,
        code_challenge: pkce.challenge,
        code_challenge_method: "S256",
        state: "st_ro_1",
        scope: "mcp:readonly",
      });
      const getRes = await fetch(`${origin}/oauth/authorize?${qs}`, {
        headers: { "Cf-Access-Jwt-Assertion": validOwnerJwt },
      });
      const { cookiePair, csrfToken } = extractCsrfAndCookie(getRes, await getRes.text());

      const approveRes = await fetch(`${origin}/oauth/authorize`, {
        method: "POST",
        redirect: "manual",
        headers: {
          "Cf-Access-Jwt-Assertion": validOwnerJwt,
          Cookie: cookiePair,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          _csrf: csrfToken,
          response_type: "code",
          client_id: chatgptClientId,
          redirect_uri: chatgptRedirect,
          state: "st_ro_1",
          code_challenge: pkce.challenge,
          code_challenge_method: "S256",
          decision: "approve",
          access_level: "readonly",
        }),
      });
      const code = new URL(approveRes.headers.get("location")).searchParams.get("code");
      const tokenRes = await fetch(`${origin}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          client_id: chatgptClientId,
          redirect_uri: chatgptRedirect,
          code_verifier: pkce.verifier,
        }),
      });
      const tok = await tokenRes.json();
      assert.equal(tok.scope, "mcp:readonly");

      const roTransport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
        requestInit: { headers: { Authorization: `Bearer ${tok.access_token}` } },
      });
      const roClient = new Client({ name: "chatgpt-readonly", version: "1.0.0" });
      await roClient.connect(roTransport);
      try {
        const listed = await roClient.listTools();
        assert.deepEqual(
          listed.tools.map((t) => t.name).sort(),
          ["xbookmarks_browse", "xbookmarks_get", "xbookmarks_overview", "xbookmarks_search"]
        );
      } finally {
        await roClient.close();
      }
    });

    await check("7. Refresh token rotates cleanly and replay revokes entire token family", async () => {
      const refRes = await fetch(`${origin}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: fullRefreshToken,
          client_id: chatgptClientId,
          resource: mcpUrl,
        }),
      });
      assert.equal(refRes.status, 200);
      const rotated = await refRes.json();
      assert.notEqual(rotated.access_token, fullAccessToken);
      assert.notEqual(rotated.refresh_token, fullRefreshToken);

      // Rotated access token works
      const okCall = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${rotated.access_token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 701, method: "tools/list", params: {} }),
      });
      assert.equal(okCall.status, 200);

      // Replaying old refresh token triggers family revocation!
      const replay = await fetch(`${origin}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: fullRefreshToken,
          client_id: chatgptClientId,
        }),
      });
      assert.equal(replay.status, 400);

      // Rotated access token in same family must now fail with 401
      const deadCall = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${rotated.access_token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 702, method: "tools/list", params: {} }),
      });
      assert.equal(deadCall.status, 401);
    });

    await check("8. /oauth/manage dashboard revokes OAuth families cleanly while static Bearer keeps working", async () => {
      const manageGet = await fetch(`${origin}/oauth/manage`, {
        headers: { "Cf-Access-Jwt-Assertion": validOwnerJwt },
      });
      assert.equal(manageGet.status, 200);
      const manageHtml = await manageGet.text();
      assert.match(manageHtml, /ChatGPT Dot/);
      const { cookiePair, csrfToken } = extractCsrfAndCookie(manageGet, manageHtml);
      const famMatch = manageHtml.match(/name="family_id"\s+value="(fam_[0-9a-f]+)"/);
      assert.ok(famMatch && famMatch[1], "Expected an active family_id on manage page");

      const revokeRes = await fetch(`${origin}/oauth/manage/revoke`, {
        method: "POST",
        redirect: "manual",
        headers: {
          "Cf-Access-Jwt-Assertion": validOwnerJwt,
          Cookie: cookiePair,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          _csrf: csrfToken,
          family_id: famMatch[1],
        }),
      });
      assert.equal(revokeRes.status, 303);

      // Static Bearer token remains completely unaffected
      const staticOk = await fetch(mcpUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${staticToken}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 801, method: "tools/list", params: {} }),
      });
      assert.equal(staticOk.status, 200);
    });

    console.log(`\nALL ${passed}/${passed} OAUTH 2.1 MCP TESTS PASSED!`);
  } finally {
    await stopServer(proc);
    jwksServer.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
