# BOSS 职位整理助手

> Windows 11 本机运行的 BOSS 直聘职位信息辅助整理工具。独立 WebView2 窗口复用真实登录态，Node.js 负责业务逻辑，SQLite 去重，按城市导出 JSON。

**当前状态：v0.6.6 / Round 25 可运行。** 侧栏新增“清理设备指纹”：退出登录、清空 WebView2 配置/缓存/localStorage/IndexedDB 后自动重启；职位库保留，网络/IP 不变。

![控制台](docs/assets/round2-ui.png)

> 注：截图中第二张表格使用 3 条演示数据展示筛选和勾选 UI；真实采集需要你扫码登录后执行，当前未登录环境的接口返回 37/35。

---

## 1. 它解决什么问题

BOSS 直聘的职位信息适合按城市、关键词、薪资、经验、学历逐层筛选。手动复制岗位既慢又容易漏。本工具把流程收敛为：

1. 在工具的独立 WebView2 窗口里扫码登录（不碰日常 Edge/Chrome 数据）；
2. 打开即自动采集：省份（全部城市）或城市 + 关键词，页数默认全部；
3. 工具按限速在后台轮转更新列表和详情，你随时筛选查询；
4. 导出 JSON 给别人，或导入别人分享的 JSON，按 `job_id` 自动去重。

## 2. 清理设备指纹

侧栏“操作”里有一键清理：

1. 关闭 BOSS 窗口并退出登录；
2. 删除 `%LOCALAPPDATA%\BossJobHelper\WebView2`（Cookie、localStorage、IndexedDB、缓存、GPU cache、Local State）；
3. 自动重启，生成全新的 WebView2 配置；
4. 职位库 `data\boss_jobs.db` 不动。

只能重置浏览器侧设备标识；**IP/网络环境不会改变**，也不能保证绕过平台风控。清理后需要重新扫码登录。

### 列表 / 详情节奏

控制台“采集节奏”分两行，均可保存并持久化：

- 列表：请求间隔 3–6 秒，城市之间暂停 20 秒（省份巡检/基础模式生效）；
- 详情：每批 5 条，间隔 5–9 秒，批次间隔 5 分钟。


**只读、可见、本机运行。** 不自动打招呼、不投递、不发消息。按用户明确要求，保存列表页展示的招聘者昵称/头衔/活跃状态，仅用于本地识别与拉黑；不采集联系方式、头像或候选人信息。

---

## 4. 环境要求

- Windows 10/11 x64（本项目在 Windows 11 验证）
- Node.js **≥ 22.13**（推荐 24 LTS；`node:sqlite` 内置）
- Microsoft Edge WebView2 Runtime（Win11 通常自带；缺失时按提示安装 Evergreen Runtime）
- 无需管理员权限；无需云 API；无需代理池

---

## 5. 快速开始（源码运行）

```powershell
cd boss-job-helper
npm install
npm run doctor
npm start
```

首次启动会：

1. 创建独立的 `%LOCALAPPDATA%\BossJobHelper\WebView2` 配置目录；
2. 打开“控制台”和“BOSS直聘 · 登录与采集窗口”两个 WebView2 窗口；
3. 在 BOSS 窗口里扫码登录；
4. 回控制台确认监控条件（默认已有一条；可改成自己省份/城市），自动采集默认已开启。

未登录时接口返回 `code=37` 是正常的：闸门会冷却并弹出 BOSS 窗口，登录后点“我已验证，继续”即可。安装版首次运行会默认写入开机自启。

> 如果当前环境禁止把 WebView2 数据写到 `%LOCALAPPDATA%`（例如受限沙箱/企业策略），设置一个可写目录：
>
> ```powershell
> $env:BOSS_HELPER_HOME = "D:\BossJobHelperData"
> npm start
> ```
>
> 该目录下会生成 `data/`、`logs/`、`WebView2/`、`exports/`。

---

## 6. 目录与数据

```text
boss-job-helper/
├── src/
│   ├── main.js              # 启动、单实例、CDP 环境变量、打包入口
│   ├── app.js               # 双窗口、状态、生命周期
│   ├── cdp_bridge.js        # CDP WebSocket + 页面上下文 fetch
│   ├── boss_session.js      # 登录/列表接口体检
│   ├── collector_basic.js   # 阶段一列表采集 + SQLite upsert
│   ├── collector_detail.js  # 阶段二详情补全 + 限速/停止
│   ├── detail_parser.js     # 详情接口字段/HTML 清洗
│   ├── export.js            # 按城市导出 + 80MB 拆分
│   ├── job_query.js         # 本地职位筛选/分页/详情
│   ├── boss_api.js          # 城市码、URL、响应分类、薪资解析
│   ├── time.js              # 本地时区 ISO 时间
│   ├── db.js                # node:sqlite
│   ├── ui_server.js         # 127.0.0.1 控制台 HTTP + 令牌
│   ├── config.js
│   ├── paths.js
│   ├── logger.js
│   ├── runtime_check.js
│   ├── single_instance.js
│   └── net.js
├── ui/                      # 控制台（无框架、离线）
├── schema/init.sql
├── config/settings.json
├── data/city_codes.json     # 374 个 BOSS 城市码
├── scripts/
│   ├── doctor.js
│   ├── init-db.js
│   └── build.js
├── test/
├── docs/
└── package.json
```

运行数据默认在：

```text
%LOCALAPPDATA%\BossJobHelper\
├── data\boss_jobs.db
├── exports\
├── logs\app-YYYYMMDD.log
├── runtime\app.lock / runtime.json
└── WebView2\           # 独立 profile，含登录态，勿手动复制
```

**不会读写** 日常 Edge/Chrome 的 profile、Cookie、密码库。


## 7. 配置

`config/settings.json` 是唯一配置入口。关键项：

| 键 | 默认 | 说明 |
|---|---|---|
| `cdp.preferredPort` | 9333 | CDP 优先端口，占用时在 `portRange` 内顺延 |
| `boss.defaultPages` / `maxPages` | 3 / 3 | 默认/最大页数 |
| `boss.pageSize` | 30 | 列表每页 |
| `rateLimit.listMinDelayMs` | 2000 | 列表页间隔下限 |
| `rateLimit.detailMinDelayMs` / `detailMaxDelayMs` | 2500 / 4500 | 详情随机间隔 |
| `rateLimit.maxDetailRequestsPerRun` | 500 | 单次详情上限 |
| `risk.stopOnCode37` | true | code=37 暂停并提示登录 |
| `export.splitAtBytes` | 80 MB | 导出拆分阈值 |
| `export.hardLimitBytes` | 100 MB | 单文件硬上限 |

---

## 8. 构建 exe

```powershell
npm run build:installer   # exe + portable zip + NSIS 安装包
npm run build             # 只出 exe + zip（默认 Console 子系统，便于看错误）
npm run build:gui         # 可选：Windows GUI 子系统，不弹控制台
npm run build -- --out-dir=dist-next   # exe 正在运行时输出到新目录，避免 EPERM
```

产物：

```text
dist\ 或 dist-next\
├── BossJobHelper.exe
├── BossJobHelper-Setup-0.6.6.exe   # NSIS 安装包（双击即装）
├── native\webview2-host.exe
├── native\WebView2Loader.dll
├── run-debug.cmd              # 双击排错：显示退出码和日志路径
├── install.ps1                # 可选：PowerShell 便携安装
├── uninstall.ps1              # 可选：PowerShell 卸载
└── boss-job-helper-portable-win-x64.zip
```

`native/` 必须与 exe 同层；不要只复制 exe。打包后脚本会自动执行 `BossJobHelper.exe --self-test`，检查快照内资源、`node:sqlite`、native host 和 config。

**默认使用 Console 子系统**。之前为了“不弹黑色控制台”改成 GUI 子系统，但在部分环境/杀软/无控制台启动场景下，双击失败时没有任何可见错误。现在默认保留控制台，并在 `dist` 放置 `run-debug.cmd`：双击它可以看到退出码、`logs\app-*.log` 和 `logs\boot.log` 路径。确认稳定后可用 `npm run build:gui` 去掉控制台。

安装（无需管理员）：

```powershell
# 方式一：NSIS 安装包（推荐）
.\BossJobHelper-Setup-0.6.6.exe

# 方式二：PowerShell 便携安装
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Desktop
```

### 控制台端口

控制台默认使用随机空闲端口，实际值在数据目录的 `runtime\runtime.json`（字段 `uiPort`）和启动日志里。外部脚本不要硬编码端口，读这个文件即可。

---

## 9. 常用命令

```powershell
npm start                  # 启动
npm run doctor             # 环境体检
node scripts/doctor.js --cdp   # 实测窗口 + CDP
npm run init-db            # 初始化/检查 SQLite
npm test                   # 单元测试（默认跳过真实 CDP）
$env:BOSS_HELPER_INTEGRATION="1"; npm test   # 含真实 WebView2 CDP
npm run build              # 打包 exe + zip（Console 子系统，便于看错误）
npm run build:installer    # 追加 NSIS 安装包 Setup.exe
npm run import:legacy -- --source ..\boss-jobs   # 合并历史抓取数据
npm run build:gui          # 打包无控制台版本
node src/main.js --self-test   # 不开窗口，检查资源/模块
dist\run-debug.cmd         # 双击 exe 无反应时，用它看退出码和日志
```

---

## 10. 故障排查

### 10.0 双击 exe 没反应

先双击 `dist\run-debug.cmd`，它会：

- 显示进程退出码；
- 提示 `%LOCALAPPDATA%\BossJobHelper\logs\app-*.log`；
- 提示 `%LOCALAPPDATA%\BossJobHelper\logs\boot.log`。

`boot.log` 在 config/WebView2/数据库初始化之前写入，即使主日志没来得及创建也能看到启动到哪一步。若 exe 被 SmartScreen/杀软拦截，`run-debug.cmd` 通常会显示“找不到文件”或退出码非 0。

### 10.1 “Failed to create WebView2 Controller”

WebView2 无法在指定的 `userDataFolder` 创建控制器。常见原因：

- 目录不可写，或被企业策略/沙箱限制；
- 目录位于受限的 `%TEMP%`；
- 安全软件拦截 `msedgewebview2.exe`。

处理：设置 `BOSS_HELPER_HOME` 到普通可写目录，退出安全软件对该目录的拦截，重启工具。`npm run doctor --cdp` 会实际验证。

### 10.2 `code=37` / `code=35`

- `37`：登录态失效或环境校验未通过。UI 会暂停并提示重新登录；**不自动刷新 token、不重试**。
- `35`：IP 地址存在异常行为。UI 会按风控停止，避免继续请求。

如果扫码登录后仍持续出现 `37/35`，说明当前页面上下文的注入式 fetch 被平台判定为异常。此时不要连续重试。可在进入 Round 3 前讨论启用“被动旁听页面自身搜索请求”的兼容模式（CDP `Network` 域），它仍然不绕过验证、不直连 BOSS，但需要你确认是否接受对“必须由我们主动 fetch”的硬约束做校准。

### 10.3 CDP 端口不可用

- 确认没有被其他程序占用：`npm run doctor` 会显示实际端口；
- 确认安全软件没有拦截 `webview2-host.exe` / `msedgewebview2.exe`；
- 启动日志会输出 `CDP 端点可用` 或 `CDP 调试端口不可用`。

### 10.4 单实例锁

异常退出后若提示“已在运行”，确认没有窗口后删除：

```text
%LOCALAPPDATA%\BossJobHelper\runtime\app.lock
```
---

## 14. 参考与致谢

- [webview-node](https://www.npmjs.com/package/webview-node)（MIT）：WebView2 原生宿主。
- [Microsoft WebView2 文档](https://learn.microsoft.com/microsoft-edge/webview2/)：`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` / `remote-debugging-port`。
- [eatmoreduck/boss-zhipin-scraper](https://github.com/eatmoreduck/boss-zhipin-scraper)（MIT）：BOSS 列表接口、城市码、`code=37` 与 CDP 风险经验参考；本项目未复制其绕过逻辑。
- `data/city_codes.json` 来自上述项目的公开城市码表（374 个城市），仅用于本地城市名 → 9 位城市码映射。

---

