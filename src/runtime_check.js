'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const WEBVIEW2_CLIENT_GUID = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';

function parseVersion(text) {
  const match = String(text).match(/(\d+\.\d+\.\d+\.\d+)/);
  return match ? match[1] : null;
}

function readRegistryVersion() {
  const reg = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
  if (!fs.existsSync(reg)) return null;
  const keys = [
    `HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT_GUID}`,
    `HKLM\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT_GUID}`,
    `HKCU\\Software\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT_GUID}`,
  ];
  for (const key of keys) {
    try {
      const out = execFileSync(reg, ['query', key, '/v', 'pv'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const version = parseVersion(out);
      if (version) return version;
    } catch {
      // key not present; try next
    }
  }
  return null;
}

function findBrowserExecutable() {
  const roots = [
    process.env.WEBVIEW2_BROWSER_EXECUTABLE_FOLDER,
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'EdgeWebView', 'Application'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'EdgeWebView', 'Application'),
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'EdgeWebView', 'Application'),
  ].filter(Boolean);

  for (const root of roots) {
    try {
      if (!fs.existsSync(root)) continue;
      const direct = path.join(root, 'msedgewebview2.exe');
      if (fs.existsSync(direct)) {
        return { executable: direct, version: readRegistryVersion() };
      }
      const entries = fs
        .readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const version of entries) {
        const exe = path.join(root, version, 'msedgewebview2.exe');
        if (fs.existsSync(exe)) return { executable: exe, version };
      }
    } catch {
      // ignore unreadable roots
    }
  }
  return null;
}

/**
 * 检测 WebView2 Runtime。Win11 通常自带；若被精简或卸载，需要引导用户安装 Evergreen Runtime。
 * @returns {{installed:boolean, version:string|null, executable:string|null, source:string}}
 */
function detectWebView2Runtime() {
  const found = findBrowserExecutable();
  const registryVersion = readRegistryVersion();
  if (found) {
    return {
      installed: true,
      version: found.version || registryVersion,
      executable: found.executable,
      source: process.env.WEBVIEW2_BROWSER_EXECUTABLE_FOLDER ? 'env' : 'filesystem',
    };
  }
  return {
    installed: false,
    version: registryVersion,
    executable: null,
    source: registryVersion ? 'registry-only' : 'none',
  };
}

function checkNodeVersion(version = process.versions.node) {
  const [major, minor] = version.split('.').map(Number);
  return {
    version,
    ok: major > 22 || (major === 22 && minor >= 13),
    required: '>=22.13.0',
    hasNodeSqlite: major > 22 || (major === 22 && minor >= 13),
  };
}

function ensureWritable(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const probe = path.join(dir, `.write-probe-${process.pid}-${Date.now()}`);
  fs.writeFileSync(probe, 'ok', 'utf8');
  fs.unlinkSync(probe);
  return true;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '未知';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value >= 10 || index === 0 ? 0 : 1)} ${units[index]}`;
}

module.exports = {
  detectWebView2Runtime,
  checkNodeVersion,
  ensureWritable,
  formatBytes,
  readRegistryVersion,
};
