# Round 18 · 采集节奏可视化 + 移除 hero

日期：2026-12-01
版本：0.5.8

## 1. 控制台调节采集节奏

“持续采集”卡片新增四个输入框 + 保存/恢复默认：

- 每批详情（1–50，默认 5）
- 间隙最小 / 最大（1–60 秒，默认 5 / 9）
- 批次间隔（1–120 分钟，默认 5）

保存后：

- 立即写入 `RequestGate.gaps.detail`；
- 同步 `config.rateLimit.detailMinDelayMs/Max`（采集器内等待）；
- 同步 `AutoPilot.settings.detailBatch/detailIdleSeconds`；
- 持久化到 `app_meta`（`pace_*`），重启恢复。

API：`GET/POST /api/pace`，参数 `detailBatch`、`gapMinSec`、`gapMaxSec`、`pauseMinutes`。

实测：默认 5/5/9/5 → 改成 6/6/10/6，状态立即变为新值；再恢复默认。

## 2. 移除顶部 hero

删掉 “ROUND 09 / PROVINCE”、大标题、说明文字和 01/02/03 步骤条，控制台直接从顶部状态栏进入持续采集。

## 3. 覆盖安装继续有效

0.5.8 安装包对运行中的 0.5.7 执行 `/S`：退出码 0，旧进程被关闭，版本 0.5.8，数据保留（867 职位 / 654 详情）。

## 4. 产物

- 安装包 v0.5.8：16,994,041 bytes
- SHA256：`77612450c35421d2ac8df0893eaf82d6dbbf56cabedabbb1aa337cee95a99cf2`
