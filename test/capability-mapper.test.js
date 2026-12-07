'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  getAllowedModes,
  computeThermostatCapabilities,
  mapInfoToCapabilityValues,
  extractExternalSensors,
  computeDailyRuntimes,
  sanitizeInsightsShortId,
} = require('../lib/capability-mapper');
const { createProfileState } = require('./mock-venstar-server');

test('computeThermostatCapabilities adapts accurately across T7900, T8850, and T8900', () => {
  // T7900: Residential, away, hum + dehum, Air Filter/UV/Service alerts
  const t7900 = createProfileState('T7900');
  const cap7900 = computeThermostatCapabilities({
    rootInfo: t7900.root,
    info: t7900.info,
    sensors: t7900.sensors,
    alerts: t7900.alerts,
  });
  assert.ok(cap7900.capabilities.includes('venstar_away'));
  assert.ok(!cap7900.capabilities.includes('venstar_holiday'));
  assert.ok(cap7900.capabilities.includes('target_humidity.humidify'));
  assert.ok(cap7900.capabilities.includes('target_humidity.dehumidify'));
  assert.ok(cap7900.capabilities.includes('alarm_generic.air_filter'));
  assert.equal(cap7900.capabilitiesOptions.venstar_schedule_part.values[0].title.en, 'Morning');

  // T8850: Commercial, dehum ONLY (no hum_setpoint), commercial occupancy flags
  const t8850 = createProfileState('T8850');
  const cap8850 = computeThermostatCapabilities({
    rootInfo: t8850.root,
    info: t8850.info,
    sensors: t8850.sensors,
    alerts: t8850.alerts,
  });
  assert.ok(!cap8850.capabilities.includes('venstar_away'));
  assert.ok(cap8850.capabilities.includes('venstar_holiday'));
  assert.ok(cap8850.capabilities.includes('venstar_override'));
  assert.ok(cap8850.capabilities.includes('venstar_override_time'));
  assert.ok(cap8850.capabilities.includes('venstar_force_unocc'));
  assert.ok(!cap8850.capabilities.includes('target_humidity.humidify'));
  assert.ok(cap8850.capabilities.includes('target_humidity.dehumidify'));
  assert.equal(cap8850.capabilitiesOptions.venstar_schedule_part.values[0].title.en, 'Occupied 1');

  // T8900: Commercial, full hum + dehum, onboard CO2 + IAQ
  const t8900 = createProfileState('T8900');
  const cap8900 = computeThermostatCapabilities({
    rootInfo: t8900.root,
    info: t8900.info,
    sensors: t8900.sensors,
    alerts: t8900.alerts,
  });
  assert.ok(cap8900.capabilities.includes('target_humidity.humidify'));
  assert.ok(cap8900.capabilities.includes('target_humidity.dehumidify'));
  assert.ok(cap8900.capabilities.includes('measure_co2'));
  assert.ok(cap8900.capabilities.includes('venstar_iaq'));
});

test('availablemodes filters target_temperature sub-capabilities and thermostat_mode options', () => {
  assert.deepEqual(getAllowedModes(0), ['off', 'heat', 'cool', 'auto']);
  assert.deepEqual(getAllowedModes(1), ['off', 'heat', 'cool']);
  assert.deepEqual(getAllowedModes(2), ['off', 'heat']);
  assert.deepEqual(getAllowedModes(3), ['off', 'cool']);

  const t7900 = createProfileState('T7900');
  t7900.info.availablemodes = 2; // Heat only
  const heatOnly = computeThermostatCapabilities({ rootInfo: t7900.root, info: t7900.info });
  assert.ok(heatOnly.capabilities.includes('target_temperature.heat'));
  assert.ok(!heatOnly.capabilities.includes('target_temperature.cool'));
  assert.deepEqual(
    heatOnly.capabilitiesOptions.thermostat_mode.values.map((v) => v.id),
    ['off', 'heat'],
  );
});

test('extractExternalSensors excludes virtual/onboard entries and avoids multi-duct slot collisions', () => {
  const t8850 = createProfileState('T8850');
  const sensors = extractExternalSensors(t8850.sensors, 'mac:0023a73ab272', 0);
  // Excludes Thermostat and Space Temp; keeps Supply 1, Supply 2, Return with distinct slot IDs
  assert.equal(sensors.length, 3);
  const ids = sensors.map((s) => s.id);
  assert.equal(new Set(ids).size, 3);
  assert.ok(ids.includes('mac:0023a73ab272:slot:supply:supply_1'));
  assert.ok(ids.includes('mac:0023a73ab272:slot:supply:supply_2'));
  assert.ok(ids.includes('mac:0023a73ab272:slot:return:return'));

  // Wireless ACC-TSENWIFI sensor uses numeric :id: and includes battery + alarm_battery
  const t7900 = createProfileState('T7900');
  const t7900Sensors = extractExternalSensors(t7900.sensors, 'mac:aabbccddeeff', 0);
  const bedroom = t7900Sensors.find((s) => s.name === 'Master Bedroom');
  assert.equal(bedroom.id, 'mac:aabbccddeeff:id:6');
  assert.ok(bedroom.capabilities.includes('measure_battery'));
  assert.ok(bedroom.capabilities.includes('alarm_battery'));
  assert.equal(bedroom.values.alarm_battery, false);

  const outdoor = t7900Sensors.find((s) => s.name === 'Outdoor');
  assert.ok(!outdoor.capabilities.includes('measure_battery'));
});

test('computeDailyRuntimes sorts descending by ts, checks recency, and sums stages', () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    runtimes: [
      { ts: nowSec - 86400, heat1: 100, cool1: 50 },
      { ts: nowSec - 1800, heat1: 20, heat2: 10, aux1: 5, cool1: 30, cool2: 15 },
    ],
  };
  const summary = computeDailyRuntimes(payload, nowSec);
  assert.deepEqual(summary, {
    ts: nowSec - 1800,
    heatMinutes: 35,
    coolMinutes: 45,
  });

  // Stale (>36h old) returns null
  assert.equal(computeDailyRuntimes({ runtimes: [{ ts: nowSec - 48 * 3600, heat1: 10 }] }, nowSec), null);
  assert.equal(sanitizeInsightsShortId('mac:00:23:A7:3A:B2:72'), 'mac0023a73ab272');
});

test('mapInfoToCapabilityValues maps T8900 values and alerts accurately', () => {
  const t8900 = createProfileState('T8900');
  const mapped = mapInfoToCapabilityValues({
    rootInfo: t8900.root,
    info: t8900.info,
    sensors: t8900.sensors,
    alerts: t8900.alerts,
  });
  assert.equal(mapped.values.measure_temperature, 22);
  assert.equal(mapped.values['target_temperature.heat'], 20);
  assert.equal(mapped.values['target_temperature.cool'], 24);
  assert.equal(mapped.values.target_temperature, 22);
  assert.equal(mapped.values.measure_co2, 620);
  assert.equal(mapped.values.venstar_iaq, 38);
  assert.equal(mapped.values.measure_humidity, 46);
  assert.equal(mapped.values['target_humidity.humidify'], 0.4);
  assert.equal(mapped.values['target_humidity.dehumidify'], 0.55);
  assert.equal(mapped.values['alarm_generic.uv_lamp'], true);
  assert.equal(mapped.values.venstar_override, true);
  assert.equal(mapped.values.venstar_override_time, 45);
});
