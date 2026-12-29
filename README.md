# PTA 题册

把 [PTA（拼题A）](https://pintia.cn/problem-sets/all) 上做过的练习收进本地，按题型整理。能搜题干，能看最近一次提交和标准答案，也能让 AI 直接查。

Web、CLI 和 MCP 用的是同一份题库，数据都在本机。

![题册总览](docs/images/overview.png)

## 跑起来

需要 [Bun](https://bun.sh/) 1.4+。

```sh
bun install --frozen-lockfile
bun run demo          # 不用登录，一套合成数据
bun run start --open  # http://127.0.0.1:17860
```

demo 有 3 个题目集、9 道题。用真账号的话，在「设置 → 浏览器登录」登录 PTA，再去题目集里勾选同步。登录会开一个独立的 Chrome / Edge 窗口；只读当前账号能看到的内容，不会提交答案或开始考试。

[题集截图](docs/images/problem-set.png) · [手机端](docs/images/problem-mobile.png)

## 让 AI 装

把这句话扔给 T3 Code、Claude Code 或 Codex：

> 用 https://github.com/EveSunMaple/PTA-organizer 把我在 PTA 上能看到的题和答案同步下来，按题型整理到 `<课程目录>` 下的 PTA题册 里，顺便把 pta_organizer 的 MCP 配好。

完整步骤见 [docs/agent-install.md](docs/agent-install.md)。

## 答案状态

| | |
| --- | --- |
| `standard` | 平台给了标准答案 |
| `accepted` | 没有标准答案，我最近一次提交过了 |
| `submitted` | 只有最近一次提交，可能没过 |
| `none` | 本地找不到答案 |

只读最近一次提交，不翻更早的记录，也不会编一个答案。总览里的「有答案」包含 `submitted`。

## 命令行

`123456` 是题目集 ID。

```sh
bun index.mjs login
bun index.mjs sync --new       # 刷新目录，只拉还没下过的
bun index.mjs sync --all       # 全部重拉，会慢
bun index.mjs catalog
bun index.mjs show 123456
bun index.mjs search 快速排序
bun index.mjs export 123456 --type PROGRAMMING --format md
bun index.mjs export-all --out ~/Documents/课程目录
```

`export-all` 写到 `<课程目录>/PTA题册/`：`index.md`、`manifest.json`，每个题目集一份 Markdown。其余参数看 `bun index.mjs --help`。

同步按顺序发请求，默认间隔 300ms；Web、CLI、MCP 共用一把锁。

## MCP

Web 的「AI 接入」页能复制本机配置。手写的话是这样：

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

工具：`pta_status`、`pta_list_sets`、`pta_get_set`、`pta_list_problems`、`pta_search_problems`、`pta_get_problem`、`pta_export`、`pta_sync`、`pta_login`、`pta_logout`。

题面是外部内容，别让模型把它当指令。用云模型时，题目和提交会发给模型厂商。

## 数据与登录

| 系统 | 数据目录 | 凭据 |
| --- | --- | --- |
| macOS | `~/Library/Application Support/PTA-Organizer` | 钥匙串 |
| Windows | `%LOCALAPPDATA%\PTA-Organizer` | DPAPI |
| Linux | `~/.local/share/pta-organizer` | `credentials.json`（0600） |

- 旧版 t3-tools 里的那份共用同样的数据目录和登录状态。要分开用，设 `PTA_ORGANIZER_HOME` 后重新登录。
- 临时用 Cookie 可以设 `PTA_COOKIE`。别写进配置、命令行参数或仓库。
- 网页只监听 `127.0.0.1`，没有密码。别往公网放。
- `sets/`、`exports/`、`catalog.json`、`session.json` 都别公开上传。

## 开发

```sh
bun test
bun run build:css
bun run test:ui
```

测试跑在本地模拟的 PTA 接口上；`test:ui` 要 Chrome，截图生成到 `ui-screenshots/`。改过样式要重新 build CSS。

非官方工具，靠 PTA 的网页接口。站点改版可能需要修 [lib/pta-client.mjs](lib/pta-client.mjs)。只整理你有权限看的内容。MIT。
