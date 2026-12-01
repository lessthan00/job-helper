'use strict';

const { resolveCity } = require('./boss_api');
const { citiesOfProvince, resolveProvince } = require('./regions');
const { AppError } = require('./errors');
const { nowIso } = require('./time');

const ACTIVE_STATES = new Set(['starting', 'running', 'waiting', 'cancelling']);
const ATTENTION_STATES = new Set([
  'login_required',
  'risk_control',
  'challenge',
  'cooldown',
  'page_not_ready',
  'cdp_error',
]);

const META_ENABLED = 'autopilot_enabled';
const META_INTERVAL = 'autopilot_interval_minutes';

/**
 * 持续采集（自动巡检）。
 *
 * 设计原则：
 * - 只在系统空闲时跑；手动采集/详情优先，自动任务让路；
 * - 所有请求经过 RequestGate（串行 + 限速 + 预算 + 37/35 冷却）；
 * - 每轮先更新列表，再补一小批详情；详情没补完就下次继续；
 * - 遇到 37/35/验证页：暂停、弹出 BOSS 窗口、指数退避后只探测一次；
 * - 用户点“我已验证，继续”立即解除冷却并恢复。
 */
class AutoPilot {
  constructor({ app, config, db, logger, store }) {
    this.app = app;
    this.config = config;
    this.db = db;
    this.logger = logger;
    this.store = store;
    this.settings = { ...config.autopilot };

    this.enabled = this._readMeta(META_ENABLED) === '1';
    const savedInterval = Number(this._readMeta(META_INTERVAL));
    if (Number.isFinite(savedInterval) && savedInterval >= 5) {
      this.settings.intervalMinutes = savedInterval;
    }

    this.state = this.enabled ? 'idle' : 'disabled';
    this.message = this.enabled ? '等待首次巡检' : '自动采集未开启';
    this.attention = null;
    this.current = null;
    this.nextRunAt = null;
    this.lastCycleAt = null;
    this.lastResult = null;
    this._stopped = true;
    this._timer = null;
    this._loopRunning = false;
    this._loopQueued = false;
    this._activeCount = 0;
    this._runNow = false;
    this._probeAttempts = 0;
    this._probeAt = 0;
    this._warmupUntil = 0;
    this._lastDetailAt = 0;
    this._detailFailCount = 0;
    this._needProbe = false;
    this._basicOnly = false;
    this._startedAt = null;
  }

  _readMeta(key) {
    try {
      return this.db.db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key)?.value ?? null;
    } catch {
      return null;
    }
  }

  _writeMeta(key, value) {
    this.db.db
      .prepare(
        'INSERT INTO app_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(key, String(value));
  }

  start() {
    if (!this._stopped) return;
    this._stopped = false;
    this._startedAt = Date.now();
    this._warmupUntil = this._startedAt + (this.settings.warmupMs || 20000);
    // 启动后先做一次轻量登录探测，再开始任何列表/详情请求。
    this._needProbe = true;
    this.logger.info('自动采集已启动', {
      enabled: this.enabled,
      intervalMinutes: this.settings.intervalMinutes,
      queries: this.store.list().length,
    });
    this._loop();
  }

  stop() {
    this._stopped = true;
    if (this._timer) clearTimeout(this._timer);
    this._timer = null;
    this._loopQueued = false;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    this._writeMeta(META_ENABLED, this.enabled ? '1' : '0');
    if (this.enabled) {
      this.state = 'idle';
      this.message = '已开启，准备巡检';
      this._warmupUntil = Date.now() + Math.min(15000, this.settings.warmupMs || 15000);
      this.attention = null;
      this._probeAttempts = 0;
    } else {
      this.state = 'disabled';
      this.message = '自动采集已暂停';
      this.nextRunAt = null;
    }
    this.logger.info('自动采集开关', { enabled: this.enabled });
    this._wake();
    return this.snapshot();
  }

  setIntervalMinutes(minutes) {
    const value = Math.max(5, Math.min(24 * 60, Number(minutes) || 60));
    this.settings.intervalMinutes = value;
    this._writeMeta(META_INTERVAL, value);
    this._wake();
    return this.snapshot();
  }

  runNow() {
    if (!this.enabled) return this.setEnabled(true);
    this._basicOnly = false;
    this._runNow = true;
    this._warmupUntil = 0;
    this._wake();
    return this.snapshot();
  }

  /** 只拉列表基础信息，不补详情；用于先把职位库搭起来。 */
  runBasicOnly() {
    if (!this.enabled) {
      throw new AppError('AUTOPILOT_DISABLED', '请先开启自动采集，再执行“只采基础信息”');
    }
    if (this.attention || this.app.gate.blocked) {
      throw new AppError('AUTOPILOT_BUSY', '当前需要先处理登录/验证，稍后再试');
    }
    this._basicOnly = true;
    this._runNow = true;
    this._warmupUntil = 0;
    this.message = '只采基础信息：准备中…';
    this._wake();
    this.logger.info('自动采集：仅基础信息模式');
    return this.snapshot();
  }

  addQuery({ city, keyword = '', pages = 0, scope = 'city', province = null }) {
    const pageCount = Math.max(0, Number(pages) || 0);
    let added;
    if (scope === 'province') {
      const provinceName = resolveProvince(province || city);
      if (!provinceName) {
        throw new AppError('PROVINCE_INVALID', `无法识别省份：${province || city}`);
      }
      added = this.store.add({
        city: provinceName,
        cityCode: null,
        keyword: String(keyword || '').trim(),
        pages: pageCount,
        scope: 'province',
        province: provinceName,
      });
      this.logger.info('新增省份监控', {
        province: provinceName,
        cities: citiesOfProvince(provinceName).length,
        keyword,
        pages: pageCount,
      });
    } else {
      const info = resolveCity(city);
      added = this.store.add({
        city: info.name,
        cityCode: info.code,
        keyword: String(keyword || '').trim(),
        pages: pageCount,
        scope: 'city',
      });
      this.logger.info('新增城市监控', {
        city: info.name,
        keyword,
        pages: pageCount,
      });
    }
    this._wake();
    return { ...added, queries: this.store.list() };
  }

  removeQuery(id) {
    const removed = this.store.remove(id);
    this._wake();
    return { removed, queries: this.store.list() };
  }

  /** 用户确认已重新登录/完成验证：清冷却、清注意状态、马上继续。 */
  resume() {
    this.app.gate.clearBlock({ resetRisk: true, force: true });
    this.attention = null;
    this._probeAttempts = 0;
    this._probeAt = 0;
    this._needProbe = true;
    this.state = this.enabled ? 'idle' : 'disabled';
    this.message = '已恢复，先探测登录态';
    this._warmupUntil = 0;
    this._wake();
    return this.snapshot();
  }

  _beginTask() {
    this._activeCount += 1;
  }

  _endTask() {
    this._activeCount = Math.max(0, this._activeCount - 1);
  }

  isRunningTask() {
    return this._activeCount > 0;
  }

  snapshot() {
    return {
      enabled: this.enabled,
      state: this.state,
      message: this.message,
      intervalMinutes: this.settings.intervalMinutes,
      queries: this.store.list(),
      current: this.current,
      attention: this.attention,
      nextRunAt: this.nextRunAt,
      lastCycleAt: this.lastCycleAt,
      lastResult: this.lastResult,
      pendingDetails: this.store.pendingDetailCount(),
      warmup: this._warmupUntil > Date.now(),
      basicOnly: this._basicOnly,
      gate: this.app.gate.snapshot(),
    };
  }

  _wake() {
    if (this._stopped) return;
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    // 合并高频唤醒：同一时刻最多排队一个 loop。
    if (this._loopQueued) return;
    this._loopQueued = true;
    setImmediate(() => {
      this._loopQueued = false;
      this._loop();
    });
  }

  async _loop() {
    if (this._stopped) return;
    if (this._loopRunning) {
      // 正在跑的 loop 会负责安排下一轮，避免并行 loop 叠加定时器。
      this._loopQueued = true;
      return;
    }
    this._loopRunning = true;
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    try {
      await this._tick();
    } catch (error) {
      this.logger.error('自动采集循环异常', {
        error: error.message,
        stack: error.stack,
      });
      this.state = 'idle';
      this.message = `自动采集异常：${error.message || error}`;
    } finally {
      this._loopRunning = false;
    }
    if (this._stopped) return;
    if (this._loopQueued) {
      this._loopQueued = false;
      setImmediate(() => this._loop());
      return;
    }
    this._timer = setTimeout(() => this._loop(), this._nextDelay());
  }

  _nextDelay() {
    if (!this.enabled) return 30000;
    if (this._activeCount > 0) return 5000;
    const now = Date.now();
    if (this.attention) return Math.max(5000, Math.min(60000, this._probeAt - now));
    if (this.nextRunAt) return Math.max(3000, Math.min(60000, this.nextRunAt - now));
    return 10000;
  }

  async _tick() {
    if (this._stopped) return;
    if (!this.enabled) {
      this.state = 'disabled';
      this.nextRunAt = null;
      return;
    }
    if (this._activeCount > 0) return;
    if (Date.now() < this._warmupUntil) {
      this.state = 'warmup';
      this.message = '启动预热中，稍后开始自动巡检…';
      return;
    }
    const gate = this.app.gate;
    if (gate.blocked) {
      const block = gate.snapshot().block || {};
      // 预算用尽不是风控：只等待，不弹窗、不要求重新登录。
      if (String(block.reason || '').includes('budget')) {
        this.state = 'waiting';
        this.message = block.message || '请求预算用尽，等待恢复';
        this.nextRunAt = block.until || null;
        return;
      }
      this.attention = {
        type: block.reason || 'login_required',
        message: block.message || '请求已暂停',
        since: block.since ? new Date(block.since).toISOString() : new Date().toISOString(),
        retryAt: block.until ? new Date(block.until).toISOString() : null,
      };
      this.state = 'attention';
      this.message = this.attention.message;
      this.nextRunAt = block.until || null;
      return;
    }

    if (this.attention) {
      await this._maybeProbe();
      return;
    }

    if (this._needProbe) {
      await this._probeHealth();
      return;
    }

    let query = this.store.due(nowIso(), this.settings.intervalMinutes);
    if (!query && this._basicOnly) {
      // 只采基础信息时忽略巡检间隔，立即跑一轮列表。
      query = this.store.list().find((item) => item.enabled) || null;
    }
    if (query) {
      await this._runQuery(query);
      return;
    }

    const pending = this.store.pendingDetailCount();
    const detailWaitUntil = this.nextRunAt || 0;
    if (
      !this._basicOnly &&
      pending > 0 &&
      Date.now() >= detailWaitUntil &&
      Date.now() - this._lastDetailAt >= this.settings.detailIdleSeconds * 1000
    ) {
      await this._runDetailBatch(null);
      return;
    }

    this.state = 'idle';
    this.message = pending > 0 ? `等待补全 ${pending} 条详情…` : '本轮完成，等待下次巡检';
    const next = this.store.list().reduce((earliest, item) => {
      if (!item.enabled) return earliest;
      const base = item.lastRunAt ? Date.parse(item.lastRunAt) : 0;
      const at = base + this.settings.intervalMinutes * 60000;
      return earliest === null || at < earliest ? at : earliest;
    }, null);
    this.nextRunAt = next;
  }

  async _maybeProbe() {
    const now = Date.now();
    if (now < this._probeAt) {
      this.state = 'attention';
      return;
    }
    const city = this._probeCity();
    this.state = 'attention';
    this.message = '正在探测登录态…';
    const result = await this.app.session.check({ city, keyword: '', page: 1 });
    if (result.state === 'success' || result.state === 'logged_in') {
      this.logger.info('探测成功，自动采集恢复');
      this.attention = null;
      this._probeAttempts = 0;
      this._probeAt = 0;
      this.app.gate.clearBlock({ resetRisk: true });
      this._needProbe = false;
      this.state = 'idle';
      this.message = '登录态已恢复，继续自动采集';
      return;
    }
    this._probeAttempts += 1;
    const base = this.settings.probeBaseMs || 120000;
    const max = this.settings.probeMaxMs || 900000;
    const wait = Math.min(max, base * 2 ** Math.min(this._probeAttempts - 1, 4));
    this._probeAt = now + wait;
    this.attention = {
      ...(this.attention || {}),
      message: result.message || '需要重新登录或完成验证',
      type: result.state === 'risk_control' ? 'risk_control' : 'login_required',
      since: this.attention?.since || new Date().toISOString(),
      retryAt: new Date(this._probeAt).toISOString(),
    };
    this.message = `等待验证：${result.message || ''}（约 ${Math.round(wait / 60000)} 分钟后重试）`;
  }

  _probeCity() {
    const queries = this.store.list();
    const first = queries.find((item) => item.enabled) || queries[0] || null;
    if (!first) return '北京';
    if (first.scope === 'province') {
      return citiesOfProvince(first.province || first.city)[0] || '北京';
    }
    return first.city || '北京';
  }

  async _probeHealth() {
    const city = this._probeCity();
    this.state = 'idle';
    this.message = `检查登录态（${city}）…`;
    const result = await this.app.session.check({ city, keyword: '', page: 1 });
    if (result.state === 'success' || result.state === 'logged_in') {
      this._needProbe = false;
      this.attention = null;
      this._probeAttempts = 0;
      this._probeAt = 0;
      this.app.gate.clearBlock({ resetRisk: true });
      this.state = 'idle';
      this.message = '登录态正常，准备自动采集';
      this.logger.info('启动前登录探测通过', { city });
      return;
    }
    this._needProbe = true;
    this._setAttention(
      result.state === 'risk_control' ? 'risk_control' : 'login_required',
      result.message || '登录态未通过，请重新登录',
    );
  }

  _setAttention(type, message) {
    this.attention = {
      type,
      message,
      since: new Date().toISOString(),
      retryAt: new Date(Date.now() + (this.settings.probeBaseMs || 120000)).toISOString(),
    };
    this._probeAttempts = 0;
    this._probeAt = Date.now() + (this.settings.probeBaseMs || 120000);
    this.state = 'attention';
    this.message = message;
    this.app.focusBossWindow();
  }

  async _pause(ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (this._stopped) return;
      await new Promise((resolve) => setTimeout(resolve, Math.min(1000, end - Date.now())));
    }
  }

  _pagesOf(query) {
    const p = Number(query.pages) || 0;
    if (p <= 0) return 0;
    const max = Number(this.config.boss.maxPages) || 0;
    return max > 0 ? Math.min(p, max) : p;
  }

  _pauseForBudget(result) {
    this.state = 'waiting';
    this.message = result.message || '请求预算用尽，等待恢复';
    this.nextRunAt = result.retryAt || null;
  }

  async _runQuery(query) {
    if (query.scope === 'province') return this._runProvince(query);
    this._beginTask();
    try {
      const stop = await this._runCityTask(query, query.city);
      if (!stop) {
        this.store.touch(query.id, {
          state: 'completed',
          message: '完成',
          resetCursor: true,
        });
      }
    } finally {
      this._endTask();
      this.current = null;
      this._basicOnly = false;
    }
  }

  async _runProvince(query) {
    const provinceName = query.province || query.city;
    const cities = citiesOfProvince(provinceName);
    if (cities.length === 0) {
      // 配置错误不应反复弹窗/探测：直接禁用该条件并提示。
      this.store.touch(query.id, { state: 'invalid', message: `省份无法解析：${provinceName}` });
      this.store.setEnabled(query.id, false);
      this.state = 'idle';
      this.message = `省份无法解析，已停用该条件：${provinceName}`;
      this.logger.warn('自动采集条件无效，已停用', { province: provinceName, id: query.id });
      return;
    }
    let cursor = Math.min(Math.max(0, Number(query.cursor) || 0), cities.length);
    this.logger.info('自动采集：省份巡检', {
      province: provinceName,
      cities: cities.length,
      cursor,
    });
    this._beginTask();
    try {
      while (cursor < cities.length) {
        const city = cities[cursor];
        this.current = {
          kind: 'list',
          city,
          province: provinceName,
          index: cursor + 1,
          total: cities.length,
        };
        const stop = await this._runCityTask(query, city);
        cursor += 1;
        this.store.setCursor(query.id, cursor);
        if (stop) return;
        const pauseSec = Math.max(0, Number(this.settings.cityPauseSec) || 0);
        if (pauseSec > 0 && cursor < cities.length) {
          this.state = 'waiting';
          this.message = `城市间暂停 ${pauseSec} 秒…`;
          await this._pause(pauseSec * 1000);
        }
      }
      this.store.touch(query.id, {
        state: 'completed',
        message: `已完成 ${cities.length} 个城市`,
        resetCursor: true,
      });
      this._basicOnly = false;
      this.lastCycleAt = new Date().toISOString();
    } finally {
      this._endTask();
      this.current = null;
    }
  }

  _syncLogin(result) {
    if (!result || !result.state) return;
    if (!['completed', 'login_required', 'risk_control', 'challenge'].includes(result.state)) return;
    this.app.session.lastCheck = {
      state: result.state === 'completed' ? 'logged_in' : result.state,
      code: result.code ?? null,
      message: result.message || '',
      checkedAt: new Date().toISOString(),
      total: result.seen ?? null,
    };
  }

  async _runCityTask(query, city) {
    const pages = this._pagesOf(query);
    const pageText = pages === 0 ? '全部页' : `${pages} 页`;
    this.state = 'list';
    this.message = `更新列表：${city} · ${query.keyword || '全部'}（${pageText}）`;
    this.logger.info('自动采集：开始更新列表', { city, keyword: query.keyword, pages });
    this.current = { kind: 'list', city, keyword: query.keyword, pages };

    let result;
    try {
      result = await this.app.collector.run({
        city,
        keyword: query.keyword,
        pages,
        onProgress: (snapshot) => {
          this.app.collection = snapshot;
          this.message = snapshot.message || this.message;
        },
      });
      this.app.collection = result;
    } catch (error) {
      this.logger.error('自动采集：列表更新异常', { error });
      this._setAttention('error', `列表更新异常：${error.message}`);
      return true;
    }

    this._syncLogin(result);
    this.lastCycleAt = new Date().toISOString();
    this.lastResult = {
      kind: 'list',
      state: result.state,
      city,
      keyword: query.keyword,
      inserted: result.inserted,
      updated: result.updated,
      at: this.lastCycleAt,
    };

    if (result.state === 'cooldown') {
      if (String(result.reason || '').includes('budget')) {
        this._pauseForBudget(result);
        return true;
      }
      this._setAttention('login_required', result.message || '需要重新登录/验证');
      return true;
    }
    if (ATTENTION_STATES.has(result.state)) {
      this._setAttention(result.state, result.message || '需要处理登录/验证');
      return true;
    }

    if (this._basicOnly) {
      this.state = 'idle';
      this.message = `仅基础信息：${city} 完成`;
      return false;
    }

    return this._runDetailBatch(city);
  }

  async _runDetailBatch(city) {
    const ids = this.store.pickDetailIds({
      city,
      limit: this.settings.detailBatch,
    });
    if (ids.length === 0) {
      this.state = 'idle';
      this.message = city ? `${city} 暂无待补全详情` : '暂无待补全详情';
      return false;
    }
    this._beginTask();
    this.current = { kind: 'detail', city, count: ids.length };
    this.state = 'detail';
    this.message = `补全详情：${ids.length} 条${city ? `（${city}）` : ''}`;
    this.logger.info('自动采集：开始补全详情', { city, count: ids.length });

    let result;
    try {
      result = await this.app.detailCollector.run({
        jobIds: ids,
        onProgress: (snapshot) => {
          this.app.detail = snapshot;
          this.message = snapshot.message || this.message;
        },
      });
      this.app.detail = result;
    } catch (error) {
      this.logger.error('自动采集：详情补全异常', { error });
      this._setAttention('error', `详情补全异常：${error.message}`);
      return true;
    } finally {
      this._endTask();
    }

    this._lastDetailAt = Date.now();
    if (result.state === 'failed') {
      this._detailFailCount += 1;
      if (this._detailFailCount >= 3) {
        this._detailFailCount = 0;
        this.state = 'waiting';
        this.message = '详情连续失败 3 批，暂停 30 分钟再试';
        this.nextRunAt = Date.now() + 30 * 60 * 1000;
        this.logger.warn('详情连续失败，暂停 30 分钟');
      }
    } else {
      this._detailFailCount = 0;
      this.nextRunAt = null;
    }
    this.lastCycleAt = new Date().toISOString();
    this.lastResult = {
      kind: 'detail',
      state: result.state,
      succeeded: result.succeeded,
      failed: result.failed,
      at: this.lastCycleAt,
    };

    if (result.state === 'cooldown') {
      if (String(result.reason || '').includes('budget')) {
        this._pauseForBudget(result);
        return true;
      }
      this._setAttention('login_required', result.message || '需要重新登录/验证');
      return true;
    }
    if (ATTENTION_STATES.has(result.state)) {
      this._setAttention(result.state, result.message || '需要处理登录/验证');
      return true;
    }

    if (result.state === 'failed') {
      if (this.state !== 'waiting') {
        this.state = 'idle';
        this.message = `详情批次失败：${result.failed} 条`;
      }
      return false;
    }

    this.state = 'idle';
    this.message = `详情批次完成：成功 ${result.succeeded} 条`;
    return false;
  }
}

module.exports = { AutoPilot, ACTIVE_STATES };
