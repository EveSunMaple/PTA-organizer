import { afterAll, beforeAll, test } from "bun:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createTestEnv, loginAndSync } from "../examples/mock-pta.mjs";
import { createMcpServer } from "../lib/mcp-server.mjs";

let env;
let client;
let mcpServer;

beforeAll(async () => {
  env = await createTestEnv();
  await loginAndSync(env);
  mcpServer = createMcpServer(env.service);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "pta-organizer-test", version: "1.0.0" });
  await Promise.all([client.connect(clientTransport), mcpServer.connect(serverTransport)]);
});

afterAll(async () => {
  await client?.close();
  await mcpServer?.close();
  await env?.cleanup();
});

async function call(name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  const data = JSON.parse(result.content[0].text);
  return { result, data };
}

test("MCP lists the expected read and write tools", async () => {
  const { tools } = await client.listTools();
  const names = tools.map((tool) => tool.name);
  for (const name of [
    "pta_status",
    "pta_list_sets",
    "pta_get_set",
    "pta_list_problems",
    "pta_get_problem",
    "pta_search_problems",
    "pta_sync",
    "pta_login",
    "pta_logout",
    "pta_export",
  ]) {
    assert.ok(names.includes(name), `missing ${name}`);
  }
  const statusTool = tools.find((tool) => tool.name === "pta_status");
  assert.equal(statusTool.annotations?.readOnlyHint, true);
  const syncTool = tools.find((tool) => tool.name === "pta_sync");
  assert.equal(syncTool.annotations?.readOnlyHint, false);
});

test("pta_status reports auth, counts and data directory", async () => {
  const { result, data } = await call("pta_status");
  assert.equal(result.isError, undefined);
  assert.equal(data.authenticated, true);
  assert.equal(data.counts.problems, 9);
  assert.equal(data.counts.syncedSets, 2);
  assert.equal(data.types.length, 6);
});

test("list -> filter -> get is enough to read a problem directly", async () => {
  const sets = await call("pta_list_sets", { filter: "synced", limit: 20 });
  assert.equal(sets.data.total, 2);
  assert.ok(sets.data.sets.every((set) => set.synced === true));

  const set = await call("pta_get_set", { setId: "1001" });
  assert.equal(set.data.types.length, 6);
  assert.equal(set.data.problemCount, 8);

  const listed = await call("pta_list_problems", {
    setId: "1001",
    type: "MULTIPLE_CHOICE",
    limit: 10,
  });
  assert.equal(listed.data.total, 2);
  assert.equal(listed.data.items[0].answerStatus, "standard");

  const detail = await call("pta_get_problem", { setId: "1001", problemId: "mc-1" });
  assert.equal(detail.data.problem.answer.status, "standard");
  assert.match(detail.data.problem.contentMarkdown, /增长最快/);
  assert.ok(detail.result.structuredContent);
});

test("search and export are available to the model", async () => {
  const searched = await call("pta_search_problems", { query: "快速排序" });
  assert.equal(searched.data.total, 1);
  assert.equal(searched.data.items[0].id, "fill-1");

  const exported = await call("pta_export", { setId: "1001", format: "md" });
  assert.equal(exported.data.bytes > 1000, true);
  assert.ok(exported.data.path.endsWith(".md"));
  assert.equal(exported.data.content, undefined);

  const withContent = await call("pta_export", {
    setId: "1001",
    format: "md",
    type: "PROGRAMMING",
    includeContent: true,
  });
  assert.match(withContent.data.content, /两数之和/);
});

test("invalid lookups return isError with a structured error", async () => {
  const missing = await call("pta_get_problem", { setId: "1001", problemId: "missing" });
  assert.equal(missing.result.isError, true);
  assert.equal(missing.data.error.code, "PROBLEM_NOT_FOUND");
});

test("pta_sync catalog refreshes through MCP and returns a summary", async () => {
  const result = await call("pta_sync", { scope: "catalog" });
  assert.equal(result.result.isError, undefined);
  assert.equal(result.data.scope, "catalog");
  assert.equal(result.data.succeeded, 1);
  const catalog = env.service.store.loadCatalog();
  assert.equal(catalog.problemSets.length, 3);
});
