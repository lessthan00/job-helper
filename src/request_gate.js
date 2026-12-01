'use strict';

const { AppError } = require('./errors');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * 所有 BOSS /wapi 请求的唯一闸门。
 *
 * 目标不是“提速”，而是把封号概率压到最低：
 * - 全局串行：同一时刻只允许一个 /wapi 请求，手动/自动/体检都排队；
 * - 硬间隔：同类请求之间至少等 N 秒（带随机抖动），并额外保证全局最小间隔；
 * - 小时/天预算：超过预算不再发请求，等到下一个窗口；
 * - 风控退避：code=37/35 后进入冷却，5 分钟起步指数退避，最长 60 分钟；
 * - 冷却期间任何调用直接拒绝，绝不重试轰炸。
 *
 * 说明：这是降低风险，不是“保证不封”。平台策略变化时仍需人工判断。
 */
class RequestGate {
  constructor({
    config = {},
    logger,
    now = () => Date.now(),
    random = Math.random,
    onBlocked = null,
    onRequest = null,
    onCleared = null,
    initialBlock = null,
  } = {}) {
    const rate = config.rateLimit || {};
    this.logger = logger;
    this.now = now;
    this.random = random;
    this.onBlocked = onBlocked;
    this.onRequest = onRequest;
    this.onCleared = onCleared;

    this.gaps = {
      list: rate.gateListGapMs || [2800, 4800],
      detail: rate.gateDetailGapMs || [3200, 6200],
      check: rate.gateCheckGapMs || [8000, 14000],
      other: rate.gateOtherGapMs || [3000, 6000],
    };
    this.globalGapMs = rate.gateGlobalGapMs ?? 2000;
    this.budgets = {
      hour: {
        total: rate.hourlyRequestBudget ?? 220,
        list: rate.hourlyListBudget ?? 40,
        detail: rate.hourlyDetailBudget ?? 160,
        check: rate.hourlyCheckBudget ?? 12,
      },
      day: {
        total: rate.dailyRequestBudget ?? 1400,
      },
    };
    this.cooldownBaseMs = rate.riskCooldownBaseMs ?? 5 * 60 * 1000;
    this.cooldownMaxMs = rate.riskCooldownMaxMs ?? 60 * 60 * 1000;

    this._queue = Promise.resolve();
    this._lastAnyAt = 0;
    this._lastAt = { list: 0, detail: 0, check: 0, other: 0 };
    this._history = [];
    this._block = null;
    this._riskLevel = 0;
    if (initialBlock && Number(initialBlock.until) > this.now()) {
      this._block = { ...initialBlock };
      this._riskLevel = Number(initialBlock.level) || 1;
      this.logger?.warn('从持久化状态恢复请求冷却', {
        code: this._block.code,
        until: new Date(this._block.until).toISOString(),
        remainingMs: this._block.until - this.now(),
      });
    }
    this._lastCleanAt = now();
    this._stats = { list: 0, detail: 0, check: 0, other: 0, blocked: 0 };
  }

  _gapFor(kind) {
    const [min, max] = this.gaps[kind] || this.gaps.other;
    const low = Math.min(min, max);
    const high = Math.max(min, max);
    return Math.round(low + this.random() * (high - low));
  }

  _prune(now) {
    const cutoff = now - DAY_MS;
    while (this._history.length && this._history[0].at < cutoff) this._history.shift();
  }

  _countSince(since) {
    let total = 0;
    const byKind = { list: 0, detail: 0, check: 0, other: 0 };
    for (const item of this._history) {
      if (item.at < since) continue;
      total += 1;
      byKind[item.kind] = (byKind[item.kind] || 0) + 1;
    }
    return { total, byKind };
  }

  _checkBudget(kind, now) {
    this._prune(now);
    const hour = this._countSince(now - HOUR_MS);
    const day = this._countSince(now - DAY_MS);
    if (day.total >= this.budgets.day.total) {
      return {
        reason: 'day_budget',
        message: `今日请求预算已用完（${day.total}/${this.budgets.day.total}），明天再继续`,
        retryAt: this._nextDayStart(now),
      };
    }
    if (hour.total >= this.budgets.hour.total) {
      return {
        reason: 'hour_budget',
        message: `本小时请求已达上限（${hour.total}/${this.budgets.hour.total}），下个整点继续`,
        retryAt: this._nextHourStart(now),
      };
    }
    const kindLimit = this.budgets.hour[kind];
    if (Number.isFinite(kindLimit) && hour.byKind[kind] >= kindLimit) {
      return {
        reason: 'kind_budget',
        message: `${kind} 请求已达本小时上限（${hour.byKind[kind]}/${kindLimit}），下个整点继续`,
        retryAt: this._nextHourStart(now),
      };
    }
    return null;
  }

  _nextHourStart(now) {
    const date = new Date(now);
    date.setMinutes(0, 0, 0);
    return date.getTime() + HOUR_MS;
  }

  _nextDayStart(now) {
    const date = new Date(now);
    date.setHours(24, 0, 0, 0);
    return date.getTime();
  }

  get blocked() {
    return Boolean(this._block && this.now() < this._block.until);
  }

  snapshot() {
    const now = this.now();
    const hour = this._countSince(now - HOUR_MS);
    return {
      blocked: this.blocked,
      block: this._block ? { ...this._block } : null,
      riskLevel: this._riskLevel,
      hour,
      budgets: this.budgets.hour,
      lastRequestAt: this._lastAnyAt || null,
      stats: { ...this._stats },
    };
  }

  async _acquire() {
    const previous = this._queue;
    let release;
    this._queue = new Promise((resolve) => {
      release = resolve;
    });
    await previous;
    return release;
  }

  _noteRisk(code, now) {
    this._riskLevel = Math.min(this._riskLevel + 1, 5);
    const cooldown = Math.min(
      this.cooldownMaxMs,
      this.cooldownBaseMs * 2 ** (this._riskLevel - 1),
    );
    this._block = {
      code,
      reason: code === 35 ? 'risk_control' : 'login_required',
      message:
        code === 35
          ? '平台提示 IP 异常（code=35），已进入冷却，不会再发请求'
          : '登录态/环境校验未通过（code=37），已进入冷却，请重新登录或完成验证',
      since: now,
      until: now + cooldown,
      cooldownMs: cooldown,
      level: this._riskLevel,
    };
    this._stats.blocked += 1;
    this.logger?.warn('请求闸门进入冷却', {
      code,
      cooldownMs: cooldown,
      level: this._riskLevel,
    });
    try {
      this.onBlocked?.(this._block);
    } catch (error) {
      this.logger?.warn('冷却回调失败', { error });
    }
  }

  noteRiskCode(code) {
    if (code === 37 || code === 35) {
      // 避免重复计时：同一冷却窗口内只记录一次。
      if (this.blocked) return;
      this._noteRisk(code, this.now());
    }
  }

  /**
   * 清冷却。默认只允许在冷却到期后调用；force 仅用于用户明确点“我已验证，继续”。
   */
  clearBlock({ resetRisk = false, force = false } = {}) {
    if (!force && this._block && this.now() < this._block.until) {
      this.logger?.warn('冷却尚未到期，拒绝提前解除', {
        until: new Date(this._block.until).toISOString(),
        remainingMs: this._block.until - this.now(),
      });
      return false;
    }
    const had = Boolean(this._block);
    this._block = null;
    this._lastCleanAt = this.now();
    if (resetRisk) this._riskLevel = 0;
    this.logger?.info('请求闸门已解除冷却', { resetRisk });
    if (had) {
      try {
        this.onCleared?.();
      } catch (error) {
        this.logger?.warn('解除冷却回调失败', { error });
      }
    }
    return true;
  }

  async _runOnce(kind, fn, { skipGap = false } = {}) {
    const now = this.now();
    if (this.blocked) {
      const waitMs = Math.max(0, this._block.until - now);
      throw new AppError('RATE_BLOCKED', this._block.message, {
        reason: this._block.reason,
        retryAt: this._block.until,
        waitMs,
        code: this._block.code,
      });
    }
    const budget = this._checkBudget(kind, now);
    if (budget) {
      this._block = {
        code: null,
        reason: budget.reason,
        message: budget.message,
        since: now,
        until: budget.retryAt,
        cooldownMs: budget.retryAt - now,
        level: this._riskLevel,
      };
      throw new AppError('RATE_BUDGET', budget.message, {
        reason: budget.reason,
        retryAt: budget.retryAt,
      });
    }
    if (!skipGap) {
      const gap = this._gapFor(kind);
      const sinceKind = now - (this._lastAt[kind] || 0);
      const sinceAny = now - (this._lastAnyAt || 0);
      const wait = Math.max(0, gap - sinceKind, this.globalGapMs - sinceAny);
      if (wait > 0) await sleep(wait);
    }
    const startedAt = this.now();
    this._lastAt[kind] = startedAt;
    this._lastAnyAt = startedAt;
    this._history.push({ at: startedAt, kind });
    this._stats[kind] += 1;
    try {
      this.onRequest?.({ kind, at: startedAt });
    } catch { /* ignore */ }

    const result = await fn();
    this._inspectResult(kind, result);
    return result;
  }

  _inspectResult(kind, result) {
    if (!result || typeof result.text !== 'string') return;
    let payload = null;
    try {
      payload = JSON.parse(result.text);
    } catch {
      return;
    }
    const code = Number(payload?.code);
    if (code === 37 || code === 35) {
      this._noteRisk(code, this.now());
      return;
    }
    // 冷却结束后第一次成功请求：自动解除冷却，恢复自动采集。
    if (code === 0 && this._block) {
      this.logger?.info('请求已恢复正常，解除冷却', {
        previous: this._block.reason,
      });
      this._block = null;
      this._riskLevel = Math.max(0, this._riskLevel - 1);
      try {
        this.onCleared?.();
      } catch { /* ignore */ }
    }
  }

  /**
   * 串行执行一次请求。所有 BOSS 接口调用必须走这里。
   * @param {'list'|'detail'|'check'|'other'} kind
   * @param {() => Promise<any>} fn
   */
  async run(kind, fn, options = {}) {
    const release = await this._acquire();
    try {
      return await this._runOnce(kind, fn, options);
    } finally {
      release();
    }
  }
}

module.exports = { RequestGate, HOUR_MS };
