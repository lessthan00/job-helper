'use strict';

function text(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

function firstText(objects, keys) {
  for (const object of objects) {
    if (!object || typeof object !== 'object') continue;
    for (const key of keys) {
      const value = text(object[key]);
      if (value) return value;
    }
  }
  return '';
}

function flattenList(value) {
  if (Array.isArray(value)) {
    return value.map(text).filter(Boolean);
  }
  if (typeof value === 'string') {
    return value
      .split(/[,，、|/]/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function decodeHtmlEntities(value) {
  return String(value)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

/**
 * BOSS 详情接口的 JD 可能是纯文本，也可能带 <br>/<p>。这里统一成可读纯文本。
 */
function normalizeDetailText(value) {
  let output = String(value || '');
  if (!output.trim()) return '';
  output = output
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\s*\/\s*p\s*>/gi, '\n')
    .replace(/<\s*\/\s*div\s*>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '\n· ')
    .replace(/<[^>]+>/g, '');
  output = decodeHtmlEntities(output);
  return output
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 解析 /wapi/zpgeek/job/detail.json 的 zpData。
 * 字段名在不同版本中不完全一致，因此按“新版优先、旧版兜底”的顺序取。
 */
function extractJobDetail(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const data = payload.zpData || payload.data || {};
  const jobInfo = data.jobInfo || data.job || {};
  const brand = data.brandComInfo || data.brandInfo || data.companyInfo || {};
  const boss = data.bossInfo || data.boss || {};

  const rawDescription =
    data.jobDetail ??
    jobInfo.postDescription ??
    jobInfo.description ??
    data.jobDescription ??
    '';
  let description = '';
  if (typeof rawDescription === 'string') {
    description = rawDescription;
  } else if (rawDescription && typeof rawDescription === 'object') {
    description =
      rawDescription.content ||
      rawDescription.jobDescription ||
      rawDescription.description ||
      '';
  }
  description = normalizeDetailText(description);
  if (!description) return null;

  const welfare = flattenList(
    jobInfo.welfareList || data.welfareList || jobInfo.welfare || data.welfare,
  );
  const companySize = firstText(
    [brand, data, jobInfo],
    ['scaleName', 'brandScaleName', 'scale', 'companySize', 'companyScale'],
  );
  const bossName = text(boss.name) || firstText([boss, data, jobInfo], ['bossName', 'realName']);
  const bossTitle =
    text(boss.title) || firstText([boss, data, jobInfo], ['bossTitle', 'positionName']);
  const bossActive = firstText(
    [boss, data, jobInfo],
    ['activeTimeDesc', 'bossOnline', 'activeStatus', 'lastActiveTime'],
  );

  return {
    description,
    welfare,
    company_size: companySize,
    boss_name: bossName,
    boss_title: bossTitle,
    boss_active: bossActive,
    job_name: firstText([jobInfo, data], ['jobName', 'name']),
    brand_name: firstText([brand, data, jobInfo], ['brandName', 'companyName', 'name']),
    salary_desc: firstText([jobInfo, data], ['salaryDesc', 'salary']),
    city_name: firstText([jobInfo, data], ['cityName', 'locationName']),
    experience: firstText([jobInfo, data], ['experienceName', 'jobExperience']),
    degree: firstText([jobInfo, data], ['degreeName', 'jobDegree']),
  };
}

module.exports = {
  extractJobDetail,
  normalizeDetailText,
  flattenList,
};
