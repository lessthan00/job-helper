#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { formatBytes } = require('../src/runtime_check');

const root = path.resolve(__dirname, '..');
const outArg = process.argv.find((arg) => arg.startsWith('--out-dir='));
const dist = outArg
  ? path.resolve(root, outArg.slice('--out-dir='.length))
  : path.join(root, 'dist');
const nativeDir = path.join(dist, 'native');
const pkgBin = path.join(root, 'node_modules', '@yao-pkg', 'pkg', 'lib-es5', 'bin.js');
const hostSrc = path.join(root, 'node_modules', 'webview-node', 'bin', 'webview2-host.exe');
const dllSrc = path.join(root, 'node_modules', 'webview-node', 'bin', 'WebView2Loader.dll');
const dirOnly = process.argv.includes('--dir-only');
const noCompress = process.argv.includes('--no-compress');
const wantNsis = process.argv.includes('--nsis');
const appVersion = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
// 默认保留 Console 子系统：双击时如果启动失败，用户能看到错误。
// 需要“无黑色控制台”时显式加 --gui；这会把 PE 子系统改成 Windows GUI。
const guiSubsystem = process.argv.includes('--gui');

function fail(message) {
  process.stderr.write(`构建失败：${message}\n`);
  process.exit(1);
}

function ensureFile(file, label) {
  if (!fs.existsSync(file)) fail(`${label} 不存在：${file}`);
}

function copyInstaller() {
  for (const file of ['install.ps1', 'uninstall.ps1']) {
    const source = path.join(root, 'installer', file);
    if (fs.existsSync(source)) fs.copyFileSync(source, path.join(dist, file));
  }
}

function copyDebugLauncher() {
  const source = path.join(root, 'scripts', 'run-debug.cmd');
  if (!fs.existsSync(source)) return;
  fs.copyFileSync(source, path.join(dist, 'run-debug.cmd'));
}

function copyNative() {
  fs.mkdirSync(nativeDir, { recursive: true });
  ensureFile(hostSrc, 'webview2-host.exe');
  ensureFile(dllSrc, 'WebView2Loader.dll');
  fs.copyFileSync(hostSrc, path.join(nativeDir, 'webview2-host.exe'));
  fs.copyFileSync(dllSrc, path.join(nativeDir, 'WebView2Loader.dll'));
  const note = [
    'native/ 目录必须与 BossJobHelper.exe 放在同一层。',
    'webview2-host.exe 由 webview-node 提供（C++ WebView2 宿主）。',
    'WebView2Loader.dll 必须与 host 同目录。',
    '不要删除本目录，否则程序无法创建窗口。',
    '',
  ].join('\r\n');
  fs.writeFileSync(path.join(nativeDir, 'README.txt'), note, 'utf8');
}

/**
 * pkg 默认产出 console 子系统 exe，双击会多一个黑色控制台窗口。
 * 把 PE Optional Header 的 Subsystem 从 3 (Console) 改为 2 (Windows GUI)，
 * 双击只显示 WebView2 窗口；文件日志仍然写入 logs/。
 * 注意：自检/命令行捕获 stdout 时仍可工作（父进程提供管道）。
 */
function setWindowsGuiSubsystem(exePath) {
  const fd = fs.openSync(exePath, 'r+');
  try {
    const header = Buffer.alloc(0x200);
    fs.readSync(fd, header, 0, header.length, 0);
    const peOffset = header.readUInt32LE(0x3c);
    if (header.toString('ascii', peOffset, peOffset + 4) !== 'PE\u0000\u0000') {
      throw new Error('不是有效的 PE 文件');
    }
    const optionalOffset = peOffset + 24;
    const magic = header.readUInt16LE(optionalOffset);
    if (magic !== 0x10b && magic !== 0x20b) {
      throw new Error(`未知 PE Optional Header magic: 0x${magic.toString(16)}`);
    }
    const subsystemOffset = optionalOffset + 0x44;
    const current = header.readUInt16LE(subsystemOffset);
    if (current === 2) return false;
    if (current !== 3) {
      throw new Error(`预期 Console 子系统 (3)，实际为 ${current}`);
    }
    const value = Buffer.alloc(2);
    value.writeUInt16LE(2, 0);
    fs.writeSync(fd, value, 0, value.length, subsystemOffset);
    return true;
  } finally {
    fs.closeSync(fd);
  }
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    windowsHide: true,
    ...options,
  });
  if (result.error) fail(result.error.message);
  if (result.status !== 0) fail(`命令退出码 ${result.status}：${command} ${args.join(' ')}`);
}

function makeZip() {
  const zipName = 'boss-job-helper-portable-win-x64.zip';
  const zipPath = path.join(dist, zipName);
  try { fs.unlinkSync(zipPath); } catch { /* ignore */ }
  const result = spawnSync(
    'tar.exe',
    ['-a', '-c', '-f', zipPath, '-C', dist, 'BossJobHelper.exe', 'native', 'run-debug.cmd', 'install.ps1', 'uninstall.ps1'],
    { cwd: root, encoding: 'utf8', windowsHide: true },
  );
  if (result.status !== 0) {
    process.stderr.write(`提示：zip 打包跳过（${result.stderr || result.error?.message || 'tar 不可用'}）\n`);
    return null;
  }
  return zipPath;
}

/**
 * 查找 makensis：优先环境变量，其次 NSIS 默认安装位置。
 * 允许用户只构建便携版；显式 --nsis 时才要求存在。
 */
function findMakensis() {
  const candidates = [
    process.env.MAKENSIS,
    'C:\\Program Files (x86)\\NSIS\\makensis.exe',
    'C:\\Program Files\\NSIS\\makensis.exe',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* ignore */ }
  }
  return null;
}

function makeNsis() {
  const makensis = findMakensis();
  if (!makensis) {
    if (wantNsis) fail('找不到 makensis.exe；安装 NSIS 3.x 或设置 MAKENSIS 环境变量');
    process.stdout.write('提示：未找到 NSIS，跳过安装包（可 npm run build:installer）\n');
    return null;
  }
  const outPath = path.join(dist, `BossJobHelper-Setup-${appVersion}.exe`);
  try { fs.unlinkSync(outPath); } catch { /* ignore */ }
  // SRCDIR 让 nsi 直接引用已构建的 dist，避免重复复制 60MB。
  run(makensis, [
    '-INPUTCHARSET', 'UTF8',
    `-DAPP_VERSION=${appVersion}`,
    `-DSRCDIR=${dist}`,
    `-DOUTFILE=${outPath}`,
    path.join(root, 'installer', 'installer.nsi'),
  ]);
  if (!fs.existsSync(outPath)) fail('NSIS 未生成安装包');
  return outPath;
}

function main() {
  fs.mkdirSync(dist, { recursive: true });
  try { fs.unlinkSync(path.join(dist, 'README.md')); } catch { /* ignore */ }
  copyNative();
  copyDebugLauncher();
  copyInstaller();

  if (dirOnly) {
    process.stdout.write(`已准备 dist/native（${formatBytes(fs.statSync(path.join(nativeDir, 'webview2-host.exe')).size)} host）\n`);
    return;
  }

  ensureFile(pkgBin, '@yao-pkg/pkg CLI');
  const exePath = path.join(dist, 'BossJobHelper.exe');
  try { fs.unlinkSync(exePath); } catch { /* ignore */ }

  const args = [
    pkgBin,
    '.',
    '--target',
    'node22-win-x64',
    '--output',
    exePath,
  ];
  if (!noCompress) args.push('--compress', 'GZip');
  process.stdout.write(`正在打包：${args.join(' ')}\n`);
  run(process.execPath, args);

  if (!fs.existsSync(exePath)) fail('未生成 BossJobHelper.exe');

  if (guiSubsystem) {
    if (setWindowsGuiSubsystem(exePath)) {
      process.stdout.write('已将 exe 切换为 Windows GUI 子系统（双击不弹控制台）\n');
    }
  } else {
    process.stdout.write('保留 Console 子系统：双击时若失败会显示错误控制台；可用 run-debug.cmd 查看退出码。\n');
  }

  // 打包后自检：验证 pkg 快照内资源、node:sqlite、原生 host 均可用。
  const selfTest = spawnSync(exePath, ['--self-test'], {
    cwd: dist,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
    env: { ...process.env, BOSS_HELPER_NO_DIALOG: '1' },
  });
  if (selfTest.status !== 0) {
    process.stderr.write(selfTest.stdout || '');
    process.stderr.write(selfTest.stderr || '');
    fail(`打包产物 --self-test 未通过（退出码 ${selfTest.status}）`);
  }

  const zipPath = makeZip();
  const installerPath = makeNsis();
  const exeSize = fs.statSync(exePath).size;
  const hostSize = fs.statSync(path.join(nativeDir, 'webview2-host.exe')).size;
  const dllSize = fs.statSync(path.join(nativeDir, 'WebView2Loader.dll')).size;
  const zipSize = zipPath && fs.existsSync(zipPath) ? fs.statSync(zipPath).size : null;
  const installerSize =
    installerPath && fs.existsSync(installerPath) ? fs.statSync(installerPath).size : null;

  process.stdout.write('\n构建完成\n');
  process.stdout.write('='.repeat(56) + '\n');
  process.stdout.write(`BossJobHelper.exe : ${formatBytes(exeSize)} (${exeSize} bytes)\n`);
  process.stdout.write(`native/host.exe   : ${formatBytes(hostSize)}\n`);
  process.stdout.write(`native/loader.dll : ${formatBytes(dllSize)}\n`);
  process.stdout.write(`解压后合计        : ${formatBytes(exeSize + hostSize + dllSize)}\n`);
  if (zipSize) process.stdout.write(`portable zip      : ${formatBytes(zipSize)} (${zipSize} bytes)\n`);
  if (installerSize) {
    process.stdout.write(`安装包 Setup.exe  : ${formatBytes(installerSize)} (${installerSize} bytes)\n`);
  }
  process.stdout.write(`输出目录          : ${dist}\n`);
}

main();
