import { OrganizerError, toErrorJSON } from "./errors.mjs";
import { runSyncOperation } from "./sync-runner.mjs";

export class JobManager {
  constructor(service) {
    this.service = service;
    this.current = null;
    this.sequence = 0;
  }

  snapshot(job = this.current) {
    if (!job) return { status: "idle" };
    return {
      id: job.id,
      status: job.status,
      scope: job.scope,
      done: job.done,
      total: job.total,
      stage: job.stage,
      message: job.message,
      currentSetId: job.currentSetId,
      currentName: job.currentName,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      updatedAt: job.updatedAt,
      error: job.error,
      result: job.result,
    };
  }

  isRunning() {
    return this.current?.status === "running";
  }

  start(options = {}) {
    if (this.isRunning()) {
      throw new OrganizerError("SYNC_BUSY", "已有同步任务正在运行，请等待完成后再试");
    }
    const job = {
      id: `sync-${Date.now()}-${++this.sequence}`,
      status: "running",
      scope: options.scope ?? "selected",
      done: 0,
      total: options.scope === "catalog" ? 1 : 0,
      stage: "starting",
      message: "准备开始同步",
      currentSetId: null,
      currentName: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      updatedAt: new Date().toISOString(),
      error: null,
      result: null,
    };
    this.current = job;

    const onProgress = (progress) => {
      if (this.current !== job) return;
      if (progress.done !== undefined) job.done = progress.done;
      if (progress.total !== undefined) job.total = progress.total;
      for (const key of [
        "stage",
        "message",
        "currentSetId",
        "currentName",
        "type",
      ]) {
        if (progress[key] !== undefined) job[key] = progress[key];
      }
      job.updatedAt = new Date().toISOString();
    };

    Promise.resolve()
      .then(() =>
        runSyncOperation(
          this.service,
          {
            scope: options.scope ?? "selected",
            setIds: options.setIds,
            includeAnswers: options.includeAnswers !== false,
            skipSynced: options.skipSynced,
            maxSets: options.maxSets,
          },
          onProgress,
        ),
      )
      .then((result) => {
        job.result = result;
        job.done = result.total ?? job.done;
        if (result.total && result.failed > 0 && result.succeeded === 0) {
          job.status = "failed";
          job.error = {
            code: "SYNC_FAILED",
            message: "所有题目集都同步失败，请查看失败条目",
          };
        } else if (result.failed > 0) {
          job.status = "partial";
          job.message = `同步结束：成功 ${result.succeeded} 个，失败 ${result.failed} 个`;
        } else {
          job.status = "done";
          job.message = result.total
            ? `同步完成：${result.succeeded} 个题目集`
            : job.message;
        }
        job.finishedAt = job.updatedAt = new Date().toISOString();
        this._remember(job);
      })
      .catch((error) => {
        job.status = "failed";
        job.error = toErrorJSON(error);
        job.message = error?.message ?? String(error);
        job.finishedAt = job.updatedAt = new Date().toISOString();
        if (job.error.code === "SYNC_BUSY") job.stage = "busy";
        this._remember(job);
      });

    return this.snapshot(job);
  }

  _remember(job) {
    try {
      const state = this.service.store.loadState();
      state.lastJob = {
        id: job.id,
        scope: job.scope,
        status: job.status,
        done: job.done,
        total: job.total,
        message: job.message,
        startedAt: job.startedAt,
        finishedAt: job.finishedAt,
        error: job.error,
      };
      this.service.store.saveState(state);
    } catch {}
  }
}
