import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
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
      // still booting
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

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xbm-http-mcp-"));
  const dataDir = path.join(tmpDir, "bookmarks");
  fs.mkdirSync(dataDir, { recursive: true });

  const fixtureBookmarks = [
    {
      id: "9000000000000000001",
      url: "https://x.com/testauthor/status/9000000000000000001",
      text: "Local-first personal knowledge base built on SQLite WAL and BM25 search.",
      authorHandle: "testauthor",
      authorName: "Test Author",
      postedAt: "2026-12-20T08:00:00.000Z",
      bookmarkedAt: "2026-12-21T08:00:00.000Z",
      engagement: { likeCount: 42, repostCount: 5, replyCount: 2, bookmarkCount: 18 },
      links: [],
      media: [],
    },
    {
      id: "9000000000000000002",
      url: "https://x.com/secondauthor/status/9000000000000000002",
      text: "Streamable HTTP MCP server allows multiple computers and agents to share one knowledge base.",
      authorHandle: "secondauthor",
      authorName: "Second Author",
      postedAt: "2026-12-22T08:00:00.000Z",
      bookmarkedAt: "2026-12-23T08:00:00.000Z",
      engagement: { likeCount: 99, repostCount: 12, replyCount: 4, bookmarkCount: 33 },
      links: [],
      media: [],
    },
  ];
  fs.writeFileSync(
    path.join(dataDir, "bookmarks.jsonl"),
    fixtureBookmarks.map((b) => JSON.stringify(b)).join("\n") + "\n",
    "utf-8"
  );

  const token = crypto.randomBytes(32).toString("hex");
  const tokenFile = path.join(tmpDir, "mcp-token");
  fs.writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });

  const readonlyToken = crypto.randomBytes(32).toString("hex");
  const readonlyTokenFile = path.join(tmpDir, "mcp-readonly-token");
  fs.writeFileSync(readonlyTokenFile, `${readonlyToken}\n`, { mode: 0o600 });

  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}/mcp`;
  const { proc, stderrBuf } = startServer({
    PORT: String(port),
    HOST: "127.0.0.1",
    NODE_ENV: "development",
    X_DATA_DIR: dataDir,
    X_MCP_ENABLED: "1",
    X_LEARNING_MODE: "1",
    X_MCP_AUTH_TOKEN_FILE: tokenFile,
    X_MCP_READONLY_TOKEN_FILE: readonlyTokenFile,
  });

  let passed = 0;
  const check = async (name, fn) => {
    await fn();
    passed += 1;
    console.log(`PASS [${passed}]: ${name}`);
  };

  try {
    await waitForServer(port, proc, stderrBuf);

    await check("1. Unauthenticated POST & GET are rejected with 401", async () => {
      const r1 = await fetch(baseUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      assert.equal(r1.status, 401);
      assert.match(r1.headers.get("www-authenticate") || "", /Bearer/);

      const r2 = await fetch(baseUrl, {
        method: "GET",
        headers: { Accept: "text/event-stream" },
      });
      assert.equal(r2.status, 401);

      const r3 = await fetch(baseUrl, {
        method: "POST",
        headers: {
          Authorization: "Bearer wrong-token-value",
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      });
      assert.equal(r3.status, 401);
    });

    await check("2. Disallowed Origin is blocked with 403", async () => {
      const res = await fetch(baseUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          Origin: "https://evil.example.com",
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
      });
      assert.equal(res.status, 403);
    });

    await check("3. Authenticated GET / DELETE return 405 on stateless endpoint", async () => {
      const rGet = await fetch(baseUrl, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "text/event-stream",
        },
      });
      assert.equal(rGet.status, 405);
      assert.match(rGet.headers.get("allow") || "", /POST/);

      const rDel = await fetch(baseUrl, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(rDel.status, 405);
    });

    let sharedDiscussionId = "";
    let createdEventId = "";

    await check("4. Official StreamableHTTPClientTransport lists 7 tools and searches", async () => {
      const transport = new StreamableHTTPClientTransport(new URL(baseUrl), {
        requestInit: {
          headers: { Authorization: `Bearer ${token}` },
        },
      });
      const client = new Client({ name: "http-test-client-1", version: "1.0.0" });
      await client.connect(transport);

      try {
        const listed = await client.listTools();
        const names = listed.tools.map((t) => t.name).sort();
        assert.deepEqual(names, [
          "xbookmarks_browse",
          "xbookmarks_get",
          "xbookmarks_history",
          "xbookmarks_learn",
          "xbookmarks_overview",
          "xbookmarks_search",
          "xbookmarks_sync",
        ]);

        const searchRes = await client.callTool({
          name: "xbookmarks_search",
          arguments: { query: "SQLite", response_format: "json" },
        });
        const payload = JSON.parse(searchRes.content[0].text);
        assert.equal(payload.total, 1);
        assert.equal(payload.items[0].id, "9000000000000000001");
        assert.ok(payload.trace?.discussion_id);
        sharedDiscussionId = payload.trace.discussion_id;

        const learnRes = await client.callTool({
          name: "xbookmarks_learn",
          arguments: {
            action: "commit",
            request_id: "req_http_e2e_001",
            discussion_id: sharedDiscussionId,
            scope: "global",
            delta: "create",
            reason: "远程 MCP 跨设备共享决策测试",
            turns: [
              { kind: "question", summary: "多台电脑如何共享知识库记忆？" },
              { kind: "confirmation", summary: "确认采用远程 Streamable HTTP MCP + SQLite WAL。" },
            ],
            entry: {
              question: "多台电脑如何共享知识库记忆？",
              conclusion: "采用 VPS 托管的 Streamable HTTP MCP，所有电脑共享同一份 SQLite WAL 知识库。",
              acceptance: "confirmed",
              evidence: "supported",
              practice: "untested",
              topics: ["agent-memory", "sqlite"],
              sources: [
                {
                  kind: "bookmark",
                  tweet_id: "9000000000000000001",
                  claim: "SQLite WAL 支持轻量单文件个人知识库",
                },
              ],
            },
            response_format: "json",
          },
        });
        assert.ok(!learnRes.isError, learnRes.content[0].text);
        const receipt = JSON.parse(learnRes.content[0].text);
        assert.ok(receipt.knowledge_id);
        assert.ok(receipt.learning_event_id);
        createdEventId = receipt.learning_event_id;
      } finally {
        await client.close();
      }
    });

    await check("5. Second independent HTTP client immediately recalls decision & local sync works", async () => {
      const transport2 = new StreamableHTTPClientTransport(new URL(baseUrl), {
        requestInit: {
          headers: { Authorization: `Bearer ${token}` },
        },
      });
      const client2 = new Client({ name: "http-test-client-2", version: "1.0.0" });
      await client2.connect(transport2);

      try {
        const searchRes = await client2.callTool({
          name: "xbookmarks_search",
          arguments: { query: "SQLite", response_format: "json" },
        });
        const payload = JSON.parse(searchRes.content[0].text);
        assert.equal(payload.memory?.status, "ok");
        assert.equal(payload.memory?.items?.length, 1);
        assert.match(payload.memory.items[0].snippet, /Streamable HTTP MCP/);

        const syncRes = await client2.callTool({
          name: "xbookmarks_sync",
          arguments: { mode: "pull" },
        });
        assert.ok(!syncRes.isError, syncRes.content[0].text);
        assert.match(syncRes.content[0].text, /共 2 条书签/);

        const undoRes = await client2.callTool({
          name: "xbookmarks_learn",
          arguments: {
            action: "undo",
            request_id: "req_http_e2e_undo_001",
            target_event_id: createdEventId,
            reason: "测试清理",
            response_format: "json",
          },
        });
        assert.ok(!undoRes.isError, undoRes.content[0].text);
      } finally {
        await client2.close();
      }
    });

    await check("6. Per-IP brute-force auth rate limit returns 429 without blocking other IPs", async () => {
      for (let i = 0; i < 20; i++) {
        const r = await fetch(baseUrl, {
          method: "POST",
          headers: {
            Authorization: "Bearer bad-attempt",
            "CF-Connecting-IP": "203.0.113.99",
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 100 + i, method: "tools/list" }),
        });
        assert.equal(r.status, 401);
      }

      const blocked = await fetch(baseUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "CF-Connecting-IP": "203.0.113.99",
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 200, method: "tools/list" }),
      });
      assert.equal(blocked.status, 429);

      const otherIp = await fetch(baseUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "CF-Connecting-IP": "203.0.113.100",
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 201,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "other-ip", version: "1.0.0" },
          },
        }),
      });
      assert.equal(otherIp.status, 200);
    });

    await check("7. Fail-closed 503 when X_MCP_ENABLED=1 without valid >=32-char token", async () => {
      const port2 = await getFreePort();
      const s2 = startServer({
        PORT: String(port2),
        HOST: "127.0.0.1",
        NODE_ENV: "development",
        X_DATA_DIR: dataDir,
        X_MCP_ENABLED: "1",
        X_MCP_AUTH_TOKEN: "too-short",
        X_MCP_AUTH_TOKEN_FILE: "",
      });
      try {
        await waitForServer(port2, s2.proc, s2.stderrBuf);
        const r = await fetch(`http://127.0.0.1:${port2}/mcp`, {
          method: "POST",
          headers: {
            Authorization: "Bearer too-short",
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        });
        assert.equal(r.status, 503);
      } finally {
        await stopServer(s2.proc);
      }
    });

    await check("8. Dedicated read-only Bearer token exposes strictly 4 read-only tools with zero writes", async () => {
      const roTransport = new StreamableHTTPClientTransport(new URL(baseUrl), {
        requestInit: {
          headers: { Authorization: `Bearer ${readonlyToken}` },
        },
      });
      const roClient = new Client({ name: "readonly-client", version: "1.0.0" });
      await roClient.connect(roTransport);
      try {
        const listed = await roClient.listTools();
        const names = listed.tools.map((t) => t.name).sort();
        assert.deepEqual(names, [
          "xbookmarks_browse",
          "xbookmarks_get",
          "xbookmarks_overview",
          "xbookmarks_search",
        ]);
        for (const t of listed.tools) {
          assert.equal(t.annotations?.readOnlyHint, true, `${t.name} must be readOnlyHint=true in readonly mode`);
        }

        const searchRes = await roClient.callTool({
          name: "xbookmarks_search",
          arguments: { query: "SQLite", response_format: "json" },
        });
        const payload = JSON.parse(searchRes.content[0].text);
        assert.equal(payload.total, 1);
        assert.equal(payload.memory, undefined, "Read-only client must not receive private learning memory");
        assert.equal(payload.trace, undefined, "Read-only client must not write interaction traces");

        const ovRes = JSON.parse(
          (
            await roClient.callTool({
              name: "xbookmarks_overview",
              arguments: { response_format: "json" },
            })
          ).content[0].text
        );
        assert.equal(ovRes.totalBookmarks, 2);
        assert.equal(ovRes.learning, undefined);

        let blockedLearn = false;
        try {
          const res = await roClient.callTool({
            name: "xbookmarks_learn",
            arguments: { action: "record", request_id: "req_ro_blocked", turns: [{ kind: "question", summary: "hi" }] },
          });
          if (res.isError && /not found/i.test(res.content?.[0]?.text || "")) {
            blockedLearn = true;
          }
        } catch (err) {
          if (/not found/i.test(String(err))) blockedLearn = true;
        }
        assert.equal(blockedLearn, true, "Read-only client must be rejected when calling xbookmarks_learn");

        let blockedSync = false;
        try {
          const res = await roClient.callTool({
            name: "xbookmarks_sync",
            arguments: { mode: "pull" },
          });
          if (res.isError && /not found/i.test(res.content?.[0]?.text || "")) {
            blockedSync = true;
          }
        } catch (err) {
          if (/not found/i.test(String(err))) blockedSync = true;
        }
        assert.equal(blockedSync, true, "Read-only client must be rejected when calling xbookmarks_sync");
      } finally {
        await roClient.close();
      }
    });

    await check("9. Multi-token file hot-reloads per-client full tokens and supports independent revocation", async () => {
      const secondaryToken = crypto.randomBytes(32).toString("hex");
      fs.writeFileSync(
        tokenFile,
        `# primary-pc\n${token}\n\n# secondary-hosted-agent\n${secondaryToken}\n`,
        { mode: 0o600 }
      );

      const secTransport = new StreamableHTTPClientTransport(new URL(baseUrl), {
        requestInit: {
          headers: { Authorization: `Bearer ${secondaryToken}` },
        },
      });
      const secClient = new Client({ name: "secondary-full-client", version: "1.0.0" });
      await secClient.connect(secTransport);
      try {
        const listed = await secClient.listTools();
        const names = listed.tools.map((t) => t.name).sort();
        assert.equal(names.length, 7);
        assert.ok(names.includes("xbookmarks_learn"));
        assert.ok(names.includes("xbookmarks_history"));

        const learnRes = await secClient.callTool({
          name: "xbookmarks_learn",
          arguments: {
            action: "commit",
            request_id: "req_http_multi_token_001",
            delta: "create",
            reason: "多客户端独立令牌写入测试",
            entry: {
              question: "如何支持独立可吊销的远程写入客户端？",
              conclusion: "Dedicated client token can write personal decisions and be revoked independently.",
              topics: ["agent-memory"],
              acceptance: "confirmed",
              evidence: "supported",
              practice: "untested",
              sources: [{ kind: "bookmark", tweet_id: "9000000000000000002", claim: "Shared remote MCP" }],
            },
            turns: [{ kind: "confirmation", summary: "Confirmed hosted agent write access" }],
            response_format: "json",
          },
        });
        assert.ok(!learnRes.isError, learnRes.content[0].text);
        const learnPayload = JSON.parse(learnRes.content[0].text);
        assert.ok(learnPayload.learning_event_id);

        const undoRes = await secClient.callTool({
          name: "xbookmarks_learn",
          arguments: {
            action: "undo",
            request_id: "req_http_multi_token_undo_001",
            target_event_id: learnPayload.learning_event_id,
            reason: "测试清理",
            response_format: "json",
          },
        });
        assert.ok(!undoRes.isError, undoRes.content[0].text);
      } finally {
        await secClient.close();
      }

      // Independently revoke ONLY the secondary client token; primary must keep working
      fs.writeFileSync(tokenFile, `# primary-pc\n${token}\n`, { mode: 0o600 });

      const revokedRes = await fetch(baseUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${secondaryToken}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 901, method: "tools/list" }),
      });
      assert.equal(revokedRes.status, 401, "Revoked secondary token must immediately fail with 401");

      const primaryStillOk = await fetch(baseUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 902,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "primary-still-ok", version: "1.0.0" },
          },
        }),
      });
      assert.equal(primaryStillOk.status, 200, "Primary token must stay valid after revoking secondary token");
    });

    console.log(`\nALL ${passed}/${passed} HTTP MCP TESTS PASSED!`);
  } finally {
    await stopServer(proc);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
