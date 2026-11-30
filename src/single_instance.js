'use strict';

const fs = require('node:fs');
const path = require('node:path');

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function acquireSingleInstance({ lockPath, runtimePath, meta = {} }) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      const payload = { pid: process.pid, startedAt: new Date().toISOString(), ...meta };
      fs.writeFileSync(fd, JSON.stringify(payload, null, 2), 'utf8');
      fs.closeSync(fd);
      fs.writeFileSync(runtimePath, JSON.stringify(payload, null, 2), 'utf8');
      return { acquired: true, existing: null, payload };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const existing = readJson(lockPath);
      if (existing && isProcessAlive(existing.pid)) {
        return { acquired: false, existing, payload: null };
      }
      // 上次异常退出留下的锁：清理后重试一次。
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // ignore
      }
    }
  }

  return { acquired: false, existing: readJson(lockPath), payload: null };
}

function releaseSingleInstance({ lockPath, runtimePath }) {
  for (const file of [lockPath, runtimePath]) {
    try {
      fs.unlinkSync(file);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        // 退出清理失败不应覆盖原始错误；由调用方记录日志。
      }
    }
  }
}

function updateRuntimeFile(runtimePath, patch) {
  const current = readJson(runtimePath) || {};
  fs.writeFileSync(runtimePath, JSON.stringify({ ...current, ...patch }, null, 2), 'utf8');
}

module.exports = {
  acquireSingleInstance,
  releaseSingleInstance,
  updateRuntimeFile,
  readJson,
  isProcessAlive,
};
