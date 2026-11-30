# Round 1 验收记录

日期：2026-11-30 / 2026-12-01（Asia/Shanghai）
环境：Windows 11 x64，Node v24.16.0，WebView2 158.0.4370.45

## 目标对照

| 验收项 | 结果 | 证据 |
|---|---|---|
| 独立 WebView2 窗口 | 通过 | 控制台 + BOSS 两个窗口，`/json/list` 两个 page target |
| 独立 User Data Folder | 通过 | `%LOCALAPPDATA%\BossJobHelper\WebView2`（测试用 `BOSS_HELPER_HOME` 指向工作区） |
| 用户扫码登录 | 页面已就绪，待用户操作 | BOSS 登录页截图 `docs/assets/round1-boss-login.png` |
| CDP 连接成功 | 通过 | `Edg/158.0.4370.45`，Protocol 1.3 |
| 页面上下文 fetch | 通过 | 列表接口 HTTP 200 + JSON；未登录 `code=37`，风控 `code=35` |
| 不绕过风控 | 通过 | 37/35 均停止，不自动重试/刷新 token |
| SQLite 初始化 | 通过 | schema v1，jobs 0/details 0 |
| 退出清理 | 通过 | host 退出、CDP 关闭、锁文件清理 |
| exe 打包 | 通过 | 57MB exe，GUI 子系统，自检通过 |
| 打包版运行 | 通过 | `mode: packaged`，2 targets，CDP 可用，退出清理 |

## 截图

### 控制台

![控制台](assets/round1-ui.png)

### 检测结果（未登录/风控）

![检测结果](assets/round1-ui-result.png)

### BOSS 独立登录窗口

![BOSS 登录窗口](assets/round1-boss-login.png)

## 关键命令

```powershell
npm install
npm test
npm run doctor
node scripts/doctor.js --cdp
npm start
```

## 关键响应

```json
{
  "httpStatus": 200,
  "code": 37,
  "message": "您的环境存在异常.",
  "elapsedMs": 152
}
```

```json
{
  "httpStatus": 200,
  "code": 35,
  "message": "您的IP地址存在异常行为."
}
```

`37` 归类为 `login_required`，`35` 归类为 `risk_control`。两者都在 UI 显示停止提示，不自动重试。

## 未完成/待确认

1. **真实扫码后的 `code=0`**：需要用户本人在 BOSS 窗口扫码；Round 1 不自动登录。
2. **注入式 fetch 的稳定性**：未登录 profile 已出现 35/37；登录后是否稳定返回 0，需要真实验证。
3. **安装包**：Round 1 产出 portable exe + zip；NSIS 安装包在 Round 5。
4. **图标/版本资源**：待 Round 5。

## 结论

Round 1 的连接层达到目标：窗口、独立 profile、CDP、页面上下文 fetch、风险停止、SQLite、控制台和打包脚本均可运行。项目可以进入 Round 2；但 Round 2 开始前必须先用真实登录态确认列表接口返回 `code=0`，否则需要先讨论采集触发方式的校准。
