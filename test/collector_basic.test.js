'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openDatabase } = require('../src/db');
const { BasicCollector, sanitizeRaw } = require('../src/collector_basic');
const { queryJobs } = require('../src/job_query');

function makeJob(id, overrides = {}) {
  return {
    job_id: id,
    security_id: `sec-${id}`,
    job_name: `Python 后端 ${id}`,
    brand_name: '示例科技',
    salary_desc: '25-40K·14薪',
    city_name: '上海',
    experience: '3-5年',
    degree: '本科',
    raw: {
      encryptJobId: id,
      securityId: `sec-${id}`,
      jobName: `Python 后端 ${id}`,
      brandName: '示例科技',
      salaryDesc: '25-40K·14薪',
      bossName: '某招聘者',
      bossTitle: 'HR',
      encryptBossId: 'boss-secret',
      welfareList: ['五险一金'],
    },
    ...overrides,
  };
}

test('sanitizeRaw：不落招聘者姓名/职位/ID', () => {
  const raw = sanitizeRaw({
    encryptJobId: 'j1',
    jobName: '岗位',
    bossName: '张三',
    bossTitle: 'HR',
    encryptBossId: 'secret',
    welfareList: ['五险一金'],
  });
  assert.equal(raw.encryptJobId, 'j1');
  assert.equal(raw.jobName, '岗位');
  assert.deepEqual(raw.welfareList, ['五险一金']);
  assert.equal(raw.bossName, undefined);
  assert.equal(raw.bossTitle, undefined);
  assert.equal(raw.encryptBossId, undefined);
});

test('BasicCollector._upsertJobs：新增、更新、保留 first_seen/detail_fetched', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-helper-collect-'));
  const db = openDatabase({
    dbPath: path.join(tmp, 'jobs.db'),
    schemaPath: path.join(__dirname, '..', 'schema', 'init.sql'),
  });
  try {
    const collector = new BasicCollector({
      cdp: {},
      config: { rateLimit: { listMinDelayMs: 2000 } },
      db,
      logger: { info: () => {}, warn: () => {} },
    });

    const first = collector._upsertJobs([makeJob('job-1'), makeJob('job-2')], '上海');
    assert.deepEqual(first, { inserted: 2, updated: 0, recruiters: 0 });

    const stored = db.db.prepare('SELECT * FROM jobs_basic WHERE job_id = ?').get('job-1');
    assert.equal(stored.job_name, 'Python 后端 job-1');
    assert.equal(stored.detail_fetched, 0);
    assert.doesNotMatch(stored.raw_json, /bossName|bossTitle|encryptBossId|某招聘者/);
    const firstSeen = stored.first_seen_at;

    db.db.prepare('UPDATE jobs_basic SET detail_fetched = 1 WHERE job_id = ?').run('job-1');
    const second = collector._upsertJobs(
      [makeJob('job-1', { salary_desc: '30-50K' }), makeJob('job-3')],
      '上海',
    );
    assert.deepEqual(second, { inserted: 1, updated: 1, recruiters: 0 });

    const updated = db.db.prepare('SELECT * FROM jobs_basic WHERE job_id = ?').get('job-1');
    assert.equal(updated.salary_desc, '30-50K');
    assert.equal(updated.detail_fetched, 1);
    assert.equal(updated.first_seen_at, firstSeen);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('BasicCollector._upsertJobs：招聘者昵称/头衔写入独立表且空值不覆盖', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-helper-recruiter-'));
  const db = openDatabase({
    dbPath: path.join(tmp, 'jobs.db'),
    schemaPath: path.join(__dirname, '..', 'schema', 'init.sql'),
  });
  try {
    const collector = new BasicCollector({
      cdp: {},
      config: {},
      db,
      logger: { info: () => {}, warn: () => {} },
    });
    const withRecruiter = makeJob('rec-1', {
      boss_name: '王女士',
      boss_title: 'HRBP',
      boss_active: '今日活跃',
    });
    const saved = collector._upsertJobs([withRecruiter], '上海');
    assert.equal(saved.recruiters, 1);
    const row = db.db.prepare('SELECT * FROM job_recruiter WHERE job_id = ?').get('rec-1');
    assert.equal(row.boss_name, '王女士');
    assert.equal(row.boss_title, 'HRBP');
    assert.equal(row.boss_active, '今日活跃');
    assert.match(row.first_seen_at, /^20\d\d-/);

    const empty = makeJob('rec-1', { boss_name: '', boss_title: '', boss_active: '' });
    collector._upsertJobs([empty], '上海');
    const still = db.db.prepare('SELECT * FROM job_recruiter WHERE job_id = ?').get('rec-1');
    assert.equal(still.boss_name, '王女士');
    assert.equal(still.boss_title, 'HRBP');
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('BasicCollector.run：code=0 写入一页并完成', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-helper-run-'));
  const db = openDatabase({
    dbPath: path.join(tmp, 'jobs.db'),
    schemaPath: path.join(__dirname, '..', 'schema', 'init.sql'),
  });
  try {
    const cdp = {
      findBossTarget: async () => ({ id: 't1', url: 'https://www.zhipin.com/' }),
      ensureConnection: async () => {},
      waitForOrigin: async () => 'https://www.zhipin.com',
      fetchWapi: async () => ({
        httpStatus: 200,
        text: JSON.stringify({
          code: 0,
          message: 'Success',
          zpData: {
            hasMore: false,
            jobList: [
              {
                encryptJobId: 'run-1',
                securityId: 'sec-1',
                jobName: 'Python',
                brandName: '甲公司',
                salaryDesc: '20-30K',
                cityName: '上海',
                jobExperience: '3-5年',
                jobDegree: '本科',
                bossName: '不应保存',
              },
            ],
          },
        }),
      }),
    };

    const collector = new BasicCollector({
      cdp,
      config: {
        boss: {
          origin: 'https://www.zhipin.com',
          listApiPath: '/wapi/zpgeek/search/joblist.json',
          pageSize: 30,
          scene: 1,
          defaultPages: 3,
          maxPages: 3,
        },
        rateLimit: { listMinDelayMs: 2000 },
        cdp: { requestTimeoutMs: 1000 },
      },
      db,
      logger: { info: () => {}, warn: () => {} },
    });

    const run = await collector.run({ city: '上海', keyword: 'Python', pages: 3, onProgress: () => {} });
    assert.equal(run.state, 'completed');
    assert.equal(run.pagesDone, 1);
    assert.equal(run.requests, 1);
    assert.equal(run.inserted, 1);
    assert.equal(run.updated, 0);
    const row = db.db.prepare('SELECT * FROM jobs_basic WHERE job_id = ?').get('run-1');
    assert.equal(row.job_name, 'Python');
    assert.doesNotMatch(row.raw_json, /不应保存/);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('BasicCollector.run：code=37 立即停止，不写库', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-helper-run-'));
  const db = openDatabase({
    dbPath: path.join(tmp, 'jobs.db'),
    schemaPath: path.join(__dirname, '..', 'schema', 'init.sql'),
  });
  try {
    const cdp = {
      findBossTarget: async () => ({ id: 't1', url: 'https://www.zhipin.com/' }),
      ensureConnection: async () => {},
      waitForOrigin: async () => 'https://www.zhipin.com',
      fetchWapi: async () => ({
        httpStatus: 200,
        text: JSON.stringify({ code: 37, message: '您的环境存在异常.', zpData: {} }),
      }),
    };
    const collector = new BasicCollector({
      cdp,
      config: {
        boss: {
          origin: 'https://www.zhipin.com',
          listApiPath: '/wapi/zpgeek/search/joblist.json',
          pageSize: 30,
          scene: 1,
          defaultPages: 3,
          maxPages: 3,
        },
        rateLimit: { listMinDelayMs: 2000 },
        cdp: { requestTimeoutMs: 1000 },
      },
      db,
      logger: { info: () => {}, warn: () => {} },
    });

    const run = await collector.run({ city: '上海', keyword: 'Python', pages: 3, onProgress: () => {} });
    assert.equal(run.state, 'login_required');
    assert.equal(run.code, 37);
    assert.equal(run.requests, 1);
    assert.equal(run.pagesDone, 0);
    assert.equal(db.stats().jobsBasic, 0);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('queryJobs：城市、公司、薪资、经验、学历筛选与分页', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-helper-query-'));
  const db = openDatabase({
    dbPath: path.join(tmp, 'jobs.db'),
    schemaPath: path.join(__dirname, '..', 'schema', 'init.sql'),
  });
  try {
    const collector = new BasicCollector({
      cdp: {},
      config: {},
      db,
      logger: { info: () => {}, warn: () => {} },
    });
    collector._upsertJobs(
      [
        makeJob('a', {
          job_name: 'Python 后端',
          brand_name: '甲公司',
          salary_desc: '25-40K',
          city_name: '上海',
          boss_name: '李经理',
          boss_title: '技术负责人',
          boss_active: '今日活跃',
        }),
        makeJob('b', { job_name: 'Java 后端', brand_name: '乙公司', salary_desc: '15-20K', city_name: '上海', experience: '1-3年', degree: '大专' }),
        makeJob('c', { job_name: 'Python 数据', brand_name: '丙公司', salary_desc: '50-80K', city_name: '北京' }),
      ],
      '上海',
    );

    const all = queryJobs({ database: db, city: '上海', page: 1, pageSize: 50 });
    assert.equal(all.total, 2);
    assert.equal(all.summary.all, 2);

    const nationwide = queryJobs({ database: db, city: '全国', page: 1, pageSize: 50 });
    assert.equal(nationwide.total, 3);
    assert.equal(nationwide.summary.all, 3);

    const python = queryJobs({ database: db, city: '上海', keyword: 'Python', page: 1, pageSize: 50 });
    assert.equal(python.total, 1);
    assert.equal(python.jobs[0].job_id, 'a');
    assert.equal(python.jobs[0].boss_name, '李经理');
    assert.equal(python.jobs[0].boss_title, '技术负责人');

    const high = queryJobs({ database: db, city: '上海', salary: '30-50', page: 1, pageSize: 50 });
    assert.equal(high.total, 1);
    assert.equal(high.jobs[0].job_id, 'a');

    const junior = queryJobs({ database: db, city: '上海', experience: '1-3年', degree: '大专', page: 1, pageSize: 50 });
    assert.equal(junior.total, 1);
    assert.equal(junior.jobs[0].job_id, 'b');

    const company = queryJobs({ database: db, city: '上海', company: '乙', page: 1, pageSize: 50 });
    assert.equal(company.total, 1);
    assert.equal(company.jobs[0].job_id, 'b');

    const page = queryJobs({ database: db, city: '上海', page: 2, pageSize: 1 });
    assert.equal(page.total, 2);
    assert.equal(page.totalPages, 2);
    assert.equal(page.jobs.length, 1);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
