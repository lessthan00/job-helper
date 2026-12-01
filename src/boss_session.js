'use strict';

const {
  buildJobListUrl,
  classifyListPayload,
  isLikelyHtml,
  resolveCity,
} = require('./boss_api');
const { BossPageNotReadyError, CdpError } = require('./errors');
const { nowIso } = require('./time');

class BossSession {
  constructor({ cdp, config, logger }) {
    this.cdp = cdp;
    this.config = config;
    this.logger = logger;
    this.lastCheck = null;
  }

  async findTarget() {
    try {
      return await this.cdp.findBossTarget();
    } catch (error) {
      this.logger.warn('查询 BOSS 页面 target 失败', { error });
      return null;
    }
  }

  /**
   * Round 1 的接口体检：只请求列表第 1 页，不落库、不翻页。
   * 该请求同时用于判断登录态、环境校验和接口连通性。
   */
  async check({ keyword = '', city = '上海', page = 1 } = {}) {
    const checkedAt = nowIso();
    const target = await this.findTarget();
    if (!target) {
      const result = {
        state: 'no_window',
        code: null,
        message: 'BOSS 登录窗口尚未打开',
        checkedAt,
        targetUrl: null,
      };
      this.lastCheck = result;
      return result;
    }

    try {
      await this.cdp.ensureConnection(target);
      await this.cdp.waitForOrigin({ timeoutMs: 12000 });
      const cityInfo = resolveCity(city);
      const pathWithQuery = buildJobListUrl({
        origin: this.config.boss.origin,
        pathname: this.config.boss.listApiPath,
        keyword,
        cityCode: cityInfo.code,
        page,
        pageSize: this.config.boss.pageSize,
        scene: this.config.boss.scene,
      });

      this.logger.info('开始列表接口体检', {
        keyword: keyword || '(空)',
        city: cityInfo.name,
        cityCode: cityInfo.code,
        page,
      });

      const response = await this.cdp.fetchWapi(pathWithQuery, {
        timeoutMs: this.config.cdp.requestTimeoutMs,
      });

      if (response.httpStatus === 401 || response.httpStatus === 403) {
        const result = {
          state: 'login_required',
          code: response.httpStatus,
          message: `接口返回 HTTP ${response.httpStatus}，登录态可能已失效，请重新登录`,
          checkedAt,
          targetUrl: target.url,
          httpStatus: response.httpStatus,
        };
        this.lastCheck = result;
        return result;
      }

      if (isLikelyHtml(response.text)) {
        const result = {
          state: 'challenge',
          code: null,
          message: '接口返回了 HTML 页面（可能是登录页或安全验证页），请手动完成验证后重试',
          checkedAt,
          targetUrl: target.url,
          httpStatus: response.httpStatus,
        };
        this.lastCheck = result;
        this.logger.warn('列表接口返回 HTML，判定为验证/登录拦截', {
          httpStatus: response.httpStatus,
        });
        return result;
      }

      let payload;
      try {
        payload = JSON.parse(response.text);
      } catch {
        const result = {
          state: 'invalid_response',
          code: null,
          message: '接口返回内容不是合法 JSON',
          checkedAt,
          targetUrl: target.url,
          httpStatus: response.httpStatus,
        };
        this.lastCheck = result;
        return result;
      }

      const classified = classifyListPayload(payload);
      const result = {
        ...classified,
        state: classified.kind,
        checkedAt,
        targetUrl: target.url,
        httpStatus: response.httpStatus,
        elapsedMs: response.elapsedMs,
        city: cityInfo,
        keyword: keyword || '',
        total: classified.total ?? classified.jobs.length,
        sample: classified.jobs.slice(0, 3).map((job) => ({
          job_id: job.job_id,
          job_name: job.job_name,
          brand_name: job.brand_name,
          salary_desc: job.salary_desc,
          city_name: job.city_name,
        })),
        jobs: undefined,
      };

      this.lastCheck = result;
      this.logger.info('列表接口体检完成', {
        state: result.state,
        code: result.code,
        jobCount: classified.jobs.length,
        elapsedMs: response.elapsedMs,
      });
      return result;
    } catch (error) {
      const isPageError = error instanceof BossPageNotReadyError;
      const isCdpError = error instanceof CdpError;
      const isGate = error.code === 'RATE_BLOCKED' || error.code === 'RATE_BUDGET';
      const isCityError = error.code === 'CITY_REQUIRED' || error.code === 'CITY_NOT_FOUND';
      const result = {
        state: isGate
          ? 'cooldown'
          : isCityError
            ? 'city_invalid'
            : isPageError
              ? 'page_not_ready'
              : isCdpError
                ? 'cdp_error'
                : 'network_error',
        code: error.code || null,
        message: error.message || '接口体检失败',
        retryAt: error.details?.retryAt || null,
        checkedAt,
        targetUrl: target.url,
      };
      this.lastCheck = result;
      this.logger.warn('列表接口体检失败', { state: result.state, code: result.code, error });
      return result;
    }
  }
}

module.exports = { BossSession };
