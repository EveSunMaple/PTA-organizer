import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PtaOrganizerService } from "../lib/service.mjs";
import { createMemoryVault } from "../lib/vault.mjs";

export const TEST_COOKIE = "PTASession=test-cookie";

export function makeFixture() {
  const set1001 = "1001";
  const set1002 = "1002";
  const set1003 = "1003";
  const examIds = {
    [set1001]: "exam-1001",
    [set1002]: "exam-1002",
    [set1003]: "exam-1003",
  };
  const catalogSets = [
    {
      id: set1001,
      name: "算法入门 · 第一次练习",
      description: "",
      type: "EXERCISE",
      timeType: "EXERCISE",
      status: "PROCESSING",
      organizationName: "示例大学",
      ownerNickname: "teacher",
      startAt: "2020-01-01T00:00:00Z",
      endAt: "2035-01-01T00:00:00Z",
      duration: 3600,
      createAt: "2020-01-01T00:00:00Z",
      updateAt: "2026-01-01T00:00:00Z",
      scoringRule: "NORMAL",
    },
    {
      id: set1002,
      name: "数据结构小测",
      description: "",
      type: "EXERCISE",
      timeType: "EXERCISE",
      status: "PROCESSING",
      organizationName: "示例大学",
      ownerNickname: "teacher",
      startAt: "2020-01-01T00:00:00Z",
      endAt: "2021-01-01T00:00:00Z",
      duration: 3600,
      createAt: "2020-01-01T00:00:00Z",
      updateAt: "2026-01-01T00:00:00Z",
      scoringRule: "NORMAL",
    },
    {
      id: set1003,
      name: "公开练习 · 未同步",
      description: "",
      type: "BOOK",
      timeType: "ALWAYS_AVAILABLE",
      status: "PROCESSING",
      organizationName: "拼题A",
      ownerNickname: "admin",
      startAt: "1970-01-01T00:00:01Z",
      endAt: "2038-01-19T03:14:07Z",
      duration: 0,
      createAt: "2020-01-01T00:00:00Z",
      updateAt: "2026-01-01T00:00:00Z",
      scoringRule: "NORMAL",
    },
  ];

  const mcChoices = [
    "$O(1)$",
    "$O(\\log n)$",
    "$O(n)$",
    "$O(2^n)$",
  ];
  const problems = {
    [set1001]: {
      MULTIPLE_CHOICE: [
        {
          id: "mc-1",
          title: "最慢的渐进时间复杂度",
          score: 4,
          author: "陈老师",
          content:
            '<p>下面哪个复杂度增长最快？</p><img src="~/diagram.png" alt="示意图">',
          description: "",
          problemConfig: {
            multipleChoiceProblemConfig: {
              choices: mcChoices,
              maxDisplayChoicesPerLine: 2,
            },
          },
        },
        {
          id: "mc-2",
          title: "栈的特点",
          score: 4,
          author: "陈老师",
          content: "<p>栈这种数据结构最典型的特点是？</p>",
          description: "",
          problemConfig: {
            multipleChoiceProblemConfig: {
              choices: ["先进先出", "后进先出", "随机访问", "只能插入不能删除"],
              maxDisplayChoicesPerLine: 4,
            },
          },
        },
      ],
      TRUE_OR_FALSE: [
        {
          id: "tf-1",
          title: "链表必须连续存储",
          score: 2,
          author: "李老师",
          content: "<p>链表中的结点在内存里必须是连续存放的。</p>",
          description: "",
          problemConfig: {},
        },
      ],
      MULTIPLE_CHOICE_MORE_THAN_ONE_ANSWER: [
        {
          id: "mcs-1",
          title: "哪些是线性结构",
          score: 4,
          author: "李老师",
          content: "<p>从下面选出所有属于线性结构的数据结构。</p>",
          description: "",
          problemConfig: {
            multipleChoiceMoreThanOneAnswerProblemConfig: {
              choices: ["数组", "树", "链表", "图"],
              maxDisplayChoicesPerLine: 4,
            },
          },
        },
      ],
      FILL_IN_THE_BLANK: [
        {
          id: "fill-1",
          title: "快速排序的两个空",
          score: 4,
          author: "王老师",
          content: "<p>平均时间复杂度是 ~@[](1)，通常选择 ~@[](2) 作为划分基准。</p>",
          description: "",
          problemConfig: {
            fillInTheBlankProblemConfig: {
              blanks: [{}, {}],
              scores: [2, 2],
            },
          },
        },
      ],
      CODE_COMPLETION: [
        {
          id: "code-1",
          title: "补全加法函数",
          score: 6,
          author: "王老师",
          content:
            '<p>补全下面的函数，使其返回两个整数之和。</p><pre><code class="language-cpp">int add(int a, int b) {\n    return ______;\n}</code></pre>',
          description: "",
          problemConfig: {
            codeCompletionProblemConfig: { timeLimit: 400, memoryLimit: 65536 },
          },
        },
      ],
      PROGRAMMING: [
        {
          id: "prog-1",
          title: "两数之和",
          score: 10,
          author: "赵老师",
          content:
            '<p>读入两个整数，输出它们的和。</p><p>提示：~@[](1) 代表空白。</p><pre><code class="language-cpp">#include &lt;stdio.h&gt;\nint main() {\n    long long a, b;\n    return 0;\n}</code></pre>',
          description: "",
          timeLimit: 400,
          memoryLimit: 65536,
          problemConfig: {
            programmingProblemConfig: {
              timeLimit: 400,
              memoryLimit: 65536,
              exampleTestDatas: [{ input: "1 2", output: "3" }],
            },
          },
        },
        {
          id: "prog-2",
          title: "数组反转",
          score: 10,
          author: "赵老师",
          content: "<p>输入一个数组，按相反顺序输出。</p>",
          description: "",
          timeLimit: 400,
          memoryLimit: 65536,
          problemConfig: {
            programmingProblemConfig: {
              timeLimit: 400,
              memoryLimit: 65536,
              exampleTestDatas: [{ input: "3\\n1 2 3", output: "3 2 1" }],
            },
          },
        },
      ],
    },
    [set1002]: {
      PROGRAMMING: [
        {
          id: "p2-1",
          label: "6-1",
          title: "单链表逆置",
          score: 10,
          author: "周老师",
          content: "<p>实现一个函数，把单链表原地逆置。</p>",
          description: "",
          problemConfig: {
            programmingProblemConfig: { timeLimit: 400, memoryLimit: 65536 },
          },
        },
      ],
    },
  };

  const summaries = {
    [set1001]: {
      MULTIPLE_CHOICE: { total: 2, totalScore: 8 },
      MULTIPLE_CHOICE_MORE_THAN_ONE_ANSWER: { total: 1, totalScore: 4 },
      TRUE_OR_FALSE: { total: 1, totalScore: 2 },
      FILL_IN_THE_BLANK: { total: 1, totalScore: 4 },
      CODE_COMPLETION: { total: 1, totalScore: 6 },
      PROGRAMMING: { total: 2, totalScore: 20 },
    },
    [set1002]: { PROGRAMMING: { total: 1, totalScore: 10 } },
    [set1003]: {},
  };

  const labels = {
    [set1001]: {
      "mc-1": "1-1",
      "mc-2": "1-2",
      "mcs-1": "1-3",
      "tf-1": "2-1",
      "fill-1": "3-1",
      "code-1": "4-1",
      "prog-1": "5-1",
      "prog-2": "5-2",
    },
    [set1002]: {},
  };

  const standard = {
    [set1001]: {
      MULTIPLE_CHOICE: {
        submissionDetailByProblemSetProblemId: {
          "mc-1": { multipleChoiceSubmissionDetail: { answer: "3" } },
        },
      },
      TRUE_OR_FALSE: {
        submissionDetailByProblemSetProblemId: {
          "tf-1": { trueOrFalseSubmissionDetail: { answer: "FALSE" } },
        },
      },
      PROGRAMMING: {
        submissionDetailByProblemSetProblemId: {
          "prog-1": {
            programmingSubmissionDetail: {
              program: "#include <stdio.h>\nint main(){ long long a,b; scanf(\"%lld%lld\",&a,&b); printf(\"%lld\",a+b); return 0; }",
              compiler: "GXX",
            },
          },
        },
      },
    },
  };

  const mcLast = {
    submission: {
      id: "sub-mc",
      status: "WRONG_ANSWER",
      submitAt: "2026-01-02T00:00:00Z",
      submissionDetails: [
        {
          problemSetProblemId: "mc-1",
          multipleChoiceSubmissionDetail: { answer: "0" },
        },
        {
          problemSetProblemId: "mc-2",
          multipleChoiceSubmissionDetail: { answer: "1" },
        },
      ],
      judgeResponseContents: [
        { problemSetProblemId: "mc-1", status: "WRONG_ANSWER", score: 0 },
        { problemSetProblemId: "mc-2", status: "ACCEPTED", score: 4 },
      ],
    },
  };

  const lastByType = {
    [set1001]: {
      MULTIPLE_CHOICE: mcLast,
    },
  };

  const lastByProblem = {
    [set1001]: {
      "mcs-1": {
        submission: {
          id: "sub-mcs",
          status: "ACCEPTED",
          submitAt: "2026-01-03T00:00:00Z",
          submissionDetails: [
            {
              problemSetProblemId: "mcs-1",
              multipleChoiceMoreThanOneAnswerSubmissionDetail: {
                answers: ["0", "2"],
              },
            },
          ],
          judgeResponseContents: [
            { problemSetProblemId: "mcs-1", status: "ACCEPTED", score: 4 },
          ],
        },
      },
      "fill-1": {
        submission: {
          id: "sub-fill",
          status: "ACCEPTED",
          submitAt: "2026-01-04T00:00:00Z",
          submissionDetails: [
            {
              problemSetProblemId: "fill-1",
              fillInTheBlankSubmissionDetail: {
                answers: ["$O(n\\log n)$", "枢轴（pivot）"],
              },
            },
          ],
          judgeResponseContents: [
            { problemSetProblemId: "fill-1", status: "ACCEPTED", score: 4 },
          ],
        },
      },
      "code-1": {
        submission: {
          id: "sub-code",
          status: "PARTIAL_ACCEPTED",
          submitAt: "2026-01-05T00:00:00Z",
          submissionDetails: [
            {
              problemSetProblemId: "code-1",
              codeCompletionSubmissionDetail: {
                program: "int add(int a, int b) {\n    return a + b;\n}",
              },
            },
          ],
          judgeResponseContents: [
            { problemSetProblemId: "code-1", status: "PARTIAL_ACCEPTED", score: 3 },
          ],
        },
      },
      "prog-1": {
        submission: {
          id: "sub-prog-1",
          status: "WRONG_ANSWER",
          submitAt: "2026-01-06T00:00:00Z",
          submissionDetails: [
            {
              problemSetProblemId: "prog-1",
              programmingSubmissionDetail: { program: "int main(){return 0;}" },
            },
          ],
          judgeResponseContents: [
            { problemSetProblemId: "prog-1", status: "WRONG_ANSWER", score: 0 },
          ],
        },
      },
      "prog-2": {
        submission: {
          id: "sub-prog-2",
          status: "ACCEPTED",
          submitAt: "2026-01-07T00:00:00Z",
          submissionDetails: [
            {
              problemSetProblemId: "prog-2",
              programmingSubmissionDetail: {
                program: "#include <stdio.h>\nint main(){int n;scanf(\"%d\",&n);int a[1000];for(int i=0;i<n;i++)scanf(\"%d\",&a[i]);for(int i=n-1;i>=0;i--)printf(\"%d \",a[i]);return 0;}",
              },
            },
          ],
          judgeResponseContents: [
            { problemSetProblemId: "prog-2", status: "ACCEPTED", score: 10 },
          ],
        },
      },
    },
  };

  return {
    catalogSets,
    examIds,
    summaries,
    problems,
    labels,
    standard,
    lastByType,
    lastByProblem,
  };
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(body);
}

export async function startMockPta(fixture = makeFixture()) {
  const calls = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const pathname = url.pathname;
    const parts = pathname.split("/").filter(Boolean).map(decodeURIComponent);
    calls.push({ method: req.method, pathname, search: url.search });
    const cookie = req.headers.cookie ?? "";
    const authed = cookie.includes("PTASession=test-cookie");

    if (pathname === "/api/u/current") {
      if (authed) json(res, 200, { user: { id: "user-1", nickname: "测试同学" } });
      else json(res, 200, { emailLogin: false });
      return;
    }

    if (!authed) {
      json(res, 401, { error: { code: "USER_NOT_LOGGED_IN", message: "User Not Logged In" } });
      return;
    }

    if (pathname === "/api/problem-sets") {
      const page = Number(url.searchParams.get("page") ?? 0);
      const limit = Number(url.searchParams.get("limit") ?? 30);
      const slice = fixture.catalogSets.slice(page * limit, page * limit + limit);
      json(res, 200, {
        problemSets: slice,
        total: fixture.catalogSets.length,
        examIdByProblemSetId: fixture.examIds,
      });
      return;
    }

    if (parts[0] === "api" && parts[1] === "problem-sets" && parts.length === 4 && parts[3] === "exams") {
      const setId = parts[2];
      const info = fixture.catalogSets.find((item) => item.id === setId);
      if (!info) {
        json(res, 404, { error: { code: "PROBLEM_SET_NOT_FOUND", message: "not found" } });
        return;
      }
      json(res, 200, {
        status: "PROCESSING",
        problemSet: {
          ...info,
          description: setId === "1001" ? "示例描述：算法入门第一次练习。" : "",
          problemSetConfig: { problemTypeOrder: [] },
        },
        ...(fixture.examIds[setId] ? { exam: { id: fixture.examIds[setId] } } : {}),
      });
      return;
    }

    if (parts[0] === "api" && parts[1] === "problem-sets" && parts.length === 4 && parts[3] === "problem-summaries") {
      json(res, 200, { summaries: fixture.summaries[parts[2]] ?? {} });
      return;
    }

    if (parts[0] === "api" && parts[1] === "problem-sets" && parts.length === 4 && parts[3] === "exam-problems") {
      const setId = parts[2];
      const type = url.searchParams.get("problem_type");
      const examId = url.searchParams.get("exam_id");
      // Mirror the real API: camelCase or a missing exam_id returns an
      // empty-looking success response. This protects against regressions.
      const validExam = examId && examId === fixture.examIds[setId];
      json(res, 200, {
        problemSetProblems: validExam ? fixture.problems[setId]?.[type] ?? [] : [],
        examLabelByProblemSetProblemId: validExam ? fixture.labels[setId] ?? {} : {},
      });
      return;
    }

    if (parts[0] === "api" && parts[1] === "problem-sets" && parts.length === 4 && parts[3] === "standard-answers") {
      const setId = parts[2];
      const type = url.searchParams.get("problem_type");
      json(
        res,
        200,
        fixture.standard[setId]?.[type] ?? {
          submissionDetailByProblemSetProblemId: {},
        },
      );
      return;
    }

    if (
      parts[0] === "api" &&
      parts[1] === "exams" &&
      parts[3] === "problem-sets" &&
      parts.length === 6 &&
      parts[5] === "last-submissions"
    ) {
      const examId = parts[2];
      const setId = parts[4];
      const problemId = url.searchParams.get("problem_set_problem_id");
      const type = url.searchParams.get("problem_type");
      if (problemId) {
        json(res, 200, fixture.lastByProblem[setId]?.[problemId] ?? { submission: null });
      } else {
        json(res, 200, fixture.lastByType[setId]?.[type] ?? { submission: null });
      }
      void examId;
      return;
    }

    json(res, 404, { error: { code: "NOT_FOUND", message: "mock route not found" } });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    url: origin,
    origin,
    calls,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

export async function createTestEnv(options = {}) {
  const fixture = options.fixture ?? makeFixture();
  const mock = await startMockPta(fixture);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pta-organizer-test-"));
  const vault = createMemoryVault();
  const service = new PtaOrganizerService({
    root,
    env: {},
    vault,
    clientOptions: {
      baseUrl: mock.url,
      passportUrl: mock.url,
      minIntervalMs: 0,
      retries: 0,
      timeoutMs: 10000,
      sleep: async () => {},
    },
  });
  return {
    fixture,
    mock,
    root,
    vault,
    service,
    async cleanup() {
      await mock.close();
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

export async function loginAndSync(env, setIds = ["1001", "1002"]) {
  await env.service.loginWithCookie(TEST_COOKIE);
  await env.service.syncCatalog();
  for (const id of setIds) await env.service.syncSet(id);
}
