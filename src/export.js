'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { AppError } = require('./errors');
const { parseWelfare } = require('./job_query');
const { nowIso } = require('./time');

function safeFilePart(value) {
  const text = String(value || 'all').trim() || 'all';
  return text.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, '_').slice(0, 60);
}

function makeJobRecord(row) {
  return {
    job_id: row.job_id,
    job_name: row.job_name || '',
    company_name: row.brand_name || '',
    brand_name: row.brand_name || '',
    salary: row.salary_desc || '',
    city: row.city_name || '',
    experience_required: row.experience || '',
    degree_required: row.degree || '',
    description: row.description || '',
    welfare: parseWelfare(row.welfare),
    company_size: row.company_size || '',
    boss_active_status: row.detail_boss_active || row.recruiter_active || '',
    boss_name: row.boss_name || '',
    boss_title: row.boss_title || '',
    source_url: `https://www.zhipin.com/job_detail/${row.job_id}.html`,
    first_seen_at: row.first_seen_at,
    last_checked_at: row.last_checked_at,
    detail_fetched: Boolean(row.detail_fetched),
    detail_fetched_at: row.fetched_at || '',
    unavailable: Boolean(row.unavailable),
  };
}

function loadRows({ db, city, mode, lastExportAt }) {
  const where = [];
  const params = [];
  if (city && city !== '全国') {
    where.push('b.city_name = ?');
    params.push(city);
  }
  if (mode === 'incremental') {
    where.push('b.first_seen_at > ?');
    params.push(lastExportAt || '1970-01-01T00:00:00+00:00');
  }
  const sql = `
    SELECT b.job_id, b.security_id, b.job_name, b.brand_name, b.salary_desc,
           b.city_name, b.experience, b.degree, b.first_seen_at, b.last_checked_at,
           b.detail_fetched, b.unavailable,
           r.boss_name, r.boss_title, r.boss_active AS recruiter_active,
           d.description, d.welfare, d.company_size, d.boss_active AS detail_boss_active,
           d.fetched_at
    FROM jobs_basic b
    LEFT JOIN job_recruiter r ON r.job_id = b.job_id
    LEFT JOIN jobs_detail d ON d.job_id = b.job_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY b.first_seen_at ASC, b.job_id ASC
  `;
  return db.prepare(sql).all(...params);
}

/**
 * 按城市导出 JSON。先按 80MB 软阈值分块，单文件硬上限 100MB。
 * 每个文件都有独立 export_meta，便于单独消费。
 */
function exportCityJobs({
  db,
  city = '',
  outputDir,
  mode = 'all',
  queryCondition = {},
  splitAtBytes = 80 * 1024 * 1024,
  hardLimitBytes = 100 * 1024 * 1024,
}) {
  if (!outputDir) throw new AppError('EXPORT_DIR_REQUIRED', '缺少导出目录');
  if (!['all', 'incremental'].includes(mode)) {
    throw new AppError('EXPORT_MODE_INVALID', '导出模式必须是 all 或 incremental');
  }
  if (splitAtBytes <= 0 || hardLimitBytes <= 0 || splitAtBytes > hardLimitBytes) {
    throw new AppError('EXPORT_LIMIT_INVALID', '导出大小阈值不合法');
  }

  const database = db.db || db;
  const lastExportRow = database
    .prepare("SELECT value FROM app_meta WHERE key = 'last_export_at'")
    .get();
  const lastExportAt = lastExportRow?.value || null;
  const rows = loadRows({ db: database, city, mode, lastExportAt });
  const jobs = rows.map(makeJobRecord);
  const exportedAt = nowIso();
  const cityName = String(city || '').trim() || '全部城市';

  const baseMeta = {
    city: cityName,
    exported_at: exportedAt,
    query_condition: queryCondition,
    mode,
    last_export_at_before: lastExportAt,
    total_count: 0,
    part: 1,
    parts: 1,
    filtered_total: jobs.length,
  };
  const headerBytes = Buffer.byteLength(
    JSON.stringify({ export_meta: baseMeta, jobs: [] }),
    'utf8',
  );
  const chunks = [];
  let current = [];
  let currentBytes = headerBytes;

  for (const job of jobs) {
    const jobBytes = Buffer.byteLength(JSON.stringify(job), 'utf8') + 2;
    if (headerBytes + jobBytes > hardLimitBytes) {
      throw new AppError(
        'EXPORT_JOB_TOO_LARGE',
        `职位 ${job.job_id} 的 JSON 超过单文件硬上限 ${hardLimitBytes} 字节`,
      );
    }
    if (current.length > 0 && currentBytes + jobBytes > splitAtBytes) {
      chunks.push(current);
      current = [];
      currentBytes = headerBytes;
    }
    current.push(job);
    currentBytes += jobBytes;
  }
  if (current.length > 0 || chunks.length === 0) chunks.push(current);

  fs.mkdirSync(outputDir, { recursive: true });
  const files = [];
  const cityPart = safeFilePart(cityName);
  chunks.forEach((chunk, index) => {
    const part = index + 1;
    const fileName = `${cityPart}_${String(part).padStart(3, '0')}.json`;
    const filePath = path.join(outputDir, fileName);
    const payload = {
      export_meta: {
        ...baseMeta,
        total_count: chunk.length,
        part,
        parts: chunks.length,
      },
      jobs: chunk,
    };
    // 使用紧凑 JSON，保证分块估算与实际字节一致，避免 pretty-print 把文件撑过阈值。
    const text = `${JSON.stringify(payload)}\n`;
    fs.writeFileSync(filePath, text, 'utf8');
    files.push({
      path: filePath,
      bytes: Buffer.byteLength(text, 'utf8'),
      count: chunk.length,
    });
  });

  const setMeta = database.prepare(`
    INSERT INTO app_meta(key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);
  setMeta.run('last_export_at', exportedAt);
  setMeta.run('last_export_city', cityName);

  return {
    ok: true,
    city: cityName,
    mode,
    exportedAt,
    outputDir,
    filteredTotal: jobs.length,
    files,
  };
}

module.exports = { exportCityJobs, makeJobRecord, safeFilePart };
