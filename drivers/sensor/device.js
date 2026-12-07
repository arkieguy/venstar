'use strict';

const Homey = require('homey');
const { extractExternalSensors } = require('../../lib/capability-mapper');
const { localizeError } = require('../../lib/errors');

const SENSOR_MISSING_DEBOUNCE = 3;
const STARTUP_ORPHAN_GRACE_MS = 60000;

class SensorDevice extends Homey.Device {
  async onInit() {
    const data = this.getData();
    this._sensorDataId = data.id;
    this._parentId = data.parentId;
    this._matchType = data.matchType;
    this._sensorId = data.sensorId;
    this._slotKey = data.slotKey;

    this._hydrated = false;
    this._missedPolls = 0;
    this._parentAvailable = true;
    this._receivedParentSignal = false;
    this._orphanTimer = null;
    this._unsubscribe = null;

    this._unsubscribe = this.homey.app.registry.subscribe(this._parentId, {
      onSensors: (payload) => {
        this._clearOrphanTimer();
        this._handleSensorsUpdate(payload).catch((err) => {
          this.error('Error updating Venstar sensor:', err.message);
        });
      },
      onAvailability: ({ available, reason }) => {
        this._clearOrphanTimer();
        this._parentAvailable = available;
        if (!available) {
          const msg = reason
            ? localizeError(this.homey, reason).message
            : this.homey.__('errors.parent_offline');
          this.setUnavailable(msg).catch(() => {});
        } else if (this._missedPolls < SENSOR_MISSING_DEBOUNCE) {
          this.setAvailable().catch(() => {});
        }
      },
      onOrphan: () => {
        this._clearOrphanTimer();
        this.setUnavailable(this.homey.__('errors.parent_removed')).catch(() => {});
      },
    });

    // Startup grace check: if parent thermostat never registers (e.g., deleted while offline), mark unavailable.
    if (!this._receivedParentSignal && !this.homey.app.registry.getCoordinator(this._parentId)) {
      this._orphanTimer = setTimeout(() => {
        this._orphanTimer = null;
        if (!this._receivedParentSignal && !this.homey.app.registry.getCoordinator(this._parentId)) {
          this.setUnavailable(this.homey.__('errors.parent_removed')).catch(() => {});
        }
      }, STARTUP_ORPHAN_GRACE_MS);
    }

    this.log(`Venstar SensorDevice initialized (${this._sensorDataId})`);
  }

  _clearOrphanTimer() {
    this._receivedParentSignal = true;
    if (this._orphanTimer) {
      clearTimeout(this._orphanTimer);
      this._orphanTimer = null;
    }
  }

  async refresh() {
    const coordinator = this.homey.app.registry.getCoordinator(this._parentId);
    if (!coordinator) {
      throw localizeError(this.homey, {
        i18nKey: 'errors.parent_removed',
        message: 'Parent Venstar thermostat was removed.',
      });
    }
    await coordinator.refreshNow({ includeSlow: false });
  }

  async _handleSensorsUpdate({ sensors, tempUnits }) {
    const external = extractExternalSensors(sensors, this._parentId, tempUnits);
    const match = external.find((s) => {
      if (this._matchType === 'id') {
        return s.matchType === 'id' && s.sensorId === this._sensorId;
      }
      return s.id === this._sensorDataId || (s.matchType === 'slot' && s.slotKey === this._slotKey);
    });

    if (!match || !match.valid) {
      this._missedPolls += 1;
      if (this._missedPolls >= SENSOR_MISSING_DEBOUNCE) {
        await this.setUnavailable(this.homey.__('errors.sensor_missing')).catch(() => {});
      }
      return;
    }

    this._missedPolls = 0;
    if (this._parentAvailable) {
      await this.setAvailable().catch(() => {});
    }

    for (const cap of match.capabilities) {
      if (!this.hasCapability(cap)) {
        await this.addCapability(cap);
      }
    }

    const prevIaq = this.hasCapability('venstar_iaq') ? this.getCapabilityValue('venstar_iaq') : null;

    for (const [cap, val] of Object.entries(match.values)) {
      if (!this.hasCapability(cap)) continue;
      if (this.getCapabilityValue(cap) !== val) {
        await this.setCapabilityValue(cap, val);
      }
    }

    if (
      this._hydrated
      && match.values.venstar_iaq !== undefined
      && prevIaq !== null
      && prevIaq !== match.values.venstar_iaq
    ) {
      await this.homey.app.triggerDeviceFlow('iaq_changed', this, { iaq: match.values.venstar_iaq });
    }

    this._hydrated = true;
  }

  async onUninit() {
    this._clearOrphanTimer();
    if (this._unsubscribe) {
      this._unsubscribe();
      this._unsubscribe = null;
    }
  }

  async onDeleted() {
    this._clearOrphanTimer();
    if (this._unsubscribe) {
      this._unsubscribe();
      this._unsubscribe = null;
    }
  }
}

module.exports = SensorDevice;
