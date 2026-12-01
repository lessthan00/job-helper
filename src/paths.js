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

function canWriteDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-probe-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function candidateHomes() {
  const localAppData =
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const portableRoot = process.pkg ? path.dirname(process.execPath) : APP_ROOT;
  const list = [];

  if (process.env.BOSS_HELPER_HOME) {
    list.push({
      path: path.resolve(expandEnvironment(process.env.BOSS_HELPER_HOME)),
      source: 'env',
    });
  }
  const portableData = path.join(portableRoot, `${APP_DIR_NAME}-data`);
  // 如果程序旁边已有便携数据（旧版首次启动时因 AppData 不可写而建立），优先复用，
  // 避免升级 exe 后登录态/数据库“消失”。
  if (fs.existsSync(portableData)) {
    list.push({ path: portableData, source: 'portable-existing' });
  }
  list.push({ path: path.join(localAppData, APP_DIR_NAME), source: 'localappdata' });
  // 受限环境/便携运行：允许数据落到程序旁边，避免双击时因 AppData 不可写而直接失败。
  list.push({ path: portableData, source: 'portable' });
  list.push({ path: path.join(os.homedir(), APP_DIR_NAME), source: 'userprofile' });
  list.push({ path: path.join(os.tmpdir(), APP_DIR_NAME), source: 'temp' });
  return list;
}

/**
 * 优先 %LOCALAPPDATA%\BossJobHelper；如果该目录不可写（沙箱、企业策略、
 * 便携运行），自动回退到程序旁的 BossJobHelper-data、用户目录或临时目录。
 * 选择结果写入 paths.homeSource，方便日志/doctor 解释数据到底落在哪里。
 */
function selectHome() {
  const candidates = candidateHomes();
  for (const candidate of candidates) {
    if (canWriteDir(candidate.path)) return candidate;
  }
  return candidates[0];
}

const selectedHome = selectHome();
const home = selectedHome.path;

/**
 * 所有可变数据都放在 %LOCALAPPDATA%\BossJobHelper 下。
 * 程序自身（代码、UI、schema、配置）只读，便于打包和迁移。
 */
const paths = {
  appRoot: APP_ROOT,
  home,
  homeSource: selectedHome.source,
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
