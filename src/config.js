'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ConfigError } = require('./errors');
const { paths, expandEnvironment } = require('./paths');

const DEFAULTS = {
  app: {
    name: 'BOSS 职位整理助手',
    version: '0.3.0',
    autoOpenBossWindow: true,
    openBossOnStart: true,
  },
  cdp: {
    host: '127.0.0.1',
    preferredPort: 9333,
    portRange: [9333, 9360],
    connectTimeoutMs: 15000,
    requestTimeoutMs: 20000,
  },
  webview: {
    controlWidth: 1280,
    controlHeight: 860,
    bossWidth: 1280,
    bossHeight: 900,
    devTools: true,
    backgroundColor: '#f4f1ea',
  },
  boss: {
    origin: 'https://www.zhipin.com',
    loginUrl: 'https://www.zhipin.com/web/user/?ka=header-login',
    homeUrl: 'https://www.zhipin.com/',
    listApiPath: '/wapi/zpgeek/search/joblist.json',
    detailApiPath: '/wapi/zpgeek/job/detail.json',
    scene: 1,
    pageSize: 30,
    defaultPages: 5,
    maxPages: 20,
    cityRequired: true,
    maxResponseBytes: 8 * 1024 * 1024,
  },
  rateLimit: {
    listMinDelayMs: 2000,
    detailMinDelayMs: 2500,
    detailMaxDelayMs: 4500,
    maxDetailRequestsPerRun: 500,
    maxConsecutiveDetailFailures: 3,
    gateListGapMs: [2800, 4800],
    gateDetailGapMs: [3200, 6200],
    gateCheckGapMs: [8000, 14000],
    gateOtherGapMs: [3000, 6000],
    gateGlobalGapMs: 2000,
    hourlyRequestBudget: 220,
    hourlyListBudget: 40,
    hourlyDetailBudget: 160,
    hourlyCheckBudget: 12,
    dailyRequestBudget: 1400,
    riskCooldownBaseMs: 300000,
    riskCooldownMaxMs: 3600000,
  },
  autopilot: {
    enabled: false,
    intervalMinutes: 60,
    detailBatch: 40,
    detailIdleSeconds: 180,
    probeBaseMs: 120000,
    probeMaxMs: 900000,
    warmupMs: 20000,
  },
  risk: {
    stopOnCode37: true,
    stopOnCaptcha: true,
    stopOnConsecutiveFailures: 3,
  },
  export: {
    softLimitBytes: 80 * 1024 * 1024,
    hardLimitBytes: 100 * 1024 * 1024,
    splitAtBytes: 80 * 1024 * 1024,
  },
  ui: {
    pollIntervalMs: 2000,
    maxRecentLogs: 80,
  },
};

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deepMerge(base, override) {
  const out = Array.isArray(base) ? base.slice() : { ...base };
  if (!isPlainObject(override)) return out;
  for (const [key, value] of Object.entries(override)) {
    if (isPlainObject(value) && isPlainObject(out[key])) {
      out[key] = deepMerge(out[key], value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function assertPositiveInt(value, label) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new ConfigError(`${label} 必须是正整数`, { value });
  }
}

function assertNonNegativeInt(value, label) {
  if (!Number.isInteger(value) || value < 0) {
    throw new ConfigError(`${label} 必须是非负整数`, { value });
  }
}

function validate(config) {
  if (!/^https:\/\//.test(config.boss.origin)) {
    throw new ConfigError('boss.origin 必须是 https 地址', { origin: config.boss.origin });
  }
  if (!Array.isArray(config.cdp.portRange) || config.cdp.portRange.length !== 2) {
    throw new ConfigError('cdp.portRange 必须是 [min, max]');
  }
  const [minPort, maxPort] = config.cdp.portRange;
  if (!Number.isInteger(minPort) || !Number.isInteger(maxPort) || minPort < 1024 || maxPort > 65535 || minPort > maxPort) {
    throw new ConfigError('cdp.portRange 不合法', { portRange: config.cdp.portRange });
  }
  if (config.cdp.preferredPort < minPort || config.cdp.preferredPort > maxPort) {
    throw new ConfigError('cdp.preferredPort 必须落在 portRange 内');
  }
  if (!Number.isInteger(config.cdp.requestTimeoutMs) || config.cdp.requestTimeoutMs < 1000) {
    throw new ConfigError('cdp.requestTimeoutMs 至少为 1000');
  }

  assertPositiveInt(config.boss.pageSize, 'boss.pageSize');
  assertPositiveInt(config.boss.defaultPages, 'boss.defaultPages');
  assertPositiveInt(config.boss.maxPages, 'boss.maxPages');
  if (config.boss.defaultPages > config.boss.maxPages) {
    throw new ConfigError('boss.defaultPages 不能大于 boss.maxPages');
  }
  assertPositiveInt(config.boss.maxResponseBytes, 'boss.maxResponseBytes');
  if (config.boss.maxPages > 50) {
    throw new ConfigError('boss.maxPages 不能超过 50');
  }
  const gaps = ['gateListGapMs', 'gateDetailGapMs', 'gateCheckGapMs', 'gateOtherGapMs'];
  for (const key of gaps) {
    const value = config.rateLimit[key];
    if (!Array.isArray(value) || value.length !== 2 || value.some((n) => !Number.isInteger(n) || n < 0)) {
      throw new ConfigError(`rateLimit.${key} 必须是两个非负整数`);
    }
  }
  for (const key of [
    'hourlyRequestBudget',
    'hourlyListBudget',
    'hourlyDetailBudget',
    'hourlyCheckBudget',
    'dailyRequestBudget',
    'riskCooldownBaseMs',
    'riskCooldownMaxMs',
  ]) {
    assertPositiveInt(config.rateLimit[key], `rateLimit.${key}`);
  }
  assertPositiveInt(config.autopilot.intervalMinutes, 'autopilot.intervalMinutes');
  assertPositiveInt(config.autopilot.detailBatch, 'autopilot.detailBatch');
  assertNonNegativeInt(config.autopilot.detailIdleSeconds, 'autopilot.detailIdleSeconds');

  assertPositiveInt(config.rateLimit.listMinDelayMs, 'rateLimit.listMinDelayMs');
  assertPositiveInt(config.rateLimit.detailMinDelayMs, 'rateLimit.detailMinDelayMs');
  assertPositiveInt(config.rateLimit.detailMaxDelayMs, 'rateLimit.detailMaxDelayMs');
  if (config.rateLimit.detailMinDelayMs > config.rateLimit.detailMaxDelayMs) {
    throw new ConfigError('详情延迟区间不合法');
  }
  assertPositiveInt(config.rateLimit.maxDetailRequestsPerRun, 'rateLimit.maxDetailRequestsPerRun');
  assertPositiveInt(config.rateLimit.maxConsecutiveDetailFailures, 'rateLimit.maxConsecutiveDetailFailures');

  assertPositiveInt(config.export.softLimitBytes, 'export.softLimitBytes');
  assertPositiveInt(config.export.hardLimitBytes, 'export.hardLimitBytes');
  assertPositiveInt(config.export.splitAtBytes, 'export.splitAtBytes');
  if (config.export.splitAtBytes > config.export.hardLimitBytes) {
    throw new ConfigError('export.splitAtBytes 不能大于 export.hardLimitBytes');
  }
  if (config.export.softLimitBytes > config.export.hardLimitBytes) {
    throw new ConfigError('export.softLimitBytes 不能大于 export.hardLimitBytes');
  }

  const origin = new URL(config.boss.origin);
  for (const key of ['loginUrl', 'homeUrl']) {
    const url = new URL(config.boss[key]);
    if (url.origin !== origin.origin) {
      throw new ConfigError(`boss.${key} 必须与 boss.origin 同源`, { url: config.boss[key] });
    }
  }
}

function loadConfig(configPath = paths.configPath) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new ConfigError(`找不到配置文件：${configPath}`);
    }
    throw new ConfigError(`读取配置失败：${error.message}`, { configPath });
  }

  // 允许配置中使用 %LOCALAPPDATA% 等环境变量；当前配置不含路径，但为后续扩展保留。
  const normalized = JSON.parse(
    JSON.stringify(raw, (key, value) =>
      typeof value === 'string' ? expandEnvironment(value) : value,
    ),
  );
  const merged = deepMerge(DEFAULTS, normalized);
  merged.app.version = String(merged.app.version || DEFAULTS.app.version);
  validate(merged);
  merged.configPath = path.resolve(configPath);
  return merged;
}

module.exports = { loadConfig, validate, DEFAULTS, deepMerge };
