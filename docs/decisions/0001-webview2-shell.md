# ADR 0001：WebView2 壳层选型（webview-node vs Tauri）

- 状态：Accepted
- 日期：2026-11-30
- 决策人：项目维护者
- 相关：Round 1

## 背景

需求要求：

- 独立 Windows 桌面窗口，WebView2 承载；
- Node.js 承载业务逻辑；
- 独立 User Data Folder，复用用户真实登录态；
- 通过 CDP 在页面上下文执行同源 `/wapi/` fetch；
- 可编译为体积尽可能小的 exe；
- 不选 Electron。

候选：

1. `webview-node@0.1.5`：C++ 原生 host + WebView2，Node 通过 stdio JSON 通信；
2. Tauri v2：Rust 窗口 + WebView2，Node.js sidecar；
3. Electron：自带 Chromium，排除。

## 决策

**采用 `webview-node`。** 前提是它能暴露 CDP 调试端口。

验证结果：包本身没有 `AdditionalBrowserArguments` 参数，但 WebView2 Runtime 支持通过环境变量传入：

```text
WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333
```

在 `require('webview-node')` 和创建窗口之前设置，实测：

- `GET http://127.0.0.1:9333/json/version` 返回 `Edg/158.0.4370.45`；
- `/json/list` 同时看到控制台和 BOSS 两个 page target；
- Node WebSocket 连接页面 target 后，`Runtime.evaluate` 可执行页面上下文 `fetch`。

因此 Round 1 不切换到 Tauri。

## 备选方案与取舍

### Tauri v2 壳

优点：

- 窗口/安装包小（Rust 二进制通常几 MB 起）；
- 官方支持 `additionalBrowserArgs`；
- 未来可做更正规的安装器/签名。

缺点：

- 需要 Rust 工具链和 sidecar 打包；
- Node 业务逻辑要通过 stdio/本地 HTTP 与 Rust 通信，多一层桥；
- 与现有 `webview-node` 的构建链完全不同，切换成本高；
- 若静默切换，同一份源码可能产出行为不同的 exe。

### 不用 Electron

包体 100–200MB，与“体积尽可能小”冲突；且本项目只需要一个 WebView2 容器。

## 回退条件

满足任一条件时，维护者应评估 Tauri 壳：

1. 启动时窗口可创建，但 CDP `/json/version` 持续不可用；
2. `webview-node` 的 native host 在新 WebView2 Runtime 下出现不可修复的兼容问题；
3. 需要更正规的安装器/签名/自动更新，而 `pkg` 方案无法满足。

**不自动切换。** 运行时报 `CDP_UNAVAILABLE`，doctor 给出诊断；由维护者显式选择 `--shell tauri` 构建。

## 切换时的改动范围

| 模块 | 是否改动 | 说明 |
|---|---|---|
| `src/cdp_bridge.js` | 否 | 仍连 `127.0.0.1:PORT` |
| `src/boss_session.js` | 否 | 不依赖窗口实现 |
| `src/db.js` / `src/export.js` | 否 | 业务逻辑不变 |
| `src/ui_server.js` / `ui/` | 否 | 控制台不变 |
| `src/main.js` | 是 | 壳层选择、sidecar 启动 |
| 新增 `src/shell/tauri/` | 是 | 窗口创建、`additionalBrowserArgs`、sidecar 通信 |
| `scripts/build.js` | 是 | `cargo tauri build` + sidecar 打包 |
| `README` / 安装文档 | 是 | 依赖 Rust、构建步骤、体积数据 |

Tauri 配置示例（仅示意）：

```json
{
  "app": {
    "windows": [
      {
        "label": "boss",
        "title": "BOSS直聘 · 登录与采集窗口",
        "url": "https://www.zhipin.com/web/user/?ka=header-login",
        "additionalBrowserArgs": "--remote-debugging-port=9333"
      }
    ]
  }
}
```

注意：不同 browser args 的 WebView 必须使用不同 data directory；sidecar 仍需用独立 User Data Folder。

## 后果

- 正向：体积小、业务逻辑纯 Node、构建链简单；Round 1 实测 CDP 可用。
- 负向：依赖社区 native host；`webview-node` 的维护状态/兼容性需要持续关注；CDP 调试端口是本机攻击面，退出即关闭。
- 监控：每轮启动时 `doctor` 验证 CDP；若连续两轮出现 `CDP_UNAVAILABLE`，启动 ADR 复审。
