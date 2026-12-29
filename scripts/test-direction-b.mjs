import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, "..");
const MCP_ENTRY = path.join(PROJECT_ROOT, "dist-mcp/mcp/index.js");

async function startLocalFixtureWebServer() {
  let hitCount500 = 0;
  const longBody = Array.from(
    { length: 900 },
    (_, i) => `<p>Section ${i + 1}: Zero-trust edge authentication with hyperedge SQL joins and durable WAL snapshots.</p>`
  ).join("\n");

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
    if (req.url === "/article-huge") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><head><title>Huge Technical Reference</title></head>
        <body><article><h1>Huge Technical Reference</h1>${longBody}</article></body></html>`);
      return;
    }
    if (req.url === "/flaky-500") {
      hitCount500++;
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("Upstream error");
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
    // 1. SSRF Direct & Open-Redirect Hop Protection (default loopback blocked)
    process.env.X_DATA_DIR = tmpDir;
    delete process.env.X_ALLOW_LOOPBACK_FOR_TEST;

    const ssrf = await import("../dist-mcp/server/lib/ssrf.js");
    assert.equal(await ssrf.isSafeUrl("http://127.0.0.1:8744/api/stats"), false);
    assert.equal(await ssrf.isSafeUrl("http://169.254.169.254/latest/meta-data"), false);
    assert.equal(await ssrf.isSafeUrl("http://10.0.0.1/admin"), false);
    assert.equal(await ssrf.isSafeUrl("http://localhost:3000/"), false);
    assert.equal(await ssrf.isSafeUrl("file:///etc/passwd"), false);

    // Enable loopback strictly for testing local fixture HTTP server, while 169.254.169.254 stays blocked!
    process.env.X_ALLOW_LOOPBACK_FOR_TEST = "1";
    await assert.rejects(
      () => ssrf.fetchSafeWithRedirects(`http://127.0.0.1:${web.port}/redirect-to-private`),
      /SSRF_BLOCKED/
    );
    pass("SSRF blocks loopback/private/metadata IPs and blocks open-redirect hops to 169.254.169.254");

    // 2. Webpage Archiver: Readability Markdown, 50KB cap, and 7-day failure cooldown
    const archiver = await import("../dist-mcp/server/lib/webpage-archiver.js");
    const store = await import("../dist-mcp/server/lib/knowledge-store.js");

    const goodUrl = `http://127.0.0.1:${web.port}/article-good`;
    const rGood = await archiver.archiveExternalWebpage(goodUrl);
    assert.equal(rGood.ok, true);
    assert.equal(rGood.webpage?.title, "Deep Guide to Dynamic SQL Hyperedges");
    assert.match(rGood.webpage?.content || "", /dynamic hyperedge joins/i);
    assert.doesNotMatch(rGood.webpage?.content || "", /Menu Home Login/);

    const hugeUrl = `http://127.0.0.1:${web.port}/article-huge`;
    const rHuge = await archiver.archiveExternalWebpage(hugeUrl);
    assert.equal(rHuge.ok, true);
    assert.ok((rHuge.webpage?.content.length || 0) <= 50_200, "Webpage archive must respect 50KB cap");
    assert.match(rHuge.webpage?.content || "", /50000 字符上限截断/);

    const badUrl = `http://127.0.0.1:${web.port}/flaky-500`;
    const rFail1 = await archiver.archiveExternalWebpage(badUrl);
    assert.equal(rFail1.ok, false);
    assert.equal(web.getHitCount500(), 1);

    const rFail2 = await archiver.archiveExternalWebpage(badUrl);
    assert.equal(rFail2.ok, false);
    assert.equal(rFail2.skippedCooldown, true);
    assert.equal(web.getHitCount500(), 1, "7-day cooldown must prevent re-fetching failed URL");
    delete process.env.X_ALLOW_LOOPBACK_FOR_TEST;
    pass("Webpage archiver extracts clean Markdown, enforces 50KB cap, and honors 7-day failure cooldown");

    // Seed bookmarks fixture referencing archived webpage + cross-language English tweets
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
        text: "Great external writeup on relational retrieval!",
        authorHandle: "bob_sys",
        authorName: "Bob Sys",
        postedAt: "2026-10-03T08:00:00Z",
        bookmarkedAt: "2026-10-04T08:00:00Z",
        links: [goodUrl],
        media: [],
        engagement: { likeCount: 40, bookmarkCount: 25 },
      },
      {
        id: "910003",
        url: "https://x.com/carol_rag/status/910003",
        text: "RAG 评测方案甲：建立固定测试集与原子事实诊断，严格评估 Top-k 召回。",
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
    ];
    fs.writeFileSync(
      path.join(tmpDir, "bookmarks.jsonl"),
      bookmarks.map((b) => JSON.stringify(b)).join("\n") + "\n",
      "utf-8"
    );
    store.closeKnowledgeDb();

    // 3. Webpage content indexed in xbookmarks_search & paginated in xbookmarks_get
    await withMcpClient(
      { X_DATA_DIR: tmpDir, X_LEARNING_MODE: "1", X_EMBED_PROVIDER: "none" },
      async (client) => {
        const sWeb = await client.callTool({
          name: "xbookmarks_search",
          arguments: { query: "hyperedge explainability", response_format: "json" },
        });
        const pWeb = JSON.parse(sWeb.content[0].text);
        assert.equal(pWeb.total, 1);
        assert.equal(pWeb.items[0].id, "910002");
        assert.ok(pWeb.items[0].matchedFields.includes("webpage"));
        assert.match(pWeb.items[0].webpageSnippet || "", /hyperedge/i);

        const gWeb = await client.callTool({
          name: "xbookmarks_get",
          arguments: {
            ids: ["910002"],
            include_webpage: true,
            max_webpage_chars: 500,
            response_format: "json",
          },
        });
        const gp = JSON.parse(gWeb.content[0].text);
        assert.equal(gp.found[0].webpageTitle, "Deep Guide to Dynamic SQL Hyperedges");
        assert.match(gp.found[0].webpageContent, /SELECT e2/);
        pass("Archived webpage content is searchable in xbookmarks_search and readable in xbookmarks_get");

        // 4. Query Aliases (synonym 1-hop expansion vs related/remedy hints + hard-filter preservation)
        const sBefore = await client.callTool({
          name: "xbookmarks_search",
          arguments: { query: "越聊越笨", response_format: "json" },
        });
        assert.equal(JSON.parse(sBefore.content[0].text).total, 0);

        const learnAlias = await client.callTool({
          name: "xbookmarks_learn",
          arguments: {
            action: "feedback",
            request_id: "req_dirb_alias_1",
            turns: [{ kind: "confirmation", summary: "确认『越聊越笨』对应 Context Rot，压缩是处理手段" }],
            aliases: [
              { term: "越聊越笨", expansion: "Context Rot", relation: "synonym" },
              { term: "Context Rot", expansion: "ShouldNeverTwoHop", relation: "synonym" },
              { term: "越聊越笨", expansion: "Context Compaction", relation: "remedy" },
              { intent: "only-rag", term: "越聊越笨", expansion: "ScopedOnlyTerm", relation: "synonym" },
            ],
            response_format: "json",
          },
        });
        assert.ok(!learnAlias.isError, learnAlias.content[0].text);
        const aliasReceipt = JSON.parse(learnAlias.content[0].text);
        assert.equal(aliasReceipt.affected.aliases, 4);

        const sAfter = await client.callTool({
          name: "xbookmarks_search",
          arguments: { query: "越聊越笨", response_format: "json" },
        });
        const pAfter = JSON.parse(sAfter.content[0].text);
        assert.equal(pAfter.total, 1);
        assert.equal(pAfter.items[0].id, "910001");
        assert.deepEqual(pAfter.personalization.expanded_synonyms, ["Context Rot"]);
        assert.equal(pAfter.personalization.hints.length, 1);
        assert.equal(pAfter.personalization.hints[0].relation, "remedy");

        // Hard filters & match_mode='all' & personalize=false must NEVER be relaxed by aliases
        const sFilteredOut = await client.callTool({
          name: "xbookmarks_search",
          arguments: { query: "越聊越笨 author:bob_sys", response_format: "json" },
        });
        assert.equal(JSON.parse(sFilteredOut.content[0].text).total, 0);

        const sMatchAll = await client.callTool({
          name: "xbookmarks_search",
          arguments: { query: "越聊越笨", match_mode: "all", response_format: "json" },
        });
        assert.equal(JSON.parse(sMatchAll.content[0].text).total, 0);

        const sPersonalizeOff = await client.callTool({
          name: "xbookmarks_search",
          arguments: { query: "越聊越笨", personalize: false, response_format: "json" },
        });
        assert.equal(JSON.parse(sPersonalizeOff.content[0].text).total, 0);
        pass("Query aliases perform 1-hop synonym bridging, keep remedy as hint-only, and preserve hard filters");

        // 5. Intent-scoped retrieval_feedback & guardrails + atomic undo
        const badFb = await client.callTool({
          name: "xbookmarks_learn",
          arguments: {
            action: "feedback",
            request_id: "req_dirb_bad_fb",
            turns: [{ kind: "objection", summary: "这篇不相关" }],
            feedback: [{ intent: "*", tweet_id: "910004", direction: "negative", reason: "通配符意图应被拒绝" }],
            response_format: "json",
          },
        });
        assert.equal(badFb.isError, true);

        const baseRag = JSON.parse(
          (
            await client.callTool({
              name: "xbookmarks_search",
              arguments: { query: "RAG 评测方案", intent: "rag-eval", response_format: "json" },
            })
          ).content[0].text
        );
        assert.equal(baseRag.total, 2);

        const learnFb = await client.callTool({
          name: "xbookmarks_learn",
          arguments: {
            action: "feedback",
            request_id: "req_dirb_fb_1",
            turns: [
              { kind: "confirmation", summary: "910003 才是严肃的 Top-k 评测方案" },
              { kind: "objection", summary: "910004 肉眼看回答不符合评测意图" },
            ],
            feedback: [
              { intent: "rag-eval", tweet_id: "910003", direction: "positive", reason: "包含固定测试集" },
              { intent: "rag-eval", tweet_id: "910004", direction: "negative", reason: "无量化指标" },
            ],
            response_format: "json",
          },
        });
        assert.ok(!learnFb.isError, learnFb.content[0].text);
        const fbReceipt = JSON.parse(learnFb.content[0].text);

        const tunedRag = JSON.parse(
          (
            await client.callTool({
              name: "xbookmarks_search",
              arguments: { query: "RAG 评测方案", intent: "rag-eval", response_format: "json" },
            })
          ).content[0].text
        );
        assert.equal(tunedRag.items[0].id, "910003");
        assert.ok(tunedRag.items[0].feedbackMultiplier > 1);
        assert.ok(tunedRag.items[1].feedbackMultiplier < 1);

        // Unrelated query with same intent MUST NOT promote 910003 from 0 score
        const zeroRel = JSON.parse(
          (
            await client.callTool({
              name: "xbookmarks_search",
              arguments: { query: "hyperedge", intent: "rag-eval", response_format: "json" },
            })
          ).content[0].text
        );
        assert.ok(!zeroRel.items.some((i) => i.id === "910003"));

        // Different intent MUST NOT apply rag-eval feedback
        const otherIntent = JSON.parse(
          (
            await client.callTool({
              name: "xbookmarks_search",
              arguments: { query: "RAG 评测方案", intent: "other-intent", response_format: "json" },
            })
          ).content[0].text
        );
        assert.equal(otherIntent.personalization.feedback_adjusted_ids.length, 0);

        // Atomic Undo of feedback & aliases
        const undoFb = await client.callTool({
          name: "xbookmarks_learn",
          arguments: {
            action: "undo",
            request_id: "req_dirb_undo_fb",
            target_event_id: fbReceipt.learning_event_id,
            reason: "撤销测试反馈",
            response_format: "json",
          },
        });
        assert.ok(!undoFb.isError);

        const undoAlias = await client.callTool({
          name: "xbookmarks_learn",
          arguments: {
            action: "undo",
            request_id: "req_dirb_undo_alias",
            target_event_id: aliasReceipt.learning_event_id,
            reason: "撤销测试词汇映射",
            response_format: "json",
          },
        });
        assert.ok(!undoAlias.isError);

        const afterUndo = JSON.parse(
          (
            await client.callTool({
              name: "xbookmarks_search",
              arguments: { query: "越聊越笨", response_format: "json" },
            })
          ).content[0].text
        );
        assert.equal(afterUndo.total, 0);
        pass("Intent-scoped feedback bounds multipliers, isolates intents, blocks 0-score promotion, and undoes cleanly");

        // 6. Hybrid mode seamless fallback when no vectors exist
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

    // 7. Build Embeddings (incremental content_hash cache) + Hybrid RRF Cross-Language Recall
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
    assert.ok(build1.chunksEmbeddedNew >= 5);
    assert.equal(build1.chunksSkippedCached, 0);

    const build2 = await embeddings.indexBookmarksEmbeddings(embedInputs);
    assert.equal(build2.chunksEmbeddedNew, 0, "Second incremental run must skip 100% unchanged chunks");
    assert.equal(build2.chunksSkippedCached, build1.chunksTotal);
    pass("Incremental embedding builder caches content_hash and skips unchanged chunks on re-run");

    await withMcpClient(
      { X_DATA_DIR: tmpDir, X_LEARNING_MODE: "1", X_EMBED_PROVIDER: "mock" },
      async (client) => {
        // Pure Chinese query with ZERO aliases learned recalls pure-English Multi-Agent tweet via Hybrid RRF!
        const rrfRes = JSON.parse(
          (
            await client.callTool({
              name: "xbookmarks_search",
              arguments: { query: "多智能体编排", match_mode: "hybrid", response_format: "json" },
            })
          ).content[0].text
        );
        assert.equal(rrfRes.retrievalMode, "hybrid_rrf");
        assert.ok(rrfRes.total >= 1);
        assert.equal(rrfRes.items[0].id, "910005");
        assert.ok(rrfRes.items[0].matchedFields.includes("semantic"));

        // Hard filter STILL strictly enforced in Hybrid RRF!
        const rrfFiltered = JSON.parse(
          (
            await client.callTool({
              name: "xbookmarks_search",
              arguments: {
                query: "多智能体编排 author:bob_sys",
                match_mode: "hybrid",
                response_format: "json",
              },
            })
          ).content[0].text
        );
        assert.equal(rrfFiltered.total, 0);
        pass("Hybrid RRF recalls cross-language English bookmarks while strictly enforcing hard filters");
      }
    );

    console.log(`\nALL ${passed}/${passed} DIRECTION B REGRESSION TESTS PASSED!`);
  } finally {
    await web.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error("DIRECTION B TEST FAILED:", err);
  process.exit(1);
});
