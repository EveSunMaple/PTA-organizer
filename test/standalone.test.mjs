import { onTestFinished, test } from "bun:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createTestEnv, loginAndSync, TEST_COOKIE } from "../examples/mock-pta.mjs";
import { PtaOrganizerService } from "../lib/service.mjs";
import { createVault } from "../lib/vault.mjs";

const entry = fileURLToPath(new URL("../index.mjs", import.meta.url));

test("Linux session metadata and credentials survive independently across restarts", async () => {
  const env = await createTestEnv();
  onTestFinished(() => env.cleanup());
  const open = () => new PtaOrganizerService({
    root: env.root, env: {}, clientOptions: env.service.clientOptions,
    vault: createVault({ platform: "linux", directory: env.root }),
  });
  await open().loginWithCookie(TEST_COOKIE);
  const restarted = open();
  assert.equal((await restarted.authStatus()).authenticated, true);
  assert.doesNotMatch(readFileSync(restarted.paths.session, "utf8"), /PTASession/);
  await restarted.logout();
  assert.equal(open().vault.saved(), false);
});

test("CLI and MCP stdio read the same fixture library from outside the checkout", async () => {
  const env = await createTestEnv();
  onTestFinished(() => env.cleanup());
  await loginAndSync(env);
  const options = {
    cwd: env.root,
    env: { ...process.env, PTA_ORGANIZER_HOME: env.root, PTA_COOKIE: "" },
  };
  const cli = async (...args) => {
    const { stdout } = await promisify(execFile)(process.execPath, [entry, ...args, "--json"], options);
    return JSON.parse(stdout);
  };
  const found = await cli("search", "快速排序");
  assert.equal(found.total, 1);
  const exported = await cli("export", "1001", "--format", "json", "--type", "PROGRAMMING");
  assert.equal(path.dirname(exported.path), path.join(env.root, "exports"));
  assert.equal(JSON.parse(readFileSync(exported.path)).problems.length, 2);

  const client = new Client({ name: "standalone-test", version: "1" });
  // Bun runs onTestFinished callbacks in registration order. Close the MCP
  // child in `finally` so env.cleanup() can remove its cwd on Windows.
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [entry, "serve"], cwd: env.root,
      env: { PTA_ORGANIZER_HOME: env.root, PTA_COOKIE: "" },
    }));
    assert.equal((await client.listTools()).tools.length, 10);
    const result = await client.callTool({ name: "pta_search_problems", arguments: { query: "快速排序" } });
    assert.equal(result.structuredContent.items[0].id, found.items[0].id);
  } finally {
    await client.close();
  }
});
