'use strict';

const { nowIso } = require('./time');

/**
 * 持续采集的监控条件（watch_queries）。
 * 一条记录 = 城市 + 关键词（+ 页数），自动任务按 last_run_at + 间隔轮转。
 */
class WatchStore {
  constructor({ db }) {
    // db 既可以是 openDatabase 返回的包装对象，也可以是裸 DatabaseSync。
    this.conn = db.db || db;
    this.db = db;
    this.stmt = {
      list: this.conn.prepare(
        `SELECT id, city, city_code, keyword, pages, enabled, last_run_at, last_state, last_message,
                created_at, updated_at
           FROM watch_queries
          ORDER BY enabled DESC, COALESCE(last_run_at, '') ASC, id ASC`,
      ),
      get: this.conn.prepare('SELECT * FROM watch_queries WHERE id = ?'),
      insert: this.conn.prepare(
        `INSERT INTO watch_queries(city, city_code, keyword, pages, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
      ),
      update: this.conn.prepare(
        `UPDATE watch_queries
            SET pages = ?, city_code = ?, enabled = 1, updated_at = ?
          WHERE id = ?`,
      ),
      remove: this.conn.prepare('DELETE FROM watch_queries WHERE id = ?'),
      setEnabled: this.conn.prepare('UPDATE watch_queries SET enabled = ?, updated_at = ? WHERE id = ?'),
      touch: this.conn.prepare(
        'UPDATE watch_queries SET last_run_at = ?, last_state = ?, last_message = ? WHERE id = ?',
      ),
      due: this.conn.prepare(
        `SELECT * FROM watch_queries
          WHERE enabled = 1 AND (last_run_at IS NULL OR last_run_at <= ?)
          ORDER BY last_run_at IS NULL DESC, COALESCE(last_run_at, '') ASC, id ASC
          LIMIT 1`,
      ),
      pendingDetails: this.conn.prepare(
        `SELECT COUNT(*) AS n FROM jobs_basic
          WHERE detail_fetched = 0 AND unavailable = 0`,
      ),
      pendingDetailsByCity: this.conn.prepare(
        `SELECT COUNT(*) AS n FROM jobs_basic
          WHERE detail_fetched = 0 AND unavailable = 0 AND city_name = ?`,
      ),
      pickDetails: this.conn.prepare(
        `SELECT job_id FROM jobs_basic
          WHERE detail_fetched = 0 AND unavailable = 0
          ORDER BY first_seen_at DESC
          LIMIT ?`,
      ),
      pickDetailsByCity: this.conn.prepare(
        `SELECT job_id FROM jobs_basic
          WHERE detail_fetched = 0 AND unavailable = 0 AND city_name = ?
          ORDER BY first_seen_at DESC
          LIMIT ?`,
      ),
    };
  }

  list() {
    return this.stmt.list.all().map((row) => ({
      id: row.id,
      city: row.city,
      cityCode: row.city_code,
      keyword: row.keyword,
      pages: row.pages,
      enabled: Boolean(row.enabled),
      lastRunAt: row.last_run_at,
      lastState: row.last_state,
      lastMessage: row.last_message,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  add({ city, cityCode = null, keyword = '', pages = 5 }) {
    const name = String(city || '').trim();
    if (!name) throw new Error('城市不能为空');
    const key = String(keyword || '').trim();
    const pageCount = Math.max(1, Math.min(50, Number(pages) || 5));
    const ts = nowIso();
    const existing = this.conn
      .prepare('SELECT id FROM watch_queries WHERE city = ? AND keyword = ?')
      .get(name, key);
    if (existing) {
      this.stmt.update.run(pageCount, cityCode, ts, existing.id);
      return { id: existing.id, updated: true };
    }
    const info = this.stmt.insert.run(name, cityCode, key, pageCount, ts, ts);
    return { id: Number(info.lastInsertRowid), updated: false };
  }

  remove(id) {
    const info = this.stmt.remove.run(Number(id));
    return info.changes > 0;
  }

  setEnabled(id, enabled) {
    const info = this.stmt.setEnabled.run(enabled ? 1 : 0, nowIso(), Number(id));
    return info.changes > 0;
  }

  touch(id, { state = null, message = null, at = nowIso() } = {}) {
    this.stmt.touch.run(at, state, message, Number(id));
  }

  /** 取一条到期的监控条件；intervalMinutes 为两次同一条件的最小间隔。 */
  due(now, intervalMinutes) {
    const threshold = new Date(
      new Date(now).getTime() - Math.max(1, intervalMinutes) * 60 * 1000,
    ).toISOString();
    // DB 里是带时区的本地时间；这里统一用同一时区格式比较。
    const { isoWithOffset } = require('./time');
    const localThreshold = isoWithOffset(new Date(threshold));
    const row = this.stmt.due.get(localThreshold);
    return row ? this._map(row) : null;
  }

  pendingDetailCount(city) {
    if (city) return Number(this.stmt.pendingDetailsByCity.get(city)?.n ?? 0);
    return Number(this.stmt.pendingDetails.get()?.n ?? 0);
  }

  pickDetailIds({ city = null, limit = 40 } = {}) {
    const rows = city
      ? this.stmt.pickDetailsByCity.all(city, Math.max(1, limit))
      : this.stmt.pickDetails.all(Math.max(1, limit));
    return rows.map((row) => row.job_id);
  }

  _map(row) {
    return {
      id: row.id,
      city: row.city,
      cityCode: row.city_code,
      keyword: row.keyword,
      pages: row.pages,
      enabled: Boolean(row.enabled),
      lastRunAt: row.last_run_at,
      lastState: row.last_state,
      lastMessage: row.last_message,
    };
  }
}

module.exports = { WatchStore };
