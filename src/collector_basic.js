'use strict';

const { AppError, BossPageNotReadyError, CdpError } = require('./errors');
const {
  buildJobListUrl,
  classifyListPayload,
  isLikelyHtml,
  resolveCity,
} = require('./boss_api');
const { nowIso } = require('./time');

// 只保存岗位本身需要的字段。明确不落 bossName / bossTitle / encryptBossId，
// 避免把招聘者个人资料写进本地库。
const RAW_KEYS = [
  'encryptJobId',
  'securityId',
  'jobName',
  'brandName',
  'salaryDesc',
  'cityName',
  'jobExperience',
  'jobDegree',
  'areaDistrict',
  'businessDistrict',
  'brandScaleName',
  'brandStageName',
  'brandIndustry',
  'welfareList',
  'skills',
  'jobLabels',
  'lid',
  'bossOnline',
];

function sanitizeRaw(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const key of RAW_KEYS) {
    if (raw[key] !== undefined) out[key] = raw[key];
  }
  return out;
}

class BasicCollector {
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

  _emit(run, patch, onProgress) {
    Object.assign(run, patch);
    if (typeof onProgress === 'function') {
      try {
        onProgress({ ...run });
      } catch (error) {
        this.logger.warn('采集进度回调失败', { error });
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
    this.logger.info('阶段一采集结束', {
      state,
      city: run.city,
      keyword: run.keyword,
      pagesDone: run.pagesDone,
      requests: run.requests,
      seen: run.seen,
      inserted: run.inserted,
      updated: run.updated,
      code: run.code,
    });
    return run;
  }

  async run({ city, keyword = '', pages, onProgress } = {}) {
    this.reset();
    // pages = 0 / 非数字 表示“不设上限”：一直翻到 hasMore=false 或触发闸门预算。
    const rawPages = Number(pages);
    const unlimited = !Number.isFinite(rawPages) || rawPages <= 0;
    const configuredMax = Number(this.config.boss.maxPages) || 0;
    const requestedPages = unlimited
      ? 0
      : Math.max(1, configuredMax > 0 ? Math.min(rawPages, configuredMax) : rawPages);
    const run = {
      id: `run-${Date.now()}`,
      state: 'running',
      city: String(city || '').trim(),
      cityCode: null,
      keyword: String(keyword || '').trim(),
      pagesRequested: requestedPages,
      pagesDone: 0,
      currentPage: 1,
      requests: 0,
      seen: 0,
      inserted: 0,
      updated: 0,
      hasMore: true,
      code: null,
      message: '准备中…',
      startedAt: nowIso(),
      finishedAt: null,
    };

    try {
      const cityInfo = resolveCity(city);
      run.city = cityInfo.name;
      run.cityCode = cityInfo.code;

      const target = await this.cdp.findBossTarget();
      if (!target) {
        throw new AppError('BOSS_WINDOW_REQUIRED', 'BOSS 登录窗口尚未打开');
      }
      await this.cdp.ensureConnection(target);
      await this.cdp.waitForOrigin({ timeoutMs: 12000 });

      this.logger.info('阶段一采集开始', {
        city: cityInfo.name,
        cityCode: cityInfo.code,
        keyword: run.keyword || '(空)',
        pages: requestedPages || 'all',
      });
      this._emit(run, { message: `正在采集第 1 页…`, currentPage: 1 }, onProgress);

      for (let page = 1; requestedPages === 0 || page <= requestedPages; page += 1) {
        if (this.cancelled) {
          return this._finish(run, 'cancelled', '用户已停止采集', onProgress);
        }

        if (page > 1) {
          const delay = Math.max(2000, this.config.rateLimit.listMinDelayMs);
          this._emit(
            run,
            { state: 'waiting', message: `已获取 ${page - 1} 页，等待 ${(delay / 1000).toFixed(1)} 秒后继续…`, currentPage: page },
            onProgress,
          );
          await this._wait(delay);
          if (this.cancelled) {
            return this._finish(run, 'cancelled', '用户已停止采集', onProgress);
          }
        }

        this._emit(
          run,
          { state: 'running', message: `正在采集第 ${page} 页…`, currentPage: page },
          onProgress,
        );

        const pathWithQuery = buildJobListUrl({
          origin: this.config.boss.origin,
          pathname: this.config.boss.listApiPath,
          keyword: run.keyword,
          cityCode: cityInfo.code,
          page,
          pageSize: this.config.boss.pageSize,
          scene: this.config.boss.scene,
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
            `接口返回 HTTP ${response.httpStatus}，登录态可能已失效，请重新登录`,
            onProgress,
            { code: response.httpStatus },
          );
        }

        if (isLikelyHtml(response.text)) {
          return this._finish(
            run,
            'challenge',
            '接口返回了 HTML 页面（可能是登录页或安全验证页），请在 BOSS 窗口手动完成验证后重试',
            onProgress,
            { code: null },
          );
        }

        let payload;
        try {
          payload = JSON.parse(response.text);
        } catch {
          return this._finish(run, 'invalid_response', '接口返回内容不是合法 JSON', onProgress);
        }

        const classified = classifyListPayload(payload);
        run.code = classified.code;
        if (classified.kind !== 'success') {
          return this._finish(run, classified.kind, classified.message, onProgress);
        }

        if (classified.jobs.length === 0) {
          return this._finish(run, 'completed', '接口返回 0 条职位，本次采集结束', onProgress, {
            pagesDone: page,
            hasMore: classified.hasMore,
          });
        }

        const saved = this._upsertJobs(classified.jobs, run.city);
        run.seen += classified.jobs.length;
        run.inserted += saved.inserted;
        run.updated += saved.updated;
        run.hasMore = classified.hasMore;
        this._emit(
          run,
          {
            pagesDone: page,
            message: `第 ${page} 页完成：新增 ${saved.inserted}，更新 ${saved.updated}，累计 ${run.seen} 条`,
            hasMore: classified.hasMore,
          },
          onProgress,
        );
        this.logger.info('阶段一采集页完成', {
          page,
          code: classified.code,
          pageJobs: classified.jobs.length,
          hasMore: classified.hasMore,
          inserted: saved.inserted,
          updated: saved.updated,
        });

        if (!classified.hasMore) {
          return this._finish(run, 'completed', '已到达搜索结果末页', onProgress, {
            pagesDone: page,
          });
        }
        if (requestedPages > 0 && page === requestedPages) {
          return this._finish(run, 'completed', `已达到本次页数上限（${requestedPages} 页）`, onProgress, {
            pagesDone: page,
          });
        }
      }

      return this._finish(run, 'completed', '采集结束', onProgress);
    } catch (error) {
      const state =
        error.code === 'CITY_REQUIRED' || error.code === 'CITY_NOT_FOUND'
          ? 'city_invalid'
          : error.code === 'BOSS_WINDOW_REQUIRED'
            ? 'no_window'
            : error instanceof BossPageNotReadyError
              ? 'page_not_ready'
              : error instanceof CdpError
                ? 'cdp_error'
                : 'error';
      this.logger.warn('阶段一采集失败', { state, error });
      return this._finish(run, state, error.message || '采集失败', onProgress);
    }
  }

  _upsertJobs(jobs, cityName) {
    const db = this.db.db;
    const exists = db.prepare('SELECT 1 AS ok FROM jobs_basic WHERE job_id = ?');
    const upsert = db.prepare(`
      INSERT INTO jobs_basic (
        job_id, security_id, job_name, brand_name, salary_desc, city_name,
        experience, degree, first_seen_at, last_checked_at, detail_fetched,
        unavailable, raw_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)
      ON CONFLICT(job_id) DO UPDATE SET
        security_id = excluded.security_id,
        job_name = excluded.job_name,
        brand_name = excluded.brand_name,
        salary_desc = excluded.salary_desc,
        city_name = excluded.city_name,
        experience = excluded.experience,
        degree = excluded.degree,
        last_checked_at = excluded.last_checked_at,
        raw_json = excluded.raw_json
    `);

    // 招聘者展示字段单独表保存；空值不覆盖已有值。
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

    let inserted = 0;
    let updated = 0;
    let recruiters = 0;
    const checkedAt = nowIso();

    db.exec('BEGIN IMMEDIATE');
    try {
      for (const job of jobs) {
        const existed = Boolean(exists.get(job.job_id));
        upsert.run(
          job.job_id,
          job.security_id || '',
          job.job_name || '',
          job.brand_name || '',
          job.salary_desc || '',
          job.city_name || cityName,
          job.experience || '',
          job.degree || '',
          checkedAt,
          checkedAt,
          JSON.stringify(sanitizeRaw(job.raw)),
        );
        const bossName = String(job.boss_name || '').trim();
        const bossTitle = String(job.boss_title || '').trim();
        const bossActive = String(job.boss_active || '').trim();
        if (bossName || bossTitle || bossActive) {
          upsertRecruiter.run(
            job.job_id,
            bossName,
            bossTitle,
            bossActive,
            checkedAt,
            checkedAt,
          );
          recruiters += 1;
        }
        if (existed) updated += 1;
        else inserted += 1;
      }
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw error;
    }
    return { inserted, updated, recruiters };
  }
}

module.exports = { BasicCollector, sanitizeRaw, RAW_KEYS };
