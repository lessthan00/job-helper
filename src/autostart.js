'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const VALUE_NAME = 'BossJobHelper';

function buildCommand() {
  if (process.pkg) {
    return `"${process.execPath}" --autostart`;
  }
  const script = path.join(__dirname, '..', 'src', 'main.js');
  return `"${process.execPath}" "${script}" --autostart`;
}

function readValue() {
  const result = spawnSync('reg.exe', ['query', RUN_KEY, '/v', VALUE_NAME], {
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
    spawnSync(
      'reg.exe',
      ['add', RUN_KEY, '/v', VALUE_NAME, '/t', 'REG_SZ', '/d', buildCommand(), '/f'],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 },
    );
  } else {
    spawnSync('reg.exe', ['delete', RUN_KEY, '/v', VALUE_NAME, '/f'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
  }
  return getAutostart();
}

module.exports = { getAutostart, setAutostart, buildCommand };
