'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseUsn,
  parseLocation,
  normalizeMac,
  formatMacColon,
} = require('../lib/ssdp-parser');

test('parseUsn extracts MAC across colortouch:ecp and venstar:thermostat:ecp formats and URL-encoded names', () => {
  const ct = parseUsn('colortouch:ecp:00:23:A7:3A:B2:72:name:Living%20Room:type:residential');
  assert.deepEqual(ct, {
    mac: '0023a73ab272',
    name: 'Living Room',
    type: 'residential',
  });

  const renamed = parseUsn('colortouch:ecp:00:23:a7:3a:b2:72:name:Renamed+Den:type:res');
  assert.equal(renamed.mac, '0023a73ab272');
  assert.equal(renamed.name, 'Renamed Den');
  assert.equal(renamed.type, 'residential');

  const vt = parseUsn('venstar:thermostat:ecp:0023a73ab272:name:Main%20Office:type:commercial');
  assert.deepEqual(vt, {
    mac: '0023a73ab272',
    name: 'Main Office',
    type: 'commercial',
  });

  assert.equal(parseUsn('uuid:unrelated-upnp-device'), null);
});

test('parseLocation parses HTTP, HTTPS, custom ports, and fallback addresses', () => {
  assert.deepEqual(parseLocation('http://192.168.1.50/'), {
    protocol: 'http',
    host: '192.168.1.50',
    port: 80,
  });

  assert.deepEqual(parseLocation('https://192.168.1.50:8443/'), {
    protocol: 'https',
    host: '192.168.1.50',
    port: 8443,
  });

  assert.deepEqual(parseLocation('https://thermostat.local/'), {
    protocol: 'https',
    host: 'thermostat.local',
    port: 443,
  });

  assert.deepEqual(parseLocation(null, '10.0.0.25'), {
    protocol: 'http',
    host: '10.0.0.25',
    port: 80,
  });
});

test('normalizeMac and formatMacColon normalize cleanly', () => {
  assert.equal(normalizeMac('00-23-A7-3A-B2-72'), '0023a73ab272');
  assert.equal(formatMacColon('0023a73ab272'), '00:23:A7:3A:B2:72');
  assert.equal(normalizeMac('not-a-mac'), null);
});
