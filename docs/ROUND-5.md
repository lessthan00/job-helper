# Round 5 收尾记录

日期：2026-12-01

## 完成

- 启动日志 `logs/boot.log`：在 config/WebView2/数据库初始化前写入，支持 AppData 不可写时回退到 `%TEMP%`；
- 可写目录回退：`%LOCALAPPDATA%` → 程序旁 `BossJobHelper-data` → 用户目录 → 临时目录；
- 默认 Console 子系统，双击失败能看到错误；`run-debug.cmd` 显示退出码/日志路径；
- `--gui` 可构建无控制台版本；
- `--out-dir=dist-next` 支持 exe 被占用时安全构建到新目录；
- `install.ps1` / `uninstall.ps1`：无需管理员，安装到 `%LOCALAPPDATA%\Programs\BossJobHelper`，保留数据；
- README/开发文档/验收文档同步更新。

## 构建

```text
dist-next/
├── BossJobHelper-next.exe       57 MB (59,874,510 bytes)
├── native/webview2-host.exe     3.1 MB
├── native/WebView2Loader.dll    161 KB
├── run-next.cmd                  # 复用 dist\BossJobHelper-data
├── install.ps1
├── uninstall.ps1
└── boss-job-helper-portable-win-x64.zip  23 MB (24,576,441 bytes)
```

解压后合计 60 MB。Console 子系统；未做 NSIS 安装包，提供 portable zip + PowerShell 安装脚本。

## 已知限制

- 真实登录阶段一已验证（上海/Python 3 页 90 条）；详情首条 `code=0`，第二条 `code=37` 停止；继续详情需重新登录/处理校验。
- 如果登录后仍持续 37/35，需要决定是否启用 CDP `Network` 被动旁听兼容模式。
- 当前 exe 无数字签名，SmartScreen 可能提示。

## 备注

用户当前打开的旧版可能仍占用 `dist/BossJobHelper.exe`；因此最终构建输出到 `dist-next/`，避免覆盖正在使用的登录会话。
