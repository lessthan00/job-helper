'use strict';

const net = require('node:net');

function isPortFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen({ port, host, exclusive: true }, () => {
      server.close(() => resolve(true));
    });
  });
}

async function findFreePort({ preferred, range, host = '127.0.0.1' }) {
  const [min, max] = range;
  const candidates = [];
  if (Number.isInteger(preferred)) candidates.push(preferred);
  for (let port = min; port <= max; port += 1) {
    if (port !== preferred) candidates.push(port);
  }
  for (const port of candidates) {
    if (await isPortFree(port, host)) return port;
  }
  // 区间全被占用时交给系统分配，避免直接失败。
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen({ port: 0, host, exclusive: true }, () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : null;
      server.close(() => (port ? resolve(port) : reject(new Error('无法分配本地端口'))));
    });
  });
}

function localUrl(port, pathname = '/') {
  return `http://127.0.0.1:${port}${pathname}`;
}

module.exports = { isPortFree, findFreePort, localUrl };
