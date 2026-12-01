'use strict';

const fs = require('node:fs');
const path = require('node:path');

const LEVEL_WEIGHT = { debug: 10, info: 20, warn: 30, error: 40 };

const SECRET_KEY_RE = /(cookie|authorization|token|stoken|secret|password|passwd|session)/i;

function redact(value, depth = 0) {
  if (depth > 5) return '[深度截断]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (value.length > 1200) return `${value.slice(0, 1200)}…[截断]`;
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return { name: value.name, code: value.code, message: value.message };
  }
  if (Array.isArray(value)) {
    return value.slice(0, 30).map((item) => redact(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = SECRET_KEY_RE.test(key) ? '[已隐藏]' : redact(item, depth + 1);
    }
    return out;
  }
  return String(value);
}

function localDateStamp(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

class Logger {
  constructor({ dir, name = 'app', console = true, maxRecent = 200, minLevel = 'info' }) {
    this.dir = dir;
    this.name = name;
    this.console = console;
    this.maxRecent = maxRecent;
    this.minLevel = minLevel;
    this.recent = [];
    this._dateStamp = null;
    this._filePath = null;
    if (dir) fs.mkdirSync(dir, { recursive: true });
  }

  child(scope) {
    const parent = this;
    return {
      debug: (message, meta) => parent.debug(message, meta, scope),
      info: (message, meta) => parent.info(message, meta, scope),
      warn: (message, meta) => parent.warn(message, meta, scope),
      error: (message, meta) => parent.error(message, meta, scope),
      recent: (limit) => parent.recent.slice(-limit),
    };
  }

  _shouldWrite(level) {
    return LEVEL_WEIGHT[level] >= LEVEL_WEIGHT[this.minLevel];
  }

  _ensureFile(date) {
    const stamp = localDateStamp(date);
    if (stamp === this._dateStamp) return;
    this._dateStamp = stamp;
    this._filePath = path.join(this.dir, `${this.name}-${stamp}.log`);
  }

  log(level, message, meta, scope = 'app') {
    if (!this._shouldWrite(level)) return;
    const now = new Date();
    const entry = {
      ts: now.toISOString(),
      level,
      scope,
      message: String(message),
      ...(meta !== undefined ? { meta: redact(meta) } : {}),
    };

    this.recent.push(entry);
    if (this.recent.length > this.maxRecent) {
      this.recent.splice(0, this.recent.length - this.maxRecent);
    }

    const line = JSON.stringify(entry);
    if (this.console) {
      try {
        const stream = level === 'error' || level === 'warn' ? process.stderr : process.stdout;
        if (stream && typeof stream.write === 'function') stream.write(`${line}\n`);
      } catch {
        // GUI 子系统/无控制台时 stdout/stderr 可能不可用；文件日志仍然有效。
      }
    }

    if (this.dir) {
      try {
        this._ensureFile(now);
        fs.appendFileSync(this._filePath, `${line}\n`, 'utf8');
      } catch (error) {
        if (this.console) {
          process.stderr.write(`日志写入失败：${error.message}\n`);
        }
      }
    }
  }

  debug(message, meta, scope) { this.log('debug', message, meta, scope); }
  info(message, meta, scope) { this.log('info', message, meta, scope); }
  warn(message, meta, scope) { this.log('warn', message, meta, scope); }
  error(message, meta, scope) { this.log('error', message, meta, scope); }
}

module.exports = { Logger, redact };
