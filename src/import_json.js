'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { AppError } = require('./errors');
const { isoWithOffset } = require('./time');

const MAX_FILE_BYTES = 256 * 1024 * 1024;

function normalizeWelfare(value) {
  if (Array.isArray(value)) return value.filter(Boolean).join(' | ');
  return typeof value === 'string' ? value : '';
}

function normalizeTime(value, fallback) {
  if (!value) return fallback;
  const text = String(value);
  if (/[zZ]|[+-]\d{2}:\d{2}$/.test(text)) return text;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? fallback : isoWithOffset(date);
}

function readJobsFromText(text, label) {
  if (Buffer.byteLength(text, 'utf8') > MAX_FILE_BYTES) {
    throw new AppError('IMPORT_TOO_LARGE', `内容超过 256MB：${label}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AppError('IMPORT_BAD_JSON', `不是合法 JSON：${label}`);
  }
  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.jobs)) return parsed.jobs;
  throw new AppError('IMPORT_BAD_SCHEMA', `缺少 jobs 数组：${label}`);
}

function readJobsFromFile(filePath) {
  const stat = fs.statSync(filePath);
  if (stat.size > MAX_FILE_BYTES) {
    throw new AppError('IMPORT_TOO_LARGE', `文件超过 256MB：${path.basename(filePath)}`);
  }
  return readJobsFromText(fs.readFileSync(filePath, 'utf8'), path.basename(filePath));
}

/**
 * 导入本工具导出的 JSON（单文件或分片），按 job_id 去重合并。
 * 返回统计：新增/更新/详情/跳过/错误。
 */
function importJobsFromFiles({ db, files, logger }) {
  const list = (Array.isArray(files) ? files : [files]).filter(Boolean);
  if (list.length === 0) throw new AppError('IMPORT_EMPTY', '没有选择文件');
  const database = db.db || db;
  const now = isoWithOffset(new Date());

  const insertJob = database.prepare(`
    INSERT INTO jobs_basic (
      job_id, security_id, job_name, brand_name, salary_desc, city_name, experience, degree,
      first_seen_at, last_checked_at, detail_fetched, unavailable, raw_json
    ) VALUES (?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
    ON CONFLICT(job_id) DO UPDATE SET
      job_name = COALESCE(NULLIF(excluded.job_name, ''), jobs_basic.job_name),
      brand_name = COALESCE(NULLIF(excluded.brand_name, ''), jobs_basic.brand_name),
      salary_desc = COALESCE(NULLIF(excluded.salary_desc, ''), jobs_basic.salary_desc),
      city_name = COALESCE(NULLIF(excluded.city_name, ''), jobs_basic.city_name),
      experience = COALESCE(NULLIF(excluded.experience, ''), jobs_basic.experience),
      degree = COALESCE(NULLIF(excluded.degree, ''), jobs_basic.degree),
      first_seen_at = MIN(jobs_basic.first_seen_at, excluded.first_seen_at),
      last_checked_at = MAX(jobs_basic.last_checked_at, excluded.last_checked_at),
      detail_fetched = MAX(jobs_basic.detail_fetched, excluded.detail_fetched),
      unavailable = CASE WHEN excluded.unavailable = 1 THEN 1 ELSE jobs_basic.unavailable END
  `);
  const upsertDetail = database.prepare(`
    INSERT INTO jobs_detail (job_id, description, welfare, company_size, boss_active, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(job_id) DO UPDATE SET
      description = COALESCE(NULLIF(excluded.description, ''), jobs_detail.description),
      welfare = COALESCE(NULLIF(excluded.welfare, ''), jobs_detail.welfare),
      company_size = COALESCE(NULLIF(excluded.company_size, ''), jobs_detail.company_size),
      boss_active = COALESCE(NULLIF(excluded.boss_active, ''), jobs_detail.boss_active),
      fetched_at = COALESCE(jobs_detail.fetched_at, excluded.fetched_at)
  `);
  const upsertRecruiter = database.prepare(`
    INSERT INTO job_recruiter (job_id, boss_name, boss_title, boss_active, first_seen_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(job_id) DO UPDATE SET
      boss_name = COALESCE(NULLIF(excluded.boss_name, ''), job_recruiter.boss_name),
      boss_title = COALESCE(NULLIF(excluded.boss_title, ''), job_recruiter.boss_title),
      boss_active = COALESCE(NULLIF(excluded.boss_active, ''), job_recruiter.boss_active),
      last_seen_at = excluded.last_seen_at
  `);
  const exists = database.prepare('SELECT 1 FROM jobs_basic WHERE job_id = ?');

  const stats = {
    files: list.length,
    total: 0,
    inserted: 0,
    updated: 0,
    details: 0,
    skipped: 0,
    errors: [],
    perFile: [],
  };

  for (const entry of list) {
    // 支持两种来源：本地路径（CLI）或浏览器读出的 { name, text }。
    const isContent = entry && typeof entry === 'object' && typeof entry.text === 'string';
    const label = isContent
      ? String(entry.name || '导入.json')
      : path.basename(path.resolve(String(entry)));
    const fileStat = { file: label, total: 0, inserted: 0, updated: 0, skipped: 0 };
    let jobs;
    try {
      jobs = isContent ? readJobsFromText(entry.text, label) : readJobsFromFile(path.resolve(String(entry)));
    } catch (error) {
      stats.errors.push({ file: label, message: error.message });
      continue;
    }

    database.exec('BEGIN');
    try {
      for (const job of jobs) {
        const jobId = String(job?.job_id || '').trim();
        if (!jobId || jobId.length > 128) {
          stats.skipped += 1;
          fileStat.skipped += 1;
          continue;
        }
        const description = typeof job.description === 'string' ? job.description : '';
        const hasDetail = Boolean(job.detail_fetched) || description.length > 0;
        const firstSeen = normalizeTime(job.first_seen_at, now);
        const lastChecked = normalizeTime(job.last_checked_at, firstSeen);
        const existed = Boolean(exists.get(jobId));

        insertJob.run(
          jobId,
          job.job_name || '',
          job.brand_name || job.company_name || '',
          job.salary || '',
          job.city || '',
          job.experience_required || '',
          job.degree_required || '',
          firstSeen,
          lastChecked,
          hasDetail ? 1 : 0,
          job.unavailable ? 1 : 0,
        );
        if (existed) {
          stats.updated += 1;
          fileStat.updated += 1;
        } else {
          stats.inserted += 1;
          fileStat.inserted += 1;
        }
        stats.total += 1;
        fileStat.total += 1;

        if (hasDetail) {
          stats.details += 1;
          upsertDetail.run(
            jobId,
            description,
            normalizeWelfare(job.welfare),
            job.company_size || '',
            job.boss_active_status || '',
            normalizeTime(job.detail_fetched_at, lastChecked),
          );
        }
        if (job.boss_name || job.boss_title || job.boss_active_status) {
          upsertRecruiter.run(
            jobId,
            job.boss_name || '',
            job.boss_title || '',
            job.boss_active_status || '',
            firstSeen,
            lastChecked,
          );
        }
      }
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      stats.errors.push({ file: label, message: error.message });
      logger?.warn('导入文件失败', { file: label, error });
    }
    stats.perFile.push(fileStat);
  }

  logger?.info('导入 JSON 完成', {
    files: stats.files,
    total: stats.total,
    inserted: stats.inserted,
    updated: stats.updated,
    details: stats.details,
  });
  return stats;
}

module.exports = { importJobsFromFiles };
