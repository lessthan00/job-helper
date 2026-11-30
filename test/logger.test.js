'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Logger, redact } = require('../src/logger');

test('redact：隐藏 token/cookie 等敏感字段', () => {
  const value = {
    cookie: 'a=b',
    token: 'secret',
    nested: { authorization: 'Bearer x', normal: 'ok' },
  };
  const out = redact(value);
  assert.equal(out.cookie, '[已隐藏]');
  assert.equal(out.token, '[已隐藏]');
  assert.equal(out.nested.authorization, '[已隐藏]');
  assert.equal(out.nested.normal, 'ok');
});

test('Logger：写文件并保留最近日志', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-helper-log-'));
  const logger = new Logger({ dir: tmp, name: 'test', console: false, maxRecent: 3 });
  logger.info('一');
  logger.warn('二', { token: 'should-hide' });
  logger.error('三');
  logger.debug('四'); // 默认 info 级别，不写入

  const recent = logger.recent;
  assert.equal(recent.length, 3);
  assert.equal(recent[1].meta.token, '[已隐藏]');

  const files = fs.readdirSync(tmp).filter((name) => name.endsWith('.log'));
  assert.equal(files.length, 1);
  const content = fs.readFileSync(path.join(tmp, files[0]), 'utf8');
  assert.match(content, /"message":"一"/);
  assert.doesNotMatch(content, /should-hide/);
  fs.rmSync(tmp, { recursive: true, force: true });
});
