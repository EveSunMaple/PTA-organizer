import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { APP_VERSION, APP_LABEL } from "./config.mjs";
import { OrganizerError, toErrorJSON } from "./errors.mjs";
import { JobManager } from "./job-manager.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const WEB_DIR = path.join(HERE, "..", "web");
const MAX_BODY = 1024 * 1024;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const STATUS_BY_CODE = new Map([
  ["INVALID_SET_ID", 400],
  ["INVALID_ARGUMENT", 400],
  ["INVALID_COOKIE", 400],
  ["TYPE_NOT_FOUND", 400],
  ["AUTH_REQUIRED", 401],
  ["NOT_SYNCED", 404],
  ["SET_NOT_FOUND", 404],
  ["PROBLEM_NOT_FOUND", 404],
  ["SYNC_BUSY", 409],
  ["ENV_COOKIE_ACTIVE", 409],
  ["LOGIN_TIMEOUT", 408],
  ["BROWSER_CLOSED", 409],
  ["CANCELLED", 499],
  ["BROWSER_UNAVAILABLE", 500],
  ["KEYCHAIN_ERROR", 500],
  ["DPAPI_ERROR", 500],
  ["VAULT_CORRUPT", 500],
  ["DATA_CORRUPT", 500],
  ["NETWORK_ERROR", 502],
]);

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(body),
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function sendError(res, error) {
  const info = toErrorJSON(error);
  let status = 500;
  if (error?.code && STATUS_BY_CODE.has(error.code)) {
    status = STATUS_BY_CODE.get(error.code);
  } else if (error?.code === "EEXIST") {
    status = 409;
  }
  sendJson(res, status, { error: info });
}

async function readBody(req) {
  const type = String(req.headers["content-type"] ?? "");
  if (req.method === "POST" && type && !type.includes("application/json")) {
    throw new OrganizerError("INVALID_ARGUMENT", "请求必须使用 application/json");
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new OrganizerError("INVALID_ARGUMENT", "请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        resolve(value && typeof value === "object" ? value : {});
      } catch {
        reject(new OrganizerError("INVALID_ARGUMENT", "请求 JSON 无法解析"));
      }
    });
    req.on("error", reject);
  });
}

function parseInteger(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : fallback;
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new OrganizerError("INVALID_ARGUMENT", "URL 编码无效");
  }
}

function contentDisposition(filename) {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

function serveStatic(res, pathname, webDir) {
  let rel = pathname === "/" ? "/index.html" : pathname;
  if (rel.includes("\0")) return false;
  const absolute = path.resolve(webDir, "." + safeDecode(rel));
  const root = path.resolve(webDir);
  if (absolute !== root && !absolute.startsWith(root + path.sep)) return false;
  let stat;
  try {
    stat = fs.statSync(absolute);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;
  const ext = path.extname(absolute).toLowerCase();
  const headers = {
    "Content-Type": MIME[ext] ?? "application/octet-stream",
    "Content-Length": stat.size,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": ext === ".html" ? "no-cache" : "no-cache",
  };
  if (ext === ".html") {
    headers["Content-Security-Policy"] =
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https: blob:; connect-src 'self'; font-src 'self' data:; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
    headers["Referrer-Policy"] = "no-referrer";
    headers["X-Frame-Options"] = "DENY";
  }
  res.writeHead(200, headers);
  fs.createReadStream(absolute).pipe(res);
  return true;
}

function isMutating(method) {
  return !["GET", "HEAD", "OPTIONS"].includes(method);
}

function sameOriginOrNone(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    // A browser same-origin POST carries Origin equal to Host (including
    // LAN access via --host 0.0.0.0). Cross-site pages cannot forge it.
    const u = new URL(origin);
    return u.host === String(req.headers.host ?? "");
  } catch {
    return false;
  }
}

export function createRequestHandler({ service, jobs, webDir = WEB_DIR, demo = false }) {
  return async function handler(req, res) {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const pathname = url.pathname;
      const method = req.method ?? "GET";

      if (!pathname.startsWith("/api/")) {
        if (method !== "GET" && method !== "HEAD") {
          sendJson(res, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "不支持的请求方法" } });
          return;
        }
        if (!serveStatic(res, pathname, webDir)) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Not found");
        }
        return;
      }

      if (isMutating(method) && !sameOriginOrNone(req)) {
        sendJson(res, 403, { error: { code: "BAD_ORIGIN", message: "拒绝跨站请求" } });
        return;
      }

      const parts = pathname.split("/").filter(Boolean).map(safeDecode);
      if (demo && parts[1] === "auth" && isMutating(method)) {
        sendJson(res, 403, { error: { code: "DEMO_MODE", message: "演示模式不允许更改登录状态" } });
        return;
      }

      if (method === "GET" && parts.length === 2 && parts[1] === "health") {
        sendJson(res, 200, { ok: true, app: APP_LABEL, version: APP_VERSION, time: new Date().toISOString() });
        return;
      }

      if (method === "GET" && parts.length === 2 && parts[1] === "overview") {
        const overview = await service.getOverview();
        if (demo) overview.app.demo = true;
        sendJson(res, 200, overview);
        return;
      }

      if (method === "GET" && parts.length === 2 && parts[1] === "types") {
        sendJson(res, 200, { types: service.getTypes() });
        return;
      }

      if (method === "GET" && parts.length === 2 && parts[1] === "sets") {
        sendJson(
          res,
          200,
          service.listSets({
            query: url.searchParams.get("query") ?? "",
            filter: url.searchParams.get("filter") ?? "all",
            sort: url.searchParams.get("sort") ?? undefined,
            limit: parseInteger(url.searchParams.get("limit"), 100),
            offset: parseInteger(url.searchParams.get("offset"), 0),
          }),
        );
        return;
      }

      if (method === "GET" && parts.length === 3 && parts[1] === "sets") {
        sendJson(res, 200, service.getSetIndex(parts[2]));
        return;
      }

      if (
        method === "GET" &&
        parts.length === 5 &&
        parts[1] === "sets" &&
        parts[3] === "problems"
      ) {
        sendJson(res, 200, service.getProblem(parts[2], parts[4]));
        return;
      }

      if (method === "GET" && parts.length === 2 && (parts[1] === "problems" || parts[1] === "search")) {
        const query = url.searchParams.get("query") ?? url.searchParams.get("q") ?? "";
        const payload = service.listProblems({
          setId: url.searchParams.get("setId") || null,
          type: url.searchParams.get("type") || null,
          query,
          answerStatus: url.searchParams.get("answerStatus") ?? "any",
          limit: parseInteger(url.searchParams.get("limit"), 20),
          offset: parseInteger(url.searchParams.get("offset"), 0),
        });
        sendJson(res, 200, payload);
        return;
      }

      if (method === "GET" && parts.length === 2 && parts[1] === "sync" && url.searchParams.get("action") === "status") {
        sendJson(res, 200, jobs.snapshot());
        return;
      }
      if (method === "GET" && parts.length === 3 && parts[1] === "sync" && parts[2] === "status") {
        sendJson(res, 200, jobs.snapshot());
        return;
      }

      if (method === "GET" && parts.length === 2 && parts[1] === "settings") {
        sendJson(res, 200, await service.getSettings());
        return;
      }

      if (method === "GET" && parts.length === 3 && parts[1] === "auth" && parts[2] === "status") {
        sendJson(res, 200, await service.authStatus({ refresh: url.searchParams.get("refresh") === "1" }));
        return;
      }

      if (method === "GET" && parts.length === 3 && parts[1] === "export") {
        const output = service.exportSet(parts[2], {
          format: url.searchParams.get("format") ?? "md",
          type: url.searchParams.get("type") || null,
        });
        const body = Buffer.from(output.content, "utf8");
        res.writeHead(200, {
          "Content-Type": output.type,
          "Content-Length": body.length,
          "Content-Disposition": contentDisposition(output.filename),
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(body);
        return;
      }

      if (method === "POST" && parts.length === 2 && parts[1] === "sync") {
        const body = await readBody(req);
        const snapshot = jobs.start({
          scope: body.scope ?? "selected",
          setIds: Array.isArray(body.setIds) ? body.setIds.map(String) : undefined,
          includeAnswers: body.includeAnswers !== false,
          skipSynced: Boolean(body.skipSynced),
          maxSets: body.maxSets,
        });
        sendJson(res, 202, snapshot);
        return;
      }

      if (method === "POST" && parts.length === 3 && parts[1] === "auth" && parts[2] === "cookie") {
        const body = await readBody(req);
        const auth = await service.loginWithCookie(body.cookie);
        sendJson(res, 200, { auth });
        return;
      }

      if (method === "POST" && parts.length === 3 && parts[1] === "auth" && parts[2] === "login-browser") {
        const body = await readBody(req);
        const auth = await service.loginWithBrowser({
          timeoutMs: Math.min(600000, Math.max(30000, Number(body.timeoutMs) || 300000)),
        });
        sendJson(res, 200, { auth });
        return;
      }

      if (method === "POST" && parts.length === 3 && parts[1] === "auth" && parts[2] === "logout") {
        const auth = await service.logout();
        sendJson(res, 200, { auth });
        return;
      }

      if (method === "POST" && parts.length === 3 && parts[1] === "auth" && parts[2] === "refresh") {
        sendJson(res, 200, await service.authStatus({ refresh: true }));
        return;
      }

      sendJson(res, 404, { error: { code: "NOT_FOUND", message: "接口不存在" } });
    } catch (error) {
      if (!res.headersSent) sendError(res, error);
      else res.end();
    }
  };
}

export async function startHttpServer(options = {}) {
  const service = options.service;
  if (!service) throw new Error("startHttpServer requires a service");
  const jobs = options.jobs ?? new JobManager(service);
  const webDir = options.webDir ?? WEB_DIR;
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 17860;
  const server = http.createServer(createRequestHandler({ service, jobs, webDir, demo: options.demo }));
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : requestedPort;
  const displayHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  const url = `http://${displayHost.includes(":") ? `[${displayHost}]` : displayHost}:${port}`;
  return {
    server,
    jobs,
    url,
    port,
    host,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
