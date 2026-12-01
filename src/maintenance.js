'use strict';

const fs = require('node:fs');

/**
 * 数据库维护：一致性修补 + 重建索引 + 统计信息 + VACUUM。
 * 只做安全操作，不删除职位；孤儿详情/招聘者会被清理。
 */
function optimizeDatabase({ db, logger }) {
  const conn = db.db || db;
  const dbPath = db.path;
  const before = {
    ...db.stats(),
    fileBytes: safeSize(dbPath),
  };

  const removed = { details: 0, recruiters: 0 };
  conn.exec('BEGIN');
  try {
    removed.details = Number(
      conn
        .prepare(
          'DELETE FROM jobs_detail WHERE job_id NOT IN (SELECT job_id FROM jobs_basic)',
        )
        .run().changes || 0,
    );
    removed.recruiters = Number(
      conn
        .prepare(
          'DELETE FROM job_recruiter WHERE job_id NOT IN (SELECT job_id FROM jobs_basic)',
        )
        .run().changes || 0,
    );
    // detail_fetched 与 jobs_detail 保持一致。
    conn
      .prepare(
        `UPDATE jobs_basic
            SET detail_fetched = 1
          WHERE detail_fetched = 0
            AND EXISTS (SELECT 1 FROM jobs_detail d WHERE d.job_id = jobs_basic.job_id)`,
      )
      .run();
    conn
      .prepare(
        `UPDATE jobs_basic
            SET detail_fetched = 0
          WHERE detail_fetched = 1
            AND NOT EXISTS (SELECT 1 FROM jobs_detail d WHERE d.job_id = jobs_basic.job_id)`,
      )
      .run();
    conn.exec('COMMIT');
  } catch (error) {
    conn.exec('ROLLBACK');
    throw error;
  }

  try { conn.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
  try { conn.exec('REINDEX'); } catch { /* ignore */ }
  try { conn.exec('ANALYZE'); } catch { /* ignore */ }
  try { conn.exec('PRAGMA optimize'); } catch { /* ignore */ }
  try { conn.exec('VACUUM'); } catch (error) { logger?.warn('VACUUM 失败', { error }); }

  const after = {
    ...db.stats(),
    fileBytes: safeSize(dbPath),
  };
  const result = {
    before,
    after,
    removed,
    reclaimedBytes: Math.max(0, before.fileBytes - after.fileBytes),
  };
  logger?.info('数据库优化完成', {
    removed,
    beforeBytes: before.fileBytes,
    afterBytes: after.fileBytes,
    reclaimedBytes: result.reclaimedBytes,
  });
  return result;
}

function safeSize(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

module.exports = { optimizeDatabase };
