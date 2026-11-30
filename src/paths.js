'use strict';

const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const APP_DIR_NAME = 'BossJobHelper';
const APP_ROOT = path.resolve(__dirname, '..');

function expandEnvironment(value) {
  if (typeof value !== 'string') return value;
  return value
    .replace(/%([^%]+)%/g, (_, name) => process.env[name] ?? `%${name}%`)
    .replace(/^~(?=$|[\\/])/, os.homedir());
}

function defaultHome() {
  if (process.env.BOSS_HELPER_HOME) {
    return path.resolve(expandEnvironment(process.env.BOSS_HELPER_HOME));
  }
  const localAppData =
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, APP_DIR_NAME);
}

const home = defaultHome();

/**
 * 所有可变数据都放在 %LOCALAPPDATA%\BossJobHelper 下。
 * 程序自身（代码、UI、schema、配置）只读，便于打包和迁移。
 */
const paths = {
  appRoot: APP_ROOT,
  home,
  configPath:
    process.env.BOSS_HELPER_CONFIG ||
    path.join(APP_ROOT, 'config', 'settings.json'),
  schemaPath: path.join(APP_ROOT, 'schema', 'init.sql'),
  uiDir: path.join(APP_ROOT, 'ui'),
  cityCodesPath: path.join(APP_ROOT, 'data', 'city_codes.json'),
  dataDir: path.join(home, 'data'),
  dbPath: path.join(home, 'data', 'boss_jobs.db'),
  exportsDir: path.join(home, 'exports'),
  logDir: path.join(home, 'logs'),
  runtimeDir: path.join(home, 'runtime'),
  lockPath: path.join(home, 'runtime', 'app.lock'),
  runtimePath: path.join(home, 'runtime', 'runtime.json'),
  webviewProfileDir: path.join(home, 'WebView2'),
  downloadDir: path.join(home, 'downloads'),
};

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function ensureRuntimeDirs() {
  for (const dir of [
    paths.home,
    paths.dataDir,
    paths.exportsDir,
    paths.logDir,
    paths.runtimeDir,
    paths.webviewProfileDir,
  ]) {
    ensureDir(dir);
  }
  return paths;
}

/**
 * pkg 打包后 __dirname 位于只读快照中，原生 host 必须放在 exe 旁边。
 * 开发态则直接使用 node_modules 里的 host。
 */
function resolveNativeHostPath() {
  const external = path.join(path.dirname(process.execPath), 'native', 'webview2-host.exe');
  if (fs.existsSync(external)) return external;

  const local = path.join(APP_ROOT, 'node_modules', 'webview-node', 'bin', 'webview2-host.exe');
  if (fs.existsSync(local)) return local;

  const bundled = path.join(APP_ROOT, 'bin', 'webview2-host.exe');
  if (fs.existsSync(bundled)) return bundled;

  return null;
}

module.exports = {
  APP_ROOT,
  APP_DIR_NAME,
  paths,
  ensureDir,
  ensureRuntimeDirs,
  expandEnvironment,
  resolveNativeHostPath,
};
