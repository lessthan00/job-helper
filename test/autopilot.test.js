'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openDatabase } = require('../src/db');
const { WatchStore } = require('../src/watch_store');
const { AutoPilot } = require('../src/autopilot');

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-helper-auto-'));
  const db = openDatabase({
    dbPath: path.join(tmp, 'jobs.db'),
    schemaPath: path.join(__dirname, '..', 'schema', 'init.sql'),
  });
  const store = new WatchStore({ db });
  const calls = { list: [], detail: [], focus: 0 };
  const app = {
    gate: {
      blocked: false,
      snapshot: () => ({ blocked: false, block: null }),
      clearBlock: () => {},
    },
    collection: null,
    detail: null,
    focusBossWindow: () => {
      calls.focus += 1;
    },
    session: {
      check: async () => ({ state: 'success' }),
    },
    collector: {
      run: async (options) => {
        calls.list.push(options);
        return {
          state: 'completed',
          inserted: 2,
          updated: 1,
          message: 'ok',
          seen: 2,
          pagesDone: options.pages,
        };
      },
    },
    detailCollector: {
      run: async (options) => {
        calls.detail.push(options);
        return { state: 'completed', succeeded: options.jobIds.length, failed: 0, message: 'ok' };
      },
    },
  };
  const config = {
    boss: { maxPages: 0 },
    autopilot: {
      enabled: false,
      intervalMinutes: 60,
      detailBatch: 40,
      detailIdleSeconds: 180,
      probeBaseMs: 120000,
      probeMaxMs: 900000,
      warmupMs: 20000,
    },
  };
  const autopilot = new AutoPilot({
    app,
    config,
    db,
    logger: { info() {}, warn() {}, error() {} },
    store,
  });
  return { tmp, db, store, app, autopilot, calls, config };
}

function finish(ctx) {
  ctx.autopilot.stop();
  ctx.db.close();
  fs.rmSync(ctx.tmp, { recursive: true, force: true });
}

test('AutoPilot：关闭时不发请求', async () => {
  const ctx = setup();
  try {
    ctx.store.add({ city: '成都', keyword: '嵌入式', pages: 5 });
    ctx.autopilot.enabled = false;
    ctx.autopilot._stopped = false;
    await ctx.autopilot._tick();
    assert.equal(ctx.calls.list.length, 0);
    assert.equal(ctx.autopilot.state, 'disabled');
  } finally {
    finish(ctx);
  }
});

test('AutoPilot：到期条件先更新列表再补详情，页数受 maxPages 限制', async () => {
  const ctx = setup();
  try {
    ctx.store.add({ city: '成都', keyword: '嵌入式', pages: 30 });
    ctx.db.db
      .prepare(
        `INSERT INTO jobs_basic(job_id, security_id, job_name, city_name, first_seen_at, last_checked_at)
         VALUES ('j1', 'sec', '职位', '成都', '2026-12-01T10:00:00+08:00', '2026-12-01T10:00:00+08:00')`,
      )
      .run();
    ctx.autopilot.enabled = true;
    ctx.autopilot._stopped = false;
    ctx.autopilot._warmupUntil = 0;
    await ctx.autopilot._tick();
    assert.equal(ctx.calls.list.length, 1);
    assert.equal(ctx.calls.list[0].pages, 30);
    assert.equal(ctx.calls.detail.length, 1);
    assert.deepEqual(ctx.calls.detail[0].jobIds, ['j1']);
  } finally {
    finish(ctx);
  }
});

test('AutoPilot：省份条件会展开城市并保留 cursor', async () => {
  const ctx = setup();
  try {
    ctx.store.add({
      city: '北京市',
      province: '北京市',
      cityCode: null,
      keyword: '嵌入式',
      pages: 0,
      scope: 'province',
    });
    ctx.autopilot.enabled = true;
    ctx.autopilot._stopped = false;
    ctx.autopilot._warmupUntil = 0;
    await ctx.autopilot._tick();
    assert.equal(ctx.calls.list.length, 1);
    assert.equal(ctx.calls.list[0].city, '北京');
    assert.equal(ctx.calls.list[0].pages, 0);
    const query = ctx.store.list()[0];
    assert.equal(query.cursor, 0);
    assert.equal(query.lastRunAt !== null, true);
  } finally {
    finish(ctx);
  }
});

test('AutoPilot：省份中途遇到 37 会保存 cursor，恢复后从下一个城市继续', async () => {
  const ctx = setup();
  try {
    ctx.store.add({
      city: '四川省',
      province: '四川省',
      cityCode: null,
      keyword: '嵌入式',
      pages: 0,
      scope: 'province',
    });
    let calls = 0;
    ctx.app.collector.run = async (options) => {
      calls += 1;
      ctx.calls.list.push(options);
      if (calls === 1) {
        return { state: 'login_required', message: '需要重新登录', inserted: 0, updated: 0 };
      }
      return { state: 'completed', message: 'ok', inserted: 0, updated: 0 };
    };
    ctx.autopilot.enabled = true;
    ctx.autopilot._stopped = false;
    ctx.autopilot._warmupUntil = 0;
    await ctx.autopilot._tick();
    assert.equal(ctx.autopilot.state, 'attention');
    assert.equal(ctx.store.list()[0].cursor, 1);
    assert.equal(ctx.autopilot.isRunningTask(), false);

    ctx.autopilot.resume();
    ctx.autopilot._warmupUntil = 0;
    ctx.autopilot._needProbe = false;
    await ctx.autopilot._tick();
    assert.ok(ctx.calls.list.length >= 2);
    assert.equal(ctx.calls.list[1].city, '自贡');
  } finally {
    finish(ctx);
  }
});

test('AutoPilot：省份条件的登录探测使用省内城市而不是省名', async () => {
  const ctx = setup();
  try {
    ctx.store.add({
      city: '四川省',
      province: '四川省',
      cityCode: null,
      keyword: '',
      pages: 0,
      scope: 'province',
    });
    let probedCity = null;
    ctx.app.session.check = async ({ city }) => {
      probedCity = city;
      return { state: 'success' };
    };
    ctx.autopilot.attention = { type: 'login_required', message: '需要登录' };
    ctx.autopilot.enabled = true;
    ctx.autopilot._probeAt = 0;
    await ctx.autopilot._maybeProbe();
    assert.equal(probedCity, '成都');
    assert.equal(ctx.autopilot.attention, null);
  } finally {
    finish(ctx);
  }
});

test('AutoPilot：只采基础信息时跳过详情补全', async () => {
  const ctx = setup();
  try {
    ctx.store.add({ city: '成都', keyword: '', pages: 0 });
    ctx.db.db
      .prepare(
        `INSERT INTO jobs_basic(job_id, security_id, job_name, city_name, first_seen_at, last_checked_at)
         VALUES ('j-basic', 'sec', '基础职位', '成都', '2026-12-01T10:00:00+08:00', '2026-12-01T10:00:00+08:00')`,
      )
      .run();
    ctx.autopilot.enabled = true;
    ctx.autopilot._stopped = false;
    ctx.autopilot._warmupUntil = 0;
    ctx.autopilot._basicOnly = true;
    await ctx.autopilot._tick();
    assert.equal(ctx.calls.list.length, 1);
    assert.equal(ctx.calls.detail.length, 0);
    assert.equal(ctx.autopilot._basicOnly, false);
  } finally {
    finish(ctx);
  }
});

test('AutoPilot：启动/恢复后先做一次轻量登录探测', async () => {
  const ctx = setup();
  try {
    let checks = 0;
    ctx.app.session.check = async () => {
      checks += 1;
      return { state: 'success' };
    };
    ctx.store.add({ city: '成都', keyword: '', pages: 0 });
    ctx.autopilot.enabled = true;
    ctx.autopilot._stopped = false;
    ctx.autopilot._warmupUntil = 0;
    ctx.autopilot._needProbe = true;
    await ctx.autopilot._tick();
    assert.equal(checks, 1);
    assert.equal(ctx.calls.list.length, 0);
    assert.equal(ctx.autopilot._needProbe, false);

    await ctx.autopilot._tick();
    assert.equal(ctx.calls.list.length, 1);
  } finally {
    finish(ctx);
  }
});

test('AutoPilot：无效省份会停用条件而不是反复弹窗', async () => {
  const ctx = setup();
  try {
    ctx.store.add({
      city: '不存在省',
      province: '不存在省',
      cityCode: null,
      keyword: '',
      pages: 0,
      scope: 'province',
    });
    ctx.autopilot.enabled = true;
    ctx.autopilot._stopped = false;
    ctx.autopilot._warmupUntil = 0;
    await ctx.autopilot._tick();
    assert.equal(ctx.calls.list.length, 0);
    assert.equal(ctx.calls.focus, 0);
    assert.equal(ctx.store.list()[0].enabled, false);
  } finally {
    finish(ctx);
  }
});

test('AutoPilot：并行调用 _loop 不会重复执行 tick', async () => {
  const ctx = setup();
  try {
    ctx.autopilot._stopped = false;
    let ticks = 0;
    ctx.autopilot._tick = async () => {
      ticks += 1;
      await new Promise((r) => setTimeout(r, 20));
    };
    await Promise.all([ctx.autopilot._loop(), ctx.autopilot._loop()]);
    ctx.autopilot.stop();
    assert.equal(ticks, 1);
  } finally {
    finish(ctx);
  }
});

test('AutoPilot：详情连续失败 3 批后暂停 30 分钟', async () => {
  const ctx = setup();
  try {
    ctx.store.add({ city: '成都', keyword: '', pages: 0 });
    ctx.db.db
      .prepare(
        `INSERT INTO jobs_basic(job_id, security_id, job_name, city_name, first_seen_at, last_checked_at)
         VALUES ('bad-1', 'sec', '失败职位', '成都', '2026-12-01T10:00:00+08:00', '2026-12-01T10:00:00+08:00')`,
      )
      .run();
    ctx.app.detailCollector.run = async () => ({
      state: 'failed',
      succeeded: 0,
      failed: 1,
      message: '连续失败',
    });
    ctx.autopilot.enabled = true;
    ctx.autopilot._stopped = false;
    for (let i = 0; i < 3; i += 1) {
      await ctx.autopilot._runDetailBatch('成都');
    }
    assert.equal(ctx.autopilot.state, 'waiting');
    assert.ok(ctx.autopilot.nextRunAt > Date.now());
  } finally {
    finish(ctx);
  }
});

test('AutoPilot：列表返回 login_required 时进入注意状态并聚焦窗口', async () => {
  const ctx = setup();
  try {
    ctx.store.add({ city: '成都', keyword: '', pages: 3 });
    ctx.app.collector.run = async () => ({
      state: 'login_required',
      message: '需要重新登录',
      inserted: 0,
      updated: 0,
    });
    ctx.autopilot.enabled = true;
    ctx.autopilot._stopped = false;
    ctx.autopilot._warmupUntil = 0;
    await ctx.autopilot._tick();
    assert.equal(ctx.autopilot.state, 'attention');
    assert.equal(ctx.calls.focus, 1);
    assert.equal(ctx.calls.detail.length, 0);
  } finally {
    finish(ctx);
  }
});

