'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { wipeProfileDir, cleanupStaleProfiles } = require('../src/device_reset');

test('wipeProfileDir：删除整个 WebView2 配置目录', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-helper-reset-'));
  try {
    const profile = path.join(tmp, 'WebView2');
    fs.mkdirSync(path.join(profile, 'Default', 'Local Storage'), { recursive: true });
    fs.writeFileSync(path.join(profile, 'Default', 'Cookies'), 'x');
    fs.writeFileSync(path.join(profile, 'Local State'), '{}');
    fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'data', 'jobs.db'), 'keep');

    const result = await wipeProfileDir(profile, { retries: 1, delayMs: 10 });
    assert.equal(result.removed, true);
    assert.equal(fs.existsSync(profile), false);
    assert.equal(fs.existsSync(path.join(tmp, 'data', 'jobs.db')), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('cleanupStaleProfiles：只清理 WebView2.reset-* 目录', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-helper-reset2-'));
  try {
    fs.mkdirSync(path.join(tmp, 'WebView2.reset-123'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'WebView2'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });

    const removed = cleanupStaleProfiles(tmp);
    assert.deepEqual(removed, ['WebView2.reset-123']);
    assert.equal(fs.existsSync(path.join(tmp, 'WebView2')), true);
    assert.equal(fs.existsSync(path.join(tmp, 'data')), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
