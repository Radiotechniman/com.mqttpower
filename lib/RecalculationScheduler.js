'use strict';

/**
 * Coalesces rapid bursts of MQTT updates (e.g. Home Assistant publishing a parent
 * power strip 50ms before its child plugs) into a single recalculation flush.
 *
 * This prevents temporary upward spikes on a parent device's `meter_power`, which
 * Homey Energy would otherwise count as phantom consumption while ignoring the
 * subsequent downward correction.
 */
class RecalculationScheduler {
  /**
   * @param {object} options
   * @param {number} [options.delayMs=2000] Debounce window for deferred updates
   * @param {(nodeIds: string[]) => Promise<void>|void} options.onFlush Callback receiving unique node IDs
   */
  constructor({ delayMs = 2000, onFlush }) {
    if (typeof onFlush !== 'function') {
      throw new Error('RecalculationScheduler requires an onFlush callback');
    }
    this.delayMs = delayMs;
    this._onFlush = onFlush;
    this._pending = new Set();
    this._timer = null;
  }

  /**
   * Schedules node IDs to be recalculated after the debounce window.
   *
   * @param {string[]} nodeIds
   * @returns {Promise<void>|void}
   */
  schedule(nodeIds = []) {
    for (const id of nodeIds) {
      if (id) {
        this._pending.add(id);
      }
    }

    if (this._pending.size === 0) {
      return undefined;
    }

    if (this.delayMs <= 0) {
      return this.flushNow();
    }

    if (this._timer) {
      clearTimeout(this._timer);
    }

    this._timer = setTimeout(() => {
      this._timer = null;
      this._drain().catch(() => {});
    }, this.delayMs);

    if (typeof this._timer.unref === 'function') {
      this._timer.unref();
    }

    return undefined;
  }

  /**
   * Immediately flushes any pending node IDs together with `extraNodeIds`.
   *
   * @param {string[]} [extraNodeIds]
   * @returns {Promise<void>}
   */
  async flushNow(extraNodeIds = []) {
    for (const id of extraNodeIds) {
      if (id) {
        this._pending.add(id);
      }
    }

    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }

    await this._drain();
  }

  async _drain() {
    if (this._pending.size === 0) {
      return;
    }
    const batch = Array.from(this._pending);
    this._pending.clear();
    await this._onFlush(batch);
  }

  hasPending() {
    return this._pending.size > 0;
  }

  clear() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    this._pending.clear();
  }
}

module.exports = { RecalculationScheduler };
