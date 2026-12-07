'use strict';

const { EventEmitter } = require('node:events');
const { VenstarClient } = require('./venstar-client');
const { VenstarNetworkError, VenstarTlsError, VenstarApiError } = require('./errors');
const {
  getAllowedModes,
  MODE_TO_HOMEY,
  normalizeBool,
} = require('./capability-mapper');

const BACKOFF_STEPS_MS = [30000, 60000, 120000, 300000];
const DEFAULT_FAST_INTERVAL_MS = 30000;
const DEFAULT_SLOW_INTERVAL_MS = 600000;
const OFFLINE_FAILURE_THRESHOLD = 3;

class VenstarCoordinator extends EventEmitter {
  /**
   * @param {string} parentId
   * @param {object} config
   * @param {string} [config.thermostatName='Venstar Thermostat']
   * @param {number} [config.pollIntervalMs=30000]
   * @param {number} [config.slowPollIntervalMs=600000]
   * @param {VenstarClient} [config.client] - Optional pre-constructed client (for testing)
   */
  constructor(parentId, config = {}) {
    super();
    this.parentId = parentId;
    this.thermostatName = config.thermostatName || 'Venstar Thermostat';
    this.pollIntervalMs = Math.max(1000, Number(config.pollIntervalMs) || DEFAULT_FAST_INTERVAL_MS);
    this.slowPollIntervalMs = Math.max(5000, Number(config.slowPollIntervalMs) || DEFAULT_SLOW_INTERVAL_MS);

    this.client = config.client || new VenstarClient(config);

    // Cached snapshots
    this.rootInfo = config.rootInfo || null;
    this.info = null;
    this.sensors = null;
    this.alerts = null;
    this.runtimes = null;
    this.available = true;
    this.unavailableReason = null;

    // Queue & lifecycle state
    this._highQueue = [];
    this._lowQueue = [];
    this._draining = false;
    this._stopped = false;
    this._fastTimer = null;
    this._slowTimer = null;
    this._writeEpoch = 0;
    this._consecutiveFailures = 0;
    this._lastSlowPollMs = 0;
  }

  /**
   * Starts chained fast/slow pollers with randomized startup jitter.
   *
   * @param {number} [jitterMs]
   */
  start(jitterMs = Math.floor(Math.random() * 5000)) {
    if (this._stopped) return;
    this._clearTimers();
    const delay = Math.max(0, Number(jitterMs) || 0);
    this._fastTimer = setTimeout(() => {
      this._fastTimer = null;
      this._runScheduledFastPoll(true);
    }, delay);
  }

  stop() {
    this._stopped = true;
    this._clearTimers();
    this._rejectPendingQueues(new Error('Coordinator stopped'));
    this.client.destroy();
  }

  markOrphanedAndDestroy() {
    this.emit('orphan', { parentId: this.parentId });
    this.stop();
    this.removeAllListeners();
  }

  setThermostatName(name) {
    if (name && typeof name === 'string') {
      this.thermostatName = name;
    }
  }

  setPollIntervalSeconds(seconds) {
    const clamped = Math.max(15, Math.min(300, Math.round(Number(seconds) || 30)));
    this.pollIntervalMs = clamped * 1000;
    if (!this._stopped && this._consecutiveFailures < OFFLINE_FAILURE_THRESHOLD) {
      this._scheduleNextFastPoll(this.pollIntervalMs);
    }
  }

  updateConnection(partialConfig) {
    if (this._stopped) return;
    this.client.updateConfig(partialConfig);
    this._cancelBackoffAndRefresh();
    this.emit('configUpdated', this.client.getConfig());
  }

  /**
   * Enqueues work on the 2-lane priority single-flight queue (strictly 1 active socket).
   *
   * @param {'high'|'low'} priority
   * @param {function(): Promise<any>} taskFn
   * @returns {Promise<any>}
   */
  enqueue(priority, taskFn) {
    if (this._stopped) {
      return Promise.resolve(null);
    }

    return new Promise((resolve, reject) => {
      const item = { taskFn, resolve, reject };
      if (priority === 'high') {
        this._highQueue.push(item);
      } else {
        this._lowQueue.push(item);
      }
      this._drainQueue();
    });
  }

  async _drainQueue() {
    if (this._draining || this._stopped) return;
    this._draining = true;

    try {
      while (!this._stopped && (this._highQueue.length > 0 || this._lowQueue.length > 0)) {
        const next = this._highQueue.length > 0 ? this._highQueue.shift() : this._lowQueue.shift();
        if (this._stopped) {
          next.resolve(null);
          continue;
        }
        try {
          const result = await next.taskFn();
          next.resolve(result);
        } catch (err) {
          next.reject(err);
        }
      }
    } finally {
      this._draining = false;
    }
  }

  _rejectPendingQueues(err) {
    const flush = (q) => {
      while (q.length > 0) {
        const item = q.shift();
        item.resolve(null);
      }
    };
    flush(this._highQueue);
    flush(this._lowQueue);
    void err;
  }

  _clearTimers() {
    if (this._fastTimer) {
      clearTimeout(this._fastTimer);
      this._fastTimer = null;
    }
    if (this._slowTimer) {
      clearTimeout(this._slowTimer);
      this._slowTimer = null;
    }
  }

  _scheduleNextFastPoll(delayMs) {
    if (this._stopped) return;
    if (this._fastTimer) {
      clearTimeout(this._fastTimer);
      this._fastTimer = null;
    }
    this._fastTimer = setTimeout(() => {
      this._fastTimer = null;
      this._runScheduledFastPoll(false);
    }, delayMs);
  }

  _cancelBackoffAndRefresh() {
    if (this._stopped) return;
    this._clearTimers();
    this._consecutiveFailures = 0;
    this.refreshNow({ includeSlow: true }).catch(() => {
      // Handled inside poll path
    });
  }

  _getNextPollDelayMs() {
    if (this._consecutiveFailures >= OFFLINE_FAILURE_THRESHOLD) {
      const idx = Math.min(
        this._consecutiveFailures - OFFLINE_FAILURE_THRESHOLD,
        BACKOFF_STEPS_MS.length - 1,
      );
      return BACKOFF_STEPS_MS[idx];
    }
    return this.pollIntervalMs;
  }

  async _runScheduledFastPoll(forceSlow = false) {
    if (this._stopped) return;
    const shouldIncludeSlow = forceSlow || (Date.now() - this._lastSlowPollMs >= this.slowPollIntervalMs);

    try {
      await this.enqueue('low', async () => {
        if (this._stopped) return;
        await this._executeFastPoll({ includeSlow: shouldIncludeSlow });
      });
    } catch {
      // Failure accounting already handled inside _executeFastPoll
    }

    if (!this._stopped) {
      this._scheduleNextFastPoll(this._getNextPollDelayMs());
    }
  }

  /**
   * Triggers an immediate high-priority refresh (cancels backoff timer).
   *
   * @param {{ includeSlow?: boolean }} [opts]
   */
  async refreshNow({ includeSlow = false } = {}) {
    if (this._stopped) return null;
    if (this._consecutiveFailures > 0) {
      this._clearTimers();
    }
    try {
      return await this.enqueue('high', async () => {
        if (this._stopped) return null;
        return this._executeFastPoll({ includeSlow });
      });
    } finally {
      if (!this._stopped) {
        this._scheduleNextFastPoll(this._getNextPollDelayMs());
      }
    }
  }

  async _executeFastPoll({ includeSlow = false } = {}) {
    const startEpoch = this._writeEpoch;

    try {
      if (!this.rootInfo) {
        this.rootInfo = await this.client.getRoot();
      }
      const info = await this.client.getInfo();
      const sensors = await this.client.getSensors();

      // Suppress overwriting state if a user write started while this poll was in flight.
      if (startEpoch !== this._writeEpoch || this._stopped) {
        return { info: this.info, sensors: this.sensors };
      }

      this._onNetworkSuccess();
      this.info = info;
      this.sensors = sensors;

      this.emit('info', { rootInfo: this.rootInfo, info, sensors });
      this.emit('sensors', { sensors, tempUnits: info.tempunits === 1 ? 1 : 0 });

      if (includeSlow && !this._stopped) {
        await this._executeSlowPoll();
      }

      return { rootInfo: this.rootInfo, info, sensors };
    } catch (err) {
      if (this._isNetworkFailure(err)) {
        this._onNetworkFailure(err);
      }
      throw err;
    }
  }

  async _executeSlowPoll() {
    let alerts = null;
    let runtimes = null;

    try {
      alerts = await this.client.getAlerts();
    } catch (err) {
      if (this._isNetworkFailure(err)) throw err;
      // Optional endpoint semantic error: keep running without marking offline.
    }

    try {
      runtimes = await this.client.getRuntimes();
    } catch (err) {
      if (this._isNetworkFailure(err)) throw err;
    }

    this._lastSlowPollMs = Date.now();

    if (alerts !== null) {
      this.alerts = alerts;
      this.emit('alerts', { alerts });
    }
    if (runtimes !== null) {
      this.runtimes = runtimes;
      this.emit('runtimes', { runtimes });
    }
  }

  /**
   * Executes a high-priority POST /control write with pre-validation, writeEpoch bump,
   * and immediate confirmation GET /query/info poll.
   *
   * @param {function({ rootInfo: object, info: object }): { payload: object, isSetpointEdit?: boolean, targetModeStr?: string }} buildFn
   */
  async writeControl(buildFn) {
    if (this._stopped) return null;

    // Increment synchronously so any already in-flight fast poll discards stale pre-write state.
    this._writeEpoch += 1;

    const cancelledBackoff = this._consecutiveFailures > 0;
    if (cancelledBackoff) {
      this._clearTimers();
    }

    try {
      return await this.enqueue('high', async () => {
        if (this._stopped) return null;

        if (!this.info) {
          if (!this.rootInfo) this.rootInfo = await this.client.getRoot();
          this.info = await this.client.getInfo();
        }

        const built = buildFn({ rootInfo: this.rootInfo || {}, info: this.info });
        const { payload, isSetpointEdit = false, targetModeStr = null } = built;

        // Pre-validate availablemodes
        const availableModes = typeof this.info.availablemodes === 'number' ? this.info.availablemodes : 0;
        const allowedModes = getAllowedModes(availableModes);
        const effectiveModeStr = targetModeStr || MODE_TO_HOMEY[payload.mode];
        if (effectiveModeStr && !allowedModes.includes(effectiveModeStr)) {
          throw new VenstarApiError(`Mode "${effectiveModeStr}" is not supported by this thermostat`, {
            i18nKey: effectiveModeStr === 'auto' ? 'errors.auto_mode_not_supported' : 'errors.mode_not_supported',
            i18nArgs: { mode: effectiveModeStr },
          });
        }

        // Pre-validate Residential Away lockout on setpoint edits
        const deviceType = String((this.rootInfo && this.rootInfo.type) || '').toLowerCase();
        if (isSetpointEdit && deviceType !== 'commercial' && normalizeBool(this.info.away)) {
          throw new VenstarApiError('Thermostat is in Away mode', {
            i18nKey: 'errors.away_lockout',
          });
        }

        try {
          await this.client.postControl(payload);
          const freshInfo = await this.client.getInfo();
          this._onNetworkSuccess();
          this.info = freshInfo;
          this.emit('info', { rootInfo: this.rootInfo || {}, info: freshInfo, sensors: this.sensors });
          return freshInfo;
        } catch (err) {
          if (this._isNetworkFailure(err)) {
            this._onNetworkFailure(err);
          }
          throw err;
        }
      });
    } finally {
      if (!this._stopped && cancelledBackoff && !this._fastTimer) {
        this._scheduleNextFastPoll(this._getNextPollDelayMs());
      }
    }
  }

  /**
   * Executes a high-priority POST /settings write with writeEpoch bump and confirmation poll.
   * When isTempUnitsBarrier is true, refreshes BOTH /query/info AND /query/sensors atomically.
   *
   * @param {object} params
   * @param {{ isTempUnitsBarrier?: boolean }} [opts]
   */
  async writeSettings(params, { isTempUnitsBarrier = false } = {}) {
    if (this._stopped) return null;

    // Increment synchronously so any already in-flight fast poll discards stale pre-write state.
    this._writeEpoch += 1;

    const cancelledBackoff = this._consecutiveFailures > 0;
    if (cancelledBackoff) {
      this._clearTimers();
    }

    try {
      return await this.enqueue('high', async () => {
        if (this._stopped) return null;

        try {
          await this.client.postSettings(params);
          const freshInfo = await this.client.getInfo();
          let freshSensors = this.sensors;
          if (isTempUnitsBarrier) {
            freshSensors = await this.client.getSensors();
          }
          this._onNetworkSuccess();
          this.info = freshInfo;
          this.sensors = freshSensors;
          this.emit('info', { rootInfo: this.rootInfo || {}, info: freshInfo, sensors: freshSensors });
          if (isTempUnitsBarrier && freshSensors) {
            this.emit('sensors', { sensors: freshSensors, tempUnits: freshInfo.tempunits === 1 ? 1 : 0 });
          }
          return freshInfo;
        } catch (err) {
          if (this._isNetworkFailure(err)) {
            this._onNetworkFailure(err);
          }
          throw err;
        }
      });
    } finally {
      if (!this._stopped && cancelledBackoff && !this._fastTimer) {
        this._scheduleNextFastPoll(this._getNextPollDelayMs());
      }
    }
  }

  _isNetworkFailure(err) {
    return err instanceof VenstarNetworkError || err instanceof VenstarTlsError;
  }

  _onNetworkSuccess() {
    const wasUnavailable = !this.available;
    this._consecutiveFailures = 0;
    this.available = true;
    this.unavailableReason = null;
    if (wasUnavailable) {
      this.emit('availability', { available: true, reason: null });
    }
  }

  _onNetworkFailure(err) {
    this._consecutiveFailures += 1;
    if (this._consecutiveFailures >= OFFLINE_FAILURE_THRESHOLD && this.available) {
      this.available = false;
      this.unavailableReason = err;
      this.emit('availability', { available: false, reason: err });
    }
  }
}

module.exports = {
  VenstarCoordinator,
  BACKOFF_STEPS_MS,
  OFFLINE_FAILURE_THRESHOLD,
};
