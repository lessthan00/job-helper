#!/usr/bin/env node
'use strict';

/**
 * 一键构建可分享的安装包：
 *   node scripts/build-release.js
 *
 * 产物：release/v<version>/
 *   安装包 exe、便携 zip、安装说明.txt、SHA256SUMS.txt
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = pkg.version;
const dist = path.join(root, 'dist');
const releaseRoot = path.join(root, 'release');
const releaseDir = path.join(releaseRoot, `v${version}`);

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', windowsHide: true });
  if (result.status !== 0) {
    process.stderr.write(`构建失败：${command} ${args.join(' ')}\n`);
    process.exit(result.status || 1);
  }
}

function sha256(file) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const setupName = `BossJobHelper-Setup-${version}.exe`;
const zipName = 'boss-job-helper-portable-win-x64.zip';

process.stdout.write(`构建 v${version} 安装包…\n`);
run(process.execPath, [path.join(root, 'scripts', 'build.js'), '--nsis']);

for (const file of [setupName, zipName]) {
  const full = path.join(dist, file);
  if (!fs.existsSync(full)) {
    process.stderr.write(`缺少产物：${full}\n`);
    process.exit(1);
  }
}

fs.mkdirSync(releaseDir, { recursive: true });
for (const file of [setupName, zipName]) {
  fs.copyFileSync(path.join(dist, file), path.join(releaseDir, file));
}

const readme = `BOSS 职位整理助手 v${version} · 安装说明
========================================

一、安装（无需管理员）
1. 双击 ${setupName}；
2. 按提示下一步，默认安装到当前用户目录：
   %LOCALAPPDATA%\\Programs\\BossJobHelper
3. 安装完成后可从开始菜单 / 桌面快捷方式启动。

二、第一次使用
1. 打开软件，会同时出现「控制台」和「BOSS 直聘」两个窗口；
2. 在 BOSS 窗口扫码登录；
3. 控制台默认已开启「持续采集」；如无监控条件，选省份/城市 + 关键词加入；
4. 遇到 37/35 或验证码时，软件会暂停并弹出 BOSS 窗口，处理完点「我已验证，继续」。

三、数据与自启
- 数据目录：%LOCALAPPDATA%\\BossJobHelper（卸载不会删除）；
- 安装时默认写入开机自启（HKCU Run），可在控制台关闭；
- 卸载：设置 → 应用 → BOSS 职位整理助手，或运行安装目录下 Uninstall.exe。

四、环境要求
- Windows 10/11 x64；
- Microsoft Edge WebView2 Runtime（Win11 通常自带，安装包会检测并提示）。

五、分享与校验
- 分享 ${setupName} 即可，接收方无需安装 Node.js；
- 校验：certutil -hashfile ${setupName} SHA256（对照 SHA256SUMS.txt）；
- 安装包未做代码签名，SmartScreen 可能提示“未知发布者”，选择“仍要运行”。

六、便携版
- ${zipName}：解压后运行 BossJobHelper.exe（native 目录必须同层）。
`;

const readmePath = path.join(releaseDir, '安装说明.txt');
fs.writeFileSync(readmePath, readme, 'utf8');

const sums = [setupName, zipName].map((file) => {
  const full = path.join(releaseDir, file);
  return `${sha256(full)}  ${file}`;
});
fs.writeFileSync(path.join(releaseDir, 'SHA256SUMS.txt'), `${sums.join('\n')}\n`, 'utf8');

// 顺手放一份安装包到桌面，方便直接发给别人/双击。
const desktop = path.join(process.env.USERPROFILE || '', 'Desktop');
let desktopCopy = null;
try {
  if (fs.existsSync(desktop)) {
    desktopCopy = path.join(desktop, setupName);
    fs.copyFileSync(path.join(releaseDir, setupName), desktopCopy);
  }
} catch { /* ignore */ }

process.stdout.write('\n发布完成\n');
process.stdout.write('='.repeat(56) + '\n');
process.stdout.write(`目录：${releaseDir}\n`);
for (const line of sums) process.stdout.write(`${line}\n`);
const setupSize = fs.statSync(path.join(releaseDir, setupName)).size;
process.stdout.write(`安装包：${formatBytes(setupSize)}（${setupSize} bytes）\n`);
if (desktopCopy) process.stdout.write(`桌面副本：${desktopCopy}\n`);
