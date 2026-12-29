import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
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

// Valid GBK/GB18030 bytes for: "中文编码测试文章：你好世界正常解析内容"
const GBK_TITLE_BYTES = Buffer.from([
  0xd6, 0xd0, 0xce, 0xc4, // 中文
  0xb1, 0xe0, 0xc2, 0xeb, // 编码
  0xb2, 0xe2, 0xca, 0xd4, // 测试
  0xce, 0xc4, 0xd5, 0xc2, // 文章
]);
const GBK_SENTENCE_BYTES = Buffer.from([
  0xc4, 0xe3, 0xba, 0xc3, // 你好
  0xca, 0xc0, 0xbd, 0xe7, // 世界
  0xd5, 0xfd, 0xb3, 0xa3, // 正常
  0xbd, 0xe2, 0xce, 0xf6, // 解析
  0xc4, 0xda, 0xc8, 0xdd, // 内容
  0xa1, 0xa3, // 。
]);

async function startLocalFixtureWebServer() {
  let hitCount500 = 0;
  let hitCount403A = 0;
  let hitCount403B = 0;

  // Chinese body (~90KB UTF-8 across ~30,000 CJK chars) to verify 50KB UTF-8 BYTE cap (NOT 50,000 chars!)
  const longChineseBody = Array.from(
    { length: 600 },
    (_, i) => `<p>第${i + 1}段：这是一段用于验证归档正文严格按五十千字节上限截断的中文测试段落，包含多字节汉字与技术术语。</p>`
  ).join("\n");

  const gbkHtmlBuffer = Buffer.concat([
    Buffer.from('<!doctype html><html><head><meta charset="gbk"><title>', "ascii"),
    GBK_TITLE_BYTES,
    Buffer.from("</title></head><body><article><h1>", "ascii"),
    GBK_TITLE_BYTES,
    Buffer.from("</h1><p>", "ascii"),
    ...Array.from({ length: 8 }, () => GBK_SENTENCE_BYTES),
    Buffer.from("</p></article></body></html>", "ascii"),
  ]);

  const server = http.createServer((req, res) => {
    if (req.url === "/article-good") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><head><title>Deep Guide to Dynamic SQL Hyperedges</title>
        <meta property="og:site_name" content="SystemsBlog" /></head>
        <body><nav>Menu Home Login</nav><article>
          <h1>Deep Guide to Dynamic SQL Hyperedges</h1>
          <p>Traditional chunking breaks multi-hop entity reasoning across meeting notes.</p>
          <p>By extracting event cards into SQL tables and running query-time dynamic hyperedge joins, recall improves dramatically with full SQL explainability.</p>
          <pre><code>SELECT e2.* FROM events e1 JOIN events e2 ON e1.entity = e2.entity;</code></pre>
        </article><footer>Copyright 2026</footer></body></html>`);
      return;
    }
    if (req.url === "/article-second") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><head><title>Second Independent Reference Article</title>
        <meta property="og:site_name" content="SecondSite" /></head>
        <body><article>
          <h1>Second Independent Reference Article</h1>
          <p>This second linked article discusses deterministic WAL checkpoint intervals and read-only SQLite isolation for local agents.</p>
          <p>It must NEVER be misattributed to the first URL when both links appear in the same bookmark.</p>
        </article></body></html>`);
      return;
    }
    if (req.url === "/article-huge-zh") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><head><title>超长中文技术白皮书</title></head>
        <body><article><h1>超长中文技术白皮书</h1>${longChineseBody}</article></body></html>`);
      return;
    }
    if (req.url === "/article-gbk") {
      res.writeHead(200, { "Content-Type": "text/html; charset=gb2312" });
      res.end(gbkHtmlBuffer);
      return;
    }
    if (req.url === "/article-dash-title") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><head><title>---</title></head>
        <body><article><h1>Recovered Heading From Malformed Title Page</h1>
          <p>Some sites put punctuation-only separator strings inside the HTML title tag, which must be sanitized cleanly.</p>
          <p>Here is enough real technical paragraph content so Readability selects the body cleanly.</p>
        </article></body></html>`);
      return;
    }
    if (req.url === "/login-wall") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><head><title>Sign in - Example Accounts</title></head>
        <body><main><h1>Sign in</h1><p>Please sign in with your account credentials to continue viewing this private document across devices.</p></main></body></html>`);
      return;
    }
    if (req.url === "/flaky-500") {
      hitCount500++;
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("Upstream error");
      return;
    }
    if (req.url === "/blocked-403-a") {
      hitCount403A++;
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("Forbidden A");
      return;
    }
    if (req.url === "/blocked-403-b") {
      hitCount403B++;
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("Forbidden B");
      return;
    }
    if (req.url === "/fresh-after-cooldown") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><head><title>Fresh Queue Unstarved Article</title></head>
        <body><article><h1>Fresh Queue Unstarved Article</h1>
          <p>This article sits behind two 403 cooldown URLs and MUST still be archived when prefetch runs with --limit 1.</p>
          <p>Pre-filtering cooldown URLs before slicing the batch prevents queue starvation.</p>
        </article></body></html>`);
      return;
    }
    if (req.url === "/redirect-to-private") {
      res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" });
      res.end();
      return;
    }
    res.writeHead(404);
    res.end("Not found");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    port,
    getHitCount500: () => hitCount500,
    getHitCount403: () => hitCount403A + hitCount403B,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function withMcpClient(env, fn) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [MCP_ENTRY],
    env: { ...process.env, ...env },
    stderr: "pipe",
  });
  const client = new Client({ name: "direction-b-test", version: "1.0.0" });
  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xbm-dir-b-"));
  const web = await startLocalFixtureWebServer();
  let passed = 0;
  const pass = (msg) => {
    passed++;
    console.log(`PASS [${passed}]: ${msg}`);
  };

  try {
    // 1. SSRF Direct, Redirect Hop, and DNS-vs-SSRF Classification
    process.env.X_DATA_DIR = tmpDir;
    delete process.env.X_ALLOW_LOOPBACK_FOR_TEST;

    const ssrf = await import("../dist-mcp/server/lib/ssrf.js");
    assert.equal(await ssrf.isSafeUrl("http://127.0.0.1:8744/api/stats"), false);
    assert.equal(await ssrf.isSafeUrl("http://169.254.169.254/latest/meta-data"), false);
    assert.equal(await ssrf.isSafeUrl("http://10.0.0.1/admin"), false);
    assert.equal(await ssrf.isSafeUrl("http://localhost:3000/"), false);
    assert.equal(await ssrf.isSafeUrl("file:///etc/passwd"), false);

    const dnsCheck = await ssrf.checkUrlSafety("https://nonexistent-host-b1-test.invalid/path");
    assert.equal(dnsCheck.safe, false);
    assert.equal(dnsCheck.reason, "dns_error", "DNS ENOTFOUND must classify as dns_error, NOT ssrf");

    const privCheck = await ssrf.checkUrlSafety("http://169.254.169.254/latest/meta-data");
    assert.equal(privCheck.safe, false);
    assert.equal(privCheck.reason, "ssrf");

    process.env.X_ALLOW_LOOPBACK_FOR_TEST = "1";
    await assert.rejects(
      () => ssrf.fetchSafeWithRedirects(`http://127.0.0.1:${web.port}/redirect-to-private`),
      /SSRF_BLOCKED/
    );
    pass("SSRF blocks private/loopback/redirect-hop targets and separates DNS errors from SSRF blocks");

    // 2. Webpage Archiver: Readability, 50KB UTF-8 BYTE cap, GBK decoding, quality filters, DNS status, cooldown
    const archiver = await import("../dist-mcp/server/lib/webpage-archiver.js");
    const store = await import("../dist-mcp/server/lib/knowledge-store.js");

    // Skip video shells & Google login portals up front
    assert.equal(archiver.isArchivableExternalUrl("https://youtu.be/dQw4w9WgXcQ"), false);
    assert.equal(archiver.isArchivableExternalUrl("https://www.youtube.com/watch?v=abc"), false);
    assert.equal(archiver.isArchivableExternalUrl("https://accounts.google.com/v3/signin"), false);

    const goodUrl = `http://127.0.0.1:${web.port}/article-good`;
    const secondUrl = `http://127.0.0.1:${web.port}/article-second`;
    const rGood = await archiver.archiveExternalWebpage(goodUrl);
    assert.equal(rGood.ok, true);
    assert.equal(rGood.webpage?.title, "Deep Guide to Dynamic SQL Hyperedges");
    assert.match(rGood.webpage?.content || "", /dynamic hyperedge joins/i);
    assert.doesNotMatch(rGood.webpage?.content || "", /Menu Home Login/);

    const rSecond = await archiver.archiveExternalWebpage(secondUrl);
    assert.equal(rSecond.ok, true);
    assert.equal(rSecond.webpage?.title, "Second Independent Reference Article");

    // 50KB UTF-8 byte cap verified on multi-byte Chinese content (~90KB raw -> <=51,200 UTF-8 bytes)
    const hugeZhUrl = `http://127.0.0.1:${web.port}/article-huge-zh`;
    const rHugeZh = await archiver.archiveExternalWebpage(hugeZhUrl);
    assert.equal(rHugeZh.ok, true);
    const actualUtf8Bytes = Buffer.byteLength(rHugeZh.webpage?.content || "", "utf8");
    assert.ok(actualUtf8Bytes <= 50 * 1024, `Expected <= 51200 UTF-8 bytes, got ${actualUtf8Bytes}`);
    assert.match(rHugeZh.webpage?.content || "", /50KB UTF-8 上限截断/);

    // GBK-encoded page decodes cleanly without replacement chars
    const gbkUrl = `http://127.0.0.1:${web.port}/article-gbk`;
    const rGbk = await archiver.archiveExternalWebpage(gbkUrl);
    assert.equal(rGbk.ok, true, rGbk.error);
    assert.equal(rGbk.webpage?.title, "中文编码测试文章");
    assert.match(rGbk.webpage?.content || "", /你好世界正常解析内容/);
    assert.equal((rGbk.webpage?.content || "").includes("\uFFFD"), false);

    // Malformed "---" title sanitized cleanly to first heading
    const dashUrl = `http://127.0.0.1:${web.port}/article-dash-title`;
    const rDash = await archiver.archiveExternalWebpage(dashUrl);
    assert.equal(rDash.ok, true, rDash.error);
    assert.equal(rDash.webpage?.title, "Recovered Heading From Malformed Title Page");

    // Login wall rejected as blocked
    const loginUrl = `http://127.0.0.1:${web.port}/login-wall`;
    const rLogin = await archiver.archiveExternalWebpage(loginUrl);
    assert.equal(rLogin.ok, false);
    assert.equal(rLogin.status, "blocked");

    // DNS ENOTFOUND recorded as status="failed" (NOT "blocked")
    const dnsFailUrl = "https://nonexistent-host-b1-test.invalid/article";
    const rDnsFail = await archiver.archiveExternalWebpage(dnsFailUrl);
    assert.equal(rDnsFail.ok, false);
    assert.equal(rDnsFail.status, "failed");
    assert.match(rDnsFail.error || "", /DNS_ERROR/);

    // 7-day failure cooldown check
    const badUrl = `http://127.0.0.1:${web.port}/flaky-500`;
    const rFail1 = await archiver.archiveExternalWebpage(badUrl);
    assert.equal(rFail1.ok, false);
    assert.equal(web.getHitCount500(), 1);
    const rFail2 = await archiver.archiveExternalWebpage(badUrl);
    assert.equal(rFail2.ok, false);
    assert.equal(rFail2.skippedCooldown, true);
    assert.equal(web.getHitCount500(), 1);
    pass("Webpage archiver enforces 50KB UTF-8 byte cap, decodes GBK, filters login/video/garble/dash titles, classifies DNS errors, and honors cooldown");

    // 3. B.1 P0: prefetch-webpages.ts queue starvation check (pre-filter cooldown BEFORE --limit slice!)
    const prefetchDir = fs.mkdtempSync(path.join(os.tmpdir(), "xbm-prefetch-"));
    try {
      const blockedA = `http://127.0.0.1:${web.port}/blocked-403-a`;
      const blockedB = `http://127.0.0.1:${web.port}/blocked-403-b`;
      const freshC = `http://127.0.0.1:${web.port}/fresh-after-cooldown`;
      fs.writeFileSync(
        path.join(prefetchDir, "bookmarks.jsonl"),
        [
          JSON.stringify({ id: "P1", text: "b1", links: [blockedA] }),
          JSON.stringify({ id: "P2", text: "b2", links: [blockedB] }),
          JSON.stringify({ id: "P3", text: "b3", links: [freshC] }),
        ].join("\n") + "\n",
        "utf-8"
      );

      // Run 1 with --limit 2: hits blockedA & blockedB (both 403 -> enter 7-day cooldown)
      await execFileAsync(TSX_BIN, [path.join(PROJECT_ROOT, "scripts/prefetch-webpages.ts"), "--limit", "2"], {
        env: { ...process.env, X_DATA_DIR: prefetchDir, X_ALLOW_LOOPBACK_FOR_TEST: "1" },
      });
      assert.equal(web.getHitCount403(), 2);

      // Run 2 with --limit 1: MUST pre-filter blockedA & blockedB and archive freshC immediately!
      const { stdout: out2 } = await execFileAsync(
        TSX_BIN,
        [path.join(PROJECT_ROOT, "scripts/prefetch-webpages.ts"), "--limit", "1"],
        {
          env: { ...process.env, X_DATA_DIR: prefetchDir, X_ALLOW_LOOPBACK_FOR_TEST: "1" },
          encoding: "utf-8",
        }
      );
      assert.equal(web.getHitCount403(), 2, "Cooldown URLs must not be refetched");
      assert.match(out2, /Fresh Queue Unstarved Article/, "Batch --limit 1 must reach fresh URL behind cooldown URLs");
      assert.match(out2, /\+1 archived/);
    } finally {
      fs.rmSync(prefetchDir, { recursive: true, force: true });
    }
    delete process.env.X_ALLOW_LOOPBACK_FOR_TEST;
    pass("prefetch-webpages pre-filters cooldown URLs before slicing --limit (no queue starvation)");

    // 4. B.1 P2: GET /api/webpage-content is strictly read-only, POST /api/webpage-content/archive handles writes
    const routeCheckCode = `
      import assert from "node:assert/strict";
      import express from "express";
      import webpageRouter from "./server/routes/webpage.ts";
      (async () => {
        const app = express();
        app.use(express.json());
        app.use("/api/webpage-content", webpageRouter);
        const srv = app.listen(0, "127.0.0.1");
        await new Promise((r) => srv.once("listening", r));
        const port = srv.address().port;
        try {
          const missUrl = "http://127.0.0.1:${web.port}/fresh-after-cooldown";
          // GET even with ?fetch=1 must stay strictly read-only (404 on miss, zero writes)
          const rGetMiss = await fetch(\`http://127.0.0.1:\${port}/api/webpage-content?url=\${encodeURIComponent(missUrl)}&fetch=1\`);
          assert.equal(rGetMiss.status, 404);
          // POST /archive fetches and archives on demand
          const rPost = await fetch(\`http://127.0.0.1:\${port}/api/webpage-content/archive\`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url: missUrl }),
          });
          assert.equal(rPost.status, 200);
          const pJson = await rPost.json();
          assert.equal(pJson.ok, true);
          assert.equal(pJson.title, "Fresh Queue Unstarved Article");
          // Subsequent GET hits cache cleanly
          const rGetHit = await fetch(\`http://127.0.0.1:\${port}/api/webpage-content?url=\${encodeURIComponent(missUrl)}\`);
          assert.equal(rGetHit.status, 200);
          const hJson = await rGetHit.json();
          assert.equal(hJson.cached, true);
          // Cross-origin POST rejected with 403
          const rCross = await fetch(\`http://127.0.0.1:\${port}/api/webpage-content/archive\`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
            body: JSON.stringify({ url: missUrl }),
          });
          assert.equal(rCross.status, 403);
        } finally {
          srv.close();
        }
      })().catch((e) => {
        console.error(e);
        process.exit(1);
      });
    `;
    const routeTmp = fs.mkdtempSync(path.join(os.tmpdir(), "xbm-route-"));
    try {
      await execFileAsync(TSX_BIN, ["-e", routeCheckCode], {
        cwd: PROJECT_ROOT,
        env: { ...process.env, X_DATA_DIR: routeTmp, X_ALLOW_LOOPBACK_FOR_TEST: "1" },
      });
    } finally {
      fs.rmSync(routeTmp, { recursive: true, force: true });
    }
    pass("GET /api/webpage-content is strictly read-only while POST /api/webpage-content/archive enforces same-origin writes");

    // Seed bookmarks fixture referencing single-link + multi-link archived webpages + cross-language tweets
    const bookmarks = [
      {
        id: "910001",
        url: "https://x.com/alice_ai/status/910001",
        text: "Why long agent conversations degrade: Context Rot and attention dilution in 128k windows.",
        authorHandle: "alice_ai",
        authorName: "Alice AI",
        postedAt: "2026-10-01T08:00:00Z",
        bookmarkedAt: "2026-10-02T08:00:00Z",
        links: [],
        media: [],
        engagement: { likeCount: 50, bookmarkCount: 30 },
      },
      {
        id: "910002",
        url: "https://x.com/bob_sys/status/910002",
        text: "Two great external writeups on relational retrieval and SQLite WAL isolation!",
        authorHandle: "bob_sys",
        authorName: "Bob Sys",
        postedAt: "2026-10-03T08:00:00Z",
        bookmarkedAt: "2026-10-04T08:00:00Z",
        links: [goodUrl, secondUrl],
        media: [],
        engagement: { likeCount: 40, bookmarkCount: 25 },
      },
      {
        id: "910003",
        url: "https://x.com/carol_rag/status/910003",
        text: "RAG 评测方案甲：建立固定测试集与原子事实诊断，严格评估 Top-k 召回。Retrieval Augmented Generation benchmarks.",
        authorHandle: "carol_rag",
        authorName: "Carol RAG",
        postedAt: "2026-10-05T08:00:00Z",
        bookmarkedAt: "2026-10-06T08:00:00Z",
        links: [],
        media: [],
        engagement: { likeCount: 45, bookmarkCount: 20 },
      },
      {
        id: "910004",
        url: "https://x.com/dave_rag/status/910004",
        text: "RAG 评测方案乙：随便挑两个问题肉眼看看回答流不流畅就行，不用测试集。",
        authorHandle: "dave_rag",
        authorName: "Dave RAG",
        postedAt: "2026-10-07T08:00:00Z",
        bookmarkedAt: "2026-10-08T08:00:00Z",
        links: [],
        media: [],
        engagement: { likeCount: 48, bookmarkCount: 22 },
      },
      {
        id: "910005",
        url: "https://x.com/eve_multi/status/910005",
        text: "Multi-Agent Orchestration: isolating subagent workspaces and handoff contracts.",
        authorHandle: "eve_multi",
        authorName: "Eve Multi",
        postedAt: "2026-10-09T08:00:00Z",
        bookmarkedAt: "2026-10-10T08:00:00Z",
        links: [],
        media: [],
        engagement: { likeCount: 60, bookmarkCount: 35 },
      },
      {
        id: "910006",
        url: "https://x.com/frank_disk/status/910006",
        text: "Local storage average disk latency measurements when you drag files across partitions.",
        authorHandle: "frank_disk",
        authorName: "Frank Disk",
        postedAt: "2026-10-11T08:00:00Z",
        bookmarkedAt: "2026-10-12T08:00:00Z",
        links: [],
        media: [],
        engagement: { likeCount: 15, bookmarkCount: 8 },
      },
    ];
    fs.writeFileSync(
      path.join(tmpDir, "bookmarks.jsonl"),
      bookmarks.map((b) => JSON.stringify(b)).join("\n") + "\n",
      "utf-8"
    );
    store.closeKnowledgeDb();

    // 5. Multi-link bookmark per-URL attribution + Overview dual-unit counts
    await withMcpClient(
      {
        X_DATA_DIR: tmpDir,
        X_LEARNING_MODE: "1",
        X_ALLOWED_SCOPES: "global,project:beta",
        X_EMBED_PROVIDER: "none",
      },
      async (client) => {
        const sWeb = await client.callTool({
          name: "xbookmarks_search",
          arguments: { query: "hyperedge explainability", response_format: "json" },
        });
        const pWeb = JSON.parse(sWeb.content[0].text);
        assert.equal(pWeb.total, 1);
        assert.equal(pWeb.items[0].id, "910002");
        assert.ok(pWeb.items[0].matchedFields.includes("webpage"));

        // Multi-link bookmark MUST return distinct per-URL entries in `webpages[]` (no misattribution!)
        const gWebJson = JSON.parse(
          (
            await client.callTool({
              name: "xbookmarks_get",
              arguments: {
                ids: ["910002"],
                include_webpage: true,
                max_webpage_chars: 1000,
                response_format: "json",
              },
            })
          ).content[0].text
        );
        const bm2 = gWebJson.found[0];
        assert.equal(bm2.webpages.length, 2, "Multi-link bookmark must return 2 independent webpage entries");
        assert.equal(bm2.webpages[0].url, goodUrl);
        assert.equal(bm2.webpages[0].title, "Deep Guide to Dynamic SQL Hyperedges");
        assert.match(bm2.webpages[0].content, /SELECT e2/);
        assert.equal(bm2.webpages[1].url, secondUrl);
        assert.equal(bm2.webpages[1].title, "Second Independent Reference Article");
        assert.match(bm2.webpages[1].content, /deterministic WAL checkpoint/);
        assert.equal(bm2.webpageUrl, undefined, "Multi-link bookmark must NOT expose misleading single webpageUrl");

        const gWebMd = (
          await client.callTool({
            name: "xbookmarks_get",
            arguments: { ids: ["910002"], include_webpage: true, response_format: "markdown" },
          })
        ).content[0].text;
        assert.match(gWebMd, new RegExp(`外链归档正文 \\(1/2\\).*${goodUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
        assert.match(gWebMd, new RegExp(`外链归档正文 \\(2/2\\).*${secondUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));

        const ovJson = JSON.parse(
          (await client.callTool({ name: "xbookmarks_overview", arguments: { response_format: "json" } })).content[0].text
        );
        assert.equal(ovJson.webpagesCached, 1, "1 bookmark has archived webpages");
        assert.ok(ovJson.webpagesArchivedUrls >= 2, "At least 2 unique archived URLs reported separately");
        pass("Multi-link bookmarks preserve per-URL webpage attribution and overview separates bookmark vs URL counts");

        // 6. Query Aliases (1-hop, remedy hint, hard filters, AND B.1 ASCII word-boundary protection!)
        const learnAlias = await client.callTool({
          name: "xbookmarks_learn",
          arguments: {
            action: "feedback",
            request_id: "req_dirb_alias_1",
            turns: [{ kind: "confirmation", summary: "确认『越聊越笨』与『rag』映射" }],
            aliases: [
              { term: "越聊越笨", expansion: "Context Rot", relation: "synonym" },
              { term: "Context Rot", expansion: "ShouldNeverTwoHop", relation: "synonym" },
              { term: "越聊越笨", expansion: "Context Compaction", relation: "remedy" },
              { term: "rag", expansion: "Retrieval Augmented Generation", relation: "synonym" },
            ],
            response_format: "json",
          },
        });
        assert.ok(!learnAlias.isError, learnAlias.content[0].text);
        const aliasReceipt = JSON.parse(learnAlias.content[0].text);

        // CJK substring works ("模型越聊越笨" triggers "越聊越笨")
        const sCjk = JSON.parse(
          (await client.callTool({ name: "xbookmarks_search", arguments: { query: "为什么模型越聊越笨", response_format: "json" } })).content[0].text
        );
        assert.equal(sCjk.items[0].id, "910001");
        assert.deepEqual(sCjk.personalization.expanded_synonyms, ["Context Rot"]);
        assert.equal(sCjk.personalization.hints[0].relation, "remedy");

        // B.1 ASCII word-boundary guard: "storage average drag" MUST NOT trigger "rag" alias!
        const sStorage = JSON.parse(
          (await client.callTool({ name: "xbookmarks_search", arguments: { query: "storage average drag", response_format: "json" } })).content[0].text
        );
        assert.deepEqual(sStorage.personalization.expanded_synonyms, [], "'rag' alias must NOT match inside 'storage'/'average'/'drag'");

        // Mixed Chinese-English boundary ("如何做rag评测") and spaced ASCII ("rag pipeline") MUST trigger "rag"
        const sMixedRag = JSON.parse(
          (await client.callTool({ name: "xbookmarks_search", arguments: { query: "如何做rag评测", response_format: "json" } })).content[0].text
        );
        assert.deepEqual(sMixedRag.personalization.expanded_synonyms, ["Retrieval Augmented Generation"]);

        // Hard filters & match_mode='all' & personalize=false still preserved
        assert.equal(
          JSON.parse((await client.callTool({ name: "xbookmarks_search", arguments: { query: "越聊越笨 author:bob_sys", response_format: "json" } })).content[0].text).total,
          0
        );
        assert.equal(
          JSON.parse((await client.callTool({ name: "xbookmarks_search", arguments: { query: "越聊越笨", match_mode: "all", response_format: "json" } })).content[0].text).total,
          0
        );
        assert.equal(
          JSON.parse((await client.callTool({ name: "xbookmarks_search", arguments: { query: "越聊越笨", personalize: false, response_format: "json" } })).content[0].text).total,
          0
        );
        pass("Query aliases enforce ASCII word boundaries (blocking 'rag' in 'storage'), support CJK/mixed queries, and keep hard filters intact");

        // 7. B.1 P0: Cross-request signal reuse MUST be rejected in action="feedback" + strict (scope, intent) isolation!
        const recSig = JSON.parse(
          (
            await client.callTool({
              name: "xbookmarks_learn",
              arguments: {
                action: "record",
                request_id: "req_dirb_rec_sig",
                discussion_id: "disc_b1_sig",
                turns: [
                  { interaction_id: "turn_b1_pos", kind: "confirmation", summary: "910003 才是严肃的 Top-k 评测方案" },
                  { interaction_id: "turn_b1_neg", kind: "objection", summary: "910004 肉眼看回答不符合评测意图" },
                ],
                response_format: "json",
              },
            })
          ).content[0].text
        );
        assert.equal(recSig.discussion_id, "disc_b1_sig");

        const fbArgs = {
          action: "feedback",
          request_id: "req_dirb_fb_1",
          discussion_id: "disc_b1_sig",
          feedback: [
            { intent: "rag-eval", tweet_id: "910003", direction: "positive", reason: "包含固定测试集", signal_id: "turn_b1_pos" },
            { intent: "rag-eval", tweet_id: "910004", direction: "negative", reason: "无量化指标", signal_id: "turn_b1_neg" },
          ],
          response_format: "json",
        };
        const learnFb = await client.callTool({ name: "xbookmarks_learn", arguments: fbArgs });
        assert.ok(!learnFb.isError, learnFb.content[0].text);
        const fbReceipt = JSON.parse(learnFb.content[0].text);

        // Same request_id replays idempotently
        const replayFb = JSON.parse((await client.callTool({ name: "xbookmarks_learn", arguments: fbArgs })).content[0].text);
        assert.equal(replayFb.replayed, true);
        assert.equal(replayFb.learning_event_id, fbReceipt.learning_event_id);

        // DIFFERENT request_id reusing the SAME signal_id MUST be rejected with SIGNAL_REQUIRED!
        const dupSignalFb = await client.callTool({
          name: "xbookmarks_learn",
          arguments: {
            ...fbArgs,
            request_id: "req_dirb_fb_reuse_attack",
            feedback: [
              { intent: "rag-eval", tweet_id: "910003", direction: "positive", reason: "试图重复放大权重", signal_id: "turn_b1_pos" },
            ],
          },
        });
        assert.equal(dupSignalFb.isError, true, "Cross-request signal reuse in action='feedback' MUST be rejected");
        assert.equal(JSON.parse(dupSignalFb.content[0].text).code, "SIGNAL_REQUIRED");

        // Global feedback works in global scope
        const tunedGlobal = JSON.parse(
          (
            await client.callTool({
              name: "xbookmarks_search",
              arguments: { query: "RAG 评测方案", scope: "global", intent: "rag-eval", response_format: "json" },
            })
          ).content[0].text
        );
        assert.equal(tunedGlobal.items[0].id, "910003");
        assert.equal(tunedGlobal.items[0].feedbackMultiplier, 1.025);

        // B.1 P1: Global feedback MUST NOT leak into authorized project:beta scope!
        const isolatedProj = JSON.parse(
          (
            await client.callTool({
              name: "xbookmarks_search",
              arguments: { query: "RAG 评测方案", scope: "project:beta", intent: "rag-eval", response_format: "json" },
            })
          ).content[0].text
        );
        assert.equal(
          isolatedProj.personalization.feedback_adjusted_ids.length,
          0,
          "Global retrieval_feedback must NEVER leak into project:beta scope"
        );

        // Atomic undo of feedback & aliases
        assert.ok(
          !(
            await client.callTool({
              name: "xbookmarks_learn",
              arguments: { action: "undo", request_id: "req_dirb_undo_fb", target_event_id: fbReceipt.learning_event_id, reason: "撤销测试反馈" },
            })
          ).isError
        );
        assert.ok(
          !(
            await client.callTool({
              name: "xbookmarks_learn",
              arguments: { action: "undo", request_id: "req_dirb_undo_alias", target_event_id: aliasReceipt.learning_event_id, reason: "撤销测试别名" },
            })
          ).isError
        );
        pass("Feedback blocks cross-request signal reuse, enforces strict (scope, intent) isolation, and undoes atomically");

        // 8. Hybrid mode seamless fallback when no vectors exist
        const fallbackRes = JSON.parse(
          (
            await client.callTool({
              name: "xbookmarks_search",
              arguments: { query: "Context Rot", match_mode: "hybrid", response_format: "json" },
            })
          ).content[0].text
        );
        assert.equal(fallbackRes.retrievalMode, "bm25_fallback");
        assert.equal(fallbackRes.total, 1);
        pass("match_mode='hybrid' degrades gracefully to BM25 when embeddings are unconfigured");
      }
    );

    // 9. Build Embeddings (incremental content_hash cache) + Hybrid RRF Cross-Language Recall
    process.env.X_DATA_DIR = tmpDir;
    process.env.X_EMBED_PROVIDER = "mock";
    const embeddings = await import("../dist-mcp/server/lib/embeddings.js");
    const knowledge = await import("../dist-mcp/mcp/knowledge.js");

    const idx = knowledge.getKnowledgeIndex();
    const embedInputs = idx.docs.map((d) => ({
      id: d.id,
      authorHandle: d.authorHandle,
      authorName: d.authorName,
      topics: d.topics,
      text: d.text,
      quotedText: d.quotedTweet?.text,
      articleTitle: d.articleTitle,
      articleContent: d.articleContent,
      webpageTitle: d.webpageTitle,
      webpageContent: d.webpageContent,
    }));

    const build1 = await embeddings.indexBookmarksEmbeddings(embedInputs);
    assert.ok(build1.chunksEmbeddedNew >= 6);
    assert.equal(build1.chunksSkippedCached, 0);

    const build2 = await embeddings.indexBookmarksEmbeddings(embedInputs);
    assert.equal(build2.chunksEmbeddedNew, 0);
    assert.equal(build2.chunksSkippedCached, build1.chunksTotal);
    pass("Incremental embedding builder caches content_hash and skips unchanged chunks on re-run");

    await withMcpClient(
      { X_DATA_DIR: tmpDir, X_LEARNING_MODE: "1", X_EMBED_PROVIDER: "mock" },
      async (client) => {
        const rrfRes = JSON.parse(
          (
            await client.callTool({
              name: "xbookmarks_search",
              arguments: { query: "多智能体编排", match_mode: "hybrid", response_format: "json" },
            })
          ).content[0].text
        );
        assert.equal(rrfRes.retrievalMode, "hybrid_rrf");
        assert.equal(rrfRes.items[0].id, "910005");
        assert.ok(rrfRes.items[0].matchedFields.includes("semantic"));

        const rrfFiltered = JSON.parse(
          (
            await client.callTool({
              name: "xbookmarks_search",
              arguments: { query: "多智能体编排 author:bob_sys", match_mode: "hybrid", response_format: "json" },
            })
          ).content[0].text
        );
        assert.equal(rrfFiltered.total, 0);
        pass("Hybrid RRF recalls cross-language English bookmarks while strictly enforcing hard filters");
      }
    );

    // 10. B.1 P0: 20-identical-doc Hybrid RRF stress test proving 5% feedback NEVER double-applies (no +21% jump!)
    const rrfStressDir = fs.mkdtempSync(path.join(os.tmpdir(), "xbm-rrf-stress-"));
    try {
      const identicalDocs = Array.from({ length: 20 }, (_, i) => {
        const day = String(20 - i).padStart(2, "0");
        return {
          id: `8800${String(i + 1).padStart(2, "0")}`,
          url: `https://x.com/stress/status/8800${String(i + 1).padStart(2, "0")}`,
          text: "Multi-Agent Orchestration patterns for isolated subagent workspace handoffs.",
          authorHandle: "stress",
          authorName: "Stress",
          postedAt: `2026-10-${day}T08:00:00Z`,
          bookmarkedAt: `2026-10-${day}T08:00:00Z`,
          links: [],
          media: [],
          engagement: { likeCount: 10, bookmarkCount: 10 },
        };
      });
      fs.writeFileSync(
        path.join(rrfStressDir, "bookmarks.jsonl"),
        identicalDocs.map((b) => JSON.stringify(b)).join("\n") + "\n",
        "utf-8"
      );

      // Build mock embeddings in isolated subprocess so DATA_DIR & cache are fresh
      await execFileAsync(TSX_BIN, [path.join(PROJECT_ROOT, "scripts/build-embeddings.ts")], {
        env: { ...process.env, X_DATA_DIR: rrfStressDir, X_EMBED_PROVIDER: "mock" },
      });

      await withMcpClient(
        { X_DATA_DIR: rrfStressDir, X_LEARNING_MODE: "1", X_EMBED_PROVIDER: "mock", X_FEEDBACK_CAP: "0.05" },
        async (client) => {
          const targetId = "880020"; // Ranks 20th before feedback
          const before = JSON.parse(
            (
              await client.callTool({
                name: "xbookmarks_search",
                arguments: { query: "Multi-Agent Orchestration", match_mode: "hybrid", intent: "stress-rrf", limit: 25, response_format: "json" },
              })
            ).content[0].text
          );
          assert.equal(before.retrievalMode, "hybrid_rrf");
          const baseScore = before.items.find((it) => it.id === targetId)?.score;
          assert.ok(baseScore > 0);

          // Apply 2 distinct positive feedback signals (reaches full +5% cap)
          await client.callTool({
            name: "xbookmarks_learn",
            arguments: {
              action: "feedback",
              request_id: "req_stress_fb_1",
              turns: [{ kind: "confirmation", summary: "first positive confirmation" }],
              feedback: [{ intent: "stress-rrf", tweet_id: targetId, direction: "positive", reason: "vote 1" }],
            },
          });
          await client.callTool({
            name: "xbookmarks_learn",
            arguments: {
              action: "feedback",
              request_id: "req_stress_fb_2",
              turns: [{ kind: "confirmation", summary: "second positive confirmation" }],
              feedback: [{ intent: "stress-rrf", tweet_id: targetId, direction: "positive", reason: "vote 2" }],
            },
          });

          const after = JSON.parse(
            (
              await client.callTool({
                name: "xbookmarks_search",
                arguments: { query: "Multi-Agent Orchestration", match_mode: "hybrid", intent: "stress-rrf", limit: 25, response_format: "json" },
              })
            ).content[0].text
          );
          const boosted = after.items.find((it) => it.id === targetId);
          assert.ok(boosted);
          const gainRatio = (boosted.score - baseScore) / baseScore;
          assert.ok(
            gainRatio > 0.045 && gainRatio <= 0.052,
            `Expected single post-RRF +5% gain (4.5%..5.2%), got +${(gainRatio * 100).toFixed(2)}% (base=${baseScore}, boosted=${boosted.score})`
          );
        }
      );
    } finally {
      fs.rmSync(rrfStressDir, { recursive: true, force: true });
    }
    pass("20-identical-doc Hybrid RRF stress test confirms +5% feedback applies strictly ONCE (no +21% double-boost)");

    console.log(`\nALL ${passed}/${passed} DIRECTION B & B.1 HARDENING REGRESSION TESTS PASSED!`);
  } finally {
    await web.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("DIRECTION B TEST FAILED:", err);
  process.exit(1);
});
