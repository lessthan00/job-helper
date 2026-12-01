'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openDatabase } = require('../src/db');
const { WatchStore } = require('../src/watch_store');

function tempDb() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boss-helper-watch-'));
  const db = openDatabase({
    dbPath: path.join(tmp, 'jobs.db'),
    schemaPath: path.join(__dirname, '..', 'schema', 'init.sql'),
  });
  return { db, tmp };
}

function seedJob(db, id, { city = '成都', fetched = 0 } = {}) {
  db.db
    .prepare(
      `INSERT INTO jobs_basic(job_id, security_id, job_name, brand_name, city_name,
        first_seen_at, last_checked_at, detail_fetched)
       VALUES (?, 'sec', ?, '公司', ?, '2026-12-01T10:00:00+08:00', '2026-12-01T10:00:00+08:00', ?)`,
    )
    .run(id, `职位-${id}`, city, fetched);
}

test('WatchStore：新增、去重更新、删除', () => {
  const { db, tmp } = tempDb();
  try {
    const store = new WatchStore({ db });
    const first = store.add({ city: '成都', keyword: '嵌入式', pages: 5, cityCode: '101270100' });
    assert.equal(first.updated, false);
    assert.equal(store.list().length, 1);

    const again = store.add({ city: '成都', keyword: '嵌入式', pages: 10 });
    assert.equal(again.updated, true);
    assert.equal(again.id, first.id);
    assert.equal(store.list()[0].pages, 10);

    assert.equal(store.remove(first.id), true);
    assert.equal(store.list().length, 0);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('WatchStore：按间隔判断到期，并按城市挑选待补详情', () => {
  const { db, tmp } = tempDb();
  try {
    const store = new WatchStore({ db });
    const { id } = store.add({ city: '成都', keyword: '', pages: 3 });

    // 第一次没有 last_run_at，应该到期
    assert.equal(store.due('2026-12-01T12:00:00+08:00', 60)?.id, id);
    store.touch(id, { state: 'completed', message: 'ok', at: '2026-12-01T12:00:00+08:00' });
    assert.equal(store.due('2026-12-01T12:30:00+08:00', 60), null);
    assert.equal(store.due('2026-12-01T13:01:00+08:00', 60)?.id, id);

    seedJob(db, 'a', { fetched: 0 });
    seedJob(db, 'b', { fetched: 1 });
    seedJob(db, 'c', { city: '上海', fetched: 0 });
    assert.equal(store.pendingDetailCount(), 2);
    assert.equal(store.pendingDetailCount('成都'), 1);
    assert.deepEqual(store.pickDetailIds({ city: '成都', limit: 10 }), ['a']);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
