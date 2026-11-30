'use strict';

function pad(value) {
  return String(value).padStart(2, '0');
}

/**
 * 本地时区的 ISO-8601 时间，带偏移量，例如 2026-11-30T14:30:00+08:00。
 * 数据库/导出统一使用这种格式，便于人直接阅读。
 */
function isoWithOffset(date = new Date()) {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMinutes);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}

function nowIso() {
  return isoWithOffset(new Date());
}

module.exports = { isoWithOffset, nowIso };
