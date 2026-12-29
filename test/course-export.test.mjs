import { afterAll, beforeAll, test } from "bun:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createTestEnv, loginAndSync } from "../examples/mock-pta.mjs";
import {
  COURSE_BOOK_DIR,
  COURSE_EXPORT_SCHEMA,
  exportCourse,
} from "../lib/course-export.mjs";

let env;
let outDir;

beforeAll(async () => {
  env = await createTestEnv();
  await loginAndSync(env);
  outDir = fs.mkdtempSync(path.join(os.tmpdir(), "pta-course-export-"));
  fs.writeFileSync(path.join(outDir, "keep-me.txt"), "not ours", "utf8");
});

afterAll(async () => {
  await env?.cleanup();
  if (outDir) fs.rmSync(outDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("export-all orders every synced set into a course directory with an index", () => {
  const result = exportCourse(env.service, outDir, { now: "2026-12-29T12:00:00.000Z" });
  assert.equal(result.outputDir, path.join(outDir, COURSE_BOOK_DIR));
  assert.equal(result.generatedAt, "2026-12-29T12:00:00.000Z");
  assert.equal(result.schema, COURSE_EXPORT_SCHEMA);
  assert.equal(result.sets.length, 2);
  assert.equal(fs.readFileSync(path.join(outDir, "keep-me.txt"), "utf8"), "not ours");

  const index = fs.readFileSync(result.indexFile, "utf8");
  assert.match(index, /^# PTA 题册 · /);
  assert.ok(index.includes("算法入门"));
  assert.ok(index.includes("标准答案"));
  assert.ok(index.includes("暂无答案"));

  for (const entry of result.sets) {
    const file = path.join(result.outputDir, entry.file);
    assert.ok(fs.existsSync(file), entry.file);
    const body = fs.readFileSync(file, "utf8");
    assert.match(body, new RegExp(`^# `));
    assert.ok(body.includes("## 答案"));
  }

  const manifest = JSON.parse(
    fs.readFileSync(path.join(result.outputDir, "manifest.json"), "utf8"),
  );
  assert.equal(manifest.schema, COURSE_EXPORT_SCHEMA);
  assert.equal(manifest.totals.sets, result.sets.length);
  assert.equal(manifest.totals.problems, result.totals.problems);
  assert.deepEqual(manifest.totals, result.totals);
  assert.equal(
    manifest.totals.standard + manifest.totals.accepted + manifest.totals.submitted + manifest.totals.none,
    manifest.totals.problems,
  );
});

test("export-all explains how to sync when the library is empty", async () => {
  const empty = await createTestEnv();
  try {
    const target = path.join(outDir, "empty-course");
    assert.throws(
      () => exportCourse(empty.service, target),
      (error) => error.code === "NOT_SYNCED" && error.message.includes("sync --all"),
    );
    assert.equal(fs.existsSync(path.join(target, COURSE_BOOK_DIR)), false);
  } finally {
    await empty.cleanup();
  }
});
