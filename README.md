# Kener 状态页 · Dopame OS 迁移版

把 [Kener](https://github.com/kener-community/kener) 的状态页能力迁到 Dopame OS：一个 Dopame 应用，
界面、后端、数据全在应用里，不套任何远程网页，装到干净的 Dopame OS 上就能跑。

## 这次做到的事

| 核心功能 | 在哪里用 |
| --- | --- |
| 管理员登录 | 「管理」标签页，默认 `admin` / `admin123`（登录后可改） |
| 新建对测试接口的 HTTP 监控 | 「管理 → 新建监控」，可选内置测试接口，也可填外网 / 本机地址 |
| 状态页显示可用率 | 「状态页」标签页，24 小时 / 7 天 / 30 天可用率与每次检测的条形图 |
| 登记一次故障并在状态页显示 | 「管理 → 登记一次故障」，状态页故障记录立即出现，可标记恢复 |

## 为什么这样打包

- **一个 `fetch` 后端**：Dopame 应用的后端不开 TCP 端口，运行时把同源请求直接交给
  `server.ts` 导出的 `fetch`。页面、JSON 接口、内置测试接口全走这一个处理器。
- **页面只有应用的本地文件**：运行时不允许从别的源 `import` ES 模块，所以页面脚本由后端
  直接内联进 HTML 返回，CSS 由 `/app.css` 提供。
- **监控自己的接口不走网络**：内置测试接口在本进程里被调用（`server/self.ts`），
  因为后端根本没有端口可连；外网地址才用 `fetch`。
- **数据落在应用数据目录**：`$XDG_DATA_HOME/acde/apps/kener-status/data.json`，
  关掉应用再打开，监控、检测记录、故障都还在。

## 内置测试接口

应用自带四个接口，干净机器上也能演示监控：

| 地址 | 行为 |
| --- | --- |
| `/api/_target/stable` | 始终 200 |
| `/api/_target/flaky` | 每分钟有 20 秒返回 503 |
| `/api/_target/fail` | 始终 503 |
| `/api/_target/slow` | 约 1.2 秒后 200 |

## 目录

```
acde.config.jsonc   应用清单：entry "/"（后端渲染页面）、backend server.ts
server.ts           后端入口：路由、鉴权、监控/故障接口、内置测试接口
server/store.ts     数据存储（data.json，原子写入）
server/checker.ts   定时检测、可用率聚合、故障自动开闭
server/targets.ts   内置测试接口
server/self.ts      本进程内调用自己的接口
ui/page.html        页面外壳
ui/app.css          样式
ui/app.js           前端逻辑（状态页 / 管理页）
e2e/status.e2e.ts   四条核心功能的端到端测试
```

## 开发

```sh
bun install
acdev dev          # 打开应用窗口，改代码自动刷新
acdev test         # 跑 e2e/status.e2e.ts
acdev check --platform linux
acdev build        # 产出 .acde/
```

`acdev test` 需要 Bun；项目本身也按 Bun 1.4+ 运行。
