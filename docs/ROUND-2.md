# Round 2 验收记录

日期：2026-12-01（Asia/Shanghai）
环境：Windows 11 x64，Node v24.16.0，WebView2 158.0.4370.45

## 目标对照

| 目标 | 结果 | 证据 |
|---|---|---|
| 阶段一列表采集 | 通过 | `BasicCollector.run`，1–3 页，页间 ≥2 秒 |
| SQLite `job_id` 去重 | 通过 | `ON CONFLICT(job_id)` upsert |
| `first_seen_at` / `last_checked_at` | 通过 | 更新时保留 first_seen，只刷新 last_checked |
| `raw_json` 隐私白名单 | 通过 | 不含 bossName / bossTitle / encryptBossId |
| 招聘者展示信息 | 通过 | `boss_name`/`boss_title`/`boss_active` 写入独立 `job_recruiter` 表 |
| 招聘者 UI | 通过 | 表格新增“招聘者”列；空值显示 `—` |
| 登录/风控停止 | 通过 | 37/35 立即停止，不重试 |
| 本地筛选 | 通过 | 关键词、公司、薪资、经验、学历 |
| 分页 | 通过 | 50 条/页，前后翻页 |
| 勾选 | 通过 | 跨页保留；Round 3 才补详情 |
| UI 进度 | 通过 | 页数/请求/新增/更新/进度条/消息 |
| 延迟/页数上限 | 通过 | `max(2000, listMinDelayMs)`，`min(input, maxPages)` |
| 打包版运行 | 通过 | `v0.2.0`，`mode: packaged`，2 targets，CDP 可用 |

## 测试

```text
npm test
tests 22 / pass 21 / fail 0 / skipped 1（真实 CDP 集成默认跳过）
```

## API

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/collect/start` | 启动阶段一；202 返回任务快照 |
| POST | `/api/collect/cancel` | 停止当前采集 |
| GET | `/api/jobs` | 本地筛选/分页 |
| GET | `/api/status` | 包含 `collection` 状态 |

## 实测

### 未登录环境

从 UI 点击“开始采集”：

```text
state: login_required / risk_control
code: 37 / 35
requests: 1
pagesDone: 0
inserted: 0
updated: 0
```

UI 正确显示“需要登录”或“触发风控”，并同步更新侧栏登录态。

### Mock `code=0` 成功路径

用 mock CDP 返回一页职位，验证：

- `state=completed`；
- `pagesDone=1`；
- `requests=1`；
- `inserted=1`；
- `raw_json` 不含招聘者字段；
- 第二次运行同一 `job_id` 时 `updated` 增加，`first_seen_at` 不变，`detail_fetched` 保留；
- `boss_name`/`boss_title`/`boss_active` 写入独立 `job_recruiter` 表，空值不覆盖已有值。

### UI 演示数据

用 3 条演示数据验证：

- 薪资 `10-20K` 筛选后 1 条；
- 勾选 2 条后“已选 2 条”且“下一步”启用；
- 分页、空状态、汇总 chips 正常；
- 截图见 `docs/assets/round2-ui-table.png`。

> 演示数据不是 BOSS 真实职位；仅用于 UI 验收。招聘者昵称/头衔是演示值，真实值来自列表接口。

> 已重新构建 Console 版 `dist/BossJobHelper.exe`（包含招聘者字段、schema v2 迁移和可写目录回退）。双击没反应时运行 `dist\run-debug.cmd` 查看退出码与 `logs\boot.log`。

## 截图

### 采集页

![采集页](assets/round2-ui.png)

### 登录/风控停止

![风控停止](assets/round2-collect-risk.png)

### 本地职位、招聘者与筛选

![本地职位](assets/round2-ui-table.png)

演示数据中的“王女士 / HRBP”“李先生 / 技术负责人”用于验证 `boss_name` / `boss_title` 列；真实数据来自列表接口。

## 未完成/待确认

1. 真实扫码登录后的 `code=0` 后续已验证（上海/Python 3 页 90 条）；本文件记录的是 Round 2 时点。
2. 登录后若仍持续 37/35，需要决定是否启用“被动旁听”兼容模式。
3. 详情补全、按城市导出、80MB 拆分属于 Round 3–4。
4. 安装包/图标/版本资源属于 Round 5。

## 结论

Round 2 的采集、写库、筛选和勾选链路已可运行；真实 BOSS 的成功响应仍需登录后验证。项目可以进入 Round 3，但建议先做一次真实登录的 code=0 验证。
