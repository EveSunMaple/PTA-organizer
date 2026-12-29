import { test } from "bun:test";
import assert from "node:assert/strict";
import { normalizeProblem } from "../lib/normalize.mjs";
import { richTextToMarkdown } from "../lib/markdown.mjs";

test("real-format description Markdown wins over the sample content template", () => {
  const raw = {
    id: "p1",
    title: "空指针与链表",
    score: 5,
    author: "郑老师",
    content:
      "This is a sample True-or-False problem. Its answer is T and its score is 5 points.（T）（2分）",
    description: "`#define` 描述。\n\n```c\n#include <stdio.h>\nint main(){return 0;}\n```",
    label: "",
    problemConfig: { solutionVisible: false, answerVisible: false },
  };
  const problem = normalizeProblem(raw, {
    setId: "1001",
    type: "TRUE_OR_FALSE",
    labelMap: { p1: "2-1" },
  });
  assert.equal(problem.label, "2-1");
  assert.match(problem.contentMarkdown, /#define/);
  assert.match(problem.contentMarkdown, /#include <stdio\.h>/);
  assert.doesNotMatch(problem.contentMarkdown, /This is a sample/);
  assert.doesNotMatch(problem.contentMarkdown, /<stdio\.h>\\nint/);
});

test("legacy HTML content still converts and empty labels fall back to map", () => {
  const raw = {
    id: "p2",
    title: "旧题",
    score: 2,
    content: "<p>第一段</p><p>看图</p><img src=\"~/x.png\" alt=\"图\">",
    description: "",
    label: "",
  };
  const problem = normalizeProblem(raw, {
    setId: "42",
    type: "MULTIPLE_CHOICE",
    labelMap: { p2: "9-9" },
  });
  assert.equal(problem.label, "9-9");
  assert.match(problem.contentMarkdown, /第一段/);
  assert.match(
    problem.contentMarkdown,
    /https:\/\/pintia\.cn\/problem-sets\/42\/problems\/p2\/files\/x\.png/,
  );
});

test("fill-blank indices become visible blanks in the Markdown", () => {
  const description = "按阶段划分，语法分析属于  阶段。请填写名称。";
  const problem = normalizeProblem(
    {
      id: "f1",
      title: "填空",
      score: 2,
      content: "This is a Fill-in-Blank problem template, you can add a choice by select a piece of and then click the Add-blank-button in the editor above.",
      description,
      problemConfig: {
        fillInTheBlankProblemConfig: {
          blanks: [{ index: description.indexOf(" 阶段") + 1, length: 11 }],
          scores: [2],
        },
      },
    },
    { setId: "1", type: "FILL_IN_THE_BLANK", labelMap: { f1: "3-1" } },
  );
  assert.match(problem.contentMarkdown, /语法分析属于\s*______\s*阶段/);
  assert.equal(problem.blanksCount, 1);
});

test("richTextToMarkdown does not treat angle brackets inside Markdown code as HTML", () => {
  const md = "说明\n\n```c\n#include <stdio.h>\nprintf(\"<b>hi</b>\");\n```\n\n结束。";
  const output = richTextToMarkdown(md, { setId: "1", problemId: "p" });
  assert.match(output, /#include <stdio\.h>/);
  assert.match(output, /printf\("<b>hi<\/b>"\)/);
});

test("richTextToMarkdown resolves relative Markdown image links", () => {
  const output = richTextToMarkdown("见 ![图](~/diagram.png)", {
    setId: "9",
    problemId: "8",
  });
  assert.match(
    output,
    /!\[图\]\(https:\/\/pintia\.cn\/problem-sets\/9\/problems\/8\/files\/diagram\.png\)/,
  );
});
