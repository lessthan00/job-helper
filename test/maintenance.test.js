'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openDatabase } = require('../src/db');
const { optimizeDatabase } = require('../src/maintenance');

test('optimizeDatabase：修补 detail_fetched、清理孤儿并返回前后统计', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-helper-maint-'));
  const db = openDatabase({
    dbPath: path.join(tmp, 'jobs.db'),
    schemaPath: path.join(__dirname, '..', 'schema', 'init.sql'),
  });
  try {
    db.db
      .prepare(
        `INSERT INTO jobs_basic(job_id, security_id, job_name, city_name, first_seen_at, last_checked_at, detail_fetched)
         VALUES ('ok-1', 'sec', '有详情', '成都', '2026-12-01T10:00:00+08:00', '2026-12-01T10:00:00+08:00', 0)`,
      )
      .run();
    db.db
      .prepare(
        `INSERT INTO jobs_detail(job_id, description, fetched_at)
         VALUES ('ok-1', 'JD', '2026-12-01T10:00:00+08:00')`,
      )
      .run();
    // 构造孤儿详情：临时关闭外键
    db.db.exec('PRAGMA foreign_keys = OFF');
    db.db
      .prepare(
        `INSERT INTO jobs_detail(job_id, description, fetched_at)
         VALUES ('orphan-1', '孤儿', '2026-12-01T10:00:00+08:00')`,
      )
      .run();
    db.db.exec('PRAGMA foreign_keys = ON');

    const result = optimizeDatabase({ db });
    assert.equal(result.before.jobsBasic, 1);
    assert.equal(result.after.jobsDetail, 1);
    assert.equal(result.removed.details, 1);
    assert.equal(
      db.db.prepare('SELECT detail_fetched FROM jobs_basic WHERE job_id = ?').get('ok-1')
        .detail_fetched,
      1,
    );
    assert.equal(result.after.fileBytes > 0, true);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
