import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, "..");
const TSX_BIN = path.join(PROJECT_ROOT, "node_modules/.bin/tsx");
const SERVER_ENTRY = path.join(PROJECT_ROOT, "server/index.ts");
const MCP_ENTRY = path.join(PROJECT_ROOT, "dist-mcp/mcp/index.js");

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

async function waitForServer(port, proc, logs) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`Server exited early (${proc.exitCode}): ${logs.join("")}`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/stats`);
      if (res.ok) return;
    } catch {
      // booting
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Server timed out on port ${port}: ${logs.join("")}`);
}

function startServer(env) {
  const logs = [];
  const proc = spawn(TSX_BIN, [SERVER_ENTRY], {
    cwd: PROJECT_ROOT,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout.on("data", (d) => logs.push(String(d)));
  proc.stderr.on("data", (d) => logs.push(String(d)));
  return { proc, logs };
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

async function withMcpClient(env, fn) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [MCP_ENTRY],
    env: { ...process.env, ...env },
    stderr: "pipe",
  });
  const client = new Client({ name: "direction-a-test", version: "1.0.0" });
  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xbm-dir-a-"));
  let passed = 0;
  const pass = (msg) => {
    passed++;
    console.log(`PASS [${passed}]: ${msg}`);
  };

  const fixtures = [
    {
      id: "A1",
      tweetId: "A1",
      url: "https://x.com/synth_author/status/A1",
      text: "How to organize local-first personal knowledge bases cleanly.",
      authorHandle: "synth_author",
      authorName: "Synth Author",
      authorProfileImageUrl: "",
      author: {
        id: "1",
        handle: "synth_author",
        name: "Synth Author",
        profileImageUrl: "",
        bio: "Systems engineer",
        followerCount: 1200,
        followingCount: 100,
        isVerified: false,
        location: "",
      },
      postedAt: "2026-12-10T08:00:00Z",
      bookmarkedAt: "2026-12-11T08:00:00Z",
      syncedAt: "2026-12-11T08:00:00Z",
      engagement: { likeCount: 100, repostCount: 12, replyCount: 3, quoteCount: 1, bookmarkCount: 55 },
      media: [],
      mediaObjects: [],
      links: [],
      tags: [],
      quotedTweet: {
        id: "Q1",
        url: "https://x.com/quoted_dev/status/Q1",
        text: "QuantumWAL checkpointing makes SQLite overlays instantaneous.",
        authorHandle: "quoted_dev",
        authorName: "Quoted Dev",
        postedAt: "2026-12-09T08:00:00Z",
      },
    },
    {
      id: "A2",
      tweetId: "A2",
      url: "https://x.com/other_dev/status/A2",
      text: "Unrelated frontend CSS animations note.",
      authorHandle: "other_dev",
      authorName: "Other Dev",
      authorProfileImageUrl: "",
      author: {
        id: "2",
        handle: "other_dev",
        name: "Other Dev",
        profileImageUrl: "",
        bio: "Designer",
        followerCount: 500,
        followingCount: 50,
        isVerified: false,
        location: "",
      },
      postedAt: "2026-12-08T08:00:00Z",
      bookmarkedAt: "2026-12-09T08:00:00Z",
      syncedAt: "2026-12-09T08:00:00Z",
      engagement: { likeCount: 20, repostCount: 2, replyCount: 0, quoteCount: 0, bookmarkCount: 5 },
      media: [],
      mediaObjects: [],
      links: [],
      tags: [],
    },
  ];
  fs.writeFileSync(
    path.join(tmpDir, "bookmarks.jsonl"),
    fixtures.map((f) => JSON.stringify(f)).join("\n") + "\n",
    "utf-8"
  );

  // === Part 1: Default server (X_LEARNING_UI_ENABLED unset -> fail-closed 002 UI) + Phase 2 CRUD ===
  const port1 = await getFreePort();
  const base1 = `http://127.0.0.1:${port1}`;
  const srv1 = startServer({
    PORT: String(port1),
    X_EMBED_PROVIDER: "none",
    HOST: "127.0.0.1",
    NODE_ENV: "development",
    X_DATA_DIR: tmpDir,
    X_LEARNING_MODE: "1",
    X_LEARNING_UI_ENABLED: "0",
  });

  try {
    await waitForServer(port1, srv1.proc, srv1.logs);

    // 1. Fail-closed 002 UI when X_LEARNING_UI_ENABLED=0 + quotedTweet present
    const f1 = await (await fetch(`${base1}/api/bookmarks/facets`)).json();
    assert.equal(f1.learningUiEnabled, false);
    const lOff = await fetch(`${base1}/api/learning/overview`);
    assert.equal(lOff.status, 404, "/api/learning must not be mounted when X_LEARNING_UI_ENABLED=0");

    const bmList = await (await fetch(`${base1}/api/bookmarks`)).json();
    assert.equal(bmList.total, 2);
    assert.equal(bmList.items[0].quotedTweet?.authorHandle, "quoted_dev");
    assert.equal(bmList.items[0].learningCount, undefined);
    pass("Default mode keeps /api/learning fail-closed (404) while serving quotedTweet on bookmarks");

    // 2. Cross-origin guard, 404 on unknown tweet, and note_revisions protection
    const crossPatch = await fetch(`${base1}/api/knowledge/bookmarks/A1`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
      body: JSON.stringify({ starred: true }),
    });
    assert.equal(crossPatch.status, 403);

    const missingPatch = await fetch(`${base1}/api/knowledge/bookmarks/NO_SUCH_ID`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ starred: true }),
    });
    assert.equal(missingPatch.status, 404);

    const p1 = await fetch(`${base1}/api/knowledge/bookmarks/A1`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        noteMd: "初版笔记：记录 SQLiteOverlayArch 关键思路",
        summary: "本地优先知识库核心摘要",
        starred: true,
        readStatus: "reading",
      }),
    });
    assert.equal(p1.status, 200);

    const p2 = await fetch(`${base1}/api/knowledge/bookmarks/A1`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        noteMd: "二版笔记：补充 HyperNoteKeyword 实测结论",
      }),
    });
    assert.equal(p2.status, 200);

    const revJson = await (await fetch(`${base1}/api/knowledge/bookmarks/A1/revisions`)).json();
    assert.equal(revJson.revisions.length, 1);
    assert.match(revJson.revisions[0].previousNoteMd, /初版笔记/);
    assert.equal(revJson.revisions[0].reason, "edit");
    pass("Annotation CRUD enforces same-origin, 404 checks, and automatically archives overwritten notes into note_revisions");

    // 3. Custom tags + Collections CRUD + Filters + Web Search across quoted/note/customTag
    const tagRes = await (
      await fetch(`${base1}/api/knowledge/bookmarks/A1/tags`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ add: ["Agent记忆", "待实践"] }),
      })
    ).json();
    assert.deepEqual(tagRes.customTags, ["Agent记忆", "待实践"]);

    const colCreate = await fetch(`${base1}/api/knowledge/collections`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "核心知识架构", description: "高信噪比方法论" }),
    });
    assert.equal(colCreate.status, 201);
    const colId = (await colCreate.json()).collection.id;

    const addItem = await fetch(`${base1}/api/knowledge/collections/${encodeURIComponent(colId)}/items`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tweetId: "A1" }),
    });
    assert.equal(addItem.status, 200);

    const filteredAll = await (
      await fetch(
        `${base1}/api/bookmarks?starred=1&hasNote=1&readStatus=reading&customTag=${encodeURIComponent("Agent记忆")}&collection=${encodeURIComponent(colId)}`
      )
    ).json();
    assert.equal(filteredAll.total, 1);
    assert.equal(filteredAll.items[0].id, "A1");
    assert.equal(filteredAll.items[0].collections[0].name, "核心知识架构");

    // Same candidates and order, including partial matches, exclusions and fallback.
    await withMcpClient({ X_DATA_DIR: tmpDir, X_EMBED_PROVIDER: "none" }, async (client) => {
      for (const [query, mode] of [
        ["QuantumWAL animations", "bm25"],
        ["QuantumWAL animations", "all"],
        ['"QuantumWAL" -author:other_dev', "hybrid"],
        ["tag:待实践", "bm25"],
      ]) {
        const result = await client.callTool({
          name: "xbookmarks_search",
          arguments: { query, match_mode: mode, response_format: "json" },
        });
        const mcp = JSON.parse(result.content[0].text);
        const params = new URLSearchParams({ q: query, sort: "relevance", match_mode: mode });
        const web = await (await fetch(`${base1}/api/bookmarks?${params}`)).json();
        assert.deepEqual(web.items.map(b => b.id), mcp.items.map(b => b.id), query);
        assert.equal(web.total, mcp.total);
        if (mode === "hybrid") assert.equal(web.retrievalMode, "bm25_fallback");
      }
    });
    pass("Web and MCP share BM25 ranking, hard filters and hybrid fallback");

    // Search quoted tweet, personal note, and custom tag
    const qQuoted = await (await fetch(`${base1}/api/bookmarks?q=QuantumWAL`)).json();
    assert.equal(qQuoted.total, 1);
    assert.ok(qQuoted.items[0].matchedFields.includes("quoted"));

    const qNote = await (await fetch(`${base1}/api/bookmarks?q=HyperNoteKeyword`)).json();
    assert.equal(qNote.total, 1);
    assert.ok(qNote.items[0].matchedFields.includes("note"));

    const qCustomTag = await (await fetch(`${base1}/api/bookmarks?q=${encodeURIComponent("待实践")}`)).json();
    assert.equal(qCustomTag.total, 1);
    assert.ok(qCustomTag.items[0].matchedFields.includes("customTag"));
    pass("Custom tags, collections, combined knowledge filters, and full-text search (quoted/note/customTag) work cleanly");

    const extra = Array.from({ length: 36 }, (_, i) => JSON.stringify({
      id: "page_" + i, text: "paginationfixture", bookmarkedAt: "2025-01-01T00:00:00Z",
    }));
    fs.appendFileSync(path.join(tmpDir, "bookmarks.jsonl"), extra.join("\n") + "\n");
    const secondPage = await (await fetch(
      `${base1}/api/bookmarks?q=paginationfixture&sort=relevance&page=2&limit=30`
    )).json();
    assert.equal(secondPage.total, 36);
    assert.equal(secondPage.items.length, 6);
    assert.equal(secondPage.items[0].id, "page_30");
    assert.equal(secondPage.items[0].fieldTf, undefined);
    pass("Web paginates the full candidate set independently of the MCP result limit");
  } finally {
    await stopServer(srv1.proc);
  }

  // === Part 2: MCP Synergy + Seed a 002 Confirmed Decision Linked to A1 ===
  let decisionEventId = "";
  let decisionKnowledgeId = "";
  await withMcpClient({ X_DATA_DIR: tmpDir, X_LEARNING_MODE: "1" }, async (client) => {
    // MCP immediately indexes Web-authored note & custom tags (weight 4.5)!
    const mcpSearch = JSON.parse(
      (
        await client.callTool({
          name: "xbookmarks_search",
          arguments: { query: "HyperNoteKeyword", response_format: "json" },
        })
      ).content[0].text
    );
    assert.equal(mcpSearch.total, 1);
    assert.equal(mcpSearch.items[0].id, "A1");
    assert.ok(mcpSearch.items[0].matchedFields.includes("note"));

    const mcpGet = JSON.parse(
      (
        await client.callTool({
          name: "xbookmarks_get",
          arguments: { ids: ["A1"], response_format: "json" },
        })
      ).content[0].text
    );
    assert.equal(mcpGet.found[0].starred, true);
    assert.match(mcpGet.found[0].note, /HyperNoteKeyword/);
    assert.deepEqual(mcpGet.found[0].customTags, ["Agent记忆", "待实践"]);
    assert.equal(mcpGet.found[0].collections[0].name, "核心知识架构");
    pass("Web annotations/tags/collections immediately boost MCP BM25 search and surface in xbookmarks_get");

    // Seed a confirmed + practiced decision referencing bookmark A1
    const learnRaw = await client.callTool({
      name: "xbookmarks_learn",
      arguments: {
        action: "commit",
        request_id: "req_dira_seed_k1",
        delta: "create",
        reason: "用户确认采用单一 SQLite 知识叠加层",
        turns: [
          { kind: "question", summary: "Web 端和 MCP 怎么共享个人笔记？" },
          { kind: "confirmation", summary: "对，共用同一份 SQLite knowledge.db" },
          { kind: "practice", summary: "实测 Web 写笔记后 MCP 立即召回" },
        ],
        entry: {
          question: "Web 端和 MCP 怎么共享个人笔记与知识决策？",
          conclusion: "统一写入 knowledge.db，Web 写笔记立刻反哺 MCP 检索，MCP 沉淀决策反哺 Web 回链卡片。",
          acceptance: "confirmed",
          evidence: "supported",
          practice: "succeeded",
          practice_note: "端到端隔离环境实测验证通过",
          topics: ["agent-memory", "sqlite"],
          constraints: ["零额外数据库服务"],
          sources: [
            {
              kind: "bookmark",
              tweet_id: "A1",
              claim: "local-first SQLite overlay pattern",
            },
          ],
        },
        response_format: "json",
      },
    });
    assert.ok(!learnRaw.isError, `xbookmarks_learn failed: ${learnRaw.content[0].text}`);
    const learnRes = JSON.parse(learnRaw.content[0].text);
    decisionEventId = learnRes.learning_event_id;
    decisionKnowledgeId = learnRes.knowledge_id;
    assert.ok(decisionEventId && decisionKnowledgeId);
  });

  // === Part 3: Opt-in 002 Learning UI (X_LEARNING_UI_ENABLED=1) ===
  const port2 = await getFreePort();
  const base2 = `http://127.0.0.1:${port2}`;
  const srv2 = startServer({
    PORT: String(port2),
    HOST: "127.0.0.1",
    NODE_ENV: "development",
    X_DATA_DIR: tmpDir,
    X_LEARNING_MODE: "1",
    X_LEARNING_UI_ENABLED: "1",
  });

  try {
    await waitForServer(port2, srv2.proc, srv2.logs);

    const f2 = await (await fetch(`${base2}/api/bookmarks/facets`)).json();
    assert.equal(f2.learningUiEnabled, true);
    assert.equal(f2.knowledgeCounts.withLearning, 1);

    const hasLearningList = await (await fetch(`${base2}/api/bookmarks?hasLearning=1`)).json();
    assert.equal(hasLearningList.total, 1);
    assert.equal(hasLearningList.items[0].id, "A1");
    assert.equal(hasLearningList.items[0].learningCount, 1);

    // /api/learning enforces no-store, no CORS header, and blocks cross-origin requests
    const crossLearning = await fetch(`${base2}/api/learning/history`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
      body: JSON.stringify({ tweet_id: "A1" }),
    });
    assert.equal(crossLearning.status, 403);

    const ovRes = await fetch(`${base2}/api/learning/overview`);
    assert.equal(ovRes.status, 200);
    assert.equal(ovRes.headers.get("cache-control"), "no-store");
    assert.equal(ovRes.headers.get("access-control-allow-origin"), null, "Must NOT set permissive CORS on /api/learning");
    const ov = await ovRes.json();
    assert.equal(ov.stats.confirmedDecisions, 1);
    assert.equal(ov.entries[0].knowledge_id, decisionKnowledgeId);

    const histJson = await (
      await fetch(`${base2}/api/learning/history`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tweet_id: "A1", detail: "summary" }),
      })
    ).json();
    assert.equal(histJson.ok, true);
    assert.equal(histJson.items.length, 1);
    assert.equal(histJson.items[0].knowledge_id, decisionKnowledgeId);

    // Undo via Web endpoint
    const undoRes = await fetch(`${base2}/api/learning/undo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target_event_id: decisionEventId,
        reason: "测试 Web 端安全撤销",
      }),
    });
    assert.equal(undoRes.status, 200);
    const undoJson = await undoRes.json();
    assert.equal(undoJson.receipt.undo_of, decisionEventId);

    const ovAfter = await (await fetch(`${base2}/api/learning/overview`)).json();
    assert.equal(ovAfter.stats.confirmedDecisions, 0);
    assert.equal(ovAfter.stats.withdrawnEntries, 1);

    const listAfter = await (await fetch(`${base2}/api/bookmarks?hasLearning=1`)).json();
    assert.equal(listAfter.total, 0);
    pass("Opt-in /api/learning exposes decision dashboard, tweet backlinks, strict privacy headers, and safe compensating Undo");

    console.log(`\nALL ${passed}/${passed} DIRECTION A WEB KNOWLEDGE BASE TESTS PASSED!`);
  } finally {
    await stopServer(srv2.proc);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("DIRECTION A TEST FAILED:", err);
  process.exit(1);
});
