import fs from "node:fs";
import { OrganizerError, isAuthError, toErrorJSON } from "./errors.mjs";
import { assertSetId } from "./store.mjs";

const LOCK_STALE_MS = 30 * 60 * 1000;

function readLock(lockFile) {
  try {
    return JSON.parse(fs.readFileSync(lockFile, "utf8"));
  } catch {
    return null;
  }
}

function acquireSyncLock(service) {
  const lockFile = service.paths.lock;
  fs.mkdirSync(service.paths.root, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockFile, "wx", 0o600);
      try {
        fs.writeFileSync(
          fd,
          JSON.stringify({ pid: process.pid, at: new Date().toISOString() }),
        );
      } finally {
        fs.closeSync(fd);
      }
      return () => {
        try {
          fs.rmSync(lockFile, { force: true });
        } catch {}
      };
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      let stat;
      try {
        stat = fs.statSync(lockFile);
      } catch {
        continue;
      }
      if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
        fs.rmSync(lockFile, { force: true });
        continue;
      }
      const info = readLock(lockFile);
      throw new OrganizerError(
        "SYNC_BUSY",
        `已有同步任务正在运行（${info?.at ?? stat.mtime.toISOString()} 开始），请等待完成后再试`,
      );
    }
  }
  throw new OrganizerError("SYNC_BUSY", "无法获取同步锁，请稍后重试");
}

export async function withSyncLock(service, fn) {
  const release = acquireSyncLock(service);
  try {
    return await fn();
  } finally {
    release();
  }
}

/**
 * Shared sync engine for CLI, Web jobs and MCP.
 * It never submits answers and never starts an exam session.
 */
export async function runSyncOperation(service, options = {}, onProgress = () => {}) {
  const scope = options.scope ?? "selected";
  if (!["catalog", "selected", "all", "answers"].includes(scope)) {
    throw new OrganizerError("INVALID_ARGUMENT", "scope 只能是 catalog、selected、all 或 answers");
  }
  const includeAnswers = options.includeAnswers !== false;
  const report = (patch) => {
    try {
      onProgress(patch);
    } catch {}
  };

  return withSyncLock(service, async () => {
    if (scope === "catalog") {
      report({ stage: "catalog", message: "正在刷新题目集目录" });
      const result = await service.syncCatalog();
      report({ stage: "complete", message: `目录已刷新，共 ${result.total} 个题目集` });
      return { scope, ...result, succeeded: 1, failed: 0, items: [] };
    }

    const index = service.store.loadIndex();
    let ids;
    if (scope === "all") {
      report({ stage: "catalog", message: "正在刷新题目集目录" });
      await service.syncCatalog();
      const catalog = service.store.loadCatalog();
      ids = (catalog?.problemSets ?? []).map((item) => String(item.id));
      if (options.skipSynced !== false) {
        ids = ids.filter((id) => !index.sets?.[id]);
      }
    } else if (scope === "selected") {
      ids = [...new Set((options.setIds ?? []).map((id) => assertSetId(id)))];
      if (!ids.length) throw new OrganizerError("INVALID_ARGUMENT", "请至少选择一个题目集");
      if (options.skipSynced) ids = ids.filter((id) => !index.sets?.[id]);
    } else {
      ids = options.setIds?.length
        ? [...new Set(options.setIds.map((id) => assertSetId(id)))]
        : Object.keys(index.sets ?? {});
      if (!ids.length) {
        throw new OrganizerError("NOTHING_TO_SYNC", "还没有已同步的题目集，请先同步题目");
      }
    }

    if (options.maxSets && Number.isFinite(Number(options.maxSets))) {
      ids = ids.slice(0, Math.max(0, Number(options.maxSets)));
    }

    const total = ids.length;
    const result = {
      scope,
      total,
      succeeded: 0,
      failed: 0,
      items: [],
    };
    if (!total) {
      report({ stage: "complete", message: "没有需要同步的题目集" });
      return result;
    }

    for (let indexInList = 0; indexInList < ids.length; indexInList++) {
      const id = ids[indexInList];
      const name =
        service.store.loadSet(id)?.name ??
        service._catalogSet(id)?.name ??
        id;
      report({
        stage: "set",
        done: indexInList,
        total,
        currentSetId: id,
        currentName: name,
        message: `正在同步：${name}`,
      });
      try {
        const output =
          scope === "answers"
            ? await service.refreshAnswers(id, {
                onProgress: (p) => report({ ...p, done: indexInList, total, currentSetId: id, currentName: name }),
              })
            : await service.syncSet(id, {
                withAnswers: includeAnswers,
                onProgress: (p) => report({ ...p, done: indexInList, total, currentSetId: id, currentName: name }),
              });
        result.items.push({
          id,
          name: output.name ?? name,
          ok: true,
          problemCount: output.problemCount,
          answerStats: output.answerStats,
        });
        result.succeeded++;
        report({
          stage: "set-done",
          done: indexInList + 1,
          total,
          currentSetId: id,
          currentName: output.name ?? name,
          message: `已完成：${output.name ?? name}`,
        });
      } catch (error) {
        if (isAuthError(error)) throw error;
        result.items.push({ id, name, ok: false, error: toErrorJSON(error) });
        result.failed++;
        report({
          stage: "set-error",
          done: indexInList + 1,
          total,
          currentSetId: id,
          currentName: name,
          message: `同步失败：${name} — ${error?.message ?? error}`,
        });
      }
    }
    report({
      stage: "complete",
      done: total,
      total,
      message: `同步结束：成功 ${result.succeeded} 个，失败 ${result.failed} 个`,
    });
    return result;
  });
}
