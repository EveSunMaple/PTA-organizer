import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { KEYCHAIN_SERVICE, resolveDataDir } from "./config.mjs";

function corrupt(cause) {
  const error = new Error("本地登录状态损坏，请退出登录后重试");
  error.code = "VAULT_CORRUPT";
  error.cause = cause;
  return error;
}

function createWindowsVault(directory, env, run = spawnSync) {
  const file = path.join(directory, "session.dpapi");
  const powershell = path.join(
    env.SystemRoot || "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );

  function crypt(input, operation) {
    const script =
      '$ErrorActionPreference="Stop"; Add-Type -AssemblyName System.Security; ' +
      "$b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); " +
      "[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::" +
      operation +
      "($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))";
    const result = run(
      powershell,
      ["-NoProfile", "-NonInteractive", "-Command", script],
      {
        input: input.toString("base64"),
        windowsHide: true,
        timeout: 15000,
        maxBuffer: 4194304,
        env,
      },
    );
    if (result.status !== 0 || !result.stdout?.length) {
      const error = new Error("无法使用 Windows DPAPI 保存或读取登录状态");
      error.code = "DPAPI_ERROR";
      error.cause = result.error || result.stderr?.toString();
      throw error;
    }
    return Buffer.from(result.stdout.toString(), "base64");
  }

  return {
    kind: "dpapi",
    directory,
    saved() {
      return fs.existsSync(file);
    },
    read() {
      if (!fs.existsSync(file)) return null;
      let plain;
      try {
        plain = crypt(fs.readFileSync(file), "Unprotect");
      } catch (error) {
        if (error.code === "DPAPI_ERROR") throw error;
        throw corrupt(error);
      }
      try {
        return JSON.parse(plain.toString("utf8"));
      } catch (error) {
        throw corrupt(error);
      }
    },
    write(value) {
      const encrypted = crypt(Buffer.from(JSON.stringify(value)), "Protect");
      fs.mkdirSync(directory, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, encrypted);
      fs.renameSync(tmp, file);
    },
    clear() {
      fs.rmSync(file, { force: true });
    },
  };
}

function createMacVault({ directory, account, run }) {
  const target = ["-a", account, "-s", KEYCHAIN_SERVICE];

  function checked(args, allowMissing = false) {
    const result = run("/usr/bin/security", args, {
      encoding: "utf8",
      timeout: 15000,
      maxBuffer: 1048576,
      windowsHide: true,
    });
    const missing =
      result.status === 44 ||
      /could not be found|item not found/i.test(String(result.stderr ?? ""));
    if (allowMissing && !result.error && missing) return null;
    if (result.error || result.status !== 0) {
      const error = new Error("无法访问 macOS 钥匙串，请先解锁登录钥匙串后重试");
      error.code = "KEYCHAIN_ERROR";
      error.cause = result.error || result.stderr;
      throw error;
    }
    return result.stdout ?? "";
  }

  return {
    kind: "keychain",
    directory,
    saved() {
      return checked(["find-generic-password", ...target], true) !== null;
    },
    read() {
      const output = checked(
        ["find-generic-password", ...target, "-w"],
        true,
      );
      if (output === null) return null;
      const text = output.trim();
      try {
        return JSON.parse(text);
      } catch (error) {
        if (text.length % 2 === 0 && /^[0-9a-f]+$/i.test(text)) {
          try {
            return JSON.parse(Buffer.from(text, "hex").toString("utf8"));
          } catch {}
        }
        throw corrupt(error);
      }
    },
    write(value) {
      checked(["add-generic-password", "-U", ...target, "-w", JSON.stringify(value)]);
    },
    clear() {
      checked(["delete-generic-password", ...target], true);
    },
  };
}

function createFileVault(directory) {
  const file = path.join(directory, "credentials.json");
  return {
    kind: "file",
    directory,
    saved() {
      return fs.existsSync(file);
    },
    read() {
      if (!fs.existsSync(file)) return null;
      try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
      } catch (error) {
        throw corrupt(error);
      }
    },
    write(value) {
      fs.mkdirSync(directory, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
      try {
        fs.chmodSync(tmp, 0o600);
      } catch {}
      fs.renameSync(tmp, file);
    },
    clear() {
      fs.rmSync(file, { force: true });
    },
  };
}

export function createVault(options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.home ?? os.homedir();
  const directory =
    options.directory ?? resolveDataDir(env, platform, home);
  if (platform === "win32") return createWindowsVault(directory, env, options.run ?? spawnSync);
  if (platform === "darwin") {
    const user = options.account ?? env.USER ?? os.userInfo().username;
    const defaultDir = resolveDataDir({}, platform, home);
    return createMacVault({
      directory,
      account: path.resolve(directory) === defaultDir ? user : user + ":" + path.resolve(directory),
      run: options.run ?? spawnSync,
    });
  }
  return createFileVault(directory);
}

export function createMemoryVault(initial = null) {
  let value = initial;
  return {
    kind: "memory",
    directory: "(memory)",
    saved: () => value !== null,
    read: () => value,
    write: (next) => {
      value = next;
    },
    clear: () => {
      value = null;
    },
  };
}
