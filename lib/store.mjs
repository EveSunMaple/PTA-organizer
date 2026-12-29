import fs from "node:fs";
import path from "node:path";
import { createPaths, ensureLayout, resolveDataDir } from "./config.mjs";
import {
  readJson,
  writeFileAtomic,
  writeJsonAtomic,
  listJsonFiles,
} from "./io.mjs";
import { exportFilePath, renderSetMarkdown } from "./exporter.mjs";
import { sortTypes } from "./problem-types.mjs";

export const SET_ID = /^\d{1,40}$/;

export function assertSetId(id) {
  const value = String(id ?? "");
  if (!SET_ID.test(value)) {
    const error = new Error("题目集 ID 格式不正确");
    error.code = "INVALID_SET_ID";
    throw error;
  }
  return value;
}

export class Store {
  constructor(root = resolveDataDir()) {
    this.paths = createPaths(root);
    ensureLayout(this.paths);
  }

  loadCatalog() {
    return readJson(this.paths.catalog, null);
  }

  saveCatalog(catalog) {
    writeJsonAtomic(this.paths.catalog, catalog);
  }

  loadIndex() {
    const data = readJson(this.paths.index, null);
    return data && typeof data === "object"
      ? { version: 1, updatedAt: null, sets: {}, ...data }
      : { version: 1, updatedAt: null, sets: {} };
  }

  saveIndex(index) {
    index.updatedAt = new Date().toISOString();
    writeJsonAtomic(this.paths.index, index);
  }

  loadState() {
    return readJson(this.paths.state, {});
  }

  saveState(state) {
    writeJsonAtomic(this.paths.state, state);
  }

  loadSessionMeta() {
    return readJson(this.paths.session, null);
  }

  saveSessionMeta(meta) {
    writeJsonAtomic(this.paths.session, meta);
  }

  clearSessionMeta() {
    fs.rmSync(this.paths.session, { force: true });
  }

  setPath(setId) {
    return path.join(this.paths.setsDir, `${assertSetId(setId)}.json`);
  }

  loadSet(setId) {
    return readJson(this.setPath(setId), null);
  }

  setExists(setId) {
    return fs.existsSync(this.setPath(setId));
  }

  listSetIds() {
    return listJsonFiles(this.paths.setsDir)
      .map((file) => path.basename(file, ".json"))
      .filter((id) => SET_ID.test(id));
  }

  saveSet(set) {
    assertSetId(set.id);
    writeJsonAtomic(this.setPath(set.id), set);
    this.syncIndexWithSet(set);
    const exportPath = exportFilePath(set, this.paths.exportsDir);
    writeFileAtomic(exportPath, renderSetMarkdown(set));
    return exportPath;
  }

  syncIndexWithSet(set) {
    const index = this.loadIndex();
    index.sets[set.id] = indexEntryForSet(set);
    this.saveIndex(index);
  }

  writeSetExport(set) {
    const file = exportFilePath(set, this.paths.exportsDir);
    writeFileAtomic(file, renderSetMarkdown(set));
    return file;
  }

  getExportPath(set) {
    return exportFilePath(set, this.paths.exportsDir);
  }

  removeSet(setId) {
    fs.rmSync(this.setPath(setId), { force: true });
    const index = this.loadIndex();
    delete index.sets[setId];
    this.saveIndex(index);
  }
}

export function indexEntryForSet(set) {
  const answerByType = {};
  for (const problem of set.problems ?? []) {
    const type = problem.type ?? "NO_PROBLEM_TYPE";
    const bucket = (answerByType[type] ??= {
      total: 0,
      standard: 0,
      accepted: 0,
      submitted: 0,
      none: 0,
      answered: 0,
    });
    const status = problem.answer?.status ?? "none";
    bucket.total++;
    bucket[Object.hasOwn(bucket, status) && status !== "total" ? status : "none"]++;
  }
  for (const bucket of Object.values(answerByType)) {
    bucket.answered = bucket.standard + bucket.accepted + bucket.submitted;
  }
  return {
    id: set.id,
    name: set.name,
    syncedAt: set.fetchedAt,
    problemCount: set.problemCount ?? set.problems?.length ?? 0,
    typeCounts: set.typeCounts ?? {},
    typeOrder: sortTypes(
      Object.keys(set.typeCounts ?? set.summaries ?? {}),
    ),
    answerStats: set.answerStats ?? {
      standard: 0,
      accepted: 0,
      submitted: 0,
      none: set.problemCount ?? 0,
      answered: 0,
      total: set.problemCount ?? 0,
    },
    answerByType,
    warningCount: set.warnings?.length ?? 0,
  };
}
