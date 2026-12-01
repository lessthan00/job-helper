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
    isManualBusy: () => false,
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

test('AutoPilot：手动任务进行中时让路', async () => {
  const ctx = setup();
  try {
    ctx.store.add({ city: '成都', keyword: '', pages: 3 });
    ctx.app.isManualBusy = () => true;
    ctx.autopilot.enabled = true;
    ctx.autopilot._stopped = false;
    ctx.autopilot._warmupUntil = 0;
    await ctx.autopilot._tick();
    assert.equal(ctx.calls.list.length, 0);
    assert.equal(ctx.autopilot.state, 'waiting');
  } finally {
    finish(ctx);
  }
});
