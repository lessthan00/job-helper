#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { loadConfig } = require('./config');
const { paths, ensureRuntimeDirs, resolveNativeHostPath } = require('./paths');
const { Logger } = require('./logger');
const { openDatabase } = require('./db');
const { findFreePort } = require('./net');
const { checkNodeVersion, detectWebView2Runtime } = require('./runtime_check');
const { AppError, ConfigError, WebView2MissingError } = require('./errors');
const { acquireSingleInstance, releaseSingleInstance, updateRuntimeFile, readJson } = require('./single_instance');
const { CdpBridge } = require('./cdp_bridge');

const APP_TITLE = 'BOSS 职位整理助手';

/**
 * 极早期启动日志：在 config/logger/WebView2 初始化之前就写入，
 * 用于诊断“双击 exe 没反应”这类没有控制台、也没有 app 日志的故障。
 * 主目录不可写时回退到 %TEMP%。
 */
function bootLog(message, meta) {
  let detail = '';
  try {
    if (meta !== undefined) detail = ` ${JSON.stringify(meta)}`;
  } catch {
    detail = ' [meta 无法序列化]';
  }
  const line = `[${new Date().toISOString()}] ${message}${detail}\n`;
  const candidates = [
    path.join(paths.home, 'logs', 'boot.log'),
    path.join(process.env.TEMP || process.env.TMP || 'C:\\Windows\\Temp', 'boss-helper-boot.log'),
  ];
  for (const file of candidates) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, line, 'utf8');
      return file;
    } catch {
      // 尝试下一个位置
    }
  }
  return null;
}

function writeConsole(stream, text) {
  try {
    if (stream && typeof stream.write === 'function') stream.write(text);
  } catch {
    // GUI 子系统/无控制台时 stdio 可能不可用
  }
}

function printHelp() {
  process.stdout.write(`${APP_TITLE} v0.5.11\n\n`);
  process.stdout.write('用法：\n');
  process.stdout.write('  npm start                 启动控制台与 BOSS 登录窗口\n');
  process.stdout.write('  npm run doctor           环境体检（WebView2 / Node / 目录 / 端口）\n');
  process.stdout.write('  node src/main.js --self-test   不打开窗口，检查模块与资源\n');
  process.stdout.write('  node src/main.js --autostart   开机自启模式（窗口最小化到任务栏）\n');
  process.stdout.write('  npm test                  运行单元测试\n\n');
  process.stdout.write('合规：只读采集，不自动打招呼/投递，不绕过验证码，不自动刷新 token。\n');
}

function parseArgs(argv) {
  return {
    help: argv.includes('--help') || argv.includes('-h'),
    version: argv.includes('--version') || argv.includes('-v'),
    selfTest: argv.includes('--self-test'),
    noBoss: argv.includes('--no-boss'),
    allowMultiple: argv.includes('--allow-multiple'),
    autostart: argv.includes('--autostart'),
  };
}

function showFatal(title, message) {
  const logPath = bootLog(`FATAL: ${title}`, { message });
  writeConsole(process.stderr, `\n[${title}]\n${message}\n\n`);
  if (process.env.CI || process.env.BOSS_HELPER_NO_DIALOG === '1') return;
  if (process.platform !== 'win32') return;
  try {
    const safeTitle = title.replace(/'/g, "''");
    const dialogMessage = logPath ? `${message}\n\n启动日志：${logPath}` : message;
    const safeMessage = dialogMessage.replace(/'/g, "''");
    const script = [
      'Add-Type -AssemblyName PresentationFramework;',
      `[System.Windows.MessageBox]::Show('${safeMessage}','${safeTitle}',`,
      "'OK','Error') | Out-Null",
    ].join(' ');
    spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      timeout: 15000,
      stdio: 'ignore',
    });
  } catch {
    // 弹窗失败时仍保留 stderr 输出
  }
}

function selfTest() {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });

  const node = checkNodeVersion();
  add('Node.js >= 22.13', node.ok, node.version);

  let sqliteOk = false;
  let sqliteDetail = null;
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE t(x TEXT)');
    db.prepare('INSERT INTO t VALUES (?)').run('ok');
    const row = db.prepare('SELECT x FROM t').get();
    sqliteOk = row?.x === 'ok';
    sqliteDetail = `sqlite ${process.versions.sqlite || 'built-in'}`;
    db.close();
  } catch (error) {
    sqliteDetail = error.message;
  }
  add('node:sqlite 可用', sqliteOk, sqliteDetail);

  for (const [name, filePath] of [
    ['config/settings.json', paths.configPath],
    ['schema/init.sql', paths.schemaPath],
    ['ui/index.html', path.join(paths.uiDir, 'index.html')],
    ['data/city_codes.json', paths.cityCodesPath],
  ]) {
    add(name, fs.existsSync(filePath), filePath);
  }

  const nativeHost = resolveNativeHostPath();
  add('webview2-host.exe', Boolean(nativeHost), nativeHost || '未找到');

  const webview = detectWebView2Runtime();
  add('WebView2 Runtime', webview.installed, webview.version || '未检测到');

  let configOk = false;
  let configDetail = null;
  try {
    const config = loadConfig();
    configOk = true;
    configDetail = `cdp ${config.cdp.preferredPort}, pages ${config.boss.maxPages}, detail max ${config.rateLimit.maxDetailRequestsPerRun}`;
  } catch (error) {
    configDetail = error.message;
  }
  add('配置校验', configOk, configDetail);

  const ok = checks.every((check) => check.ok);
  process.stdout.write(
    `${JSON.stringify(
      {
        ok,
        packaged: Boolean(process.pkg),
        execPath: process.execPath,
        versions: process.versions,
        checks,
      },
      null,
      2,
    )}\n`,
  );
  return ok ? 0 : 1;
}

function prepareCdpEnvironment(port) {
  // 只注入调试端口；不继承用户环境里的任意 WebView2 开关，避免意外带入
  // --disable-web-security / 代理 / 自动登录等行为。也不允许环境变量覆盖
  // 我们显式指定的私有 userDataFolder。
  delete process.env.WEBVIEW2_USER_DATA_FOLDER;
  process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = `--remote-debugging-port=${port}`;
}

async function main() {
  bootLog('main start', {
    pid: process.pid,
    execPath: process.execPath,
    argv: process.argv.slice(2),
    packaged: Boolean(process.pkg),
    home: paths.home,
    homeSource: paths.homeSource,
  });
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return 0;
  }
  if (args.version) {
    writeConsole(process.stdout, '0.5.11\n');
    return 0;
  }
  if (args.selfTest) {
    const code = selfTest();
    bootLog('self-test finished', { code });
    return code;
  }

  bootLog('checking node version');
  const node = checkNodeVersion();
  if (!node.ok) {
    throw new AppError(
      'NODE_VERSION_UNSUPPORTED',
      `需要 Node.js ${node.required}，当前为 ${node.version}。请升级 Node.js 后重试。`,
    );
  }

  bootLog('loading config');
  const config = loadConfig();
  if (args.noBoss) config.app.openBossOnStart = false;
  bootLog('ensuring runtime dirs', { home: paths.home });
  ensureRuntimeDirs();

  bootLog('detecting WebView2');
  const webview = detectWebView2Runtime();
  bootLog('WebView2 detected', { installed: webview.installed, version: webview.version });
  if (!webview.installed) {
    throw new WebView2MissingError(
      '未检测到 Microsoft Edge WebView2 Runtime。\n\n' +
        'Windows 11 通常自带 WebView2。若被精简或卸载，请安装 Microsoft Edge WebView2 Evergreen Runtime：\n' +
        'https://developer.microsoft.com/microsoft-edge/webview2/\n\n' +
        '安装后重新启动本工具。',
      webview,
    );
  }

  const port = await findFreePort({
    preferred: config.cdp.preferredPort,
    range: config.cdp.portRange,
    host: config.cdp.host,
  });
  prepareCdpEnvironment(port);
  bootLog('CDP environment prepared', { port });

  const nativeHost = resolveNativeHostPath();
  bootLog('native host resolved', { path: nativeHost });
  if (nativeHost) {
    // 始终使用仓库/安装目录自带的 host，避免被外部 WEBVIEW2_HOST 指向未知程序。
    process.env.WEBVIEW2_HOST = nativeHost;
  }

  let instance = null;
  if (!args.allowMultiple && process.env.BOSS_HELPER_NO_LOCK !== '1') {
    instance = acquireSingleInstance({
      lockPath: paths.lockPath,
      runtimePath: paths.runtimePath,
      meta: { port, version: config.app.version },
    });
    if (!instance.acquired) {
      const existing = instance.existing || readJson(paths.runtimePath) || {};
      bootLog('single instance already running', existing);
      writeConsole(
        process.stderr,
        `${APP_TITLE} 已在运行（PID ${existing.pid || '未知'}，CDP 端口 ${existing.port || '未知'}）。\n` +
          '请切换到已打开的控制台窗口；如果确认没有窗口，请删除\n' +
          `${paths.lockPath}\n后重试。\n`,
      );
      return 0;
    }
  }

  bootLog('creating logger', { logDir: paths.logDir });
  const logger = new Logger({
    dir: paths.logDir,
    name: 'app',
    maxRecent: Math.max(200, config.ui.maxRecentLogs * 3),
  });

  let db = null;
  let WebView = null;
  let webviewApp = null;
  let application = null;

  try {
    bootLog('opening database', { path: paths.dbPath });
    db = openDatabase({ dbPath: paths.dbPath, schemaPath: paths.schemaPath, logger });
    logger.info('数据库已就绪', { path: paths.dbPath, ...db.stats() });

    // 注意：必须在 require('webview-node') / 创建窗口之前设置 CDP 环境变量。
    bootLog('loading webview-node');
    ({ WebView, app: webviewApp } = require('webview-node'));

    const token = crypto.randomBytes(24).toString('base64url');
    const { Application } = require('./app');
    const cdp = new CdpBridge({
      host: config.cdp.host,
      port,
      origin: config.boss.origin,
      connectTimeoutMs: config.cdp.connectTimeoutMs,
      requestTimeoutMs: config.cdp.requestTimeoutMs,
      maxResponseBytes: config.boss.maxResponseBytes,
      logger,
    });

    application = new Application({
      config,
      logger,
      db,
      WebView,
      app: webviewApp,
      cdp,
      token,
      instance,
    });

    bootLog('starting application');
    const started = await application.start();
    bootLog('application started', { uiPort: started.uiPort });
    if (args.autostart) {
      application.minimizeWindows();
      bootLog('autostart mode: windows minimized');
    }
    if (instance?.acquired) {
      updateRuntimeFile(paths.runtimePath, {
        port,
        uiPort: started.uiPort,
        pid: process.pid,
        version: config.app.version,
      });
    }

    webviewApp.on('all-closed', () => {
      application.shutdown('all-windows-closed').catch(() => {});
    });

    const shutdown = (signal) => {
      logger.info('收到退出信号', { signal });
      application.shutdown(signal).catch((error) => {
        logger.error('退出失败', { error });
        process.exit(1);
      });
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));

    process.on('uncaughtException', (error) => {
      bootLog('uncaughtException', { message: error.message, stack: error.stack });
      logger.error('未捕获异常', { error });
      showFatal('应用发生未捕获异常', error.stack || error.message);
      application.shutdown('uncaughtException').catch(() => process.exit(1));
    });
    process.on('unhandledRejection', (reason) => {
      logger.error('未处理的 Promise 拒绝', { reason });
    });

    return 0;
  } catch (error) {
    bootLog('startup failed', { message: error.message, stack: error.stack });
    logger.error('启动失败', { error });
    if (db) db.close();
    if (instance?.acquired) {
      releaseSingleInstance({ lockPath: paths.lockPath, runtimePath: paths.runtimePath });
    }
    if (application) {
      await application.shutdown('startup-failure').catch(() => {});
    }
    throw error;
  }
}

main()
  .then((code) => {
    if (typeof code === 'number' && code !== 0) process.exitCode = code;
  })
  .catch((error) => {
    const isConfig = error instanceof ConfigError;
    const isWebView2 = error instanceof WebView2MissingError || error.code === 'WEBVIEW2_MISSING';
    const title = isConfig ? '配置错误' : isWebView2 ? '缺少 WebView2 Runtime' : '启动失败';
    showFatal(title, error.message || String(error));
    process.exitCode = 1;
  });
