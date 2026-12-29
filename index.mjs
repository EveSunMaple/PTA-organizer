#!/usr/bin/env bun
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { APP_LABEL, APP_VERSION } from "./lib/config.mjs";
import { PtaOrganizerService } from "./lib/service.mjs";
import { OrganizerError, toErrorJSON } from "./lib/errors.mjs";
import { runSyncOperation } from "./lib/sync-runner.mjs";
import { startHttpServer } from "./lib/http-server.mjs";
import { runMcpServer } from "./lib/mcp-server.mjs";
import { exportCourse } from "./lib/course-export.mjs";

const HELP = `${APP_LABEL} ${APP_VERSION} — PTA 题目与答案的本地整理工具

常用命令
  bun index.mjs ui [--port 17860] [--host 127.0.0.1] [--open]
      启动本地网页，做题集浏览、按题型查看、搜索、导出和浏览器登录。
  bun index.mjs login [--cookie 'PTASession=...'] [--cookie-file 文件]
      打开 Chrome/Edge 手动登录 PTA（推荐），或导入 Cookie。
  bun index.mjs status [--json]
      查看登录状态、已同步题目集/题目数量与答案覆盖。
  bun index.mjs sync --new [--no-answers]
      刷新题目集目录并同步所有尚未同步的题目集（含答案）。
  bun index.mjs sync --id 123456 [--id 234567] [--no-answers]
      同步指定题目集（重抓题目与答案）。
  bun index.mjs sync --all [--no-answers] [--max-sets N]
      刷新目录并重抓全部可访问题目集。
  bun index.mjs sync --catalog
      只刷新「全部题目集」目录。
  bun index.mjs sync --answers-only [--id ID]
      只重取已有题目的答案（平台标准答案 + 我的最近提交）。
  bun index.mjs catalog [--query 关键字] [--filter all|synced|unsynced|active|ended] [--json]
      查看本地题目集目录。
  bun index.mjs show <题目集ID> [--type TYPE] [--json]
      查看一个题目集和题型统计。
  bun index.mjs search <关键字> [--type TYPE] [--set ID] [--limit N] [--json]
      搜索本地已同步题目（题干、选项、答案）。
  bun index.mjs types [--json]
      查看各题型的题量/答案覆盖。
  bun index.mjs export <题目集ID> [--format md|json] [--type TYPE] [--out FILE]
      导出 Markdown 或 JSON（默认写入数据目录的 exports/）。
  bun index.mjs export-all --out <课程目录>
      把全部已同步题目集整理到 <课程目录>/PTA题册/（index.md + 每个题集一份 Markdown）。
  bun index.mjs where
      打印数据目录与导出目录。
  bun index.mjs logout
      清除本机保存的 PTA 登录会话（不删除题库）。
  bun index.mjs serve
      以 MCP stdio 服务启动（用于支持 MCP 的本地客户端）。

环境变量
  PTA_ORGANIZER_HOME   数据目录覆盖（默认 macOS: ~/Library/Application Support/PTA-Organizer；
                       Windows: %LOCALAPPDATA%\\PTA-Organizer）
  PTA_COOKIE           临时使用 Cookie 字符串（不会被保存；优先于安全存储）
  PTA_BROWSER_CHANNEL  登录浏览器 channel：chrome 或 msedge
  PTA_BROWSER_PATH     指定 Chrome/Edge 可执行文件

数据与隐私
  登录 Cookie 存在 macOS 钥匙串 / Windows DPAPI，Linux 使用权限为 0600 的明文文件。
  本工具只读取题目与答案，
  不提交答案，也不会为了读取题目而开始考试。题目集内容来自 PTA，仅供个人学习整理。
`;

function debugEnabled() {
  return process.argv.includes("--debug");
}

function printJson(value) {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
}

function parseOptions(argv, definitions) {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      options: definitions,
      allowPositionals: true,
      strict: true,
    });
    return { values, positionals };
  } catch (error) {
    throw new OrganizerError("INVALID_ARGUMENT", `命令参数错误：${error.message}`);
  }
}

function makeService() {
  return new PtaOrganizerService();
}

function openExternally(target) {
  const platform = process.platform;
  try {
    if (platform === "darwin") spawn("open", [target], { detached: true, stdio: "ignore" }).unref();
    else if (platform === "win32") {
      spawn("cmd", ["/c", "start", "", target], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    } else {
      spawn("xdg-open", [target], { detached: true, stdio: "ignore" }).unref();
    }
  } catch {}
}

function shortAnswerStats(stats) {
  if (!stats) return "暂无";
  const answered = stats.answered ?? ((stats.standard ?? 0) + (stats.accepted ?? 0) + (stats.submitted ?? 0));
  return `${answered}/${stats.total ?? 0}`;
}

function formatTime(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function printSetTable(sets) {
  if (!sets.length) {
    console.log("没有匹配的题目集。可先运行：bun index.mjs sync --new");
    return;
  }
  for (const row of sets) {
    const state = row.synced
      ? `已同步 ${row.local.problemCount} 题 · 答案 ${shortAnswerStats(row.local.answerStats)}`
      : "未同步";
    console.log(`${row.id}  ${row.name}`);
    console.log(
      `     ${row.organizationName || "（无单位）"} · ${row.phase} · ${state}${row.endAt ? ` · 截止 ${formatTime(row.endAt)}` : ""}`,
    );
  }
}

function printAuth(auth) {
  if (auth.authenticated) {
    console.log(`PTA 已连接：${auth.user?.nickname ?? "（未知昵称）"} · 来源 ${auth.source}`);
  } else if (auth.state === "expired") {
    console.log("PTA 登录已失效，请运行：bun index.mjs login");
  } else if (auth.state === "unreachable") {
    console.log("已保存登录态，但暂时无法连接 PTA。请检查网络后重试。");
  } else if (auth.state === "vault_error") {
    console.log(`无法读取系统安全存储：${auth.error?.message ?? "未知错误"}`);
  } else {
    console.log("尚未连接 PTA。请运行：bun index.mjs login");
  }
}

async function commandStatus(argv) {
  const { values } = parseOptions(argv, {
    json: { type: "boolean", short: "j" },
    refresh: { type: "boolean" },
  });
  const service = makeService();
  if (values.refresh) await service.authStatus({ refresh: true });
  const overview = await service.getOverview();
  if (values.json) {
    printJson({
      app: overview.app,
      auth: overview.auth,
      counts: overview.counts,
      lastListSyncAt: overview.lastListSyncAt,
      lastJob: service.store.loadState().lastJob ?? null,
    });
    return;
  }
  console.log(`${APP_LABEL} ${APP_VERSION}`);
  printAuth(overview.auth);
  console.log(`数据目录：${overview.app.dataDir}`);
  console.log(`题目集：${overview.counts.sets} 个（已同步 ${overview.counts.syncedSets} 个）`);
  console.log(
    `题目：${overview.counts.problems} 道 · 有答案 ${overview.counts.answerStats.answered} 道` +
      `（标准答案 ${overview.counts.answerStats.standard}，我的通过 ${overview.counts.answerStats.accepted}，仅有我的作答 ${overview.counts.answerStats.submitted}，暂无 ${overview.counts.answerStats.none}）`,
  );
  console.log(`目录最近刷新：${formatTime(overview.lastListSyncAt)}`);
  const job = service.store.loadState().lastJob;
  if (job) console.log(`上次同步任务：${job.status} · ${job.message}`);
}

async function commandLogin(argv) {
  const { values } = parseOptions(argv, {
    cookie: { type: "string" },
    "cookie-file": { type: "string" },
    timeout: { type: "string" },
  });
  const service = makeService();
  if (values.cookie || values["cookie-file"]) {
    const cookie = values.cookie ?? fs.readFileSync(values["cookie-file"], "utf8").trim();
    const auth = await service.loginWithCookie(cookie);
    console.log(`PTA 已连接：${auth.user?.nickname ?? "登录成功"}`);
    return;
  }
  console.log("正在打开浏览器登录页。请在打开的窗口中完成 PTA 登录（最多 5 分钟）...");
  const timeoutMs = Math.max(30000, Number(values.timeout ?? 300000));
  const auth = await service.loginWithBrowser({
    timeoutMs,
    onReady: ({ browser }) => console.log(`已打开 ${browser}，等待登录...`),
  });
  console.log(`PTA 已连接：${auth.user?.nickname ?? "登录成功"}`);
}

async function commandSync(argv) {
  const { values } = parseOptions(argv, {
    all: { type: "boolean" },
    new: { type: "boolean" },
    id: { type: "string", multiple: true },
    ids: { type: "string" },
    catalog: { type: "boolean" },
    "answers-only": { type: "boolean" },
    "no-answers": { type: "boolean" },
    "skip-synced": { type: "boolean" },
    "max-sets": { type: "string" },
    json: { type: "boolean", short: "j" },
    verbose: { type: "boolean" },
  });
  const ids = [...(values.id ?? [])];
  if (values.ids) ids.push(...values.ids.split(",").filter(Boolean));
  let scope;
  const implicitNew = !values.catalog && !values["answers-only"] && !values.all && !ids.length;
  if (values.catalog) scope = "catalog";
  else if (values["answers-only"]) scope = "answers";
  else if (values.all || values.new || implicitNew) scope = "all";
  else scope = "selected";

  const includeAnswers = !values["no-answers"];
  let skipSynced;
  if (scope === "all") {
    // `sync --all` and `sync --id ...` always refresh; `--new` (or bare
    // `sync`) only fills in sets that have never been synced.
    skipSynced = values.new || implicitNew || Boolean(values["skip-synced"]);
  } else if (values["skip-synced"]) skipSynced = true;
  const service = makeService();
  const result = await runSyncOperation(
    service,
    {
      scope,
      setIds: ids.length ? ids : undefined,
      includeAnswers,
      skipSynced,
      maxSets: values["max-sets"] ? Number(values["max-sets"]) : undefined,
    },
    (progress) => {
      if (values.json) return;
      if (progress.stage === "set" || progress.stage === "catalog") {
        console.log(progress.message);
      } else if (progress.stage === "set-done") {
        console.log(`  ✓ ${progress.message}`);
      } else if (progress.stage === "set-error") {
        console.error(`  ✗ ${progress.message}`);
      } else if (values.verbose && progress.message) {
        console.log(`  · ${progress.message}`);
      }
    },
  );
  if (values.json) {
    printJson(result);
  } else if (scope === "catalog") {
    console.log(`目录已刷新：共 ${result.total ?? 0} 个题目集（${result.fetchedAt ?? ""}）`);
  } else {
    console.log(`同步结束：成功 ${result.succeeded}，失败 ${result.failed}，共 ${result.total} 个题目集`);
    if (result.failed) process.exitCode = 1;
  }
}

function filterByType(problems, type) {
  if (!type) return problems;
  return problems.filter((problem) => problem.type === type);
}

function printProblemList(items) {
  if (!items.length) {
    console.log("没有匹配的题目。");
    return;
  }
  for (const item of items) {
    const answerLabel = {
      standard: "标准答案",
      accepted: "已通过",
      submitted: "有作答",
      none: "暂无答案",
    }[item.answerStatus] ?? item.answerStatus;
    console.log(`${item.setId}/${item.id}  [${item.label}] ${item.title}`);
    console.log(`    ${item.typeLabel} · ${item.score} 分 · ${answerLabel}${item.snippet ? ` · ${item.snippet}` : ""}`);
  }
}

async function commandSearch(argv) {
  const { values, positionals } = parseOptions(argv, {
    type: { type: "string" },
    set: { type: "string" },
    "answer-status": { type: "string" },
    limit: { type: "string" },
    json: { type: "boolean", short: "j" },
  });
  const query = positionals.join(" ").trim();
  if (!query) throw new OrganizerError("INVALID_ARGUMENT", "请提供搜索关键字");
  const service = makeService();
  const result = service.searchProblems({
    query,
    type: values.type || null,
    setId: values.set || null,
    answerStatus: values["answer-status"] ?? "any",
    limit: Math.min(100, Number(values.limit ?? 20)),
  });
  if (values.json) printJson(result);
  else {
    console.log(`共 ${result.total} 条命中${result.total > result.items.length ? `（显示前 ${result.items.length} 条）` : ""}`);
    printProblemList(result.items);
  }
}

async function commandCatalog(argv) {
  const { values } = parseOptions(argv, {
    query: { type: "string" },
    filter: { type: "string" },
    limit: { type: "string" },
    json: { type: "boolean", short: "j" },
  });
  const service = makeService();
  const result = service.listSets({
    query: values.query ?? "",
    filter: values.filter ?? "all",
    limit: Math.min(200, Number(values.limit ?? 100)),
  });
  if (values.json) printJson(result);
  else {
    console.log(`共 ${result.total} 个题目集${result.catalogFetchedAt ? `（目录刷新于 ${formatTime(result.catalogFetchedAt)}）` : ""}`);
    printSetTable(result.sets);
  }
}

async function commandShow(argv) {
  const { values, positionals } = parseOptions(argv, {
    type: { type: "string" },
    json: { type: "boolean", short: "j" },
    limit: { type: "string" },
  });
  const setId = positionals[0];
  if (!setId) throw new OrganizerError("INVALID_ARGUMENT", "用法：show <题目集ID> [--type TYPE] [--json]");
  const service = makeService();
  const data = service.getSetIndex(setId);
  if (values.json) {
    printJson(data);
    return;
  }
  console.log(`${data.set.name}（${data.set.id}）`);
  if (!data.synced) {
    console.log("尚未同步。运行：bun index.mjs sync --id " + setId);
    return;
  }
  console.log(`${data.set.organizationName || "（无单位）"} · ${data.set.problemCount} 题 · 同步于 ${formatTime(data.set.fetchedAt)}`);
  console.log(
    `答案：标准 ${data.set.answerStats.standard} · 已通过 ${data.set.answerStats.accepted} · 仅有作答 ${data.set.answerStats.submitted} · 暂无 ${data.set.answerStats.none}`,
  );
  console.log("\n题型：");
  for (const type of data.types) console.log(`  ${type.type}  ${type.typeLabel}  ${type.total} 题 · 答案 ${shortAnswerStats(type.answerStats)}`);
  const problems = filterByType(data.problems, values.type);
  const limit = Math.max(1, Number(values.limit ?? 20));
  console.log(`\n题目${values.type ? `（${values.type}）` : ""}（${problems.length} 道，显示前 ${Math.min(limit, problems.length)} 道）：`);
  for (const problem of problems.slice(0, limit)) {
    console.log(
      `  ${problem.id}  [${problem.label}] ${problem.title}  · ${problem.typeLabel} · ${problem.score} 分 · ${problem.answerStatus}`,
    );
  }
  if (problems.length > limit) console.log("  … 使用 --limit 查看更多，或在网页 / MCP 中读取完整题目");
}

async function commandTypes(argv) {
  const { values } = parseOptions(argv, { json: { type: "boolean", short: "j" } });
  const service = makeService();
  const types = service.getTypes();
  if (values.json) printJson({ types });
  else {
    for (const type of types) {
      console.log(`${type.type}  ${type.typeLabel}  ${type.total} 题 · 有答案 ${type.answered} · 已同步题目集数 ${type.setCount}`);
    }
    if (!types.length) console.log("还没有已同步的数据。");
  }
}

async function commandExport(argv) {
  const { values, positionals } = parseOptions(argv, {
    format: { type: "string" },
    type: { type: "string" },
    out: { type: "string" },
    json: { type: "boolean", short: "j" },
  });
  const setId = positionals[0];
  if (!setId) throw new OrganizerError("INVALID_ARGUMENT", "用法：export <题目集ID> [--format md|json] [--type TYPE] [--out FILE]");
  const service = makeService();
  const format = values.format === "json" ? "json" : "md";
  const output = service.exportSet(setId, { format, type: values.type || null });
  let outPath;
  if (values.out) outPath = path.resolve(values.out);
  else outPath = path.join(service.paths.exportsDir, output.filename);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, output.content, "utf8");
  if (values.json) printJson({ path: outPath, filename: output.filename, bytes: Buffer.byteLength(output.content) });
  else console.log(`已导出（${Buffer.byteLength(output.content)} 字节）：${outPath}`);
}

async function commandExportAll(argv) {
  const { values } = parseOptions(argv, {
    out: { type: "string", short: "o" },
    json: { type: "boolean", short: "j" },
  });
  if (!values.out) {
    throw new OrganizerError("INVALID_ARGUMENT", "用法：export-all --out <课程目录>");
  }
  const result = exportCourse(makeService(), values.out);
  if (values.json) {
    printJson(result);
    return;
  }
  console.log(`已整理 ${result.totals.sets} 个题目集、${result.totals.problems} 道题：${result.outputDir}`);
  console.log(`索引：${result.indexFile}`);
  console.log(
    `标准答案 ${result.totals.standard} · 我的通过 ${result.totals.accepted} · 仅有作答 ${result.totals.submitted} · 暂无答案 ${result.totals.none}`,
  );
}

async function commandUi(argv) {
  const { values } = parseOptions(argv, {
    port: { type: "string" },
    host: { type: "string" },
    open: { type: "boolean" },
  });
  const service = makeService();
  const port = values.port !== undefined ? Number(values.port) : 17860;
  const host = values.host ?? "127.0.0.1";
  const server = await startHttpServer({ service, port, host });
  console.log(`${APP_LABEL} 已启动：${server.url}`);
  console.log(`数据目录：${service.root}`);
  if (host === "0.0.0.0" || host === "::") {
    console.log("提示：当前绑定到所有网卡；局域网设备可访问，但不要暴露到公网。");
  }
  console.log("按 Ctrl+C 停止。");
  if (values.open) openExternally(server.url);
  const shutdown = async () => {
    await server.close().catch(() => {});
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  await new Promise(() => {});
}

function commandWhere() {
  const service = makeService();
  printJson({
    dataDir: service.paths.root,
    sets: service.paths.setsDir,
    exports: service.paths.exportsDir,
    catalog: service.paths.catalog,
    vault: service.vault.kind,
  });
}

async function commandLogout() {
  const auth = await makeService().logout();
  console.log(auth.authenticated ? "登录仍由环境变量提供" : "已退出 PTA 登录并清除本机登录会话。");
}

async function main() {
  const argv = process.argv.slice(2);
  const command = argv[0] ?? "help";
  const rest = argv.slice(1);
  if (command === "help" || command === "--help" || command === "-h") {
    console.log(HELP);
    return;
  }
  if (command === "version" || command === "--version" || command === "-v") {
    console.log(APP_VERSION);
    return;
  }
  if (command === "serve") {
    await runMcpServer(makeService());
    return;
  }
  if (command === "ui" || command === "web") return commandUi(rest);
  if (command === "status") return commandStatus(rest);
  if (command === "login") return commandLogin(rest);
  if (command === "logout") return commandLogout(rest);
  if (command === "sync") return commandSync(rest);
  if (command === "search") return commandSearch(rest);
  if (command === "catalog" || command === "sets") return commandCatalog(rest);
  if (command === "show") return commandShow(rest);
  if (command === "types") return commandTypes(rest);
  if (command === "export-all") return commandExportAll(rest);
  if (command === "export") return commandExport(rest);
  if (command === "where") return commandWhere(rest);
  throw new OrganizerError("UNKNOWN_COMMAND", `未知命令：${command}\n\n${HELP}`);
}

main().catch((error) => {
  const info = toErrorJSON(error);
  if (debugEnabled()) console.error(error);
  console.error(`错误 [${info.code}]：${info.message}`);
  process.exitCode = 1;
});
