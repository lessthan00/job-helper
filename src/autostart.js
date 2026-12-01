'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const VALUE_NAME = 'BossJobHelper';
// pkg 打包后 PATH 可能不完整，固定用绝对路径调用 reg.exe。
const REG_EXE = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');

function buildCommand() {
  const exe = path.resolve(process.execPath);
  if (process.pkg) {
    return `"${exe}" --autostart`;
  }
  const script = path.join(__dirname, '..', 'src', 'main.js');
  return `"${exe}" "${script}" --autostart`;
}

function readValue() {
  const result = spawnSync(REG_EXE, ['query', RUN_KEY, '/v', VALUE_NAME], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
  });
  if (result.status !== 0) return null;
  const match = /BossJobHelper\s+REG_SZ\s+(.+)/.exec(result.stdout || '');
  return match ? match[1].trim() : null;
}

function getAutostart() {
  const command = readValue();
  const expected = buildCommand();
  return {
    enabled: Boolean(command),
    command,
    expected,
    matches: Boolean(command) && command === expected,
    packaged: Boolean(process.pkg),
  };
}

function setAutostart(enabled) {
  if (enabled) {
    const result = spawnSync(
      REG_EXE,
      ['add', RUN_KEY, '/v', VALUE_NAME, '/t', 'REG_SZ', '/d', buildCommand(), '/f'],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 },
    );
    if (result.status !== 0) {
      return {
        ...getAutostart(),
        error: (result.stderr || result.error?.message || '').trim() || 'reg add failed',
      };
    }
  } else {
    spawnSync(REG_EXE, ['delete', RUN_KEY, '/v', VALUE_NAME, '/f'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
  }
  return getAutostart();
}

module.exports = { getAutostart, setAutostart, buildCommand };
