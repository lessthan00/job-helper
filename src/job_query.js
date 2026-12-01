'use strict';

const { salaryMatchesFilter } = require('./boss_api');
const { AppError } = require('./errors');

const SELECT_COLUMNS = `
  b.job_id, b.security_id, b.job_name, b.brand_name, b.salary_desc, b.city_name,
  b.experience, b.degree, b.first_seen_at, b.last_checked_at,
  b.detail_fetched, b.unavailable,
  r.boss_name, r.boss_title, r.boss_active
`;
const FROM_JOIN = 'FROM jobs_basic b LEFT JOIN job_recruiter r ON r.job_id = b.job_id';

function normalize(value) {
  return String(value ?? '').trim().toLowerCase();
}

function rowToJob(row) {
  return {
    job_id: row.job_id,
    security_id: row.security_id,
    job_name: row.job_name || '',
    company_name: row.brand_name || '',
    brand_name: row.brand_name || '',
    salary: row.salary_desc || '',
    salary_desc: row.salary_desc || '',
    city: row.city_name || '',
    city_name: row.city_name || '',
    experience: row.experience || '',
    experience_required: row.experience || '',
    degree: row.degree || '',
    degree_required: row.degree || '',
    first_seen_at: row.first_seen_at,
    last_checked_at: row.last_checked_at,
    detail_fetched: Boolean(row.detail_fetched),
    unavailable: Boolean(row.unavailable),
    boss_name: row.boss_name || '',
    boss_title: row.boss_title || '',
    boss_active: row.boss_active || '',
    source_url: `https://www.zhipin.com/job_detail/${row.job_id}.html`,
  };
}

/**
 * 读取本地 jobs_basic 并按基础字段筛选。
 * 薪资区间无法用简单 SQL 表达，因此在 Node 侧对当前城市的记录做区间重叠判断；
 * 单城市职位量在几千条以内，足够快，也避免给 schema 增加冗余列。
 */
function queryJobs({
  database,
  city = '',
  keyword = '',
  company = '',
  salary = '',
  experience = '',
  degree = '',
  page = 1,
  pageSize = 50,
}) {
  const db = database.db || database;
  const safePage = Number.isInteger(Number(page)) && Number(page) > 0 ? Number(page) : 1;
  const safePageSize =
    Number.isInteger(Number(pageSize)) && Number(pageSize) > 0
      ? Math.min(Number(pageSize), 100)
      : 50;

  const cityName = String(city || '').trim();
  // “全国”是 BOSS 的搜索范围，不是职位所在城市；此时按全部城市展示。
  const cityFilter = cityName && cityName !== '全国' ? cityName : '';
  const rows = cityFilter
    ? db.prepare(`SELECT ${SELECT_COLUMNS} ${FROM_JOIN} WHERE b.city_name = ? ORDER BY b.last_checked_at DESC, b.job_id`).all(cityFilter)
    : db.prepare(`SELECT ${SELECT_COLUMNS} ${FROM_JOIN} ORDER BY b.last_checked_at DESC, b.job_id`).all();

  const summary = {
    all: rows.length,
    detailFetched: rows.filter((row) => row.detail_fetched).length,
    unavailable: rows.filter((row) => row.unavailable).length,
    withRecruiter: rows.filter((row) => row.boss_name).length,
  };

  const keywordNeedle = normalize(keyword);
  const companyNeedle = normalize(company);
  const experienceNeedle = normalize(experience);
  const degreeNeedle = normalize(degree);

  const filtered = rows.filter((row) => {
    if (keywordNeedle) {
      const text = `${normalize(row.job_name)} ${normalize(row.brand_name)}`;
      if (!text.includes(keywordNeedle)) return false;
    }
    if (companyNeedle && !normalize(row.brand_name).includes(companyNeedle)) return false;
    if (
      experienceNeedle &&
      experienceNeedle !== '不限' &&
      !normalize(row.experience).includes(experienceNeedle)
    ) {
      return false;
    }
    if (
      degreeNeedle &&
      degreeNeedle !== '不限' &&
      !normalize(row.degree).includes(degreeNeedle)
    ) {
      return false;
    }
    if (!salaryMatchesFilter(row.salary_desc, salary)) return false;
    return true;
  });

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / safePageSize));
  const pageSafe = Math.min(safePage, totalPages);
  const start = (pageSafe - 1) * safePageSize;
  const jobs = filtered.slice(start, start + safePageSize).map(rowToJob);

  return {
    city: cityName,
    filters: { keyword, company, salary, experience, degree },
    summary,
    total,
    page: pageSafe,
    pageSize: safePageSize,
    totalPages,
    jobs,
  };
}

function getJobById({ database, jobId }) {
  const db = database.db || database;
  const row = db.prepare(`SELECT ${SELECT_COLUMNS} ${FROM_JOIN} WHERE b.job_id = ?`).get(jobId);
  if (!row) throw new AppError('JOB_NOT_FOUND', '职位不存在');
  return rowToJob(row);
}

function parseWelfare(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return String(value)
      .split(/[,，、|]/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
}

function getJobWithDetail({ database, jobId }) {
  const db = database.db || database;
  const job = getJobById({ database: db, jobId });
  const row = db
    .prepare(
      'SELECT description, welfare, company_size, boss_active, fetched_at FROM jobs_detail WHERE job_id = ?',
    )
    .get(jobId);
  return {
    ...job,
    detail: row
      ? {
          description: row.description || '',
          welfare: parseWelfare(row.welfare),
          company_size: row.company_size || '',
          boss_active: row.boss_active || '',
          fetched_at: row.fetched_at || '',
        }
      : null,
  };
}

module.exports = { queryJobs, getJobById, getJobWithDetail, rowToJob, parseWelfare };
