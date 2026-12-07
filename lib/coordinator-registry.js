'use strict';

const { VenstarCoordinator } = require('./venstar-coordinator');

/**
 * App-owned registry hosting one VenstarCoordinator per paired thermostat and providing
 * late-binding pub/sub so SensorDevices survive arbitrary Homey boot initialization order.
 */
class VenstarCoordinatorRegistry {
  constructor(homey) {
    this.homey = homey;
    /** @type {Map<string, VenstarCoordinator>} */
    this._coordinators = new Map();
    /** @type {Map<string, Set<object>>} */
    this._subscribers = new Map();
  }

  /**
   * Registers (or replaces) a thermostat coordinator and binds all waiting subscribers.
   *
   * @param {string} parentId
   * @param {object} config
   * @returns {VenstarCoordinator}
   */
  registerThermostat(parentId, config = {}) {
    if (this._coordinators.has(parentId)) {
      const existing = this._coordinators.get(parentId);
      existing.stop();
      this._coordinators.delete(parentId);
    }

    const coordinator = new VenstarCoordinator(parentId, config);
    this._coordinators.set(parentId, coordinator);

    // Attach all waiting subscribers immediately.
    const subs = this._subscribers.get(parentId);
    if (subs) {
      for (const sub of subs) {
        this._bindSubscriberToCoordinator(sub, coordinator);
      }
    }

    return coordinator;
  }

  /**
   * Unregisters a thermostat coordinator.
   * Pass `{ orphan: true }` ONLY from ThermostatDevice.onDeleted(), NEVER from onUninit().
   *
   * @param {string} parentId
   * @param {{ orphan?: boolean }} [opts]
   */
  unregisterThermostat(parentId, { orphan = false } = {}) {
    const coordinator = this._coordinators.get(parentId);
    if (!coordinator) return;
    this._coordinators.delete(parentId);

    if (orphan) {
      coordinator.markOrphanedAndDestroy();
    } else {
      coordinator.stop();
      coordinator.removeAllListeners();
    }
  }

  getCoordinator(parentId) {
    return this._coordinators.get(parentId) || null;
  }

  getAllCoordinators() {
    return Array.from(this._coordinators.values());
  }

  /**
   * Late-binding subscription for child SensorDevices.
   * Works whether the parent ThermostatDevice initializes before or after the SensorDevice.
   *
   * @param {string} parentId
   * @param {{ onSensors?: function, onAvailability?: function, onOrphan?: function }} handlers
   * @returns {function(): void} unsubscribe
   */
  subscribe(parentId, handlers = {}) {
    const sub = {
      parentId,
      handlers,
      boundCoordinator: null,
      listeners: [],
    };

    if (!this._subscribers.has(parentId)) {
      this._subscribers.set(parentId, new Set());
    }
    this._subscribers.get(parentId).add(sub);

    const existing = this._coordinators.get(parentId);
    if (existing) {
      this._bindSubscriberToCoordinator(sub, existing);
    }

    return () => {
      this._unbindSubscriber(sub);
      const set = this._subscribers.get(parentId);
      if (set) {
        set.delete(sub);
        if (set.size === 0) this._subscribers.delete(parentId);
      }
    };
  }

  _bindSubscriberToCoordinator(sub, coordinator) {
    this._unbindSubscriber(sub);
    sub.boundCoordinator = coordinator;

    const add = (eventName, fn) => {
      if (typeof fn !== 'function') return;
      coordinator.on(eventName, fn);
      sub.listeners.push({ eventName, fn });
    };

    add('sensors', sub.handlers.onSensors);
    add('availability', sub.handlers.onAvailability);
    add('orphan', sub.handlers.onOrphan);

    // Deliver cached state immediately if already available.
    if (typeof sub.handlers.onAvailability === 'function') {
      sub.handlers.onAvailability({
        available: coordinator.available,
        reason: coordinator.unavailableReason,
      });
    }
    if (coordinator.sensors && coordinator.info && typeof sub.handlers.onSensors === 'function') {
      sub.handlers.onSensors({
        sensors: coordinator.sensors,
        tempUnits: coordinator.info.tempunits === 1 ? 1 : 0,
      });
    }
  }

  _unbindSubscriber(sub) {
    if (sub.boundCoordinator) {
      for (const { eventName, fn } of sub.listeners) {
        sub.boundCoordinator.off(eventName, fn);
      }
    }
    sub.boundCoordinator = null;
    sub.listeners = [];
  }

  destroyAll() {
    for (const parentId of Array.from(this._coordinators.keys())) {
      this.unregisterThermostat(parentId, { orphan: false });
    }
    this._subscribers.clear();
  }
}

module.exports = {
  VenstarCoordinatorRegistry,
};
