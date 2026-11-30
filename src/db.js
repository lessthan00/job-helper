'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

/**
 * SQLite 访问层。使用 Node 24 内置 node:sqlite，避免 better-sqlite3 的
 * 原生编译/预编译二进制，从而减小安装包并简化迁移。
 */
function openDatabase({ dbPath, schemaPath, logger }) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const schema = fs.readFileSync(schemaPath, 'utf8');
  const db = new DatabaseSync(dbPath);

  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(schema);

  // 轻量迁移：目前只有 schema_version=1，后续轮次在此追加。
  const row = db.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").get();
  if (!row) {
    db.prepare("INSERT INTO app_meta(key, value) VALUES ('schema_version', '1')").run();
  }

  const statements = {
    countBasic: db.prepare('SELECT COUNT(*) AS n FROM jobs_basic'),
    countDetails: db.prepare('SELECT COUNT(*) AS n FROM jobs_detail'),
  };

  let closed = false;
  return {
    db,
    path: dbPath,
    get schemaVersion() {
      return db.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").get()?.value ?? '0';
    },
    stats() {
      return {
        jobsBasic: Number(statements.countBasic.get()?.n ?? 0),
        jobsDetail: Number(statements.countDetails.get()?.n ?? 0),
        schemaVersion: this.schemaVersion,
      };
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        db.close();
      } catch (error) {
        logger?.warn('关闭数据库失败', { error });
      }
    },
  };
}

module.exports = { openDatabase };
