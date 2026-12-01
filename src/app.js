'use strict';

const path = require('node:path');
const { spawn } = require('node:child_process');
const { createUiServer } = require('./ui_server');
const { BossSession } = require('./boss_session');
const { BasicCollector } = require('./collector_basic');
const { DetailCollector } = require('./collector_detail');
const { queryJobs, getJobWithDetail } = require('./job_query');
const { exportCityJobs } = require('./export');
const { importJobsFromFiles } = require('./import_json');
const { resolveCity } = require('./boss_api');
const { detectWebView2Runtime, formatBytes } = require('./runtime_check');
const { paths, ensureRuntimeDirs } = require('./paths');
const { AppError } = require('./errors');
const { releaseSingleInstance } = require('./single_instance');
const { RequestGate } = require('./request_gate');
const { WatchStore } = require('./watch_store');
const { AutoPilot } = require('./autopilot');
const { getAutostart, setAutostart } = require('./autostart');
const { listProvinces } = require('./regions');

function safeTimestamp(date = new Date()) {
  return date
    .toISOString()
    .replace(/[-:]/g, '')
    .replace('T', '-')
    .slice(0, 15);
}

function waitForEvent(emitter, event, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      emitter.removeListener(event, onEvent);
      reject(new AppError('WINDOW_READY_TIMEOUT', `等待窗口事件 ${event} 超时`));
    }, timeoutMs);
    function onEvent(...args) {
      clearTimeout(timer);
      resolve(args);
    }
    emitter.once(event, onEvent);
  });
}

class Application {
  constructor({ config, logger, db, WebView, app, cdp, token, instance }) {
    this.config = config;
    this.logger = logger;
    this.db = db;
    this.WebView = WebView;
    this.webviewApp = app;
    this.cdp = cdp;
    this.token = token;
    this.instance = instance;
    // 全局请求闸门：所有 /wapi 请求（体检/列表/详情/自动采集）串行并限速。
    // 冷却状态持久化到 app_meta，重启后不会因为“忘了 37”立刻重新请求。
    let initialBlock = null;
    try {
      const row = db.db.prepare("SELECT value FROM app_meta WHERE key = 'gate_block'").get();
      if (row?.value) initialBlock = JSON.parse(row.value);
    } catch { /* ignore */ }
    this.gate = new RequestGate({
      config,
      logger,
      initialBlock,
      onBlocked: (block) => {
        this._persistGateBlock(block);
        this._onGateBlocked(block);
      },
      onCleared: () => this._clearGateBlock(),
    });
    cdp.gate = this.gate;
    this.session = new BossSession({ cdp, config, logger });
    this.collector = new BasicCollector({ cdp, config, db, logger });
    this.detailCollector = new DetailCollector({ cdp, config, db, logger });
    this.watchStore = new WatchStore({ db });
    this.autopilot = new AutoPilot({
      app: this,
      config,
      db,
      logger,
      store: this.watchStore,
    });
    this.collection = null;
    this.detail = null;
    this.lastExport = null;
    this.controlWindow = null;
    this.bossWindow = null;
    this.ui = null;
    this.startedAt = new Date().toISOString();
    this.shuttingDown = false;
    this.autostart = getAutostart();
    this._cdpTimer = null;
    this._cdpRefreshing = false;
    this._cdpVersion = null;
    this._cdpState = {
      available: false,
      port: cdp.port,
      targetCount: 0,
      bossTarget: null,
      lastError: null,
      checkedAt: null,
    };
  }

  async start() {
    ensureRuntimeDirs();
    const runtime = detectWebView2Runtime();
    if (!runtime.installed) {
      throw new AppError(
        'WEBVIEW2_MISSING',
        '未检测到 Microsoft Edge WebView2 Runtime。Win11 通常自带；若被卸载，请安装 Evergreen Runtime 后重试。',
        runtime,
      );
    }
    this.runtime = runtime;

    this.ui = await createUiServer({
      uiDir: paths.uiDir,
      token: this.token,
      logger: this.logger,
      handlers: {
        status: () => this.getStatus(),
        openBossWindow: () => this.openBossWindow(),
        checkSession: (body) => this.checkSession(body),
        resetGate: () => this.resetGate(),
        autopilotEnable: (body) => this.autopilot.setEnabled(body?.enabled),
        autopilotInterval: (body) => this.autopilot.setIntervalMinutes(body?.minutes),
        autopilotAddQuery: (body) => this.autopilot.addQuery(body || {}),
        autopilotRemoveQuery: (body) => this.autopilot.removeQuery(body?.id),
        autopilotRunNow: () => this.autopilot.runNow(),
        autopilotResume: () => this.autopilot.resume(),
        regions: () => listProvinces(),
        autostartGet: () => this.autostart,
        autostartSet: (body) => this.setAutostart(body?.enabled),
        startCollection: (body) => this.startCollection(body),
        cancelCollection: () => this.cancelCollection(),
        startDetail: (body) => this.startDetail(body),
        cancelDetail: () => this.cancelDetail(),
        getJobs: (query) => this.getJobs(query),
        getJobDetail: (jobId) => this.getJobDetail(jobId),
        chooseExportDir: () => this.chooseExportDir(),
        exportJobs: (body) => this.exportJobs(body),
        chooseImportFiles: () => this.chooseImportFiles(),
        importJobs: (body) => this.importJobs(body),
        openExportDir: (body) => this.openExportDir(body),
        openDataDir: () => this.openDataDir(),
        quit: () => this.shutdown('ui-quit'),
      },
    });

    this.controlWindow = this._createControlWindow();
    await waitForEvent(this.controlWindow, 'ready', 20000);
    this.logger.info('控制台窗口已就绪', { url: `http://127.0.0.1:${this.ui.port}/` });

    this._startCdpMonitor();
    this._applyFirstRunDefaults();
    this.autopilot.start();

    if (this.config.app.openBossOnStart || this.config.app.autoOpenBossWindow) {
      try {
        await this.openBossWindow({ reason: 'startup' });
      } catch (error) {
        this.logger.warn('自动打开 BOSS 窗口失败，可在控制台手动打开', { error });
      }
    }

    this.logger.info('应用启动完成', {
      version: this.config.app.version,
      port: this.ui.port,
      webview2: runtime.version,
      profile: paths.webviewProfileDir,
    });
    return { uiPort: this.ui.port, runtime };
  }

  _createControlWindow() {
    const win = new this.WebView({
      title: `${this.config.app.name} · 控制台`,
      width: this.config.webview.controlWidth,
      height: this.config.webview.controlHeight,
      minWidth: 1040,
      minHeight: 700,
      url: this.ui.url,
      userDataFolder: paths.webviewProfileDir,
      devTools: this.config.webview.devTools,
      backgroundColor: this.config.webview.backgroundColor,
      center: true,
      windowsHide: true,
    });
    win.on('error', (error) => {
      this.logger.error('控制台窗口错误', { error });
    });
    win.on('closed', () => {
      this.logger.info('控制台窗口已关闭');
      this.controlWindow = null;
      if (!this.shuttingDown) this.shutdown('control-window-closed');
    });
    win.show();
    return win;
  }

  async openBossWindow({ reason = 'manual' } = {}) {
    if (this.shuttingDown) {
      throw new AppError('APP_SHUTTING_DOWN', '应用正在退出');
    }
    if (this.bossWindow && !this.bossWindow.isDestroyed()) {
      this.bossWindow.show();
      this.bossWindow.focus();
      return {
        created: false,
        url: this.config.boss.loginUrl,
        message: 'BOSS 窗口已在运行，请在该窗口内完成登录',
      };
    }

    const win = new this.WebView({
      title: 'BOSS直聘 · 登录与采集窗口',
      width: this.config.webview.bossWidth,
      height: this.config.webview.bossHeight,
      minWidth: 1040,
      minHeight: 700,
      url: this.config.boss.loginUrl,
      userDataFolder: paths.webviewProfileDir,
      devTools: this.config.webview.devTools,
      backgroundColor: '#ffffff',
      center: true,
      windowsHide: true,
    });
    win.on('error', (error) => {
      this.logger.error('BOSS 窗口错误', { error });
    });
    win.on('closed', () => {
      this.logger.info('BOSS 窗口已关闭');
      this.bossWindow = null;
      this._cdpState.bossTarget = null;
    });
    win.show();
    this.bossWindow = win;
    this.logger.info('BOSS 登录窗口已打开', { reason, url: this.config.boss.loginUrl });
    return {
      created: true,
      url: this.config.boss.loginUrl,
      message: '已打开独立 BOSS 窗口，请扫码登录；登录态只保存在工具的私有 WebView2 目录',
    };
  }

  _startCdpMonitor() {
    this._refreshCdpState();
    this.cdp
      .waitForEndpoint({ timeoutMs: this.config.cdp.connectTimeoutMs })
      .then((version) => {
        this._cdpVersion = version;
        this.logger.info('WebView2 CDP 调试端口已就绪', {
          port: this.cdp.port,
          browser: version.Browser,
        });
        return this._refreshCdpState();
      })
      .catch((error) => {
        this._cdpState.available = false;
        this._cdpState.lastError = error.message;
        this.logger.error('CDP 调试端口不可用', { error });
      });

    this._cdpTimer = setInterval(() => {
      this._refreshCdpState().catch(() => {});
    }, 2500);
    this._cdpTimer.unref?.();
  }

  async _refreshCdpState() {
    if (this._cdpRefreshing || this.shuttingDown) return this._cdpState;
    this._cdpRefreshing = true;
    try {
      const targets = await this.cdp.listTargets();
      const bossTarget = targets.find((target) => this.cdp.isBossTarget(target)) || null;
      this._cdpState = {
        available: true,
        port: this.cdp.port,
        targetCount: targets.length,
        bossTarget: bossTarget
          ? { id: bossTarget.id, title: bossTarget.title, url: bossTarget.url }
          : null,
        lastError: null,
        checkedAt: new Date().toISOString(),
        version: this._cdpVersion,
      };
    } catch (error) {
      this._cdpState = {
        ...this._cdpState,
        available: false,
        lastError: error.message,
        checkedAt: new Date().toISOString(),
      };
    } finally {
      this._cdpRefreshing = false;
    }
    return this._cdpState;
  }

  async getStatus() {
    let dbStats = null;
    let dbError = null;
    try {
      dbStats = this.db.stats();
    } catch (error) {
      dbError = error.message;
    }

    return {
      app: {
        name: this.config.app.name,
        version: this.config.app.version,
        startedAt: this.startedAt,
        pid: process.pid,
        mode: process.pkg ? 'packaged' : 'source',
      },
      runtime: {
        webview2: this.runtime,
        node: process.versions.node,
        sqlite: process.versions.sqlite || null,
        platform: `${process.platform}-${process.arch}`,
      },
      cdp: this._cdpState,
      gate: this.gate.snapshot(),
      autopilot: this.autopilot.snapshot(),
      autostart: this.autostart,
      collection: this.collection,
      detail: this.detail,
      export: this.lastExport,
      boss: {
        windowOpen: Boolean(this.bossWindow && !this.bossWindow.isDestroyed()),
        loginState: this.session.lastCheck
          ? {
              state: this.session.lastCheck.state,
              code: this.session.lastCheck.code,
              message: this.session.lastCheck.message,
              checkedAt: this.session.lastCheck.checkedAt,
              jobCount:
                this.session.lastCheck.total ??
                this.session.lastCheck.jobCount ??
                null,
            }
          : { state: 'unknown', message: '尚未检测' },
      },
      db: {
        path: paths.dbPath,
        ready: !dbError,
        error: dbError,
        ...(dbStats || {}),
      },
      storage: {
        home: paths.home,
        profile: paths.webviewProfileDir,
        exports: paths.exportsDir,
        db: paths.dbPath,
        dbSize: this._safeFileSize(paths.dbPath),
        dbSizeText: formatBytes(this._safeFileSize(paths.dbPath)),
      },
      limits: {
        maxPages: this.config.boss.maxPages,
        defaultPages: this.config.boss.defaultPages,
        pageSize: this.config.boss.pageSize,
        listMinDelayMs: this.config.rateLimit.listMinDelayMs,
        detailMinDelayMs: this.config.rateLimit.detailMinDelayMs,
        detailMaxDelayMs: this.config.rateLimit.detailMaxDelayMs,
        maxDetailRequestsPerRun: this.config.rateLimit.maxDetailRequestsPerRun,
        hardExportBytes: this.config.export.hardLimitBytes,
      },
      ui: {
        port: this.ui?.port ?? null,
        pollIntervalMs: this.config.ui.pollIntervalMs,
      },
      logs: this.logger.recent.slice(-this.config.ui.maxRecentLogs),
    };
  }

  _applyFirstRunDefaults() {
    // 首次运行默认：自动采集开启、安装版开机自启。
    // 用户手动关闭后写标记，之后不再强行打开。
    try {
      const marker = this.db.db
        .prepare("SELECT value FROM app_meta WHERE key = 'defaults_v3'")
        .get();
      if (!marker) {
        this.autopilot.setEnabled(true);
        this.db.db
          .prepare("INSERT INTO app_meta(key, value) VALUES ('defaults_v3', '1')")
          .run();
        this.logger.info('首次运行默认设置已应用', { autopilot: true });
      }
      // 安装版默认开机自启；用户手动关闭后写 opt_out，不再强行打开。
      const optOut = this.db.db
        .prepare("SELECT value FROM app_meta WHERE key = 'autostart_opt_out'")
        .get();
      if (process.pkg && !this.autostart.enabled && optOut?.value !== '1') {
        this.setAutostart(true);
      }
    } catch (error) {
      this.logger.warn('应用默认设置失败', { error });
    }
  }

  _persistGateBlock(block) {
    try {
      this.db.db
        .prepare(
          "INSERT INTO app_meta(key, value) VALUES ('gate_block', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        )
        .run(JSON.stringify(block));
    } catch (error) {
      this.logger.warn('保存冷却状态失败', { error });
    }
  }

  _clearGateBlock() {
    try {
      this.db.db.prepare("DELETE FROM app_meta WHERE key = 'gate_block'").run();
    } catch { /* ignore */ }
  }

  _onGateBlocked(block) {
    this.logger.warn('请求闸门触发冷却，已暂停所有采集', {
      reason: block.reason,
      code: block.code,
      until: new Date(block.until).toISOString(),
    });
    this.focusBossWindow();
  }

  focusBossWindow() {
    const win = this.bossWindow;
    if (!win || win.isDestroyed()) {
      this.openBossWindow({ reason: 'gate' }).catch((error) => {
        this.logger.warn('打开 BOSS 窗口失败', { error });
      });
      return false;
    }
    try {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      win.flash();
      return true;
    } catch (error) {
      this.logger.warn('聚焦 BOSS 窗口失败', { error });
      return false;
    }
  }

  setAutostart(enabled) {
    this.autostart = setAutostart(Boolean(enabled));
    try {
      if (enabled) {
        this.db.db.prepare("DELETE FROM app_meta WHERE key = 'autostart_opt_out'").run();
      } else {
        this.db.db
          .prepare(
            "INSERT INTO app_meta(key, value) VALUES ('autostart_opt_out', '1') ON CONFLICT(key) DO UPDATE SET value = '1'",
          )
          .run();
      }
    } catch { /* ignore */ }
    this.logger.info('开机自启动设置', this.autostart);
    return this.autostart;
  }

  minimizeWindows() {
    try {
      if (this.controlWindow && !this.controlWindow.isDestroyed()) this.controlWindow.minimize();
    } catch { /* ignore */ }
    try {
      if (this.bossWindow && !this.bossWindow.isDestroyed()) this.bossWindow.minimize();
    } catch { /* ignore */ }
  }

  resetGate() {
    this.gate.clearBlock({ resetRisk: true });
    this._clearGateBlock();
    this.logger.info('用户确认已重新登录/完成验证，解除请求冷却');
    return this.gate.snapshot();
  }

  _assertGateOpen() {
    if (!this.gate.blocked) return;
    const retryAt = this.gate.snapshot().block?.until;
    throw new AppError(
      'RATE_BLOCKED',
      `${this.gate.snapshot().block?.message || '请求已暂停'}。` +
        '请在 BOSS 窗口重新登录/完成验证后，点“我已验证，继续”。',
      { retryAt },
    );
  }

  _safeFileSize(filePath) {    try {
      return require('node:fs').statSync(filePath).size;
    } catch {
      return 0;
    }
  }

  async checkSession(body = {}) {
    const keyword = String(body.keyword ?? '').trim().slice(0, 100);
    const city = String(body.city ?? '').trim().slice(0, 50);
    const page = Number(body.page ?? 1);
    if (!city) {
      throw new AppError('CITY_REQUIRED', '城市为必填项');
    }
    if (!Number.isInteger(page) || page < 1) {
      throw new AppError('PAGE_INVALID', '页码必须是大于 0 的整数');
    }

    let result = await this.session.check({ keyword, city, page });
    if (result.state === 'no_window') {
      await this.openBossWindow({ reason: 'session-check' });
      result = {
        ...result,
        message: '已打开 BOSS 登录窗口，请扫码登录后再点一次“测试列表接口”',
      };
    }
    if (result.state === 'login_required') {
      this.logger.warn('检测到登录态失效（code=37 或 HTTP 401/403），已暂停，不自动重试', {
        code: result.code,
      });
    }
    return result;
  }

  async startCollection(body = {}) {
    this._assertGateOpen();
    if (this.autopilot?.isRunningTask()) {
      throw new AppError('AUTOPILOT_BUSY', '自动采集正在运行，请稍候或先在“持续采集”里暂停');
    }
    if (
      this.collection &&
      ['starting', 'running', 'waiting', 'cancelling'].includes(this.collection.state)
    ) {
      throw new AppError('COLLECT_RUNNING', '已有采集任务在运行，请等待完成或先停止');
    }

    const city = String(body.city ?? '').trim();
    const keyword = String(body.keyword ?? '').trim().slice(0, 100);
    const rawPages = Number(body.pages);
    const pages = Number.isFinite(rawPages) && rawPages > 0
      ? Math.min(rawPages, this.config.boss.maxPages > 0 ? this.config.boss.maxPages : rawPages)
      : 0;
    const cityInfo = resolveCity(city);

    const target = await this.session.findTarget();
    if (!target) {
      await this.openBossWindow({ reason: 'collect' });
      throw new AppError(
        'BOSS_WINDOW_REQUIRED',
        '已打开 BOSS 登录窗口，请先扫码登录，再回来点击“开始采集”',
      );
    }

    this.collection = {
      id: null,
      state: 'starting',
      city: cityInfo.name,
      cityCode: cityInfo.code,
      keyword,
      pagesRequested: pages,
      pagesDone: 0,
      currentPage: 1,
      requests: 0,
      seen: 0,
      inserted: 0,
      updated: 0,
      hasMore: true,
      code: null,
      message: '准备采集…',
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    const placeholderId = `pending-${Date.now()}`;
    this.collection.id = placeholderId;

    this.collector
      .run({
        city,
        keyword,
        pages,
        onProgress: (snapshot) => {
          if (!this.collection || this.collection.id === placeholderId || this.collection.id === snapshot.id) {
            this.collection = snapshot;
          }
          this._syncLoginFromCollection(snapshot);
        },
      })
      .then((final) => {
        this.collection = final;
      })
      .catch((error) => {
        this.logger.error('采集任务异常结束', { error });
        this.collection = {
          ...(this.collection || {}),
          state: 'error',
          message: error.message || '采集异常结束',
          finishedAt: new Date().toISOString(),
        };
      });

    return this.collection;
  }

  isManualBusy() {
    const active = (run) => Boolean(run && ['starting', 'running', 'waiting', 'cancelling'].includes(run.state));
    return active(this.collection) || active(this.detail);
  }

  _syncLoginFromCollection(collection) {
    if (!collection || !collection.finishedAt) return;
    if (
      !['completed', 'login_required', 'risk_control', 'challenge'].includes(collection.state)
    ) {
      return;
    }
    this.session.lastCheck = {
      state: collection.state === 'completed' ? 'logged_in' : collection.state,
      code: collection.code,
      message: collection.message,
      checkedAt: collection.finishedAt,
      total: collection.seen,
    };
  }

  cancelCollection() {
    if (!this.collection || !['starting', 'running', 'waiting'].includes(this.collection.state)) {
      throw new AppError('NO_ACTIVE_COLLECTION', '当前没有正在运行的采集任务');
    }
    this.collector.cancel();
    this.collection = {
      ...this.collection,
      state: 'cancelling',
      message: '正在停止采集…',
    };
    return this.collection;
  }

  async startDetail(body = {}) {
    this._assertGateOpen();
    if (this.autopilot?.isRunningTask()) {
      throw new AppError('AUTOPILOT_BUSY', '自动采集正在运行，请稍候或先在“持续采集”里暂停');
    }
    if (
      this.detail &&
      ['starting', 'running', 'waiting', 'cancelling'].includes(this.detail.state)
    ) {
      throw new AppError('DETAIL_RUNNING', '已有详情任务在运行，请等待完成或先停止');
    }
    const jobIds = Array.isArray(body.jobIds) ? body.jobIds : [];
    if (jobIds.length === 0) {
      throw new AppError('DETAIL_EMPTY', '请先在职位列表中勾选要补全的职位');
    }
    if (jobIds.length > this.config.rateLimit.maxDetailRequestsPerRun) {
      throw new AppError(
        'DETAIL_LIMIT',
        `单次详情最多 ${this.config.rateLimit.maxDetailRequestsPerRun} 条，当前选中 ${jobIds.length} 条`,
      );
    }

    const target = await this.session.findTarget();
    if (!target) {
      await this.openBossWindow({ reason: 'detail' });
      throw new AppError(
        'BOSS_WINDOW_REQUIRED',
        '已打开 BOSS 登录窗口，请先扫码登录，再回来补全详情',
      );
    }

    this.detail = {
      id: null,
      state: 'starting',
      total: jobIds.length,
      processed: 0,
      succeeded: 0,
      failed: 0,
      unavailable: 0,
      requests: 0,
      consecutiveFailures: 0,
      code: null,
      message: '准备补全详情…',
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    const placeholderId = `pending-detail-${Date.now()}`;
    this.detail.id = placeholderId;

    this.detailCollector
      .run({
        jobIds,
        force: body.force === true,
        onProgress: (snapshot) => {
          if (!this.detail || this.detail.id === placeholderId || this.detail.id === snapshot.id) {
            this.detail = snapshot;
          }
        },
      })
      .then((final) => {
        this.detail = final;
      })
      .catch((error) => {
        this.logger.error('详情任务异常结束', { error });
        this.detail = {
          ...(this.detail || {}),
          state: 'error',
          message: error.message || '详情任务异常结束',
          finishedAt: new Date().toISOString(),
        };
      });

    return this.detail;
  }

  cancelDetail() {
    if (!this.detail || !['starting', 'running', 'waiting'].includes(this.detail.state)) {
      throw new AppError('NO_ACTIVE_DETAIL', '当前没有正在运行的详情任务');
    }
    this.detailCollector.cancel();
    this.detail = {
      ...this.detail,
      state: 'cancelling',
      message: '正在停止详情补全…',
    };
    return this.detail;
  }

  async getJobDetail(jobId) {
    return getJobWithDetail({ database: this.db, jobId });
  }

  async getJobs(query = {}) {
    return queryJobs({
      database: this.db,
      city: query.city || '',
      keyword: query.keyword || '',
      company: query.company || '',
      salary: query.salary || '',
      experience: query.experience || '',
      degree: query.degree || '',
      page: query.page || 1,
      pageSize: query.pageSize || 50,
    });
  }

  async chooseExportDir() {
    if (!this.controlWindow || this.controlWindow.isDestroyed()) {
      throw new AppError('WINDOW_NOT_READY', '控制台窗口尚未就绪');
    }
    const selected = await this.controlWindow.dialog.selectFolder({
      title: '选择 JSON 导出目录',
      defaultPath: paths.exportsDir,
    });
    return {
      path: selected || null,
      defaultPath: paths.exportsDir,
    };
  }

  exportJobs(body = {}) {
    const city = String(body.city || '').trim();
    if (!city) {
      throw new AppError('CITY_REQUIRED', '导出必须指定城市');
    }
    const mode = String(body.mode || 'all');
    const outputDir = body.outputDir
      ? path.resolve(String(body.outputDir))
      : path.join(paths.exportsDir, safeTimestamp());
    const result = exportCityJobs({
      db: this.db,
      city,
      outputDir,
      mode,
      queryCondition: body.queryCondition && typeof body.queryCondition === 'object'
        ? body.queryCondition
        : { city },
      splitAtBytes: this.config.export.splitAtBytes,
      hardLimitBytes: this.config.export.hardLimitBytes,
    });
    this.lastExport = result;
    this.logger.info('JSON 导出完成', {
      city: result.city,
      mode: result.mode,
      files: result.files.length,
      total: result.filteredTotal,
      outputDir: result.outputDir,
    });
    return result;
  }

  openExportDir(body = {}) {
    const target = body.outputDir || this.lastExport?.outputDir || paths.exportsDir;
    const resolved = path.resolve(String(target));
    const child = spawn('explorer.exe', [resolved], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    this.logger.info('打开导出目录', { path: resolved });
    return { path: resolved };
  }

  openDataDir() {
    const target = paths.home;
    const child = spawn('explorer.exe', [target], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    this.logger.info('打开数据目录', { path: target });
    return { path: target };
  }

  async shutdown(reason = 'unknown') {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    this.logger.info('应用开始退出', { reason });

    if (this._cdpTimer) clearInterval(this._cdpTimer);
    try { this.autopilot?.stop(); } catch { /* ignore */ }
    try { this.collector.cancel(); } catch { /* ignore */ }
    try { this.detailCollector.cancel(); } catch { /* ignore */ }
    try { await this.cdp.close(); } catch { /* ignore */ }
    try { await this.ui?.close(); } catch { /* ignore */ }

    for (const win of [this.controlWindow, this.bossWindow]) {
      try {
        if (win && !win.isDestroyed()) win.close({ force: true });
      } catch { /* ignore */ }
    }
    try { this.db.close(); } catch { /* ignore */ }
    try {
      if (this.instance?.acquired) {
        releaseSingleInstance({ lockPath: paths.lockPath, runtimePath: paths.runtimePath });
      }
    } catch { /* ignore */ }

    this.logger.info('应用已退出');
    setTimeout(() => process.exit(0), 250).unref?.();
  }
}

module.exports = { Application };
