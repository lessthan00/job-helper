'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openDatabase } = require('../src/db');
const { exportCityJobs } = require('../src/export');
const { importJobsFromFiles } = require('../src/import_json');

function makeDb(dir, name) {
  return openDatabase({
    dbPath: path.join(dir, name),
    schemaPath: path.join(__dirname, '..', 'schema', 'init.sql'),
  });
}

function seed(db, id = 'job-1') {
  db.db
    .prepare(
      `INSERT INTO jobs_basic (
        job_id, security_id, job_name, brand_name, salary_desc, city_name, experience, degree,
        first_seen_at, last_checked_at, detail_fetched, unavailable
      ) VALUES (?, 'sec', '嵌入式工程师', '某公司', '10-20K', '成都', '3-5年', '本科',
        '2026-11-30T10:00:00+08:00', '2026-11-30T10:00:00+08:00', 1, 0)`,
    )
    .run(id);
  db.db
    .prepare(
      `INSERT INTO jobs_detail(job_id, description, welfare, company_size, boss_active, fetched_at)
       VALUES (?, '岗位职责…', '五险一金 | 年终奖', '100-499人', '在线', '2026-11-30T10:00:00+08:00')`,
    )
    .run(id);
  db.db
    .prepare(
      `INSERT INTO job_recruiter(job_id, boss_name, boss_title, boss_active, first_seen_at, last_seen_at)
       VALUES (?, '王经理', '招聘经理', '在线', '2026-11-30T10:00:00+08:00', '2026-11-30T10:00:00+08:00')`,
    )
    .run(id);
}

test('importJobsFromFiles：导出文件可被另一个库导入并去重', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-helper-import-'));
  try {
    const source = makeDb(tmp, 'source.db');
    seed(source);
    const exportsDir = path.join(tmp, 'exports');
    const result = exportCityJobs({ db: source, city: '成都', outputDir: exportsDir });
    const file = result.files[0].path;
    source.close();

    const target = makeDb(tmp, 'target.db');
    try {
      const first = importJobsFromFiles({ db: target, files: [file] });
      assert.equal(first.inserted, 1);
      assert.equal(first.updated, 0);
      assert.equal(first.details, 1);
      assert.equal(target.stats().jobsBasic, 1);
      assert.equal(target.stats().jobsDetail, 1);

      const second = importJobsFromFiles({ db: target, files: [file] });
      assert.equal(second.inserted, 0);
      assert.equal(second.updated, 1);
      assert.equal(target.stats().jobsBasic, 1);
      assert.equal(target.stats().jobsDetail, 1);

      const row = target.db
        .prepare(
          `SELECT b.job_name, b.city_name, d.description, r.boss_name
             FROM jobs_basic b
             LEFT JOIN jobs_detail d ON d.job_id = b.job_id
             LEFT JOIN job_recruiter r ON r.job_id = b.job_id
            WHERE b.job_id = 'job-1'`,
        )
        .get();
      assert.equal(row.job_name, '嵌入式工程师');
      assert.equal(row.city_name, '成都');
      assert.match(row.description, /岗位职责/);
      assert.equal(row.boss_name, '王经理');
    } finally {
      target.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('importJobsFromFiles：直接导入本工具格式的数组并跳过非法记录', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-helper-import2-'));
  try {
    const file = path.join(tmp, 'jobs.json');
    fs.writeFileSync(
      file,
      JSON.stringify([
        {
          job_id: 'abc123',
          job_name: '测试职位',
          company_name: '测试公司',
          salary: '8-12K',
          city: '深圳',
          experience_required: '1-3年',
          degree_required: '大专',
          description: 'JD 内容',
          welfare: ['五险一金', '双休'],
          detail_fetched: true,
          first_seen_at: '2026-12-01T09:00:00+08:00',
          last_checked_at: '2026-12-01T09:00:00+08:00',
        },
        { job_name: '没有 id 的记录' },
      ]),
      'utf8',
    );
    const db = makeDb(tmp, 'target.db');
    try {
      const stats = importJobsFromFiles({ db, files: [file] });
      assert.equal(stats.inserted, 1);
      assert.equal(stats.skipped, 1);
      assert.equal(stats.errors.length, 0);
      const row = db.db.prepare('SELECT * FROM jobs_detail WHERE job_id = ?').get('abc123');
      assert.equal(row.welfare, '五险一金 | 双休');
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
