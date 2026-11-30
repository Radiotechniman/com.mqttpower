'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

const { WebDashboardServer } = require('../lib/WebDashboardServer');

function httpRequest(port, path, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path, method }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('WebDashboardServer serves HTML dashboard, JSON energy API, health endpoint, and 404/405', async () => {
  const fakeSnapshot = {
    rootZoneId: 'home',
    summary: { totalWatts: 420, measuredWatts: 300, otherWatts: 120 },
    zonesById: {},
  };

  const server = new WebDashboardServer({
    getSnapshot: async () => fakeSnapshot,
    getHtml: () => '<!doctype html><html><body>Energy Dashboard</body></html>',
    logger: { log() {}, error() {} },
  });

  const started = await server.start(0, '127.0.0.1');
  assert.equal(started, true);

  const status = server.getStatus('192.168.1.50:80');
  assert.equal(status.running, true);
  assert.ok(status.port > 0);
  assert.equal(status.url, `http://192.168.1.50:${status.port}`);

  try {
    const htmlRes = await httpRequest(status.port, '/');
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers['content-type'], /text\/html/);
    assert.match(htmlRes.body, /Energy Dashboard/);

    const apiRes = await httpRequest(status.port, '/api/energy');
    assert.equal(apiRes.status, 200);
    assert.match(apiRes.headers['content-type'], /application\/json/);
    assert.deepEqual(JSON.parse(apiRes.body), fakeSnapshot);

    const healthRes = await httpRequest(status.port, '/health');
    assert.equal(healthRes.status, 200);
    assert.equal(JSON.parse(healthRes.body).ok, true);

    const notFound = await httpRequest(status.port, '/unknown');
    assert.equal(notFound.status, 404);

    const methodNotAllowed = await httpRequest(status.port, '/api/energy', 'POST');
    assert.equal(methodNotAllowed.status, 405);
  } finally {
    await server.stop();
  }

  assert.equal(server.getStatus().running, false);
});

test('WebDashboardServer handles port conflict (EADDRINUSE) gracefully without throwing', async () => {
  const logger = { log() {}, error() {} };
  const s1 = new WebDashboardServer({
    getSnapshot: async () => ({}),
    getHtml: () => 'ok',
    logger,
  });
  const s2 = new WebDashboardServer({
    getSnapshot: async () => ({}),
    getHtml: () => 'ok',
    logger,
  });

  await s1.start(0, '127.0.0.1');
  const busyPort = s1.getStatus().port;

  try {
    const started2 = await s2.start(busyPort, '127.0.0.1');
    assert.equal(started2, false);
    assert.equal(s2.getStatus().running, false);
    assert.match(s2.getStatus().lastError, /already in use/i);
  } finally {
    await s1.stop();
    await s2.stop();
  }
});
