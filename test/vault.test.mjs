import { test } from "bun:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveDataDir } from "../lib/config.mjs";
import { createMemoryVault, createVault } from "../lib/vault.mjs";

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "pta-vault-test-"));
}

test("data directories follow macOS, Windows and Linux conventions", () => {
  assert.equal(
    resolveDataDir({}, "darwin", "/Users/demo"),
    path.join("/Users/demo", "Library", "Application Support", "PTA-Organizer"),
  );
  assert.match(resolveDataDir({ LOCALAPPDATA: "C:\\Users\\demo\\AppData\\Local" }, "win32", "C:\\Users\\demo"), /PTA-Organizer$/);
  assert.equal(
    resolveDataDir({ XDG_DATA_HOME: "/tmp/xdg" }, "linux", "/home/demo"),
    path.join("/tmp/xdg", "pta-organizer"),
  );
  assert.equal(
    resolveDataDir({ PTA_ORGANIZER_HOME: "./custom-home" }, "darwin", "/Users/demo"),
    path.resolve("./custom-home"),
  );
});

test("memory vault can be seeded for isolated tests", () => {
  const vault = createMemoryVault();
  assert.equal(vault.saved(), false);
  vault.write({ cookie: "a=b" });
  assert.equal(vault.saved(), true);
  assert.deepEqual(vault.read(), { cookie: "a=b" });
  vault.clear();
  assert.equal(vault.saved(), false);
});

test("file vault (Linux fallback) is private and round-trips", () => {
  const dir = tempDir();
  const vault = createVault({ platform: "linux", directory: dir, env: {}, home: dir });
  try {
    assert.equal(vault.kind, "file");
    assert.equal(vault.saved(), false);
    vault.write({ cookie: "PTASession=linux", savedAt: "2026-01-01" });
    assert.deepEqual(vault.read(), { cookie: "PTASession=linux", savedAt: "2026-01-01" });
    const stat = fs.statSync(path.join(dir, "credentials.json"));
    // POSIX chmod is meaningful; Windows reports synthesized 0666 modes.
    if (process.platform !== "win32") assert.equal(stat.mode & 0o777, 0o600);
    vault.clear();
    assert.equal(vault.read(), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("macOS keychain vault stores JSON through the security CLI", () => {
  const dir = tempDir();
  const values = new Map();
  let calls = [];
  const run = (command, args) => {
    calls.push([command, ...args]);
    assert.equal(command, "/usr/bin/security");
    const action = args[0];
    if (action === "add-generic-password") {
      const index = args.indexOf("-w");
      const serviceIndex = args.indexOf("-s");
      const accountIndex = args.indexOf("-a");
      values.set(`${args[accountIndex + 1]}|${args[serviceIndex + 1]}`, args[index + 1]);
      return { status: 0, stdout: "", stderr: "" };
    }
    if (action === "find-generic-password") {
      const serviceIndex = args.indexOf("-s");
      const accountIndex = args.indexOf("-a");
      const key = `${args[accountIndex + 1]}|${args[serviceIndex + 1]}`;
      if (!values.has(key)) return { status: 44, stdout: "", stderr: "item not found" };
      return {
        status: 0,
        stdout: args.includes("-w") ? values.get(key) + "\n" : "attributes",
        stderr: "",
      };
    }
    if (action === "delete-generic-password") {
      const serviceIndex = args.indexOf("-s");
      const accountIndex = args.indexOf("-a");
      const key = `${args[accountIndex + 1]}|${args[serviceIndex + 1]}`;
      if (!values.has(key)) return { status: 44, stdout: "", stderr: "item not found" };
      values.delete(key);
      return { status: 0, stdout: "", stderr: "" };
    }
    throw new Error(`unexpected security action ${action}`);
  };
  const vault = createVault({
    platform: "darwin",
    directory: dir,
    env: {},
    account: "demo",
    run,
  });
  try {
    assert.equal(vault.kind, "keychain");
    assert.equal(vault.saved(), false);
    vault.write({ cookie: "PTASession=mac", savedAt: "2026-01-01" });
    assert.equal(vault.saved(), true);
    assert.deepEqual(vault.read(), { cookie: "PTASession=mac", savedAt: "2026-01-01" });
    assert.ok(calls.some((call) => call[1] === "add-generic-password"));
    assert.ok(calls.some((call) => call.includes("PTA-Organizer-T3")));
    vault.clear();
    assert.equal(vault.saved(), false);
    assert.equal(vault.read(), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Windows DPAPI vault never stores the cookie in plaintext", () => {
  const dir = tempDir();
  const xor = (buffer) => Buffer.from(buffer.map((byte) => byte ^ 0x5a));
  const run = (_command, args, options) => {
    const script = args[args.length - 1];
    if (script.includes("::Protect")) {
      const plain = Buffer.from(String(options.input), "base64");
      return { status: 0, stdout: xor(plain).toString("base64"), stderr: "" };
    }
    if (script.includes("::Unprotect")) {
      const encrypted = Buffer.from(String(options.input), "base64");
      return { status: 0, stdout: xor(encrypted).toString("base64"), stderr: "" };
    }
    return { status: 1, stdout: "", stderr: "unknown script" };
  };
  const vault = createVault({
    platform: "win32",
    directory: dir,
    env: {},
    run,
  });
  try {
    assert.equal(vault.kind, "dpapi");
    assert.equal(vault.saved(), false);
    vault.write({ cookie: "PTASession=windows", savedAt: "2026-01-01" });
    assert.equal(vault.saved(), true);
    const raw = fs.readFileSync(path.join(dir, "session.dpapi"), "utf8");
    assert.doesNotMatch(raw, /PTASession=windows/);
    assert.deepEqual(vault.read(), { cookie: "PTASession=windows", savedAt: "2026-01-01" });
    vault.clear();
    assert.equal(vault.read(), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a custom macOS library has its own keychain account", () => {
  const accounts = [];
  const run = (_, args) => {
    accounts.push(args[args.indexOf("-a") + 1]);
    return { status: 44, stdout: "", stderr: "item not found" };
  };
  const options = { platform: "darwin", env: {}, home: os.homedir(), account: "demo", run };
  createVault(options).saved();
  createVault({ ...options, directory: path.join(os.tmpdir(), "custom") }).saved();
  assert.equal(accounts[0], "demo");
  assert.notEqual(accounts[0], accounts[1]);
});
