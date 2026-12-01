'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const token = params.get('token') || sessionStorage.getItem('boss-helper-token') || '';
  if (token) sessionStorage.setItem('boss-helper-token', token);
  if (location.search) history.replaceState({}, '', location.pathname);

  const ACTIVE_COLLECTION_STATES = new Set(['starting', 'running', 'waiting', 'cancelling']);
  const ACTIVE_DETAIL_STATES = new Set(['starting', 'running', 'waiting', 'cancelling']);
  const FINISHED_DETAIL_STATES = new Set([
    'completed',
    'cancelled',
    'failed',
    'login_required',
    'risk_control',
    'challenge',
    'no_window',
    'page_not_ready',
    'cdp_error',
    'network_error',
    'invalid_response',
    'error',
  ]);
  const FINISHED_COLLECTION_STATES = new Set([
    'completed',
    'cancelled',
    'login_required',
    'risk_control',
    'challenge',
    'city_invalid',
    'no_window',
    'page_not_ready',
    'cdp_error',
    'network_error',
    'invalid_response',
    'api_error',
    'cooldown',
    'error',
  ]);

  const state = {
    token,
    status: null,
    pollTimer: null,
    checking: false,
    tab: 'collect',
    toastTimer: null,
    collection: null,
    lastCollectionSignature: null,
    detail: null,
    lastDetailSignature: null,
    exportDir: '',
    exportResult: null,
    jobs: [],
    jobsMeta: null,
    jobsLoading: false,
    filters: {
      city: '',
      keyword: '',
      company: '',
      salary: '',
      experience: '',
      degree: '',
    },
    page: 1,
    regions: [],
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
    cooldown: { text: '限速暂停', cls: 'warn' },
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

  const DETAIL_META = {
    starting: { label: '启动中', badge: 'state-warn' },
    running: { label: '补全中', badge: 'state-warn' },
    waiting: { label: '等待中', badge: 'state-warn' },
    cancelling: { label: '停止中', badge: 'state-warn' },
    completed: { label: '已完成', badge: 'state-success' },
    cancelled: { label: '已停止', badge: 'state-warn' },
    failed: { label: '已停止', badge: 'state-error' },
    login_required: { label: '需要登录', badge: 'state-warn' },
    risk_control: { label: '触发风控', badge: 'state-error' },
    challenge: { label: '需要验证', badge: 'state-error' },
    no_window: { label: '窗口未打开', badge: 'state-warn' },
    page_not_ready: { label: '页面未就绪', badge: 'state-warn' },
    cdp_error: { label: 'CDP 异常', badge: 'state-error' },
    network_error: { label: '请求失败', badge: 'state-error' },
    invalid_response: { label: '响应异常', badge: 'state-error' },
    cooldown: { label: '限速暂停', badge: 'state-warn' },
    error: { label: '失败', badge: 'state-error' },
  };

  const COLLECTION_META = {
    starting: { label: '启动中', badge: 'state-warn' },
    running: { label: '采集中', badge: 'state-warn' },
    waiting: { label: '等待中', badge: 'state-warn' },
    cancelling: { label: '停止中', badge: 'state-warn' },
    completed: { label: '已完成', badge: 'state-success' },
    cancelled: { label: '已停止', badge: 'state-warn' },
    login_required: { label: '需要登录', badge: 'state-warn' },
    risk_control: { label: '触发风控', badge: 'state-error' },
    challenge: { label: '需要验证', badge: 'state-error' },
    city_invalid: { label: '城市无效', badge: 'state-error' },
    no_window: { label: '窗口未打开', badge: 'state-warn' },
    page_not_ready: { label: '页面未就绪', badge: 'state-warn' },
    cdp_error: { label: 'CDP 异常', badge: 'state-error' },
    network_error: { label: '请求失败', badge: 'state-error' },
    invalid_response: { label: '响应异常', badge: 'state-error' },
    api_error: { label: '接口报错', badge: 'state-error' },
    cooldown: { label: '限速暂停', badge: 'state-warn' },
    error: { label: '采集失败', badge: 'state-error' },
  };

  function showToast(message, isError = false) {
    const toast = $('toast');
    toast.textContent = message;
    toast.classList.toggle('error', isError);
    toast.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => toast.classList.add('hidden'), 4200);
  }

  function confirmDialog({ title = '确认', message = '', okText = '继续', danger = true } = {}) {
    return new Promise((resolve) => {
      const modal = $('confirm-modal');
      $('confirm-title').textContent = title;
      $('confirm-text').textContent = message;
      const okButton = $('confirm-ok');
      okButton.textContent = okText;
      okButton.className = `btn ${danger ? 'btn-danger-ghost' : 'btn-primary'}`;
      const finish = (value) => {
        modal.classList.add('hidden');
        document.removeEventListener('keydown', onKey);
        resolve(value);
      };
      const onKey = (event) => {
        if (event.key === 'Escape') finish(false);
      };
      $('confirm-cancel').onclick = () => finish(false);
      okButton.onclick = () => finish(true);
      modal.onclick = (event) => {
        if (event.target === modal) finish(false);
      };
      document.addEventListener('keydown', onKey);
      modal.classList.remove('hidden');
      okButton.focus();
    });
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

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes)) return '—';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  function formatDate(iso) {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleDateString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
      });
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

  function renderGate(gate) {
    const banner = $('gate-banner');
    if (!banner) return;
    const blocked = Boolean(gate && gate.blocked);
    banner.classList.toggle('hidden', !blocked);
    if (!blocked) return;
    const block = gate.block || {};
    const until = block.until ? new Date(block.until) : null;
    const mins = until ? Math.max(1, Math.ceil((until.getTime() - Date.now()) / 60000)) : null;
    $('gate-title').textContent =
      block.reason === 'risk_control' ? '平台风控：已暂停所有请求' : '请求已暂停';
    $('gate-text').textContent =
      `${block.message || '已进入冷却'}${mins ? `（约 ${mins} 分钟后自动恢复）` : ''}。` +
      '请在 BOSS 窗口重新登录或完成验证，然后点“我已验证，继续”。';
  }

  async function resetGate() {
    try {
      await api('/api/autopilot/resume', { method: 'POST' });
      showToast('已恢复，自动采集会按限速继续');
      await refreshStatus({ quiet: true });
    } catch (error) {
      try {
        await api('/api/gate/reset', { method: 'POST' });
        showToast('已解除冷却');
        await refreshStatus({ quiet: true });
      } catch (inner) {
        showToast(inner.message || '解除冷却失败', true);
      }
    }
  }

  const AUTOPILOT_META = {
    disabled: { label: '未开启', badge: 'state-unknown' },
    idle: { label: '待命', badge: 'state-success' },
    warmup: { label: '预热中', badge: 'state-warn' },
    list: { label: '更新列表', badge: 'state-warn' },
    detail: { label: '补全详情', badge: 'state-warn' },
    waiting: { label: '等待手动任务', badge: 'state-warn' },
    attention: { label: '需要处理', badge: 'state-error' },
  };

  function renderAutopilot(ap, autostart, data) {
    if (!ap) return;
    state.autopilot = ap;
    const toggle = $('autopilot-toggle');
    if (toggle && document.activeElement !== toggle) toggle.checked = Boolean(ap.enabled);
    const interval = $('autopilot-interval');
    if (interval && document.activeElement !== interval) {
      interval.value = String(ap.intervalMinutes || 60);
    }

    const meta = AUTOPILOT_META[ap.enabled ? ap.state : 'disabled'] || AUTOPILOT_META.idle;
    const badge = $('autopilot-badge');
    badge.textContent = meta.label;
    badge.className = `state-badge ${meta.badge}`;

    const parts = [ap.message || ''];
    if (ap.nextRunAt) parts.push(`下次 ${formatTime(ap.nextRunAt)}`);
    if (Number.isFinite(ap.pendingDetails) && ap.pendingDetails > 0) {
      parts.push(`待补详情 ${ap.pendingDetails} 条`);
    }
    $('autopilot-message').textContent = parts.filter(Boolean).join(' · ');

    const autostartBox = $('autostart-toggle');
    if (autostartBox && document.activeElement !== autostartBox) {
      autostartBox.checked = Boolean(autostart?.enabled);
    }

    const wrap = $('autopilot-queries');
    wrap.textContent = '';
    const queries = Array.isArray(ap.queries) ? ap.queries : [];
    if (queries.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'watch-empty';
      empty.textContent = '还没有监控条件：填城市 + 关键词，点“加入自动采集”。';
      wrap.appendChild(empty);
      return;
    }
    for (const q of queries) {
      const chip = document.createElement('span');
      chip.className = 'watch-chip';
      const text = document.createElement('span');
      const scopeLabel = q.scope === 'province' ? `${q.city}（全省）` : q.city;
      const pagesLabel = Number(q.pages) === 0 ? '全部页' : `${q.pages} 页`;
      text.textContent = `${scopeLabel} · ${q.keyword || '不限关键词'} · ${pagesLabel}`;
      const metaText = document.createElement('small');
      if (q.scope === 'province') {
        const province = state.regions.find((r) => r.name === (q.province || q.city));
        const total = province ? province.cityCount : null;
        const done = (q.cursor || 0);
        metaText.textContent = total ? `${done}/${total} 城市` : '全省';
      } else {
        metaText.textContent = q.lastRunAt ? `上次 ${formatTime(q.lastRunAt)}` : '未跑过';
      }
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.dataset.watchId = String(q.id);
      remove.title = '移除此条件';
      remove.textContent = '×';
      chip.append(text, metaText, remove);
      wrap.appendChild(chip);
    }

    const barEl = $('autopilot-bar');
    if (barEl) {
      const fill = barEl.firstElementChild;
      const c = data?.collection;
      const d = data?.detail;
      const cActive = Boolean(c && ACTIVE_COLLECTION_STATES.has(c.state));
      const dActive = Boolean(d && ACTIVE_DETAIL_STATES.has(d.state));
      if (!cActive && !dActive) {
        barEl.classList.add('hidden');
        barEl.classList.remove('indeterminate');
        fill.style.width = '0%';
      } else {
        barEl.classList.remove('hidden');
        if (cActive) {
          if (Number(c.pagesRequested) === 0) {
            barEl.classList.add('indeterminate');
            fill.style.width = '35%';
          } else {
            barEl.classList.remove('indeterminate');
            fill.style.width = `${Math.round((c.pagesDone / c.pagesRequested) * 100)}%`;
          }
        } else {
          barEl.classList.remove('indeterminate');
          fill.style.width = `${d.total ? Math.round((d.processed / d.total) * 100) : 0}%`;
        }
      }
    }
  }

  function renderPace(pace) {
    if (!pace) return;
    const set = (id, value) => {
      const el = $(id);
      if (el && document.activeElement !== el) el.value = value;
    };
    set('pace-batch', pace.detailBatch);
    set('pace-gap-min', pace.gapMinSec);
    set('pace-gap-max', pace.gapMaxSec);
    set('pace-pause', pace.pauseMinutes);
    set('pace-list-gap-min', pace.listGapMinSec);
    set('pace-list-gap-max', pace.listGapMaxSec);
    set('pace-city-pause', pace.cityPauseSec);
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

    renderGate(data.gate || { blocked: false });
    renderAutopilot(data.autopilot, data.autostart, data);
    renderPace(data.pace);

    const c = data.collection || null;
    if (c) {
      const cm = COLLECTION_META[c.state] || COLLECTION_META.error;
      setStatusValue(
        'status-collection',
        cm.label,
        c.state === 'completed' ? 'ok' : ['risk_control', 'error', 'cdp_error'].includes(c.state) ? 'bad' : 'warn',
      );
    } else {
      setStatusValue('status-collection', '空闲', '');
    }

    if (data.db?.ready) {
      setStatusValue('status-db', `就绪 · ${data.db.jobsBasic ?? 0} 条`, 'ok');
    } else {
      setStatusValue('status-db', data.db?.error ? '异常' : '未就绪', 'bad');
    }

    const d = data.detail || null;
    if (d) {
      const dm = DETAIL_META[d.state] || DETAIL_META.error;
      setStatusValue(
        'status-detail',
        dm.label,
        d.state === 'completed'
          ? 'ok'
          : ['risk_control', 'error', 'cdp_error', 'failed'].includes(d.state)
            ? 'bad'
            : 'warn',
      );
    } else {
      setStatusValue('status-detail', '空闲', '');
    }

    $('cdp-port').textContent = `CDP :${cdp.port ?? '—'}`;
    $('db-count').textContent = `职位 ${data.db?.jobsBasic ?? 0} 条 · 详情 ${data.db?.jobsDetail ?? 0} 条`;

    if (data.export && !state.exportResult) {
      state.exportResult = data.export;
      renderExport(data.export);
    }
    renderLogs(data.logs);

    if (c && FINISHED_COLLECTION_STATES.has(c.state) && c.finishedAt) {
      const signature = `${c.id}:${c.state}:${c.finishedAt}`;
      if (state.lastCollectionSignature !== signature) {
        state.lastCollectionSignature = signature;
        if (c.state === 'completed') {
          loadJobs({ quiet: true });
        }
      }
    }

    if (d && FINISHED_DETAIL_STATES.has(d.state) && d.finishedAt) {
      const detailSignature = `${d.id}:${d.state}:${d.finishedAt}`;
      if (state.lastDetailSignature !== detailSignature) {
        state.lastDetailSignature = detailSignature;
        loadJobs({ quiet: true });
      }
    }

    const pollMs =
      (c && ACTIVE_COLLECTION_STATES.has(c.state)) || (d && ACTIVE_DETAIL_STATES.has(d.state))
        ? 1000
        : (data.ui?.pollIntervalMs || 2000);
    schedulePoll(pollMs);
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

  // ---------------------------------------------------------------- diagnose
  async function loadJobs({ quiet = false } = {}) {
    if (state.jobsLoading) return;
    state.jobsLoading = true;
    try {
      const city = $('filter-city').value.trim();
      const params = new URLSearchParams({
        city,
        keyword: state.filters.keyword || '',
        company: state.filters.company || '',
        salary: state.filters.salary || '',
        experience: state.filters.experience || '',
        degree: state.filters.degree || '',
        page: String(state.page),
        pageSize: '50',
      });
      const data = await api(`/api/jobs?${params.toString()}`);
      state.jobs = data.jobs || [];
      state.jobsMeta = data;
      state.page = data.page || 1;
      renderJobs(data);
      if (!quiet) showToast(`已加载 ${data.total} 条职位`);
    } catch (error) {
      if (!quiet) showToast(error.message, true);
      state.jobs = [];
      state.jobsMeta = null;
      renderJobs(null);
    } finally {
      state.jobsLoading = false;
    }
  }

  function makeCell(text, className) {
    const td = document.createElement('td');
    if (className) td.className = className;
    td.textContent = text;
    return td;
  }

  function renderJobs(data) {
    const tbody = $('jobs-tbody');
    tbody.textContent = '';
    const empty = $('jobs-empty');
    const summary = $('jobs-summary');
    summary.textContent = '';

    if (!data) {
      empty.classList.remove('hidden');
      $('page-info').textContent = '第 0 / 0 页';
      $('prev-page').disabled = true;
      $('next-page').disabled = true;
      $('jobs-sub').textContent = '还没有加载职位';
      return;
    }

    $('jobs-sub').textContent = `${data.city || '全部城市'} · 筛选后 ${data.total} 条 / 本地 ${data.summary.all} 条`;
    $('page-info').textContent = `第 ${data.page} / ${data.totalPages} 页 · 共 ${data.total} 条`;
    $('prev-page').disabled = data.page <= 1;
    $('next-page').disabled = data.page >= data.totalPages;

    for (const [label, value] of [
      ['本地职位', data.summary.all],
      ['有招聘者', data.summary.withRecruiter],
      ['已补详情', data.summary.detailFetched],
      ['不可用', data.summary.unavailable],
    ]) {
      const chip = document.createElement('span');
      chip.className = 'summary-chip';
      chip.append(`${label} `);
      const strong = document.createElement('strong');
      strong.textContent = String(value);
      chip.appendChild(strong);
      summary.appendChild(chip);
    }

    if (data.jobs.length === 0) {
      empty.classList.remove('hidden');
      empty.querySelector('p').textContent = data.summary.all === 0
        ? '还没有本地职位。先在 BOSS 窗口扫码登录，然后开始采集。'
        : '没有匹配当前筛选条件的职位，试试放宽条件。';
      tbody.textContent = '';
      return;
    }

    empty.classList.add('hidden');
    for (const job of data.jobs) {
      const tr = document.createElement('tr');
      tr.dataset.jobId = job.job_id;

      const titleCell = document.createElement('td');
      const title = document.createElement('span');
      title.className = 'job-title';
      title.textContent = job.job_name || '(未命名职位)';
      title.title = job.job_name || '';
      const company = document.createElement('span');
      company.className = 'job-company';
      company.textContent = job.company_name || '—';
      const meta = document.createElement('span');
      meta.className = 'job-company job-meta';
      meta.textContent = `${job.city || '—'} · 首次 ${formatDate(job.first_seen_at)}`;
      titleCell.append(title, company, meta);
      tr.appendChild(titleCell);

      const recruiterCell = document.createElement('td');
      const recruiterName = document.createElement('span');
      recruiterName.className = 'job-recruiter';
      recruiterName.textContent = job.boss_name || '—';
      recruiterName.title = job.boss_name || '';
      const recruiterTitle = document.createElement('span');
      recruiterTitle.className = 'job-recruiter-title';
      recruiterTitle.textContent = job.boss_title || '';
      if (job.boss_active) {
        recruiterTitle.textContent = [job.boss_title, job.boss_active].filter(Boolean).join(' · ');
      }
      recruiterCell.append(recruiterName, recruiterTitle);
      tr.appendChild(recruiterCell);

      tr.appendChild(makeCell(job.salary || '面议', 'job-salary'));
      tr.appendChild(
        makeCell(
          `${job.experience || '不限'} · ${job.degree || '不限'} · ${job.city || '—'}`,
          'job-tags',
        ),
      );

      const detailCell = document.createElement('td');
      const pill = document.createElement('span');
      if (job.unavailable) {
        pill.className = 'detail-pill unavailable';
        pill.textContent = '不可用';
      } else if (job.detail_fetched) {
        pill.className = 'detail-pill has-detail';
        pill.textContent = '已补全';
      } else {
        pill.className = 'detail-pill';
        pill.textContent = '未补全';
      }
      detailCell.appendChild(pill);
      if (job.detail_fetched) {
        const view = document.createElement('button');
        view.type = 'button';
        view.className = 'detail-view';
        view.textContent = '查看';
        view.addEventListener('click', () => openJobDetail(job.job_id));
        detailCell.appendChild(document.createTextNode(' '));
        detailCell.appendChild(view);
      }
      tr.appendChild(detailCell);

      tbody.appendChild(tr);
    }
  }

  async function openJobDetail(jobId) {
    try {
      const data = await api(`/api/jobs/${encodeURIComponent(jobId)}`);
      const job = data;
      const detail = data.detail;
      $('modal-title').textContent = job.job_name || '职位详情';
      const meta = [
        job.company_name,
        job.salary,
        `${job.city || '—'} · ${job.experience || '不限'} · ${job.degree || '不限'}`,
        job.boss_name ? `招聘者：${job.boss_name}${job.boss_title ? ` / ${job.boss_title}` : ''}` : '',
        detail?.company_size ? `公司规模：${detail.company_size}` : '',
        detail?.boss_active ? `活跃状态：${detail.boss_active}` : '',
      ].filter(Boolean);
      $('modal-meta').textContent = meta.join(' · ');
      $('modal-desc').textContent = detail?.description || '尚未补全详情。';
      const welfare = $('modal-welfare');
      welfare.textContent = '';
      const items = detail?.welfare?.length ? detail.welfare : ['暂无福利信息'];
      for (const item of items) {
        const chip = document.createElement('span');
        chip.className = 'summary-chip';
        chip.textContent = item;
        welfare.appendChild(chip);
      }
      $('detail-modal').classList.remove('hidden');
    } catch (error) {
      showToast(error.message, true);
    }
  }

  function closeJobDetail() {
    $('detail-modal').classList.add('hidden');
  }

  function applyFilters(event) {
    event.preventDefault();
    state.filters = {
      city: $('filter-city').value.trim(),
      keyword: $('filter-keyword').value.trim(),
      company: $('filter-company').value.trim(),
      salary: $('filter-salary').value,
      experience: $('filter-experience').value,
      degree: $('filter-degree').value,
    };
    state.page = 1;
    loadJobs();
  }

  function resetFilters() {
    $('filter-city').value = '';
    $('filter-keyword').value = '';
    $('filter-company').value = '';
    $('filter-salary').value = '';
    $('filter-experience').value = '';
    $('filter-degree').value = '';
    state.filters = {
      city: '',
      keyword: '',
      company: '',
      salary: '',
      experience: '',
      degree: '',
    };
    state.page = 1;
    loadJobs();
  }

  function changePage(delta) {
    if (!state.jobsMeta) return;
    const next = state.page + delta;
    if (next < 1 || next > state.jobsMeta.totalPages) return;
    state.page = next;
    loadJobs();
  }

  async function chooseExportDir() {
    try {
      const result = await api('/api/export/choose-dir', { method: 'POST' });
      if (result.path) {
        state.exportDir = result.path;
        $('export-dir-note').textContent = `导出目录：${result.path}`;
        showToast('已选择导出目录');
      } else {
        showToast('未选择目录，将使用默认 exports 目录');
      }
    } catch (error) {
      showToast(error.message, true);
    }
  }

  async function runExport() {
    const city = $('export-city').value.trim();
    const button = $('export-btn');
    button.disabled = true;
    button.classList.add('is-loading');
    const original = button.textContent;
    button.textContent = '导出中…';
    try {
      const result = await api('/api/export', {
        method: 'POST',
        body: {
          city,
          mode: $('export-mode').value,
          outputDir: state.exportDir || undefined,
          queryCondition: {
            city,
            keyword: state.filters.keyword || '',
            company: state.filters.company || '',
            salary: state.filters.salary || '',
            experience: state.filters.experience || '',
            degree: state.filters.degree || '',
          },
        },
      });
      state.exportResult = result;
      renderExport(result);
      showToast(
        `已导出 ${result.filteredTotal} 条（${result.city}）到 ${result.files.length} 个文件`,
      );
    } catch (error) {
      showToast(error.message, true);
    } finally {
      button.disabled = false;
      button.classList.remove('is-loading');
      button.textContent = original;
    }
  }

  function renderExport(result) {
    const container = $('export-result');
    container.textContent = '';
    if (!result) return;
    const summary = document.createElement('div');
    summary.className = 'collect-message';
    summary.textContent = `${result.city} · ${result.mode === 'incremental' ? '增量' : '全部'} · ${result.filteredTotal} 条 · ${result.files.length} 个文件 · ${result.outputDir}`;
    container.appendChild(summary);
    for (const file of result.files) {
      const row = document.createElement('div');
      row.className = 'export-file';
      const name = document.createElement('span');
      name.className = 'export-path';
      name.textContent = file.path;
      const size = document.createElement('span');
      size.className = 'export-size';
      size.textContent = `${file.count} 条 · ${formatBytes(file.bytes)}`;
      row.append(name, size);
      container.appendChild(row);
    }
  }

  function pickImportFiles() {
    return new Promise((resolve) => {
      const input = $('import-file-input');
      input.value = '';
      const onChange = () => {
        input.removeEventListener('change', onChange);
        resolve(Array.from(input.files || []));
      };
      input.addEventListener('change', onChange);
      input.click();
    });
  }

  async function importJson() {
    const button = $('import-json-btn');
    button.disabled = true;
    button.classList.add('is-loading');
    try {
      const files = await pickImportFiles();
      if (files.length === 0) {
        showToast('没有选择文件');
        return;
      }
      const payload = [];
      for (const file of files) {
        if (file.size > 200 * 1024 * 1024) {
          throw new Error(`文件超过 200MB：${file.name}`);
        }
        payload.push({ name: file.name, text: await file.text() });
      }
      const stats = await api('/api/import', { method: 'POST', body: { files: payload } });
      renderImportResult(stats);
      showToast(`导入完成：新增 ${stats.inserted}，更新 ${stats.updated}`);
      await refreshStatus({ quiet: true });
      await loadJobs({ quiet: true });
    } catch (error) {
      showToast(error.message || '导入失败', true);
    } finally {
      button.disabled = false;
      button.classList.remove('is-loading');
    }
  }

  function renderImportResult(stats) {
    const box = $('import-result');
    box.textContent = '';
    if (!stats) return;
    const line = document.createElement('div');
    line.textContent =
      `文件 ${stats.files} · 读取 ${stats.total} · 新增 ${stats.inserted} · ` +
      `更新 ${stats.updated} · 详情 ${stats.details} · 跳过 ${stats.skipped}`;
    box.appendChild(line);
    for (const err of stats.errors || []) {
      const item = document.createElement('div');
      item.className = 'import-error';
      item.textContent = `${err.file}：${err.message}`;
      box.appendChild(item);
    }
  }

  async function openExportDir() {
    try {
      const result = await api('/api/export/open', {
        method: 'POST',
        body: { outputDir: state.exportDir || state.exportResult?.outputDir },
      });
      showToast(`已打开：${result.path}`);
    } catch (error) {
      showToast(error.message, true);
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
    const ok = await confirmDialog({
      title: '退出工具',
      message: '退出后会关闭控制台和 BOSS 窗口；登录态保留在私有 WebView2 目录中。',
      okText: '退出',
    });
    if (!ok) return;
    try {
      await api('/api/app/quit', { method: 'POST' });
    } catch {
      // 服务可能先于响应退出，忽略即可
    }
    window.close();
  }

  function bind() {
    $('filter-form').addEventListener('submit', applyFilters);
    $('reset-filter').addEventListener('click', resetFilters);
    $('reload-jobs').addEventListener('click', () => loadJobs());
    $('prev-page').addEventListener('click', () => changePage(-1));
    $('next-page').addEventListener('click', () => changePage(1));
    $('choose-export-dir').addEventListener('click', chooseExportDir);
    $('export-btn').addEventListener('click', runExport);
    $('import-json-btn').addEventListener('click', importJson);
    $('open-export-dir').addEventListener('click', openExportDir);
    $('detail-close').addEventListener('click', closeJobDetail);
    $('detail-modal').addEventListener('click', (event) => {
      if (event.target === $('detail-modal')) closeJobDetail();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closeJobDetail();
    });
    $('open-boss-btn').addEventListener('click', openBoss);
    $('gate-open-boss').addEventListener('click', openBoss);
    $('gate-reset').addEventListener('click', resetGate);
    $('autopilot-scope').addEventListener('change', syncScopeFields);
    $('basic-only-btn').addEventListener('click', async () => {
      try {
        const data = await api('/api/autopilot/basic', { method: 'POST', body: {} });
        $('maintenance-msg').textContent = `仅基础信息模式已启动（${data.queries?.length || 0} 个条件）`;
        showToast('已启动：只采基础信息，不补详情');
        await refreshStatus({ quiet: true });
      } catch (error) {
        showToast(error.message || '启动失败', true);
      }
    });
    $('optimize-db-btn').addEventListener('click', async () => {
      const button = $('optimize-db-btn');
      button.disabled = true;
      try {
        const result = await api('/api/db/optimize', { method: 'POST', body: {} });
        const removed = (result.removed?.details || 0) + (result.removed?.recruiters || 0);
        $('maintenance-msg').textContent =
          `优化完成：职位 ${result.after.jobsBasic} / 详情 ${result.after.jobsDetail}` +
          `，清理 ${removed} 条，回收 ${formatBytes(result.reclaimedBytes)}`;
        showToast('数据库优化完成');
        await refreshStatus({ quiet: true });
        await loadJobs({ quiet: true });
      } catch (error) {
        showToast(error.message || '优化失败', true);
      } finally {
        button.disabled = false;
      }
    });
    $('pace-save').addEventListener('click', async () => {
      try {
        await api('/api/pace', {
          method: 'POST',
          body: {
            detailBatch: Number($('pace-batch').value),
            gapMinSec: Number($('pace-gap-min').value),
            gapMaxSec: Number($('pace-gap-max').value),
            pauseMinutes: Number($('pace-pause').value),
            listGapMinSec: Number($('pace-list-gap-min').value),
            listGapMaxSec: Number($('pace-list-gap-max').value),
            cityPauseSec: Number($('pace-city-pause').value),
          },
        });
        showToast('采集节奏已保存并生效');
        await refreshStatus({ quiet: true });
      } catch (error) {
        showToast(error.message || '保存失败', true);
      }
    });
    $('pace-reset').addEventListener('click', async () => {
      try {
        await api('/api/pace', {
          method: 'POST',
          body: {
            detailBatch: 5,
            gapMinSec: 5,
            gapMaxSec: 9,
            pauseMinutes: 5,
            listGapMinSec: 3,
            listGapMaxSec: 6,
            cityPauseSec: 20,
          },
        });
        showToast('已恢复默认节奏');
        await refreshStatus({ quiet: true });
      } catch (error) {
        showToast(error.message || '恢复失败', true);
      }
    });
    $('autopilot-toggle').addEventListener('change', async (event) => {
      try {
        await api('/api/autopilot/enable', { method: 'POST', body: { enabled: event.target.checked } });
        showToast(event.target.checked ? '已开启自动采集' : '已暂停自动采集');
        await refreshStatus({ quiet: true });
      } catch (error) {
        showToast(error.message || '切换失败', true);
        event.target.checked = !event.target.checked;
      }
    });
    $('autopilot-interval').addEventListener('change', async (event) => {
      try {
        await api('/api/autopilot/interval', { method: 'POST', body: { minutes: Number(event.target.value) } });
        showToast('巡检间隔已更新');
        await refreshStatus({ quiet: true });
      } catch (error) {
        showToast(error.message || '更新失败', true);
      }
    });
    $('autopilot-run').addEventListener('click', async () => {
      try {
        await api('/api/autopilot/run', { method: 'POST', body: {} });
        showToast('已安排立即巡检');
        await refreshStatus({ quiet: true });
      } catch (error) {
        showToast(error.message || '触发失败', true);
      }
    });
    $('autopilot-add-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const scope = $('autopilot-scope').value;
      const area = scope === 'province'
        ? $('autopilot-province').value
        : $('autopilot-city').value.trim();
      if (!area) {
        showToast(scope === 'province' ? '请选择省份' : '请填写城市', true);
        return;
      }
      try {
        await api('/api/autopilot/queries', {
          method: 'POST',
          body: {
            scope,
            city: area,
            province: scope === 'province' ? area : undefined,
            keyword: $('autopilot-keyword').value.trim(),
            pages: Number($('autopilot-pages').value),
          },
        });
        $('autopilot-keyword').value = '';
        showToast('已加入自动采集');
        await refreshStatus({ quiet: true });
      } catch (error) {
        showToast(error.message || '添加失败', true);
      }
    });
    $('autopilot-queries').addEventListener('click', async (event) => {
      const button = event.target.closest('button[data-watch-id]');
      if (!button) return;
      try {
        await api('/api/autopilot/queries/remove', {
          method: 'POST',
          body: { id: Number(button.dataset.watchId) },
        });
        showToast('已移除');
        await refreshStatus({ quiet: true });
      } catch (error) {
        showToast(error.message || '移除失败', true);
      }
    });
    $('autostart-toggle').addEventListener('change', async (event) => {
      try {
        const data = await api('/api/autostart', {
          method: 'POST',
          body: { enabled: event.target.checked },
        });
        if (data.error) {
          showToast(`写入开机自启失败：${data.error}`, true);
          event.target.checked = !event.target.checked;
          return;
        }
        showToast(data.enabled ? '已设置开机自动启动' : '已取消开机自动启动');
        await refreshStatus({ quiet: true });
      } catch (error) {
        showToast(error.message || '设置失败', true);
        event.target.checked = !event.target.checked;
      }
    });
    $('refresh-btn').addEventListener('click', () => refreshStatus());
    $('open-data-btn').addEventListener('click', openDataDir);
    $('quit-btn').addEventListener('click', quit);
    $('reset-device-btn').addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: '清理设备指纹',
        message:
          '会关闭 BOSS 窗口并退出登录，删除 WebView2 私有配置、缓存、localStorage/IndexedDB，然后自动重启。\n\n' +
          '职位数据库不受影响；网络/IP 不会改变。',
        okText: '清理并重启',
      });
      if (!ok) return;
      const button = $('reset-device-btn');
      button.disabled = true;
      try {
        await api('/api/device/reset', { method: 'POST', body: {} });
        showToast('正在清理设备指纹并重启，稍等…');
      } catch (error) {
        button.disabled = false;
        showToast(error.message || '清理失败', true);
      }
    });
    $('log-refresh').addEventListener('click', () => refreshStatus({ quiet: true }));
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refreshStatus({ quiet: true });
    });
  }

  async function loadRegions() {
    try {
      state.regions = await api('/api/regions');
      const select = $('autopilot-province');
      select.textContent = '';
      for (const province of state.regions) {
        const option = document.createElement('option');
        option.value = province.name;
        option.textContent = `${province.name}（${province.cityCount} 市）`;
        select.appendChild(option);
      }
    } catch (error) {
      showToast(error.message || '加载省份失败', true);
    }
  }

  function syncScopeFields() {
    const isProvince = $('autopilot-scope').value === 'province';
    $('autopilot-province-field').classList.toggle('hidden', !isProvince);
    $('autopilot-city-field').classList.toggle('hidden', isProvince);
  }

  async function boot() {
    bind();
    if (!state.token) {
      showToast('缺少本地访问令牌。请关闭窗口后从应用快捷方式重新打开。', true);
      return;
    }
    await loadRegions();
    syncScopeFields();
    await refreshStatus({ quiet: true });
    await loadJobs({ quiet: true });
  }

  boot().catch((error) => {
    showToast(error.message || '控制台初始化失败', true);
  });
})();
