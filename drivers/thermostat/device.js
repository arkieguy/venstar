'use strict';

const Homey = require('homey');
const { VenstarApiError, localizeError } = require('../../lib/errors');
const { parseUsn, parseLocation, normalizeMac, formatMacColon } = require('../../lib/ssdp-parser');
const {
  resolveHardwareLimits,
  homeyToVenstarTemp,
  applyAutoTargetShift,
  enforceDeadbandAndClamp,
} = require('../../lib/temperature-math');
const {
  HOMEY_TO_MODE,
  HOMEY_TO_FAN,
  MODE_TO_HOMEY,
  computeThermostatCapabilities,
  mapInfoToCapabilityValues,
  computeDailyRuntimes,
  sanitizeInsightsShortId,
} = require('../../lib/capability-mapper');

const CONTROL_CAPABILITIES = [
  'target_temperature',
  'target_temperature.heat',
  'target_temperature.cool',
  'thermostat_mode',
  'venstar_fan_mode',
];

const SETTING_CAPABILITIES = [
  'venstar_schedule_enabled',
  'venstar_away',
  'target_humidity.humidify',
  'target_humidity.dehumidify',
];

class ThermostatDevice extends Homey.Device {
  async onInit() {
    this._hydrated = false;
    this._rawCache = null;
    this._lastAlerts = [];
    this._cachedOptionsJson = new Map();
    this._boundControlCapsKey = '';
    this._boundSettingListeners = new Set();
    this._heatLog = null;
    this._coolLog = null;
    this._lastLoggedHeat = null;
    this._lastLoggedCool = null;

    const data = this.getData();
    this._parentId = data.id;

    const settings = this.getSettings();
    const pollIntervalMs = Math.max(15, Math.min(300, Number(settings.poll_interval) || 30)) * 1000;

    this.coordinator = this.homey.app.registry.registerThermostat(this._parentId, {
      thermostatName: this.getName(),
      protocol: this.getStoreValue('protocol') || 'http',
      host: this.getStoreValue('host') || '',
      port: Number(this.getStoreValue('port')) || 80,
      legacyTls: Boolean(this.getStoreValue('legacyTls')),
      username: this.getStoreValue('username') || '',
      password: this.getStoreValue('password') || '',
      pin: this.getStoreValue('pin') || '',
      pollIntervalMs,
      logger: (msg) => this.log(msg),
    });

    this._bindCoordinatorEvents();
    this._registerAttachedListeners();
    await this._initInsightsLogs();

    this.coordinator.start();
    this.log(`Venstar ThermostatDevice initialized (${this._parentId})`);
  }

  _bindCoordinatorEvents() {
    this.coordinator.on('info', ({ rootInfo, info, sensors }) => {
      this._handleSnapshot({ rootInfo, info, sensors, alerts: this.coordinator.alerts }).catch((err) => {
        this.error('Error applying thermostat snapshot:', err.message);
      });
    });

    this.coordinator.on('alerts', ({ alerts }) => {
      if (!this.coordinator.info) return;
      this._handleSnapshot({
        rootInfo: this.coordinator.rootInfo || {},
        info: this.coordinator.info,
        sensors: this.coordinator.sensors,
        alerts,
      }).catch((err) => {
        this.error('Error applying alerts snapshot:', err.message);
      });
    });

    this.coordinator.on('runtimes', ({ runtimes }) => {
      this._handleRuntimes(runtimes).catch((err) => {
        this.error('Error logging daily runtimes:', err.message);
      });
    });

    this.coordinator.on('availability', ({ available, reason }) => {
      if (available) {
        this.setAvailable().catch(() => {});
      } else {
        const msg = reason ? localizeError(this.homey, reason).message : 'Thermostat unreachable';
        this.setUnavailable(msg).catch(() => {});
      }
    });
  }

  _registerAttachedListeners() {
    const activeControlCaps = CONTROL_CAPABILITIES.filter((cap) => this.hasCapability(cap));
    const key = activeControlCaps.join(',');
    if (activeControlCaps.length > 0 && key !== this._boundControlCapsKey) {
      this._boundControlCapsKey = key;
      this.registerMultipleCapabilityListener(
        activeControlCaps,
        async (values) => {
          try {
            await this._onControlCapabilitiesChanged(values);
          } catch (err) {
            throw localizeError(this.homey, err);
          }
        },
        500,
      );
    }

    for (const cap of SETTING_CAPABILITIES) {
      if (this.hasCapability(cap) && !this._boundSettingListeners.has(cap)) {
        this._boundSettingListeners.add(cap);
        this.registerCapabilityListener(cap, async (value) => {
          try {
            await this._onSettingCapabilityChanged(cap, value);
          } catch (err) {
            throw localizeError(this.homey, err);
          }
        });
      }
    }
  }

  async _onControlCapabilitiesChanged(values) {
    await this.coordinator.writeControl(({ info }) => {
      const tempUnits = info.tempunits === 1 ? 1 : 0;
      const limits = resolveHardwareLimits(info, tempUnits);
      const currentModeStr = MODE_TO_HOMEY[info.mode] || 'off';
      const nextModeStr = values.thermostat_mode !== undefined ? values.thermostat_mode : currentModeStr;
      const nextModeNum = HOMEY_TO_MODE[nextModeStr] !== undefined ? HOMEY_TO_MODE[nextModeStr] : info.mode;
      const nextFanNum = values.venstar_fan_mode !== undefined
        ? (HOMEY_TO_FAN[values.venstar_fan_mode] ?? info.fan)
        : (typeof info.fan === 'number' ? info.fan : 0);

      const hasHeatField = typeof info.heattemp === 'number';
      const hasCoolField = typeof info.cooltemp === 'number';
      let nextHeat = hasHeatField ? info.heattemp : limits.heatMin;
      let nextCool = hasCoolField ? info.cooltemp : limits.coolMax;
      let isSetpointEdit = false;

      const clampSingle = (val, min, max) => {
        const step = tempUnits === 1 ? 0.5 : 1;
        const clamped = Math.max(min, Math.min(max, val));
        return Math.round(clamped / step) * step;
      };

      const hasExplicitHeat = values['target_temperature.heat'] !== undefined;
      const hasExplicitCool = values['target_temperature.cool'] !== undefined;
      const hasPrimaryTarget = values.target_temperature !== undefined;

      // Batch precedence: (1) mode/fan resolved above, (2) explicit .heat/.cool, (3) primary target_temperature against nextMode
      if (hasExplicitHeat || hasExplicitCool) {
        isSetpointEdit = true;
        if (hasExplicitHeat) {
          nextHeat = homeyToVenstarTemp(values['target_temperature.heat'], tempUnits, {
            prevC: this.getCapabilityValue('target_temperature.heat'),
            prevRaw: info.heattemp,
          });
        }
        if (hasExplicitCool) {
          nextCool = homeyToVenstarTemp(values['target_temperature.cool'], tempUnits, {
            prevC: this.getCapabilityValue('target_temperature.cool'),
            prevRaw: info.cooltemp,
          });
        }

        const editedField = hasExplicitHeat && hasExplicitCool ? 'both' : (hasExplicitHeat ? 'heat' : 'cool');
        if (hasHeatField && hasCoolField) {
          const adjusted = enforceDeadbandAndClamp({
            rawHeat: nextHeat,
            rawCool: nextCool,
            editedField,
            tempUnits,
            limits,
          });
          nextHeat = adjusted.rawHeat;
          nextCool = adjusted.rawCool;
        } else {
          if (hasHeatField) nextHeat = clampSingle(nextHeat, limits.heatMin, limits.heatMax);
          if (hasCoolField) nextCool = clampSingle(nextCool, limits.coolMin, limits.coolMax);
        }
      } else if (hasPrimaryTarget) {
        isSetpointEdit = true;
        if (nextModeStr === 'off') {
          throw new VenstarApiError('Thermostat is Off', { i18nKey: 'errors.off_mode_target' });
        } else if (nextModeStr === 'heat') {
          nextHeat = homeyToVenstarTemp(values.target_temperature, tempUnits, {
            prevC: this.getCapabilityValue('target_temperature'),
            prevRaw: info.heattemp,
          });
          if (hasHeatField && hasCoolField) {
            const adjusted = enforceDeadbandAndClamp({
              rawHeat: nextHeat,
              rawCool: nextCool,
              editedField: 'heat',
              tempUnits,
              limits,
            });
            nextHeat = adjusted.rawHeat;
            nextCool = adjusted.rawCool;
          } else if (hasHeatField) {
            nextHeat = clampSingle(nextHeat, limits.heatMin, limits.heatMax);
          }
        } else if (nextModeStr === 'cool') {
          nextCool = homeyToVenstarTemp(values.target_temperature, tempUnits, {
            prevC: this.getCapabilityValue('target_temperature'),
            prevRaw: info.cooltemp,
          });
          if (hasHeatField && hasCoolField) {
            const adjusted = enforceDeadbandAndClamp({
              rawHeat: nextHeat,
              rawCool: nextCool,
              editedField: 'cool',
              tempUnits,
              limits,
            });
            nextHeat = adjusted.rawHeat;
            nextCool = adjusted.rawCool;
          } else if (hasCoolField) {
            nextCool = clampSingle(nextCool, limits.coolMin, limits.coolMax);
          }
        } else if (nextModeStr === 'auto') {
          const prevTargetC = this.getCapabilityValue('target_temperature');
          const shifted = applyAutoTargetShift({
            newTargetC: values.target_temperature,
            prevTargetC: typeof prevTargetC === 'number' ? prevTargetC : values.target_temperature,
            rawHeat: nextHeat,
            rawCool: nextCool,
            tempUnits,
            limits,
          });
          nextHeat = shifted.rawHeat;
          nextCool = shifted.rawCool;
        }
      } else if (nextModeStr === 'auto' && hasHeatField && hasCoolField) {
        const adjusted = enforceDeadbandAndClamp({
          rawHeat: nextHeat,
          rawCool: nextCool,
          editedField: 'mode',
          tempUnits,
          limits,
        });
        nextHeat = adjusted.rawHeat;
        nextCool = adjusted.rawCool;
      }

      const payload = {
        mode: nextModeNum,
        fan: nextFanNum,
      };
      if (hasHeatField) payload.heattemp = nextHeat;
      if (hasCoolField) payload.cooltemp = nextCool;

      return { payload, isSetpointEdit, targetModeStr: nextModeStr };
    });
  }

  async _onSettingCapabilityChanged(cap, value) {
    if (cap === 'venstar_schedule_enabled') {
      await this.setScheduleEnabled(Boolean(value));
    } else if (cap === 'venstar_away') {
      await this.setAwayMode(Boolean(value));
    } else if (cap === 'target_humidity.humidify') {
      // Homey SDK v3 target_humidity uses 0..1 fractional scale (0.40 = 40% RH).
      await this.setHumidifySetpoint(Math.round(Number(value) * 100));
    } else if (cap === 'target_humidity.dehumidify') {
      await this.setDehumidifySetpoint(Math.round(Number(value) * 100));
    }
  }

  // --- Public Flow Action Methods ---

  async setHeatCoolSetpoints({ heatTempC, coolTempC, switchToAuto = false }) {
    await this.coordinator.writeControl(({ info }) => {
      const tempUnits = info.tempunits === 1 ? 1 : 0;
      const limits = resolveHardwareLimits(info, tempUnits);
      const currentModeStr = MODE_TO_HOMEY[info.mode] || 'auto';
      const targetModeStr = switchToAuto ? 'auto' : currentModeStr;
      const targetModeNum = HOMEY_TO_MODE[targetModeStr] !== undefined ? HOMEY_TO_MODE[targetModeStr] : info.mode;

      const rawHeat = homeyToVenstarTemp(heatTempC, tempUnits);
      const rawCool = homeyToVenstarTemp(coolTempC, tempUnits);

      const { rawHeat: clampedHeat, rawCool: clampedCool } = enforceDeadbandAndClamp({
        rawHeat,
        rawCool,
        editedField: 'both',
        tempUnits,
        limits,
      });

      return {
        payload: {
          mode: targetModeNum,
          fan: typeof info.fan === 'number' ? info.fan : 0,
          heattemp: clampedHeat,
          cooltemp: clampedCool,
        },
        isSetpointEdit: true,
        targetModeStr,
      };
    });
  }

  async setFanMode(modeStr) {
    await this._onControlCapabilitiesChanged({ venstar_fan_mode: modeStr });
  }

  async setScheduleEnabled(enabled) {
    await this.coordinator.writeSettings({ schedule: enabled ? 1 : 0 });
  }

  async setAwayMode(away) {
    await this.coordinator.writeSettings({ away: away ? 1 : 0 });
  }

  async setHumidifySetpoint(humidity) {
    const val = Math.max(0, Math.min(60, Math.round(Number(humidity))));
    await this.coordinator.writeSettings({ hum_setpoint: val });
  }

  async setDehumidifySetpoint(humidity) {
    const val = Math.max(25, Math.min(99, Math.round(Number(humidity))));
    await this.coordinator.writeSettings({ dehum_setpoint: val });
  }

  async refreshNow({ includeSlow = true } = {}) {
    await this.coordinator.refreshNow({ includeSlow });
  }

  isMaintenanceAlertActive(alertKey) {
    if (alertKey === 'any') {
      return this._lastAlerts.some((a) => a.active);
    }
    const found = this._lastAlerts.find((a) => a.key === alertKey);
    return found ? found.active : false;
  }

  // --- Snapshot Reconciliation & Flow Triggers ---

  async _handleSnapshot({ rootInfo, info, sensors, alerts }) {
    const { capabilities: desiredCaps, capabilitiesOptions } = computeThermostatCapabilities({
      rootInfo,
      info,
      sensors,
      alerts,
    });

    // Additive reconciliation for optional capabilities; only remove .heat/.cool on confirmed availablemodes change.
    let capabilitiesChanged = false;
    for (const cap of desiredCaps) {
      if (!this.hasCapability(cap)) {
        await this.addCapability(cap);
        capabilitiesChanged = true;
      }
    }
    for (const modeDependentCap of ['target_temperature.heat', 'target_temperature.cool']) {
      if (this.hasCapability(modeDependentCap) && !desiredCaps.includes(modeDependentCap)) {
        await this.removeCapability(modeDependentCap);
        capabilitiesChanged = true;
      }
    }
    if (capabilitiesChanged) {
      this._registerAttachedListeners();
    }

    // Diff-checked setCapabilityOptions to avoid Homey OS write thrash.
    for (const [cap, opts] of Object.entries(capabilitiesOptions)) {
      if (!this.hasCapability(cap)) continue;
      const serialized = JSON.stringify(opts);
      if (this._cachedOptionsJson.get(cap) !== serialized) {
        this._cachedOptionsJson.set(cap, serialized);
        await this.setCapabilityOptions(cap, opts).catch(() => {});
      }
    }

    const mapped = mapInfoToCapabilityValues({ rootInfo, info, sensors, alerts });
    const prevAlertsMap = new Map(this._lastAlerts.map((a) => [a.key, a.active]));
    const prevValues = {};

    for (const cap of Object.keys(mapped.values)) {
      if (this.hasCapability(cap)) {
        prevValues[cap] = this.getCapabilityValue(cap);
      }
    }

    for (const [cap, val] of Object.entries(mapped.values)) {
      if (!this.hasCapability(cap)) continue;
      if (prevValues[cap] !== val) {
        await this.setCapabilityValue(cap, val);
      }
    }

    // Emit custom device triggers only after initial hydration completes.
    if (this._hydrated) {
      await this._emitStateTriggers(prevValues, mapped.values, prevAlertsMap, mapped.alerts);
    }

    this._rawCache = mapped.rawCache;
    this._lastAlerts = mapped.alerts;
    this._hydrated = true;

    // Persist runtime cache fields in store (diff-checked to avoid unnecessary writes).
    await this._syncRuntimeStoreCache(mapped.rawCache);

    // Sync diagnostic settings & remote temp_units changes (diff-checked).
    await this._syncDiagnosticSettings(rootInfo, info);
  }

  async _syncRuntimeStoreCache(rawCache) {
    if (!rawCache) return;
    const desired = {
      lastKnownTempUnits: rawCache.tempUnits,
      lastRawHeatTemp: rawCache.rawHeat,
      lastRawCoolTemp: rawCache.rawCool,
      lastSetpointDelta: rawCache.limits ? rawCache.limits.delta : null,
    };
    for (const [key, value] of Object.entries(desired)) {
      if (this.getStoreValue(key) !== value) {
        await this.setStoreValue(key, value).catch(() => {});
      }
    }
  }

  async _emitStateTriggers(prevValues, nextValues, prevAlertsMap, nextAlerts) {
    const app = this.homey.app;
    const emitIfChanged = async (cap, cardId, buildTokens) => {
      if (!this.hasCapability(cap)) return;
      if (
        nextValues[cap] !== undefined
        && prevValues[cap] !== undefined
        && prevValues[cap] !== null
        && prevValues[cap] !== nextValues[cap]
      ) {
        await app.triggerDeviceFlow(cardId, this, buildTokens(nextValues[cap]));
      }
    };

    await emitIfChanged('target_temperature.heat', 'heat_setpoint_changed', (v) => ({ temperature: v }));
    await emitIfChanged('target_temperature.cool', 'cool_setpoint_changed', (v) => ({ temperature: v }));
    await emitIfChanged('venstar_hvac_state', 'hvac_state_changed', (v) => ({ state: v }));
    await emitIfChanged('venstar_active_stage', 'active_stage_changed', (v) => ({ stage: v }));
    await emitIfChanged('venstar_fan_mode', 'fan_mode_changed', (v) => ({ mode: v }));
    await emitIfChanged('venstar_fan_state', 'fan_state_changed', (v) => ({ running: v }));
    await emitIfChanged('venstar_schedule_enabled', 'schedule_enabled_changed', (v) => ({ enabled: v }));
    await emitIfChanged('venstar_schedule_part', 'schedule_part_changed', (v) => ({ period: v }));
    await emitIfChanged('venstar_away', 'away_mode_changed', (v) => ({ away: v }));
    await emitIfChanged('venstar_holiday', 'holiday_mode_changed', (v) => ({ holiday: v }));
    await emitIfChanged('venstar_override', 'override_state_changed', (v) => ({
      override: v,
      minutes_remaining: Number(nextValues.venstar_override_time || 0),
    }));
    await emitIfChanged('venstar_force_unocc', 'force_unocc_changed', (v) => ({ unoccupied: v }));
    await emitIfChanged('venstar_hum_active', 'hum_active_changed', (v) => ({ active: v }));
    await emitIfChanged('venstar_dehum_active', 'dehum_active_changed', (v) => ({ active: v }));
    await emitIfChanged('venstar_iaq', 'iaq_changed', (v) => ({ iaq: v }));

    for (const alert of nextAlerts) {
      if (prevAlertsMap.has(alert.key) && prevAlertsMap.get(alert.key) !== alert.active) {
        await app.triggerDeviceFlow('maintenance_alert_changed', this, {
          alert_name: alert.name,
          active: alert.active,
        });
      }
    }
  }

  async _syncDiagnosticSettings(rootInfo, info) {
    const current = this.getSettings();
    const updates = {};

    const desiredTempUnits = info.tempunits === 1 ? '1' : '0';
    if (current.temp_units !== desiredTempUnits) updates.temp_units = desiredTempUnits;

    const protocol = this.getStoreValue('protocol') || 'http';
    const host = this.getStoreValue('host') || '';
    const port = Number(this.getStoreValue('port')) || 80;
    const hostInfo = `${protocol}://${host}:${port}`;
    if (current.host_info !== hostInfo) updates.host_info = hostInfo;

    if (rootInfo && rootInfo.model && current.model_info !== String(rootInfo.model)) {
      updates.model_info = String(rootInfo.model);
    }
    if (rootInfo && rootInfo.firmware && current.firmware_info !== String(rootInfo.firmware)) {
      updates.firmware_info = String(rootInfo.firmware);
    }
    if (rootInfo && rootInfo.type) {
      const typeLabel = String(rootInfo.type).toLowerCase() === 'commercial' ? 'Commercial' : 'Residential';
      if (current.type_info !== typeLabel) updates.type_info = typeLabel;
    }
    const mac = normalizeMac(this.getStoreValue('mac'));
    if (mac) {
      const macFormatted = formatMacColon(mac);
      if (current.mac_info !== macFormatted) updates.mac_info = macFormatted;
    }

    if (Object.keys(updates).length > 0) {
      await this.setSettings(updates).catch(() => {});
    }
  }

  // --- Insights Daily Runtime Lifecycle ---

  async _initInsightsLogs() {
    if (!this.homey.insights) return;
    const shortId = sanitizeInsightsShortId(this._parentId);
    const heatId = `venstar_${shortId}_daily_heat_min`;
    const coolId = `venstar_${shortId}_daily_cool_min`;
    const name = this.getName();

    const translateTitle = (key, fallback) => {
      if (typeof this.homey.__ === 'function') {
        const translated = this.homey.__(key, { name });
        if (translated && translated !== key) return translated;
      }
      return fallback;
    };

    this._heatLog = await this._getOrCreateLog(heatId, {
      title: { en: translateTitle('insights.daily_heat_title', `${name} — Daily Heating Runtime`) },
      type: 'number',
      units: 'min',
      decimals: 0,
    });

    this._coolLog = await this._getOrCreateLog(coolId, {
      title: { en: translateTitle('insights.daily_cool_title', `${name} — Daily Cooling Runtime`) },
      type: 'number',
      units: 'min',
      decimals: 0,
    });
  }

  async _getOrCreateLog(id, options) {
    try {
      return await this.homey.insights.getLog(id);
    } catch {
      try {
        return await this.homey.insights.createLog(id, options);
      } catch (err) {
        this.error(`Failed to create Insights log ${id}:`, err.message);
        return null;
      }
    }
  }

  async _safeDeleteLog(logObj) {
    if (!logObj || !this.homey.insights) return;
    try {
      await this.homey.insights.deleteLog(logObj);
    } catch {
      // Ignore if already deleted
    }
  }

  async _handleRuntimes(runtimesPayload) {
    const summary = computeDailyRuntimes(runtimesPayload);
    if (!summary) return;

    const heatKey = `${summary.ts}:${summary.heatMinutes}`;
    if (this._heatLog && this._lastLoggedHeat !== heatKey) {
      this._lastLoggedHeat = heatKey;
      await this._heatLog.createEntry(summary.heatMinutes).catch(() => {});
    }

    const coolKey = `${summary.ts}:${summary.coolMinutes}`;
    if (this._coolLog && this._lastLoggedCool !== coolKey) {
      this._lastLoggedCool = coolKey;
      await this._coolLog.createEntry(summary.coolMinutes).catch(() => {});
    }
  }

  // --- SSDP Discovery & Rename-Proof DHCP Recovery ---

  onDiscoveryResult(discoveryResult) {
    if (!discoveryResult) return false;
    const headers = discoveryResult.headers || {};
    const parsedUsn = parseUsn(headers.usn || discoveryResult.id);
    const storedMac = normalizeMac(this.getStoreValue('mac'));

    if (storedMac && parsedUsn && parsedUsn.mac === storedMac) {
      return true;
    }

    // Safe opportunistic MAC binding for manual-IP thermostats: match host AND thermostat name.
    const storedHost = String(this.getStoreValue('host') || '').trim().toLowerCase();
    const discoveredHost = String(discoveryResult.address || '').trim().toLowerCase();
    if (!storedMac && storedHost && discoveredHost && storedHost === discoveredHost && parsedUsn && parsedUsn.mac) {
      const knownName = String((this.coordinator && this.coordinator.info && this.coordinator.info.name) || this.getName()).trim().toLowerCase();
      if (parsedUsn.name && parsedUsn.name.toLowerCase() === knownName) {
        this.setStoreValue('mac', parsedUsn.mac).catch(() => {});
        return true;
      }
    }

    return false;
  }

  onDiscoveryAvailable(discoveryResult) {
    this.handleDiscoveryUpdate(discoveryResult);
  }

  onDiscoveryAddressChanged(discoveryResult) {
    this.handleDiscoveryUpdate(discoveryResult);
  }

  handleDiscoveryUpdate(discoveryResult) {
    if (!discoveryResult || !this.coordinator) return;
    const headers = discoveryResult.headers || {};
    const loc = parseLocation(headers.location, discoveryResult.address);
    if (!loc) return;

    const currentHost = this.getStoreValue('host');
    const currentPort = Number(this.getStoreValue('port')) || 80;
    const currentProto = this.getStoreValue('protocol') || 'http';

    if (loc.host !== currentHost || loc.port !== currentPort || loc.protocol !== currentProto) {
      this.log(`SSDP address updated: ${currentProto}://${currentHost}:${currentPort} -> ${loc.protocol}://${loc.host}:${loc.port}`);
      this.setStoreValue('host', loc.host).catch(() => {});
      this.setStoreValue('port', loc.port).catch(() => {});
      this.setStoreValue('protocol', loc.protocol).catch(() => {});
      this.setSettings({ host_info: `${loc.protocol}://${loc.host}:${loc.port}` }).catch(() => {});
      this.coordinator.updateConnection({
        protocol: loc.protocol,
        host: loc.host,
        port: loc.port,
      });
    }
  }

  async applyRepairedConnection({ protocol, host, port, legacyTls, username, password, pin, rootInfo }) {
    await this.setStoreValue('protocol', protocol);
    await this.setStoreValue('host', host);
    await this.setStoreValue('port', port);
    await this.setStoreValue('legacyTls', Boolean(legacyTls));
    await this.setStoreValue('username', username);
    await this.setStoreValue('password', password);
    await this.setStoreValue('pin', pin);

    if (rootInfo && rootInfo.firmware) {
      await this.setStoreValue('firmware', String(rootInfo.firmware));
    }

    await this.setSettings({
      host_info: `${protocol}://${host}:${port}`,
    }).catch(() => {});

    this.coordinator.updateConnection({
      protocol,
      host,
      port,
      legacyTls,
      username,
      password,
      pin,
    });
  }

  async onRenamed(name) {
    if (this.coordinator) {
      this.coordinator.setThermostatName(name);
    }
  }

  async onSettings({ newSettings, changedKeys }) {
    try {
      if (changedKeys.includes('poll_interval')) {
        this.coordinator.setPollIntervalSeconds(newSettings.poll_interval);
      }
      if (changedKeys.includes('temp_units')) {
        const tempunits = newSettings.temp_units === '1' ? 1 : 0;
        await this.coordinator.writeSettings({ tempunits }, { isTempUnitsBarrier: true });
      }
    } catch (err) {
      throw localizeError(this.homey, err);
    }
  }

  async onUninit() {
    if (this._parentId && this.homey.app && this.homey.app.registry) {
      // App shutdown/restart: DO NOT orphan child sensors.
      this.homey.app.registry.unregisterThermostat(this._parentId, { orphan: false });
    }
  }

  async onDeleted() {
    if (this._parentId && this.homey.app && this.homey.app.registry) {
      // Explicit device deletion: mark child sensors orphaned immediately.
      this.homey.app.registry.unregisterThermostat(this._parentId, { orphan: true });
    }
    await this._safeDeleteLog(this._heatLog);
    await this._safeDeleteLog(this._coolLog);
  }
}

module.exports = ThermostatDevice;
