#!/usr/bin/env node
'use strict';

/**
 * 合并历史抓取数据（boss-jobs/）到本工具的 SQLite。
 *
 * 用法：
 *   node scripts/import-legacy.js --source ../boss-jobs [--db <path>] [--dry-run]
 *
 * 说明：
 * - 历史数据里的 job_id 是 16 位 hex；本工具统一用 encrypt_job_id 作为 job_id；
 * - 详情按 job_link 里的 encrypt id 关联；
 * - 幂等：重复导入只更新，不新增重复记录；
 * - 不导入招聘者姓名（历史数据里 boss_name 实际是公司名），只保留头衔/活跃状态。
 */
const fs = require('node:fs');
const path = require('node:path');
const { openDatabase } = require('../src/db');
const { isoWithOffset } = require('../src/time');

const root = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const arg = (name, fallback = null) => {
    const hit = argv.find((x) => x.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : fallback;
  };
  return {
    source: path.resolve(arg('source', path.join(root, '..', 'boss-jobs'))),
    db: arg('db', null),
    dryRun: argv.includes('--dry-run'),
  };
}

function pickDb(explicit) {
  if (explicit) return path.resolve(explicit);
  const candidates = [
    process.env.BOSS_HELPER_HOME && path.join(process.env.BOSS_HELPER_HOME, 'data', 'boss_jobs.db'),
    path.join(root, 'dist', 'BossJobHelper-data', 'data', 'boss_jobs.db'),
    process.env.LOCALAPPDATA &&
      path.join(process.env.LOCALAPPDATA, 'BossJobHelper', 'data', 'boss_jobs.db'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* ignore */ }
  }
  return candidates[0];
}

function encryptIdFromLink(link) {
  const match = /\/job_detail\/([^/?#]+)\.html/.exec(String(link || ''));
  return match ? match[1] : null;
}

function parseTags(tags) {
  const parts = String(tags || '')
    .split('|')
    .map((x) => x.trim())
    .filter(Boolean);
  return { experience: parts[0] || null, degree: parts[1] || null };
}

function cityFrom(record) {
  if (record.city) return record.city;
  const location = String(record.location || '');
  return location.split('·')[0] || null;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function collectLists(dir) {
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .filter((name) => !name.includes('details'))
    .filter((name) => !/^(failed_jobs|probe_sz|test_sz)/.test(name));
  const lists = [];
  for (const name of files) {
    const value = readJson(path.join(dir, name));
    if (!value || !Array.isArray(value.jobs)) continue;
    lists.push({ file: name, city: value.city, scrapedAt: value.scraped_at, jobs: value.jobs });
  }
  return lists;
}

function collectDetails(dir) {
  const map = new Map();
  const byHex = new Map();
  for (const name of fs.readdirSync(dir).filter((x) => x.endsWith('details.json'))) {
    const value = readJson(path.join(dir, name));
    if (!Array.isArray(value)) continue;
    for (const item of value) {
      const encryptId = encryptIdFromLink(item.job_link || item.link) || item.encrypt_job_id;
      if (encryptId) map.set(encryptId, item);
      if (item.job_id) byHex.set(item.job_id, item);
    }
  }
  return { map, byHex };
}

function pickDetail(details, record, encryptId) {
  return (
    details.map.get(encryptId) ||
    (record.job_id ? details.byHex.get(record.job_id) : null) ||
    null
  );
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(args.source)) {
    process.stderr.write(`找不到数据目录：${args.source}\n`);
    process.exit(1);
  }
  const dbPath = pickDb(args.db);
  if (!fs.existsSync(dbPath)) {
    process.stderr.write(`找不到数据库：${dbPath}\n`);
    process.exit(1);
  }

  const lists = collectLists(args.source);
  const details = collectDetails(args.source);
  process.stdout.write(`数据库：${dbPath}\n`);
  process.stdout.write(
    `列表文件：${lists.map((x) => `${x.file}(${x.jobs.length})`).join(', ')}\n`,
  );
  process.stdout.write(`详情记录：${details.map.size}\n`);

  const db = openDatabase({
    dbPath,
    schemaPath: path.join(root, 'schema', 'init.sql'),
    logger: { info() {}, warn() {} },
  });

  const now = isoWithOffset(new Date());
  const insertJob = db.db.prepare(`
    INSERT INTO jobs_basic (
      job_id, security_id, job_name, brand_name, salary_desc, city_name, experience, degree,
      first_seen_at, last_checked_at, detail_fetched, unavailable, raw_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)
    ON CONFLICT(job_id) DO UPDATE SET
      security_id = COALESCE(NULLIF(excluded.security_id, ''), jobs_basic.security_id),
      job_name = COALESCE(NULLIF(excluded.job_name, ''), jobs_basic.job_name),
      brand_name = COALESCE(NULLIF(excluded.brand_name, ''), jobs_basic.brand_name),
      salary_desc = COALESCE(NULLIF(excluded.salary_desc, ''), jobs_basic.salary_desc),
      city_name = COALESCE(NULLIF(excluded.city_name, ''), jobs_basic.city_name),
      experience = COALESCE(NULLIF(excluded.experience, ''), jobs_basic.experience),
      degree = COALESCE(NULLIF(excluded.degree, ''), jobs_basic.degree),
      first_seen_at = MIN(jobs_basic.first_seen_at, excluded.first_seen_at),
      last_checked_at = MAX(jobs_basic.last_checked_at, excluded.last_checked_at),
      detail_fetched = MAX(jobs_basic.detail_fetched, excluded.detail_fetched),
      unavailable = 0
  `);
  const upsertDetail = db.db.prepare(`
    INSERT INTO jobs_detail (job_id, description, welfare, company_size, boss_active, fetched_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(job_id) DO UPDATE SET
      description = COALESCE(NULLIF(excluded.description, ''), jobs_detail.description),
      welfare = COALESCE(NULLIF(excluded.welfare, ''), jobs_detail.welfare),
      company_size = COALESCE(NULLIF(excluded.company_size, ''), jobs_detail.company_size),
      boss_active = COALESCE(NULLIF(excluded.boss_active, ''), jobs_detail.boss_active),
      fetched_at = COALESCE(jobs_detail.fetched_at, excluded.fetched_at)
  `);
  const upsertRecruiter = db.db.prepare(`
    INSERT INTO job_recruiter (job_id, boss_name, boss_title, boss_active, first_seen_at, last_seen_at)
    VALUES (?, NULL, ?, ?, ?, ?)
    ON CONFLICT(job_id) DO UPDATE SET
      boss_title = COALESCE(NULLIF(excluded.boss_title, ''), job_recruiter.boss_title),
      boss_active = COALESCE(NULLIF(excluded.boss_active, ''), job_recruiter.boss_active),
      last_seen_at = excluded.last_seen_at
  `);

  let seen = 0;
  let inserted = 0;
  let updated = 0;
  let detailCount = 0;
  let skipped = 0;

  const runImport = () => {
    for (const list of lists) {
      for (const record of list.jobs) {
        const encryptId = record.encrypt_job_id || encryptIdFromLink(record.job_link);
        if (!encryptId) {
          skipped += 1;
          continue;
        }
        seen += 1;
        const detail = pickDetail(details, record, encryptId);
        const jd = detail && typeof detail.jd === 'string' ? detail.jd.trim() : '';
        const hasDetail = jd.length > 0 && !jd.includes('未抓取到职位描述');
        const tags = parseTags(record.tags || record.job_labels || detail?.tags_list);
        const city = cityFrom({ ...record, city: list.city || record.city });
        const when = list.scrapedAt ? isoWithOffset(new Date(list.scrapedAt)) : now;
        const existed = db.db.prepare('SELECT 1 FROM jobs_basic WHERE job_id = ?').get(encryptId);

        insertJob.run(
          encryptId,
          record.security_id || '',
          record.title || detail?.title || '',
          record.boss_name || detail?.company || '',
          record.salary || detail?.salary || '',
          city,
          tags.experience,
          tags.degree,
          when,
          when,
          hasDetail ? 1 : 0,
        );
        if (existed) updated += 1;
        else inserted += 1;

        if (hasDetail) {
          detailCount += 1;
          upsertDetail.run(
            encryptId,
            jd,
            record.welfare || '',
            record.company_scale || '',
            detail.boss_active_status || record.boss_active_status || '',
            when,
          );
        }
        const bossTitle = record.boss_title || '';
        const bossActive = detail?.boss_active_status || record.boss_active_status || '';
        if (bossTitle || bossActive) {
          upsertRecruiter.run(encryptId, bossTitle, bossActive, when, when);
        }
      }
    }
  };

  db.db.exec('BEGIN');
  try {
    runImport();
    if (args.dryRun) db.db.exec('ROLLBACK');
    else db.db.exec('COMMIT');
  } catch (error) {
    db.db.exec('ROLLBACK');
    throw error;
  }

  if (args.dryRun) {
    process.stdout.write(
      `[dry-run] 读取 ${seen} 条，新增 ${inserted}，更新 ${updated}，带详情 ${detailCount}，跳过 ${skipped}；已回滚\n`,
    );
    db.close();
    return;
  }
  const stats = db.stats();
  process.stdout.write(
    `完成：读取 ${seen} 条，新增 ${inserted}，更新 ${updated}，带详情 ${detailCount}，跳过 ${skipped}\n`,
  );
  process.stdout.write(`数据库现有：职位 ${stats.jobsBasic}，详情 ${stats.jobsDetail}\n`);
  db.close();
}

main();
