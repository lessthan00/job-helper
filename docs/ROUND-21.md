# Round 21 · 只采基础信息 + 优化数据库

日期：2026-12-01
版本：0.6.0

## 1. 只采基础信息

新增按钮与 API `POST /api/autopilot/basic`：

- 要求自动采集已开启、当前无验证/冷却；
- 忽略巡检间隔，对当前条件立即跑一轮列表（省份会逐城市）；
- 跳过详情批次（`_basicOnly` 标志），完成后清除；
- 用于先把职位库搭起来，详情以后再说。

实测：点击后进入 `list / 正在采集第 1 页…`，`jobsDetail` 保持 660 不变。

## 2. 优化数据库

新增 `src/maintenance.js` 与 API `POST /api/db/optimize`：

- 删除孤儿 `jobs_detail` / `job_recruiter`；
- 修正 `detail_fetched` 与详情表一致性；
- `REINDEX`、`ANALYZE`、`PRAGMA optimize`；
- `VACUUM` 回收空间；
- 返回 before/after 统计、清理条数、回收字节。

实测当前库：879 职位 / 660 详情，无孤儿，回收 0 字节；按钮旁显示结果。

## 3. 界面

- 两个按钮放在采集节奏工具条下方，紧凑一行；
- 优化结果直接显示在按钮旁，不弹大窗。

## 4. 测试

- 54 tests / 53 pass / 1 skipped；
- 新增：仅基础信息跳过详情、优化一致性修补/孤儿清理。

## 5. 产物

- 安装包 v0.6.0：16,999,801 bytes
- SHA256：`00584f52aaa1178a8f8149a004ac002021cc1bd25f97c24f674ab53b21b1b23d`
