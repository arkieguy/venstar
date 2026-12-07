'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { VenstarClient, classifyTlsError } = require('../lib/venstar-client');
const { VenstarAuthError, VenstarPinError, VenstarApiError, VenstarNetworkError } = require('../lib/errors');
const { MockVenstarServer } = require('./mock-venstar-server');

test('VenstarClient communicates over HTTP with Connection: close (keepAlive: false)', async (t) => {
  const server = new MockVenstarServer({ profile: 'T7900' });
  const port = await server.start();
  t.after(() => server.stop());

  const client = new VenstarClient({ protocol: 'http', host: '127.0.0.1', port });
  t.after(() => client.destroy());

  const root = await client.getRoot();
  assert.equal(root.model, 'T7900');
  assert.equal(root.type, 'residential');

  const info = await client.getInfo();
  assert.equal(info.spacetemp, 71);
  assert.equal(server.requests[0].headers.connection, 'close');
});

test('VenstarClient handles HTTPS self-signed + Digest auth + stale=true nonce rotation + Screenlock PIN', async (t) => {
  const server = new MockVenstarServer({
    profile: 'T8900',
    https: true,
    auth: 'digest',
    username: 'admin',
    password: 'StrongPassword!',
    pin: '4321',
  });
  const port = await server.start();
  t.after(() => server.stop());

  const client = new VenstarClient({
    protocol: 'https',
    host: '127.0.0.1',
    port,
    username: 'admin',
    password: 'StrongPassword!',
    pin: '4321',
  });
  t.after(() => client.destroy());

  const info1 = await client.getInfo();
  assert.equal(info1.name, 'Conference Room');

  // Rotate nonce with stale=true -> client retries automatically in 1 step
  server.rotateNonce(true);
  const info2 = await client.getInfo();
  assert.equal(info2.name, 'Conference Room');

  // Rotate nonce WITHOUT stale=true (thermostat reboot) -> client still recovers automatically
  server.rotateNonce(false);
  const res = await client.postSettings({ schedule: 0 });
  assert.equal(res.success, true);
  assert.equal(server.state.info.schedule, 0);

  // Wrong PIN throws VenstarPinError
  client.updateConfig({ pin: '9999' });
  await assert.rejects(() => client.postSettings({ schedule: 1 }), VenstarPinError);

  // Wrong password throws VenstarAuthError
  client.updateConfig({ password: 'wrong' });
  await assert.rejects(() => client.getInfo(), VenstarAuthError);
});

test('VenstarClient handles Basic auth and RFC 2069 no-qop Digest auth', async (t) => {
  const basicServer = new MockVenstarServer({ profile: 'T8850', auth: 'basic', username: 'u1', password: 'p1' });
  const basicPort = await basicServer.start();
  t.after(() => basicServer.stop());

  const basicClient = new VenstarClient({ protocol: 'http', host: '127.0.0.1', port: basicPort, username: 'u1', password: 'p1' });
  t.after(() => basicClient.destroy());
  assert.equal((await basicClient.getRoot()).model, 'T8850');

  const noQopServer = new MockVenstarServer({ profile: 'T7900', auth: 'digest-no-qop', username: 'u2', password: 'p2' });
  const noQopPort = await noQopServer.start();
  t.after(() => noQopServer.stop());

  const noQopClient = new VenstarClient({ protocol: 'http', host: '127.0.0.1', port: noQopPort, username: 'u2', password: 'p2' });
  t.after(() => noQopClient.destroy());
  assert.equal((await noQopClient.getRoot()).model, 'T7900');
});

test('VenstarClient treats 404 on optional /query/alerts and /query/runtimes as null and maps Away rejection to VenstarApiError', async (t) => {
  const server = new MockVenstarServer({ profile: 'T7900', alerts404: true, runtimes404: true });
  server.state.info.away = 1;
  const port = await server.start();
  t.after(() => server.stop());

  const client = new VenstarClient({ protocol: 'http', host: '127.0.0.1', port });
  t.after(() => client.destroy());

  assert.equal(await client.getAlerts(), null);
  assert.equal(await client.getRuntimes(), null);

  await assert.rejects(
    () => client.postControl({ mode: 3, fan: 0, heattemp: 68, cooltemp: 74 }),
    (err) => err instanceof VenstarApiError && /Away/i.test(err.reason),
  );
});

test('VenstarClient enforces request timeout and classifies OpenSSL 3 TLS errors properly', async (t) => {
  const slowServer = new MockVenstarServer({ profile: 'T7900', responseDelayMs: 300 });
  const port = await slowServer.start();
  t.after(() => slowServer.stop());

  const client = new VenstarClient({ protocol: 'http', host: '127.0.0.1', port, timeoutMs: 50 });
  t.after(() => client.destroy());

  await assert.rejects(() => client.getInfo(), VenstarNetworkError);

  assert.deepEqual(classifyTlsError({ code: 'ERR_SSL_UNSUPPORTED_PROTOCOL', message: 'unsupported protocol' }), {
    isTls: true,
    legacyEligible: true,
    code: 'ERR_SSL_UNSUPPORTED_PROTOCOL',
  });
  assert.deepEqual(classifyTlsError({ code: 'ERR_SSL_WRONG_VERSION_NUMBER', message: 'wrong version number' }), {
    isTls: true,
    legacyEligible: false,
    code: 'ERR_SSL_WRONG_VERSION_NUMBER',
  });
});
