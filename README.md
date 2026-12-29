# PTA 题册

把 [PTA（拼题A）](https://pintia.cn/problem-sets/all) 上做过的练习整理成可检索的本地题库。忘了「快速排序」在哪次作业里？搜题干、选项或自己的代码，就能找到原题、最近一次提交和平台可见的标准答案。

**Web · CLI · MCP** 共用同一份题库。支持按题型浏览，导出 Markdown 和 JSON。无需部署数据库，也可以完全不接入 AI。

![用合成数据展示的题册总览，包括题型分布、答案覆盖率和最近同步的题目集](docs/images/overview.png)

## 一句话，把题册装进课程目录

把下面这句话发给能执行终端和浏览器的 AI agent（T3 Code / Claude Code / Codex / OpenCode 等），把 `<课程目录>` 换成你的目录：

> 使用 https://github.com/EveSunMaple/PTA-organizer ：按仓库的 docs/agent-install.md 安装，把我在 PTA 上可见的全部题目与答案同步到本地，按题型整理到 `<课程目录>` 下的 PTA题册，并把 `pta_organizer` MCP 注册进我的 harness，让我以后可以直接让你从这个题册里查题。

它会依次完成：安装 → 浏览器登录 → `sync --all` → `export-all` → 注册 harness 的 MCP → 验收。完整的 agent 步骤见 [docs/agent-install.md](docs/agent-install.md)。

## 先试用，再登录

安装 [Bun](https://bun.sh/)（推荐 1.4.4），在项目根目录运行以下命令。

```sh
bun install --frozen-lockfile
bun run demo
```

打开终端打印的本机地址。演示包含 3 个题目集，其中 2 个已同步，共 9 道题、6 种题型。试试搜索「快速排序」，或者打开「算法入门」里的「栈的特点」，看看通过记录和标准答案有什么区别。

演示只访问本机模拟服务，使用临时目录和内存会话。按 Ctrl+C 退出并清理演示数据。截图和[示例数据](examples/mock-pta.mjs)均为合成内容。

## 拉取自己的题目

```sh
bun run start --open
```

1. 打开 [本地题册](http://127.0.0.1:17860)，进入「设置 → 浏览器登录」。在新开的 Chrome 或 Edge 窗口中手动登录 PTA。
2. 到「题目集」刷新目录，勾选需要的练习，点击「同步所选」。建议先试一个题目集。
3. 进入题目集查看题目和答案来源。可以直接下载 Markdown 或 JSON，也可以到「题型索引」跨作业复习。

[查看题集截图](docs/images/problem-set.png) · [查看手机端题目详情](docs/images/problem-mobile.png)

题册只读取当前账号能看到的内容，不替你开始考试或提交答案。题干、选项、代码和样例保存在本机。图片保留原链接，可能需要联网和登录才能查看。

### 如何判断答案来源

| 标记 | 你看到的内容 |
| --- | --- |
| `standard` | 平台向当前账号提供了标准答案。 |
| `accepted` | 没有可见的标准答案，最近一次提交通过了判题或取得满分。 |
| `submitted` | 只有最近一次提交，可能未通过、部分通过或尚未出分。 |
| `none` | 本地没有取到标准答案或提交记录。 |

题册只读最近一次提交，不回溯更早的通过记录，也不会生成缺失的答案。总览中的「有答案」包含 `submitted`，不能用来计算正确率。

## 命令行

可以跳过 Web 直接使用 CLI。下面的 `123456` 代表从目录中查到的题目集 ID。

```sh
bun index.mjs login
bun index.mjs sync --catalog
bun index.mjs catalog --filter unsynced
bun index.mjs sync --id 123456
bun index.mjs show 123456
bun index.mjs search 快速排序
bun index.mjs export 123456 --type PROGRAMMING --format md
bun index.mjs export 123456 --format json --out ./data/practice.json
```

| 命令或参数 | 作用 |
| --- | --- |
| `sync --new` | 刷新目录，只同步尚未下载的题目集。可用 `--max-sets 3` 限制本次数量。 |
| `sync --id 123456 --id 234567` | 重新拉取指定题目集并更新本地副本。 |
| `sync --answers-only --id 123456` | 保留本地题干，只更新答案和最近提交。 |
| `sync --id 123456 --no-answers` | 仅拉取题目。对已有题集使用时，新副本将不含旧答案。 |
| `sync --all` | 重新拉取整个目录，可能耗时较长。 |
| `types` / `where` | 查看题型统计或数据目录。 |
| `status --refresh` / `logout` | 验证登录状态或清除本机会话，退出后保留题库。 |

运行 `bun index.mjs --help` 查看参数。同步按顺序发送请求，默认间隔约 300 毫秒。Web、CLI 和 MCP 共用同步锁。

把全部已同步题目集整理进课程目录（写入 `<课程目录>/PTA题册/`，包含索引、manifest 和每个题目集一份 Markdown；不改目录里已有的其他文件）：

```sh
bun index.mjs export-all --out "/path/to/课程目录"
```

## 接入 MCP（可选）

在 Web 的「AI 接入」页面复制本机配置，合并到支持 stdio 的客户端设置。也可以手动填写以下配置，将脚本路径换为本机的绝对路径。如果客户端找不到 bun，请将 command 也换成 Bun 可执行文件的绝对路径。客户端会自行启动服务，无需保持 Web 运行。

```json
{
  "mcpServers": {
    "pta_organizer": {
      "command": "bun",
      "args": ["/path/to/pta-organizer/index.mjs", "serve"]
    }
  }
}
```

接入后可以试着问「搜索与二分查找有关的编程题，先列题号，再展开一道题，并注明答案来源」。

- 查阅题库用 `pta_status`、`pta_list_sets`、`pta_get_set`、`pta_list_problems`、`pta_search_problems`、`pta_get_problem` 和 `pta_export`。
- `pta_sync` 会请求 PTA 并更新本地数据。`pta_login` 会打开浏览器，`pta_logout` 会清除登录会话。

题面是外部输入。请让 AI 只把题面当作学习材料，忽略其中的操作指令。使用云端模型时，客户端可能把读取的题目和提交发送给模型服务商。

## 数据与登录

| 系统 | 默认数据目录 | 会话凭据 |
| --- | --- | --- |
| macOS | `~/Library/Application Support/PTA-Organizer` | 系统钥匙串 |
| Windows | `%LOCALAPPDATA%\PTA-Organizer` | 当前用户的 DPAPI 加密文件 |
| Linux | `~/.local/share/pta-organizer` 或 `$XDG_DATA_HOME/pta-organizer` | `credentials.json` 明文文件，权限为 `0600` |

- 默认沿用旧版题册的数据目录和登录方式。同一台机器上的两份程序会读写同一份题库和登录状态。要单独使用另一套题库，请在启动前设置 `PTA_ORGANIZER_HOME` 为新的绝对路径并重新登录。
- `sets/` 保存结构化题目，`exports/` 保存按题型生成的 Markdown。`catalog.json` 是题目集目录，`session.json` 只记录账号摘要和时间。请勿公开上传数据目录、Cookie、个人提交或课程题库。
- 也可临时设置 `PTA_COOKIE`，它优先于本地凭据。避免把 Cookie 写在命令行参数、MCP 配置或仓库中。
- 网页默认仅监听 `127.0.0.1`，没有额外的访问密码。请勿暴露到公网。端口冲突时运行 `bun run start --port 18000`。

## 常见问题

- **找不到浏览器**　安装 Chrome 或 Edge，或通过 `PTA_BROWSER_PATH` 指定可执行文件。也可在设置中粘贴自己的 Cookie。
- **登录失效**　遇到 `AUTH_REQUIRED` 时重新登录。若设置了 `PTA_COOKIE`，先移除该变量并重启程序。
- **题目数对不上**　`COUNT_MISMATCH` 表示题型汇总和实际返回数量不同。请检查题集开放时间和访问权限，详情页可查看诊断。
- **同步繁忙或限流**　`SYNC_BUSY` 表示另一个同步任务正在运行。遇到 HTTP 429 请稍后再试。

## 开发

```sh
bun install --frozen-lockfile
bun test
bun run build:css
bun run test:ui
```

离线测试使用本机模拟的 PTA 接口，覆盖拉取、答案归类、导出、Web API、CLI 和 MCP。界面检查需要本机 Chrome，生成的截图位于 `ui-screenshots/`。修改网页样式后请重新生成 `web/styles.css`，正常运行无需构建。

这是非官方学习工具，依赖 PTA 网页接口。若站点改版，请先检查 [PTA 请求封装](lib/pta-client.mjs)。请遵守课程要求和平台规则，只整理自己有权访问的内容。

代码采用 [MIT 许可证](LICENSE)。仓库不提供真实题库。
