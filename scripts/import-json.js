#!/usr/bin/env node
'use strict';

/**
 * 命令行导入本工具导出的 JSON（对方分享给你的文件）。
 *
 * 用法：
 *   node scripts/import-json.js 文件1.json [文件2.json ...] [--db <path>]
 *
 * 也可以直接导入一个目录下的所有 JSON：
 *   node scripts/import-json.js --dir ..\exports\20261201
 */
const fs = require('node:fs');
const path = require('node:path');
const { openDatabase } = require('../src/db');
const { importJobsFromFiles } = require('../src/import_json');

const root = path.resolve(__dirname, '..');

function pickDb(explicit) {
  if (explicit) return path.resolve(explicit);
  const candidates = [
    process.env.BOSS_HELPER_HOME && path.join(process.env.BOSS_HELPER_HOME, 'data', 'boss_jobs.db'),
    path.join(root, 'dist', 'BossJobHelper-data', 'data', 'boss_jobs.db'),
    process.env.LOCALAPPDATA &&
      path.join(process.env.LOCALAPPDATA, 'BossJobHelper', 'data', 'boss_jobs.db'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* ignore */ }
  }
  return candidates[0];
}

function main() {
  const argv = process.argv.slice(2);
  const dbArg = argv.find((x) => x.startsWith('--db='));
  const dirArg = argv.find((x) => x.startsWith('--dir='));
  const files = argv.filter((x) => !x.startsWith('--'));

  if (dirArg) {
    const dir = path.resolve(dirArg.slice('--dir='.length));
    for (const name of fs.readdirSync(dir)) {
      if (name.toLowerCase().endsWith('.json')) files.push(path.join(dir, name));
    }
  }
  if (files.length === 0) {
    process.stderr.write('用法：node scripts/import-json.js <file.json> [...] [--db=<path>]\n');
    process.exit(1);
  }

  const dbPath = pickDb(dbArg ? dbArg.slice('--db='.length) : null);
  if (!fs.existsSync(dbPath)) {
    process.stderr.write(`找不到数据库：${dbPath}\n`);
    process.exit(1);
  }
  const db = openDatabase({
    dbPath,
    schemaPath: path.join(root, 'schema', 'init.sql'),
    logger: { info() {}, warn() {} },
  });
  try {
    const stats = importJobsFromFiles({
      db,
      files: files.map((f) => path.resolve(f)),
      logger: { info() {}, warn() {} },
    });
    process.stdout.write(
      `导入完成：文件 ${stats.files}，读取 ${stats.total}，新增 ${stats.inserted}，` +
        `更新 ${stats.updated}，详情 ${stats.details}，跳过 ${stats.skipped}\n`,
    );
    for (const err of stats.errors) {
      process.stdout.write(`失败 ${err.file}：${err.message}\n`);
    }
    const now = db.stats();
    process.stdout.write(`数据库现有：职位 ${now.jobsBasic}，详情 ${now.jobsDetail}\n`);
    if (stats.errors.length) process.exitCode = 2;
  } finally {
    db.close();
  }
}

main();
