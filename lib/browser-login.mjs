import { chromium } from "playwright-core";
import { cookieHeaderFromPlaywrightCookies } from "./pta-client.mjs";
import { OrganizerError } from "./errors.mjs";
import { sleep } from "./io.mjs";

function launchCandidates(env = process.env) {
  if (env.PTA_BROWSER_PATH) return [{ executablePath: env.PTA_BROWSER_PATH, label: "自定义浏览器" }];
  if (env.PTA_BROWSER_CHANNEL) return [{ channel: env.PTA_BROWSER_CHANNEL, label: env.PTA_BROWSER_CHANNEL }];
  return [
    { channel: "chrome", label: "Google Chrome" },
    { channel: "msedge", label: "Microsoft Edge" },
  ];
}

/**
 * Open a real browser window (not the user's everyday profile) and wait for
 * manual PTA sign-in. We only read the login cookie after the user completes
 * login; passwords never touch this program.
 */
export async function loginViaBrowser(options = {}) {
  const {
    validateCookie,
    onReady,
    timeoutMs = 300000,
    pollMs = 1000,
    env = process.env,
    signal,
  } = options;
  let browser = null;
  let browserLabel = "";
  const failures = [];
  for (const candidate of launchCandidates(env)) {
    try {
      const launchOptions = { headless: false, args: ["--no-first-run", "--no-default-browser-check"] };
      if (candidate.channel) launchOptions.channel = candidate.channel;
      if (candidate.executablePath) launchOptions.executablePath = candidate.executablePath;
      browser = await chromium.launch(launchOptions);
      browserLabel = candidate.label;
      break;
    } catch (error) {
      failures.push(`${candidate.label}: ${String(error?.message ?? error).split("\n")[0]}`);
    }
  }
  if (!browser) {
    throw new OrganizerError(
      "BROWSER_UNAVAILABLE",
      "未找到可用的 Chrome 或 Edge。请先安装一个 Chromium 系浏览器，或设置 PTA_BROWSER_CHANNEL / PTA_BROWSER_PATH。",
      { failures },
    );
  }

  let disconnected = false;
  browser.on("disconnected", () => {
    disconnected = true;
  });

  let context;
  try {
    context = await browser.newContext({
      locale: "zh-CN",
      viewport: { width: 1280, height: 860 },
    });
    const page = await context.newPage();
    await page.goto("https://pintia.cn/auth/login", {
      waitUntil: "domcontentloaded",
      timeout: 60000,
    });
    onReady?.({ browser: browserLabel, url: page.url() });

    const deadline = Date.now() + timeoutMs;
    let lastChecked = "";
    let lastError = null;
    while (Date.now() < deadline && !disconnected) {
      if (signal?.aborted) throw new OrganizerError("CANCELLED", "登录已取消");
      let cookies = [];
      try {
        cookies = await context.cookies();
      } catch (error) {
        lastError = error;
      }
      const header = cookieHeaderFromPlaywrightCookies(cookies);
      if (header && header !== lastChecked) {
        lastChecked = header;
        let ok = false;
        try {
          ok = await validateCookie(header);
        } catch (error) {
          lastError = error;
        }
        if (ok) return header;
      }
      await sleep(pollMs);
    }
    if (disconnected) {
      throw new OrganizerError("BROWSER_CLOSED", "登录窗口已关闭，登录未完成");
    }
    throw new OrganizerError(
      "LOGIN_TIMEOUT",
      "等待登录超时，请重试并在打开的浏览器窗口内完成 PTA 登录",
      lastError ? { cause: String(lastError.message ?? lastError) } : undefined,
    );
  } finally {
    if (context) await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}
