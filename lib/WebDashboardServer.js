'use strict';

const http = require('http');

const DEFAULT_WEB_PORT = 8787;

function normalizePort(port) {
  const num = Number(port);
  if (!Number.isInteger(num) || num < 1024 || num > 65535) {
    return DEFAULT_WEB_PORT;
  }
  return num;
}

/**
 * Lightweight built-in HTTP server (zero external dependencies) that serves
 * the interactive Homey Energy Overview dashboard on the local network.
 */
class WebDashboardServer {
  /**
   * @param {object} options
   * @param {() => Promise<object>} options.getSnapshot Async provider returning the live energy snapshot
   * @param {() => string} options.getHtml Provider returning the standalone HTML dashboard
   * @param {object} [options.logger]
   */
  constructor({ getSnapshot, getHtml, logger = console }) {
    if (typeof getSnapshot !== 'function') {
      throw new Error('WebDashboardServer requires getSnapshot');
    }
    if (typeof getHtml !== 'function') {
      throw new Error('WebDashboardServer requires getHtml');
    }
    this._getSnapshot = getSnapshot;
    this._getHtml = getHtml;
    this._logger = logger;

    this._server = null;
    this._enabled = false;
    this._port = DEFAULT_WEB_PORT;
    this._listeningPort = null;
    this._lastError = null;
  }

  getStatus(localAddress = null) {
    const running = Boolean(this._server && this._server.listening);
    const activePort = running ? this._listeningPort : this._port;
    let url = null;
    if (running && localAddress) {
      const host = String(localAddress).split(':')[0];
      if (host) {
        url = `http://${host}:${activePort}`;
      }
    }

    return {
      enabled: this._enabled,
      running,
      port: activePort,
      url,
      lastError: this._lastError,
    };
  }

  async start(port = this._port, host = '0.0.0.0') {
    const targetPort = port === 0 ? 0 : normalizePort(port);
    this._enabled = true;
    this._port = targetPort;
    this._lastError = null;

    if (this._server && this._server.listening) {
      if (this._listeningPort === targetPort && targetPort !== 0) {
        return true;
      }
      await this.stop();
      this._enabled = true;
    }

    const server = http.createServer((req, res) => {
      this._handleRequest(req, res).catch((err) => {
        this._logger.error('[WebDashboard] Request error:', err.message);
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        }
        res.end(JSON.stringify({ error: 'Internal server error' }));
      });
    });

    return new Promise((resolve) => {
      const onError = (err) => {
        this._lastError = err.code === 'EADDRINUSE'
          ? `Port ${targetPort} is already in use`
          : err.message;
        this._logger.error('[WebDashboard] Failed to start server:', this._lastError);
        this._server = null;
        this._listeningPort = null;
        resolve(false);
      };

      server.once('error', onError);
      server.listen(targetPort, host, () => {
        server.removeListener('error', onError);
        server.on('error', (err) => {
          this._lastError = err.message;
          this._logger.error('[WebDashboard] Server error:', err.message);
        });

        this._server = server;
        const addr = server.address();
        this._listeningPort = addr && typeof addr === 'object' ? addr.port : targetPort;
        this._lastError = null;
        this._logger.log(`[WebDashboard] Local web server listening on port ${this._listeningPort}`);
        resolve(true);
      });
    });
  }

  async stop() {
    this._enabled = false;
    const server = this._server;
    this._server = null;
    this._listeningPort = null;

    if (!server) {
      return;
    }

    await new Promise((resolve) => {
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      server.close(() => resolve());
    });
    this._logger.log('[WebDashboard] Local web server stopped');
  }

  async reconfigure({ enabled, port }) {
    const nextPort = normalizePort(port);
    this._port = nextPort;
    if (!enabled) {
      await this.stop();
      return false;
    }
    return this.start(nextPort);
  }

  async _handleRequest(req, res) {
    const method = (req.method || 'GET').toUpperCase();
    const rawUrl = req.url || '/';
    const pathname = rawUrl.split('?')[0];

    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Method not allowed' }));
      return;
    }

    if (pathname === '/health') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(method === 'HEAD' ? '' : JSON.stringify({ ok: true, port: this._listeningPort }));
      return;
    }

    if (pathname === '/api/energy') {
      const force = rawUrl.includes('force=1');
      const snapshot = await this._getSnapshot({ force });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(method === 'HEAD' ? '' : JSON.stringify(snapshot));
      return;
    }

    if (pathname === '/' || pathname === '/index.html') {
      const html = this._getHtml();
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(method === 'HEAD' ? '' : html);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(method === 'HEAD' ? '' : JSON.stringify({ error: 'Not found' }));
  }
}

module.exports = {
  WebDashboardServer,
  DEFAULT_WEB_PORT,
  normalizePort,
};
