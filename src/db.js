'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA_VERSION = 4;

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

  // 轻量列迁移：旧库的 watch_queries 没有 scope/province/cursor。
  const columns = new Set(
    db.prepare('PRAGMA table_info(watch_queries)').all().map((row) => row.name),
  );
  for (const [name, ddl] of [
    ['scope', "TEXT NOT NULL DEFAULT 'city'"],
    ['province', 'TEXT'],
    ['cursor', 'INTEGER NOT NULL DEFAULT 0'],
  ]) {
    if (!columns.has(name)) {
      db.exec(`ALTER TABLE watch_queries ADD COLUMN ${name} ${ddl}`);
      logger?.info('SQLite 增加列', { table: 'watch_queries', column: name });
    }
  }

  // 轻量迁移：v2 增加 job_recruiter（招聘者展示信息独立表）。
  // schema 本身用 IF NOT EXISTS，因此旧库执行后会自动补表，这里只更新版本号。
  const row = db.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").get();
  if (!row) {
    db.prepare("INSERT INTO app_meta(key, value) VALUES ('schema_version', ?)").run(
      String(SCHEMA_VERSION),
    );
  } else if (Number(row.value) < SCHEMA_VERSION) {
    db.prepare("UPDATE app_meta SET value = ? WHERE key = 'schema_version'").run(
      String(SCHEMA_VERSION),
    );
    logger?.info('SQLite schema 已升级', { from: row.value, to: SCHEMA_VERSION });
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
