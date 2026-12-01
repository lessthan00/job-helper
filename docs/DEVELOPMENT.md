# 开发记录

本文档按轮次记录“做了什么、为什么、验证结果、遗留问题”。README 面向使用者，本文件面向维护者。

---

## Round 1 · 连接与登录验证（2026-11-30）

### 目标

1. 创建独立 WebView2 桌面窗口；
2. 使用独立 User Data Folder，不碰日常浏览器；
3. 用户手动扫码登录；
4. 通过 CDP 在页面上下文执行 `/wapi/` fetch；
5. 探测 CDP 端口并给出可复现的验证方式；
6. 建立 SQLite schema 和后续轮次可复用的骨架。

### 关键决策

#### 1. 选 `webview-node`，不选 Electron/Tauri

- Electron 自带 Chromium，包体 100–200MB，与“体积尽可能小”冲突；
- Tauri 需要 Rust 工具链，窗口 + sidecar 的构建链更重；
- `webview-node` 只有 3.2MB host + 164KB loader，复用系统 WebView2；Node.js 业务逻辑不变；
- **风险点**：包本身没有 CDP 参数。验证发现 WebView2 支持 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`，在创建窗口前设置即可暴露 CDP，因此首选方案成立。

验证代码位置：`src/main.js` 的 `prepareCdpEnvironment()`。

#### 2. 双窗口共享一个 profile

控制台和 BOSS 登录窗口都使用：

```text
%LOCALAPPDATA%\BossJobHelper\WebView2
```

实测两个窗口共享同一 WebView2 浏览器进程，`/json/list` 同时看到两个 page target，CDP 一个端口可操作两者，Cookie/登录态共享。

#### 3. 控制台走本地 HTTP + 令牌，不走 `file://`

- `ui_server.js` 只监听 `127.0.0.1:0`（随机端口）；
- 每次启动生成 32 字符随机令牌，UI 从 URL 读取后写入 `sessionStorage` 并从地址栏移除；
- API 必须带 `x-app-token`；CSP 禁止外部脚本/连接；无 CORS 头；
- 避免 `file://` 页面在 WebView2 中的权限差异，也方便后续接 SSE/轮询。

#### 4. SQLite 用 `node:sqlite`

- 无原生编译/预编译依赖，便于 pkg 打包和迁移；
- schema 严格保留需求中的 `jobs_basic` / `jobs_detail`，额外增加 `app_meta` 存 schema 版本；
- `PRAGMA journal_mode=WAL`、`foreign_keys=ON`、`busy_timeout=5000`。

#### 5. 不自动切 Tauri

`webview-node` 已实测暴露 CDP，Round 1 不触发回退。回退决策树和改动范围见 `README.md` 3.4 与 `docs/decisions/0001-webview2-shell.md`。

### 实现清单

| 文件 | 作用 |
|---|---|
| `src/main.js` | 参数、Node/WebView2 预检、端口选择、CDP 环境变量、单实例、启动/退出 |
| `src/app.js` | 双窗口、CDP 状态轮询、登录体检、数据目录、生命周期 |
| `src/cdp_bridge.js` | CDP HTTP/WS、target 查找、`Runtime.evaluate`、`fetchWapi` |
| `src/boss_session.js` | 列表第 1 页体检、状态归类 |
| `src/boss_api.js` | 城市码、URL 构造、响应分类、字段映射（纯函数） |
| `src/ui_server.js` | 本地控制台、静态资源、令牌、CSP |
| `src/db.js` | `node:sqlite` 初始化与统计 |
| `src/config.js` | 配置合并/校验、同源校验 |
| `src/paths.js` | `%LOCALAPPDATA%` / `BOSS_HELPER_HOME`、native host 解析 |
| `src/logger.js` | 控制台 + 文件日志、敏感字段脱敏、最近日志 |
| `src/runtime_check.js` | WebView2 注册表/文件系统探测、Node 版本、可写检查 |
| `src/single_instance.js` | `app.lock`，异常退出清理 |
| `ui/` | 控制台页面（无框架、离线） |
| `schema/init.sql` | SQLite schema |
| `scripts/doctor.js` | 环境体检；`--cdp` 实测 |
| `scripts/build.js` | pkg 打包、native 复制、zip、自检 |
| `test/` | 纯函数、DB、日志、可选 CDP 集成 |

### 验证记录

#### 环境

```text
Windows 11
Node v24.16.0
WebView2 Runtime 158.0.4370.45
```

#### `npm test`

```text
tests 13
pass 12
fail 0
skipped 1   # CDP 集成默认跳过
```

带真实 CDP 的集成测试：

```powershell
$env:BOSS_HELPER_INTEGRATION="1"; npm test
# tests 13 / pass 13 / fail 0
```

#### `npm run doctor`

```text
[OK ] Node.js >= 22.13         24.16.0
[OK ] WebView2 Runtime         158.0.4370.45
[OK ] webview2-host.exe        ...\webview-node\bin\webview2-host.exe
[OK ] WebView2Loader.dll       ...\webview-node\bin\WebView2Loader.dll
[OK ] SQLite schema            schema v1, jobs 0, details 0
[OK ] CDP 端口可用             9333
```

#### `node scripts/doctor.js --cdp`

```text
[OK ] CDP 实测  Edg/158.0.4370.45, 1 target(s)
```

#### 应用启动

```text
CDP 端点可用            port 9333, Edg/158.0.4370.45, protocol 1.3
WebView2 CDP 调试端口已就绪
控制台窗口已就绪
BOSS 登录窗口已打开
```

`/json/list` 返回两个 page target：

```text
https://www.zhipin.com/web/user/?ka=header-login
http://127.0.0.1:<port>/
```

#### 页面上下文 fetch

从未登录 profile 请求：

```text
GET /wapi/zpgeek/search/joblist.json?scene=1&query=Python&city=101020100&page=1&pageSize=30
```

结果：

```json
{
  "httpStatus": 200,
  "code": 37,
  "message": "您的环境存在异常.",
  "elapsedMs": 152
}
```

UI 正确显示“需要登录 / 登录态未通过”，并给出重新登录提示；没有自动重试。

随后同一未登录 profile 再次请求，返回：

```json
{
  "httpStatus": 200,
  "code": 35,
  "message": "您的IP地址存在异常行为."
}
```

UI 归类为“触发风控”并停止。`code=35` 已加入 `classifyListPayload` 的风控分支和单元测试。

#### 退出

`POST /api/app/quit` 后：

- 控制台/BOSS 窗口关闭；
- `webview2-host.exe` 退出；
- CDP `9333` 不再监听；
- `runtime/app.lock` 与 `runtime.json` 清理。

### 踩坑记录

#### 坑 1：`webview-node` 不暴露 CDP 参数

包内 `CreateCoreWebView2EnvironmentWithOptions(nullptr, userData, nullptr, ...)` 没有 `AdditionalBrowserArguments`。但 WebView2 官方支持环境变量，实测有效。**必须在 `require('webview-node')` 之前设置**，因为 native host 在第一次 `show()` 时启动并继承环境变量。

#### 坑 2：`userDataFolder` 放到 `%TEMP%` 会失败

实测 `CreateCoreWebView2Controller` 失败，换成工作区/普通目录后正常。doctor 的 CDP 探测因此使用 `paths.home` 下的临时子目录，而不是 `os.tmpdir()`。产品默认使用 `%LOCALAPPDATA%`；若企业策略/沙箱禁止，支持 `BOSS_HELPER_HOME`。

#### 坑 3：共享 host 进程不随窗口关闭退出

`webview-node` 的 native host 是共享子进程，仅 `win.close()` 不会退出；测试/doctor 中需要 `require('webview-node/src/ipc').getSharedIpc().destroy()`。应用退出时 `Application.shutdown()` 会关闭全部窗口并让 Node 退出，host 随之退出（实测无残留）。

#### 坑 4：target 已出现但页面还没提交文档

首次集成测试失败：`/json/list` 已经能看到 `https://www.zhipin.com/...`，但 `Runtime.evaluate('location.origin')` 仍返回 `"null"`，说明 WebView2 还在 `about:blank`/导航提交前。`CdpBridge.waitForOrigin()` 现在会轮询到真正的同源文档就绪，再允许 `fetchWapi()`；`BossSession` 也加了 12 秒等待。

#### 坑 5：页面上下文 fetch 的 37/35

这是 Round 1 最重要的未解风险：

- 未登录时 `37` 是预期；
- 连续请求后 `35` 说明 BOSS 对注入式 fetch 有风控；
- 登录后是否稳定返回 `code=0`，需要用户实际扫码验证；
- 如果登录后仍持续 `37/35`，需要在 Round 2 讨论“被动旁听页面自身请求”的兼容模式（CDP `Network` 域），或调整采集触发方式。**不会自动绕过，也不会改用 Node 直连。**

#### 打包结果

`npm run build` 使用 `@yao-pkg/pkg` + `node22-win-x64`：

| 文件 | 体积 |
|---|---|
| `BossJobHelper-next.exe` | 57 MB / 59,874,510 bytes |
| `native/webview2-host.exe` | 3.1 MB |
| `native/WebView2Loader.dll` | 161 KB |
| 解压后合计 | 60 MB / 63,291,129 bytes |
| portable zip（dist-next） | 23 MB / 24,576,441 bytes |

打包后自动执行 `BossJobHelper.exe --self-test`，验证了快照内 UI/config/schema、`node:sqlite`、native host 和 WebView2 Runtime。实际启动打包版验证：`mode: packaged`，两个 target、CDP 可用、无令牌请求返回 403、退出后 host/CDP 清理。

**构建坑**：pkg-fetch 从 GitHub Releases 下载 55MB base binary 时，Node 下载器在 11–12MB 处长时间停滞。改为用 `curl -L -C -` 手动下载到 `~/.pkg-cache/v3.6/fetched-v22.23.5-win-x64`，校验 SHA256 后构建成功。首次构建需要网络；后续可用缓存离线构建。

### 遗留问题（Round 1 时）

1. ~~真实登录后的 `code=0` 未验证~~ → 后续 Round 3 已真实验证阶段一和首条详情；
2. BOSS 列表/详情字段仍需用真实响应校准；
3. ~~UI 缺少请求次数~~ → 已补；
4. 单实例重复启动目前只提示 PID/端口，未实现“聚焦已有窗口”；
5. ~~安装包~~ → 改为 portable zip + PowerShell 安装脚本；
6. 图标/版本资源未写入 exe。

### Round 2 计划（已完成）

- `collector_basic.js`：按城市/关键词采集前 N 页（默认 3）；
- 列表间隔 ≥ 2 秒，页数上限 3；
- 写入 `jobs_basic`，`job_id` 去重，更新 `last_checked_at`；
- UI 列表 + 薪资/经验/学历/公司名筛选；
- 不自动进入详情，必须用户勾选/确认；
- 用真实登录响应确认 `code=0` 字段，再决定是否需要被动旁听兼容模式。

---

## Round 2 · 阶段一列表采集（2026-12-01）

### 实现

| 文件 | 作用 |
|---|---|
| `src/collector_basic.js` | 列表分页、2 秒间隔、37/35 停止、SQLite upsert、隐私白名单 |
| `src/job_query.js` | 城市/关键词/公司/薪资/经验/学历筛选 + 分页 |
| `src/time.js` | 本地时区 ISO-8601 |
| `src/app.js` | 采集任务状态、取消、`/api/collect/*`、`/api/jobs` |
| `src/ui_server.js` | 新增采集/取消/职位列表路由，400/409 错误码 |
| `ui/` | 采集页、进度、筛选表格、勾选、分页、诊断 tab |

### 关键决策

1. **`raw_json` 白名单**：只保留岗位字段（`encryptJobId`、`jobName`、`brandName` 等），明确不落 `bossName`、`bossTitle`、`encryptBossId`。这是合规硬约束，不因为“原始 JSON 方便”而放松。
2. **薪资筛选在 Node 侧做区间重叠**，不在 schema 加冗余列。`salary_desc` 支持 `25-40K`、`20-30万/年`、`1000-2000元/天`、面议；日薪按 21.75 天/月折算。
3. **勾选只保存在前端内存**，不写库；Round 3 再决定“按勾选补详情”的持久化方式。
4. **页数上限双重钳制**：UI 只给 1–3 页，`BasicCollector` 再 `min(input, config.maxPages)`。
5. **37/35 立即停止**：不重试、不刷新 token、不切账号。停止后已写入的页保留，未完成页不写。
6. **诊断 tab 保留**：Round 1 的接口体检没有被采集 UI 挤掉，出问题时仍可单独测 1 次请求。

### 测试

```text
npm test
tests 22 / pass 21 / fail 0 / skipped 1（真实 CDP 集成默认跳过）
```

新增测试：

- `parseSalaryRange` / `salaryMatchesFilter`；
- `sanitizeRaw` 不含招聘者字段；
- `_upsertJobs` 新增/更新/保留 first_seen/detail_fetched；
- `BasicCollector.run` mock `code=0` 成功写入；
- `BasicCollector.run` mock `code=37` 停止且不写库；
- `queryJobs` 城市/公司/薪资/经验/学历/分页。

### 实测

- 未登录从 UI 启动采集：`requests=1`，`state=login_required/risk_control`，停止；侧栏登录态同步。
- 3 条演示数据：薪资 10–20K 筛选后 1 条；勾选 2 条；下一步按钮启用；分页正常。
- 真实登录后的 `code=0` 后续已验证：上海/Python 3 页写入 90 条。

### 招聘者字段调整（2026-12-01）

用户明确要求保留 `bossName` / `bossTitle`，用于识别招聘方和本地拉黑。调整如下：

- schema 升到 v2，新增独立表 `job_recruiter(job_id, boss_name, boss_title, boss_active, first_seen_at, last_seen_at)`；
- 列表页的招聘者展示字段写入该表，空值不覆盖已有值；
- `jobs_basic.raw_json` 仍然只保留岗位字段白名单，**不包含**招聘者字段；
- `GET /api/jobs` 返回 `boss_name` / `boss_title` / `boss_active`；
- UI 表格新增“招聘者”列，显示昵称 + 头衔/活跃状态；
- 合规边界调整为：仅本地识别/拉黑用途，不采集联系方式、头像、候选人信息，不对外分发；
- 新增测试：招聘者字段写入、空值不覆盖、查询返回。

### 遗留

1. 登录后 `code=0` 验证；
2. 若 37/35 持续，被动旁听兼容模式需要确认；
3. 详情/导出 Round 3–4；
4. 安装包/图标 Round 5；
5. 采集请求次数 UI 已显示，详情请求上限 Round 3 实现。

---

## Round 3 · 详情补全（2026-12-01）

### 实现

- `src/collector_detail.js`：详情循环、2.5–4.5 秒随机间隔、500 条上限、连续 3 次失败停止；
- `src/detail_parser.js`：解析 `zpData.jobInfo/jobDetail/brandComInfo/bossInfo`，HTML → 纯文本；
- `src/boss_api.js`：`buildJobDetailUrl`，`securityId` 优先、`encryptJobId` 兜底；
- `/api/detail/start`、`/api/detail/cancel`、`/api/jobs/:id`；
- UI：详情进度卡、勾选补全、JD 弹窗。

### 实测

- 未登录真实详情请求返回 `code=35`，UI 立即停止；
- **真实登录**：第 1 条详情 `code=0`，JD 710 字、公司规模 100-499 人、招聘者活跃状态写入；第 2 条 `code=37` 立即停止；
- mock `code=0` 验证 JD/福利/公司规模/招聘者写入；
- 预置详情数据后弹窗正确展示。

### 已知

- 真实详情第 2 条触发 `code=37`，需重新登录/处理环境校验；工具不会自动刷新 token；
- 被动旁听兼容模式仍未启用，等用户决定。

---

## Round 4 · 按城市导出（2026-12-01）

### 实现

- `src/export.js`：城市筛选、增量筛选、紧凑 JSON 分块、80MB 软阈值/100MB 硬阈值；
- `app_meta.last_export_at` 成功导出后更新；
- `/api/export`、`/api/export/choose-dir`、`/api/export/open`；
- UI 阶段三导出卡：城市、模式、目录、文件列表。

### 实测

- 上海 3 条 → 1 个文件 `上海_001.json`；
- JSON 含 JD、福利、公司规模、boss_name/boss_title、source_url；
- 小阈值测试生成多文件，meta 合法；
- 增量测试：第一次 2 条、第二次 0 条、新增后 1 条。

### 测试

```text
npm test
tests 30 / pass 29 / fail 0 / skipped 1（真实 CDP 默认跳过，测试数含详情/导出新增用例）
```

---

## Round 5 · 收尾（2026-12-01）

- 启动日志 `logs/boot.log` + 可写目录回退；
- 默认 Console 子系统，`run-debug.cmd` 显示退出码/日志；
- `--out-dir` 安全构建（当前用户旧版占用 dist 时输出 dist-next）；
- `install.ps1` / `uninstall.ps1`，安装到 `%LOCALAPPDATA%\Programs\BossJobHelper`；
- README/开发文档/验收文档同步；构建体积回填；
- 未做 NSIS，使用 portable zip + PowerShell 安装脚本；
- 真实登录阶段一已验证，详情首条成功、第二条 37 停止；继续详情需重新登录/处理校验。

---

## Round 6 · 详情续跑（2026-12-01）

### 背景

详情第 2 条触发 `code=37` 停止后，用户重新登录再次点补全，原逻辑会重抓已成功的职位，浪费额度并增加风控概率。

### 实现

- `DetailCollector.run({ jobIds, force })`：默认只处理 `detail_fetched=0 AND unavailable=0`；
- `run.skipped` 记录跳过数，进度文案区分“跳过 N 条”；
- `/api/detail/start` 透传 `force`（需要刷新 JD 时用）；
- UI 按钮改为“补全未完成详情”，副标题显示跳过数量；
- 新增测试：默认跳过 0 次请求、`force=true` 重抓 1 次。

### 验证

`npm test`：31 tests / 30 pass / 0 fail / 1 skipped（真实 CDP）。

### 已知

- UI 暂无“强制重抓”按钮，只能走 API；
- 真实登录下“37 → 重登 → 续跑”完整链路待用户复验。

---

---

## Round 7 · NSIS 安装包（2026-12-01）

### 实现

- `installer/installer.nsi`：按用户安装到 `%LOCALAPPDATA%\Programs\BossJobHelper`，无需管理员；
- LZMA solid 64 MB 字典；开始菜单 + 可选桌面快捷方式；HKCU 卸载项；
- `scripts/build.js --nsis` / `npm run build:installer`，自动查找 `makensis.exe` 并打印体积；
- 卸载先 `SetOutPath $TEMP` 再删目录，避免 cwd 占用导致残留；
- 卸载保留 `%LOCALAPPDATA%\BossJobHelper` 数据。

### 实测

- 安装包 **16,931,467 bytes（16.1 MiB）**，为解压后 60.4 MiB 的 26.7%；
- `/S` 静默安装、安装后 `--self-test`、`/S` 静默卸载均退出码 0；
- 卸载后程序目录完全移除，`data/boss_jobs.db` 保留；
- 压缩对比：GZip 59,875,047 / Brotli 59,253,175 / Zstd 59,773,329，选 GZip。

### 已知 / 踩坑

- NSIS 3.12 的 `MUI_FINISHPAGE_RUN`/`SHOWREADME` 会让静默安装返回 2，已移除；
- 在工作区目录内直接运行 Setup.exe 会返回 2（宿主防护），复制到桌面/下载目录正常；
- 未签名，SmartScreen 可能提示；未做自动更新。

---

## Round 8 · 持续采集 + 防封号（2026-12-01）

### 问题

手动采集、体检、详情可并行发请求；20 秒 7 次即触发 `code=37`。且一次 3 页、详情逐条阻塞，数据容易过期。

### 实现

- `src/request_gate.js`：全局唯一 `/wapi` 闸门，串行、随机间隔、小时/天预算、37/35 指数退避、冷却持久化；
- `src/watch_store.js` + `watch_queries`（schema v3）：城市 + 关键词 + 页数 1–20；
- `src/autopilot.js`：按间隔轮转列表，自动补详情；手动任务优先；37/35 时聚焦 BOSS 窗口并按 2→4→8 分钟探测；
- `src/autostart.js`：HKCU Run + `--autostart`，启动后窗口最小化；
- UI：持续采集面板（开关、间隔、条件增删、立即巡检、开机自启）、冷却横幅“我已验证，继续”；
- `maxPages` 3 → 20；新增 cooldown 状态展示。

### 验证

- 测试 43 / 通过 42 / 跳过 1（真实 CDP）；
- 源码启动实测：schema v2→v3，90 条旧数据保留；
- 自动采集 API 开关、间隔、条件增删实测；
- 打包 exe 59,919,735 bytes；安装包 16,975,969 bytes。

### 已知

- 不能保证不封号；37 冷却期间不绕过；
- 详情吞吐约 1 条 / 3.2–6.2 秒；
- 开机自启按用户注册表，重装/换用户需重新开启。

---

## Round 9 · 省份范围与无页数上限（2026-12-01）

### 实现

- `data/provinces.json`（34 省 / 372 城市）由 `scripts/generate-provinces.js` + `china-division` 生成；
- `src/regions.js` 省份解析/展开；
- schema v4：`watch_queries.scope/province/cursor`，旧库自动 ALTER；
- 采集器 `pages=0` 表示一直翻到 `hasMore=false`；`boss.maxPages=0` 表示不设上限；
- AutoPilot 省份条件按 cursor 逐城市执行“列表全部页 → 详情批次”，cursor 持久化；
- 预算用尽进入等待（不弹验证窗），37/35 才进入注意状态；
- 控制台改版：主界面只保留持续采集、本地职位、导出；手动采集/进度/详情/诊断移到第二页。

### 验证

- 44 tests / 43 pass / 1 skipped；
- 省份下拉 34 项，四川省 21 城市；chip 显示 0/21 城市进度；
- 打包：exe 59,929,971 bytes；安装包 16,988,998 bytes。

### 已知

- 全省巡检在小时预算下会跨小时完成；城市分页中断后会从第 1 页重跑（按 job_id 去重）。

---

## Round 9.1 · 合并历史抓取数据（2026-12-01）

- 新增 `scripts/import-legacy.js` / `npm run import:legacy`：把 `boss-jobs/` 的 JSON + details 并入 SQLite；
- 历史 `job_id`（16 hex）与工具 `job_id`（encrypt_job_id）按 `job_link` 归一，幂等 upsert；
- 详情 JD 写入 `jobs_detail`，`detail_fetched=1`；招聘者只保留头衔/活跃状态；
- 新增 `filter-city` 输入，默认显示全部城市（原来默认“上海”导致合并后列表为空）；
- 实测：895 条输入，新增 731、更新 164，最终 821 职位 / 630 详情（深圳 307、成都 302、绵阳 136、德阳 51、宜宾 25）；
- 版本 0.4.1；exe 59,929,949 bytes，安装包 16,986,235 bytes。

---

## Round 10 · 单页控制台 + 默认自动 + 导入导出（2026-12-01）

- 移除“手动采集与诊断”标签页及全部手动采集/进度/详情/体检卡；主界面只剩持续采集、本地职位、导出/导入；
- 首次运行默认开启自动采集（`defaults_v3`），安装版默认写 HKCU Run 开机自启；预热 45 秒；
- 新增 `src/import_json.js`：导入本工具导出 JSON，按 job_id 去重合并，支持多文件；
- UI 导出卡新增“导入对方分享的 JSON”，多选后显示新增/更新/详情/跳过统计；
- CLI `scripts/import-json.js` 支持文件或 `--dir`；
- 测试 46 / 通过 45 / 跳过 1；新增导入去重用例；
- 打包 exe 59,934,830 bytes，安装包 16,994,772 bytes。

---

## Round 11 · 稳定性优化（2026-12-01）

- 修复 CSP 拦截 inline style 导致进度条不更新（style-src 放开 unsafe-inline）；
- AutoPilot loop 增加 `_loopQueued`/`_loopRunning`，防止重复定时器；
- `_active` 布尔改为 `_activeCount` 计数，省份嵌套任务不会提前释放；
- 无效省份直接停用条件，不再进入 attention 循环；
- 详情连续 3 批失败暂停 30 分钟；
- `WatchStore.due` 改为时间戳比较；
- AutoPilot 同步 `session.lastCheck`，控制台登录状态不再长期“尚未检测”；
- 删除控制台约 295 行死代码与后端手动接口，`$('id')` 缺失为 0；
- 测试 49 / 通过 48 / 跳过 1；真实 834 条库 UI 烟测无异常，jobs API 32ms；
- 打包 exe 59,928,176 bytes，安装包 16,986,183 bytes。

---

## Round 12 · 安装包与循环修复（2026-12-01）

- 修复 `isManualBusy` 被误删导致的自动采集 TypeError（移除调用 + 补 stack 日志）；
- 新增 `scripts/build-release.js`（npm run release）：构建 + release/v<ver> + 安装说明 + SHA256 + 桌面副本；
- NSIS 增加 WebView2 检测（静默跳过）、安装写自启、卸载删自启；
- 实测安装/卸载退出码 0，快捷方式与自启项正确，数据保留；
- 版本 0.5.2：exe 59,928,140 bytes，安装包 16,988,294 bytes。

---

## Round 13 · 布局调整（2026-12-01）

- 工作台顺序改为：持续采集 → 数据共享（导出/导入）→ 本地职位；
- 版本 0.5.3；重新构建 release/v0.5.3；
- 安装包 16,986,079 bytes，安装/卸载验证通过，自启项恢复指向 dist。

---

## Round 14 · 导出全部城市修复（2026-12-01）

- 原因：UI 与 Application.exportJobs 都把空城市当错误；
- 修复：空 city = 全部城市；结果提示带城市名；
- 验证：846 条 / 1 文件 / 1.53MB，UI 与 API 均通过；
- 版本 0.5.4，安装包 16,986,037 bytes。

---

## Round 15 · 省份登录探测修复（2026-12-01）

- 37 后探测使用 query.city，省份条件传入“四川省”导致 CITY_NOT_FOUND、永不恢复；
- 改为省份取首个城市、城市用城市名、否则北京；
- 新增测试；版本 0.5.5，安装包 16,984,891 bytes。

---

## Round 16 · UI 导入修复（2026-12-01）

- 原生 dialog.selectFile 在 webview-node host 中不存在，改为浏览器 file input + 内容上传；
- 恢复误删的 Application.importJobs，import 路由体上限 300MB；
- 导入解析支持路径/文本两种来源；
- CDP 挂载真实文件实测：读取 855、新增 21、更新 834、详情 643；
- 版本 0.5.6，安装包 16,984,570 bytes。

---

## Round 17 · 详情降速与覆盖安装（2026-12-01）

- detailBatch 40→5，闸门详情间隔 5–9s，采集器 3–6s，批间 5 分钟；
- 启动/恢复先做轻量登录探测，不直接批量详情；
- clearBlock 未到期默认拒绝，只有用户显式继续才 force；冷却持久化保持；
- 安装包覆盖安装前 taskkill 旧进程并清理 native，实测对运行中程序升级成功；
- 版本 0.5.7，安装包 16,993,142 bytes。

---

## Round 18 · 采集节奏调节 + 移除 hero（2026-12-01）

- 新增 /api/pace 与四个控制台输入：每批详情、间隙 min/max、批次间隔；
- 保存后即时更新闸门/采集器/自动任务并持久化到 app_meta；
- 删除顶部 hero/步骤条；
- 覆盖安装验证通过；版本 0.5.8，安装包 16,994,041 bytes。

---

## Round 19 · 节奏工具条紧凑化（2026-12-01）

- 四个字段 + 保存/默认收进一条 58px 高的工具条，单位内联，去掉说明段落；
- 无功能变化；版本 0.5.9，安装包 16,994,992 bytes。

---

## Round 20 · 自动采集控制条（2026-12-01）

- 修复按钮 width:100% 导致控制区换行（139px → 42px）；
- 状态/自动采集/间隔/立即巡检/开机自启合并单行；
- 版本 0.5.11，安装包 16,993,396 bytes。

---

## Round 21 · 只采基础/优化数据库（2026-12-01）

- AutoPilot 增加 _basicOnly：忽略间隔跑列表、跳过详情；
- 新增 maintenance.optimizeDatabase：一致性修补 + 孤儿清理 + REINDEX/ANALYZE/VACUUM；
- UI 两个按钮 + 结果文本；API /api/autopilot/basic、/api/db/optimize；
- 测试 54 / 通过 53 / 跳过 1；版本 0.6.0，安装包 16,999,801 bytes。

---

## Round 22 · 数据工具按钮美化（2026-12-01）

- 按钮从持续采集卡片移到本地职位标题右侧；
- 绿色胶囊 + 描边胶囊 + 刷新文字链接；
- 修复 .btn 宽度继承导致的竖排；标题行 46px；
- 截图 docs/assets/round22-tools.png；版本 0.6.3，安装包 16,996,990 bytes。

---

## Round 23 · 清理设备指纹（2026-12-01）

- device_reset：删除 WebView2 profile（重试/改名兜底）+ 清理遗留 + 分离进程重启；
- 侧栏按钮 + 确认弹窗；API /api/device/reset；
- 临时 profile 实测 marker 清理、进程重启、职位库保留；
- 版本 0.6.4，安装包 17,007,447 bytes。

---

## Round 24 · 自定义确认框（2026-12-01）

- window.confirm 在 webview-node 宿主中不弹窗；改为页面内 confirmDialog；
- 清理设备指纹、退出工具均使用；支持 Esc/遮罩取消；
- CDP 实测弹窗可见、取消后不清理；版本 0.6.5，安装包 17,005,624 bytes。

---

## Round 25 · 列表采集节奏（2026-12-01）

- pace 增加 listGapMin/Max、cityPauseSec，持久化并即时应用；
- 省份/基础模式城市间暂停（可中断）；
- 默认列表 3–6s、城市间 20s；
- 版本 0.6.6，安装包 17,007,948 bytes。
