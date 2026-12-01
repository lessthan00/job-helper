# BOSS 职位整理助手

> Windows 11 本机运行的 BOSS 直聘职位信息辅助整理工具。独立 WebView2 窗口复用真实登录态，Node.js 负责业务逻辑，SQLite 去重，按城市导出 JSON。

**当前状态：v0.6.3 / Round 22 可运行。** 控制台只剩一页：持续采集 + 本地职位 + 导出/导入。手动采集、采集进度、接口体检已移除；首次运行默认开启自动采集，安装版默认写入开机自启；导出的 JSON 可在另一台机器/另一个人导入并按 `job_id` 去重合并。

![控制台](docs/assets/round2-ui.png)

> 注：截图中第二张表格使用 3 条演示数据展示筛选和勾选 UI；真实采集需要你扫码登录后执行，当前未登录环境的接口返回 37/35。

---

## 1. 它解决什么问题

BOSS 直聘的职位信息适合按城市、关键词、薪资、经验、学历逐层筛选。手动复制岗位既慢又容易漏。本工具把流程收敛为：

1. 在工具的独立 WebView2 窗口里扫码登录（不碰日常 Edge/Chrome 数据）；
2. 打开即自动采集：省份（全部城市）或城市 + 关键词，页数默认全部；
3. 工具按限速在后台轮转更新列表和详情，你随时筛选查询；
4. 导出 JSON 给别人，或导入别人分享的 JSON，按 `job_id` 自动去重。

**只读、可见、本机运行。** 不自动打招呼、不投递、不发消息。按用户明确要求，保存列表页展示的招聘者昵称/头衔/活跃状态，仅用于本地识别与拉黑；不采集联系方式、头像或候选人信息。

---

## 2. 已完成能力（Round 1–10）

| 能力 | 状态 | 说明 |
|---|---|---|
| 独立 WebView2 窗口 | ✅ | `webview-node` C++ host + 独立 `userDataFolder` |
| 控制台 + BOSS 双窗口 | ✅ | 同一私有 profile，共享登录态；CDP 一个端口两个 target |
| CDP 连接 | ✅ | `--remote-debugging-port`，Node 只连 `127.0.0.1` |
| 页面上下文 fetch | ✅ | 在 BOSS 页面里执行 `fetch('/wapi/...')`，不从 Node 直连 BOSS |
| 登录态体检 | ✅ | 未登录实测 HTTP 200 + `code=37`；风控实测 `code=35` 正确停止 |
| 持续采集 | ✅ | 默认开启；省份/城市条件，自动轮转列表 + 详情 |
| 数据共享 | ✅ | 导出 JSON 给对方，导入按 job_id 去重合并 |
| 省份范围 | ✅ | 34 省 / 372 城市；按 cursor 逐城市续跑 |
| 请求闸门 | ✅ | 全部 `/wapi` 串行；列表 2.8–4.8s、详情 5–9s；小时/天预算 |
| 风控冷却 | ✅ | 37/35 指数退避（5→60 分钟），持久化，重启不丢 |
| 验证弹窗 | ✅ | 37/35/HTML 验证页时自动聚焦 BOSS 窗口 + 控制台横幅 |
| 开机自启 | ✅ | HKCU Run + `--autostart`，窗口最小化到任务栏 |
| SQLite 去重/增量 | ✅ | `job_id` 主键 upsert；保留 `first_seen_at`，更新 `last_checked_at` |
| 招聘者展示信息 | ✅ | `boss_name` / `boss_title` / `boss_active` 独立表保存，用于识别与拉黑 |
| 本地筛选 | ✅ | 关键词、公司、薪资区间、经验、学历；分页 |
| 阶段二详情补全 | ✅ | 详情 API、2.5–4.5 秒间隔、500 条上限、连续 3 次失败停止 |
| 详情查看 | ✅ | 表格“查看”弹窗显示 JD、福利、公司规模、招聘者 |
| 按城市导出 | ✅ | JSON，80MB 拆分，100MB 硬上限，每文件独立 meta |
| 增量导出 | ✅ | `last_export_at` + `first_seen_at` 只导出新职位 |
| 本地控制台 | ✅ | 令牌校验、CSP、无 CORS、只绑定 `127.0.0.1` |
| 环境体检 | ✅ | `npm run doctor`，`--cdp` 实测窗口 + CDP |
| exe 打包 | ✅ | `@yao-pkg/pkg`，默认 Console 子系统，`--gui` 可选 |
| 安装包 | ✅ | NSIS 安装包，按用户安装、保留数据；默认开机自启 |

### 持续采集怎么工作

1. 在「持续采集」面板选“按省份/按城市”，填关键词，页数保持“全部页”，点“加入自动采集”；
2. 打开“自动采集”开关，再把“开机自动启动”打开（建议用安装版）；
3. 省份条件会把每个城市依次跑一遍（列表全部页 → 详情批次），cursor 持久化，中断可续；
4. 所有请求经过闸门串行执行，**手动采集/体检也要排队**，不会再出现并发叠加；
5. 遇到 `code=37/35` 或验证页：立刻暂停、弹出 BOSS 窗口、控制台显示横幅；
   重新登录/完成验证后点“我已验证，继续”，或等冷却结束后的自动探测；
6. 数据持续写 SQLite，打开控制台即可按城市/关键词/薪资筛选，不需要等采集跑完。

防封号相关的默认参数：

| 项 | 默认 |
|---|---|
| 全局并发 | 1 |
| 列表间隔 | 2.8–4.8 秒 |
| 详情间隔 | 5–9 秒（批次 5 条，批间 5 分钟） |
| 列表/详情/体检小时预算 | 40 / 160 / 12 |
| 总小时/天预算 | 220 / 1400 |
| 37/35 冷却 | 5 分钟起指数退避，最长 60 分钟 |

### 已验证的环境

| 项 | 值 |
|---|---|
| Windows | Windows 11 |
| Node.js | v24.16.0 |
| WebView2 Runtime | 158.0.4370.45 |
| CDP | `Edg/158.0.4370.45`，Protocol 1.3 |
| SQLite | 3.53.0（Node 内置） |
| 打包目标 | `node22-win-x64` |

### Round 1 实测结论

- 两个 WebView2 窗口可共享同一个私有 profile，并同时出现在 `/json/list` 中；
- CDP WebSocket 可执行 `Runtime.evaluate`，`fetch` 在 `https://www.zhipin.com` 页面上下文发起；
- 未登录 profile 请求列表接口返回 **HTTP 200 + `code=37`（环境存在异常）**，UI 正确显示“需要登录”，不自动重试；
- 连续请求后 BOSS 返回 **`code=35`（IP 地址存在异常行为）**，UI 正确显示“触发风控”并停止；
- 退出时关闭窗口、CDP、SQLite，并清理解除单实例锁。

> 真实扫码登录后的 `code=0` 成功路径需要用户本人在 BOSS 窗口完成登录后验证。工具不会自动登录，也不会绕过验证码。

### Round 2 实测结论

- 阶段一采集 API 已打通：`POST /api/collect/start`、`POST /api/collect/cancel`、`GET /api/jobs`；
- 未登录时启动采集，第 1 次请求返回 `code=37`/`code=35`，任务进入 `login_required`/`risk_control` 并停止；
- 已用 mock CDP 响应验证 `code=0` 的一页写入：新增 1 条、`pagesDone=1`、`requests=1`，`raw_json` 不含招聘者字段；
- 招聘者昵称/头衔写入独立的 `job_recruiter` 表，空值不覆盖已有值；UI/接口返回 `boss_name`、`boss_title`、`boss_active`；
- 用 3 条演示数据验证 UI 筛选（薪资 10–20K 过滤后 1 条）、勾选 2 条、分页和“下一步”禁用/启用逻辑；
- 采集页间延迟强制 `Math.max(2000, listMinDelayMs)`，页数强制 `min(用户输入, maxPages)`。

### 阶段 API

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/collect/start` | 启动阶段一，返回任务快照（202） |
| POST | `/api/collect/cancel` | 停止当前采集 |
| POST | `/api/detail/start` | 对 `jobIds` 补全详情（202） |
| POST | `/api/detail/cancel` | 停止详情补全 |
| GET | `/api/jobs` | 本地筛选：`city/keyword/company/salary/experience/degree/page/pageSize` |
| GET | `/api/jobs/:id` | 单条职位 + JD/福利/招聘者 |
| POST | `/api/export` | 按城市导出；`city/mode/outputDir/queryCondition` |
| POST | `/api/export/choose-dir` | 打开系统目录选择框 |
| POST | `/api/export/open` | 打开导出目录 |
| GET | `/api/status` | 含 collection/detail/export 状态与最近日志 |

### Round 3–4 实测结论

- 详情 API 路径：`/wapi/zpgeek/job/detail.json?securityId=...`；解析 `zpData.jobInfo/jobDetail/brandComInfo/bossInfo`；
- **真实登录阶段一**：上海/Python/3 页返回 `code=0`，写入 90 条；列表复检 `code=0`、30 条；
- **真实详情**：第 1 条 `code=0`，JD 710 字、公司规模 100-499 人、招聘者“刚刚活跃”写入；第 2 条 `code=37` 立即停止；
- mock `code=0` 验证详情字段写入；
- 详情间隔 `2.5–4.5s`、单次上限 500、连续 3 次失败停止；
- 详情弹窗显示 JD、福利、公司规模、招聘者昵称/头衔；
- 导出实测：上海 3 条 → `上海_001.json`，meta 合法，包含招聘者字段和 JD；
- 拆分测试用 1200 字节阈值验证多文件；实际默认 80MB/100MB。

![详情弹窗](docs/assets/round3-detail-modal.png)

![按城市导出](docs/assets/round4-export.png)

详细验收见 [docs/REAL-RUN-2026-12-01.md](docs/REAL-RUN-2026-12-01.md)、[docs/ROUND-2.md](docs/ROUND-2.md)、[docs/ROUND-3.md](docs/ROUND-3.md)、[docs/ROUND-4.md](docs/ROUND-4.md)、[docs/ROUND-5.md](docs/ROUND-5.md)。

---

## 3. 技术选型

### 3.1 窗口：`webview-node`（已验证，不切 Tauri）

`webview-node@0.1.5` 用 C++ 原生 host 创建 WebView2 窗口，Node.js 通过 stdin/stdout 长度前缀 JSON 通信，API 类似 Electron。它只有约 3.2 MB 的 host + 164 KB loader，不打包 Chromium。

关键验证：**该包本身没有暴露 CDP 配置参数，但 WebView2 官方支持通过环境变量传入浏览器开关**：

```text
WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333
```

在 `require('webview-node')` 和创建窗口之前设置该变量，实测 CDP `/json/version` 与 `/json/list` 均可用。因此首选方案成立，Round 1 不切换到 Tauri。

> 安全取舍：只传 `--remote-debugging-port`，不传 `--remote-allow-origins=*`。Node 的 WebSocket 客户端不发送 Origin，实测可连接；这样浏览器页面无法随意连本地 CDP。

### 3.2 SQLite：Node 内置 `node:sqlite`

选择 `node:sqlite` 的 `DatabaseSync`，而不是 `better-sqlite3`：

- 不需要 `node-gyp` / Visual Studio Build Tools；
- 不需要预编译 `.node` 二进制，exe 打包更简单；
- 少一个原生依赖，安装包更小、迁移更稳；
- 本工具数据量是“几千条职位”级别，同步 API 足够。

要求 Node.js ≥ 22.13（内置 SQLite）；仓库按 Node 24 开发和验证。

### 3.3 打包：`@yao-pkg/pkg`

Electron 的 100–200 MB 包体与本项目“体积尽可能小”冲突，不选。使用 `@yao-pkg/pkg` 产出单文件 exe，外置 `webview2-host.exe` + `WebView2Loader.dll`。具体体积见下方“构建”一节（已回填实测值）。

### 3.4 回退决策树（重要）

```text
启动/doctor
  ├─ 能创建 WebView2 窗口？
  │    ├─ 否 → 检查 Runtime / UDF 权限 / 安全软件
  │    └─ 是
  │         ├─ CDP /json/version 可用？
  │         │    ├─ 是 → 使用 webview-node（当前方案）
  │         │    └─ 否 → 不静默切换；报 CDP_UNAVAILABLE，
  │         │          提示可用 Tauri 壳重新构建/运行
  │         └─ 窗口可创建但 CDP 始终不可用
  │              → 评估 Tauri 壳（Rust 只负责窗口 + WebView2，
  │                Node.js sidecar 继续跑业务逻辑）
  └─ 完全不支持 WebView2 → 提示安装 Evergreen Runtime
```

**是否自动切 Tauri：不自动。** 原因：Tauri 需要 Rust 工具链、WebView2 的 `additionalBrowserArgs` 配置和 sidecar 打包，构建链与 `webview-node` 不同；静默切换会让“同一份源码/同一个 exe”行为不一致，也会让体积、安装步骤和故障排查不可预期。正确做法是 `doctor`/启动时明确报告 `CDP_UNAVAILABLE`，由维护者选择 `--shell tauri` 构建。

若切换，代码改动范围：

| 模块 | 改动 |
|---|---|
| `src/main.js` | 启动器改为选择 shell；Tauri 模式启动 sidecar |
| 新增 `src/shell/` | Tauri 窗口创建、`additionalBrowserArgs`、sidecar stdio/HTTP 桥 |
| `src/cdp_bridge.js` | **不变**（仍连 `127.0.0.1:PORT`） |
| `src/boss_session.js` / `db.js` / `export.js` | **不变** |
| `ui/` | **不变** |
| 打包 | Tauri bundle + Node sidecar（或单文件 sidecar），体积/安装器重做 |

Tauri v2 的窗口配置支持 `additionalBrowserArgs`（`tauri.conf.json` 的 `app.windows[]`），Rust API 为 `WebviewWindowBuilder::additional_browser_args`；注意不同 browser args 的 WebView 必须使用不同 data directory。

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

SQLite 中：

```sql
jobs_basic(...)          -- 列表基本信息
jobs_detail(...)         -- JD / 福利 / 公司规模 / 招聘者活跃
job_recruiter(...)       -- boss_name / boss_title / boss_active
app_meta(...)            -- schema_version / last_export_at
```

招聘者信息独立放在 `job_recruiter`，不写入 `jobs_basic.raw_json`，删除职位时随外键级联删除；导出时按需带出。

### 合并历史抓取数据

如果之前用别的脚本跑过 `boss-jobs/` 这类目录（JSON + details + markdown），可以一次性并入当前库：

```powershell
npm run import:legacy -- --source ..\boss-jobs
# 或指定库：node scripts/import-legacy.js --source ..\boss-jobs --db <path>
```

规则：

- 历史数据的 `job_id` 是 16 位 hex，本工具用 `encrypt_job_id`；导入时自动按 `job_link` 里的 encrypt id 归一；
- 列表字段 + 详情 JD 合并写入 `jobs_basic` / `jobs_detail`；有 JD 的置 `detail_fetched=1`；
- 按 `job_id` 幂等 upsert，重复导入只更新；`first_seen_at` 取更早、`last_checked_at` 取更晚；
- 历史数据里的 `boss_name` 实际是公司名，因此不写入招聘者姓名，只保留头衔/活跃状态；
- 2026-12-01 实测：导入 895 条（含重复），新增 731，更新 164，最终 821 职位 / 630 详情。

### 两人共用：导出 / 导入

1. A 在“数据共享 · 导出 / 导入”里选择目录（城市留空 = 全部），点 **导出 JSON**；
2. 把生成的 `城市_001.json`（或整个目录）发给 B；
3. B 在自己的软件里点 **导入对方分享的 JSON**，可多选/分片；导入后自动刷新列表；
4. 去重规则：按 `job_id` upsert；重复职位只更新字段，不新增；`first_seen_at` 取更早、`last_checked_at` 取更晚；
5. 结果会显示“新增 / 更新 / 详情 / 跳过”，失败文件单独列出，不影响其他文件。

命令行导入（不打开窗口）：

```powershell
node scripts/import-json.js D:\share\成都_001.json
node scripts/import-json.js --dir D:\share\exports
```

---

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
├── BossJobHelper-Setup-0.6.3.exe   # NSIS 安装包（双击即装）
├── native\webview2-host.exe
├── native\WebView2Loader.dll
├── run-debug.cmd              # 双击排错：显示退出码和日志路径
├── install.ps1                # 可选：PowerShell 便携安装
├── uninstall.ps1              # 可选：PowerShell 卸载
└── boss-job-helper-portable-win-x64.zip
```

`native/` 必须与 exe 同层；不要只复制 exe。打包后脚本会自动执行 `BossJobHelper.exe --self-test`，检查快照内资源、`node:sqlite`、native host 和 config。

**默认使用 Console 子系统**。之前为了“不弹黑色控制台”改成 GUI 子系统，但在部分环境/杀软/无控制台启动场景下，双击失败时没有任何可见错误。现在默认保留控制台，并在 `dist` 放置 `run-debug.cmd`：双击它可以看到退出码、`logs\app-*.log` 和 `logs\boot.log` 路径。确认稳定后可用 `npm run build:gui` 去掉控制台。

**实测体积（2026-12-01，dist）**：

| 文件 | 体积 |
|---|---|
| `BossJobHelper.exe` | 57.1 MiB（59,938,318 bytes） |
| `native/webview2-host.exe` | 3.1 MiB（3,251,915 bytes） |
| `native/WebView2Loader.dll` | 161 KiB（164,704 bytes） |
| 安装后合计 | 60.4 MiB（63,354,937 bytes） |
| portable zip | 23.4 MiB（24,640,102 bytes） |
| **NSIS 安装包** | **16.2 MiB（16,996,990 bytes）** |

安装（无需管理员）：

```powershell
# 方式一：NSIS 安装包（推荐）
.\BossJobHelper-Setup-0.6.3.exe

# 方式二：PowerShell 便携安装
powershell -ExecutionPolicy Bypass -File .\install.ps1 -Desktop
```

NSIS 安装到 `%LOCALAPPDATA%\Programs\BossJobHelper`，创建开始菜单与可选桌面快捷方式；`Uninstall.exe` 只删程序，不删 `%LOCALAPPDATA%\BossJobHelper` 数据。

> 如果双击安装包后静默退出（退出码 2），先把它复制到桌面或下载目录再运行——本机工作区目录带宿主防护层，会拦截 NSIS 自解压；安装包本身在其他目录实测正常。

体积优化说明：

- 不打包 Chromium/Electron，复用系统 WebView2 Runtime（这部分是 0 字节）；
- SQLite 用 Node 内置 `node:sqlite`，不带 `better-sqlite3` 原生二进制；
- 只引入 `webview-node` 一个运行时依赖（host 3.1 MB）；
- pkg 层实测 GZip 59.9 MB / Brotli 59.3 MB / Zstd 59.8 MB，选 GZip（Brotli 仅小 1%，首启更慢）；
- NSIS 用 LZMA solid（64 MB 字典），把 60.4 MB 压到 16.1 MB，相当于解压后的 26.7%；
- 体积大头是 Node 运行时（约 57 MB）。再往下压需要 Node SEA/更小运行时或换掉 Node 宿主，与“业务逻辑全在 Node 侧”冲突，不做。

---

## 分享给别人（安装包）

运行：

```powershell
npm run release
```

产物在 `release\v<version>\`：

- `BossJobHelper-Setup-<version>.exe`：双击安装，按用户安装、无需管理员；
- `boss-job-helper-portable-win-x64.zip`：便携版；
- `安装说明.txt`：安装、首次使用、数据目录、卸载说明；
- `SHA256SUMS.txt`：校验值。

安装包会检测 WebView2 Runtime，缺失时提示下载地址；安装时默认写入开机自启（HKCU Run），卸载会删除自启项但保留 `%LOCALAPPDATA%\BossJobHelper` 数据。当前版本安装包约 16.2 MB，接收方无需安装 Node.js。

> 如果双击安装包静默退出（退出码 2），先复制到桌面或下载目录再运行——个别受限工作区会拦截 NSIS 自解压。

---

### 只采基础信息 / 优化数据库

“持续采集”卡片里有两个维护按钮：

- **只采基础信息**：忽略巡检间隔，立即对当前条件跑一轮列表（全部页），**不补详情**，完成后自动退出该模式；
- **优化数据库**：修补 `detail_fetched` 与详情表的一致性、清理孤儿详情/招聘者、`REINDEX` + `ANALYZE` + `VACUUM`，并在按钮旁显示清理条数和回收空间。

这两个操作都走同一个 SQLite 连接；优化期间会短暂锁库，属于正常现象。

### 采集节奏（控制台可调）

“持续采集”卡片里有一排输入框，保存后立即生效并写入数据库，重启保持：

| 控件 | 默认 | 范围 |
|---|---|---|
| 每批详情 | 5 条 | 1–50 |
| 间隙最小/最大 | 5 / 9 秒 | 1–60 秒，最小 ≤ 最大 |
| 批次间隔 | 5 分钟 | 1–120 分钟 |

API：`GET /api/pace` / `POST /api/pace`（字段 `detailBatch`、`gapMinSec`、`gapMaxSec`、`pauseMinutes`）。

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

## 11. 合规边界

- 仅只读采集用户主动搜索并明确触发的职位；
- 不实现自动打招呼、投递、消息发送；
- 招聘者昵称/头衔/活跃状态仅按用户要求保存到本地 `job_recruiter` 表，用于识别招聘方与拉黑；不采集联系方式、头像、候选人信息，不对外分发；
- 不逆向 `__zp_stoken__`，不自动刷新 token，不使用代理池；
- 不自动识别/绕过验证码或滑块；
- 不对外分发采集数据；
- 使用前请自行确认符合 BOSS 直聘用户协议与当地法律。

---

## 12. 迁移到另一台 Win11

1. 安装 Node.js ≥ 22.13（源码运行）或直接用安装包/打包产物；
2. 确认 WebView2 Runtime 存在（Win11 通常自带）；
3. 源码：复制仓库 → `npm install` → `npm start`；
4. 安装包：复制 `BossJobHelper-Setup-0.6.3.exe` 到目标机 → 双击安装；
5. 便携版：复制整个 `dist`（含 `native/`）→ 双击 `BossJobHelper.exe`；
6. 登录态不随仓库迁移；首次在新机器上重新扫码；
7. 如需带走数据，复制 `%LOCALAPPDATA%\BossJobHelper\data\`（不要把 `WebView2\` 目录跨机器复制）。

---

## 13. Round 计划

| 轮次 | 内容 | 状态 |
|---|---|---|
| Round 1 | 窗口 + 独立 Profile + 登录态验证 + CDP + API 体检 | ✅ |
| Round 2 | 阶段一列表采集 + SQLite + 筛选 UI | ✅ |
| Round 3 | 阶段二详情补全 + 限速 + 风控停止 | ✅ |
| Round 4 | 增量更新 + 按城市导出 + 80MB 拆分 | ✅ |
| Round 5 | 错误处理 + 日志 + README/打包打磨 | ✅ |
| Round 6 | 详情续跑：默认跳过已补全，37 停止后可续跑 | ✅ |
| Round 7 | NSIS 安装包 + 体积实测 + 安装/卸载验证 | ✅ |
| Round 8 | 持续采集 + 请求闸门 + 开机自启 + 验证弹窗 | ✅ |
| Round 9 | 省份范围 + 无页数上限 + 控制台改版 | ✅ |
| Round 10 | 移除手动采集 + 默认自动/自启 + JSON 导入导出 | ✅ |
| Round 11 | 稳定性优化：CSP、循环重入、退避、死代码清理 | ✅ |
| Round 12 | 可分享安装包：WebView2 检测、安装说明、SHA256 | ✅ |
| Round 13 | 数据共享卡片上移到本地职位之前 | ✅ |
| Round 14 | 修复导出全部城市（城市留空） | ✅ |
| Round 15 | 修复省份条件登录探测城市错误 | ✅ |
| Round 16 | 修复 UI 导入 JSON（文件选择 + 内容上传） | ✅ |
| Round 17 | 详情降速 + 冷却保护 + 覆盖安装 | ✅ |
| Round 18 | 采集节奏可视化调节 + 移除 hero | ✅ |
| Round 19 | 采集节奏工具条紧凑化 | ✅ |
| Round 20 | 持续采集控制条紧凑化（单行 42px） | ✅ |
| Round 21 | 只采基础信息 + 优化数据库按钮 | ✅ |
| Round 22 | 数据工具按钮移至职位区并美化 | ✅ |

每轮结束更新本 README 与 `docs/DEVELOPMENT.md`，一轮一个 commit。

---

## 14. 参考与致谢

- [webview-node](https://www.npmjs.com/package/webview-node)（MIT）：WebView2 原生宿主。
- [Microsoft WebView2 文档](https://learn.microsoft.com/microsoft-edge/webview2/)：`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` / `remote-debugging-port`。
- [eatmoreduck/boss-zhipin-scraper](https://github.com/eatmoreduck/boss-zhipin-scraper)（MIT）：BOSS 列表接口、城市码、`code=37` 与 CDP 风险经验参考；本项目未复制其绕过逻辑。
- `data/city_codes.json` 来自上述项目的公开城市码表（374 个城市），仅用于本地城市名 → 9 位城市码映射。

---

## 15. 已知限制

- 真实登录阶段一已验证；详情补全**第 1 条成功后第 2 条触发 `code=37`**，工具按规则停止。重新登录后点“补全未完成详情”会跳过已成功项继续，工具不会自动刷新 token。
- 真实详情返回的福利字段为空（该条接口未返回 welfare），不是解析报错；后续可继续校准。
- BOSS 接口/字段可能变化；列表/详情字段映射后续仍需按真实响应微调。
- 被动旁听兼容模式未启用；登录后若频繁 37/35，可再决定是否加上。
- `webview-node` 是社区包，若其 native host 行为变化，可能需要锁定版本或切 Tauri 壳。
- 当前只支持 Windows x64。
- NSIS 安装包未签名，SmartScreen 可能提示“未知发布者”；未做自动更新。
- CDP 调试端口仅绑定 `127.0.0.1`，但本机其他进程理论上可访问；工具退出即关闭。不要在不信任的多用户机器上运行。
