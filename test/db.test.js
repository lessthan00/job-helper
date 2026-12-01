'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { DatabaseSync } = require('node:sqlite');
const { openDatabase } = require('../src/db');

test('SQLite migration：v1 旧库自动补 job_recruiter 并升到 v2', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-helper-migrate-'));
  const dbPath = path.join(tmp, 'old.db');
  const old = new DatabaseSync(dbPath);
  old.exec(`
    CREATE TABLE jobs_basic (
      job_id TEXT PRIMARY KEY,
      security_id TEXT NOT NULL,
      job_name TEXT,
      brand_name TEXT,
      salary_desc TEXT,
      city_name TEXT,
      experience TEXT,
      degree TEXT,
      first_seen_at TEXT NOT NULL,
      last_checked_at TEXT NOT NULL,
      detail_fetched INTEGER DEFAULT 0,
      unavailable INTEGER DEFAULT 0,
      raw_json TEXT
    );
    CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO app_meta(key, value) VALUES ('schema_version', '1');
    INSERT INTO jobs_basic(job_id, security_id, job_name, city_name, first_seen_at, last_checked_at)
      VALUES ('old-1', 'sec', '旧职位', '上海', '2026-01-01T00:00:00+08:00', '2026-01-01T00:00:00+08:00');
  `);
  old.close();

  const db = openDatabase({
    dbPath,
    schemaPath: path.join(__dirname, '..', 'schema', 'init.sql'),
  });
  try {
    assert.equal(db.schemaVersion, '3');
    assert.equal(db.stats().jobsBasic, 1);
    assert.doesNotThrow(() => db.db.prepare('SELECT * FROM job_recruiter').all());
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('SQLite schema：建表、插入、去重与统计', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-helper-db-'));
  const dbPath = path.join(tmp, 'test.db');
  const schemaPath = path.join(__dirname, '..', 'schema', 'init.sql');
  const db = openDatabase({ dbPath, schemaPath });

  try {
    assert.deepEqual(db.stats(), { jobsBasic: 0, jobsDetail: 0, schemaVersion: '3' });

    const insert = db.db.prepare(`
      INSERT INTO jobs_basic (
        job_id, security_id, job_name, brand_name, salary_desc, city_name,
        experience, degree, first_seen_at, last_checked_at, raw_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insert.run(
      'job-1', 'sec-1', 'Python 后端', '示例科技', '25-40K', '上海',
      '3-5年', '本科', '2026-11-30T10:00:00+08:00', '2026-11-30T10:00:00+08:00',
      '{}',
    );

    // 主键去重
    assert.throws(() => {
      insert.run(
        'job-1', 'sec-2', '重复岗位', '示例科技', '25-40K', '上海',
        '3-5年', '本科', '2026-11-30T10:00:00+08:00', '2026-11-30T10:00:00+08:00',
        '{}',
      );
    });

    db.db.prepare(
      'INSERT INTO jobs_detail(job_id, description, welfare, company_size, boss_active, fetched_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('job-1', 'JD 正文', '五险一金', '100-499人', '今日活跃', '2026-11-30T11:00:00+08:00');
    db.db.prepare('UPDATE jobs_basic SET detail_fetched = 1 WHERE job_id = ?').run('job-1');

    assert.deepEqual(db.stats(), { jobsBasic: 1, jobsDetail: 1, schemaVersion: '3' });

    const row = db.db.prepare('SELECT job_name, detail_fetched FROM jobs_basic WHERE job_id = ?').get('job-1');
    assert.equal(row.job_name, 'Python 后端');
    assert.equal(row.detail_fetched, 1);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
