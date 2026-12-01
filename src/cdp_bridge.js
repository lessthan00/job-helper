'use strict';

const { CdpError, BossPageNotReadyError } = require('./errors');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 通过 CDP 操作已登录的 WebView2 页面。
 *
 * 设计边界：
 * - Node 只访问本机 127.0.0.1 的 DevTools 端口，不直接向 BOSS 发 HTTP 请求；
 * - 真正的 /wapi/ 请求由页面上下文里的 fetch 发出，自动携带同源 Cookie；
 * - 不读取、不拼接、不刷新 __zp_stoken__；
 * - 不处理验证码，检测到风控只上报并停止。
 */
class CdpBridge {
  constructor({
    host = '127.0.0.1',
    port,
    origin = 'https://www.zhipin.com',
    connectTimeoutMs = 15000,
    requestTimeoutMs = 20000,
    maxResponseBytes = 8 * 1024 * 1024,
    logger,
    gate = null,
  }) {
    this.host = host;
    this.port = port;
    this.origin = origin;
    this.connectTimeoutMs = connectTimeoutMs;
    this.requestTimeoutMs = requestTimeoutMs;
    this.maxResponseBytes = maxResponseBytes;
    this.logger = logger;
    // 所有 /wapi 请求的唯一闸门；由 Application 注入。为 null 时退回旧行为（测试/诊断）。
    this.gate = gate;
    this._ws = null;
    this._targetId = null;
    this._nextId = 0;
    this._pending = new Map();
    this._closed = false;
  }

  get httpBase() {
    return `http://${this.host}:${this.port}`;
  }

  async _fetchJson(pathname, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${this.httpBase}${pathname}`, {
        signal: controller.signal,
        headers: { accept: 'application/json' },
      });
      if (!response.ok) {
        throw new CdpError('CDP_HTTP_ERROR', `CDP 端点返回 HTTP ${response.status}`);
      }
      return await response.json();
    } catch (error) {
      if (error instanceof CdpError) throw error;
      throw new CdpError('CDP_UNREACHABLE', `无法连接 CDP 端口 ${this.port}：${error.message}`);
    } finally {
      clearTimeout(timer);
    }
  }

  async waitForEndpoint({ timeoutMs = this.connectTimeoutMs } = {}) {
    const deadline = Date.now() + timeoutMs;
    let lastError = null;
    while (Date.now() < deadline) {
      try {
        const version = await this._fetchJson('/json/version', 1500);
        this.logger?.info('CDP 端点可用', {
          port: this.port,
          browser: version.Browser,
          protocol: version['Protocol-Version'],
        });
        return version;
      } catch (error) {
        lastError = error;
        await sleep(300);
      }
    }
    throw new CdpError(
      'CDP_TIMEOUT',
      `等待 WebView2 CDP 端口超时（${this.port}）。请确认 WebView2 窗口已创建，且没有被安全软件拦截。`,
      { lastError: lastError?.message },
    );
  }

  async listTargets() {
    const targets = await this._fetchJson('/json/list', 3000);
    if (!Array.isArray(targets)) {
      throw new CdpError('CDP_BAD_RESPONSE', 'CDP target 列表格式异常');
    }
    return targets.filter((target) => target && target.type === 'page');
  }

  isBossTarget(target) {
    if (!target || !target.url) return false;
    try {
      return new URL(target.url).origin === this.origin;
    } catch {
      return false;
    }
  }

  async findBossTarget() {
    const targets = await this.listTargets();
    return targets.find((target) => this.isBossTarget(target)) || null;
  }

  async ensureConnection(target) {
    if (!target || !target.webSocketDebuggerUrl) {
      throw new BossPageNotReadyError('BOSS 页面 target 缺少 WebSocket 调试地址');
    }
    if (
      this._ws &&
      this._ws.readyState === WebSocket.OPEN &&
      this._targetId === target.id
    ) {
      return target;
    }

    await this.closeConnection();
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { ws.close(); } catch { /* ignore */ }
        reject(new CdpError('CDP_WS_TIMEOUT', '连接 BOSS 页面 CDP 超时'));
      }, this.connectTimeoutMs);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new CdpError('CDP_WS_ERROR', '连接 BOSS 页面 CDP 失败'));
      }, { once: true });
    });

    this._ws = ws;
    this._targetId = target.id;
    ws.addEventListener('message', (event) => this._onMessage(event));
    ws.addEventListener('close', () => this._onClose());
    ws.addEventListener('error', () => {
      this.logger?.warn('CDP WebSocket 错误', { targetId: target.id });
    });

    this.logger?.info('CDP 已连接 BOSS 页面', {
      targetId: target.id,
      url: target.url,
    });
    return target;
  }

  _onMessage(event) {
    let message;
    try {
      message = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
    } catch {
      this.logger?.warn('收到无法解析的 CDP 消息');
      return;
    }
    if (!message || typeof message.id !== 'number') return;
    const pending = this._pending.get(message.id);
    if (!pending) return;
    this._pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.error) {
      pending.reject(
        new CdpError(
          'CDP_COMMAND_FAILED',
          `CDP 命令失败：${message.error.message || '未知错误'}`,
          { code: message.error.code },
        ),
      );
    } else {
      pending.resolve(message.result);
    }
  }

  _onClose() {
    this._ws = null;
    this._targetId = null;
    for (const pending of this._pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new CdpError('CDP_CLOSED', 'CDP 连接已关闭'));
    }
    this._pending.clear();
  }

  async _send(method, params = {}, timeoutMs = this.requestTimeoutMs) {
    if (!this._ws || this._ws.readyState !== WebSocket.OPEN) {
      throw new CdpError('CDP_NOT_CONNECTED', '尚未连接 BOSS 页面 CDP');
    }
    const id = ++this._nextId;
    const payload = JSON.stringify({ id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new CdpError('CDP_COMMAND_TIMEOUT', `CDP 命令超时：${method}`));
      }, timeoutMs);
      this._pending.set(id, { resolve, reject, timer });
      try {
        this._ws.send(payload);
      } catch (error) {
        clearTimeout(timer);
        this._pending.delete(id);
        reject(new CdpError('CDP_SEND_FAILED', `CDP 发送失败：${error.message}`));
      }
    });
  }

  async evaluate(expression, { timeoutMs = this.requestTimeoutMs, userGesture = true } = {}) {
    const result = await this._send(
      'Runtime.evaluate',
      {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture,
        timeout: Math.max(1000, timeoutMs - 500),
      },
      timeoutMs,
    );
    if (result?.exceptionDetails) {
      const description =
        result.exceptionDetails.exception?.description ||
        result.exceptionDetails.text ||
        '页面脚本执行异常';
      throw new CdpError('CDP_EVALUATION_FAILED', description.slice(0, 2000));
    }
    const remote = result?.result;
    if (!remote) return undefined;
    if (remote.subtype === 'error') {
      throw new CdpError('CDP_EVALUATION_FAILED', remote.description || '页面脚本返回错误');
    }
    return remote.value;
  }

  async getPageOrigin() {
    try {
      return await this.evaluate('location.origin', { timeoutMs: 5000 });
    } catch {
      return null;
    }
  }

  /**
   * 创建窗口后 WebView2 会先到 about:blank 再导航；target URL 可能已经是 zhipin，
   * 但渲染进程还没提交文档。这里等到真正的同源文档就绪再允许 fetch。
   */
  async waitForOrigin({ timeoutMs = 15000, intervalMs = 300 } = {}) {
    const deadline = Date.now() + timeoutMs;
    let lastOrigin = null;
    while (Date.now() < deadline) {
      lastOrigin = await this.getPageOrigin();
      if (lastOrigin === this.origin) return lastOrigin;
      await sleep(intervalMs);
    }
    throw new BossPageNotReadyError(
      'BOSS 页面尚未完成加载，请等待页面显示出来后再试',
      { lastOrigin },
    );
  }

  /**
   * 在页面上下文调用同源 /wapi/ 接口。只允许相对路径，拒绝任意 URL，
   * 防止把会话请求发到站外。
   *
   * 所有调用先经过 RequestGate：串行、限速、预算、风控冷却。
   */
  async fetchWapi(pathWithQuery, options = {}) {
    if (!this.gate) return this._fetchWapiRaw(pathWithQuery, options);
    const kind = /\/job\/detail/.test(pathWithQuery)
      ? 'detail'
      : /joblist|search\/job/.test(pathWithQuery)
        ? 'list'
        : 'other';
    return this.gate.run(kind, () => this._fetchWapiRaw(pathWithQuery, options));
  }

  async _fetchWapiRaw(pathWithQuery, { timeoutMs = this.requestTimeoutMs } = {}) {
    if (typeof pathWithQuery !== 'string' || !pathWithQuery.startsWith('/wapi/')) {
      throw new CdpError('WAPI_PATH_INVALID', '只允许调用 /wapi/ 同源接口');
    }
    const parsed = new URL(pathWithQuery, this.origin);
    if (parsed.origin !== this.origin) {
      throw new CdpError('WAPI_ORIGIN_INVALID', '接口地址必须与 BOSS 页面同源');
    }

    const expression = `(async () => {
      if (location.origin !== ${JSON.stringify(this.origin)}) {
        return { __error: 'WRONG_ORIGIN', origin: location.origin };
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), ${Math.max(3000, timeoutMs - 1000)});
      const startedAt = performance.now();
      try {
        const response = await fetch(${JSON.stringify(pathWithQuery)}, {
          method: 'GET',
          credentials: 'include',
          cache: 'no-store',
          redirect: 'follow',
          headers: { 'accept': 'application/json, text/plain, */*' },
          signal: controller.signal
        });
        const text = await response.text();
        return {
          __ok: true,
          httpStatus: response.status,
          ok: response.ok,
          finalUrl: response.url,
          text,
          elapsedMs: Math.round(performance.now() - startedAt)
        };
      } catch (error) {
        return {
          __error: error && error.name === 'AbortError' ? 'FETCH_TIMEOUT' : 'FETCH_FAILED',
          message: String(error && error.message || error),
          elapsedMs: Math.round(performance.now() - startedAt)
        };
      } finally {
        clearTimeout(timer);
      }
    })()`;

    const result = await this.evaluate(expression, { timeoutMs });
    if (!result || typeof result !== 'object') {
      throw new CdpError('WAPI_BAD_RESULT', '页面 fetch 未返回有效结果');
    }
    if (result.__error === 'WRONG_ORIGIN') {
      throw new BossPageNotReadyError('当前页面不是 BOSS 直聘页面，无法发起同源接口请求', {
        origin: result.origin,
      });
    }
    if (result.__error) {
      throw new CdpError(
        result.__error === 'FETCH_TIMEOUT' ? 'WAPI_TIMEOUT' : 'WAPI_FETCH_FAILED',
        result.__error === 'FETCH_TIMEOUT'
          ? '页面接口请求超时'
          : `页面接口请求失败：${result.message || '未知错误'}`,
      );
    }
    if (typeof result.text === 'string' && Buffer.byteLength(result.text, 'utf8') > this.maxResponseBytes) {
      throw new CdpError('WAPI_RESPONSE_TOO_LARGE', '接口响应超过大小上限，已停止解析');
    }
    return result;
  }

  async closeConnection() {
    if (this._ws) {
      try { this._ws.close(); } catch { /* ignore */ }
    }
    this._onClose();
  }

  async close() {
    this._closed = true;
    await this.closeConnection();
  }
}

module.exports = { CdpBridge };
