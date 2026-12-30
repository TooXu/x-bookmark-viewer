import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, "..");
const MCP_ENTRY = path.join(PROJECT_ROOT, "dist-mcp/mcp/index.js");
const TSX_BIN = path.join(PROJECT_ROOT, "node_modules/.bin/tsx");

// Valid 1x1 transparent PNG
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64"
);

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
    srv.on("error", reject);
  });
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/ai-summary/status`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Server at ${baseUrl} did not become ready within ${timeoutMs}ms`);
}

async function withMcpClient(env, fn) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [MCP_ENTRY],
    env: { ...process.env, ...env },
    stderr: "pipe",
  });
  const client = new Client({ name: "ai-summary-test", version: "1.0.0" });
  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "x-bm-ai-summary-"));
  let serverProc = null;

  try {
    const mediaDir = path.join(tmpDir, "media");
    const articlesDir = path.join(tmpDir, "cache", "articles");
    fs.mkdirSync(mediaDir, { recursive: true });
    fs.mkdirSync(articlesDir, { recursive: true });

    const sampleImageUrl = "https://pbs.twimg.com/media/sample_diagram_001.png";
    const sampleImagePath = path.join(mediaDir, "sample_001.png");
    fs.writeFileSync(sampleImagePath, TINY_PNG);

    fs.writeFileSync(
      path.join(tmpDir, "media-manifest.json"),
      JSON.stringify(
        {
          entries: [
            {
              bookmarkId: "tweet_001",
              sourceUrl: sampleImageUrl,
              localPath: sampleImagePath,
              contentType: "image/png",
              status: "downloaded",
            },
          ],
        },
        null,
        2
      )
    );

    fs.writeFileSync(
      path.join(articlesDir, "tweet_001.json"),
      JSON.stringify(
        {
          tweetId: "tweet_001",
          title: "Gemini Multimodal Pipeline Notes",
          content:
            "Combining tweet text, cached X Articles, archived external webpages, and local PNG diagrams lets Gemini produce structured summaries without losing chart context.",
          fetchedAt: "2026-04-01T00:00:00.000Z",
        },
        null,
        2
      )
    );

    const bookmarks = [
      {
        id: "tweet_001",
        tweetId: "tweet_001",
        url: "https://x.com/alice_ai/status/tweet_001",
        text: "Sharing our architecture diagram for multimodal bookmark summarization with Gemini.",
        authorHandle: "alice_ai",
        authorName: "Alice AI",
        authorProfileImageUrl: "",
        author: {
          id: "u1",
          handle: "alice_ai",
          name: "Alice AI",
          profileImageUrl: "",
          bio: "Systems & AI engineer",
          followerCount: 12000,
          followingCount: 300,
          isVerified: true,
          location: "",
        },
        postedAt: "2026-04-01T08:00:00.000Z",
        bookmarkedAt: "2026-04-01T09:00:00.000Z",
        syncedAt: "2026-04-01T09:05:00.000Z",
        conversationId: "tweet_001",
        language: "en",
        engagement: {
          likeCount: 520,
          repostCount: 80,
          replyCount: 14,
          quoteCount: 9,
          bookmarkCount: 410,
        },
        media: [sampleImageUrl],
        mediaObjects: [],
        links: ["https://x.com/i/article/tweet_001"],
        tags: [],
        ingestedVia: "test",
        sortIndex: "1000000000000000003",
      },
      {
        id: "tweet_002",
        tweetId: "tweet_002",
        url: "https://x.com/bob_dev/status/tweet_002",
        text: "SQLite WAL mode with BEGIN IMMEDIATE prevents busy write races in Node.js services.",
        authorHandle: "bob_dev",
        authorName: "Bob Dev",
        authorProfileImageUrl: "",
        author: {
          id: "u2",
          handle: "bob_dev",
          name: "Bob Dev",
          profileImageUrl: "",
          bio: "Backend engineer",
          followerCount: 4500,
          followingCount: 180,
          isVerified: false,
          location: "",
        },
        postedAt: "2026-03-31T08:00:00.000Z",
        bookmarkedAt: "2026-03-31T09:00:00.000Z",
        syncedAt: "2026-03-31T09:05:00.000Z",
        conversationId: "tweet_002",
        language: "en",
        engagement: {
          likeCount: 210,
          repostCount: 30,
          replyCount: 8,
          quoteCount: 3,
          bookmarkCount: 190,
        },
        media: [],
        mediaObjects: [],
        links: [],
        tags: [],
        ingestedVia: "test",
        sortIndex: "1000000000000000002",
      },
      {
        id: "tweet_003",
        tweetId: "tweet_003",
        url: "https://x.com/carol_ml/status/tweet_003",
        text: "Great thread on structured JSON decoding with strict Zod validation.",
        quotedTweet: {
          id: "q_999",
          url: "https://x.com/dan_llm/status/q_999",
          text: "Always validate LLM JSON outputs with a schema before persisting to SQLite.",
          authorHandle: "dan_llm",
          authorName: "Dan LLM",
          postedAt: "2026-03-30T07:00:00.000Z",
        },
        authorHandle: "carol_ml",
        authorName: "Carol ML",
        authorProfileImageUrl: "",
        author: {
          id: "u3",
          handle: "carol_ml",
          name: "Carol ML",
          profileImageUrl: "",
          bio: "ML tooling",
          followerCount: 8800,
          followingCount: 220,
          isVerified: false,
          location: "",
        },
        postedAt: "2026-03-30T08:00:00.000Z",
        bookmarkedAt: "2026-03-30T09:00:00.000Z",
        syncedAt: "2026-03-30T09:05:00.000Z",
        conversationId: "tweet_003",
        language: "en",
        engagement: {
          likeCount: 140,
          repostCount: 18,
          replyCount: 4,
          quoteCount: 1,
          bookmarkCount: 105,
        },
        media: [],
        mediaObjects: [],
        links: [],
        tags: [],
        ingestedVia: "test",
        sortIndex: "1000000000000000001",
      },
    ];

    const jsonlPath = path.join(tmpDir, "bookmarks.jsonl");
    fs.writeFileSync(jsonlPath, bookmarks.map((b) => JSON.stringify(b)).join("\n") + "\n");
    const jsonlHashBefore = crypto
      .createHash("sha256")
      .update(fs.readFileSync(jsonlPath))
      .digest("hex");

    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const testEnv = {
      ...process.env,
      PORT: String(port),
      NODE_ENV: "development",
      X_DATA_DIR: tmpDir,
      X_SUMMARY_PROVIDER: "mock",
      X_SUMMARY_MODEL: "gemini-helium",
      X_LEARNING_MODE: "0",
      X_SUMMARY_PROXY: "none",
    };

    serverProc = spawn(TSX_BIN, ["server/index.ts"], {
      cwd: PROJECT_ROOT,
      env: testEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let serverLogs = "";
    serverProc.stdout.on("data", (d) => (serverLogs += d.toString()));
    serverProc.stderr.on("data", (d) => (serverLogs += d.toString()));

    await waitForHealth(baseUrl);

    // 1. Check initial status & model listing
    const status0 = await (await fetch(`${baseUrl}/api/ai-summary/status`)).json();
    assert.equal(status0.configured, true);
    assert.equal(status0.provider, "mock");
    assert.equal(status0.totalBookmarks, 3);
    assert.equal(status0.totalSummarized, 0);

    const modelsRes = await (await fetch(`${baseUrl}/api/ai-summary/models`)).json();
    assert.equal(modelsRes.ok, true);
    assert.ok(Array.isArray(modelsRes.models) && modelsRes.models.length >= 1);

    // 2. Verify cross-origin CSRF protection
    const evilRes = await fetch(`${baseUrl}/api/ai-summary/bookmarks/tweet_001`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example",
      },
      body: JSON.stringify({}),
    });
    assert.equal(evilRes.status, 403);

    // 3. Save a hand-written personal note on tweet_001 first to confirm AI summary NEVER overwrites it
    const noteRes = await fetch(`${baseUrl}/api/knowledge/bookmarks/tweet_001`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        summary: "我的手写摘要",
        noteMd: "保留我的个人笔记不被 AI 覆盖",
      }),
    });
    assert.equal(noteRes.status, 200);

    // 4. Generate multimodal AI summary for tweet_001 (has cached article + local PNG image)
    const gen1Res = await fetch(`${baseUrl}/api/ai-summary/bookmarks/tweet_001`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(gen1Res.status, 200, `Unexpected status ${gen1Res.status}`);
    const gen1 = await gen1Res.json();
    assert.equal(gen1.ok, true);
    assert.equal(gen1.cached, false);
    assert.equal(gen1.aiSummary.imageCount, 1, "Expected local PNG image to be attached");
    assert.ok(gen1.aiSummary.inputSources.includes("tweet"));
    assert.ok(gen1.aiSummary.inputSources.includes("article"));
    assert.ok(gen1.aiSummary.inputSources.includes("images(1)"));
    assert.ok(gen1.aiSummary.oneLiner.length > 0);
    assert.ok(gen1.aiSummary.keyPoints.length >= 2);
    assert.ok(gen1.aiSummary.keywords.length >= 2);

    // 5. Second POST without force should hit cache
    const gen2 = await (
      await fetch(`${baseUrl}/api/ai-summary/bookmarks/tweet_001`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
    ).json();
    assert.equal(gen2.ok, true);
    assert.equal(gen2.cached, true);

    // 6. POST with force: true should regenerate
    const gen3 = await (
      await fetch(`${baseUrl}/api/ai-summary/bookmarks/tweet_001`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true }),
      })
    ).json();
    assert.equal(gen3.ok, true);
    assert.equal(gen3.cached, false);

    // 7. GET single AI summary
    const getOne = await (await fetch(`${baseUrl}/api/ai-summary/bookmarks/tweet_001`)).json();
    assert.equal(getOne.ok, true);
    assert.ok(getOne.aiSummary, "Expected stored aiSummary to be returned");
    assert.equal(getOne.aiSummary.imageCount, 1);

    // 8. Verify Web API facets, hasAiSummary filter, search hit on aiSummary, and preserved personal note
    const facets = await (await fetch(`${baseUrl}/api/bookmarks/facets`)).json();
    assert.equal(facets.knowledgeCounts.withAiSummary, 1);
    assert.equal(facets.knowledgeCounts.withNote, 1);

    const filtered = await (await fetch(`${baseUrl}/api/bookmarks?hasAiSummary=1`)).json();
    assert.equal(filtered.total, 1);
    assert.equal(filtered.items[0].id, "tweet_001");
    assert.equal(filtered.items[0].summary, "我的手写摘要");
    assert.equal(filtered.items[0].note, "保留我的个人笔记不被 AI 覆盖");
    assert.ok(filtered.items[0].aiSummary?.oneLiner);

    const searchRes = await (
      await fetch(`${baseUrl}/api/bookmarks?q=${encodeURIComponent("图片识别")}`)
    ).json();
    assert.equal(searchRes.total, 1);
    assert.equal(searchRes.items[0].id, "tweet_001");
    assert.ok(
      searchRes.items[0].matchedFields.includes("aiSummary"),
      `Expected aiSummary in matchedFields, got ${JSON.stringify(searchRes.items[0].matchedFields)}`
    );

    // 9. Verify CLI batch script (--status, --dry-run, --limit 2)
    const cliStatusOut = await execFileAsync(
      TSX_BIN,
      ["scripts/summarize-bookmarks.ts", "--status"],
      { cwd: PROJECT_ROOT, env: testEnv }
    );
    const cliStatus = JSON.parse(cliStatusOut.stdout);
    assert.equal(cliStatus.totalSummarized, 1);

    const cliDryOut = await execFileAsync(
      TSX_BIN,
      ["scripts/summarize-bookmarks.ts", "--dry-run", "--limit", "5"],
      { cwd: PROJECT_ROOT, env: testEnv }
    );
    const cliDry = JSON.parse(cliDryOut.stdout);
    assert.equal(cliDry.candidateCount, 2, "Should skip already-cached tweet_001");
    assert.deepEqual(
      cliDry.candidates.map((c) => c.id),
      ["tweet_002", "tweet_003"]
    );

    await execFileAsync(TSX_BIN, ["scripts/summarize-bookmarks.ts", "--limit", "2"], {
      cwd: PROJECT_ROOT,
      env: testEnv,
    });

    const statusAll = await (await fetch(`${baseUrl}/api/ai-summary/status`)).json();
    assert.equal(statusAll.totalSummarized, 3);
    assert.equal(statusAll.coverageRate, 100);

    // 10. Verify MCP stdio integration (xbookmarks_overview, xbookmarks_search, xbookmarks_get)
    await withMcpClient(
      {
        X_DATA_DIR: tmpDir,
        X_LEARNING_MODE: "0",
        X_MCP_AUTO_PULL: "0",
      },
      async (client) => {
        const ovRes = await client.callTool({
          name: "xbookmarks_overview",
          arguments: { response_format: "json" },
        });
        const ovData = JSON.parse(ovRes.content[0].text);
        assert.equal(ovData.aiSummariesTotal, 3);

        const sJsonRes = await client.callTool({
          name: "xbookmarks_search",
          arguments: { query: "图片识别", response_format: "json" },
        });
        const sJson = JSON.parse(sJsonRes.content[0].text);
        assert.ok(sJson.items.length >= 1);
        const hit1 = sJson.items.find((it) => it.id === "tweet_001");
        assert.ok(hit1, "MCP search should find tweet_001 via ai_summary");
        assert.equal(hit1.hasAiSummary, true);
        assert.ok(hit1.aiSummaryOneLiner);
        assert.ok(hit1.matchedFields.includes("ai_summary"));

        const sMdRes = await client.callTool({
          name: "xbookmarks_search",
          arguments: { query: "图片识别", response_format: "markdown" },
        });
        assert.ok(sMdRes.content[0].text.includes("含AI总结"));
        assert.ok(sMdRes.content[0].text.includes("- AI 总结:"));

        const gJsonRes = await client.callTool({
          name: "xbookmarks_get",
          arguments: { ids: ["tweet_001"], response_format: "json" },
        });
        const gJson = JSON.parse(gJsonRes.content[0].text);
        assert.equal(gJson.found.length, 1);
        assert.equal(gJson.found[0].aiSummary.imageCount, 1);
        assert.equal(gJson.found[0].summary, "我的手写摘要");

        const gMdRes = await client.callTool({
          name: "xbookmarks_get",
          arguments: { ids: ["tweet_001"], response_format: "markdown" },
        });
        assert.ok(gMdRes.content[0].text.includes("### AI 多模态总结"));
      }
    );

    // 11. Verify DELETE endpoint
    const delRes = await fetch(`${baseUrl}/api/ai-summary/bookmarks/tweet_001`, {
      method: "DELETE",
    });
    assert.equal(delRes.status, 200);
    const delData = await delRes.json();
    assert.equal(delData.deleted, true);

    const afterDel = await (await fetch(`${baseUrl}/api/ai-summary/bookmarks/tweet_001`)).json();
    assert.equal(afterDel.aiSummary, null);

    // 12. Verify unconfigured status degrades cleanly
    const uncfgOut = await execFileAsync(
      TSX_BIN,
      ["scripts/summarize-bookmarks.ts", "--status"],
      {
        cwd: PROJECT_ROOT,
        env: {
          ...process.env,
          X_DATA_DIR: tmpDir,
          X_SUMMARY_PROVIDER: "none",
          GEMINI_API_KEY: "",
          X_GEMINI_API_KEY: "",
          X_SUMMARY_API_KEY: "",
        },
      }
    );
    const uncfg = JSON.parse(uncfgOut.stdout);
    assert.equal(uncfg.configured, false);
    assert.equal(uncfg.provider, "none");

    // The backfill must issue exactly one request on the first quota rejection.
    const mockQuota = `
      import { MockAgent, setGlobalDispatcher } from "undici";
      const agent = new MockAgent();
      agent.disableNetConnect();
      setGlobalDispatcher(agent);
      agent.get("https://generativelanguage.googleapis.com")
        .intercept({ method: "POST", path: /.*/ })
        .reply(429, "quota");
      process.argv = ["node", "summarize", "--limit", "3", "--delay-ms", "0", "--no-images"];
      await import("./scripts/summarize-bookmarks.ts");
    `;
    await assert.rejects(
      execFileAsync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", mockQuota], {
        cwd: PROJECT_ROOT,
        env: {
          ...testEnv,
          X_SUMMARY_PROVIDER: "gemini",
          X_SUMMARY_API_KEY: "synthetic",
          X_SUMMARY_STOP_ON_QUOTA: "1",
          X_SUMMARY_INCLUDE_VIDEO: "0",
        },
      }),
      err => err.code === 2 && /"processed": 1/.test(err.stdout) && /Paused on first quota/.test(err.stderr)
    );

    // 13. Constitution I check: bookmarks.jsonl MUST remain byte-for-byte untouched
    const jsonlHashAfter = crypto
      .createHash("sha256")
      .update(fs.readFileSync(jsonlPath))
      .digest("hex");
    assert.equal(jsonlHashAfter, jsonlHashBefore, "bookmarks.jsonl must never be modified!");

    console.log("✅ test-ai-summary: ALL assertions passed!");
  } finally {
    if (serverProc && !serverProc.killed) {
      serverProc.kill("SIGTERM");
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("❌ test-ai-summary failed:", err);
  process.exit(1);
});
