'use strict';

const {
  resolveHardwareLimits,
  venstarToHomeyTemp,
  computeAutoDisplayTargetC,
  computeUiTempBounds,
  isValidTemperatureC,
  isValidHumidity,
  isValidCo2,
  isValidIaq,
  isValidBattery,
} = require('./temperature-math');

const MODE_TO_HOMEY = Object.freeze({
  0: 'off',
  1: 'heat',
  2: 'cool',
  3: 'auto',
});

const HOMEY_TO_MODE = Object.freeze({
  off: 0,
  heat: 1,
  cool: 2,
  auto: 3,
});

const STATE_TO_HOMEY = Object.freeze({
  0: 'idle',
  1: 'heating',
  2: 'cooling',
  3: 'lockout',
  4: 'error',
});

const FAN_TO_HOMEY = Object.freeze({
  0: 'auto',
  1: 'on',
});

const HOMEY_TO_FAN = Object.freeze({
  auto: 0,
  on: 1,
});

const SCHEDULE_PART_TO_HOMEY = Object.freeze({
  0: 'period_0',
  1: 'period_1',
  2: 'period_2',
  3: 'period_3',
  255: 'inactive',
});

const RESIDENTIAL_SCHEDULE_TITLES = Object.freeze([
  { id: 'period_0', title: { en: 'Morning' } },
  { id: 'period_1', title: { en: 'Day' } },
  { id: 'period_2', title: { en: 'Evening' } },
  { id: 'period_3', title: { en: 'Night' } },
  { id: 'inactive', title: { en: 'Inactive' } },
]);

const COMMERCIAL_SCHEDULE_TITLES = Object.freeze([
  { id: 'period_0', title: { en: 'Occupied 1' } },
  { id: 'period_1', title: { en: 'Occupied 2' } },
  { id: 'period_2', title: { en: 'Occupied 3' } },
  { id: 'period_3', title: { en: 'Unoccupied' } },
  { id: 'inactive', title: { en: 'Inactive' } },
]);

const MODE_OPTIONS = Object.freeze({
  off: { id: 'off', title: { en: 'Off' } },
  heat: { id: 'heat', title: { en: 'Heat' } },
  cool: { id: 'cool', title: { en: 'Cool' } },
  auto: { id: 'auto', title: { en: 'Auto' } },
});

const EXCLUDED_SENSOR_NAMES = new Set(['space temp', 'thermostat', 'local']);

function normalizeBool(val) {
  return val === true || val === 1 || val === '1';
}

function hasKey(obj, key) {
  return Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined && obj[key] !== null);
}

function slugify(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'sensor';
}

/**
 * Returns allowed Homey thermostat_mode IDs based on Venstar availablemodes.
 * 0 = All (off, heat, cool, auto)
 * 1 = Heat/Cool (off, heat, cool)
 * 2 = Heat only (off, heat)
 * 3 = Cool only (off, cool)
 *
 * @param {number|undefined} availableModes
 * @returns {string[]}
 */
function getAllowedModes(availableModes) {
  switch (availableModes) {
    case 1:
      return ['off', 'heat', 'cool'];
    case 2:
      return ['off', 'heat'];
    case 3:
      return ['off', 'cool'];
    case 0:
    default:
      return ['off', 'heat', 'cool', 'auto'];
  }
}

/**
 * Locates the onboard "Thermostat" (or "Space Temp" fallback) sensor entry in /query/sensors.
 *
 * @param {object|null} sensorsPayload
 * @returns {{ thermostatEntry: object|null, spaceEntry: object|null }}
 */
function findOnboardSensorEntries(sensorsPayload) {
  const list = sensorsPayload && Array.isArray(sensorsPayload.sensors) ? sensorsPayload.sensors : [];
  let thermostatEntry = null;
  let spaceEntry = null;

  for (const s of list) {
    if (!s || typeof s !== 'object') continue;
    const nameNorm = String(s.name || '').trim().toLowerCase();
    const typeNorm = String(s.type || '').trim().toLowerCase();
    if (!thermostatEntry && (typeNorm === 'thermostat' || nameNorm === 'thermostat' || nameNorm === 'local')) {
      thermostatEntry = s;
    } else if (!spaceEntry && nameNorm === 'space temp') {
      spaceEntry = s;
    }
  }

  return { thermostatEntry, spaceEntry };
}

/**
 * Maps an alert name from /query/alerts to a normalized key and Homey sub-capability ID.
 *
 * @param {string} name
 * @returns {{ key: string, capabilityId: string|null, displayName: string }}
 */
function classifyAlert(name) {
  const displayName = String(name || '').trim() || 'Alert';
  const norm = displayName.toLowerCase();
  if (norm.includes('air filter') || norm === 'filter') {
    return { key: 'air_filter', capabilityId: 'alarm_generic.air_filter', displayName };
  }
  if (norm.includes('uv lamp') || norm.includes('uv')) {
    return { key: 'uv_lamp', capabilityId: 'alarm_generic.uv_lamp', displayName };
  }
  if (norm.includes('service')) {
    return { key: 'service', capabilityId: 'alarm_generic.service', displayName };
  }
  return { key: slugify(displayName), capabilityId: null, displayName };
}

/**
 * Computes the complete hardware-accurate capabilities array and capabilitiesOptions
 * for a Venstar Thermostat device at pairing time or during runtime reconciliation.
 *
 * @param {{ rootInfo?: object, info?: object, sensors?: object, alerts?: object }} snapshot
 * @returns {{ capabilities: string[], capabilitiesOptions: object }}
 */
function computeThermostatCapabilities({ rootInfo = {}, info = {}, sensors = null, alerts = null } = {}) {
  const tempUnits = info.tempunits === 1 ? 1 : 0;
  const availableModes = typeof info.availablemodes === 'number' ? info.availablemodes : 0;
  const allowedModes = getAllowedModes(availableModes);
  const limits = resolveHardwareLimits(info, tempUnits);
  const deviceType = String(rootInfo.type || '').toLowerCase() === 'commercial' ? 'commercial' : 'residential';

  const capabilities = [
    'measure_temperature',
    'target_temperature',
  ];

  const capabilitiesOptions = {};

  const heatBounds = computeUiTempBounds(limits.heatMin, limits.heatMax, tempUnits);
  const coolBounds = computeUiTempBounds(limits.coolMin, limits.coolMax, tempUnits);
  const activeMode = MODE_TO_HOMEY[info.mode] || 'auto';

  if (activeMode === 'heat') {
    capabilitiesOptions.target_temperature = { ...heatBounds };
  } else if (activeMode === 'cool') {
    capabilitiesOptions.target_temperature = { ...coolBounds };
  } else {
    capabilitiesOptions.target_temperature = computeUiTempBounds(
      Math.min(limits.heatMin, limits.coolMin),
      Math.max(limits.heatMax, limits.coolMax),
      tempUnits,
    );
  }

  if (allowedModes.includes('heat')) {
    capabilities.push('target_temperature.heat');
    capabilitiesOptions['target_temperature.heat'] = {
      title: { en: 'Heat Setpoint' },
      ...heatBounds,
    };
  }

  if (allowedModes.includes('cool')) {
    capabilities.push('target_temperature.cool');
    capabilitiesOptions['target_temperature.cool'] = {
      title: { en: 'Cool Setpoint' },
      ...coolBounds,
    };
  }

  capabilities.push('thermostat_mode');
  capabilitiesOptions.thermostat_mode = {
    values: allowedModes.map((id) => MODE_OPTIONS[id]),
  };

  capabilities.push('venstar_fan_mode');
  capabilities.push('venstar_hvac_state');

  if (hasKey(info, 'activestage') && typeof info.activestage === 'number') {
    capabilities.push('venstar_active_stage');
  }

  capabilities.push('venstar_fan_state');
  capabilities.push('venstar_schedule_enabled');
  capabilities.push('venstar_schedule_part');
  capabilitiesOptions.venstar_schedule_part = {
    values: deviceType === 'commercial' ? COMMERCIAL_SCHEDULE_TITLES : RESIDENTIAL_SCHEDULE_TITLES,
  };

  if (deviceType === 'residential' && hasKey(info, 'away')) {
    capabilities.push('venstar_away');
  }

  if (deviceType === 'commercial') {
    if (hasKey(info, 'holiday')) capabilities.push('venstar_holiday');
    if (hasKey(info, 'override')) capabilities.push('venstar_override');
    if (hasKey(info, 'overridetime')) capabilities.push('venstar_override_time');
    if (hasKey(info, 'forceunocc')) capabilities.push('venstar_force_unocc');
  }

  const { thermostatEntry, spaceEntry } = findOnboardSensorEntries(sensors);
  const humCandidate = hasKey(info, 'hum')
    ? info.hum
    : (hasKey(thermostatEntry, 'hum') ? thermostatEntry.hum : (hasKey(spaceEntry, 'hum') ? spaceEntry.hum : null));

  if (isValidHumidity(humCandidate)) {
    capabilities.push('measure_humidity');
  }

  if (hasKey(info, 'hum_setpoint') && typeof info.hum_setpoint === 'number') {
    capabilities.push('target_humidity.humidify');
    capabilitiesOptions['target_humidity.humidify'] = {
      title: { en: 'Humidify Setpoint' },
      min: 0,
      max: 0.6,
      step: 0.01,
    };
  }

  if (hasKey(info, 'dehum_setpoint') && typeof info.dehum_setpoint === 'number') {
    capabilities.push('target_humidity.dehumidify');
    capabilitiesOptions['target_humidity.dehumidify'] = {
      title: { en: 'Dehumidify Setpoint' },
      min: 0.25,
      max: 0.99,
      step: 0.01,
    };
  }

  if (hasKey(info, 'hum_active')) {
    capabilities.push('venstar_hum_active');
  }

  if (hasKey(info, 'dehum_active')) {
    capabilities.push('venstar_dehum_active');
  }

  if (thermostatEntry && isValidCo2(thermostatEntry.co2)) {
    capabilities.push('measure_co2');
  }

  if (thermostatEntry && isValidIaq(thermostatEntry.iaq)) {
    capabilities.push('venstar_iaq');
  }

  const alertList = alerts && Array.isArray(alerts.alerts) ? alerts.alerts : [];
  const alertTitleMap = {
    'alarm_generic.air_filter': {
      title: { en: 'Air Filter Alert' },
      insightsTitleTrue: { en: 'Air filter needs replacement' },
      insightsTitleFalse: { en: 'Air filter OK' },
    },
    'alarm_generic.uv_lamp': {
      title: { en: 'UV Lamp Alert' },
      insightsTitleTrue: { en: 'UV lamp needs service' },
      insightsTitleFalse: { en: 'UV lamp OK' },
    },
    'alarm_generic.service': {
      title: { en: 'Service Alert' },
      insightsTitleTrue: { en: 'Service required' },
      insightsTitleFalse: { en: 'Service OK' },
    },
  };

  for (const alert of alertList) {
    if (!alert || !alert.name) continue;
    const classified = classifyAlert(alert.name);
    if (classified.capabilityId && !capabilities.includes(classified.capabilityId)) {
      capabilities.push(classified.capabilityId);
      capabilitiesOptions[classified.capabilityId] = alertTitleMap[classified.capabilityId];
    }
  }

  return { capabilities, capabilitiesOptions };
}

/**
 * Maps Venstar API payloads to normalized Homey capability values, raw setpoint cache, and alerts.
 *
 * @param {{ rootInfo?: object, info?: object, sensors?: object, alerts?: object }} snapshot
 * @returns {{ values: object, rawCache: object, alerts: Array<{ key: string, capabilityId: string|null, name: string, active: boolean }> }}
 */
function mapInfoToCapabilityValues({ rootInfo = {}, info = {}, sensors = null, alerts = null } = {}) {
  const tempUnits = info.tempunits === 1 ? 1 : 0;
  const limits = resolveHardwareLimits(info, tempUnits);
  const values = {};

  const spaceTempC = venstarToHomeyTemp(info.spacetemp, tempUnits, false);
  if (isValidTemperatureC(spaceTempC)) {
    values.measure_temperature = spaceTempC;
  }

  const heatC = venstarToHomeyTemp(info.heattemp, tempUnits, true);
  const coolC = venstarToHomeyTemp(info.cooltemp, tempUnits, true);
  const modeStr = MODE_TO_HOMEY[info.mode] || 'off';

  if (heatC !== null) values['target_temperature.heat'] = heatC;
  if (coolC !== null) values['target_temperature.cool'] = coolC;

  if (modeStr === 'heat' && heatC !== null) {
    values.target_temperature = heatC;
  } else if (modeStr === 'cool' && coolC !== null) {
    values.target_temperature = coolC;
  } else if (modeStr === 'auto') {
    const autoMid = computeAutoDisplayTargetC(info.heattemp, info.cooltemp, tempUnits);
    if (autoMid !== null) values.target_temperature = autoMid;
  } else {
    // Off mode: show heat setpoint if available, else cool setpoint.
    if (heatC !== null) values.target_temperature = heatC;
    else if (coolC !== null) values.target_temperature = coolC;
  }

  values.thermostat_mode = modeStr;
  values.venstar_fan_mode = FAN_TO_HOMEY[info.fan] || 'auto';
  values.venstar_hvac_state = STATE_TO_HOMEY[info.state] || 'idle';

  if (hasKey(info, 'activestage') && typeof info.activestage === 'number') {
    values.venstar_active_stage = Math.max(0, Math.min(4, Math.round(info.activestage)));
  }

  values.venstar_fan_state = normalizeBool(info.fanstate);
  values.venstar_schedule_enabled = normalizeBool(info.schedule);
  values.venstar_schedule_part = SCHEDULE_PART_TO_HOMEY[info.schedulepart] || 'inactive';

  const deviceType = String(rootInfo.type || '').toLowerCase() === 'commercial' ? 'commercial' : 'residential';
  if (deviceType === 'residential' && hasKey(info, 'away')) {
    values.venstar_away = normalizeBool(info.away);
  }
  if (deviceType === 'commercial') {
    if (hasKey(info, 'holiday')) values.venstar_holiday = normalizeBool(info.holiday);
    if (hasKey(info, 'override')) values.venstar_override = normalizeBool(info.override);
    if (hasKey(info, 'overridetime') && typeof info.overridetime === 'number') {
      values.venstar_override_time = Math.max(0, Math.min(1440, Math.round(info.overridetime)));
    }
    if (hasKey(info, 'forceunocc')) values.venstar_force_unocc = normalizeBool(info.forceunocc);
  }

  const { thermostatEntry, spaceEntry } = findOnboardSensorEntries(sensors);
  const humCandidate = hasKey(info, 'hum')
    ? info.hum
    : (hasKey(thermostatEntry, 'hum') ? thermostatEntry.hum : (hasKey(spaceEntry, 'hum') ? spaceEntry.hum : null));

  if (isValidHumidity(humCandidate)) {
    values.measure_humidity = Math.round(humCandidate);
  }
  if (hasKey(info, 'hum_setpoint') && isValidHumidity(info.hum_setpoint)) {
    values['target_humidity.humidify'] = Math.round(Math.max(0, Math.min(60, info.hum_setpoint))) / 100;
  }
  if (hasKey(info, 'dehum_setpoint') && isValidHumidity(info.dehum_setpoint)) {
    values['target_humidity.dehumidify'] = Math.round(Math.max(25, Math.min(99, info.dehum_setpoint))) / 100;
  }
  if (hasKey(info, 'hum_active')) {
    values.venstar_hum_active = normalizeBool(info.hum_active);
  }
  if (hasKey(info, 'dehum_active')) {
    values.venstar_dehum_active = normalizeBool(info.dehum_active);
  }
  if (thermostatEntry && isValidCo2(thermostatEntry.co2)) {
    values.measure_co2 = Math.round(thermostatEntry.co2);
  }
  if (thermostatEntry && isValidIaq(thermostatEntry.iaq)) {
    values.venstar_iaq = Math.round(thermostatEntry.iaq);
  }

  const parsedAlerts = [];
  const alertList = alerts && Array.isArray(alerts.alerts) ? alerts.alerts : [];
  for (const alert of alertList) {
    if (!alert || !alert.name) continue;
    const classified = classifyAlert(alert.name);
    const active = normalizeBool(alert.active);
    parsedAlerts.push({
      key: classified.key,
      capabilityId: classified.capabilityId,
      name: classified.displayName,
      active,
    });
    if (classified.capabilityId) {
      values[classified.capabilityId] = active;
    }
  }

  const rawCache = {
    tempUnits,
    rawHeat: typeof info.heattemp === 'number' ? info.heattemp : null,
    rawCool: typeof info.cooltemp === 'number' ? info.cooltemp : null,
    limits,
    mode: typeof info.mode === 'number' ? info.mode : 0,
    fan: typeof info.fan === 'number' ? info.fan : 0,
    availableModes: typeof info.availablemodes === 'number' ? info.availablemodes : 0,
    away: normalizeBool(info.away),
    schedule: normalizeBool(info.schedule),
    deviceType,
  };

  return { values, rawCache, alerts: parsedAlerts };
}

/**
 * Extracts all external (non-onboard, non-virtual) sensors from /query/sensors
 * with deterministic collision-free IDs and sanity-validated capability values.
 *
 * @param {object|null} sensorsPayload
 * @param {string} parentId
 * @param {0|1} tempUnits
 * @returns {Array<object>}
 */
function extractExternalSensors(sensorsPayload, parentId, tempUnits = 0) {
  const list = sensorsPayload && Array.isArray(sensorsPayload.sensors) ? sensorsPayload.sensors : [];
  const results = [];
  const seenIds = new Set();

  for (const sensor of list) {
    if (!sensor || typeof sensor !== 'object') continue;
    const nameRaw = String(sensor.name || '').trim();
    const nameNorm = nameRaw.toLowerCase();
    const typeRaw = String(sensor.type || '').trim();
    const typeNorm = typeRaw.toLowerCase();

    // Exclude virtual "Space Temp" and onboard "Thermostat"/"Local" from sensor driver.
    if (typeNorm === 'thermostat' || EXCLUDED_SENSOR_NAMES.has(nameNorm)) {
      continue;
    }

    const hasNumericId = typeof sensor.id === 'number' && Number.isFinite(sensor.id);
    let matchType;
    let sensorId = null;
    let slotKey = null;
    let id;

    if (hasNumericId) {
      matchType = 'id';
      sensorId = sensor.id;
      id = `${parentId}:id:${sensor.id}`;
    } else {
      matchType = 'slot';
      const nameSlug = slugify(nameRaw || 'auxiliary');
      slotKey = typeRaw ? `${slugify(typeRaw)}:${nameSlug}` : nameSlug;
      id = `${parentId}:slot:${slotKey}`;
    }

    // Disambiguate rare duplicate sensor names without numeric IDs.
    if (seenIds.has(id)) {
      let suffix = 2;
      while (seenIds.has(`${id}_${suffix}`)) suffix += 1;
      id = `${id}_${suffix}`;
      if (slotKey) slotKey = `${slotKey}_${suffix}`;
    }
    seenIds.add(id);

    const capabilities = [];
    const values = {};

    const tempC = venstarToHomeyTemp(sensor.temp, tempUnits, false);
    if (isValidTemperatureC(tempC)) {
      capabilities.push('measure_temperature');
      values.measure_temperature = tempC;
    }

    if (isValidHumidity(sensor.hum)) {
      capabilities.push('measure_humidity');
      values.measure_humidity = Math.round(sensor.hum);
    }

    if (isValidBattery(sensor.battery)) {
      capabilities.push('measure_battery');
      capabilities.push('alarm_battery');
      values.measure_battery = Math.round(sensor.battery);
      values.alarm_battery = sensor.battery <= 20;
    }

    if (isValidCo2(sensor.co2)) {
      capabilities.push('measure_co2');
      values.measure_co2 = Math.round(sensor.co2);
    }

    if (isValidIaq(sensor.iaq)) {
      capabilities.push('venstar_iaq');
      values.venstar_iaq = Math.round(sensor.iaq);
    }

    results.push({
      id,
      parentId,
      matchType,
      sensorId,
      slotKey,
      name: nameRaw || typeRaw || `Sensor ${sensorId || ''}`.trim(),
      type: typeRaw || (hasNumericId ? 'Remote' : 'Auxiliary'),
      capabilities,
      values,
      valid: capabilities.length > 0,
    });
  }

  return results;
}

/**
 * Extracts daily aggregated heating and cooling runtime minutes from /query/runtimes.
 *
 * @param {object|null} runtimesPayload
 * @param {number} [nowSec=Math.floor(Date.now() / 1000)]
 * @returns {{ ts: number, heatMinutes: number, coolMinutes: number }|null}
 */
function computeDailyRuntimes(runtimesPayload, nowSec = Math.floor(Date.now() / 1000)) {
  const list = runtimesPayload && Array.isArray(runtimesPayload.runtimes)
    ? runtimesPayload.runtimes
    : [];
  if (list.length === 0) return null;

  const validEntries = list
    .filter((entry) => entry && typeof entry.ts === 'number' && Number.isFinite(entry.ts))
    .sort((a, b) => b.ts - a.ts);

  if (validEntries.length === 0) return null;
  const latest = validEntries[0];

  // Recency window (<= 36h) avoids timezone/UTC-midnight mismatch while skipping stale historical-only arrays.
  if (Math.abs(nowSec - latest.ts) > 36 * 3600) {
    return null;
  }

  const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  const heatMinutes = Math.round(num(latest.heat1) + num(latest.heat2) + num(latest.aux1) + num(latest.aux2));
  const coolMinutes = Math.round(num(latest.cool1) + num(latest.cool2));

  return {
    ts: latest.ts,
    heatMinutes,
    coolMinutes,
  };
}

/**
 * Sanitizes a Homey device data.id into a valid Homey Insights log ID fragment.
 *
 * @param {string} deviceDataId
 * @returns {string}
 */
function sanitizeInsightsShortId(deviceDataId) {
  return String(deviceDataId || 'device')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase()
    .slice(0, 16) || 'device';
}

module.exports = {
  MODE_TO_HOMEY,
  HOMEY_TO_MODE,
  STATE_TO_HOMEY,
  FAN_TO_HOMEY,
  HOMEY_TO_FAN,
  SCHEDULE_PART_TO_HOMEY,
  RESIDENTIAL_SCHEDULE_TITLES,
  COMMERCIAL_SCHEDULE_TITLES,
  normalizeBool,
  getAllowedModes,
  findOnboardSensorEntries,
  classifyAlert,
  computeThermostatCapabilities,
  mapInfoToCapabilityValues,
  extractExternalSensors,
  computeDailyRuntimes,
  sanitizeInsightsShortId,
};
