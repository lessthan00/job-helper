'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { AppError } = require('./errors');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY',
};

const STATIC_FILES = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/app.js', 'app.js'],
  ['/style.css', 'style.css'],
]);

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendText(res, statusCode, text, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(statusCode, {
    ...SECURITY_HEADERS,
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(text),
  });
  res.end(text);
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new AppError('BODY_TOO_LARGE', '请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not an object');
    }
    return parsed;
  } catch {
    throw new AppError('BODY_INVALID', '请求体必须是 JSON 对象');
  }
}

function createUiServer({ uiDir, token, handlers, logger }) {
  if (!token || token.length < 16) {
    throw new AppError('UI_TOKEN_INVALID', 'UI 访问令牌无效');
  }

  const server = http.createServer(async (req, res) => {
    const requestUrl = new URL(req.url, 'http://127.0.0.1');
    const pathname = requestUrl.pathname;

    // 静态资源：只允许白名单文件，避免路径穿越。
    if (req.method === 'GET' && STATIC_FILES.has(pathname)) {
      const fileName = STATIC_FILES.get(pathname);
      const filePath = path.join(uiDir, fileName);
      try {
        const content = fs.readFileSync(filePath);
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'Content-Type': MIME[path.extname(fileName)] || 'application/octet-stream',
          'Content-Length': content.length,
          ...(fileName === 'index.html'
            ? {
                'Content-Security-Policy':
                  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
              }
            : {}),
        });
        res.end(content);
      } catch (error) {
        logger.error('读取静态资源失败', { fileName, error });
        sendText(res, 500, 'UI 资源缺失，请重新安装或运行 npm start');
      }
      return;
    }

    if (pathname === '/favicon.ico') {
      res.writeHead(204, SECURITY_HEADERS);
      res.end();
      return;
    }

    if (!pathname.startsWith('/api/')) {
      sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '接口不存在' } });
      return;
    }

    const suppliedToken = req.headers['x-app-token'];
    if (suppliedToken !== token) {
      sendJson(res, 403, {
        ok: false,
        error: { code: 'FORBIDDEN', message: '无效的本地访问令牌，请从应用窗口重新打开控制台' },
      });
      return;
    }

    try {
      if (req.method === 'GET' && pathname === '/api/status') {
        const data = await handlers.status();
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/ping') {
        sendJson(res, 200, { ok: true, data: { pong: true, at: new Date().toISOString() } });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/boss/open') {
        const data = await handlers.openBossWindow();
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/session/check') {
        const body = await readJson(req);
        const data = await handlers.checkSession(body);
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/gate/reset') {
        const data = await handlers.resetGate();
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/autopilot/enable') {
        const body = await readJson(req);
        const data = await handlers.autopilotEnable(body);
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/autopilot/interval') {
        const body = await readJson(req);
        const data = await handlers.autopilotInterval(body);
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/autopilot/queries') {
        const body = await readJson(req);
        const data = await handlers.autopilotAddQuery(body);
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/autopilot/queries/remove') {
        const body = await readJson(req);
        const data = await handlers.autopilotRemoveQuery(body);
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/autopilot/run') {
        const data = await handlers.autopilotRunNow();
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/autopilot/resume') {
        const data = await handlers.autopilotResume();
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/regions') {
        const data = await handlers.regions();
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/autostart') {
        const data = await handlers.autostartGet();
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/autostart') {
        const body = await readJson(req);
        const data = await handlers.autostartSet(body);
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/collect/start') {
        const body = await readJson(req);
        const data = await handlers.startCollection(body);
        sendJson(res, 202, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/collect/cancel') {
        const data = await handlers.cancelCollection();
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/detail/start') {
        const body = await readJson(req);
        const data = await handlers.startDetail(body);
        sendJson(res, 202, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/detail/cancel') {
        const data = await handlers.cancelDetail();
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/api/jobs/')) {
        const jobId = decodeURIComponent(pathname.slice('/api/jobs/'.length));
        const data = await handlers.getJobDetail(jobId);
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/jobs') {
        const data = await handlers.getJobs({
          city: requestUrl.searchParams.get('city') || '',
          keyword: requestUrl.searchParams.get('keyword') || '',
          company: requestUrl.searchParams.get('company') || '',
          salary: requestUrl.searchParams.get('salary') || '',
          experience: requestUrl.searchParams.get('experience') || '',
          degree: requestUrl.searchParams.get('degree') || '',
          page: requestUrl.searchParams.get('page') || 1,
          pageSize: requestUrl.searchParams.get('pageSize') || 50,
        });
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/export/choose-dir') {
        const data = await handlers.chooseExportDir();
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/import/choose') {
        const data = await handlers.chooseImportFiles();
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/import') {
        const body = await readJson(req);
        const data = await handlers.importJobs(body);
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/export') {
        const body = await readJson(req);
        const data = await handlers.exportJobs(body);
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/export/open') {
        const body = await readJson(req);
        const data = await handlers.openExportDir(body);
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/app/open-data-dir') {
        const data = await handlers.openDataDir();
        sendJson(res, 200, { ok: true, data });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/app/quit') {
        sendJson(res, 200, { ok: true, data: { quitting: true } });
        setImmediate(() => handlers.quit());
        return;
      }

      sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '接口不存在' } });
    } catch (error) {
      const clientErrors = new Set([
        'BODY_INVALID',
        'CITY_REQUIRED',
        'CITY_NOT_FOUND',
        'PAGE_INVALID',
        'PAGE_SIZE_INVALID',
        'DETAIL_EMPTY',
        'DETAIL_LIMIT',
        'JOB_NOT_FOUND',
        'EXPORT_DIR_REQUIRED',
        'EXPORT_MODE_INVALID',
        'EXPORT_LIMIT_INVALID',
        'EXPORT_JOB_TOO_LARGE',
      ]);
      const conflictErrors = new Set([
        'COLLECT_RUNNING',
        'NO_ACTIVE_COLLECTION',
        'DETAIL_RUNNING',
        'NO_ACTIVE_DETAIL',
        'BOSS_WINDOW_REQUIRED',
        'WINDOW_NOT_READY',
      ]);
      const statusCode = error instanceof AppError
        ? clientErrors.has(error.code)
          ? 400
          : conflictErrors.has(error.code)
            ? 409
            : 500
        : 500;
      logger.warn('UI API 调用失败', { pathname, error });
      sendJson(res, statusCode, {
        ok: false,
        error: {
          code: error.code || 'INTERNAL_ERROR',
          message: error.message || '内部错误',
        },
      });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : null;
      if (!port) {
        reject(new AppError('UI_SERVER_FAILED', '无法启动本地 UI 服务'));
        return;
      }
      const url = `http://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`;
      logger.info('本地控制台已启动', { port, url: `http://127.0.0.1:${port}/` });
      resolve({
        server,
        port,
        url,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

module.exports = { createUiServer };
