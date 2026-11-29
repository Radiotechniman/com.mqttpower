'use strict';

const EventEmitter = require('events');

const MQTT_CLIENT_APP_ID = 'nl.scanno.mqtt';
const DEFAULT_STARTUP_DELAY_MS = 10000;
const DEFAULT_RETRY_DELAY_MS = 5000;
const DEFAULT_POLL_INTERVAL_MS = 30000;

/**
 * Bridges Homey SDK v3 to the official MQTT Client app (`nl.scanno.mqtt`)
 * using the same Homey App API / realtime pattern as RonnyWinkler/homey.mqtthub.
 *
 * Handles:
 * - Waiting/reconnecting when `nl.scanno.mqtt` is not yet installed or restarts
 * - Automatic re-subscription to topics (triggering retained message delivery)
 * - Retry with timer cleanup on failed subscribe requests
 */
class MqttClientBridge extends EventEmitter {
  /**
   * @param {object} homey Homey instance (`this.homey`)
   * @param {object} [options]
   * @param {string} [options.reference] Unique subscriber reference (avoid underscores)
   * @param {number} [options.startupDelayMs] Delay after `install` event before subscribing
   * @param {number} [options.retryDelayMs] Retry delay when a subscribe call fails
   * @param {number} [options.pollIntervalMs] Fallback polling interval if MQTT Client is not installed yet
   * @param {object} [options.clientApp] Optional injected ApiApp (for tests)
   * @param {object} [options.logger] Optional logger (`log`, `error`)
   */
  constructor(homey, options = {}) {
    super();

    this.homey = homey;
    this.reference = options.reference || 'com.mqttpower.rtm';
    this.startupDelayMs = options.startupDelayMs !== undefined ? options.startupDelayMs : DEFAULT_STARTUP_DELAY_MS;
    this.retryDelayMs = options.retryDelayMs !== undefined ? options.retryDelayMs : DEFAULT_RETRY_DELAY_MS;
    this.pollIntervalMs = options.pollIntervalMs !== undefined ? options.pollIntervalMs : DEFAULT_POLL_INTERVAL_MS;
    this.logger = options.logger || {
      log: (...args) => (homey && typeof homey.log === 'function' ? homey.log(...args) : undefined),
      error: (...args) => (homey && typeof homey.error === 'function' ? homey.error(...args) : undefined),
    };

    this.clientApp = options.clientApp || homey.api.getApiApp(MQTT_CLIENT_APP_ID);

    this.topics = new Set();
    this._connected = false;
    this._installed = false;
    this._registered = false;
    this._failedSubscriptions = false;
    this._lastError = null;
    this._readyTimeout = null;
    this._pollInterval = null;
    this._retryTimers = new Map();

    this._boundOnInstalled = () => this._onClientAppInstalled(this.startupDelayMs);
    this._boundOnUninstalled = () => this._onClientAppUninstalled();
    this._boundOnRealtime = (topic, message) => this._handleMessage(topic, message);
  }

  isRegistered() {
    return this._registered;
  }

  async isInstalled() {
    if (!this.clientApp || typeof this.clientApp.getInstalled !== 'function') {
      return false;
    }
    try {
      const installed = Boolean(await this.clientApp.getInstalled());
      this._installed = installed;
      return installed;
    } catch (err) {
      this._lastError = err.message;
      return false;
    }
  }

  getStatus() {
    return {
      clientAppId: MQTT_CLIENT_APP_ID,
      connected: this._connected,
      installed: this._installed,
      registered: this._registered,
      failedSubscriptions: this._failedSubscriptions,
      subscribedTopics: Array.from(this.topics),
      lastError: this._lastError,
    };
  }

  async connect() {
    if (this._connected) {
      return;
    }
    this._connected = true;
    this._lastError = null;

    try {
      // Do NOT call clientApp.register() repeatedly as it can unsubscribe prior listeners
      this.clientApp
        .on('install', this._boundOnInstalled)
        .on('uninstall', this._boundOnUninstalled)
        .on('realtime', this._boundOnRealtime);

      const installed = await this.isInstalled();
      if (installed) {
        this._onClientAppInstalled(0);
      } else {
        this.logger.log(`[MQTT] ${MQTT_CLIENT_APP_ID} is not installed/ready yet; waiting for install event...`);
        this._startInstallPoll();
        this._emitStatus();
      }
    } catch (err) {
      this._lastError = err.message;
      this.logger.error('[MQTT] Failed to connect to nl.scanno.mqtt:', err);
      this._emitStatus();
    }
  }

  async disconnect() {
    if (!this._connected) {
      return;
    }
    this._connected = false;
    this._clearAllTimers();

    try {
      if (this.clientApp) {
        if (typeof this.clientApp.removeListener === 'function') {
          this.clientApp.removeListener('realtime', this._boundOnRealtime);
          this.clientApp.removeListener('install', this._boundOnInstalled);
          this.clientApp.removeListener('uninstall', this._boundOnUninstalled);
        }
        if (typeof this.clientApp.unregister === 'function') {
          await this.clientApp.unregister();
        }
      }
    } catch (err) {
      this.logger.error('[MQTT] Failed to cleanly disconnect from nl.scanno.mqtt:', err);
    } finally {
      this._onClientAppUninstalled();
    }
  }

  async subscribe(topic, force = false) {
    if (!topic || typeof topic !== 'string') {
      this.logger.error('[MQTT] Cannot subscribe: no valid topic provided');
      return false;
    }

    const alreadyTracked = this.topics.has(topic);
    this.topics.add(topic);

    if (!this._registered) {
      this.logger.log(`[MQTT] Queued subscription "${topic}" (waiting for ${MQTT_CLIENT_APP_ID} to become ready)`);
      this._emitStatus();
      return false;
    }

    if (!force && alreadyTracked && !this._failedSubscriptions) {
      return true;
    }

    try {
      this.logger.log(`[MQTT] Subscribing to topic: ${topic}`);
      await this._postToClient('subscribe', {
        topic,
        reference: this.reference,
      });
      this._clearRetryTimer(topic);
      this._lastError = null;
      this.logger.log(`[MQTT] Successfully subscribed to topic: ${topic}`);
      this._emitStatus();
      return true;
    } catch (err) {
      this._lastError = err.message;
      this._failedSubscriptions = true;
      this.logger.error(`[MQTT] Failed to subscribe to "${topic}":`, err.message);

      if (!force && this._connected) {
        this._scheduleSubscribeRetry(topic);
      }
      this._emitStatus();
      return false;
    }
  }

  async unsubscribe(topic) {
    if (!topic || typeof topic !== 'string') {
      return false;
    }

    this.topics.delete(topic);
    this._clearRetryTimer(topic);

    if (!this._registered) {
      this._emitStatus();
      return true;
    }

    try {
      await this._postToClient('unsubscribe', {
        topic,
        reference: this.reference,
      });
      this.logger.log(`[MQTT] Unsubscribed from topic: ${topic}`);
      this._emitStatus();
      return true;
    } catch (err) {
      this._lastError = err.message;
      this.logger.error(`[MQTT] Failed to unsubscribe from "${topic}":`, err.message);
      this._emitStatus();
      return false;
    }
  }

  async setSubscriptionTopic(newTopic) {
    const existing = Array.from(this.topics);
    for (const oldTopic of existing) {
      if (oldTopic !== newTopic) {
        await this.unsubscribe(oldTopic);
      }
    }
    return this.subscribe(newTopic, true);
  }

  async resubscribeAll() {
    this._failedSubscriptions = false;
    if (this.topics.size === 0) {
      return;
    }

    if (!this._registered) {
      const installed = await this.isInstalled();
      if (installed) {
        await this._onReady();
      }
      return;
    }

    for (const topic of this.topics.values()) {
      await this.subscribe(topic, true);
    }
  }

  async retryFailedSubscriptions() {
    if (!this._failedSubscriptions) {
      return;
    }
    await this._registerTopics();
  }

  async _postToClient(endpoint, payload) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err, result) => {
        if (settled) return;
        settled = true;
        if (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        } else {
          resolve(result);
        }
      };

      try {
        const maybePromise = this.clientApp.post(endpoint, payload, (err, result) => {
          done(err, result);
        });

        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(
            (result) => done(null, result),
            (err) => done(err),
          );
        }
      } catch (err) {
        done(err);
      }
    });
  }

  _onClientAppInstalled(delayMs) {
    this._installed = true;
    this._stopInstallPoll();

    if (this._readyTimeout) {
      clearTimeout(this._readyTimeout);
      this._readyTimeout = null;
    }

    const waitMs = delayMs !== undefined ? delayMs : this.startupDelayMs;
    if (waitMs > 0) {
      this.logger.log(`[MQTT] ${MQTT_CLIENT_APP_ID} installed/restarted; waiting ${waitMs / 1000}s before subscribing...`);
      this._readyTimeout = setTimeout(() => {
        this._readyTimeout = null;
        this._onReady().catch((err) => this.logger.error('[MQTT] Ready handler failed:', err));
      }, waitMs);
      if (typeof this._readyTimeout.unref === 'function') {
        this._readyTimeout.unref();
      }
    } else {
      this._onReady().catch((err) => this.logger.error('[MQTT] Ready handler failed:', err));
    }
  }

  async _onReady() {
    if (!this._connected) {
      return;
    }
    this._registered = true;
    this._lastError = null;
    this.logger.log(`[MQTT] Connected to ${MQTT_CLIENT_APP_ID}`);

    await this._registerTopics();
    this._emitStatus();
    this.emit('registered');
  }

  async _registerTopics() {
    this._failedSubscriptions = false;
    for (const topic of this.topics.values()) {
      await this.subscribe(topic, true);
    }
  }

  _onClientAppUninstalled() {
    this._registered = false;
    this._installed = false;

    if (this._readyTimeout) {
      clearTimeout(this._readyTimeout);
      this._readyTimeout = null;
    }
    this._clearRetryTimers();

    if (this._connected) {
      this._startInstallPoll();
    }

    this._emitStatus();
    this.emit('unregistered');
  }

  _handleMessage(topic, message) {
    if (!this._registered) {
      return;
    }
    this.emit('message', topic, message);
  }

  _scheduleSubscribeRetry(topic) {
    if (this.retryDelayMs <= 0) {
      return;
    }
    this._clearRetryTimer(topic);

    const timer = setTimeout(() => {
      this._retryTimers.delete(topic);
      if (this._connected && this._registered && this.topics.has(topic)) {
        this.logger.log(`[MQTT] Retrying subscription to "${topic}"...`);
        this.subscribe(topic, true).catch((err) => this.logger.error('[MQTT] Retry error:', err));
      }
    }, this.retryDelayMs);

    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    this._retryTimers.set(topic, timer);
  }

  _clearRetryTimer(topic) {
    const existing = this._retryTimers.get(topic);
    if (existing) {
      clearTimeout(existing);
      this._retryTimers.delete(topic);
    }
  }

  _clearRetryTimers() {
    for (const timer of this._retryTimers.values()) {
      clearTimeout(timer);
    }
    this._retryTimers.clear();
  }

  _startInstallPoll() {
    if (this._pollInterval || this.pollIntervalMs <= 0) {
      return;
    }
    this._pollInterval = setInterval(async () => {
      if (!this._connected || this._registered) {
        this._stopInstallPoll();
        return;
      }
      const installed = await this.isInstalled();
      if (installed) {
        this._onClientAppInstalled(0);
      }
    }, this.pollIntervalMs);

    if (typeof this._pollInterval.unref === 'function') {
      this._pollInterval.unref();
    }
  }

  _stopInstallPoll() {
    if (this._pollInterval) {
      clearInterval(this._pollInterval);
      this._pollInterval = null;
    }
  }

  _clearAllTimers() {
    if (this._readyTimeout) {
      clearTimeout(this._readyTimeout);
      this._readyTimeout = null;
    }
    this._stopInstallPoll();
    this._clearRetryTimers();
  }

  _emitStatus() {
    this.emit('status', this.getStatus());
  }
}

module.exports = {
  MqttClientBridge,
  MQTT_CLIENT_APP_ID,
  DEFAULT_STARTUP_DELAY_MS,
  DEFAULT_RETRY_DELAY_MS,
  DEFAULT_POLL_INTERVAL_MS,
};
