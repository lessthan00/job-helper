'use strict';

/**
 * 带稳定错误码的应用异常。错误码用于 UI、日志和测试断言，
 * 避免把底层异常文本直接暴露给用户。
 */
class AppError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.details = details;
  }
}

class ConfigError extends AppError {
  constructor(message, details) {
    super('CONFIG_INVALID', message, details);
    this.name = 'ConfigError';
  }
}

class WebView2MissingError extends AppError {
  constructor(message, details) {
    super('WEBVIEW2_MISSING', message, details);
    this.name = 'WebView2MissingError';
  }
}

class CdpError extends AppError {
  constructor(code, message, details) {
    super(code, message, details);
    this.name = 'CdpError';
  }
}

class BossPageNotReadyError extends AppError {
  constructor(message = 'BOSS 页面尚未打开或当前不是 BOSS 直聘页面', details) {
    super('BOSS_PAGE_NOT_READY', message, details);
    this.name = 'BossPageNotReadyError';
  }
}

class ApiBlockedError extends AppError {
  constructor(message, details) {
    super('API_BLOCKED', message, details);
    this.name = 'ApiBlockedError';
  }
}

module.exports = {
  AppError,
  ConfigError,
  WebView2MissingError,
  CdpError,
  BossPageNotReadyError,
  ApiBlockedError,
};
