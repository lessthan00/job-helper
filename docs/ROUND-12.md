# Round 12 · 可分享安装包 + 循环异常修复

日期：2026-12-01
版本：0.5.2

## 1. 修复自动采集循环异常

现象（0.5.1 运行日志）：

```
自动采集循环异常 TypeError: undefined is not a function
```

每 10 秒重复一次，自动采集完全不工作。

原因：上一轮清理后端手动入口时，把 `Application.isManualBusy()` 一起删掉了；`AutoPilot._tick()` 仍然调用它。

修复：

- 手动入口已删除，自动任务不再需要让路判断，移除该调用；
- 删除对应测试；
- 循环异常日志补充 `stack`，下次能直接定位。

验证：0.5.2 启动后强制执行一轮巡检，`自动采集：省份巡检 → 更新列表 → 补全详情 → 详情已保存`，无异常日志。

## 2. 可分享安装包

新增 `scripts/build-release.js` / `npm run release`：

1. 调 `scripts/build.js --nsis` 构建 exe + portable zip + Setup；
2. 复制到 `release/v<version>/`；
3. 生成 `安装说明.txt`（安装、首次使用、数据目录、自启、WebView2、卸载、校验）；
4. 生成 `SHA256SUMS.txt`；
5. 复制一份 Setup 到桌面，方便直接发送。

NSIS 安装包增强：

- 安装前检测 WebView2 Runtime（HKLM/HKCU），缺失时提示官方下载地址；静默安装跳过提示；
- 安装时写入 HKCU Run 开机自启，卸载删除；
- 开始菜单 + 可选桌面快捷方式；卸载保留数据目录。

## 3. 发布产物

`release/v0.5.2/`：

| 文件 | 大小 |
|---|---|
| `BossJobHelper-Setup-0.5.2.exe` | 16,988,294 bytes（16.2 MiB） |
| `boss-job-helper-portable-win-x64.zip` | 24,629,855 bytes |
| `安装说明.txt` | — |
| `SHA256SUMS.txt` | — |

SHA256：

```
cfca28063ebe6e40a2837ed434f71a812df5a812fc124236a93db12c2d878aa3  BossJobHelper-Setup-0.5.2.exe
d106f77367ad8ab1ca20c26148737c35f1e02c681ef50e42c29794c5c8ab9d65  boss-job-helper-portable-win-x64.zip
```

## 4. 安装/卸载验证

在桌面副本上实测（工作区目录会拦截 NSIS 自解压，属环境限制）：

- `/S` 静默安装：退出码 0；版本 `0.5.2`；开始菜单两个快捷方式；
- 自启项指向 `%LOCALAPPDATA%\\Programs\\BossJobHelper\\BossJobHelper.exe --autostart`；
- `/S` 静默卸载：退出码 0；程序目录删除；自启项删除；数据目录保留。

## 5. 已知

- 安装包未签名，SmartScreen 可能提示“未知发布者”；
- Windows 10 未自带 WebView2 的机器需要先装 Runtime（安装包会提示）；
- 受限工作区内直接双击可能退出码 2，复制到桌面/下载目录即可。
