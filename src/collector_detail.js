'use strict';

const { AppError, BossPageNotReadyError, CdpError } = require('./errors');
const { buildJobDetailUrl } = require('./boss_api');
const { extractJobDetail } = require('./detail_parser');
const { nowIso } = require('./time');

const RISK_CODES = new Set([35, 36, 38]);
const RISK_MESSAGE_RE = /环境存在异常|IP地址存在异常|异常行为|访问频繁|安全校验|验证码|滑块|限制访问|操作异常/i;
const UNAVAILABLE_RE = /职位不存在|已下线|已关闭|停止招聘|职位已失效|该职位已结束/i;

class DetailCollector {
  constructor({ cdp, config, db, logger }) {
    this.cdp = cdp;
    this.config = config;
    this.db = db;
    this.logger = logger;
    this.cancelled = false;
    this._waitResolve = null;
  }

  reset() {
    this.cancelled = false;
    this._waitResolve = null;
  }

  cancel() {
    this.cancelled = true;
    if (this._waitResolve) this._waitResolve();
  }

  _wait(ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this._waitResolve = null;
        resolve();
      }, ms);
      this._waitResolve = () => {
        clearTimeout(timer);
        this._waitResolve = null;
        resolve();
      };
    });
  }

  _delayMs() {
    const min = Math.max(2500, this.config.rateLimit.detailMinDelayMs);
    const max = Math.max(min, this.config.rateLimit.detailMaxDelayMs);
    return Math.round(min + Math.random() * (max - min));
  }

  _emit(run, patch, onProgress) {
    Object.assign(run, patch);
    if (typeof onProgress === 'function') {
      try {
        onProgress({ ...run });
      } catch (error) {
        this.logger.warn('详情进度回调失败', { error });
      }
    }
  }

  _finish(run, state, message, onProgress, extra = {}) {
    this._emit(
      run,
      {
        state,
        message,
        finishedAt: nowIso(),
        ...extra,
      },
      onProgress,
    );
    this.logger.info('阶段二详情结束', {
      state,
      total: run.total,
      succeeded: run.succeeded,
      failed: run.failed,
      unavailable: run.unavailable,
      requests: run.requests,
      code: run.code,
    });
    return run;
  }

  async run({ jobIds, onProgress, force = false } = {}) {
    this.reset();
    const ids = [...new Set((Array.isArray(jobIds) ? jobIds : []).map(String).filter(Boolean))];
    if (ids.length === 0) {
      throw new AppError('DETAIL_EMPTY', '没有选中的职位，请先在列表中勾选');
    }
    if (ids.length > this.config.rateLimit.maxDetailRequestsPerRun) {
      throw new AppError(
        'DETAIL_LIMIT',
        `单次详情请求最多 ${this.config.rateLimit.maxDetailRequestsPerRun} 条，当前选中 ${ids.length} 条`,
      );
    }

    const run = {
      id: `detail-${Date.now()}`,
      state: 'running',
      total: ids.length,
      processed: 0,
      succeeded: 0,
      failed: 0,
      unavailable: 0,
      currentJobId: null,
      currentJobName: '',
      requests: 0,
      consecutiveFailures: 0,
      skipped: 0,
      code: null,
      message: '准备补全详情…',
      startedAt: nowIso(),
      finishedAt: null,
    };

    try {
      const target = await this.cdp.findBossTarget();
      if (!target) {
        throw new AppError('BOSS_WINDOW_REQUIRED', 'BOSS 登录窗口尚未打开');
      }
      await this.cdp.ensureConnection(target);
      await this.cdp.waitForOrigin({ timeoutMs: 12000 });

      const getJob = this.db.db.prepare(
        'SELECT job_id, security_id, job_name, brand_name, detail_fetched, unavailable FROM jobs_basic WHERE job_id = ?',
      );
      const found = ids.map((id) => getJob.get(id)).filter(Boolean);
      if (found.length === 0) {
        throw new AppError('DETAIL_EMPTY', '选中的职位在本地库中不存在');
      }
      // 默认跳过已补全记录，方便 code=37 停止后重新登录再继续剩余项。
      const jobs = force
        ? found
        : found.filter((job) => !job.detail_fetched && !job.unavailable);
      run.skipped = found.length - jobs.length;
      if (jobs.length === 0) {
        return this._finish(
          run,
          'completed',
          `选中的 ${found.length} 条都已有详情，已跳过`,
          onProgress,
          { total: 0 },
        );
      }
      run.total = jobs.length;
      this.logger.info('阶段二详情开始', {
        total: jobs.length,
        skipped: run.skipped,
        force,
      });
      this._emit(
        run,
        {
          message: run.skipped
            ? `已跳过 ${run.skipped} 条已有详情，准备补全 ${jobs.length} 条…`
            : `准备补全 ${jobs.length} 条详情…`,
        },
        onProgress,
      );

      for (let index = 0; index < jobs.length; index += 1) {
        if (this.cancelled) {
          return this._finish(run, 'cancelled', '用户已停止详情补全', onProgress);
        }

        if (index > 0) {
          const delay = this._delayMs();
          this._emit(
            run,
            {
              state: 'waiting',
              message: `等待 ${(delay / 1000).toFixed(1)} 秒后继续下一条…`,
            },
            onProgress,
          );
          await this._wait(delay);
          if (this.cancelled) {
            return this._finish(run, 'cancelled', '用户已停止详情补全', onProgress);
          }
        }

        const job = jobs[index];
        run.currentJobId = job.job_id;
        run.currentJobName = job.job_name || '';
        this._emit(
          run,
          {
            state: 'running',
            message: `正在补全第 ${index + 1}/${jobs.length} 条：${job.job_name || job.job_id}`,
          },
          onProgress,
        );

        const pathWithQuery = buildJobDetailUrl({
          origin: this.config.boss.origin,
          pathname: this.config.boss.detailApiPath,
          securityId: job.security_id,
          encryptJobId: job.job_id,
        });

        let response;
        try {
          response = await this.cdp.fetchWapi(pathWithQuery, {
            timeoutMs: this.config.cdp.requestTimeoutMs,
          });
        } catch (error) {
          if (error.code === 'RATE_BLOCKED' || error.code === 'RATE_BUDGET') {
            return this._finish(run, 'cooldown', error.message, onProgress, {
              retryAt: error.details?.retryAt || null,
              code: error.details?.code || null,
              reason: error.details?.reason || null,
            });
          }
          if (error instanceof BossPageNotReadyError) {
            return this._finish(run, 'page_not_ready', error.message, onProgress);
          }
          if (error instanceof CdpError) {
            return this._finish(run, 'cdp_error', error.message, onProgress);
          }
          return this._finish(run, 'network_error', error.message, onProgress);
        }

        run.requests += 1;

        if (response.httpStatus === 401 || response.httpStatus === 403) {
          return this._finish(
            run,
            'login_required',
            `详情接口返回 HTTP ${response.httpStatus}，登录态可能已失效，请重新登录`,
            onProgress,
            { code: response.httpStatus },
          );
        }

        if (this._isHtml(response.text)) {
          return this._finish(
            run,
            'challenge',
            '详情接口返回了 HTML 页面（可能是登录页或安全验证页），已停止；请手动完成验证后重试',
            onProgress,
          );
        }

        let payload;
        try {
          payload = JSON.parse(response.text);
        } catch {
          return this._finish(run, 'invalid_response', '详情接口返回内容不是合法 JSON', onProgress);
        }

        const code = Number(payload?.code);
        run.code = Number.isFinite(code) ? code : null;

        if (code !== 0) {
          const message = String(payload?.message || '详情接口返回错误');
          if (code === 37) {
            return this._finish(run, 'login_required', message || '登录态失效，请重新登录', onProgress);
          }
          if (RISK_CODES.has(code) || RISK_MESSAGE_RE.test(message)) {
            return this._finish(run, 'risk_control', message || '触发平台风控，已停止详情补全', onProgress);
          }
          if (UNAVAILABLE_RE.test(message)) {
            this._markUnavailable(job.job_id, message);
            run.unavailable += 1;
            run.processed += 1;
            run.consecutiveFailures += 1;
            this._emit(
              run,
              {
                message: `职位不可用：${job.job_name || job.job_id}（${message}）`,
              },
              onProgress,
            );
            if (run.consecutiveFailures >= this.config.risk.stopOnConsecutiveFailures) {
              return this._finish(
                run,
                'failed',
                `连续 ${run.consecutiveFailures} 次详情失败，已停止`,
                onProgress,
              );
            }
            continue;
          }

          run.failed += 1;
          run.processed += 1;
          run.consecutiveFailures += 1;
          this._emit(
            run,
            { message: `详情失败（code=${code}）：${message}` },
            onProgress,
          );
          if (run.consecutiveFailures >= this.config.risk.stopOnConsecutiveFailures) {
            return this._finish(
              run,
              'failed',
              `连续 ${run.consecutiveFailures} 次详情失败，已停止`,
              onProgress,
            );
          }
          continue;
        }

        const detail = extractJobDetail(payload);
        if (!detail) {
          run.failed += 1;
          run.processed += 1;
          run.consecutiveFailures += 1;
          this._emit(run, { message: '详情返回成功，但没有解析到 JD 正文' }, onProgress);
          if (run.consecutiveFailures >= this.config.risk.stopOnConsecutiveFailures) {
            return this._finish(
              run,
              'failed',
              `连续 ${run.consecutiveFailures} 次详情失败，已停止`,
              onProgress,
            );
          }
          continue;
        }

        this._saveDetail(job, detail);
        run.succeeded += 1;
        run.processed += 1;
        run.consecutiveFailures = 0;
        this._emit(
          run,
          { message: `已补全 ${run.processed}/${run.total}：${job.job_name || job.job_id}` },
          onProgress,
        );
      }

      return this._finish(
        run,
        'completed',
        `详情补全完成：成功 ${run.succeeded}，不可用 ${run.unavailable}，失败 ${run.failed}`,
        onProgress,
      );
    } catch (error) {
      const state =
        error.code === 'BOSS_WINDOW_REQUIRED'
          ? 'no_window'
          : error instanceof BossPageNotReadyError
            ? 'page_not_ready'
            : error instanceof CdpError
              ? 'cdp_error'
              : 'error';
      this.logger.warn('阶段二详情失败', { state, error });
      return this._finish(run, state, error.message || '详情补全失败', onProgress);
    }
  }

  _isHtml(text) {
    const value = String(text || '').trimStart().toLowerCase();
    return value.startsWith('<!doctype html') || value.startsWith('<html') || value.includes('<body');
  }

  _markUnavailable(jobId, message) {
    const db = this.db.db;
    db.prepare('UPDATE jobs_basic SET unavailable = 1, last_checked_at = ? WHERE job_id = ?').run(
      nowIso(),
      jobId,
    );
    this.logger.info('详情标记职位不可用', { jobId, message });
  }

  _saveDetail(job, detail) {
    const db = this.db.db;
    const fetchedAt = nowIso();
    const upsertDetail = db.prepare(`
      INSERT INTO jobs_detail (
        job_id, description, welfare, company_size, boss_active, fetched_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(job_id) DO UPDATE SET
        description = excluded.description,
        welfare = excluded.welfare,
        company_size = excluded.company_size,
        boss_active = excluded.boss_active,
        fetched_at = excluded.fetched_at
    `);
    const updateBasic = db.prepare(`
      UPDATE jobs_basic SET
        job_name = COALESCE(NULLIF(?, ''), job_name),
        brand_name = COALESCE(NULLIF(?, ''), brand_name),
        salary_desc = COALESCE(NULLIF(?, ''), salary_desc),
        city_name = COALESCE(NULLIF(?, ''), city_name),
        experience = COALESCE(NULLIF(?, ''), experience),
        degree = COALESCE(NULLIF(?, ''), degree),
        detail_fetched = 1,
        unavailable = 0,
        last_checked_at = ?
      WHERE job_id = ?
    `);
    const upsertRecruiter = db.prepare(`
      INSERT INTO job_recruiter (
        job_id, boss_name, boss_title, boss_active, first_seen_at, last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(job_id) DO UPDATE SET
        boss_name = COALESCE(NULLIF(excluded.boss_name, ''), job_recruiter.boss_name),
        boss_title = COALESCE(NULLIF(excluded.boss_title, ''), job_recruiter.boss_title),
        boss_active = COALESCE(NULLIF(excluded.boss_active, ''), job_recruiter.boss_active),
        last_seen_at = excluded.last_seen_at
    `);

    db.exec('BEGIN IMMEDIATE');
    try {
      upsertDetail.run(
        job.job_id,
        detail.description,
        JSON.stringify(detail.welfare || []),
        detail.company_size || '',
        detail.boss_active || '',
        fetchedAt,
      );
      updateBasic.run(
        detail.job_name || '',
        detail.brand_name || '',
        detail.salary_desc || '',
        detail.city_name || '',
        detail.experience || '',
        detail.degree || '',
        fetchedAt,
        job.job_id,
      );
      if (detail.boss_name || detail.boss_title || detail.boss_active) {
        upsertRecruiter.run(
          job.job_id,
          detail.boss_name || '',
          detail.boss_title || '',
          detail.boss_active || '',
          fetchedAt,
          fetchedAt,
        );
      }
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw error;
    }
    this.logger.info('详情已保存', {
      jobId: job.job_id,
      descriptionLength: detail.description.length,
      welfareCount: (detail.welfare || []).length,
    });
  }
}

module.exports = { DetailCollector };
