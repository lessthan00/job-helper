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
        `SELECT id, scope, city, province, city_code, keyword, pages, cursor, enabled,
                last_run_at, last_state, last_message, created_at, updated_at
           FROM watch_queries
          ORDER BY enabled DESC, COALESCE(last_run_at, '') ASC, id ASC`,
      ),
      get: this.conn.prepare('SELECT * FROM watch_queries WHERE id = ?'),
      insert: this.conn.prepare(
        `INSERT INTO watch_queries(scope, city, province, city_code, keyword, pages, cursor, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, 1, ?, ?)`,
      ),
      update: this.conn.prepare(
        `UPDATE watch_queries
            SET scope = ?, pages = ?, province = ?, city_code = ?, cursor = 0, enabled = 1, updated_at = ?
          WHERE id = ?`,
      ),
      remove: this.conn.prepare('DELETE FROM watch_queries WHERE id = ?'),
      setEnabled: this.conn.prepare('UPDATE watch_queries SET enabled = ?, updated_at = ? WHERE id = ?'),
      setCursor: this.conn.prepare('UPDATE watch_queries SET cursor = ? WHERE id = ?'),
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
      scope: row.scope || 'city',
      city: row.city,
      province: row.province,
      cityCode: row.city_code,
      keyword: row.keyword,
      pages: row.pages,
      cursor: row.cursor || 0,
      enabled: Boolean(row.enabled),
      lastRunAt: row.last_run_at,
      lastState: row.last_state,
      lastMessage: row.last_message,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  add({ city, cityCode = null, keyword = '', pages = 0, scope = 'city', province = null }) {
    const name = String(city || '').trim();
    if (!name) throw new Error('城市/省份不能为空');
    const key = String(keyword || '').trim();
    const pageCount = Math.max(0, Number(pages) || 0);
    const ts = nowIso();
    const normalizedScope = scope === 'province' ? 'province' : 'city';
    const existing = this.conn
      .prepare('SELECT id FROM watch_queries WHERE city = ? AND keyword = ?')
      .get(name, key);
    if (existing) {
      this.stmt.update.run(normalizedScope, pageCount, province, cityCode, ts, existing.id);
      return { id: existing.id, updated: true };
    }
    const info = this.stmt.insert.run(
      normalizedScope,
      name,
      province,
      cityCode,
      key,
      pageCount,
      ts,
      ts,
    );
    return { id: Number(info.lastInsertRowid), updated: false };
  }

  setCursor(id, cursor) {
    this.stmt.setCursor.run(Math.max(0, Number(cursor) || 0), Number(id));
  }

  remove(id) {
    const info = this.stmt.remove.run(Number(id));
    return info.changes > 0;
  }

  setEnabled(id, enabled) {
    const info = this.stmt.setEnabled.run(enabled ? 1 : 0, nowIso(), Number(id));
    return info.changes > 0;
  }

  touch(id, { state = null, message = null, at = nowIso(), resetCursor = false } = {}) {
    this.stmt.touch.run(at, state, message, Number(id));
    if (resetCursor) this.stmt.setCursor.run(0, Number(id));
  }

  /** 取一条到期的监控条件；intervalMinutes 为两次同一条件的最小间隔。 */
  due(now, intervalMinutes) {
    // 用时间戳比较，避免时区/夏令时变化导致字符串比较错乱。
    const nowMs = new Date(now).getTime();
    const threshold = nowMs - Math.max(1, intervalMinutes) * 60 * 1000;
    const candidates = this.list()
      .filter((item) => item.enabled)
      .filter((item) => {
        if (!item.lastRunAt) return true;
        const last = Date.parse(item.lastRunAt);
        return Number.isNaN(last) ? true : last <= threshold;
      })
      .sort((a, b) => {
        const ta = a.lastRunAt ? Date.parse(a.lastRunAt) : 0;
        const tb = b.lastRunAt ? Date.parse(b.lastRunAt) : 0;
        return ta - tb || a.id - b.id;
      });
    return candidates[0] || null;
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
      scope: row.scope || 'city',
      city: row.city,
      province: row.province,
      cityCode: row.city_code,
      keyword: row.keyword,
      pages: row.pages,
      cursor: row.cursor || 0,
      enabled: Boolean(row.enabled),
      lastRunAt: row.last_run_at,
      lastState: row.last_state,
      lastMessage: row.last_message,
    };
  }
}

module.exports = { WatchStore };
