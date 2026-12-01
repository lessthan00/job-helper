'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openDatabase } = require('../src/db');
const { exportCityJobs } = require('../src/export');

function seed(db) {
  const stmt = db.db.prepare(`
    INSERT INTO jobs_basic (
      job_id, security_id, job_name, brand_name, salary_desc, city_name,
      experience, degree, first_seen_at, last_checked_at, detail_fetched
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);
  stmt.run('j1', 's1', 'Python 后端', '甲公司', '25-40K', '上海', '3-5年', '本科', '2026-01-01T10:00:00+08:00', '2026-01-01T10:00:00+08:00');
  stmt.run('j2', 's2', 'Java 后端', '乙公司', '15-20K', '上海', '1-3年', '大专', '2026-01-02T10:00:00+08:00', '2026-01-02T10:00:00+08:00');
  stmt.run('j3', 's3', '数据分析', '丙公司', '30-50K', '北京', '3-5年', '硕士', '2026-01-03T10:00:00+08:00', '2026-01-03T10:00:00+08:00');
  const detail = db.db.prepare(`
    INSERT INTO jobs_detail(job_id, description, welfare, company_size, boss_active, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  detail.run('j1', '负责 Python 服务', JSON.stringify(['五险一金']), '100-499人', '今日活跃', '2026-01-04T10:00:00+08:00');
  detail.run('j2', '负责 Java 服务', JSON.stringify([]), '20-99人', '3日内活跃', '2026-01-04T10:00:00+08:00');
  db.db.prepare(`
    INSERT INTO job_recruiter(job_id, boss_name, boss_title, boss_active, first_seen_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('j1', '王女士', 'HRBP', '今日活跃', '2026-01-01T10:00:00+08:00', '2026-01-01T10:00:00+08:00');
}

test('exportCityJobs：按城市、拆分文件、meta 合法', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-helper-export-'));
  const db = openDatabase({
    dbPath: path.join(tmp, 'jobs.db'),
    schemaPath: path.join(__dirname, '..', 'schema', 'init.sql'),
  });
  try {
    seed(db);
    const out = path.join(tmp, 'out');
    const result = exportCityJobs({
      db,
      city: '上海',
      outputDir: out,
      mode: 'all',
      queryCondition: { keyword: '后端' },
      splitAtBytes: 1200,
      hardLimitBytes: 4000,
    });
    assert.equal(result.filteredTotal, 2);
    assert.ok(result.files.length >= 1);
    let total = 0;
    for (const file of result.files) {
      assert.ok(fs.statSync(file.path).size <= 4000);
      const data = JSON.parse(fs.readFileSync(file.path, 'utf8'));
      assert.equal(data.export_meta.city, '上海');
      assert.equal(data.export_meta.query_condition.keyword, '后端');
      assert.equal(data.export_meta.total_count, data.jobs.length);
      assert.equal(data.export_meta.parts, result.files.length);
      total += data.jobs.length;
      for (const job of data.jobs) {
        assert.ok(job.source_url.startsWith('https://www.zhipin.com/job_detail/'));
        assert.ok(Array.isArray(job.welfare));
      }
    }
    assert.equal(total, 2);
    assert.match(result.files[0].path, /上海_001\.json$/);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('exportCityJobs：incremental 只导出上次导出后的新职位', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-helper-export-'));
  const db = openDatabase({
    dbPath: path.join(tmp, 'jobs.db'),
    schemaPath: path.join(__dirname, '..', 'schema', 'init.sql'),
  });
  try {
    seed(db);
    const out = path.join(tmp, 'out');
    const first = exportCityJobs({ db, city: '上海', outputDir: out, mode: 'incremental', splitAtBytes: 1024 * 1024, hardLimitBytes: 2 * 1024 * 1024 });
    assert.equal(first.filteredTotal, 2);
    const second = exportCityJobs({ db, city: '上海', outputDir: out, mode: 'incremental', splitAtBytes: 1024 * 1024, hardLimitBytes: 2 * 1024 * 1024 });
    assert.equal(second.filteredTotal, 0);

    db.db.prepare(`
      INSERT INTO jobs_basic (job_id, security_id, job_name, brand_name, city_name, first_seen_at, last_checked_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run('new-1', 's', '新职位', '新公司', '上海', '2099-01-01T00:00:00+08:00', '2099-01-01T00:00:00+08:00');
    const third = exportCityJobs({ db, city: '上海', outputDir: out, mode: 'incremental', splitAtBytes: 1024 * 1024, hardLimitBytes: 2 * 1024 * 1024 });
    assert.equal(third.filteredTotal, 1);
    assert.equal(third.files[0].count, 1);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
