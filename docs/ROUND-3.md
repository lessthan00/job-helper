# Round 3 验收记录

日期：2026-12-01
环境：Windows 11 x64，Node v24.16.0，WebView2 158.0.4370.45

## 目标

对用户在阶段一勾选的职位，逐条补全 JD、福利、公司规模、招聘者活跃状态，同时满足限速、500 条上限、连续 3 次失败停止、验证码/风控停止。

## 实现

| 文件 | 作用 |
|---|---|
| `src/collector_detail.js` | 详情循环、2.5–4.5 秒延迟、500 上限、连续失败停止、SQLite 写入 |
| `src/detail_parser.js` | 解析 `zpData.jobInfo/jobDetail/brandComInfo/bossInfo`，HTML 清洗 |
| `src/boss_api.js` | `buildJobDetailUrl`，securityId 优先、encryptJobId 兜底 |
| `src/app.js` | `/api/detail/start`、`/api/detail/cancel`、详情状态 |
| `src/ui_server.js` | 详情路由、`/api/jobs/:id` |
| `ui/` | 详情进度卡、勾选补全、JD 弹窗 |

## 详情接口

```text
GET /wapi/zpgeek/job/detail.json?securityId=...
```

同源页面上下文 fetch，携带真实 Cookie；不从 Node 直连 BOSS。

主要字段映射：

| 输出 | 来源（兼容多版本） |
|---|---|
| `description` | `zpData.jobDetail` / `jobDetail.content` / `jobInfo.postDescription` |
| `welfare` | `jobInfo.welfareList` / `welfareList` / `welfare` |
| `company_size` | `brandComInfo.scaleName` / `brandScaleName` |
| `boss_name` | `bossInfo.name` / `bossName` |
| `boss_title` | `bossInfo.title` / `bossTitle` |
| `boss_active` | `bossInfo.activeTimeDesc` / `bossOnline` |

## 停止规则

- `code=37` → `login_required`，立即停止；
- `code=35/36/38` 或风控文案 → `risk_control`，立即停止；
- HTML 登录/验证页 → `challenge`，立即停止；
- HTTP 401/403 → `login_required`；
- 连续 3 次详情失败 → `failed`；
- “职位不存在/已下线” → `unavailable=1`，继续下一条，但也计入连续失败；
- 用户停止 → `cancelled`，已写入的详情保留。

## 写入

```sql
jobs_detail(
  job_id, description, welfare, company_size, boss_active, fetched_at
)
```

同时：

- `jobs_basic.detail_fetched=1`、`unavailable=0`；
- 详情中的非空职位字段回填 `jobs_basic`；
- 详情中的招聘者字段写入 `job_recruiter`；
- 空值不覆盖已有值。

## 测试

```text
npm test
tests 30 / pass 29 / fail 0 / skipped 1
```

新增：

- `normalizeDetailText`（HTML → 纯文本）；
- `extractJobDetail`（新版字段、无 JD 返回 null）；
- `DetailCollector.run` mock `code=0` 保存详情；
- `DetailCollector.run` mock `code=37` 停止且不写详情。

## 实测

- 未登录真实请求详情返回 `code=35`，UI 显示“触发风控”并停止；
- mock `code=0` 验证 JD、福利、公司规模、招聘者写入；
- 预置详情数据后，UI 弹窗正确显示 JD/福利/招聘者。

![详情风控停止](assets/round3-detail-risk.png)

![详情弹窗](assets/round3-detail-modal.png)

## 未完成

- 真实登录已验证：首条详情 `code=0`（JD 710 字），第二条 `code=37` 停止；
- 是否启用 CDP `Network` 被动旁听作为 35/37 的兼容模式，待用户决定。
