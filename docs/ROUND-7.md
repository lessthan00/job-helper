# Round 7 · NSIS 安装包

日期：2026-12-01

## 目标

把 Round 5 的“portable zip + PowerShell 脚本”升级为双击即装的安装包，并给出可复现的体积数值与优化说明。

## 实现

| 文件 | 说明 |
|---|---|
| `installer/installer.nsi` | NSIS 3.12 脚本：按用户安装、无需管理员、LZMA solid |
| `scripts/build.js` | 新增 `--nsis`；自动查找 `makensis.exe`；打印安装包体积 |
| `package.json` | `npm run build:installer` |
| 安装位置 | `%LOCALAPPDATA%\Programs\BossJobHelper` |
| 快捷方式 | 开始菜单文件夹 + 可选桌面快捷方式 |
| 卸载 | 设置 → 应用，或 `Uninstall.exe`；**保留** `%LOCALAPPDATA%\BossJobHelper` 数据 |

安装包内容：`BossJobHelper.exe`、`native/webview2-host.exe`、`native/WebView2Loader.dll`、`run-debug.cmd`、`README.txt`、`Uninstall.exe`。

## 实测体积（2026-12-01，dist）

| 文件 | 字节 | 显示 |
|---|---:|---|
| `BossJobHelper.exe` | 59,875,047 | 57.1 MiB |
| `native/webview2-host.exe` | 3,251,915 | 3.1 MiB |
| `native/WebView2Loader.dll` | 164,704 | 161 KiB |
| 安装后合计 | 63,291,666 | 60.4 MiB |
| `boss-job-helper-portable-win-x64.zip` | 24,576,730 | 23.4 MiB |
| `BossJobHelper-Setup-0.2.0.exe` | **16,931,467** | **16.1 MiB** |

安装包 / 解压后 = 26.7%，主要因为 NSIS 的 LZMA solid 把 60 MB 的 Node 运行时压到约 16 MB。

## 压缩算法对比（pkg 层，实测）

| 算法 | exe 体积 | 结论 |
|---|---:|---|
| GZip（默认） | 59,875,047 | 采用 |
| Brotli | 59,253,175 | 仅小 1%，解压更慢，不采用 |
| Zstd | 59,773,329 | 几乎无收益，不采用 |

体积大头是 Node 运行时本身；再往下压缩需要换 Node SEA/更小的运行时，或不用 Node 宿主，与“业务逻辑全在 Node 侧”的约束冲突，不做。

## 验证

| 项 | 结果 |
|---|---|
| 静默安装 `/S` | 退出码 0 |
| 安装后 `BossJobHelper.exe --self-test` | 退出码 0，`packaged: true` |
| 静默卸载 `/S` | 退出码 0 |
| 卸载后程序目录 | 完全移除 |
| 卸载后数据目录 | `%LOCALAPPDATA%\BossJobHelper\data\boss_jobs.db` 保留 |
| 开始菜单/注册表卸载项 | 创建与清理正常 |

## 踩坑记录

1. **MUI 完成页的 RUN/SHOWREADME 宏会让静默安装返回退出码 2**。已移除，启动入口保留在快捷方式；安装器不再自动拉起程序。
2. 卸载器默认 cwd 在安装目录，Windows 会拒绝删除该目录。卸载段开头加 `SetOutPath "$TEMP"` 后可干净移除。
3. 在本机 `C:\Users\38149\Desktop\DSH` 工作区内直接运行 NSIS 安装包会返回退出码 2（复制到桌面/下载目录即正常），属于该目录的宿主防护层，不是安装包逻辑问题；文档已提示“复制到普通目录再运行”。

## 遗留

- 未做代码签名，SmartScreen 仍可能提示“未知发布者”。
- 未做自动更新；升级即覆盖安装，数据保留。
- 安装包未内置 WebView2 Runtime 引导（Win11 自带；缺失时程序启动会提示）。
