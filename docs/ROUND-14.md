# Round 14 · 导出全部城市

日期：2026-12-01
版本：0.5.4

## 问题

导出时把城市留空（本意是全部城市），界面提示“请填写导出城市”，无法导出。

## 原因

两层校验都要求城市必填：

- `ui/app.js runExport()`：空城市直接 toast 并 return；
- `Application.exportJobs()`：空城市抛 `CITY_REQUIRED`。

底层 `exportCityJobs()` 本身支持空城市（导出全部），只是被上层挡住。

## 修复

- 移除 UI 的必填判断；
- 移除后端 `CITY_REQUIRED`，空 city 表示全部城市；
- 导出结果提示带城市名（全部城市）。

## 验证

- API：`POST /api/export {city:"", mode:"all"}` → `city=全部城市`，846 条，1 个文件（1.53MB）；
- UI：城市留空点“导出 JSON” → 提示“已导出 846 条（全部城市）到 1 个文件”，结果卡显示目录；
- 安装包 v0.5.4 重建：16,986,037 bytes，SHA256 `a326fdf37d66405eee6c0f9aa7c0e48c4c5fc383659537544ca8eb8613ce3fb7`。
