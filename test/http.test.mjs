import { afterAll, beforeAll, onTestFinished, test } from "bun:test";
import assert from "node:assert/strict";
import { createTestEnv, loginAndSync } from "../examples/mock-pta.mjs";
import { startHttpServer } from "../lib/http-server.mjs";

let env;
let server;
let origin;

beforeAll(async () => {
  env = await createTestEnv();
  await loginAndSync(env);
  server = await startHttpServer({ service: env.service, port: 0, host: "127.0.0.1" });
  origin = server.url;
});

afterAll(async () => {
  await server?.close();
  await env?.cleanup();
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("serves the local UI and static assets with safe headers", async () => {
  const index = await fetch(`${origin}/`);
  assert.equal(index.status, 200);
  assert.match(index.headers.get("content-type"), /text\/html/);
  assert.match(index.headers.get("content-security-policy"), /default-src 'self'/);
  assert.match(await index.text(), /PTA 题册/);

  const script = await fetch(`${origin}/app.js`);
  assert.equal(script.status, 200);
  assert.match(script.headers.get("content-type"), /javascript/);
  assert.match(await script.text(), /renderRoute/);

  const css = await fetch(`${origin}/styles.css`);
  assert.equal(css.status, 200);
  assert.ok((await css.text()).length > 20000);
});

test("GET API exposes overview, sets, search and problem details", async () => {
  const health = await fetch(`${origin}/api/health`).then((response) => response.json());
  assert.equal(health.ok, true);

  const overview = await fetch(`${origin}/api/overview`).then((response) => response.json());
  assert.equal(overview.auth.authenticated, true);
  assert.equal(overview.counts.problems, 9);
  assert.ok(overview.app.appDir);
  assert.equal(overview.app.bun, Bun.version);
  assert.equal(overview.app.bunPath, process.execPath);

  const sets = await fetch(`${origin}/api/sets?query=${encodeURIComponent("算法")}`).then((response) => response.json());
  assert.equal(sets.total, 1);
  assert.equal(sets.sets[0].id, "1001");
  assert.equal(sets.sets[0].local.answerStats.standard, 3);

  const detail = await fetch(`${origin}/api/sets/1001`).then((response) => response.json());
  assert.equal(detail.synced, true);
  assert.equal(detail.problems.length, 8);

  const problem = await fetch(`${origin}/api/sets/1001/problems/mc-1`).then((response) => response.json());
  assert.equal(problem.problem.id, "mc-1");
  assert.equal(problem.problem.answer.status, "standard");

  const search = await fetch(`${origin}/api/search?query=${encodeURIComponent("快速排序")}`).then((response) => response.json());
  assert.equal(search.total, 1);
  assert.equal(search.items[0].id, "fill-1");

  const problems = await fetch(`${origin}/api/problems?type=PROGRAMMING&limit=2`).then((response) => response.json());
  assert.equal(problems.total, 3);
  assert.equal(problems.items.length, 2);

  const types = await fetch(`${origin}/api/types`).then((response) => response.json());
  assert.ok(types.types.some((type) => type.type === "PROGRAMMING"));
});

test("export route sends a downloadable attachment with UTF-8 filename", async () => {
  const response = await fetch(`${origin}/api/export/1001?format=md`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-disposition"), /attachment/);
  assert.match(response.headers.get("content-disposition"), /filename\*=UTF-8''/);
  assert.match(await response.text(), /## 单选题（MULTIPLE_CHOICE） · 2 题/);

  const json = await fetch(`${origin}/api/export/1001?format=json`).then((r) => r.json());
  assert.equal(json.problems.length, 8);
});

test("bad input and cross-site POSTs are rejected", async () => {
  const invalid = await fetch(`${origin}/api/sets/not-an-id`);
  assert.equal(invalid.status, 400);
  const body = await invalid.json();
  assert.equal(body.error.code, "INVALID_SET_ID");

  const cross = await fetch(`${origin}/api/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
    body: JSON.stringify({ scope: "catalog" }),
  });
  assert.equal(cross.status, 403);
  assert.equal((await cross.json()).error.code, "BAD_ORIGIN");

  const unknown = await fetch(`${origin}/api/does-not-exist`);
  assert.equal(unknown.status, 404);
});

test("POST /api/sync starts a background job and polling reports completion", async () => {
  const response = await fetch(`${origin}/api/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scope: "catalog" }),
  });
  assert.equal(response.status, 202);
  const started = await response.json();
  assert.equal(started.status, "running");

  let job = started;
  for (let attempt = 0; attempt < 200 && job.status === "running"; attempt++) {
    await sleep(20);
    job = await fetch(`${origin}/api/sync/status`).then((r) => r.json());
  }
  assert.notEqual(job.status, "running");
  assert.ok(["done", "partial"].includes(job.status), JSON.stringify(job));
  assert.equal(job.result.scope, "catalog");
});

test("settings and auth endpoints work, logout clears local session", async () => {
  const settings = await fetch(`${origin}/api/settings`).then((response) => response.json());
  assert.equal(settings.auth.authenticated, true);
  assert.equal(settings.vault.kind, "memory");
  assert.equal(settings.server.bun, Bun.version);

  const refreshed = await fetch(`${origin}/api/auth/refresh`, { method: "POST" }).then((response) => response.json());
  assert.equal(refreshed.authenticated, true);

  const logout = await fetch(`${origin}/api/auth/logout`, { method: "POST" }).then((response) => response.json());
  assert.equal(logout.auth.authenticated, false);
  assert.equal(env.vault.saved(), false);

  const overview = await fetch(`${origin}/api/overview`).then((response) => response.json());
  assert.equal(overview.auth.authenticated, false);
  assert.equal(overview.counts.problems >= 9, true);
});

test("demo mode blocks real sign-in and session changes", async () => {
  const demo = await startHttpServer({ service: env.service, demo: true, port: 0 });
  onTestFinished(() => demo.close());
  const overview = await fetch(demo.url + "/api/overview").then((r) => r.json());
  assert.equal(overview.app.demo, true);
  for (const action of ["login-browser", "cookie", "logout", "refresh"]) {
    const res = await fetch(demo.url + "/api/auth/" + action, { method: "POST" });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error.code, "DEMO_MODE");
  }
});
