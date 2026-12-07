'use strict';

const crypto = require('node:crypto');

/**
 * Parses an HTTP WWW-Authenticate header into a structured Basic or Digest challenge.
 *
 * @param {string|string[]} headerValue
 * @returns {object|null}
 */
function parseWwwAuthenticate(headerValue) {
  if (!headerValue) return null;
  const raw = Array.isArray(headerValue) ? headerValue.join(', ') : String(headerValue);
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const digestMatch = trimmed.match(/\bDigest\s+(.+)/i);
  if (digestMatch) {
    const params = {};
    const paramRegex = /([a-zA-Z0-9_-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^,\s]+))/g;
    let match;
    while ((match = paramRegex.exec(digestMatch[1])) !== null) {
      const key = match[1].toLowerCase();
      const val = match[2] !== undefined ? match[2].replace(/\\(.)/g, '$1') : match[3];
      params[key] = val;
    }

    const qopList = params.qop
      ? params.qop.split(',').map((q) => q.trim().toLowerCase()).filter(Boolean)
      : [];

    return {
      scheme: 'Digest',
      realm: params.realm || '',
      nonce: params.nonce || '',
      opaque: params.opaque || null,
      algorithm: (params.algorithm || 'MD5').toUpperCase(),
      qopList,
      qop: qopList.includes('auth') ? 'auth' : null,
      stale: String(params.stale || '').toLowerCase() === 'true',
    };
  }

  const basicMatch = trimmed.match(/\bBasic(?:\s+realm="([^"]*)")?/i);
  if (basicMatch) {
    return {
      scheme: 'Basic',
      realm: basicMatch[1] || '',
    };
  }

  return null;
}

function hashValue(algorithm, value) {
  const normalized = String(algorithm || 'MD5').toUpperCase();
  let nodeAlgo = 'md5';
  if (normalized === 'SHA-256' || normalized === 'SHA-256-SESS') {
    nodeAlgo = 'sha256';
  }
  return crypto.createHash(nodeAlgo).update(value, 'utf8').digest('hex');
}

function formatNc(nc) {
  const num = Number.isFinite(Number(nc)) && Number(nc) > 0 ? Math.floor(Number(nc)) : 1;
  return num.toString(16).padStart(8, '0');
}

/**
 * Builds an HTTP Authorization header for Basic or Digest (RFC 2069 / 2617 / 7616) auth.
 *
 * @param {object} opts
 * @param {object} opts.challenge - Parsed challenge from parseWwwAuthenticate
 * @param {string} opts.method - HTTP method (GET, POST, ...)
 * @param {string} opts.uri - Request path (e.g. "/query/info")
 * @param {string} opts.username
 * @param {string} opts.password
 * @param {number} [opts.nc=1] - Nonce count integer
 * @param {string} [opts.cnonce] - Optional explicit client nonce (defaults to 16 random hex chars)
 * @returns {string}
 */
function buildAuthHeader({ challenge, method, uri, username = '', password = '', nc = 1, cnonce = null }) {
  if (!challenge || !challenge.scheme) {
    throw new Error('Missing authentication challenge');
  }

  if (challenge.scheme === 'Basic') {
    const token = Buffer.from(`${username}:${password}`, 'utf8').toString('base64');
    return `Basic ${token}`;
  }

  if (challenge.scheme !== 'Digest') {
    throw new Error(`Unsupported authentication scheme: ${challenge.scheme}`);
  }

  const algo = (challenge.algorithm || 'MD5').toUpperCase();
  const isSess = algo.endsWith('-SESS');
  const clientNonce = cnonce || crypto.randomBytes(8).toString('hex');
  const ncHex = formatNc(nc);
  const upperMethod = String(method || 'GET').toUpperCase();

  let ha1 = hashValue(algo, `${username}:${challenge.realm}:${password}`);
  if (isSess) {
    ha1 = hashValue(algo, `${ha1}:${challenge.nonce}:${clientNonce}`);
  }

  const ha2 = hashValue(algo, `${upperMethod}:${uri}`);

  let response;
  if (challenge.qop) {
    response = hashValue(algo, `${ha1}:${challenge.nonce}:${ncHex}:${clientNonce}:${challenge.qop}:${ha2}`);
  } else {
    response = hashValue(algo, `${ha1}:${challenge.nonce}:${ha2}`);
  }

  const escapeQuoted = (s) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const parts = [
    `username="${escapeQuoted(username)}"`,
    `realm="${escapeQuoted(challenge.realm)}"`,
    `nonce="${escapeQuoted(challenge.nonce)}"`,
    `uri="${escapeQuoted(uri)}"`,
    `response="${response}"`,
  ];

  if (challenge.algorithm) {
    parts.push(`algorithm=${algo}`);
  }
  if (challenge.opaque) {
    parts.push(`opaque="${escapeQuoted(challenge.opaque)}"`);
  }
  if (challenge.qop) {
    parts.push(`qop=${challenge.qop}`);
    parts.push(`nc=${ncHex}`);
    parts.push(`cnonce="${escapeQuoted(clientNonce)}"`);
  }

  return `Digest ${parts.join(', ')}`;
}

/**
 * Scrubs Authorization headers, passwords, and Screenlock PINs from diagnostic log text.
 *
 * @param {string} text
 * @returns {string}
 */
function redactSecrets(text) {
  if (text === null || text === undefined) return '';
  return String(text)
    .replace(/(Authorization\s*:\s*)(Basic|Digest)\s+[^\r\n]+/gi, '$1$2 [REDACTED]')
    .replace(/((?:^|[&?,\s{])"?(?:pin|password|pass)"?\s*[=:]\s*"?)([^&,\s}"']+)/gi, '$1[REDACTED]');
}

module.exports = {
  parseWwwAuthenticate,
  buildAuthHeader,
  formatNc,
  redactSecrets,
};
