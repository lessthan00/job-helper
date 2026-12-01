'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openDatabase } = require('../src/db');
const { DetailCollector } = require('../src/collector_detail');

function config() {
  return {
    boss: {
      origin: 'https://www.zhipin.com',
      detailApiPath: '/wapi/zpgeek/job/detail.json',
    },
    cdp: { requestTimeoutMs: 1000 },
    rateLimit: {
      detailMinDelayMs: 2500,
      detailMaxDelayMs: 4500,
      maxDetailRequestsPerRun: 500,
    },
    risk: { stopOnConsecutiveFailures: 3 },
  };
}

function seedJob(db) {
  const now = '2026-12-01T10:00:00+08:00';
  db.db.prepare(`
    INSERT INTO jobs_basic (
      job_id, security_id, job_name, brand_name, salary_desc, city_name,
      experience, degree, first_seen_at, last_checked_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run('job-1', 'sec-1', 'Python 后端', '示例科技', '25-40K', '上海', '3-5年', '本科', now, now);
  db.db.prepare(`
    INSERT INTO job_recruiter(job_id, boss_name, boss_title, boss_active, first_seen_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('job-1', '王女士', 'HRBP', '今日活跃', now, now);
}

function detailPayload() {
  return JSON.stringify({
    code: 0,
    zpData: {
      jobInfo: {
        jobName: 'Python 后端',
        cityName: '上海',
        salaryDesc: '25-40K',
        experienceName: '3-5年',
        degreeName: '本科',
        welfareList: ['五险一金', '年终奖'],
      },
      brandComInfo: { brandName: '示例科技', scaleName: '100-499人' },
      bossInfo: { name: '王女士', title: 'HRBP', activeTimeDesc: '刚刚活跃' },
      jobDetail: '<p>负责 Python 服务。</p>',
    },
  });
}

test('DetailCollector.run：code=0 保存 JD、更新 detail_fetched', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-helper-detail-'));
  const db = openDatabase({
    dbPath: path.join(tmp, 'jobs.db'),
    schemaPath: path.join(__dirname, '..', 'schema', 'init.sql'),
  });
  try {
    seedJob(db);
    const cdp = {
      findBossTarget: async () => ({ id: 't1', url: 'https://www.zhipin.com/' }),
      ensureConnection: async () => {},
      waitForOrigin: async () => 'https://www.zhipin.com',
      fetchWapi: async (url) => {
        assert.match(url, /^\/wapi\/zpgeek\/job\/detail\.json\?/);
        assert.match(url, /securityId=sec-1/);
        return { httpStatus: 200, text: detailPayload() };
      },
    };
    const collector = new DetailCollector({
      cdp,
      config: config(),
      db,
      logger: { info: () => {}, warn: () => {} },
    });
    const run = await collector.run({ jobIds: ['job-1'], onProgress: () => {} });
    assert.equal(run.state, 'completed');
    assert.equal(run.succeeded, 1);
    assert.equal(run.requests, 1);

    const basic = db.db.prepare('SELECT detail_fetched, unavailable FROM jobs_basic WHERE job_id = ?').get('job-1');
    assert.equal(basic.detail_fetched, 1);
    assert.equal(basic.unavailable, 0);
    const detail = db.db.prepare('SELECT * FROM jobs_detail WHERE job_id = ?').get('job-1');
    assert.match(detail.description, /负责 Python 服务/);
    assert.deepEqual(JSON.parse(detail.welfare), ['五险一金', '年终奖']);
    assert.equal(detail.company_size, '100-499人');
    const recruiter = db.db.prepare('SELECT * FROM job_recruiter WHERE job_id = ?').get('job-1');
    assert.equal(recruiter.boss_active, '刚刚活跃');
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('DetailCollector.run：默认跳过已补全，force=true 才重抓', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-helper-detail-'));
  const db = openDatabase({
    dbPath: path.join(tmp, 'jobs.db'),
    schemaPath: path.join(__dirname, '..', 'schema', 'init.sql'),
  });
  try {
    seedJob(db);
    db.db.prepare('UPDATE jobs_basic SET detail_fetched = 1 WHERE job_id = ?').run('job-1');
    let calls = 0;
    const cdp = {
      findBossTarget: async () => ({ id: 't1', url: 'https://www.zhipin.com/' }),
      ensureConnection: async () => {},
      waitForOrigin: async () => 'https://www.zhipin.com',
      fetchWapi: async () => {
        calls += 1;
        return { httpStatus: 200, text: detailPayload() };
      },
    };
    const collector = new DetailCollector({
      cdp,
      config: config(),
      db,
      logger: { info: () => {}, warn: () => {} },
    });
    const skipped = await collector.run({ jobIds: ['job-1'], onProgress: () => {} });
    assert.equal(skipped.state, 'completed');
    assert.equal(skipped.total, 0);
    assert.equal(skipped.skipped, 1);
    assert.equal(calls, 0);

    const forced = await collector.run({ jobIds: ['job-1'], force: true, onProgress: () => {} });
    assert.equal(forced.succeeded, 1);
    assert.equal(calls, 1);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('DetailCollector.run：code=37 立即停止且不写详情', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-helper-detail-'));
  const db = openDatabase({
    dbPath: path.join(tmp, 'jobs.db'),
    schemaPath: path.join(__dirname, '..', 'schema', 'init.sql'),
  });
  try {
    seedJob(db);
    const cdp = {
      findBossTarget: async () => ({ id: 't1', url: 'https://www.zhipin.com/' }),
      ensureConnection: async () => {},
      waitForOrigin: async () => 'https://www.zhipin.com',
      fetchWapi: async () => ({
        httpStatus: 200,
        text: JSON.stringify({ code: 37, message: '您的环境存在异常.', zpData: {} }),
      }),
    };
    const collector = new DetailCollector({
      cdp,
      config: config(),
      db,
      logger: { info: () => {}, warn: () => {} },
    });
    const run = await collector.run({ jobIds: ['job-1'], onProgress: () => {} });
    assert.equal(run.state, 'login_required');
    assert.equal(run.code, 37);
    assert.equal(db.db.prepare('SELECT COUNT(*) n FROM jobs_detail').get().n, 0);
    assert.equal(db.db.prepare('SELECT detail_fetched FROM jobs_basic WHERE job_id = ?').get('job-1').detail_fetched, 0);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
