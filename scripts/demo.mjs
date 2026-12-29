import { createTestEnv, loginAndSync, makeFixture } from "../examples/mock-pta.mjs";
import { startHttpServer } from "../lib/http-server.mjs";

// The test fixture normally exercises remote image URL conversion. Keep the
// interactive demo offline even when the user opens the illustrated problem.
const fixture = makeFixture();
fixture.problems["1001"].MULTIPLE_CHOICE[0].content = "<p>下面哪个复杂度增长最快？</p>";
const env = await createTestEnv({ fixture });
let server;
try {
  await loginAndSync(env);
  server = await startHttpServer({ service: env.service, demo: true, port: 0 });
  console.log(`PTA 题册 · 离线演示  ${server.url}`);
  console.log("试试搜索「快速排序」，或打开「算法入门」查看答案来源。按 Ctrl+C 退出并清理示例数据。");
  await new Promise((stop) => {
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
} finally {
  await server?.close();
  await env.cleanup();
}
