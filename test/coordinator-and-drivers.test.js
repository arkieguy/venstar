'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  installHomeyMock,
  createMockHomey,
  MockDiscoveryResult,
  MockPairSession,
} = require('./helpers/mock-homey');

installHomeyMock();

const VenstarApp = require('../app');
const ThermostatDriver = require('../drivers/thermostat/driver');
const ThermostatDevice = require('../drivers/thermostat/device');
const SensorDriver = require('../drivers/sensor/driver');
const SensorDevice = require('../drivers/sensor/device');
const { VenstarCoordinator, BACKOFF_STEPS_MS, OFFLINE_FAILURE_THRESHOLD } = require('../lib/venstar-coordinator');
const { VenstarNetworkError } = require('../lib/errors');
const { MockVenstarServer } = require('./mock-venstar-server');

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await wait(15);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

test('End-to-end T7900 pairing, late-binding SensorDevice boot order, dual-setpoint Auto control, Flow cards, Insights, and delete-vs-uninit orphan behavior', async (t) => {
  const server = new MockVenstarServer({ profile: 'T7900' });
  const port = await server.start();
  t.after(() => server.stop());

  const homey = createMockHomey();
  const app = new VenstarApp(homey);
  await app.onInit();
  t.after(() => app.onUninit());

  const thermoDriver = new ThermostatDriver(homey, { discoveryStrategyId: 'venstar-ecp' });
  await thermoDriver.onInit();

  const sensorDriver = new SensorDriver(homey);
  await sensorDriver.onInit();

  // 1. Sensor pairing before any thermostat is paired throws localized error
  await assert.rejects(() => sensorDriver.onPairListDevices(), /Pair a Venstar Thermostat first/i);

  // 2. Pair T7900 via SSDP discovery + pair session
  const primaryStrategy = homey.discovery.getStrategy('venstar-ecp');
  primaryStrategy.addResult(new MockDiscoveryResult({
    id: 'colortouch:ecp:00:23:a7:3a:b2:72:name:Living%20Room:type:residential',
    address: '127.0.0.1',
    headers: {
      usn: 'colortouch:ecp:00:23:a7:3a:b2:72:name:Living%20Room:type:residential',
      location: `http://127.0.0.1:${port}/`,
    },
  }));

  const pairSession = new MockPairSession();
  await thermoDriver.onPair(pairSession);

  const discovered = await pairSession.emit('list_discovered');
  assert.equal(discovered.length, 1);
  assert.equal(discovered[0].mac, '0023a73ab272');

  const probe = await pairSession.emit('probe_connection', {
    mac: discovered[0].mac,
    name: discovered[0].name,
    protocol: discovered[0].protocol,
    host: discovered[0].host,
    port: discovered[0].port,
  });
  assert.equal(probe.ok, true);
  assert.equal(probe.needsCredentialsView, false);

  const thermoDescriptor = await pairSession.emit('create_device_descriptor', {});
  assert.equal(thermoDescriptor.data.id, 'mac:0023a73ab272');
  assert.ok(thermoDescriptor.capabilities.includes('venstar_away'));
  assert.ok(thermoDescriptor.capabilities.includes('target_humidity.humidify'));
  assert.ok(thermoDescriptor.capabilities.includes('target_humidity.dehumidify'));

  // 3. Boot SensorDevice BEFORE ThermostatDevice (verifies late-binding registry!)
  const bedroomSensorDesc = {
    name: 'Living Room — Master Bedroom',
    data: {
      id: 'mac:0023a73ab272:id:6',
      parentId: 'mac:0023a73ab272',
      matchType: 'id',
      sensorId: 6,
      slotKey: null,
    },
    capabilities: ['measure_temperature', 'measure_humidity', 'measure_battery', 'alarm_battery'],
    store: { sensorName: 'Master Bedroom', sensorType: 'Remote' },
    settings: {},
  };
  const sensorDevice = new SensorDevice(homey, bedroomSensorDesc);
  sensorDriver.addDeviceInstance(sensorDevice);
  await sensorDevice.onInit();

  // Now initialize ThermostatDevice
  const thermoDevice = new ThermostatDevice(homey, thermoDescriptor);
  thermoDriver.addDeviceInstance(thermoDevice);
  await thermoDevice.onInit();
  thermoDevice.coordinator.start(0);

  // Wait for initial fast + slow poll hydration
  await waitFor(() => thermoDevice.getCapabilityValue('measure_temperature') !== null);
  await waitFor(() => thermoDevice.getCapabilityValue('alarm_generic.air_filter') !== null);
  await waitFor(() => sensorDevice.getCapabilityValue('measure_temperature') !== null);

  assert.equal(thermoDevice.getCapabilityValue('measure_temperature'), 21.7); // 71°F -> 21.7°C
  assert.equal(thermoDevice.getCapabilityValue('target_temperature.heat'), 20); // 68°F -> 20.0°C
  assert.equal(thermoDevice.getCapabilityValue('target_temperature.cool'), 23.5); // 74°F -> 23.5°C
  assert.equal(thermoDevice.getCapabilityValue('alarm_generic.air_filter'), true);
  assert.equal(sensorDevice.getCapabilityValue('measure_temperature'), 21.1); // 70°F -> 21.1°C
  assert.equal(sensorDevice.getCapabilityValue('measure_battery'), 95);
  assert.equal(server.maxConcurrentSeen, 1);

  // Verify daily runtime Insights logs created and populated
  const heatLog = homey.insights._logs.get('venstar_mac0023a73ab272_daily_heat_min');
  const coolLog = homey.insights._logs.get('venstar_mac0023a73ab272_daily_cool_min');
  assert.ok(heatLog);
  assert.ok(coolLog);
  await waitFor(() => heatLog.entries.length > 0);
  assert.equal(heatLog.entries[0], 70); // heat1(50) + heat2(15) + aux1(5)
  assert.equal(coolLog.entries[0], 0);

  // 4. Sensor pairing lists only unpaired Outdoor sensor (Master Bedroom already paired)
  const unpairedSensors = await sensorDriver.onPairListDevices();
  assert.equal(unpairedSensors.length, 1);
  assert.equal(unpairedSensors[0].name, 'Living Room — Outdoor');

  // 5. Dual-setpoint heat edit encroaching on cool pushes cool up automatically and fires heat/cool setpoint triggers
  const heatTrigger = homey.flow.getDeviceTriggerCard('heat_setpoint_changed');
  const coolTrigger = homey.flow.getDeviceTriggerCard('cool_setpoint_changed');
  assert.equal(heatTrigger.triggered.length, 0);
  assert.equal(coolTrigger.triggered.length, 0);

  await thermoDevice.triggerCapabilityListener('target_temperature.heat', 22.5); // 73°F -> pushes cool to 76°F
  assert.equal(server.state.info.heattemp, 73);
  assert.equal(server.state.info.cooltemp, 76);
  await waitFor(() => heatTrigger.triggered.length === 1 && coolTrigger.triggered.length === 1);
  assert.equal(heatTrigger.triggered[0].tokens.temperature, 23); // 73°F -> 23.0°C
  assert.equal(coolTrigger.triggered[0].tokens.temperature, 24.5); // 76°F -> 24.5°C

  // Verify target_humidity 0..1 fractional slider <-> Venstar 0..100 integer % conversion
  assert.equal(thermoDevice.getCapabilityValue('target_humidity.humidify'), 0.4);
  await thermoDevice.triggerCapabilityListener('target_humidity.humidify', 0.45);
  assert.equal(server.state.info.hum_setpoint, 45);
  assert.equal(thermoDevice.getCapabilityValue('target_humidity.humidify'), 0.45);

  // 6. Flow condition & action cards
  const hvacIsHeating = await homey.flow.getConditionCard('hvac_state_is').run({ device: thermoDevice, state: 'heating' });
  assert.equal(hvacIsHeating, true);

  const filterAlertActive = await homey.flow.getConditionCard('maintenance_alert_is_active').run({ device: thermoDevice, alert: 'air_filter' });
  assert.equal(filterAlertActive, true);

  await homey.flow.getActionCard('set_heat_cool_setpoints').run({
    device: thermoDevice,
    heat_temp: 19,
    cool_temp: 24,
    switch_to_auto: true,
  });
  assert.equal(server.state.info.mode, 3);
  assert.equal(server.state.info.heattemp, 66);
  assert.equal(server.state.info.cooltemp, 75);

  await homey.flow.getActionCard('set_away_mode').run({ device: thermoDevice, away: 'away' });
  assert.equal(server.state.info.away, 1);
  assert.equal(thermoDevice.getCapabilityValue('venstar_away'), true);

  // Away lockout blocks setpoint write cleanly without marking offline
  await assert.rejects(
    () => thermoDevice.triggerCapabilityListener('target_temperature.heat', 21),
    /Away mode/i,
  );
  assert.equal(thermoDevice.getAvailable(), true);

  await homey.flow.getActionCard('set_away_mode').run({ device: thermoDevice, away: 'home' });

  // 7. temp_units barrier updates BOTH info AND sensors atomically (Fahrenheit -> Celsius)
  await thermoDevice.onSettings({ newSettings: { temp_units: '1' }, changedKeys: ['temp_units'] });
  assert.equal(server.state.info.tempunits, 1);
  assert.equal(sensorDevice.getCapabilityValue('measure_temperature'), 21.1);

  // 8. State transition emits custom Flow trigger (not fired on boot hydration)
  const hvacTrigger = homey.flow.getDeviceTriggerCard('hvac_state_changed');
  assert.equal(hvacTrigger.triggered.length, 0);
  server.state.info.state = 2; // cooling
  await thermoDevice.refreshNow({ includeSlow: false });
  assert.equal(hvacTrigger.triggered.length, 1);
  assert.equal(hvacTrigger.triggered[0].tokens.state, 'cooling');

  // 9. SSDP rename + IP change recovery via onDiscoveryResult + onDiscoveryAvailable
  const renamedResult = new MockDiscoveryResult({
    id: 'colortouch:ecp:00:23:a7:3a:b2:72:name:Renamed%20Room:type:residential',
    address: '127.0.0.1',
    headers: {
      usn: 'colortouch:ecp:00:23:a7:3a:b2:72:name:Renamed%20Room:type:residential',
      location: `http://127.0.0.1:${port}/`,
    },
  });
  assert.equal(thermoDevice.onDiscoveryResult(renamedResult), true);
  thermoDevice.onDiscoveryAvailable(renamedResult);

  // 10. onUninit (app restart) does NOT orphan child sensor; onDeleted DOES orphan child sensor & deletes Insights logs
  await thermoDevice.onUninit();
  assert.equal(sensorDevice.getAvailable(), true);

  // Re-init and then delete parent thermostat
  await thermoDevice.onInit();
  await thermoDevice.onDeleted();
  assert.equal(sensorDevice.getAvailable(), false);
  assert.match(sensorDevice.getUnavailableReason(), /Parent Venstar thermostat was removed/i);
  assert.equal(homey.insights._logs.size, 0);

  await sensorDevice.onDeleted();
});

test('T8900 HTTPS Digest + Screenlock PIN pairing, Repair credential clearing, sensor 3-poll dropout debounce, and IAQ trigger', async (t) => {
  const server = new MockVenstarServer({
    profile: 'T8900',
    https: true,
    auth: 'digest',
    username: 'admin',
    password: 'pw1',
    pin: '1234',
  });
  const port = await server.start();
  t.after(() => server.stop());

  const homey = createMockHomey();
  const app = new VenstarApp(homey);
  await app.onInit();
  t.after(() => app.onUninit());

  const thermoDriver = new ThermostatDriver(homey, { discoveryStrategyId: 'venstar-ecp' });
  await thermoDriver.onInit();

  // Manual IP pairing with auth + Screenlock PIN validation
  const pairSession = new MockPairSession();
  await thermoDriver.onPair(pairSession);

  const probe = await pairSession.emit('probe_connection', {
    host: '127.0.0.1',
    protocol: 'https',
    port,
  });
  assert.equal(probe.authRequired, true);
  assert.equal(probe.needsCredentialsView, true);

  // Wrong PIN fails live verification
  await assert.rejects(
    () => pairSession.emit('verify_credentials', { username: 'admin', password: 'pw1', pin: '0000' }),
    /Screenlock PIN/i,
  );

  // Valid credentials + PIN pass live verification
  const verified = await pairSession.emit('verify_credentials', { username: 'admin', password: 'pw1', pin: '1234' });
  assert.equal(verified.ok, true);

  const desc = await pairSession.emit('create_device_descriptor', {});
  assert.match(desc.data.id, /^manual:/);
  assert.ok(desc.capabilities.includes('venstar_holiday'));
  assert.ok(desc.capabilities.includes('measure_co2'));
  assert.ok(desc.capabilities.includes('venstar_iaq'));

  const thermoDevice = new ThermostatDevice(homey, desc);
  thermoDriver.addDeviceInstance(thermoDevice);
  await thermoDevice.onInit();
  await thermoDevice.refreshNow({ includeSlow: true });

  // Pair wireless Boardroom East sensor
  const sensorDriver = new SensorDriver(homey);
  const sensorCandidates = await sensorDriver.onPairListDevices();
  const boardroomDesc = sensorCandidates.find((s) => s.name.includes('Boardroom East'));
  assert.ok(boardroomDesc);
  assert.ok(boardroomDesc.capabilities.includes('venstar_iaq'));

  const sensorDevice = new SensorDevice(homey, boardroomDesc);
  await sensorDevice.onInit();
  await waitFor(() => sensorDevice.getCapabilityValue('venstar_iaq') !== null);
  assert.equal(sensorDevice.getCapabilityValue('venstar_iaq'), 32);

  // IAQ change fires unified iaq_changed trigger on SensorDevice
  const iaqTrigger = homey.flow.getDeviceTriggerCard('iaq_changed');
  server.state.sensors.sensors.find((s) => s.id === 12).iaq = 75;
  await sensorDevice.refresh();
  await waitFor(() => sensorDevice.getCapabilityValue('venstar_iaq') === 75);
  assert.equal(sensorDevice.getCapabilityValue('venstar_iaq'), 75);
  await waitFor(() => iaqTrigger.triggered.length === 1);
  assert.equal(iaqTrigger.triggered[0].tokens.iaq, 75);

  // Sensor dropout debounces across 3 missed polls (does NOT flap on 1 or 2 missed polls)
  server.state.sensors.sensors = server.state.sensors.sensors.filter((s) => s.id !== 12);
  await thermoDevice.refreshNow({ includeSlow: false });
  await wait(20);
  assert.equal(sensorDevice.getAvailable(), true);
  await thermoDevice.refreshNow({ includeSlow: false });
  await wait(20);
  assert.equal(sensorDevice.getAvailable(), true);
  await thermoDevice.refreshNow({ includeSlow: false });
  await waitFor(() => sensorDevice.getAvailable() === false);
  assert.equal(sensorDevice.getAvailable(), false);

  // Repair flow clears saved PIN when Screenlock is disabled on thermostat
  server.pin = '';
  const repairSession = new MockPairSession();
  await thermoDriver.onRepair(repairSession, thermoDevice);
  const currentCfg = await repairSession.emit('get_current_config');
  assert.equal(currentCfg.hasPassword, true);
  assert.equal(currentCfg.hasPin, true);
  assert.equal(currentCfg.password, undefined);

  await repairSession.emit('probe_and_save', {
    host: '127.0.0.1',
    protocol: 'https',
    port,
    legacyTls: false,
    username: 'admin',
    password: '',
    clearPassword: false,
    pin: '',
    clearPin: true,
  });
  assert.equal(thermoDevice.getStoreValue('pin'), '');
  assert.equal(thermoDevice.getStoreValue('password'), 'pw1');

  await thermoDevice.onDeleted();
  await sensorDevice.onDeleted();
});

test('Multi-capability batch precedence handles off -> heat + target_temperature in one batch', async (t) => {
  const server = new MockVenstarServer({ profile: 'T8850' });
  server.state.info.mode = 0; // off
  const port = await server.start();
  t.after(() => server.stop());

  const homey = createMockHomey();
  const app = new VenstarApp(homey);
  await app.onInit();
  t.after(() => app.onUninit());

  const thermoDriver = new ThermostatDriver(homey, { discoveryStrategyId: 'venstar-ecp' });
  const pairSession = new MockPairSession();
  await thermoDriver.onPair(pairSession);
  await pairSession.emit('probe_connection', { host: '127.0.0.1', protocol: 'http', port });
  const desc = await pairSession.emit('create_device_descriptor', {});

  const thermoDevice = new ThermostatDevice(homey, desc);
  await thermoDevice.onInit();
  await thermoDevice.refreshNow({ includeSlow: false });

  // Direct target_temperature while off rejects
  await assert.rejects(
    () => thermoDevice.triggerCapabilityListener('target_temperature', 21),
    /Thermostat is Off/i,
  );

  // Batch with thermostat_mode='heat' AND target_temperature=21 evaluates target_temperature against nextMode ('heat')!
  await thermoDevice.triggerMultipleCapabilityListeners({
    thermostat_mode: 'heat',
    target_temperature: 21,
  });
  assert.equal(server.state.info.mode, 1);
  assert.equal(server.state.info.heattemp, 70);

  await thermoDevice.onDeleted();
});

test('VenstarCoordinator bumps writeEpoch synchronously to suppress stale in-flight polls and keeps polling after backoff cancellation', async () => {
  let releaseStalePoll;
  let infoCalls = 0;
  let postCalls = 0;

  const stubClient = {
    getRoot: async () => ({ api_ver: 9, type: 'residential', model: 'COLORTOUCH', firmware: '6.10' }),
    getInfo: async () => {
      infoCalls += 1;
      if (infoCalls === 1) {
        // First call is the slow in-flight poll returning stale heat=68
        await new Promise((resolve) => { releaseStalePoll = resolve; });
        return { mode: 1, fan: 0, tempunits: 0, heattemp: 68, cooltemp: 74, availablemodes: 0, away: 0 };
      }
      // Confirmation poll after write returns updated heat=72
      return { mode: 1, fan: 0, tempunits: 0, heattemp: 72, cooltemp: 74, availablemodes: 0, away: 0 };
    },
    getSensors: async () => ({ sensors: [] }),
    postControl: async () => {
      postCalls += 1;
      return { success: true };
    },
    postSettings: async () => ({ success: true }),
    destroy: () => {},
    getConfig: () => ({}),
    updateConfig: () => {},
  };

  const coord = new VenstarCoordinator('test:1', {
    client: stubClient,
    pollIntervalMs: 15000,
  });

  const emittedHeatTemps = [];
  coord.on('info', ({ info }) => emittedHeatTemps.push(info.heattemp));

  // Start an in-flight fast poll
  const stalePollPromise = coord.enqueue('low', () => coord._executeFastPoll({ includeSlow: false }));
  await waitFor(() => typeof releaseStalePoll === 'function');

  // Queue a user write while the fast poll is still in flight; _writeEpoch increments synchronously
  const writePromise = coord.writeControl(() => ({
    payload: { mode: 1, fan: 0, heattemp: 72, cooltemp: 74 },
    isSetpointEdit: true,
    targetModeStr: 'heat',
  }));

  // Now let the stale poll finish; it must NOT emit stale heat=68
  releaseStalePoll();
  await stalePollPromise;
  await writePromise;

  assert.equal(postCalls, 1);
  assert.deepEqual(emittedHeatTemps, [72]);
  coord.stop();

  // Verify backoff threshold (>= 3 failures) and timer rescheduling on failed refresh / write during backoff
  let failNetwork = true;
  const flakyClient = {
    getRoot: async () => {
      if (failNetwork) throw new VenstarNetworkError('offline');
      return { api_ver: 9, type: 'residential', model: 'COLORTOUCH', firmware: '6.10' };
    },
    getInfo: async () => {
      if (failNetwork) throw new VenstarNetworkError('offline');
      return { mode: 1, fan: 0, tempunits: 0, heattemp: 70, cooltemp: 74, availablemodes: 0, away: 0 };
    },
    getSensors: async () => ({ sensors: [] }),
    postSettings: async () => {
      if (failNetwork) throw new VenstarNetworkError('offline');
      return { success: true };
    },
    destroy: () => {},
    getConfig: () => ({}),
    updateConfig: () => {},
  };

  const backoffCoord = new VenstarCoordinator('test:backoff', {
    client: flakyClient,
    pollIntervalMs: 15000,
  });

  // Failure 1 & 2: stays available, keeps normal pollIntervalMs (15000)
  await assert.rejects(() => backoffCoord.refreshNow({ includeSlow: false }), VenstarNetworkError);
  assert.equal(backoffCoord.available, true);
  assert.equal(backoffCoord._getNextPollDelayMs(), 15000);
  assert.ok(backoffCoord._fastTimer, 'fast timer must stay scheduled after failed refreshNow');

  await assert.rejects(() => backoffCoord.refreshNow({ includeSlow: false }), VenstarNetworkError);
  assert.equal(backoffCoord.available, true);
  assert.equal(backoffCoord._getNextPollDelayMs(), 15000);

  // Failure 3 (OFFLINE_FAILURE_THRESHOLD): becomes unavailable and starts at BACKOFF_STEPS_MS[0] (30000)
  assert.equal(OFFLINE_FAILURE_THRESHOLD, 3);
  await assert.rejects(() => backoffCoord.refreshNow({ includeSlow: false }), VenstarNetworkError);
  assert.equal(backoffCoord.available, false);
  assert.equal(backoffCoord._getNextPollDelayMs(), BACKOFF_STEPS_MS[0]);
  assert.ok(backoffCoord._fastTimer, 'backoff timer must be scheduled');

  // Calling writeSettings during backoff cancels old timer and reschedules backoff timer in finally even on failure
  await assert.rejects(() => backoffCoord.writeSettings({ schedule: 1 }), VenstarNetworkError);
  assert.equal(backoffCoord._getNextPollDelayMs(), BACKOFF_STEPS_MS[1]);
  assert.ok(backoffCoord._fastTimer, 'polling must not halt after failed writeSettings during backoff');

  // Recovering via writeSettings resets failures and keeps normal poll timer running
  failNetwork = false;
  await backoffCoord.writeSettings({ schedule: 1 });
  assert.equal(backoffCoord.available, true);
  assert.equal(backoffCoord._getNextPollDelayMs(), 15000);
  assert.ok(backoffCoord._fastTimer, 'polling must continue after successful writeSettings recovery');

  backoffCoord.stop();
});

test('Single-mode thermostat clamps hardware min/max, persists store runtime cache, and sensor pairing returns [] when all sensors are paired', async (t) => {
  const server = new MockVenstarServer({ profile: 'T7900' });
  // Heat-only firmware without cooltemp field
  server.state.info.availablemodes = 2;
  server.state.info.mode = 1;
  server.state.info.heattemp = 68;
  server.state.info.heattempmin = 45;
  server.state.info.heattempmax = 80;
  delete server.state.info.cooltemp;

  const port = await server.start();
  t.after(() => server.stop());

  const homey = createMockHomey();
  const app = new VenstarApp(homey);
  await app.onInit();
  t.after(() => app.onUninit());

  const thermoDriver = new ThermostatDriver(homey, { discoveryStrategyId: 'venstar-ecp' });
  const pairSession = new MockPairSession();
  await thermoDriver.onPair(pairSession);
  await pairSession.emit('probe_connection', { host: '127.0.0.1', protocol: 'http', port });
  const desc = await pairSession.emit('create_device_descriptor', {});

  assert.equal(desc.store.lastKnownTempUnits, 0);
  assert.equal(desc.store.lastRawHeatTemp, 68);
  assert.equal(desc.store.lastRawCoolTemp, null);
  assert.equal(desc.store.lastSetpointDelta, 3);

  const thermoDevice = new ThermostatDevice(homey, desc);
  thermoDriver.addDeviceInstance(thermoDevice);
  await thermoDevice.onInit();
  await thermoDevice.refreshNow({ includeSlow: false });

  // Attempt to set 35°C (95°F) on Heat-only unit with heattempmax=80°F -> clamped to 80°F
  await thermoDevice.triggerCapabilityListener('target_temperature', 35);
  assert.equal(server.state.info.heattemp, 80);
  await waitFor(() => thermoDevice.getStoreValue('lastRawHeatTemp') === 80);
  assert.equal(thermoDevice.getStoreValue('lastRawHeatTemp'), 80);

  // Localized Insights titles populated from locales/en.json
  const heatLog = homey.insights._logs.get(`venstar_${thermoDevice._parentId.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 16)}_daily_heat_min`);
  assert.ok(heatLog);
  assert.match(heatLog.options.title.en, /Daily Heating Runtime$/);

  // Pair all external sensors -> next onPairListDevices returns [] (not an error)
  const sensorDriver = new SensorDriver(homey);
  const initialSensors = await sensorDriver.onPairListDevices();
  assert.equal(initialSensors.length, 2);
  for (const s of initialSensors) {
    sensorDriver.addDeviceInstance(new SensorDevice(homey, s));
  }
  const afterAllPaired = await sensorDriver.onPairListDevices();
  assert.deepEqual(afterAllPaired, []);

  // When zero external sensors exist on thermostat at all -> throws localized error
  server.state.sensors.sensors = [{ name: 'Thermostat', temp: 71, hum: 45 }];
  await thermoDevice.refreshNow({ includeSlow: false });
  await assert.rejects(() => sensorDriver.onPairListDevices(), /No unpaired external Venstar sensors/i);

  await thermoDevice.onDeleted();
});
