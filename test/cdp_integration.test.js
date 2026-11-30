'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { CdpBridge } = require('../src/cdp_bridge');
const { findFreePort } = require('../src/net');

const enabled = process.env.BOSS_HELPER_INTEGRATION === '1';

test(
  'CDP 集成：WebView2 窗口、CDP 端口、页面上下文 fetch',
  { skip: !enabled, timeout: 90000 },
  async () => {
    const port = await findFreePort({ preferred: 9341, range: [9341, 9355] });
    process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = `--remote-debugging-port=${port}`;
    fs.mkdirSync(path.join(process.cwd(), '.runtime'), { recursive: true });
    const tempProfile = fs.mkdtempSync(path.join(process.cwd(), '.runtime', 'cdp-'));
    const { WebView } = require('webview-node');
    const { getSharedIpc } = require('webview-node/src/ipc');
    const logger = { info: () => {}, warn: () => {}, error: () => {} };
    const cdp = new CdpBridge({
      port,
      origin: 'https://www.zhipin.com',
      connectTimeoutMs: 20000,
      requestTimeoutMs: 20000,
      logger,
    });

    const win = new WebView({
      title: 'CDP integration',
      width: 900,
      height: 640,
      url: 'https://www.zhipin.com/web/user/?ka=header-login',
      userDataFolder: tempProfile,
      windowsHide: true,
    });

    try {
      win.show();
      const version = await cdp.waitForEndpoint({ timeoutMs: 20000 });
      assert.match(version.Browser, /Edg\//);

      const targets = await cdp.listTargets();
      const target = targets.find((item) => cdp.isBossTarget(item));
      assert.ok(target, '应找到 zhipin.com 页面 target');

      await cdp.ensureConnection(target);
      await cdp.waitForOrigin({ timeoutMs: 20000 });
      const response = await cdp.fetchWapi(
        '/wapi/zpgeek/search/joblist.json?scene=1&query=Python&city=101020100&page=1&pageSize=30',
      );
      assert.equal(response.httpStatus, 200);
      const payload = JSON.parse(response.text);
      // 未登录新 profile 通常 37；连续请求/出口 IP 可能触发 35。两者都证明“HTTP 200 + JSON + 风控可识别”。
      assert.ok(
        [0, 35, 37].includes(Number(payload.code)),
        `未登录环境应返回 0 / 35 / 37，实际 ${payload.code}`,
      );
    } finally {
      try { await cdp.close(); } catch { /* ignore */ }
      try { win.close({ force: true }); } catch { /* ignore */ }
      try { getSharedIpc().destroy(); } catch { /* ignore */ }
      try { fs.rmSync(tempProfile, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  },
);
