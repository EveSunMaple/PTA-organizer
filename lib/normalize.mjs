import {
  emptyProblemAnswer,
  countAnswers,
} from "./answers.mjs";
import {
  richTextToMarkdown,
  stripToText,
} from "./markdown.mjs";
import { sortProblemsByLabel, typeInfo, typeLabel } from "./problem-types.mjs";

const CHOICE_CONFIG_KEYS = {
  MULTIPLE_CHOICE: ["multipleChoiceProblemConfig"],
  MULTIPLE_CHOICE_MORE_THAN_ONE_ANSWER: [
    "multipleChoiceMoreThanOneAnswerProblemConfig",
  ],
  CHOICE_BLANK: ["choiceBlankProblemConfig"],
};

function titleText(raw) {
  const value = raw?.title ?? raw?.name ?? "";
  return stripToText(value) || "未命名题目";
}

function authorText(raw) {
  const value =
    raw?.author ??
    raw?.authorName ??
    raw?.authorNickname ??
    raw?.creator?.nickname ??
    raw?.authorUser?.nickname ??
    "";
  return typeof value === "string" ? value.trim() : String(value?.nickname ?? value ?? "");
}

function choiceText(rawChoice) {
  if (typeof rawChoice === "string") return rawChoice;
  return (
    rawChoice?.content ??
    rawChoice?.text ??
    rawChoice?.markdown ??
    rawChoice?.value ??
    rawChoice?.title ??
    ""
  );
}

function makeChoices(rawChoices, context) {
  const list = Array.isArray(rawChoices) ? rawChoices : [];
  return list.map((rawChoice, index) => {
    const key = String.fromCharCode(65 + index);
    const source = choiceText(rawChoice);
    const markdown = richTextToMarkdown(source, context)
      .replace(/\n{2,}/g, "\n")
      .trim();
    return { key, text: markdown, markdown };
  });
}

function looksLikeChoicesAreEmbedded(contentMarkdown, choices) {
  if (!choices.length) return false;
  const haystack = stripToText(contentMarkdown).replace(/\s+/g, "").toLowerCase();
  let hits = 0;
  for (const choice of choices) {
    const needle = stripToText(choice.text).replace(/\s+/g, "").toLowerCase();
    if (!needle) continue;
    const probe = needle.slice(0, Math.min(24, needle.length));
    if (haystack.includes(probe)) hits++;
  }
  return hits >= Math.max(1, Math.ceil(choices.length * 0.6));
}

const PLACEHOLDER_PATTERN =
  /(?:this is a sample[\s\S]{0,100}?problem|you are supposed to write the description here|you are supposed to set the blanks|add-blank-button|请在这里(写|编写)题目描述|请在此处(写|输入)题目描述|在此处填写题目描述|题目描述模板)/i;

function isPlaceholderText(value) {
  return !String(value ?? "").trim() || PLACEHOLDER_PATTERN.test(String(value));
}

/**
 * PTA's new editor keeps the real statement in `description` (Markdown) and
 * leaves a sample template in `content` (HTML/Markdown). Legacy sets may only
 * have `content`. Prefer the substantive non-placeholder field.
 */
function pickBody(raw) {
  const content = typeof raw.content === "string" ? raw.content : "";
  const description = typeof raw.description === "string" ? raw.description : "";
  const contentValid = !isPlaceholderText(content);
  const descriptionValid = !isPlaceholderText(description);
  if (descriptionValid && contentValid) {
    const dLength = stripToText(description).length;
    const cLength = stripToText(content).length;
    return dLength >= cLength * 0.75
      ? { raw: description, source: "description" }
      : { raw: content, source: "content" };
  }
  if (descriptionValid) return { raw: description, source: "description" };
  if (contentValid) return { raw: content, source: "content" };
  return description.trim()
    ? { raw: description, source: "description" }
    : { raw: content, source: "content" };
}

/** PTA blank configs use `index` as the insertion point in the source text. */
function insertBlankPlaceholders(text, config, problemType) {
  let blanks = null;
  if (problemType === "FILL_IN_THE_BLANK") {
    blanks = config?.fillInTheBlankProblemConfig?.blanks;
  } else if (problemType === "FILL_IN_THE_BLANK_FOR_PROGRAMMING") {
    blanks = config?.fillInTheBlankForProgrammingProblemConfig?.blanks;
  } else if (problemType === "CHOICE_BLANK") {
    blanks = config?.choiceBlankProblemConfig?.blanks;
  }
  if (!Array.isArray(blanks) || !blanks.length) return text;
  const points = blanks
    .map((blank, order) => ({ index: Number(blank?.index), order }))
    .filter(
      ({ index }) => Number.isInteger(index) && index >= 0 && index <= text.length,
    )
    .sort((a, b) => b.index - a.index);
  let result = text;
  for (const point of points) {
    // Do not double-mark a visible blank if the text already uses underscores.
    if (/^_{3,}|^（空\s*\d+）/.test(result.slice(point.index, point.index + 12))) continue;
    result = `${result.slice(0, point.index)}______${result.slice(point.index)}`;
  }
  return result;
}

function readInteger(...values) {
  for (const value of values) {
    if (value === null || value === undefined || value === "") continue;
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function extractLimits(raw, config) {
  const pieces = Object.values(config ?? {}).filter(
    (value) => value && typeof value === "object" && !Array.isArray(value),
  );
  return {
    timeLimit: readInteger(
      raw.timeLimit,
      config.timeLimit,
      ...pieces.map((piece) => piece.timeLimit),
    ),
    memoryLimit: readInteger(
      raw.memoryLimit,
      config.memoryLimit,
      ...pieces.map((piece) => piece.memoryLimit),
    ),
    codeSizeLimit: readInteger(
      raw.codeSizeLimit,
      config.codeSizeLimit,
      ...pieces.map((piece) => piece.codeSizeLimit),
    ),
  };
}

function extractExamples(raw, config) {
  const cfg = config?.programmingProblemConfig ?? {};
  const candidates = [
    cfg.exampleTestDatas,
    config?.exampleTestDatas,
    raw.exampleTestDatas,
    cfg.examples,
  ];
  const list = candidates.find((item) => Array.isArray(item));
  if (!list) return [];
  return list
    .filter((example) => example && typeof example === "object")
    .slice(0, 20)
    .map((example) => ({
      input: String(example.input ?? example.in ?? example.inputData ?? ""),
      output: String(example.output ?? example.out ?? example.outputData ?? ""),
      description: stripToText(example.description ?? example.note ?? ""),
    }));
}

function extractChoiceBlanks(config, context) {
  const blanks = config?.choiceBlankProblemConfig?.blanks;
  if (!Array.isArray(blanks)) return [];
  return blanks.map((blank, index) => ({
    index: index + 1,
    choices: makeChoices(blank?.choices, context),
    maxDisplayChoicesPerLine: readInteger(blank?.maxDisplayChoicesPerLine),
  }));
}

export function normalizeProblem(raw, options = {}) {
  const { setId, type, labelMap = {}, index = 0 } = options;
  const id = String(raw.id ?? raw.problemSetProblemId ?? raw.problemId ?? "");
  const problemType = String(type ?? raw.type ?? raw.problemType ?? "NO_PROBLEM_TYPE");
  const context = {
    setId,
    problemId: id,
    origin: "https://pintia.cn",
  };
  const config =
    raw.problemConfig && typeof raw.problemConfig === "object"
      ? raw.problemConfig
      : {};
  const descriptionRaw =
    typeof raw.description === "string" ? raw.description : "";
  const pickedBody = pickBody(raw);
  let bodyRaw = pickedBody.raw;
  const descriptionLooksHtml = /<\s*(?:p|div|br|img|pre|table|ul|ol)\b/i.test(
    descriptionRaw,
  );
  if (pickedBody.source === "description" && !descriptionLooksHtml) {
    bodyRaw = insertBlankPlaceholders(bodyRaw, config, problemType);
  }
  const contentMarkdown = richTextToMarkdown(bodyRaw, context);
  let descriptionMarkdown = "";
  if (pickedBody.source === "content" && descriptionRaw.trim()) {
    const other = richTextToMarkdown(
      descriptionLooksHtml
        ? descriptionRaw
        : insertBlankPlaceholders(descriptionRaw, config, problemType),
      context,
    );
    if (other && other !== contentMarkdown) descriptionMarkdown = other;
  }

  let choices = [];
  for (const key of CHOICE_CONFIG_KEYS[problemType] ?? []) {
    if (Array.isArray(config[key]?.choices)) {
      choices = makeChoices(config[key].choices, context);
      break;
    }
  }
  if (!choices.length && Array.isArray(raw.choices)) {
    choices = makeChoices(raw.choices, context);
  }

  const choiceBlanks = extractChoiceBlanks(config, context);
  const blanksConfig =
    config.fillInTheBlankProblemConfig?.blanks ??
    config.fillInTheBlankForProgrammingProblemConfig?.blanks;
  const blanksCount = Array.isArray(blanksConfig)
    ? blanksConfig.length
    : Number.isInteger(blanksConfig)
      ? blanksConfig
      : null;
  const limits = extractLimits(raw, config);
  const examples = extractExamples(raw, config);
  const labelValue =
    [
      raw.label,
      raw.problemLabel,
      raw.examLabel,
      raw.problemSetProblemLabel,
      labelMap[id],
    ].find((value) => value !== undefined && value !== null && String(value).trim() !== "") ??
    String(index + 1);

  return {
    id,
    problemSetId: String(setId ?? raw.problemSetId ?? ""),
    type: problemType,
    typeLabel: typeLabel(problemType),
    typeFamily: typeInfo(problemType).family,
    label: String(labelValue),
    title: titleText(raw),
    score: readInteger(raw.score, raw.fullScore, raw.points) ?? 0,
    author: authorText(raw),
    contentMarkdown,
    descriptionMarkdown,
    choices,
    choicesEmbedded: looksLikeChoicesAreEmbedded(contentMarkdown, choices),
    choiceBlanks,
    blanksCount,
    ...limits,
    examples,
    config,
    answer: emptyProblemAnswer(),
    ptaUrl: id
      ? `https://pintia.cn/problem-sets/${encodeURIComponent(String(setId ?? ""))}/exam/problems/${encodeURIComponent(id)}`
      : "",
  };
}

export function normalizeProblemList(rawList, options = {}) {
  const { type, setId, labelMap } = options;
  const problems = (Array.isArray(rawList) ? rawList : []).map((raw, index) =>
    normalizeProblem(raw, { setId, type, labelMap, index }),
  );
  return sortProblemsByLabel(problems);
}

export function buildSummaries(rawSummaries) {
  const summaries = {};
  for (const [type, value] of Object.entries(rawSummaries ?? {})) {
    summaries[type] = {
      total: Number(value?.total ?? 0),
      totalScore: Number(value?.totalScore ?? 0),
      label: typeLabel(type),
    };
  }
  return summaries;
}

export function summarizeSet(problems) {
  const typeCounts = {};
  for (const problem of problems) {
    typeCounts[problem.type] = (typeCounts[problem.type] ?? 0) + 1;
  }
  return {
    problemCount: problems.length,
    typeCounts,
    answerStats: countAnswers(problems),
  };
}
