'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 删除（或改名隔离）WebView2 私有 profile。
 * 目录被 msedgewebview2 短暂占用时重试；仍失败则改名，避免阻塞重启。
 */
async function wipeProfileDir(profileDir, { retries = 10, delayMs = 350 } = {}) {
  if (!fs.existsSync(profileDir)) {
    return { removed: true, renamedTo: null, attempts: 0 };
  }
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 2, retryDelay: 120 });
      if (!fs.existsSync(profileDir)) {
        return { removed: true, renamedTo: null, attempts: attempt };
      }
    } catch { /* retry */ }
    if (attempt < retries) await sleep(delayMs);
  }
  const renamedTo = `${profileDir}.reset-${Date.now()}`;
  try {
    fs.renameSync(profileDir, renamedTo);
    return { removed: false, renamedTo, attempts: retries };
  } catch {
    return { removed: false, renamedTo: null, attempts: retries };
  }
}

/** 启动时清理上次遗留的 WebView2.reset-* 目录。 */
function cleanupStaleProfiles(homeDir) {
  const removed = [];
  try {
    for (const name of fs.readdirSync(homeDir)) {
      if (!name.startsWith('WebView2.reset-')) continue;
      const target = path.join(homeDir, name);
      try {
        fs.rmSync(target, { recursive: true, force: true, maxRetries: 2, retryDelay: 120 });
        removed.push(name);
      } catch { /* 下次再试 */ }
    }
  } catch { /* ignore */ }
  return removed;
}

/** 清理后以分离进程重新启动自己。 */
function spawnRestart() {
  const args = process.pkg ? process.argv.slice(2) : [process.argv[1]];
  const child = spawn(process.execPath, args, {
    cwd: path.dirname(process.execPath),
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    env: process.env,
  });
  child.unref();
  return child.pid;
}

module.exports = { wipeProfileDir, cleanupStaleProfiles, spawnRestart };
