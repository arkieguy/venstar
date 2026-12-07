'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseWwwAuthenticate,
  buildAuthHeader,
  formatNc,
  redactSecrets,
} = require('../lib/digest-auth');

test('parseWwwAuthenticate handles Basic, Digest qop list, stale, and RFC 2069 no-qop', () => {
  const basic = parseWwwAuthenticate('Basic realm="Venstar"');
  assert.deepEqual(basic, { scheme: 'Basic', realm: 'Venstar' });

  const digest = parseWwwAuthenticate(
    'Digest realm="Venstar ColorTouch", nonce="abc123", opaque="op1", qop="auth-int, auth", algorithm=SHA-256, stale=true',
  );
  assert.equal(digest.scheme, 'Digest');
  assert.equal(digest.realm, 'Venstar ColorTouch');
  assert.equal(digest.nonce, 'abc123');
  assert.equal(digest.opaque, 'op1');
  assert.equal(digest.algorithm, 'SHA-256');
  assert.equal(digest.qop, 'auth');
  assert.equal(digest.stale, true);

  const legacy = parseWwwAuthenticate('Digest realm="Local", nonce="n1"');
  assert.equal(legacy.qop, null);
  assert.equal(legacy.algorithm, 'MD5');
});

test('buildAuthHeader generates RFC-compliant Basic, Digest MD5, MD5-sess, SHA-256, and RFC 2069 headers', () => {
  const basic = buildAuthHeader({
    challenge: { scheme: 'Basic', realm: 'Venstar' },
    method: 'GET',
    uri: '/query/info',
    username: 'admin',
    password: 'secret',
  });
  assert.equal(basic, `Basic ${Buffer.from('admin:secret').toString('base64')}`);

  const md5Qop = buildAuthHeader({
    challenge: { scheme: 'Digest', realm: 'Venstar', nonce: 'n1', opaque: 'op1', algorithm: 'MD5', qop: 'auth' },
    method: 'GET',
    uri: '/query/info',
    username: 'admin',
    password: 'secret',
    nc: 2,
    cnonce: '0a4f113b',
  });
  assert.match(md5Qop, /^Digest /);
  assert.match(md5Qop, /nc=00000002/);
  assert.match(md5Qop, /qop=auth/);
  assert.match(md5Qop, /cnonce="0a4f113b"/);
  assert.match(md5Qop, /opaque="op1"/);

  const rfc2069 = buildAuthHeader({
    challenge: { scheme: 'Digest', realm: 'Venstar', nonce: 'n1', algorithm: 'MD5', qop: null },
    method: 'POST',
    uri: '/control',
    username: 'admin',
    password: 'secret',
  });
  assert.doesNotMatch(rfc2069, /qop=/);
  assert.doesNotMatch(rfc2069, /cnonce=/);

  const md5Sess = buildAuthHeader({
    challenge: { scheme: 'Digest', realm: 'Venstar', nonce: 'n1', algorithm: 'MD5-SESS', qop: 'auth' },
    method: 'GET',
    uri: '/',
    username: 'admin',
    password: 'secret',
    nc: 1,
    cnonce: 'deadbeef',
  });
  assert.match(md5Sess, /algorithm=MD5-SESS/);

  const sha256 = buildAuthHeader({
    challenge: { scheme: 'Digest', realm: 'Venstar', nonce: 'n1', algorithm: 'SHA-256', qop: 'auth' },
    method: 'GET',
    uri: '/',
    username: 'admin',
    password: 'secret',
    nc: 1,
    cnonce: 'deadbeef',
  });
  assert.match(sha256, /algorithm=SHA-256/);
  assert.match(sha256, /response="[0-9a-f]{64}"/);
  assert.equal(formatNc(15), '0000000f');
});

test('redactSecrets strips Authorization headers, passwords, and PINs', () => {
  const input = 'Authorization: Digest username="admin", response="abc" body: mode=1&pin=1234&password=mySecret99';
  const clean = redactSecrets(input);
  assert.doesNotMatch(clean, /1234/);
  assert.doesNotMatch(clean, /mySecret99/);
  assert.doesNotMatch(clean, /response="abc"/);
  assert.match(clean, /\[REDACTED\]/);
});
