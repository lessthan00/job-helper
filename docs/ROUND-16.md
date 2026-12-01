# Round 16 · 修复 UI 导入 JSON

日期：2026-12-01
版本：0.5.6

## 现象

导入对方 JSON 时提示“UI API 调用失败”。

## 原因

`/api/import/choose` 调用 `controlWindow.dialog.selectFile(...)`，但 webview-node 的 native host 没实现 `selectFile`：

```
TypeError: undefined is not a function
```

同时后端 `Application.importJobs()` 在之前清理时被误删，导致即使选择文件成功也会失败。

## 修复

1. 不再用原生对话框：
   - 控制台加入 `<input type="file" multiple accept=".json">`；
   - 选中后浏览器读取 `file.text()`，POST `/api/import`；
   - 后端同时支持 `{name, text}` 内容对象和 CLI 的文件路径。
2. 恢复 `Application.importJobs()`。
3. `/api/import` 请求体上限从 64KB 提升到 300MB（普通接口仍是 64KB）。
4. 删除不可用的 `/api/import/choose` 接口。
5. 导入解析拆出 `readJobsFromText`，路径/内容两种来源共用同一套去重逻辑。

## 验证

用 CDP `DOM.setFileInputFiles` 实际挂载 `全部城市_001.json`：

```
文件 1 · 读取 855 · 新增 21 · 更新 834 · 详情 643 · 跳过 0
```

导入后数据库 855 职位 / 643 详情，无重复。

## 产物

- 安装包 v0.5.6：16,984,570 bytes
- SHA256：`069006b1c2eadba5b425816ab89150268def35c8ca1a6c68a97e6cdb2443c6ab`
