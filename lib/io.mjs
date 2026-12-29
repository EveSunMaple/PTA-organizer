import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

export function readJson(file, fallback = null) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return fallback;
    throw error;
  }
  if (!text.trim()) return fallback;
  try {
    return JSON.parse(text);
  } catch (error) {
    const wrapped = new Error(`本地数据损坏，无法解析 ${path.basename(file)}`);
    wrapped.code = "DATA_CORRUPT";
    wrapped.cause = error;
    throw wrapped;
  }
}

export function writeFileAtomic(file, data, options = {}) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, data, options.mode ? { mode: options.mode } : undefined);
  try {
    fs.renameSync(tmp, file);
  } catch (error) {
    // Windows can refuse a replacing rename while another reader briefly
    // holds the destination. A close-then-rename usually succeeds.
    try {
      fs.rmSync(file, { force: true });
      fs.renameSync(tmp, file);
    } catch {
      fs.rmSync(tmp, { force: true });
      throw error;
    }
  }
}

export function writeJsonAtomic(file, value, options = {}) {
  writeFileAtomic(file, JSON.stringify(value, null, 2) + "\n", options);
}

export function readText(file, fallback = null) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return fallback;
    throw error;
  }
}

export function listJsonFiles(dir) {
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => path.join(dir, name));
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
