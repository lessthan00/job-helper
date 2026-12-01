# Round 23 · 清理设备指纹

日期：2026-12-01
版本：0.6.4

## 功能

侧栏“操作”新增“清理设备指纹”：

1. 确认弹窗说明影响；
2. 关闭窗口、CDP、数据库，退出登录；
3. 等待 WebView2 子进程释放文件锁；
4. 删除整个私有 profile（Cookie / localStorage / IndexedDB / Cache / GPU Cache / Local State）；
5. 清理遗留的 `WebView2.reset-*`；
6. 以分离进程重启自己，生成全新 profile；
7. 职位库 `data/boss_jobs.db` 完全保留。

## 实现

- `src/device_reset.js`：`wipeProfileDir`（重试 + 改名兜底）、`cleanupStaleProfiles`、`spawnRestart`；
- `Application.resetDevice()` → `/api/device/reset` → 延迟 250ms 进入 `shutdown('device-reset')`；
- shutdown 在释放单实例锁后执行清理，再启动新实例，延迟 1.5s 退出；
- 启动时自动清理上次遗留的 `.reset-*` 目录。

## 验证

用独立临时 profile 实测：

- 在 `WebView2` 放 `marker.txt`；
- 调 `/api/device/reset`；
- 旧进程退出，新进程启动（PID 变化），`marker.txt` 消失，`WebView2` 重建，无 `.reset-*` 残留；
- 职位库未受影响。

## 边界

- 只清浏览器侧标识；IP/网络环境不变；
- 不保证绕过 BOSS 风控，也不做自动登录/验证码绕过；
- 清理后需要重新扫码。

## 产物

- 安装包 v0.6.4：17,007,447 bytes
- SHA256：`92b337b85e3fd7b16a4d21c39f4cb755b3a5d79a669e9724c863d9aeaccef7e4`
