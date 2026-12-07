'use strict';

const Module = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const { EventEmitter } = require('node:events');

const LOCALES_EN = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../locales/en.json'), 'utf8'),
);

function lookupTranslation(key, args = {}) {
  const parts = String(key || '').split('.');
  let cur = LOCALES_EN;
  for (const p of parts) {
    if (cur && typeof cur === 'object' && p in cur) cur = cur[p];
    else return key;
  }
  if (typeof cur !== 'string') return key;
  return cur.replace(/__([a-zA-Z0-9_]+)__/g, (_, name) => (
    args && args[name] !== undefined ? String(args[name]) : `__${name}__`
  ));
}

class MockFlowCard {
  constructor(id, kind) {
    this.id = id;
    this.kind = kind;
    this._runListener = null;
    this.triggered = [];
  }

  registerRunListener(fn) {
    this._runListener = fn;
    return this;
  }

  async run(args = {}, state = {}) {
    if (!this._runListener) throw new Error(`No run listener for ${this.kind}:${this.id}`);
    return this._runListener(args, state);
  }

  async trigger(device, tokens = {}, state = {}) {
    this.triggered.push({ device, tokens, state });
    return true;
  }
}

class MockInsightsLog {
  constructor(id, options) {
    this.id = id;
    this.options = options;
    this.entries = [];
  }

  async createEntry(val) {
    this.entries.push(val);
    return true;
  }
}

class MockDiscoveryStrategy extends EventEmitter {
  constructor(id) {
    super();
    this.id = id;
    this._results = new Map();
  }

  addResult(result) {
    this._results.set(result.id, result);
    this.emit('result', result);
  }

  getDiscoveryResults() {
    const out = {};
    for (const [k, v] of this._results.entries()) out[k] = v;
    return out;
  }
}

class MockDiscoveryResult extends EventEmitter {
  constructor({ id, address, headers = {} }) {
    super();
    this.id = id;
    this.address = address;
    this.headers = headers;
  }

  updateAddress(newAddress, newHeaders = {}) {
    this.address = newAddress;
    this.headers = { ...this.headers, ...newHeaders };
    this.emit('addressChanged', this);
  }
}

class MockPairSession {
  constructor() {
    this._handlers = new Map();
  }

  setHandler(event, fn) {
    this._handlers.set(event, fn);
  }

  async emit(event, payload) {
    const fn = this._handlers.get(event);
    if (!fn) throw new Error(`No pair handler registered for "${event}"`);
    return fn(payload);
  }
}

function createMockHomey() {
  const triggerCards = new Map();
  const conditionCards = new Map();
  const actionCards = new Map();
  const insightsLogs = new Map();
  const strategies = new Map();

  const homey = {
    app: null,
    __(key, args) {
      return lookupTranslation(key, args);
    },
    flow: {
      getDeviceTriggerCard(id) {
        if (!triggerCards.has(id)) triggerCards.set(id, new MockFlowCard(id, 'trigger'));
        return triggerCards.get(id);
      },
      getConditionCard(id) {
        if (!conditionCards.has(id)) conditionCards.set(id, new MockFlowCard(id, 'condition'));
        return conditionCards.get(id);
      },
      getActionCard(id) {
        if (!actionCards.has(id)) actionCards.set(id, new MockFlowCard(id, 'action'));
        return actionCards.get(id);
      },
      _triggerCards: triggerCards,
      _conditionCards: conditionCards,
      _actionCards: actionCards,
    },
    insights: {
      async getLog(id) {
        if (!insightsLogs.has(id)) throw new Error('not_found');
        return insightsLogs.get(id);
      },
      async createLog(id, options) {
        if (insightsLogs.has(id)) throw new Error('already_exists');
        if (options && typeof options.units !== 'string') {
          throw new Error('units must be a string in Homey SDK v3');
        }
        const log = new MockInsightsLog(id, options);
        insightsLogs.set(id, log);
        return log;
      },
      async deleteLog(logObj) {
        if (!logObj || !logObj.id) throw new Error('invalid_log');
        insightsLogs.delete(logObj.id);
      },
      _logs: insightsLogs,
    },
    discovery: {
      registerStrategy(id) {
        const s = new MockDiscoveryStrategy(id);
        strategies.set(id, s);
        return s;
      },
      getStrategy(id) {
        if (!strategies.has(id)) strategies.set(id, new MockDiscoveryStrategy(id));
        return strategies.get(id);
      },
      _strategies: strategies,
    },
  };

  return homey;
}

class MockApp {
  constructor(homey) {
    this.homey = homey || createMockHomey();
    this.homey.app = this;
  }

  log() {}
  error() {}
}

class MockDriver {
  constructor(homey, { discoveryStrategyId = null } = {}) {
    this.homey = homey;
    this._devices = [];
    this._discoveryStrategyId = discoveryStrategyId;
  }

  log() {}
  error() {}

  getDevices() {
    return this._devices;
  }

  addDeviceInstance(device) {
    this._devices.push(device);
  }

  removeDeviceInstance(device) {
    this._devices = this._devices.filter((d) => d !== device);
  }

  getDiscoveryStrategy() {
    if (!this._discoveryStrategyId) return null;
    return this.homey.discovery.getStrategy(this._discoveryStrategyId);
  }
}

class MockDevice {
  constructor(homey, descriptor = {}) {
    this.homey = homey;
    this._name = descriptor.name || 'Mock Device';
    this._data = { ...(descriptor.data || {}) };
    this._store = { ...(descriptor.store || {}) };
    this._settings = { ...(descriptor.settings || {}) };
    this._capabilities = new Set(descriptor.capabilities || []);
    this._capabilityValues = new Map();
    this._capabilityOptions = new Map(Object.entries(descriptor.capabilitiesOptions || {}));
    this._capabilityListeners = new Map();
    this._multiListeners = [];
    this._available = true;
    this._unavailableReason = null;
  }

  log() {}
  error() {}

  getName() { return this._name; }
  getData() { return { ...this._data }; }
  getSettings() { return { ...this._settings }; }
  async setSettings(obj) { Object.assign(this._settings, obj); }
  getStoreValue(key) { return this._store[key]; }
  async setStoreValue(key, val) { this._store[key] = val; }

  hasCapability(cap) { return this._capabilities.has(cap); }
  getCapabilities() { return Array.from(this._capabilities); }
  async addCapability(cap) { this._capabilities.add(cap); }
  async removeCapability(cap) {
    this._capabilities.delete(cap);
    this._capabilityValues.delete(cap);
  }

  getCapabilityValue(cap) {
    return this._capabilityValues.has(cap) ? this._capabilityValues.get(cap) : null;
  }

  async setCapabilityValue(cap, val) {
    if (!this._capabilities.has(cap)) {
      throw new Error(`invalid_capability: ${cap}`);
    }
    this._capabilityValues.set(cap, val);
  }

  async setCapabilityOptions(cap, opts) {
    if (!this._capabilities.has(cap)) {
      throw new Error(`invalid_capability: ${cap}`);
    }
    this._capabilityOptions.set(cap, opts);
  }

  getCapabilityOptions(cap) {
    return this._capabilityOptions.get(cap) || {};
  }

  registerCapabilityListener(cap, fn) {
    if (!this._capabilities.has(cap)) {
      throw new Error(`invalid_capability: ${cap}`);
    }
    this._capabilityListeners.set(cap, fn);
  }

  registerMultipleCapabilityListener(caps, fn, timeout) {
    for (const cap of caps) {
      if (!this._capabilities.has(cap)) {
        throw new Error(`invalid_capability: ${cap}`);
      }
    }
    this._multiListeners.push({ caps: [...caps], fn, timeout });
  }

  async triggerCapabilityListener(cap, value) {
    if (this._capabilityListeners.has(cap)) {
      return this._capabilityListeners.get(cap)(value);
    }
    for (const entry of [...this._multiListeners].reverse()) {
      if (entry.caps.includes(cap)) {
        return entry.fn({ [cap]: value }, {});
      }
    }
    throw new Error(`No listener registered for ${cap}`);
  }

  async triggerMultipleCapabilityListeners(values) {
    const keys = Object.keys(values);
    for (const entry of [...this._multiListeners].reverse()) {
      if (keys.every((k) => entry.caps.includes(k))) {
        return entry.fn(values, {});
      }
    }
    throw new Error(`No multi-capability listener matching ${keys.join(',')}`);
  }

  async setAvailable() {
    this._available = true;
    this._unavailableReason = null;
  }

  async setUnavailable(reason) {
    this._available = false;
    this._unavailableReason = reason || null;
  }

  getAvailable() { return this._available; }
  getUnavailableReason() { return this._unavailableReason; }
}

const mockHomeyModule = {
  App: MockApp,
  Driver: MockDriver,
  Device: MockDevice,
};

let installed = false;
function installHomeyMock() {
  if (installed) return;
  installed = true;
  const origLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'homey') {
      return mockHomeyModule;
    }
    return origLoad.apply(this, arguments);
  };
}

module.exports = {
  installHomeyMock,
  createMockHomey,
  MockApp,
  MockDriver,
  MockDevice,
  MockDiscoveryResult,
  MockPairSession,
};
