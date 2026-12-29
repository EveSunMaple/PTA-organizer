// Manual visual smoke test + screenshots. Usage: node scripts/ui-smoke.mjs [outDir]
import path from "node:path";
import fs from "node:fs";
import { chromium } from "playwright-core";
import { createTestEnv, loginAndSync } from "../examples/mock-pta.mjs";
import { startHttpServer } from "../lib/http-server.mjs";

const outDir = path.resolve(process.argv[2] ?? "ui-screenshots");
fs.mkdirSync(outDir, { recursive: true });

const env = await createTestEnv();
await loginAndSync(env);
const server = await startHttpServer({ service: env.service, port: 0, host: "127.0.0.1" });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const consoleErrors = [];

async function makeContext(viewport) {
  const context = await browser.newContext({ viewport, locale: "zh-CN", colorScheme: "light" });
  await context.route("**/*", async (route) => {
    const request = route.request();
    if (request.url().startsWith(server.url)) return route.continue();
    if (request.resourceType() === "image") {
      return route.fulfill({
        status: 200,
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120"><rect width="100%" height="100%" fill="#e8efe9"/><text x="16" y="68" font-size="18" fill="#42625a">示例图</text></svg>',
      });
    }
    return route.abort();
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => consoleErrors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  return { context, page };
}

async function shot(page, name, fullPage = true) {
  await page.screenshot({ path: path.join(outDir, name), fullPage });
  console.log("saved", path.join(outDir, name));
}

async function text(page, selector) {
  return (await page.locator(selector).first().innerText()).replace(/\s+/g, " ").slice(0, 140);
}

const { context, page } = await makeContext({ width: 1440, height: 1050 });
await page.goto(server.url + "/", { waitUntil: "domcontentloaded" });
await page.waitForSelector("h1");
console.log("overview h1:", await text(page, "h1"));
await page.waitForTimeout(200);
await shot(page, "01-overview-desktop.png");
console.log("overview overflow:", await page.evaluate(() => document.documentElement.scrollWidth - innerWidth));

await page.goto(server.url + "/#/sets", { waitUntil: "domcontentloaded" });
await page.waitForSelector("text=全部题目集");
await page.waitForTimeout(200);
await shot(page, "02-sets-desktop.png");
console.log("sets h1:", await text(page, "h1"));
console.log("set rows:", await page.locator("[data-set-check]").count());

await page.goto(server.url + "/#/sets/1001", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.querySelector("h1")?.textContent.includes("算法入门"));
await page.waitForTimeout(200);
await shot(page, "03-set-desktop.png");
console.log("set h1:", await text(page, "h1"));
console.log("problem rows:", await page.locator('[data-action="open-problem"]').count());

await page.locator('[data-action="open-problem"]').first().click();
await page.waitForSelector("#problem-dialog[open]");
await page.waitForSelector("#problem-dialog .md-body");
await page.waitForTimeout(650);
await shot(page, "04-problem-dialog.png", false);
console.log("problem dialog:", await text(page, "#problem-dialog h2"));
await page.evaluate(() => document.getElementById("problem-dialog").close());
await page.waitForTimeout(450);

await page.goto(server.url + "/#/search?q=" + encodeURIComponent("快速排序"), { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("找到"));
await page.waitForTimeout(500);
await shot(page, "05-search.png");
console.log("search result:", await text(page, "#view"));

await page.goto(server.url + "/#/types", { waitUntil: "domcontentloaded" });
await page.waitForSelector("text=题型索引");
await page.waitForTimeout(150);
await shot(page, "06-types.png");
console.log("type cards:", await page.locator('a[href^="#/types/"]').count());

await page.goto(server.url + "/#/ai", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("让 AI 直接读你的题库"));
await page.waitForTimeout(150);
await shot(page, "07-ai.png");

await page.goto(server.url + "/#/settings", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => document.body.innerText.includes("已连接 PTA"));
await page.waitForTimeout(150);
await shot(page, "08-settings.png");
console.log("settings heading:", await text(page, "h1"));
await context.close();

const mobile = await makeContext({ width: 390, height: 844 });
await mobile.page.goto(server.url + "/#/overview", { waitUntil: "domcontentloaded" });
await mobile.page.waitForSelector("h1");
await mobile.page.waitForTimeout(200);
await shot(mobile.page, "09-overview-mobile.png");
console.log("mobile overview overflow:", await mobile.page.evaluate(() => document.documentElement.scrollWidth - innerWidth));

await mobile.page.goto(server.url + "/#/sets/1001", { waitUntil: "domcontentloaded" });
await mobile.page.waitForFunction(() => document.querySelector("h1")?.textContent.includes("算法入门"));
await mobile.page.waitForTimeout(200);
await shot(mobile.page, "10-set-mobile.png");
console.log("mobile set overflow:", await mobile.page.evaluate(() => document.documentElement.scrollWidth - innerWidth));

await mobile.page.locator('[data-action="open-problem"]').first().click();
await mobile.page.waitForSelector("#problem-dialog[open]");
await mobile.page.waitForSelector("#problem-dialog .md-body");
await mobile.page.waitForTimeout(650);
await shot(mobile.page, "11-problem-mobile.png", false);
await mobile.context.close();

console.log("console errors:", JSON.stringify(consoleErrors, null, 2));
if (consoleErrors.length) process.exitCode = 1;
await browser.close();
await server.close();
await env.cleanup();
