# Round 24 · 自定义确认框

日期：2026-12-01
版本：0.6.5

## 问题

点击“清理设备指纹”没有任何弹窗。原因是 `window.confirm` 依赖宿主处理 `ScriptDialogOpening`，而 webview-node 的 native host 没有实现，调用直接返回 false，看起来像按钮没反应。

## 修复

- 新增页面内确认框 `#confirm-modal`（复用 `.modal-backdrop` / `.modal` 样式）；
- `confirmDialog({title,message,okText,danger})` 返回 Promise<boolean>；
- 支持取消、确定、Esc、点遮罩关闭；
- “清理设备指纹”和“退出工具”都改用这个确认框；
- 确认文案保留多行（`white-space: pre-line`）。

## 验证

通过 CDP 点击按钮：

- 确认框可见，标题“清理设备指纹”，正文完整；
- 点“取消”后弹窗关闭，程序继续运行，没有触发清理。

## 产物

- 安装包 v0.6.5：17,005,624 bytes
- SHA256：`52fd0825bd8c4fcd707a512c614751a4faaafff76ac0befffc705dac29e07b5c`
