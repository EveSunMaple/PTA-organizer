import { afterAll, beforeAll, test } from "bun:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  TEST_COOKIE,
  createTestEnv,
  loginAndSync,
} from "../examples/mock-pta.mjs";
import { runSyncOperation } from "../lib/sync-runner.mjs";

let env;

beforeAll(async () => {
  env = await createTestEnv();
  await loginAndSync(env);
});

afterAll(async () => {
  await env?.cleanup();
});

test("loginWithCookie validates, saves the session with the vault and reads the profile", async () => {
  const auth = await env.service.authStatus({ refresh: true });
  assert.equal(auth.authenticated, true);
  assert.equal(auth.user.nickname, "测试同学");
  assert.equal(auth.source, "memory");
  assert.ok(env.vault.read()?.cookie.includes("PTASession=test-cookie"));
});

test("catalog refresh and sync create the local library with answer statistics", async () => {
  const catalog = env.service.store.loadCatalog();
  assert.equal(catalog.problemSets.length, 3);
  assert.equal(catalog.fetchedAt, env.service.store.loadCatalog().fetchedAt);
  const overview = await env.service.getOverview();
  assert.equal(overview.counts.sets, 3);
  assert.equal(overview.counts.syncedSets, 2);
  assert.equal(overview.counts.problems, 9);
  assert.equal(overview.counts.answerStats.standard, 3);
  assert.equal(overview.counts.answerStats.accepted, 4);
  assert.equal(overview.counts.answerStats.submitted, 1);
  assert.equal(overview.counts.answerStats.none, 1);
  assert.equal(overview.hasCatalog, true);
  assert.ok(fs.existsSync(path.join(env.root, "exports")));
});

test("synced set is grouped by type and matches summaries", () => {
  const index = env.service.getSetIndex("1001");
  assert.equal(index.synced, true);
  assert.equal(index.problems.length, 8);
  assert.deepEqual(
    index.types.map((type) => type.type),
    [
      "TRUE_OR_FALSE",
      "MULTIPLE_CHOICE",
      "MULTIPLE_CHOICE_MORE_THAN_ONE_ANSWER",
      "FILL_IN_THE_BLANK",
      "CODE_COMPLETION",
      "PROGRAMMING",
    ],
  );
  assert.equal(index.set.answerStats.standard, 3);
  assert.equal(index.set.answerStats.accepted, 4);
  assert.equal(index.set.answerStats.submitted, 1);
  assert.equal(index.set.warnings.length, 0);
  assert.equal(index.set.description, "示例描述：算法入门第一次练习。");
  assert.equal(index.set.diagnostics.length, 0);
  assert.equal(env.service.getSetIndex("1002").set.answerStats.none, 1);
  assert.equal(env.service.getSetIndex("1003").synced, false);
});

test("problem normalization keeps rich content, labels, choices and examples", () => {
  const { problem } = env.service.getProblem("1001", "mc-1");
  assert.equal(problem.label, "1-1");
  assert.equal(problem.typeLabel, "单选题");
  assert.equal(problem.choices.length, 4);
  assert.equal(problem.choices[3].key, "D");
  assert.match(problem.contentMarkdown, /增长最快/);
  assert.match(
    problem.contentMarkdown,
    /!\[示意图\]\(https:\/\/pintia\.cn\/problem-sets\/1001\/problems\/mc-1\/files\/diagram\.png\)/,
  );
  assert.equal(problem.choicesEmbedded, false);

  const prog = env.service.getProblem("1001", "prog-1").problem;
  assert.equal(prog.timeLimit, 400);
  assert.equal(prog.memoryLimit, 65536);
  assert.equal(prog.examples.length, 1);
  assert.equal(prog.examples[0].output, "3");
  assert.match(prog.contentMarkdown, /```cpp/);
  assert.match(prog.contentMarkdown, /______/);
  assert.ok(prog.ptaUrl.startsWith("https://pintia.cn/problem-sets/1001/"));

  const second = env.service.getProblem("1002", "p2-1").problem;
  assert.equal(second.label, "6-1");
});

test("answers prefer platform standard answers, then accepted submissions, then submissions", () => {
  const { problem: mc1 } = env.service.getProblem("1001", "mc-1");
  assert.equal(mc1.answer.status, "standard");
  assert.equal(mc1.answer.standard.value, "D");
  assert.match(mc1.answer.standard.markdown, /\*\*D\.\*\*/);
  assert.equal(mc1.answer.submission.isCorrect, false);

  const { problem: mc2 } = env.service.getProblem("1001", "mc-2");
  assert.equal(mc2.answer.status, "accepted");
  assert.equal(mc2.answer.standard, null);
  assert.equal(mc2.answer.submission.value, "B");
  assert.equal(mc2.answer.submission.isCorrect, true);

  const { problem: tf } = env.service.getProblem("1001", "tf-1");
  assert.equal(tf.answer.status, "standard");
  assert.equal(tf.answer.standard.value, "FALSE");

  const { problem: fill } = env.service.getProblem("1001", "fill-1");
  assert.equal(fill.answer.status, "accepted");
  assert.deepEqual(fill.answer.submission.value, ["$O(n\\log n)$", "枢轴（pivot）"]);
  assert.match(fill.answer.submission.markdown, /第 1 空/);

  const { problem: code } = env.service.getProblem("1001", "code-1");
  assert.equal(code.answer.status, "submitted");
  assert.equal(code.answer.submission.isCorrect, false);
  assert.equal(code.answer.submission.submissionStatus, "PARTIAL_ACCEPTED");
  assert.match(code.answer.submission.markdown, /int add/);

  const { problem: prog1 } = env.service.getProblem("1001", "prog-1");
  assert.equal(prog1.answer.status, "standard");
  assert.equal(prog1.answer.standard.compiler, "GXX");
  assert.match(prog1.answer.standard.markdown, /```cpp/);
  assert.equal(prog1.answer.submission.isCorrect, false);

  const { problem: prog2 } = env.service.getProblem("1001", "prog-2");
  assert.equal(prog2.answer.status, "accepted");
  assert.equal(prog2.answer.submission.isCorrect, true);

  const { problem: multiple } = env.service.getProblem("1001", "mcs-1");
  assert.equal(multiple.answer.status, "accepted");
  assert.deepEqual(multiple.answer.submission.value, ["A", "C"]);
  assert.match(multiple.answer.submission.markdown, /\*\*A、C\*\*/);

  const { problem: none } = env.service.getProblem("1002", "p2-1");
  assert.equal(none.answer.status, "none");
  assert.equal(none.answer.standard, null);
  assert.equal(none.answer.submission, null);
});

test("search and filters work across the local library", () => {
  const searched = env.service.searchProblems({ query: "快速排序" });
  assert.equal(searched.total, 1);
  assert.equal(searched.items[0].id, "fill-1");
  assert.match(searched.items[0].snippet, /快速排序/);

  const scanned = env.service.searchProblems({ query: "scanf" });
  assert.ok(scanned.total >= 1);

  const programming = env.service.listProblems({ type: "PROGRAMMING", limit: 100 });
  assert.equal(programming.total, 3);
  assert.ok(programming.items.every((item) => item.type === "PROGRAMMING"));

  const accepted = env.service.listProblems({ answerStatus: "accepted", limit: 100 });
  assert.equal(accepted.total, 4);
  const standard = env.service.listProblems({ answerStatus: "standard", limit: 100 });
  assert.equal(standard.total, 3);

  const onlySet = env.service.listProblems({ setId: "1002" });
  assert.equal(onlySet.total, 1);

  const sets = env.service.listSets({ query: "数据结构" });
  assert.equal(sets.total, 1);
  assert.equal(sets.sets[0].id, "1002");
  assert.equal(env.service.listSets({ filter: "unsynced" }).total, 1);
  assert.equal(env.service.listSets({ filter: "synced" }).total, 2);

  const types = env.service.getTypes();
  assert.equal(types.find((type) => type.type === "PROGRAMMING").total, 3);
});

test("exports contain type sections, answers and missing-answer notices", () => {
  const md = env.service.exportSet("1001", { format: "md" });
  assert.match(md.content, /## 单选题（MULTIPLE_CHOICE） · 2 题/);
  assert.match(md.content, /## 编程题（PROGRAMMING） · 2 题/);
  assert.ok(md.content.indexOf("## 判断题") < md.content.indexOf("## 编程题"));
  assert.match(md.content, /##### 平台标准答案/);
  assert.match(md.content, /我的作答 · 未通过/);

  const missingAnswerMd = env.service.exportSet("1002", { format: "md" }).content;
  assert.match(missingAnswerMd, /暂无可用答案：平台未公开标准答案/);
  assert.match(missingAnswerMd, /#### 题目/);

  const onlyType = env.service.exportSet("1001", { format: "md", type: "PROGRAMMING" });
  assert.doesNotMatch(onlyType.content, /## 单选题/);
  assert.match(onlyType.content, /两数之和/);
  assert.ok(onlyType.filename.includes("PROGRAMMING"));

  const json = env.service.exportSet("1001", { format: "json" });
  const parsed = JSON.parse(json.content);
  assert.equal(parsed.problems.length, 8);
  assert.equal(parsed.problems.find((p) => p.id === "mc-1").answer.status, "standard");
  assert.ok(fs.existsSync(env.service.store.getExportPath(env.service.store.loadSet("1001"))));
});

test("refreshAnswers updates persisted answers without re-downloading problem content", async () => {
  env.fixture.standard["1001"].MULTIPLE_CHOICE.submissionDetailByProblemSetProblemId["mc-2"] = {
    multipleChoiceSubmissionDetail: { answer: "2" },
  };
  const result = await env.service.refreshAnswers("1001");
  assert.equal(result.answerStats.standard, 4);
  assert.equal(result.answerStats.accepted, 3);
  assert.equal(env.service.getProblem("1001", "mc-2").problem.answer.status, "standard");
  assert.equal(env.service.getProblem("1001", "mc-2").problem.answer.standard.value, "C");
});

test("sync runner has a lock and syncs only new sets by default for all", async () => {
  const first = runSyncOperation(env.service, { scope: "catalog" });
  await assert.rejects(
    runSyncOperation(env.service, { scope: "catalog" }),
    (error) => error.code === "SYNC_BUSY",
  );
  const catalogResult = await first;
  assert.equal(catalogResult.scope, "catalog");

  const result = await runSyncOperation(env.service, { scope: "all", skipSynced: true });
  assert.equal(result.total, 1);
  assert.equal(result.succeeded, 1);
  assert.equal(result.items[0].id, "1003");
  assert.equal(env.service.getSetIndex("1003").set.problemCount, 0);
  assert.equal(env.service.listSets({ filter: "synced" }).total, 3);
});

test("invalid ids, missing sets and invalid cookies fail with structured errors", async () => {
  assert.throws(() => env.service.getSetIndex("../etc"), (error) => error.code === "INVALID_SET_ID");
  assert.throws(() => env.service.getProblem("1001", "no-such-id"), (error) => error.code === "PROBLEM_NOT_FOUND");

  const second = await createTestEnv();
  try {
    await assert.rejects(
      second.service.loginWithCookie("PTASession=not-valid"),
      (error) => error.code === "INVALID_COOKIE",
    );
    assert.equal(second.vault.saved(), false);
    const status = await second.service.authStatus();
    assert.equal(status.authenticated, false);
    assert.equal(status.state, "not_connected");
  } finally {
    await second.cleanup();
  }
});

test("library persists to disk and can be read by a fresh service instance", () => {
  const raw = JSON.parse(fs.readFileSync(path.join(env.root, "sets", "1001.json"), "utf8"));
  assert.equal(raw.problems.length, 8);
  assert.equal(raw.problems.find((p) => p.id === "fill-1").answer.status, "accepted");
  assert.ok(fs.existsSync(path.join(env.root, "README.md")));
  assert.ok(fs.existsSync(path.join(env.root, "index.json")));
  assert.ok(fs.existsSync(path.join(env.root, "catalog.json")));
  assert.ok(TEST_COOKIE.includes("PTASession"));
});

test("JSON export filters problems and statistics without mutating the library", () => {
  const output = env.service.exportSet("1001", { format: "json", type: "PROGRAMMING" });
  const data = JSON.parse(output.content);
  assert.deepEqual(data.problems.map((p) => p.id), ["prog-1", "prog-2"]);
  assert.deepEqual(data.typeOrder, ["PROGRAMMING"]);
  assert.deepEqual(data.typeCounts, { PROGRAMMING: 2 });
  assert.deepEqual(Object.keys(data.summaries), ["PROGRAMMING"]);
  assert.equal(data.answerStats.total, 2);
  assert.equal(env.service.store.loadSet("1001").problems.length, 8);
});
