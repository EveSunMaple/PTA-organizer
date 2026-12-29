import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  APP_LABEL,
  APP_VERSION,
  createPaths,
  resolveDataDir,
} from "./config.mjs";
import { Store, assertSetId, indexEntryForSet } from "./store.mjs";
import { createVault } from "./vault.mjs";
import { PtaClient, normalizeCookieInput } from "./pta-client.mjs";
import { OrganizerError, isAuthError, toErrorJSON } from "./errors.mjs";
import {
  answerPreview,
  buildProblemAnswer,
  countAnswers,
  getLastSubmissionMap,
  getStandardAnswerMap,
} from "./answers.mjs";
import { buildSummaries, normalizeProblemList } from "./normalize.mjs";
import { sortTypes, typeInfo, typeLabel } from "./problem-types.mjs";
import { markdownExcerpt } from "./markdown.mjs";
import { exportFilename, renderSetMarkdown } from "./exporter.mjs";
import { loginViaBrowser } from "./browser-login.mjs";
import { sleep } from "./io.mjs";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const KNOWN_BATCH_SUBMISSION_TYPES = new Set([
  "TRUE_OR_FALSE",
  "MULTIPLE_CHOICE",
  "FILL_IN_THE_BLANK_FOR_PROGRAMMING",
]);

function nowIso() {
  return new Date().toISOString();
}

export function phaseOf(set, now = Date.now()) {
  if (!set) return "unknown";
  if (set.timeType === "ALWAYS_AVAILABLE") return "always";
  const start = Date.parse(set.startAt);
  const end = Date.parse(set.endAt);
  if (Number.isFinite(start) && now < start) return "upcoming";
  if (Number.isFinite(end) && now > end) return "ended";
  if (Number.isFinite(start) || Number.isFinite(end)) return "active";
  return "unknown";
}

function pickSetMeta(raw, previous = {}) {
  const id = String(raw?.id ?? previous.id ?? "");
  return {
    ...previous,
    id,
    name: String(raw?.name ?? previous.name ?? "未命名题目集"),
    description: String(raw?.description ?? previous.description ?? ""),
    type: raw?.type ?? previous.type ?? "EXERCISE",
    timeType: raw?.timeType ?? previous.timeType ?? "",
    status: raw?.status ?? previous.status ?? "",
    organizationName: raw?.organizationName ?? previous.organizationName ?? "",
    ownerNickname: raw?.ownerNickname ?? previous.ownerNickname ?? "",
    startAt: raw?.startAt ?? previous.startAt ?? null,
    endAt: raw?.endAt ?? previous.endAt ?? null,
    duration: raw?.duration ?? previous.duration ?? null,
    createAt: raw?.createAt ?? previous.createAt ?? null,
    updateAt: raw?.updateAt ?? previous.updateAt ?? null,
    scoringRule: raw?.scoringRule ?? previous.scoringRule ?? null,
    stage: raw?.stage ?? previous.stage ?? null,
    feature: raw?.feature ?? previous.feature ?? null,
  };
}

function safeUser(user) {
  if (!user || typeof user !== "object") return null;
  const nickname =
    user.nickname ?? user.name ?? user.displayName ?? user.username ?? null;
  return {
    id: user.id !== undefined && user.id !== null ? String(user.id) : null,
    nickname: nickname === null ? null : String(nickname),
  };
}

function summarizeWarnings(warnings) {
  return warnings.slice(0, 8).map((warning) => ({
    code: warning.code,
    type: warning.type ?? null,
    message: warning.message ?? warning.code,
  }));
}

function normalizeSearch(value) {
  return String(value ?? "").trim().toLowerCase();
}

function problemHaystack(problem) {
  return [
    problem.title,
    problem.label,
    problem.typeLabel,
    problem.contentMarkdown,
    problem.descriptionMarkdown,
    ...(problem.choices ?? []).map((choice) => `${choice.key} ${choice.text ?? ""}`),
    ...(problem.choiceBlanks ?? []).flatMap((blank) =>
      (blank.choices ?? []).map((choice) => `${choice.key} ${choice.text ?? ""}`),
    ),
    problem.answer?.standard?.markdown ?? "",
    problem.answer?.standard?.value !== undefined
      ? JSON.stringify(problem.answer.standard.value)
      : "",
    problem.answer?.submission?.markdown ?? "",
  ]
    .filter(Boolean)
    .join("\n")
    .toLowerCase();
}

function answerRowSummary(problem) {
  const answer = problem.answer;
  const status = answer?.status ?? "none";
  return {
    answerStatus: status,
    hasStandard: Boolean(answer?.standard),
    hasSubmission: Boolean(answer?.submission),
    isCorrect:
      status === "standard" ? true : answer?.submission?.isCorrect ?? null,
    answerPreview: answerPreview(answer, 160),
  };
}

function compactSetFromCatalog(set) {
  return pickSetMeta(set);
}

function compactProblem(problem) {
  return {
    id: problem.id,
    label: problem.label,
    title: problem.title,
    type: problem.type,
    typeLabel: problem.typeLabel ?? typeLabel(problem.type),
    typeFamily: problem.typeFamily ?? typeInfo(problem.type).family,
    score: problem.score ?? 0,
    author: problem.author ?? "",
    ...answerRowSummary(problem),
  };
}

function snippetFor(problem, query) {
  const q = normalizeSearch(query);
  if (!q) return undefined;
  const fields = [
    ["题干", problem.contentMarkdown],
    ["标题", problem.title],
    ["选项", (problem.choices ?? []).map((c) => c.text).join(" ")],
    ["答案", problem.answer?.standard?.markdown ?? problem.answer?.submission?.markdown ?? ""],
  ];
  for (const [label, raw] of fields) {
    const text = String(raw ?? "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const index = text.toLowerCase().indexOf(q);
    if (index >= 0) {
      const start = Math.max(0, index - 46);
      const end = Math.min(text.length, index + q.length + 70);
      return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
    }
  }
  return markdownExcerpt(problem.contentMarkdown, 120);
}

export class PtaOrganizerService {
  constructor(options = {}) {
    this.root = options.root ?? resolveDataDir(options.env ?? process.env);
    this.paths = createPaths(this.root);
    this.store = new Store(this.root);
    this.env = options.env ?? process.env;
    this.vault = options.vault ?? createVault({ env: this.env, directory: this.root });
    this.clientOptions = options.clientOptions ?? {};
    this.authTtlMs = options.authTtlMs ?? 60000;
    this.now = options.now ?? (() => Date.now());
    this.authCache = null;
    this._cookieInfoCache = undefined;
    this._client = null;
    this._clientCookie = null;
    this._lockDepth = 0;
  }

  _invalidateAuth() {
    this.authCache = null;
    this._cookieInfoCache = undefined;
    this._client = null;
    this._clientCookie = null;
  }

  _cookieInfo(readFresh = false) {
    if (this._cookieInfoCache !== undefined && !readFresh) {
      return this._cookieInfoCache;
    }
    try {
      if (this.env.PTA_COOKIE) {
        const cookie = normalizeCookieInput(this.env.PTA_COOKIE);
        this._cookieInfoCache = { cookie, source: "env", error: null };
      } else {
        const saved = this.vault.read();
        this._cookieInfoCache = {
          cookie: saved?.cookie ? normalizeCookieInput(saved.cookie) : "",
          source: saved?.cookie ? this.vault.kind : "none",
          error: null,
        };
      }
    } catch (error) {
      this._cookieInfoCache = {
        cookie: "",
        source: "vault-error",
        error: toErrorJSON(error),
      };
    }
    return this._cookieInfoCache;
  }

  _clientFor(cookie) {
    if (this._client && this._clientCookie === cookie) return this._client;
    this._client = new PtaClient({ ...this.clientOptions, cookie });
    this._clientCookie = cookie;
    return this._client;
  }

  client() {
    const info = this._cookieInfo();
    if (!info.cookie) {
      const error = new OrganizerError(
        "AUTH_REQUIRED",
        info.error?.message || "尚未连接 PTA，请先登录",
      );
      if (info.error) error.details = info.error;
      throw error;
    }
    return this._clientFor(info.cookie);
  }

  _setConnectedAuth(user, source, cookie) {
    const value = {
      authenticated: true,
      state: "connected",
      user: user ?? null,
      source,
      checkedAt: nowIso(),
    };
    this.authCache = { at: this.now(), value };
    if (user) {
      this.store.saveSessionMeta({
        user,
        savedAt: this.store.loadSessionMeta()?.savedAt ?? nowIso(),
        lastCheckedAt: nowIso(),
      });
    }
    return value;
  }

  async authStatus(options = {}) {
    const refresh = Boolean(options.refresh);
    const now = this.now();
    if (!refresh && this.authCache && now - this.authCache.at < this.authTtlMs) {
      return this.authCache.value;
    }
    const info = this._cookieInfo(refresh);
    if (!info.cookie) {
      const value = {
        authenticated: false,
        state: info.error ? "vault_error" : "not_connected",
        user: null,
        source: info.source,
        ...(info.error ? { error: info.error } : {}),
      };
      this.authCache = { at: now, value };
      return value;
    }
    const client = this._clientFor(info.cookie);
    let user = null;
    let userAuthError = null;
    let verifyError = null;
    let verified = false;
    try {
      user = safeUser(await client.getCurrentUser());
    } catch (error) {
      userAuthError = error;
    }
    try {
      await client.validateCookie();
      verified = true;
    } catch (error) {
      verifyError = error;
    }
    if (verified) {
      return this._setConnectedAuth(user, info.source, info.cookie);
    }
    if (isAuthError(verifyError) || isAuthError(userAuthError)) {
      const value = {
        authenticated: false,
        state: "expired",
        user: null,
        source: info.source,
        error: { code: "AUTH_REQUIRED", message: "PTA 登录已失效，请重新登录" },
        checkedAt: nowIso(),
      };
      this.authCache = { at: now, value };
      return value;
    }
    const sourceError = verifyError ?? userAuthError;
    const value = {
      authenticated: false,
      state: "unreachable",
      user: null,
      source: info.source,
      error: toErrorJSON(sourceError ?? new Error("无法验证 PTA 登录状态")),
      checkedAt: nowIso(),
    };
    this.authCache = { at: now, value };
    return value;
  }

  async loginWithCookie(cookieInput) {
    if (this.env.PTA_COOKIE) {
      throw new OrganizerError(
        "ENV_COOKIE_ACTIVE",
        "当前登录态由 PTA_COOKIE 环境变量提供，请移除该环境变量后再保存 Cookie",
      );
    }
    const cookie = normalizeCookieInput(cookieInput);
    const client = this._clientFor(cookie);
    try {
      await client.validateCookie();
    } catch (error) {
      if (isAuthError(error)) {
        throw new OrganizerError("INVALID_COOKIE", "Cookie 无效或已过期，请重新复制后重试");
      }
      throw error;
    }
    let user = null;
    try {
      user = safeUser(await client.getCurrentUser());
    } catch {
      // Some legacy sessions authenticate API calls without a passport profile.
    }
    const savedAt = nowIso();
    this.vault.write({ cookie, savedAt });
    this.store.saveSessionMeta({ user, savedAt, lastCheckedAt: savedAt });
    this.authCache = null;
    this._cookieInfoCache = undefined;
    this._client = client;
    this._clientCookie = cookie;
    return this._setConnectedAuth(user, this.vault.kind, cookie);
  }

  async loginWithBrowser(options = {}) {
    if (this.env.PTA_COOKIE) {
      throw new OrganizerError(
        "ENV_COOKIE_ACTIVE",
        "当前登录态由 PTA_COOKIE 环境变量提供，请移除该环境变量后再使用浏览器登录",
      );
    }
    const cookie = await loginViaBrowser({
      ...options,
      validateCookie: async (candidate) => {
        try {
          return await this._clientFor(candidate).validateCookie();
        } catch (error) {
          if (isAuthError(error)) return false;
          throw error;
        }
      },
    });
    let user = null;
    try {
      user = safeUser(await this._clientFor(cookie).getCurrentUser());
    } catch {
      // Valid PTA API session is enough; the profile is optional.
    }
    const savedAt = nowIso();
    this.vault.write({ cookie, savedAt });
    this.store.saveSessionMeta({ user, savedAt, lastCheckedAt: savedAt });
    this._cookieInfoCache = undefined;
    this._client = this._clientFor(cookie);
    this._clientCookie = cookie;
    const value = this._setConnectedAuth(user, this.vault.kind, cookie);
    return value;
  }

  async logout() {
    if (this.env.PTA_COOKIE) {
      throw new OrganizerError(
        "ENV_COOKIE_ACTIVE",
        "当前登录态由 PTA_COOKIE 环境变量提供，请移除该环境变量后重启服务",
      );
    }
    this.vault.clear();
    this.store.clearSessionMeta();
    this._invalidateAuth();
    return { authenticated: false, state: "not_connected", user: null, source: "none" };
  }

  // ---------------------------------------------------------------------
  // Catalog and sync
  // ---------------------------------------------------------------------

  async syncCatalog(options = {}) {
    const client = this.client();
    const raw = await client.listAllProblemSets({
      onPage: options.onPage,
    });
    const catalog = {
      version: 1,
      source: "https://pintia.cn/problem-sets/all",
      fetchedAt: nowIso(),
      total: raw.total,
      problemSets: raw.problemSets.map((item) => pickSetMeta(item)),
      examIdByProblemSetId: raw.examIdByProblemSetId ?? {},
    };
    this.store.saveCatalog(catalog);
    return {
      total: catalog.problemSets.length,
      fetchedAt: catalog.fetchedAt,
    };
  }

  _catalogSet(setId, catalog = this.store.loadCatalog()) {
    return (catalog?.problemSets ?? []).find((item) => String(item.id) === String(setId)) ?? null;
  }

  _rememberExamId(setId, examId, catalog = this.store.loadCatalog()) {
    if (!examId) return;
    if (catalog) {
      catalog.examIdByProblemSetId = catalog.examIdByProblemSetId ?? {};
      if (String(catalog.examIdByProblemSetId[setId] ?? "") !== String(examId)) {
        catalog.examIdByProblemSetId[setId] = String(examId);
        this.store.saveCatalog(catalog);
      }
    } else {
      const state = this.store.loadState();
      state.examIdByProblemSetId = state.examIdByProblemSetId ?? {};
      state.examIdByProblemSetId[setId] = String(examId);
      this.store.saveState(state);
    }
  }

  _examIdFromState(setId) {
    const state = this.store.loadState();
    return state.examIdByProblemSetId?.[setId] ?? null;
  }

  async _readExamSession(setId) {
    const client = this.client();
    let session = null;
    let sessionError = null;
    try {
      session = await client.getExamSession(setId);
    } catch (error) {
      if (isAuthError(error)) throw error;
      sessionError = error;
    }
    const examId =
      session?.exam?.id ??
      session?.examId ??
      session?.exam?.examId ??
      session?.examSession?.id ??
      null;
    if (examId) this._rememberExamId(setId, examId);
    return { session, sessionError, examId: examId ? String(examId) : null };
  }

  _answerFetchDiagnostics(diagnostics, stage, type, error) {
    diagnostics.push({
      stage,
      type,
      code: error?.code ?? "ANSWER_FETCH_FAILED",
      message: String(error?.message ?? error).slice(0, 300),
    });
  }

  async _fetchAnswersForProblems(client, setId, examId, problemsByType, diagnostics, onProgress) {
    const records = new Map();
    const types = Object.keys(problemsByType);
    let completedTypes = 0;
    for (const type of types) {
      const problems = problemsByType[type] ?? [];
      if (!problems.length) continue;
      onProgress?.({
        stage: "answers",
        type,
        done: completedTypes,
        total: types.length,
        message: `读取 ${typeLabel(type)} 的答案`,
      });

      let standardMap = {};
      try {
        const data = await client.getStandardAnswers(setId, type);
        standardMap = getStandardAnswerMap(data);
      } catch (error) {
        if (isAuthError(error)) throw error;
        this._answerFetchDiagnostics(diagnostics, "standard-answers", type, error);
      }

      let lastMap = new Map();
      if (examId) {
        try {
          const data = await client.getLastSubmissions(examId, setId, { problemType: type });
          lastMap = getLastSubmissionMap(data);
        } catch (error) {
          if (isAuthError(error)) throw error;
          // Some PTA problem-set types don't support batch last-submissions.
          // The per-problem fallback below will still try.
          this._answerFetchDiagnostics(diagnostics, "last-submissions-by-type", type, error);
        }
        if (!KNOWN_BATCH_SUBMISSION_TYPES.has(type)) {
          let perProblemError = null;
          for (const problem of problems) {
            if (lastMap.has(String(problem.id))) continue;
            try {
              const data = await client.getLastSubmissions(examId, setId, {
                problemSetProblemId: problem.id,
              });
              const local = getLastSubmissionMap(data);
              if (local.has(String(problem.id))) {
                lastMap.set(String(problem.id), local.get(String(problem.id)));
              } else {
                for (const [pid, record] of local) {
                  if (!lastMap.has(pid)) lastMap.set(pid, record);
                }
              }
            } catch (error) {
              if (isAuthError(error)) throw error;
              perProblemError ??= error;
            }
          }
          if (perProblemError) {
            this._answerFetchDiagnostics(
              diagnostics,
              "last-submissions-by-problem",
              type,
              perProblemError,
            );
          }
        }
      }

      for (const problem of problems) {
        const pid = String(problem.id);
        records.set(
          `${type}\u0000${pid}`,
          {
            standardDetail: standardMap?.[pid] ?? standardMap?.[problem.id] ?? null,
            lastRecord: lastMap.get(pid) ?? null,
          },
        );
      }
      completedTypes++;
    }
    onProgress?.({
      stage: "answers",
      done: completedTypes,
      total: types.length,
      message: "答案合并完成",
    });
    return records;
  }

  _applyAnswers(problemsByType, records) {
    for (const [type, problems] of Object.entries(problemsByType)) {
      for (const problem of problems) {
        const record = records.get(`${type}\u0000${problem.id}`) ?? {};
        problem.answer = buildProblemAnswer(
          problem,
          record.standardDetail ?? null,
          record.lastRecord ?? null,
        );
      }
    }
  }

  async syncSet(setId, options = {}) {
    const withAnswers = options.withAnswers !== false;
    const onProgress = options.onProgress;
    const id = assertSetId(setId);
    const client = this.client();
    const catalog = this.store.loadCatalog();
    const previousCatalog = this._catalogSet(id, catalog);
    const diagnostics = [];
    const warnings = [];

    onProgress?.({ stage: "meta", setId: id, message: "读取题目集信息" });
    const { session, sessionError, examId: sessionExamId } = await this._readExamSession(id);
    const sessionProblemSet = session?.problemSet;
    const examId =
      sessionExamId ??
      (catalog?.examIdByProblemSetId?.[id] ? String(catalog.examIdByProblemSetId[id]) : null) ??
      this._examIdFromState(id);
    if (examId) this._rememberExamId(id, examId, catalog);

    const meta = pickSetMeta(
      {
        ...previousCatalog,
        ...(sessionProblemSet
          ? {
              name: sessionProblemSet.name,
              description: sessionProblemSet.description ?? "",
              type: sessionProblemSet.type,
              timeType: sessionProblemSet.timeType,
              organizationName: sessionProblemSet.organizationName,
              startAt: sessionProblemSet.startAt,
              endAt: sessionProblemSet.endAt,
              duration: sessionProblemSet.duration,
              status: session?.status ?? previousCatalog?.status,
            }
          : {}),
      },
      previousCatalog ?? {},
    );
    if (sessionProblemSet?.description) meta.description = sessionProblemSet.description;

    if (sessionError) {
      diagnostics.push({
        stage: "exam-session",
        code: sessionError.code ?? "EXAM_SESSION_FAILED",
        message: String(sessionError.message ?? sessionError).slice(0, 300),
      });
    }

    onProgress?.({ stage: "summaries", setId: id, message: "读取题型统计" });
    const rawSummaries = await client.getProblemSummaries(id);
    const summaries = buildSummaries(rawSummaries);
    const requiredTypes = sortTypes(Object.keys(summaries));
    const sessionOrder = sessionProblemSet?.problemSetConfig?.problemTypeOrder;
    const typeOrder = Array.isArray(sessionOrder) && sessionOrder.length
      ? sortTypes([...sessionOrder, ...requiredTypes])
      : requiredTypes;

    const problemsByType = {};
    for (let index = 0; index < requiredTypes.length; index++) {
      const type = requiredTypes[index];
      onProgress?.({
        stage: "problems",
        type,
        done: index,
        total: requiredTypes.length,
        message: `读取 ${typeLabel(type)}（${index + 1}/${requiredTypes.length}）`,
      });
      const data = await client.getExamProblems(id, type, examId);
      const rawProblems = Array.isArray(data.problemSetProblems)
        ? data.problemSetProblems
        : [];
      const labelMap = data.examLabelByProblemSetProblemId ?? {};
      const normalized = normalizeProblemList(rawProblems, {
        setId: id,
        type,
        labelMap,
      });
      problemsByType[type] = normalized;
      const expected = summaries[type]?.total ?? null;
      if (expected !== null && expected !== normalized.length) {
        warnings.push({
          code: "COUNT_MISMATCH",
          type,
          message: `${typeLabel(type)}应有 ${expected} 题，接口返回 ${normalized.length} 题`,
          expected,
          actual: normalized.length,
        });
      }
    }

    let answersFetchedAt = null;
    if (withAnswers) {
      if (!examId) {
        diagnostics.push({
          stage: "exam-id",
          code: "EXAM_ID_UNAVAILABLE",
          message: "没有可用的考试 ID，只能读取平台标准答案，无法读取我的提交",
        });
      }
      const records = await this._fetchAnswersForProblems(
        client,
        id,
        examId,
        problemsByType,
        diagnostics,
        onProgress,
      );
      this._applyAnswers(problemsByType, records);
      answersFetchedAt = nowIso();
    }

    const problems = typeOrder.flatMap((type) => problemsByType[type] ?? []);
    for (const type of requiredTypes) {
      if (!typeOrder.includes(type)) problems.push(...(problemsByType[type] ?? []));
    }
    const typeCounts = {};
    for (const type of typeOrder) typeCounts[type] = problemsByType[type]?.length ?? 0;

    const set = {
      schemaVersion: 1,
      ...meta,
      id,
      name: meta.name,
      examId: examId ?? null,
      fetchedAt: nowIso(),
      answersFetchedAt,
      summaries,
      typeOrder: typeOrder.filter((type) => typeCounts[type] > 0),
      typeCounts,
      answerStats: countAnswers(problems),
      warnings: summarizeWarnings(warnings),
      diagnostics: diagnostics.slice(0, 40),
      problems,
    };

    const exportPath = this.store.saveSet(set);
    onProgress?.({
      stage: "saved",
      setId: id,
      message: `已保存 ${set.name}（${problems.length} 题）`,
    });
    return {
      id,
      name: set.name,
      problemCount: problems.length,
      answerStats: set.answerStats,
      warnings: set.warnings,
      diagnostics: set.diagnostics,
      exportPath,
    };
  }

  async refreshAnswers(setId, options = {}) {
    const id = assertSetId(setId);
    const set = this.store.loadSet(id);
    if (!set) throw new OrganizerError("NOT_SYNCED", "这个题目集还没有同步，请先同步题目");
    const client = this.client();
    const examId = set.examId ?? this._examIdFromState(id) ?? null;
    const diagnostics = [];
    const problemsByType = {};
    for (const problem of set.problems ?? []) {
      (problemsByType[problem.type] ??= []).push(problem);
    }
    const records = await this._fetchAnswersForProblems(
      client,
      id,
      examId,
      problemsByType,
      diagnostics,
      options.onProgress,
    );
    this._applyAnswers(problemsByType, records);
    set.answerStats = countAnswers(set.problems ?? []);
    set.answersFetchedAt = nowIso();
    set.diagnostics = [...(set.diagnostics ?? []), ...diagnostics].slice(-60);
    this.store.saveSet(set);
    return { id, answerStats: set.answerStats, diagnostics };
  }

  // ---------------------------------------------------------------------
  // Read/query
  // ---------------------------------------------------------------------

  _mergeCatalogAndIndex() {
    const catalog = this.store.loadCatalog();
    const index = this.store.loadIndex();
    const byId = new Map();
    for (const set of catalog?.problemSets ?? []) {
      byId.set(String(set.id), { ...pickSetMeta(set), local: null });
    }
    for (const [id, entry] of Object.entries(index.sets ?? {})) {
      if (byId.has(id)) byId.get(id).local = entry;
      else {
        byId.set(id, {
          id,
          name: entry.name ?? `题目集 ${id}`,
          type: "EXERCISE",
          timeType: "",
          phase: "unknown",
          metadataMissing: true,
          local: entry,
        });
      }
    }
    return { catalog, index, byId };
  }

  listSets(options = {}) {
    const q = normalizeSearch(options.query);
    const filter = options.filter ?? "all";
    const limit = Math.min(200, Math.max(1, Number(options.limit ?? 100)));
    const offset = Math.max(0, Number(options.offset ?? 0));
    const { byId } = this._mergeCatalogAndIndex();
    let rows = [...byId.values()].map((row) => ({
      ...pickSetMeta(row),
      phase: phaseOf(row),
      synced: Boolean(row.local),
      local: row.local
        ? {
            syncedAt: row.local.syncedAt,
            problemCount: row.local.problemCount,
            typeCounts: row.local.typeCounts,
            answerStats: row.local.answerStats,
            warningCount: row.local.warningCount ?? 0,
          }
        : null,
    }));
    if (q) {
      rows = rows.filter((row) =>
        `${row.name}\n${row.organizationName ?? ""}\n${row.id}`
          .toLowerCase()
          .includes(q),
      );
    }
    if (filter === "synced") rows = rows.filter((row) => row.synced);
    else if (filter === "unsynced") rows = rows.filter((row) => !row.synced);
    else if (filter === "active") {
      rows = rows.filter((row) => ["active", "always"].includes(row.phase));
    } else if (filter === "ended") rows = rows.filter((row) => row.phase === "ended");
    const sort = options.sort;
    if (sort === "name") rows.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    else if (sort === "synced") {
      rows.sort((a, b) =>
        String(b.local?.syncedAt ?? "").localeCompare(String(a.local?.syncedAt ?? "")),
      );
    } else if (sort !== "catalog") {
      rows.sort((a, b) => String(b.endAt ?? "").localeCompare(String(a.endAt ?? "")));
    }
    return {
      total: rows.length,
      offset,
      limit,
      sets: rows.slice(offset, offset + limit),
      catalogFetchedAt: this.store.loadCatalog()?.fetchedAt ?? null,
    };
  }

  _setMetaFromStored(set) {
    return {
      id: set.id,
      name: set.name,
      description: set.description ?? "",
      organizationName: set.organizationName ?? "",
      ownerNickname: set.ownerNickname ?? "",
      type: set.type ?? "EXERCISE",
      timeType: set.timeType ?? "",
      status: set.status ?? "",
      startAt: set.startAt ?? null,
      endAt: set.endAt ?? null,
      duration: set.duration ?? null,
      phase: phaseOf(set),
      examId: set.examId ?? null,
      fetchedAt: set.fetchedAt ?? null,
      answersFetchedAt: set.answersFetchedAt ?? null,
      problemCount: set.problemCount ?? set.problems?.length ?? 0,
      typeCounts: set.typeCounts ?? {},
      typeOrder: set.typeOrder ?? sortTypes(Object.keys(set.typeCounts ?? {})),
      summaries: set.summaries ?? {},
      answerStats: set.answerStats ?? countAnswers(set.problems ?? []),
      warnings: set.warnings ?? [],
      diagnostics: set.diagnostics ?? [],
    };
  }

  getSetIndex(setId) {
    const id = assertSetId(setId);
    const set = this.store.loadSet(id);
    if (!set) {
      const meta = this._catalogSet(id);
      if (meta) {
        return {
          set: { ...pickSetMeta(meta), phase: phaseOf(meta), synced: false },
          synced: false,
          types: [],
          problems: [],
          pageSize: 0,
        };
      }
      throw new OrganizerError("SET_NOT_FOUND", "找不到这个题目集，请刷新目录");
    }
    const types = (set.typeOrder ?? sortTypes(Object.keys(set.typeCounts ?? {}))).map((type) => {
      const list = (set.problems ?? []).filter((problem) => problem.type === type);
      const stats = countAnswers(list);
      return {
        type,
        typeLabel: typeLabel(type),
        family: typeInfo(type).family,
        total: list.length,
        totalScore: list.reduce((sum, problem) => sum + Number(problem.score ?? 0), 0),
        answerStats: stats,
      };
    });
    return {
      set: { ...this._setMetaFromStored(set), synced: true },
      synced: true,
      types,
      problems: (set.problems ?? []).map((problem) => ({
        setId: set.id,
        setName: set.name,
        ...compactProblem(problem),
      })),
      pageSize: set.problems?.length ?? 0,
    };
  }

  getProblem(setId, problemId) {
    const id = assertSetId(setId);
    const set = this.store.loadSet(id);
    if (!set) throw new OrganizerError("NOT_SYNCED", "这个题目集还没有同步");
    const problem = (set.problems ?? []).find(
      (item) => String(item.id) === String(problemId),
    );
    if (!problem) throw new OrganizerError("PROBLEM_NOT_FOUND", "找不到这道题");
    return {
      set: {
        id: set.id,
        name: set.name,
        organizationName: set.organizationName ?? "",
      },
      problem,
    };
  }

  _collectProblemRows(options = {}) {
    const { setId = null, type = null, query = "", answerStatus = "any" } = options;
    const q = normalizeSearch(query);
    const { index } = this._mergeCatalogAndIndex();
    const ids = setId ? [assertSetId(setId)] : Object.keys(index.sets ?? {});
    const matches = [];
    const inserted = new Set();
    for (const id of ids) {
      const set = this.store.loadSet(id);
      if (!set) continue;
      for (const problem of set.problems ?? []) {
        if (type && problem.type !== type) continue;
        const status = problem.answer?.status ?? "none";
        if (answerStatus === "answered" && status === "none") continue;
        if (
          ["standard", "accepted", "submitted", "none"].includes(answerStatus) &&
          status !== answerStatus
        ) {
          continue;
        }
        if (answerStatus === "correct" && !(status === "standard" || problem.answer?.submission?.isCorrect === true)) continue;
        if (q && !problemHaystack(problem).includes(q)) continue;
        const key = `${id}:${problem.id}`;
        if (inserted.has(key)) continue;
        inserted.add(key);
        matches.push({ setId: id, setName: set.name, problem });
      }
    }
    const order = (row) => typeInfo(row.problem.type).order;
    matches.sort((a, b) => {
      if (type) return String(a.problem.label).localeCompare(String(b.problem.label), "zh-CN", { numeric: true });
      return (
        order(a) - order(b) ||
        a.setName.localeCompare(b.setName, "zh-CN") ||
        String(a.problem.label).localeCompare(String(b.problem.label), "zh-CN", { numeric: true })
      );
    });
    return matches;
  }

  listProblems(options = {}) {
    const limit = Math.min(100, Math.max(1, Number(options.limit ?? 20)));
    const offset = Math.max(0, Number(options.offset ?? 0));
    const matches = this._collectProblemRows(options);
    const items = matches.slice(offset, offset + limit).map(({ setId, setName, problem }) => ({
      setId,
      setName,
      id: problem.id,
      label: problem.label,
      title: problem.title,
      type: problem.type,
      typeLabel: problem.typeLabel ?? typeLabel(problem.type),
      typeFamily: problem.typeFamily ?? typeInfo(problem.type).family,
      score: problem.score ?? 0,
      author: problem.author ?? "",
      ...answerRowSummary(problem),
      ...(options.query ? { snippet: snippetFor(problem, options.query) } : {}),
    }));
    return { total: matches.length, offset, limit, items };
  }

  searchProblems(options = {}) {
    return this.listProblems({ ...options, query: options.query ?? "" });
  }

  getTypes() {
    const { index } = this._mergeCatalogAndIndex();
    const agg = new Map();
    for (const entry of Object.values(index.sets ?? {})) {
      for (const [type, count] of Object.entries(entry.typeCounts ?? {})) {
        const row =
          agg.get(type) ??
          {
            type,
            typeLabel: typeLabel(type),
            family: typeInfo(type).family,
            total: 0,
            standard: 0,
            accepted: 0,
            submitted: 0,
            none: 0,
            answered: 0,
            setCount: 0,
          };
        row.total += Number(count ?? 0);
        row.setCount++;
        const stat = entry.answerByType?.[type];
        if (stat) {
          row.standard += stat.standard ?? 0;
          row.accepted += stat.accepted ?? 0;
          row.submitted += stat.submitted ?? 0;
          row.none += stat.none ?? 0;
          row.answered = row.standard + row.accepted + row.submitted;
        } else {
          row.none += Number(count ?? 0);
        }
        agg.set(type, row);
      }
    }
    return [...agg.values()].sort((a, b) => typeInfo(a.type).order - typeInfo(b.type).order);
  }

  async getOverview() {
    const auth = await this.authStatus();
    const { catalog, index } = this._mergeCatalogAndIndex();
    const sets = Object.values(index.sets ?? {});
    const answerStats = { standard: 0, accepted: 0, submitted: 0, none: 0, answered: 0, total: 0 };
    let problems = 0;
    for (const entry of sets) {
      problems += Number(entry.problemCount ?? 0);
      const stat = entry.answerStats ?? {};
      for (const key of ["standard", "accepted", "submitted", "none"]) {
        answerStats[key] += Number(stat[key] ?? 0);
      }
    }
    answerStats.total = problems;
    answerStats.answered = answerStats.standard + answerStats.accepted + answerStats.submitted;
    const ids = new Set([
      ...(catalog?.problemSets ?? []).map((set) => String(set.id)),
      ...Object.keys(index.sets ?? {}),
    ]);
    const recent = sets
      .slice()
      .sort((a, b) => String(b.syncedAt ?? "").localeCompare(String(a.syncedAt ?? "")))
      .slice(0, 5)
      .map((entry) => ({
        id: entry.id,
        name: entry.name ?? `题目集 ${entry.id}`,
        syncedAt: entry.syncedAt,
        problemCount: entry.problemCount ?? 0,
        answerStats: entry.answerStats,
      }));
    const session = this.store.loadSessionMeta();
    return {
      app: {
        name: APP_LABEL,
        version: APP_VERSION,
        dataDir: this.root,
        platform: process.platform,
        node: process.version,
        appDir: APP_DIR,
        nodePath: process.execPath,
        customHome: Boolean(this.env.PTA_ORGANIZER_HOME),
      },
      auth,
      user: auth.user ?? session?.user ?? null,
      counts: {
        sets: ids.size,
        syncedSets: sets.length,
        unsyncedSets: Math.max(0, ids.size - sets.length),
        problems,
        answerStats,
        types: this.getTypes().filter((type) => type.total > 0).length,
      },
      types: this.getTypes(),
      recentSets: recent,
      lastListSyncAt: catalog?.fetchedAt ?? null,
      hasCatalog: Boolean(catalog),
      session: session
        ? { user: session.user ?? null, savedAt: session.savedAt ?? null }
        : null,
      vault: { kind: this.vault.kind },
    };
  }

  exportSet(setId, options = {}) {
    const set = this.store.loadSet(assertSetId(setId));
    if (!set) throw new OrganizerError("NOT_SYNCED", "这个题目集还没有同步");
    const format = options.format === "json" ? "json" : "md";
    const onlyType = options.type ? String(options.type) : null;
    if (onlyType && !(set.problems ?? []).some((problem) => problem.type === onlyType)) {
      throw new OrganizerError("TYPE_NOT_FOUND", "这个题目集里没有该题型");
    }
    if (format === "json") {
      // loadSet returns a fresh copy. Keep metadata consistent with the exported subset.
      if (onlyType) {
        set.problems = set.problems.filter((problem) => problem.type === onlyType);
        set.typeOrder = [onlyType];
        set.typeCounts = { [onlyType]: set.problems.length };
        set.summaries = set.summaries?.[onlyType] ? { [onlyType]: set.summaries[onlyType] } : {};
        set.answerStats = countAnswers(set.problems);
        const relevant = (item) => !item.type || item.type === onlyType;
        set.warnings = (set.warnings ?? []).filter(relevant);
        set.diagnostics = (set.diagnostics ?? []).filter(relevant);
      }
      return {
        format,
        filename: `${set.id}-${onlyType ?? "all"}.json`,
        content: JSON.stringify(set, null, 2) + "\n",
        type: "application/json; charset=utf-8",
      };
    }
    const content = renderSetMarkdown(set, { onlyType });
    const fullName = exportFilename(set);
    return {
      format,
      filename: onlyType
        ? fullName.replace(`${set.id}-`, `${set.id}-${onlyType}-`)
        : fullName,
      content,
      type: "text/markdown; charset=utf-8",
    };
  }

  async getSettings() {
    const auth = await this.authStatus();
    return {
      auth,
      dataDir: this.root,
      paths: {
        sets: this.paths.setsDir,
        exports: this.paths.exportsDir,
        catalog: this.paths.catalog,
        readme: this.paths.readme,
      },
      vault: { kind: this.vault.kind },
      server: {
        version: APP_VERSION,
        node: process.version,
        platform: process.platform,
        appDir: APP_DIR,
        nodePath: process.execPath,
      },
      envCookieActive: Boolean(this.env.PTA_COOKIE),
    };
  }
}

export { compactProblem, pickSetMeta, snippetFor, normalizeSearch };
