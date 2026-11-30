#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const { loadConfig } = require('../src/config');
const { paths, ensureRuntimeDirs, resolveNativeHostPath } = require('../src/paths');
const {
  checkNodeVersion,
  detectWebView2Runtime,
  ensureWritable,
  formatBytes,
} = require('../src/runtime_check');
const { findFreePort } = require('../src/net');
const { openDatabase } = require('../src/db');

const args = new Set(process.argv.slice(2));
const wantCdp = args.has('--cdp');
const json = args.has('--json');

function line(label, ok, detail) {
  const mark = ok ? 'OK ' : 'ERR';
  return { label, ok, detail, text: `[${mark}] ${label.padEnd(24, ' ')} ${detail}` };
}

async function probeCdp(port) {
  // 注意：不要把 WebView2 的 userDataFolder 放到 %TEMP%。实测该位置会导致
  // CreateCoreWebView2Controller 失败；使用应用私有目录下的独立子目录。
  const tempDir = fs.mkdtempSync(path.join(paths.home, 'doctor-webview2-'));
  process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = `--remote-debugging-port=${port}`;
  const host = resolveNativeHostPath();
  if (host) process.env.WEBVIEW2_HOST = host;

  const { WebView } = require('webview-node');
  const { CdpBridge } = require('../src/cdp_bridge');
  const logger = {
    info: () => {},
    warn: () => {},
    error: () => {},
  };
  const cdp = new CdpBridge({
    port,
    origin: 'https://www.zhipin.com',
    connectTimeoutMs: 15000,
    requestTimeoutMs: 10000,
    logger,
  });
  let win = null;
  try {
    win = new WebView({
      title: 'CDP doctor',
      width: 520,
      height: 340,
      url: 'data:text/html,<title>CDP doctor</title><h1>CDP doctor</h1>',
      userDataFolder: tempDir,
      windowsHide: true,
    });
    win.show();
    const version = await cdp.waitForEndpoint({ timeoutMs: 15000 });
    const targets = await cdp.listTargets();
    return {
      ok: true,
      browser: version.Browser,
      protocol: version['Protocol-Version'],
      targets: targets.length,
      tempDir,
    };
  } finally {
    try { await cdp.close(); } catch { /* ignore */ }
    try { win?.close({ force: true }); } catch { /* ignore */ }
    try {
      // webview-node 的 native host 是共享子进程；仅 close 窗口不会退出，
      // 必须销毁 IPC 客户端，否则 doctor 进程会一直挂着。
      require('webview-node/src/ipc').getSharedIpc().destroy();
    } catch { /* ignore */ }
  }
}

(async () => {
  ensureRuntimeDirs();
  const checks = [];
  const node = checkNodeVersion();
  checks.push(line('Node.js >= 22.13', node.ok, node.version));

  let config = null;
  try {
    config = loadConfig();
    checks.push(line('配置校验', true, config.configPath));
  } catch (error) {
    checks.push(line('配置校验', false, error.message));
  }

  const webview = detectWebView2Runtime();
  checks.push(
    line(
      'WebView2 Runtime',
      webview.installed,
      webview.installed ? `${webview.version || '已安装'}` : '未安装（见 README 安装链接）',
    ),
  );

  const host = resolveNativeHostPath();
  checks.push(line('webview2-host.exe', Boolean(host), host || '未找到'));
  const dll = host ? path.join(path.dirname(host), 'WebView2Loader.dll') : null;
  checks.push(line('WebView2Loader.dll', Boolean(dll && fs.existsSync(dll)), dll || '未找到'));

  for (const [label, dir] of [
    ['数据目录可写', paths.dataDir],
    ['日志目录可写', paths.logDir],
    ['WebView2 配置目录可写', paths.webviewProfileDir],
  ]) {
    try {
      ensureWritable(dir);
      checks.push(line(label, true, dir));
    } catch (error) {
      checks.push(line(label, false, `${dir} (${error.message})`));
    }
  }

  let db = null;
  try {
    db = openDatabase({ dbPath: paths.dbPath, schemaPath: paths.schemaPath });
    const stats = db.stats();
    checks.push(
      line(
        'SQLite schema',
        true,
        `schema v${stats.schemaVersion}, jobs ${stats.jobsBasic}, details ${stats.jobsDetail}`,
      ),
    );
  } catch (error) {
    checks.push(line('SQLite schema', false, error.message));
  } finally {
    db?.close();
  }

  if (config) {
    const port = await findFreePort({
      preferred: config.cdp.preferredPort,
      range: config.cdp.portRange,
      host: config.cdp.host,
    });
    checks.push(line('CDP 端口可用', true, `${port}`));
    if (wantCdp) {
      try {
        const result = await probeCdp(port);
        checks.push(
          line(
            'CDP 实测',
            true,
            `${result.browser}, ${result.targets} target(s), profile ${result.tempDir}`,
          ),
        );
      } catch (error) {
        checks.push(line('CDP 实测', false, error.message));
      }
    }
  }

  const ok = checks.every((check) => check.ok);
  if (json) {
    process.stdout.write(JSON.stringify({ ok, checks, paths }, null, 2) + '\n');
  } else {
    process.stdout.write('\nBOSS 职位整理助手 · 环境体检\n');
    process.stdout.write('='.repeat(64) + '\n');
    for (const check of checks) process.stdout.write(check.text + '\n');
    process.stdout.write('='.repeat(64) + '\n');
    process.stdout.write(`数据目录: ${paths.home}\n`);
    process.stdout.write(`数据库  : ${paths.dbPath} (${formatBytes(fs.existsSync(paths.dbPath) ? fs.statSync(paths.dbPath).size : 0)})\n`);
    process.stdout.write(
      wantCdp
        ? '\nCDP 实测已完成。\n'
        : '\n提示：加 --cdp 可实际启动一个 WebView2 窗口并验证 CDP 端口。\n',
    );
    process.stdout.write(ok ? '\n结论：核心环境可用。\n' : '\n结论：存在未通过项，请按提示修复。\n');
  }
  process.exitCode = ok ? 0 : 1;
})().catch((error) => {
  process.stderr.write(`体检失败：${error.stack || error.message}\n`);
  process.exitCode = 1;
});
