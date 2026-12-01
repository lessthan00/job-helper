'use strict';

const fs = require('node:fs');
const { AppError } = require('./errors');
const { paths } = require('./paths');

let cityCache = null;

function loadCityCodes(filePath = paths.cityCodesPath) {
  if (cityCache && cityCache.filePath === filePath) return cityCache;
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new AppError('CITY_TABLE_MISSING', `城市码表读取失败：${error.message}`);
  }
  const nameToCode = new Map();
  const codeToName = new Map();
  for (const [name, code] of Object.entries(raw)) {
    if (typeof name === 'string' && typeof code === 'string' && /^\d{9}$/.test(code)) {
      nameToCode.set(name, code);
      if (!codeToName.has(code)) codeToName.set(code, name);
    }
  }
  cityCache = { filePath, nameToCode, codeToName };
  return cityCache;
}

function resolveCity(input) {
  const value = String(input ?? '').trim();
  if (!value) {
    throw new AppError('CITY_REQUIRED', '城市为必填项，请选择或输入城市名');
  }
  if (/^\d{9}$/.test(value)) {
    const { codeToName } = loadCityCodes();
    return { name: codeToName.get(value) || value, code: value, source: 'code' };
  }

  const { nameToCode } = loadCityCodes();
  const candidates = [value, value.replace(/市$/, '')];
  for (const candidate of candidates) {
    if (nameToCode.has(candidate)) {
      return { name: candidate, code: nameToCode.get(candidate), source: 'table' };
    }
  }
  throw new AppError('CITY_NOT_FOUND', `未找到城市“${value}”的 BOSS 城市码，请换一个城市名或输入 9 位城市码`);
}

function buildJobListUrl({
  origin = 'https://www.zhipin.com',
  pathname = '/wapi/zpgeek/search/joblist.json',
  keyword = '',
  cityCode,
  page = 1,
  pageSize = 30,
  scene = 1,
  filters = {},
}) {
  if (!cityCode || !/^\d{9}$/.test(String(cityCode))) {
    throw new AppError('CITY_REQUIRED', '城市码不合法');
  }
  if (!Number.isInteger(page) || page < 1) {
    throw new AppError('PAGE_INVALID', '页码必须是大于 0 的整数');
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new AppError('PAGE_SIZE_INVALID', '每页数量必须在 1–100 之间');
  }

  const url = new URL(pathname, origin);
  url.searchParams.set('scene', String(scene));
  url.searchParams.set('city', String(cityCode));
  url.searchParams.set('page', String(page));
  url.searchParams.set('pageSize', String(pageSize));
  if (keyword && String(keyword).trim()) {
    url.searchParams.set('query', String(keyword).trim());
  }
  const allowedFilters = ['experience', 'degree', 'salary', 'scale', 'stage', 'industry', 'jobType'];
  for (const key of allowedFilters) {
    const value = filters[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      url.searchParams.set(key, String(value).trim());
    }
  }
  return `${url.pathname}${url.search}`;
}

function buildJobDetailUrl({
  origin = 'https://www.zhipin.com',
  pathname = '/wapi/zpgeek/job/detail.json',
  securityId = '',
  encryptJobId = '',
}) {
  const url = new URL(pathname, origin);
  if (securityId) {
    url.searchParams.set('securityId', String(securityId));
  } else if (encryptJobId) {
    url.searchParams.set('encryptJobId', String(encryptJobId));
  } else {
    throw new AppError('DETAIL_ID_MISSING', '详情请求缺少 securityId / encryptJobId');
  }
  return `${url.pathname}${url.search}`;
}

function asNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return Number(value);
  return null;
}

function text(value) {
  return value === null || value === undefined ? '' : String(value);
}

function mapJobListItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const jobId = text(raw.encryptJobId || raw.jobId);
  if (!jobId) return null;
  const securityId = text(raw.securityId);
  return {
    job_id: jobId,
    security_id: securityId,
    job_name: text(raw.jobName),
    brand_name: text(raw.brandName),
    salary_desc: text(raw.salaryDesc),
    city_name: text(raw.cityName),
    experience: text(raw.jobExperience),
    degree: text(raw.jobDegree),
    area_district: text(raw.areaDistrict),
    business_district: text(raw.businessDistrict),
    boss_name: text(raw.bossName),
    boss_title: text(raw.bossTitle),
    boss_active: text(raw.bossOnline),
    brand_scale: text(raw.brandScaleName),
    brand_stage: text(raw.brandStageName),
    brand_industry: text(raw.brandIndustry),
    welfare: Array.isArray(raw.welfareList) ? raw.welfareList.map(text) : [],
    skills: Array.isArray(raw.skills) ? raw.skills.map(text) : [],
    job_labels: Array.isArray(raw.jobLabels) ? raw.jobLabels.map(text) : [],
    lid: text(raw.lid),
    source_url: `https://www.zhipin.com/job_detail/${jobId}.html`,
    raw,
  };
}

function messageLooksLikeRisk(message) {
  return /环境存在异常|IP地址存在异常|异常行为|访问频繁|安全校验|验证码|滑块|限制访问|操作异常|请稍后再试/i.test(
    String(message || ''),
  );
}

/**
 * 把列表接口响应归类成 UI 可直接消费的状态。
 * 注意：code=37 按需求视为登录态/环境校验失败，必须暂停并提示重新登录，
 * 不做自动刷新 token、不重试、不绕过。
 */
function classifyListPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      kind: 'invalid_response',
      code: null,
      message: '接口返回不是 JSON 对象',
      jobs: [],
      hasMore: false,
    };
  }

  const code = asNumber(payload.code);
  const message = text(payload.message || payload.msg);
  const zpData = payload.zpData && typeof payload.zpData === 'object' ? payload.zpData : {};
  const rawJobs = Array.isArray(zpData.jobList) ? zpData.jobList : [];
  const jobs = rawJobs.map(mapJobListItem).filter(Boolean);

  if (code === 0) {
    return {
      kind: 'success',
      code,
      message: message || 'OK',
      jobs,
      hasMore: Boolean(zpData.hasMore),
      total: asNumber(zpData.total) ?? jobs.length,
    };
  }

  if (code === 37) {
    return {
      kind: 'login_required',
      code,
      message: message || '登录态失效或环境校验未通过，请重新登录',
      jobs: [],
      hasMore: false,
      reason: 'code_37',
    };
  }

  if (code === 31 || code === 35 || messageLooksLikeRisk(message)) {
    return {
      kind: 'risk_control',
      code,
      message: message || '触发平台风控校验，请停止采集并手动处理',
      jobs: [],
      hasMore: false,
      reason: code === 31 ? 'code_31' : code === 35 ? 'code_35' : 'risk_message',
    };
  }

  return {
    kind: 'api_error',
    code,
    message: message || '接口返回未知错误',
    jobs: [],
    hasMore: false,
  };
}

function isLikelyHtml(textValue) {
  const value = String(textValue || '').trimStart().toLowerCase();
  return value.startsWith('<!doctype html') || value.startsWith('<html') || value.includes('<body');
}

/**
 * 把 BOSS 的 salaryDesc 解析成“月薪 K”区间，用于本地筛选。
 * 支持：25-40K·14薪、15K-20K、20-30万/年、1000-2000元/天、面议。
 * 只用于筛选，不改变原始 salary_desc；日薪按 21.75 个工作日折算。
 */
function parseSalaryRange(salaryDesc) {
  const raw = String(salaryDesc || '').replace(/\s+/g, '');
  if (!raw || /面议|保密|薪资面议/.test(raw)) return null;

  const numbers = raw.match(/\d+(?:\.\d+)?/g);
  if (!numbers || numbers.length === 0) return null;
  const first = Number(numbers[0]);
  const second = Number(numbers[1] ?? numbers[0]);
  if (!Number.isFinite(first) || !Number.isFinite(second)) return null;
  if (first <= 0 || second <= 0) return null;

  let factor = 1; // 默认按 K/月
  const lower = raw.toLowerCase();
  if (lower.includes('万')) {
    factor = 10; // 万/月 -> K/月
  } else if (lower.includes('元')) {
    factor = 0.001; // 元 -> K
  }
  if (lower.includes('/天') || lower.includes('元/天') || lower.includes('元／天')) {
    factor *= 21.75;
  } else if (lower.includes('/年') || lower.includes('元/年') || lower.includes('万/年')) {
    factor /= 12;
  }

  const minK = Math.min(first, second) * factor;
  const maxK = Math.max(first, second) * factor;
  return {
    minK: Math.round(minK * 10) / 10,
    maxK: Math.round(maxK * 10) / 10,
    raw,
  };
}

/**
 * salaryFilter 形如 "20-30" / "50-999"，单位 K/月。
 * 返回 true 表示职位薪资区间与筛选区间有重叠。
 */
function salaryMatchesFilter(salaryDesc, salaryFilter) {
  if (!salaryFilter) return true;
  const match = String(salaryFilter).match(/^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/);
  if (!match) return true;
  const filterMin = Number(match[1]);
  const filterMax = Number(match[2]);
  const job = parseSalaryRange(salaryDesc);
  if (!job) return false;
  return job.maxK >= filterMin && job.minK <= filterMax;
}

module.exports = {
  loadCityCodes,
  resolveCity,
  buildJobListUrl,
  buildJobDetailUrl,
  classifyListPayload,
  mapJobListItem,
  isLikelyHtml,
  messageLooksLikeRisk,
  parseSalaryRange,
  salaryMatchesFilter,
};
