-- BOSS 职位整理助手 · SQLite schema
-- 说明：严格按需求保留 jobs_basic / jobs_detail；额外增加 app_meta 用于记录 schema 版本等内部状态。
-- 所有时间均为 ISO-8601 带时区字符串，例如 2026-11-30T14:30:00+08:00。

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS jobs_basic (
  job_id          TEXT PRIMARY KEY,
  security_id     TEXT NOT NULL,
  job_name        TEXT,
  brand_name      TEXT,
  salary_desc     TEXT,
  city_name       TEXT,
  experience      TEXT,
  degree          TEXT,
  first_seen_at   TEXT NOT NULL,
  last_checked_at TEXT NOT NULL,
  detail_fetched  INTEGER DEFAULT 0,
  unavailable     INTEGER DEFAULT 0,
  raw_json        TEXT
);

CREATE INDEX IF NOT EXISTS idx_city ON jobs_basic(city_name);
CREATE INDEX IF NOT EXISTS idx_first_seen ON jobs_basic(first_seen_at);
CREATE INDEX IF NOT EXISTS idx_detail ON jobs_basic(detail_fetched);

CREATE TABLE IF NOT EXISTS jobs_detail (
  job_id        TEXT PRIMARY KEY REFERENCES jobs_basic(job_id) ON DELETE CASCADE ON UPDATE CASCADE,
  description   TEXT,
  welfare       TEXT,
  company_size  TEXT,
  boss_active   TEXT,
  fetched_at    TEXT
);

-- 招聘者展示信息：按用户明确要求保存 bossName / bossTitle / bossOnline，
-- 仅用于本地识别招聘方与拉黑，不写入 raw_json，不采集联系方式、头像或候选人信息。
-- 独立成表，便于后续导出/删除时单独控制。
CREATE TABLE IF NOT EXISTS job_recruiter (
  job_id        TEXT PRIMARY KEY REFERENCES jobs_basic(job_id) ON DELETE CASCADE ON UPDATE CASCADE,
  boss_name     TEXT,
  boss_title    TEXT,
  boss_active   TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_recruiter_name ON job_recruiter(boss_name);

-- 内部元数据：schema_version、上次导出时间等。不属于业务数据。
CREATE TABLE IF NOT EXISTS app_meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);

-- Round 8：持续采集的监控条件。每条 = 城市 + 关键词 + 页数。
CREATE TABLE IF NOT EXISTS watch_queries (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  scope        TEXT NOT NULL DEFAULT 'city',
  city         TEXT NOT NULL,
  province     TEXT,
  city_code    TEXT,
  keyword      TEXT NOT NULL DEFAULT '',
  pages        INTEGER NOT NULL DEFAULT 0,
  cursor       INTEGER NOT NULL DEFAULT 0,
  enabled      INTEGER NOT NULL DEFAULT 1,
  last_run_at  TEXT,
  last_state   TEXT,
  last_message TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_watch_unique ON watch_queries(city, keyword);
CREATE INDEX IF NOT EXISTS idx_watch_due ON watch_queries(enabled, last_run_at);

INSERT OR IGNORE INTO app_meta(key, value) VALUES ('schema_version', '4');
