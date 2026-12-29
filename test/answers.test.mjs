import { test } from "bun:test";
import assert from "node:assert/strict";
import {
  answerDetailToMarkdown,
  answerPreview,
  answerSummary,
  buildProblemAnswer,
  countAnswers,
  getLastSubmissionMap,
  getStandardAnswerMap,
} from "../lib/answers.mjs";

const baseProblem = {
  type: "MULTIPLE_CHOICE",
  score: 4,
  choices: [
    { key: "A", text: "甲" },
    { key: "B", text: "乙" },
    { key: "C", text: "丙" },
    { key: "D", text: "丁" },
  ],
};

test("answerDetailToMarkdown maps single-choice indices to letters and text", () => {
  const result = answerDetailToMarkdown(
    "MULTIPLE_CHOICE",
    { multipleChoiceSubmissionDetail: { answer: "2" } },
    baseProblem,
  );
  assert.equal(result.value, "C");
  assert.match(result.markdown, /^\*\*C\.\*\* 丙/);
});

test("answerDetailToMarkdown handles multiple answers, true/false and fill blanks", () => {
  const multi = answerDetailToMarkdown(
    "MULTIPLE_CHOICE_MORE_THAN_ONE_ANSWER",
    { multipleChoiceMoreThanOneAnswerSubmissionDetail: { answers: ["1", "3"] } },
    baseProblem,
  );
  assert.deepEqual(multi.value, ["B", "D"]);
  assert.match(multi.markdown, /\*\*B、D\*\*/);
  assert.match(multi.markdown, /乙/);
  assert.match(multi.markdown, /\*\*B\.\*\*/);

  const tf = answerDetailToMarkdown(
    "TRUE_OR_FALSE",
    { trueOrFalseSubmissionDetail: { answer: "FALSE" } },
    { type: "TRUE_OR_FALSE", score: 2 },
  );
  assert.equal(tf.value, "FALSE");
  assert.match(tf.markdown, /F（错误）/);

  const fill = answerDetailToMarkdown(
    "FILL_IN_THE_BLANK",
    { fillInTheBlankSubmissionDetail: { answers: ["第一空", "第二空"] } },
    { type: "FILL_IN_THE_BLANK", score: 4 },
  );
  assert.deepEqual(fill.value, ["第一空", "第二空"]);
  assert.match(fill.markdown, /第 1 空/);
  assert.match(fill.markdown, /第二空/);
});

test("answerDetailToMarkdown handles programming, code completion and choice blanks", () => {
  const prog = answerDetailToMarkdown(
    "PROGRAMMING",
    {
      programmingSubmissionDetail: {
        program: "int main(){return 0;}",
        compiler: "GXX",
      },
    },
    { type: "PROGRAMMING", score: 10 },
  );
  assert.equal(prog.compiler, "GXX");
  assert.match(prog.markdown, /^```cpp\nint main\(\)\{return 0;\}\n```$/);

  const completion = answerDetailToMarkdown(
    "CODE_COMPLETION",
    {
      codeCompletionSubmissionDetail: {
        program: "int f(int x) { return x + 1; }",
      },
    },
    { type: "CODE_COMPLETION", score: 6 },
  );
  assert.match(completion.markdown, /^```\nint f/);

  const blank = answerDetailToMarkdown(
    "CHOICE_BLANK",
    { choiceBlankSubmissionDetail: { answers: [["0"], ["1"]] } },
    {
      type: "CHOICE_BLANK",
      score: 4,
      choiceBlanks: [
        { index: 1, choices: [{ key: "A", text: "甲" }, { key: "B", text: "乙" }] },
        { index: 2, choices: [{ key: "A", text: "丙" }, { key: "B", text: "丁" }] },
      ],
    },
  );
  assert.match(blank.markdown, /第 1 空/);
  assert.match(blank.markdown, /\*\*A\*\*/);
  assert.match(blank.markdown, /\*\*B\*\*/);
});

test("buildProblemAnswer prefers standard answers and labels partial submissions", () => {
  const problem = { ...baseProblem, score: 4 };
  const answer = buildProblemAnswer(
    problem,
    { multipleChoiceSubmissionDetail: { answer: "3" } },
    {
      detail: { multipleChoiceSubmissionDetail: { answer: "0" } },
      judge: { status: "WRONG_ANSWER", score: 0 },
      submission: { id: "s1", submitAt: "2026-01-01T00:00:00Z", status: "WRONG_ANSWER" },
    },
  );
  assert.equal(answer.status, "standard");
  assert.ok(answer.standard);
  assert.equal(answer.standard.value, "D");
  assert.equal(answer.submission.isCorrect, false);
  assert.equal(answer.standard.isCorrect, true);

  const accepted = buildProblemAnswer(
    problem,
    null,
    {
      detail: { multipleChoiceSubmissionDetail: { answer: "1" } },
      judge: { status: "ACCEPTED", score: 4 },
      submission: { id: "s2", submitAt: "2026-01-01T00:00:00Z" },
    },
  );
  assert.equal(accepted.status, "accepted");
  assert.equal(accepted.submission.isCorrect, true);
  assert.equal(answerSummary(accepted).hasSubmission, true);

  const partial = buildProblemAnswer(
    { type: "PROGRAMMING", score: 10 },
    null,
    {
      detail: { programmingSubmissionDetail: { program: "int main(){}" } },
      judge: { status: "PARTIAL_ACCEPTED", score: 4 },
      submission: { id: "s3" },
    },
  );
  assert.equal(partial.status, "submitted");
  assert.equal(partial.submission.isCorrect, false);
  assert.equal(buildProblemAnswer(problem, null, null).status, "none");

  const waiting = buildProblemAnswer(
    problem,
    null,
    {
      detail: { multipleChoiceSubmissionDetail: { answer: "0" } },
      judge: null,
      submission: { id: "s4", status: "WAITING", score: 0 },
    },
  );
  assert.equal(waiting.submission.isCorrect, null);
  assert.equal(waiting.status, "submitted");
});

test("submission and standard-answer envelopes are parsed into pid maps", () => {
  const standardMap = getStandardAnswerMap({
    submissionDetailByProblemSetProblemId: {
      p1: { multipleChoiceSubmissionDetail: { answer: "1" } },
    },
  });
  assert.equal(standardMap.p1.multipleChoiceSubmissionDetail.answer, "1");

  const last = getLastSubmissionMap({
    submission: {
      id: "s1",
      status: "ACCEPTED",
      submitAt: "2026-01-01T00:00:00Z",
      submissionDetails: [
        { problemSetProblemId: "p1", programmingSubmissionDetail: { program: "x" } },
      ],
      judgeResponseContents: [{ problemSetProblemId: "p1", status: "ACCEPTED", score: 10 }],
    },
  });
  assert.equal(last.size, 1);
  assert.equal(last.get("p1").judge.status, "ACCEPTED");
  assert.equal(last.get("p1").detail.programmingSubmissionDetail.program, "x");
  assert.equal(getLastSubmissionMap({ submission: null }).size, 0);
});

test("countAnswers and answerPreview summarise status counts", () => {
  const problems = [
    { answer: { status: "standard", standard: { markdown: "**A**" }, submission: null } },
    { answer: { status: "accepted", standard: null, submission: { markdown: "**B**", isCorrect: true } } },
    { answer: { status: "submitted", standard: null, submission: { markdown: "**C**", isCorrect: false } } },
    { answer: { status: "none", standard: null, submission: null } },
  ];
  const stats = countAnswers(problems);
  assert.equal(stats.standard, 1);
  assert.equal(stats.accepted, 1);
  assert.equal(stats.submitted, 1);
  assert.equal(stats.none, 1);
  assert.equal(stats.answered, 3);
  assert.match(answerPreview(problems[0].answer), /A/);
  assert.equal(answerPreview(problems[3].answer), null);
});
