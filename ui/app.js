'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const token = params.get('token') || sessionStorage.getItem('boss-helper-token') || '';
  if (token) sessionStorage.setItem('boss-helper-token', token);
  if (location.search) history.replaceState({}, '', location.pathname);

  const state = {
    token,
    status: null,
    pollTimer: null,
    checking: false,
    toastTimer: null,
  };

  const STATUS_TEXT = {
    logged_in: { text: '已登录', cls: 'ok' },
    success: { text: '已登录', cls: 'ok' },
    login_required: { text: '需重新登录', cls: 'warn' },
    risk_control: { text: '触发风控', cls: 'bad' },
    challenge: { text: '需人工验证', cls: 'bad' },
    no_window: { text: '窗口未打开', cls: 'warn' },
    page_not_ready: { text: '页面未就绪', cls: 'warn' },
    city_invalid: { text: '城市无效', cls: 'bad' },
    cdp_error: { text: 'CDP 异常', cls: 'bad' },
    network_error: { text: '请求失败', cls: 'bad' },
    invalid_response: { text: '响应异常', cls: 'bad' },
    api_error: { text: '接口报错', cls: 'bad' },
    unknown: { text: '未检测', cls: '' },
  };

  const RESULT_META = {
    logged_in: {
      label: '已登录',
      badge: 'state-success',
      headline: '连接正常，登录态有效',
      hint: '',
    },
    success: {
      label: '已登录',
      badge: 'state-success',
      headline: '连接正常，登录态有效',
      hint: '',
    },
    login_required: {
      label: '需要登录',
      badge: 'state-warn',
      headline: '登录态未通过',
      hint: '请在弹出的 BOSS 窗口完成扫码登录，确认页面已进入求职者首页后，再点“测试列表接口”。工具不会自动刷新 token，也不会重试 code=37。',
    },
    risk_control: {
      label: '触发风控',
      badge: 'state-error',
      headline: '平台要求安全校验',
      hint: '已暂停本次检测。请不要连续重试；在 BOSS 窗口中手动完成验证码/滑块后，再重新检测。',
    },
    challenge: {
      label: '需要验证',
      badge: 'state-error',
      headline: '遇到登录页或安全验证',
      hint: '接口返回了 HTML 页面而非 JSON。请在 BOSS 窗口中手动完成验证，确认能看到职位列表后再试。',
    },
    no_window: {
      label: '窗口未打开',
      badge: 'state-warn',
      headline: '还没有 BOSS 窗口',
      hint: '工具会尝试为你打开登录窗口；也可以点击右侧“打开 BOSS 登录窗口”。',
    },
    page_not_ready: {
      label: '页面未就绪',
      badge: 'state-warn',
      headline: '当前页面不是 BOSS 直聘',
      hint: '请确认 BOSS 窗口停在 www.zhipin.com 的页面，而不是错误页或空白页。',
    },
    city_invalid: {
      label: '城市无法识别',
      badge: 'state-error',
      headline: '没有找到这个城市',
      hint: '请换一个城市名，或输入 BOSS 的 9 位城市码后重试。',
    },
    cdp_error: {
      label: 'CDP 异常',
      badge: 'state-error',
      headline: '无法操作页面',
      hint: '请尝试关闭 BOSS 窗口后重新打开；如果持续失败，请退出工具后重新启动。',
    },
    network_error: {
      label: '请求失败',
      badge: 'state-error',
      headline: '页面接口请求失败',
      hint: '检查网络连接后重试。工具不会改用 Node.js 直接请求 BOSS。',
    },
    invalid_response: {
      label: '响应异常',
      badge: 'state-error',
      headline: '接口返回格式异常',
      hint: 'BOSS 接口可能已变更。请保留日志，等待下一轮适配。',
    },
    api_error: {
      label: '接口报错',
      badge: 'state-error',
      headline: '接口返回了错误码',
      hint: '请查看返回码和消息；不要连续重试，以免触发更严格的风控。',
    },
  };

  function showToast(message, isError = false) {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.toggle('error', isError);
    toast.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => toast.classList.add('hidden'), 4200);
  }

  async function api(path, { method = 'GET', body } = {}) {
    if (!state.token) {
      throw new Error('缺少本地访问令牌，请从应用窗口重新打开控制台');
    }
    const response = await fetch(path, {
      method,
      headers: {
        'x-app-token': state.token,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      throw new Error(`本地服务返回了非 JSON 响应（HTTP ${response.status}）`);
    }
    if (!response.ok || !payload.ok) {
      const message = payload?.error?.message || `本地服务请求失败（HTTP ${response.status}）`;
      const error = new Error(message);
      error.code = payload?.error?.code;
      throw error;
    }
    return payload.data;
  }

  function setStatusValue(id, text, cls = '') {
    const el = $(id);
    if (!el) return;
    el.textContent = text;
    el.classList.remove('ok', 'warn', 'bad');
    if (cls) el.classList.add(cls);
  }

  function formatTime(iso) {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleTimeString('zh-CN', { hour12: false });
    } catch {
      return '—';
    }
  }

  function renderLogs(logs) {
    const list = $('log-list');
    list.textContent = '';
    if (!Array.isArray(logs) || logs.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'log-empty';
      empty.textContent = '等待事件…';
      list.appendChild(empty);
      return;
    }
    for (const entry of logs.slice().reverse()) {
      const item = document.createElement('div');
      item.className = 'log-item';
      const time = document.createElement('span');
      time.className = 'log-time';
      time.textContent = formatTime(entry.ts);
      const text = document.createElement('span');
      text.className = `log-text ${entry.level || 'info'}`;
      text.textContent = entry.message || '';
      item.append(time, text);
      list.appendChild(item);
    }
  }

  function renderStatus(data) {
    state.status = data;
    $('app-version').textContent = `v${data.app.version}`;

    const webview = data.runtime?.webview2;
    if (webview?.installed) {
      setStatusValue('status-webview', webview.version ? `v${webview.version}` : '已安装', 'ok');
    } else {
      setStatusValue('status-webview', '未安装', 'bad');
    }

    const cdp = data.cdp || {};
    if (cdp.available) {
      setStatusValue('status-cdp', `可用 :${cdp.port}`, 'ok');
    } else {
      setStatusValue('status-cdp', '不可用', 'bad');
    }

    const bossWindowOpen = Boolean(data.boss?.windowOpen);
    setStatusValue('status-boss-window', bossWindowOpen ? '已打开' : '未打开', bossWindowOpen ? 'ok' : 'warn');

    const login = data.boss?.loginState || { state: 'unknown' };
    const loginMeta = STATUS_TEXT[login.state] || STATUS_TEXT.unknown;
    setStatusValue('status-login', loginMeta.text, loginMeta.cls);

    if (data.db?.ready) {
      setStatusValue('status-db', `就绪 · ${data.db.jobsBasic ?? 0} 条`, 'ok');
    } else {
      setStatusValue('status-db', data.db?.error ? '异常' : '未就绪', 'bad');
    }

    $('cdp-port').textContent = `CDP :${cdp.port ?? '—'}`;
    $('db-count').textContent = `职位 ${data.db?.jobsBasic ?? 0} 条 · 详情 ${data.db?.jobsDetail ?? 0} 条`;

    renderLogs(data.logs);
    schedulePoll(data.ui?.pollIntervalMs || 2000);
  }

  function schedulePoll(intervalMs) {
    clearTimeout(state.pollTimer);
    state.pollTimer = setTimeout(async () => {
      if (!document.hidden) {
        try {
          renderStatus(await api('/api/status'));
        } catch (error) {
          if (error.code === 'FORBIDDEN') {
            showToast('本地访问令牌失效，请关闭窗口后重新启动工具', true);
            return;
          }
          setStatusValue('status-cdp', '刷新失败', 'bad');
        }
      }
      schedulePoll(intervalMs);
    }, intervalMs);
  }

  async function refreshStatus({ quiet = false } = {}) {
    try {
      const data = await api('/api/status');
      renderStatus(data);
      if (!quiet) showToast('状态已刷新');
    } catch (error) {
      if (!quiet) showToast(error.message, true);
      setStatusValue('status-cdp', '刷新失败', 'bad');
    }
  }

  function metric(id, value) {
    $(id).textContent = value === undefined || value === null || value === '' ? '—' : String(value);
  }

  function renderSample(sample) {
    const wrap = $('sample-wrap');
    const list = $('sample-list');
    list.textContent = '';
    if (!Array.isArray(sample) || sample.length === 0) {
      wrap.classList.add('hidden');
      return;
    }
    wrap.classList.remove('hidden');
    for (const job of sample) {
      const item = document.createElement('div');
      item.className = 'sample-item';
      const left = document.createElement('div');
      left.className = 'sample-name';
      left.textContent = job.job_name || '(未命名职位)';
      const company = document.createElement('span');
      company.className = 'sample-company';
      company.textContent = job.brand_name ? ` · ${job.brand_name}` : '';
      left.appendChild(company);
      const salary = document.createElement('div');
      salary.className = 'sample-salary';
      salary.textContent = job.salary_desc || '薪资面议';
      item.append(left, salary);
      list.appendChild(item);
    }
  }

  function renderResult(result) {
    $('result-empty').classList.add('hidden');
    $('result-content').classList.remove('hidden');

    const key = result.state || result.kind || 'api_error';
    const meta = RESULT_META[key] || RESULT_META.api_error;
    const badge = $('result-badge');
    badge.textContent = meta.label;
    badge.className = `state-badge ${meta.badge}`;

    $('result-headline').textContent = meta.headline;
    $('result-message').textContent = result.message || '没有更多信息';
    metric('metric-code', result.code);
    metric('metric-count', result.total ?? result.jobCount ?? (Array.isArray(result.sample) ? result.sample.length : '—'));
    metric('metric-latency', result.elapsedMs !== undefined ? `${result.elapsedMs} ms` : '—');
    metric('metric-city', result.city?.name || result.city || '—');

    renderSample(result.sample);
    const hint = $('result-hint');
    hint.textContent = meta.hint || '';
  }

  function setChecking(isChecking) {
    state.checking = isChecking;
    const button = $('check-btn');
    button.disabled = isChecking;
    button.classList.toggle('is-loading', isChecking);
    button.querySelector('.btn-label').textContent = isChecking ? '检测中…' : '测试列表接口';
  }

  async function runCheck(event) {
    event.preventDefault();
    if (state.checking) return;
    const city = $('city').value;
    const keyword = $('keyword').value.trim();
    if (!city) {
      showToast('请选择城市', true);
      return;
    }
    setChecking(true);
    try {
      const result = await api('/api/session/check', {
        method: 'POST',
        body: { city, keyword },
      });
      renderResult(result);
      if (result.state === 'logged_in' || result.state === 'success') {
        showToast(`连接正常，返回 ${result.total ?? 0} 条职位样本`);
      } else {
        showToast(result.message || '检测完成，但登录态未通过', true);
      }
      refreshStatus({ quiet: true });
    } catch (error) {
      showToast(error.message, true);
      renderResult({
        state: 'api_error',
        code: error.code || null,
        message: error.message,
      });
    } finally {
      setChecking(false);
    }
  }

  async function openBoss() {
    try {
      const result = await api('/api/boss/open', { method: 'POST' });
      showToast(result.message || 'BOSS 窗口已打开');
      await refreshStatus({ quiet: true });
    } catch (error) {
      showToast(error.message, true);
    }
  }

  async function openDataDir() {
    try {
      const result = await api('/api/app/open-data-dir', { method: 'POST' });
      showToast(`已打开：${result.path}`);
    } catch (error) {
      showToast(error.message, true);
    }
  }

  async function quit() {
    if (!window.confirm('退出工具？BOSS 登录态会保留在私有 WebView2 目录中。')) return;
    try {
      await api('/api/app/quit', { method: 'POST' });
    } catch {
      // 服务可能先于响应退出，忽略即可
    }
    window.close();
  }

  function bind() {
    $('check-form').addEventListener('submit', runCheck);
    $('open-boss-btn').addEventListener('click', openBoss);
    $('refresh-btn').addEventListener('click', () => refreshStatus());
    $('open-data-btn').addEventListener('click', openDataDir);
    $('quit-btn').addEventListener('click', quit);
    $('log-refresh').addEventListener('click', () => refreshStatus({ quiet: true }));
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refreshStatus({ quiet: true });
    });
  }

  async function boot() {
    bind();
    if (!state.token) {
      showToast('缺少本地访问令牌。请关闭窗口后从应用快捷方式重新打开。', true);
      return;
    }
    await refreshStatus({ quiet: true });
  }

  boot().catch((error) => {
    showToast(error.message || '控制台初始化失败', true);
  });
})();
