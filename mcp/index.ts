#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadLocalEnv } from "../server/lib/env-loader.js";
import { isLearningEnabled } from "../server/lib/knowledge-store.js";
import { createXBookmarksMcpServer } from "./server.js";

// Never let stray console.log calls corrupt the MCP stdio JSON-RPC stream.
console.log = (...args: unknown[]) => {
  console.error(...args);
};

async function main(): Promise<void> {
  loadLocalEnv();
  const learningMode = isLearningEnabled();
  const server = createXBookmarksMcpServer({ runtime: "stdio" });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `[x-bookmarks-mcp] stdio server ready (mode=${learningMode ? "learning-7tools" : "baseline-5tools"})`
  );
}

main().catch((err) => {
  console.error("[x-bookmarks-mcp] fatal error:", err);
  process.exit(1);
});
