import { OrganizerError } from "./errors.mjs";
import { sleep as defaultSleep } from "./io.mjs";

export const PTA_ORIGIN = "https://pintia.cn";
export const PASSPORT_ORIGIN = "https://passport.pintia.cn";
const AUTH_CODES = new Set(["USER_NOT_LOGGED_IN", "USER_NOT_FOUND"]);
const COOKIE_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

export class PtaApiError extends Error {
  constructor(code, message, options = {}) {
    super(message);
    this.name = "PtaApiError";
    this.code = code;
    this.status = options.status ?? null;
    this.upstreamCode = options.upstreamCode ?? null;
    this.retryable = options.retryable ?? false;
    if (options.details !== undefined) this.details = options.details;
  }
}

/** Normalize a Cookie header pasted from DevTools into safe `name=value; ...` form. */
export function normalizeCookieInput(input) {
  if (typeof input !== "string") {
    throw new OrganizerError("INVALID_COOKIE", "Cookie 必须是文本");
  }
  let text = input.trim().replace(/^cookie\s*:\s*/i, "");
  if (!text) throw new OrganizerError("INVALID_COOKIE", "Cookie 为空");
  if (text.length > 100000) throw new OrganizerError("INVALID_COOKIE", "Cookie 过长");
  const pairs = new Map();
  for (const part of text.split(/;\s*/)) {
    if (!part) continue;
    const pos = part.indexOf("=");
    if (pos <= 0) continue;
    const name = part.slice(0, pos).trim();
    const value = part.slice(pos + 1).trim();
    if (!COOKIE_NAME.test(name)) continue;
    if (/[\r\n\u0000]/.test(value)) {
      throw new OrganizerError("INVALID_COOKIE", "Cookie 含有非法换行符");
    }
    pairs.set(name, value);
  }
  if (pairs.size === 0) throw new OrganizerError("INVALID_COOKIE", "未识别到有效的 Cookie 名称");
  return [...pairs.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
}

export function cookieHeaderFromPlaywrightCookies(cookies) {
  const relevant = cookies
    .filter((cookie) => {
      const domain = String(cookie.domain || "").replace(/^\./, "");
      return domain === "pintia.cn" || domain.endsWith(".pintia.cn");
    })
    .sort((a, b) => String(b.domain).length - String(a.domain).length);
  const map = new Map();
  for (const cookie of relevant) {
    if (!map.has(cookie.name)) map.set(cookie.name, cookie.value);
  }
  return [...map.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
}

function withQuery(url, query) {
  if (!query) return url;
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) url.searchParams.append(key, String(item));
    } else {
      url.searchParams.set(key, String(value));
    }
  }
  return url;
}

export class PtaClient {
  constructor(options = {}) {
    this.cookie = options.cookie ? normalizeCookieInput(options.cookie) : "";
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.baseUrl = options.baseUrl ?? PTA_ORIGIN;
    this.passportUrl = options.passportUrl ?? PASSPORT_ORIGIN;
    this.minIntervalMs = options.minIntervalMs ?? 300;
    this.sleep = options.sleep ?? defaultSleep;
    this.now = options.now ?? Date.now;
    this.retries = options.retries ?? 2;
    this.timeoutMs = options.timeoutMs ?? 30000;
    this._nextAt = 0;
    this._cache = new Map();
  }

  setCookie(cookie) {
    this.cookie = cookie ? normalizeCookieInput(cookie) : "";
    this._cache.clear();
    return this;
  }

  async _throttle() {
    const wait = this._nextAt - this.now();
    if (wait > 0) await this.sleep(wait);
    this._nextAt = this.now() + this.minIntervalMs;
  }

  async _request(pathname, options = {}) {
    const {
      method = "GET",
      query,
      body,
      signal,
      timeoutMs = this.timeoutMs,
      retries = this.retries,
      base = pathname.startsWith("http") ? undefined : this.baseUrl,
    } = options;
    const url = pathname.startsWith("http")
      ? new URL(pathname)
      : new URL(pathname, base);
    withQuery(url, query);
    const headers = {
      Accept: "application/json, text/plain, */*",
      "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.6",
      Referer: `${this.baseUrl}/`,
      Origin: this.baseUrl,
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
    };
    if (this.cookie) headers.Cookie = this.cookie;
    if (body !== undefined) headers["Content-Type"] = "application/json;charset=UTF-8";

    let lastError;
    for (let attempt = 0; attempt <= retries; attempt++) {
      await this._throttle();
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const combinedSignal = signal
        ? AbortSignal.any([signal, timeoutSignal])
        : timeoutSignal;
      let response;
      let text;
      try {
        response = await this.fetchImpl(url, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: combinedSignal,
          redirect: "follow",
        });
        text = await response.text();
      } catch (error) {
        if (signal?.aborted) {
          throw new OrganizerError("CANCELLED", "请求已取消");
        }
        lastError = new PtaApiError(
          "NETWORK_ERROR",
          error?.name === "TimeoutError"
            ? "PTA 响应超时"
            : "无法连接 PTA，请检查网络后重试",
          { retryable: true },
        );
        if (attempt < retries) {
          await this.sleep(600 * 2 ** attempt);
          continue;
        }
        throw lastError;
      }

      let data;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }

      if (response.ok) {
        if (data === null || typeof data !== "object") {
          throw new PtaApiError("NON_JSON_RESPONSE", "PTA 返回了无法解析的内容", {
            status: response.status,
          });
        }
        if (data.error) throw this._errorFromPayload(data.error, response.status);
        return data;
      }

      const apiError = data?.error;
      const retryable = response.status === 429 || response.status >= 500;
      lastError = apiError
        ? this._errorFromPayload(apiError, response.status, retryable)
        : new PtaApiError(
            response.status === 401 ? "AUTH_REQUIRED" : `HTTP_${response.status}`,
            response.status === 401
              ? "PTA 登录已失效，请重新登录"
              : `PTA 请求失败（HTTP ${response.status}）`,
            { status: response.status, retryable },
          );

      if (retryable && attempt < retries) {
        const retryAfter = Number(response.headers.get("retry-after"));
        const delay = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 30000)
          : 600 * 2 ** attempt;
        await this.sleep(delay);
        continue;
      }
      throw lastError;
    }
    throw lastError ?? new PtaApiError("NETWORK_ERROR", "PTA 请求失败");
  }

  _errorFromPayload(apiError, status, retryable = false) {
    const upstreamCode = apiError?.code || null;
    const rawMessage = apiError?.message || "";
    if (AUTH_CODES.has(upstreamCode) || status === 401) {
      return new PtaApiError("AUTH_REQUIRED", "PTA 登录已失效或尚未登录，请重新登录", {
        status,
        upstreamCode,
      });
    }
    return new PtaApiError(upstreamCode || `HTTP_${status}`, rawMessage || "PTA 请求失败", {
      status,
      upstreamCode,
      retryable,
    });
  }

  async getCurrentUser() {
    const data = await this._request(`${this.passportUrl}/api/u/current`, {
      retries: 0,
      timeoutMs: 12000,
    });
    return data?.user ?? null;
  }

  async listProblemSets(options = {}) {
    const {
      page = 0,
      limit = 30,
      orderBy = "END_AT",
      asc = false,
      filter = "{}",
    } = options;
    return this._request("/api/problem-sets", {
      query: { filter, page, limit, order_by: orderBy, asc },
    });
  }

  /** Fetch every page of `problem-sets/all`. Returns raw page objects plus a merged view. */
  async listAllProblemSets({ onPage, limit = 30, maxPages = 600 } = {}) {
    const all = [];
    const seen = new Set();
    const examIdByProblemSetId = {};
    let total = null;
    for (let page = 0; page < maxPages; page++) {
      const data = await this.listProblemSets({ page, limit });
      const pageSets = Array.isArray(data.problemSets) ? data.problemSets : [];
      if (data.total !== undefined && data.total !== null) {
        const parsed = Number(data.total);
        if (Number.isFinite(parsed)) total = parsed;
      }
      if (data.examIdByProblemSetId && typeof data.examIdByProblemSetId === "object") {
        Object.assign(examIdByProblemSetId, data.examIdByProblemSetId);
      }
      let added = 0;
      for (const set of pageSets) {
        if (!set || set.id === undefined || set.id === null) continue;
        const id = String(set.id);
        if (seen.has(id)) continue;
        seen.add(id);
        all.push(set);
        added++;
      }
      onPage?.({ page, count: pageSets.length, total, collected: all.length });
      if (pageSets.length === 0) break;
      if (total !== null && all.length >= total) break;
      if (total === null && pageSets.length < limit) break;
      if (page === maxPages - 1) {
        throw new OrganizerError("CATALOG_INCOMPLETE", "题目集目录页数异常，已停止刷新");
      }
    }
    if (total !== null && all.length < total) {
      throw new OrganizerError(
        "CATALOG_INCOMPLETE",
        `题目集目录未拉全（应有 ${total} 个，实际 ${all.length} 个）`,
        { expected: total, received: all.length },
      );
    }
    return { problemSets: all, total: total ?? all.length, examIdByProblemSetId };
  }

  async getExamSession(setId) {
    return this._request(`/api/problem-sets/${encodeURIComponent(setId)}/exams`);
  }

  async getProblemSummaries(setId) {
    const data = await this._request(
      `/api/problem-sets/${encodeURIComponent(setId)}/problem-summaries`,
    );
    return data?.summaries && typeof data.summaries === "object" ? data.summaries : {};
  }

  // PTA's API actually expects snake_case query keys. Passing camelCase (or
  // omitting exam_id) returns a valid-looking 200 with an empty list, so this
  // is intentionally explicit and covered by the offline mock.
  async getExamProblems(setId, problemType, examId) {
    return this._request(
      `/api/problem-sets/${encodeURIComponent(setId)}/exam-problems`,
      { query: { exam_id: examId, problem_type: problemType } },
    );
  }

  async getStandardAnswers(setId, problemType) {
    return this._request(
      `/api/problem-sets/${encodeURIComponent(setId)}/standard-answers`,
      { query: { problem_type: problemType } },
    );
  }

  async getLastSubmissions(examId, setId, options = {}) {
    const { problemType, problemSetProblemId } = options;
    return this._request(
      `/api/exams/${encodeURIComponent(examId)}/problem-sets/${encodeURIComponent(setId)}/last-submissions`,
      {
        query: {
          problem_type: problemType,
          problem_set_problem_id: problemSetProblemId,
        },
        retries: 1,
      },
    );
  }

  /** Validate a cookie against a cheap authenticated endpoint. */
  async validateCookie() {
    const data = await this.listProblemSets({ page: 0, limit: 1 });
    return Array.isArray(data.problemSets);
  }
}
