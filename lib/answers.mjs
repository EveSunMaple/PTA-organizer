const DETAIL_KEY_BY_TYPE = {
  TRUE_OR_FALSE: "trueOrFalseSubmissionDetail",
  MULTIPLE_CHOICE: "multipleChoiceSubmissionDetail",
  MULTIPLE_CHOICE_MORE_THAN_ONE_ANSWER:
    "multipleChoiceMoreThanOneAnswerSubmissionDetail",
  FILL_IN_THE_BLANK: "fillInTheBlankSubmissionDetail",
  FILL_IN_THE_BLANK_FOR_PROGRAMMING:
    "fillInTheBlankForProgrammingSubmissionDetail",
  CHOICE_BLANK: "choiceBlankSubmissionDetail",
  CODE_COMPLETION: "codeCompletionSubmissionDetail",
  PROGRAMMING: "programmingSubmissionDetail",
  SQL_PROGRAMMING: "sqlProgrammingSubmissionDetail",
  MULTIPLE_FILE: "multipleFileSubmissionDetail",
  SUBJECTIVE: "subjectiveSubmissionDetail",
  SCRATCH: "scratchSubmissionDetail",
};

const ACCEPTED_STATUSES = new Set([
  "ACCEPTED",
  "SUCCESS",
  "SUCCEEDED",
  "CORRECT",
  "PASSED",
  "AC",
]);
const FAILED_STATUSES = new Set([
  "WRONG_ANSWER",
  "PARTIAL_ACCEPTED",
  "COMPILE_ERROR",
  "COMPILATION_ERROR",
  "RUNTIME_ERROR",
  "TIME_LIMIT_EXCEEDED",
  "MEMORY_LIMIT_EXCEEDED",
  "PRESENTATION_ERROR",
  "OUTPUT_LIMIT_EXCEEDED",
  "SEGMENTATION_FAULT",
  "FLOAT_POINT_EXCEPTION",
  "FAILED",
  "REJECTED",
  "WRONG",
]);

const COMPILER_LANGUAGE = {
  GCC: "c",
  GXX: "cpp",
  CLANG: "c",
  CLANGXX: "cpp",
  PYTHON2: "python",
  PYTHON3: "python",
  PYTHON: "python",
  JAVAC: "java",
  JAVA: "java",
  MCS: "csharp",
  CSHARP: "csharp",
  GO: "go",
  RUST: "rust",
  KOTLIN: "kotlin",
  SWIFT: "swift",
  NODE: "javascript",
  JAVASCRIPT: "javascript",
  PHP: "php",
  RUBY: "ruby",
  PERL: "perl",
  LUA: "lua",
  BASH: "bash",
  SQL: "sql",
  MYSQL: "sql",
};

function fenced(content, language = "") {
  const text = String(content ?? "").replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  const longest = (text.match(/`+/g) ?? []).reduce(
    (max, run) => Math.max(max, run.length),
    0,
  );
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${language}\n${text}\n${fence}`;
}

function inlineCode(value) {
  const text = String(value ?? "");
  if (!text) return "（空）";
  if (text.includes("\n")) return fenced(text, "text");
  const ticks = text.includes("`") ? "``" : "`";
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${ticks}${pad}${text}${pad}${ticks}`;
}

function choiceKey(choice, index) {
  const given = choice?.key ?? choice?.label;
  if (given && /^[A-Z]$/i.test(String(given))) return String(given).toUpperCase();
  return String.fromCharCode(65 + index);
}

function normalizeChoices(choices) {
  return (Array.isArray(choices) ? choices : []).map((choice, index) => {
    if (typeof choice === "string") {
      return { key: choiceKey(null, index), text: choice, markdown: choice };
    }
    return {
      key: choiceKey(choice, index),
      text: choice?.text ?? choice?.content ?? choice?.markdown ?? "",
      markdown: choice?.markdown ?? choice?.text ?? choice?.content ?? "",
    };
  });
}

function choiceText(choices, value) {
  if (value === null || value === undefined) return { key: "", text: "" };
  const raw = String(value).trim();
  let index = -1;
  if (/^\d+$/.test(raw)) index = Number(raw);
  else if (/^[A-Z]$/i.test(raw)) {
    index = normalizeChoices(choices).findIndex(
      (choice) => choice.key === raw.toUpperCase(),
    );
  } else if (/^[A-Z]{2,}$/i.test(raw)) {
    return { key: raw.toUpperCase(), text: "" };
  }
  if (index < 0 || index >= choices.length) return { key: raw, text: "" };
  const choice = choices[index];
  return { key: choice.key, text: choice.text ?? choice.markdown ?? "" };
}

function formatSingleChoice(value, choices) {
  const { key, text } = choiceText(choices, value);
  const shown = key || "（未选择）";
  return {
    value: key || null,
    markdown: text ? `**${shown}.** ${text}` : `**${shown}**`,
  };
}

function formatMultiChoice(values, choices) {
  const list = (Array.isArray(values) ? values : values == null ? [] : [values]).map(
    (value) => choiceText(choices, value),
  );
  const keys = list.map((item) => item.key).filter(Boolean);
  const lines = [`**${keys.join("、") || "（未选择）"}**`];
  if (list.some((item) => item.text)) {
    lines.push("");
    for (const item of list) {
      if (item.key) lines.push(`- **${item.key}.** ${item.text ?? ""}`);
    }
  }
  return { value: keys, markdown: lines.join("\n").trim() };
}

function detailPayload(type, detail) {
  if (!detail || typeof detail !== "object") return null;
  const exactKey = DETAIL_KEY_BY_TYPE[type];
  if (exactKey && detail[exactKey] && typeof detail[exactKey] === "object") {
    return detail[exactKey];
  }
  for (const [key, value] of Object.entries(detail)) {
    if (key.endsWith("SubmissionDetail") && value && typeof value === "object") {
      return value;
    }
  }
  return null;
}

/**
 * Convert one PTA type-specific answer detail into portable Markdown.
 * `standard` answers and user submissions use the same detail format.
 */
export function answerDetailToMarkdown(type, detail, problem) {
  const payload =
    detail && typeof detail === "object" && !Object.keys(detail).some((k) => k.toLowerCase().includes("submissiondetail"))
      ? detail
      : detailPayload(type, detail);
  if (!payload) return null;

  const choices = normalizeChoices(problem?.choices);
  const choiceBlanks = Array.isArray(problem?.choiceBlanks)
    ? problem.choiceBlanks
    : [];

  if (type === "TRUE_OR_FALSE") {
    const raw = payload.answer;
    const isTrue =
      raw === true ||
      String(raw).toUpperCase() === "TRUE" ||
      String(raw).toUpperCase() === "T" ||
      String(raw) === "正确";
    const isFalse =
      raw === false ||
      String(raw).toUpperCase() === "FALSE" ||
      String(raw).toUpperCase() === "F" ||
      String(raw) === "错误";
    if (!isTrue && !isFalse) {
      return { kind: "true_or_false", value: raw ?? null, markdown: String(raw ?? "（空）") };
    }
    return {
      kind: "true_or_false",
      value: isTrue ? "TRUE" : "FALSE",
      markdown: isTrue ? "**T（正确）**" : "**F（错误）**",
    };
  }

  if (type === "MULTIPLE_CHOICE") {
    const result = formatSingleChoice(payload.answer, choices);
    return { kind: "single_choice", ...result };
  }

  if (type === "MULTIPLE_CHOICE_MORE_THAN_ONE_ANSWER") {
    const result = formatMultiChoice(payload.answers, choices);
    return { kind: "multiple_choice", ...result };
  }

  if (type === "FILL_IN_THE_BLANK" || type === "FILL_IN_THE_BLANK_FOR_PROGRAMMING") {
    const answers = Array.isArray(payload.answers) ? payload.answers : [];
    const blocks = answers.map((answer, index) => {
      const label = `**第 ${index + 1} 空**`;
      const text = answer == null ? "" : String(answer);
      return `${label}\n\n${inlineCode(text)}`;
    });
    return {
      kind: type === "FILL_IN_THE_BLANK" ? "fill_blank" : "fill_blank_code",
      value: answers.map((value) => (value == null ? "" : String(value))),
      markdown: blocks.join("\n\n") || "（空）",
    };
  }

  if (type === "CHOICE_BLANK") {
    const answers = Array.isArray(payload.answers) ? payload.answers : [];
    const blocks = [];
    const values = [];
    answers.forEach((value, index) => {
      const blankChoices = normalizeChoices(choiceBlanks[index]?.choices);
      const vals = Array.isArray(value) ? value : [value];
      const result = formatMultiChoice(vals, blankChoices);
      values.push(result.value);
      blocks.push(`**第 ${index + 1} 空**\n\n${result.markdown}`);
    });
    return { kind: "choice_blank", value: values, markdown: blocks.join("\n\n") || "（空）" };
  }

  if (
    type === "PROGRAMMING" ||
    type === "CODE_COMPLETION" ||
    type === "SQL_PROGRAMMING"
  ) {
    const program = payload.program ?? payload.answer ?? "";
    const compiler = payload.compiler ?? null;
    const language =
      COMPILER_LANGUAGE[String(compiler ?? "").toUpperCase()] ??
      (type === "SQL_PROGRAMMING" ? "sql" : "");
    return {
      kind: type.toLowerCase(),
      compiler,
      value: null,
      markdown: fenced(program, language),
    };
  }

  if (type === "SUBJECTIVE" || type === "SCRATCH") {
    const answer = payload.answer ?? payload.content ?? "";
    return { kind: "subjective", value: null, markdown: String(answer || "（空）") };
  }

  if (type === "MULTIPLE_FILE") {
    const files = Array.isArray(payload.files) ? payload.files : [];
    const contents =
      payload.fileContents && typeof payload.fileContents === "object"
        ? payload.fileContents
        : {};
    const blocks = [];
    for (const [name, value] of Object.entries(contents)) {
      blocks.push(`**${name}**\n\n${fenced(value, "")}`);
    }
    if (!blocks.length) {
      for (const file of files) {
        const name = file?.path ?? file?.name ?? file?.filename ?? "文件";
        blocks.push(`- ${name}`);
      }
    }
    return {
      kind: "multiple_file",
      value: blocks.length ? null : [],
      markdown: blocks.join("\n\n") || "（未找到文件内容）",
    };
  }

  // Unknown/new PTA types: never drop data silently.
  if (typeof payload.answer === "string" && payload.answer) {
    return { kind: "answer", value: payload.answer, markdown: payload.answer };
  }
  if (Array.isArray(payload.answers)) {
    return {
      kind: "answers",
      value: payload.answers,
      markdown: payload.answers.map((item) => `- ${String(item ?? "")}`).join("\n"),
    };
  }
  return {
    kind: "unknown",
    value: null,
    markdown: fenced(JSON.stringify(payload, null, 2), "json"),
  };
}

export function getStandardAnswerMap(data) {
  if (!data || typeof data !== "object") return {};
  for (const key of [
    "submissionDetailByProblemSetProblemId",
    "standardAnswerByProblemSetProblemId",
    "answerDetailByProblemSetProblemId",
  ]) {
    if (data[key] && typeof data[key] === "object") return data[key];
  }
  return {};
}

function collectSubmissionObjects(root) {
  const found = [];
  const seen = new Set();
  function visit(value, depth) {
    if (!value || typeof value !== "object" || depth > 6 || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (Array.isArray(value.submissionDetails)) found.push(value);
    for (const child of Object.values(value)) {
      if (child && typeof child === "object") visit(child, depth + 1);
    }
  }
  visit(root, 0);
  return found;
}

/**
 * Turn a `last-submissions` response into a pid -> {detail, judge, submission}
 * map. The endpoint's envelope varies slightly between batches and types.
 */
export function getLastSubmissionMap(data) {
  const map = new Map();
  const submissions = collectSubmissionObjects(data);
  for (const submission of submissions) {
    const judges = new Map();
    if (Array.isArray(submission.judgeResponseContents)) {
      for (const judge of submission.judgeResponseContents) {
        if (judge?.problemSetProblemId) {
          judges.set(String(judge.problemSetProblemId), judge);
        }
      }
    }
    for (const detail of submission.submissionDetails) {
      const pid =
        detail?.problemSetProblemId ??
        detail?.problemSetProblem?.id ??
        detail?.problemSetProblem?.problemSetProblemId;
      if (!pid) continue;
      const id = String(pid);
      const previous = map.get(id);
      const previousTime = Date.parse(
        previous?.submission?.submitAt ?? previous?.submission?.submittedAt ?? "",
      );
      const currentTime = Date.parse(
        submission.submitAt ?? submission.submittedAt ?? "",
      );
      if (
        previous &&
        Number.isFinite(previousTime) &&
        Number.isFinite(currentTime) &&
        currentTime < previousTime
      ) {
        continue;
      }
      map.set(id, {
        detail,
        judge: judges.get(id) ?? null,
        submission: {
          id: submission.id ?? submission.submissionId ?? null,
          status: submission.status ?? null,
          submitAt: submission.submitAt ?? submission.submittedAt ?? null,
          score: submission.score ?? null,
          compiler: submission.compiler ?? null,
        },
      });
    }
  }
  return map;
}

const WAITING_STATUSES = new Set([
  "WAITING",
  "PENDING",
  "QUEUED",
  "JUDGING",
  "SUBMITTING",
  "UNSUBMITTED",
]);

export function assessCorrectness({ judge, submission, problem }) {
  // Use the per-problem judge status, never a batch-wide submission status:
  // one failed problem must not mark its siblings as not accepted. A saved
  // batch can still be WAITING with no judge details; do not call that failed.
  const topStatus = String(submission?.status ?? "").toUpperCase();
  if (!judge?.status && WAITING_STATUSES.has(topStatus)) return null;
  const status = String(judge?.status ?? "").toUpperCase();
  if (status) {
    if (status.includes("PARTIAL") || FAILED_STATUSES.has(status)) return false;
    if (ACCEPTED_STATUSES.has(status)) return true;
  }
  const score = Number(judge?.score ?? submission?.score);
  const maxScore = Number(problem?.score);
  if (Number.isFinite(score) && Number.isFinite(maxScore) && maxScore > 0) {
    return score >= maxScore;
  }
  return null;
}

export function buildProblemAnswer(problem, standardDetail, lastRecord) {
  let standard = null;
  if (standardDetail) {
    const result = answerDetailToMarkdown(problem.type, standardDetail, problem);
    if (result) {
      standard = { ...result, isCorrect: true, source: "standard", label: "平台标准答案" };
    }
  }

  let submission = null;
  if (lastRecord?.detail) {
    const result = answerDetailToMarkdown(problem.type, lastRecord.detail, problem);
    if (result) {
      const isCorrect = assessCorrectness({
        judge: lastRecord.judge,
        submission: lastRecord.submission,
        problem,
      });
      const status = lastRecord.judge?.status ?? lastRecord.submission?.status ?? null;
      submission = {
        ...result,
        isCorrect,
        source: "submission",
        submissionStatus: status,
        score: lastRecord.judge?.score ?? null,
        submittedAt: lastRecord.submission?.submitAt ?? null,
        submissionId: lastRecord.submission?.id ?? null,
      };
    }
  }

  const status = standard
    ? "standard"
    : submission?.isCorrect === true
      ? "accepted"
      : submission
        ? "submitted"
        : "none";

  return { status, standard, submission };
}

export function emptyProblemAnswer() {
  return { status: "none", standard: null, submission: null };
}

export function answerSummary(answer) {
  const status = answer?.status ?? "none";
  const isCorrect =
    status === "standard"
      ? true
      : answer?.submission?.isCorrect ?? null;
  return {
    status,
    hasStandard: Boolean(answer?.standard),
    hasSubmission: Boolean(answer?.submission),
    isCorrect,
  };
}

export function countAnswers(problems) {
  const stats = { standard: 0, accepted: 0, submitted: 0, none: 0 };
  for (const problem of problems) {
    const status = problem.answer?.status ?? "none";
    if (Object.hasOwn(stats, status)) stats[status]++;
    else stats.none++;
  }
  stats.answered = stats.standard + stats.accepted + stats.submitted;
  stats.total = problems.length;
  return stats;
}

export function answerPreview(answer, maxLength = 120) {
  if (!answer || answer.status === "none") return null;
  const markdown =
    answer.standard?.markdown ?? answer.submission?.markdown ?? "";
  const text = String(markdown)
    .replace(/```[\s\S]*?```/g, "[代码]")
    .replace(/[*_`#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > maxLength ? text.slice(0, maxLength - 1) + "…" : text;
}

export { fenced as formatCodeBlock };
