'use strict';

const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const {
  VenstarNetworkError,
  VenstarTlsError,
  VenstarAuthError,
  VenstarPinError,
  VenstarApiError,
} = require('./errors');
const {
  parseWwwAuthenticate,
  buildAuthHeader,
  redactSecrets,
} = require('./digest-auth');

const LEGACY_TLS_ERROR_CODES = new Set([
  'EPROTO',
  'ERR_SSL_UNSUPPORTED_PROTOCOL',
  'ERR_SSL_NO_PROTOCOLS_AVAILABLE',
  'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION',
  'ERR_SSL_DH_KEY_TOO_SMALL',
  'ERR_SSL_EE_KEY_TOO_SMALL',
  'ERR_SSL_CIPHER_OR_HASH_UNAVAILABLE',
  'ERR_SSL_INVALID_SIGNATURE_ALGORITHM',
  'UNSAFE_LEGACY_RENEGOTIATION_DISABLED',
]);

const LEGACY_TLS_MESSAGE_PATTERNS = [
  /unsupported protocol/i,
  /unsafe legacy renegotiation/i,
  /dh key too small/i,
  /ee key too small/i,
  /no protocols available/i,
  /tlsv1 alert protocol version/i,
  /cipher or hash unavailable/i,
  /invalid signature algorithm/i,
];

function classifyTlsError(err) {
  if (!err) return null;
  const code = String(err.code || '').toUpperCase();
  const message = String(err.message || '');

  if (code === 'ERR_SSL_WRONG_VERSION_NUMBER' || /wrong version number/i.test(message)) {
    return { isTls: true, legacyEligible: false, code: code || 'ERR_SSL_WRONG_VERSION_NUMBER' };
  }

  if (LEGACY_TLS_ERROR_CODES.has(code) || LEGACY_TLS_MESSAGE_PATTERNS.some((re) => re.test(message))) {
    return { isTls: true, legacyEligible: true, code: code || 'EPROTO' };
  }

  return null;
}

class VenstarClient {
  /**
   * @param {object} config
   * @param {'http'|'https'} [config.protocol='http']
   * @param {string} config.host
   * @param {number} [config.port]
   * @param {string} [config.username='']
   * @param {string} [config.password='']
   * @param {string} [config.pin='']
   * @param {boolean} [config.legacyTls=false]
   * @param {number} [config.timeoutMs=8000]
   * @param {function} [config.logger]
   */
  constructor(config = {}) {
    this._config = {
      protocol: config.protocol === 'https' ? 'https' : 'http',
      host: String(config.host || '').trim(),
      port: Number(config.port) || (config.protocol === 'https' ? 443 : 80),
      username: String(config.username || ''),
      password: String(config.password || ''),
      pin: String(config.pin || ''),
      legacyTls: Boolean(config.legacyTls),
      timeoutMs: Number(config.timeoutMs) > 0 ? Number(config.timeoutMs) : 8000,
    };
    this._logger = typeof config.logger === 'function' ? config.logger : null;
    this._cachedChallenge = null;
    this._nc = 0;
    this._agent = null;
    this._rebuildAgent();
  }

  getConfig() {
    return {
      protocol: this._config.protocol,
      host: this._config.host,
      port: this._config.port,
      username: this._config.username,
      legacyTls: this._config.legacyTls,
      hasPassword: Boolean(this._config.password),
      hasPin: Boolean(this._config.pin),
    };
  }

  updateConfig(partial = {}) {
    const prevProto = this._config.protocol;
    const prevLegacy = this._config.legacyTls;
    const prevUser = this._config.username;
    const prevPass = this._config.password;
    const prevHost = this._config.host;
    const prevPort = this._config.port;

    if (partial.protocol !== undefined) {
      this._config.protocol = partial.protocol === 'https' ? 'https' : 'http';
    }
    if (partial.host !== undefined) {
      this._config.host = String(partial.host || '').trim();
    }
    if (partial.port !== undefined) {
      const p = Number(partial.port);
      this._config.port = Number.isInteger(p) && p >= 1 && p <= 65535
        ? p
        : (this._config.protocol === 'https' ? 443 : 80);
    }
    if (partial.username !== undefined) this._config.username = String(partial.username || '');
    if (partial.password !== undefined) this._config.password = String(partial.password || '');
    if (partial.pin !== undefined) this._config.pin = String(partial.pin || '');
    if (partial.legacyTls !== undefined) this._config.legacyTls = Boolean(partial.legacyTls);
    if (partial.timeoutMs !== undefined && Number(partial.timeoutMs) > 0) {
      this._config.timeoutMs = Number(partial.timeoutMs);
    }

    if (
      prevUser !== this._config.username
      || prevPass !== this._config.password
      || prevHost !== this._config.host
      || prevPort !== this._config.port
    ) {
      this._cachedChallenge = null;
      this._nc = 0;
    }

    if (prevProto !== this._config.protocol || prevLegacy !== this._config.legacyTls) {
      this._rebuildAgent();
    }
  }

  _rebuildAgent() {
    if (this._agent && typeof this._agent.destroy === 'function') {
      try {
        this._agent.destroy();
      } catch {
        // Ignore teardown errors
      }
    }

    if (this._config.protocol === 'https') {
      const agentOptions = {
        keepAlive: false,
        rejectUnauthorized: false,
      };
      if (this._config.legacyTls) {
        agentOptions.minVersion = 'TLSv1';
        agentOptions.ciphers = 'ALL:@SECLEVEL=0';
        if (crypto.constants && crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT) {
          agentOptions.secureOptions = crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT;
        }
      }
      this._agent = new https.Agent(agentOptions);
    } else {
      this._agent = new http.Agent({ keepAlive: false });
    }
  }

  destroy() {
    if (this._agent && typeof this._agent.destroy === 'function') {
      try {
        this._agent.destroy();
      } catch {
        // Ignore teardown errors
      }
    }
    this._agent = null;
    this._cachedChallenge = null;
  }

  async getRoot() {
    return this._requestJson('GET', '/');
  }

  async getInfo() {
    return this._requestJson('GET', '/query/info');
  }

  async getSensors() {
    return this._requestJson('GET', '/query/sensors');
  }

  async getAlerts() {
    return this._requestJson('GET', '/query/alerts', null, { optionalEndpoint: true });
  }

  async getRuntimes() {
    return this._requestJson('GET', '/query/runtimes', null, { optionalEndpoint: true });
  }

  async postControl(params) {
    const body = { ...params };
    if (this._config.pin && body.pin === undefined) {
      body.pin = this._config.pin;
    }
    return this._requestJson('POST', '/control', body);
  }

  async postSettings(params) {
    const body = { ...params };
    if (this._config.pin && body.pin === undefined) {
      body.pin = this._config.pin;
    }
    return this._requestJson('POST', '/settings', body);
  }

  /**
   * Probes an endpoint (or auto-detects HTTP then HTTPS) without silently downgrading TLS.
   *
   * @param {object} [opts]
   * @param {boolean} [opts.autoDetectProtocol=false]
   * @returns {Promise<{ protocol: string, port: number, legacyTls: boolean, authRequired: boolean, authScheme: string|null, rootInfo: object|null }>}
   */
  async probeConnection({ autoDetectProtocol = false } = {}) {
    const attempts = autoDetectProtocol
      ? [
        { protocol: 'http', port: this._config.port === 443 ? 80 : this._config.port },
        { protocol: 'https', port: this._config.port === 80 ? 443 : this._config.port },
      ]
      : [{ protocol: this._config.protocol, port: this._config.port }];

    let lastErr = null;
    for (const attempt of attempts) {
      this.updateConfig({ protocol: attempt.protocol, port: attempt.port });
      try {
        const rootInfo = await this.getRoot();
        return {
          protocol: this._config.protocol,
          port: this._config.port,
          legacyTls: this._config.legacyTls,
          authRequired: false,
          authScheme: null,
          rootInfo,
        };
      } catch (err) {
        if (err instanceof VenstarAuthError) {
          return {
            protocol: this._config.protocol,
            port: this._config.port,
            legacyTls: this._config.legacyTls,
            authRequired: true,
            authScheme: err.scheme,
            rootInfo: null,
          };
        }
        if (err instanceof VenstarTlsError) {
          throw err;
        }
        lastErr = err;
      }
    }

    throw lastErr || new VenstarNetworkError('Unable to reach thermostat', {
      i18nArgs: { host: this._config.host, port: String(this._config.port) },
    });
  }

  async _requestJson(method, path, formParams = null, { optionalEndpoint = false } = {}) {
    let encodedBody = null;
    if (formParams && typeof formParams === 'object') {
      const sp = new URLSearchParams();
      for (const [k, v] of Object.entries(formParams)) {
        if (v !== undefined && v !== null) {
          sp.append(k, String(v));
        }
      }
      encodedBody = sp.toString();
    }

    const hadCachedChallenge = Boolean(this._cachedChallenge && (this._config.username || this._config.password));
    let authHeader = null;
    if (hadCachedChallenge) {
      this._nc += 1;
      authHeader = buildAuthHeader({
        challenge: this._cachedChallenge,
        method,
        uri: path,
        username: this._config.username,
        password: this._config.password,
        nc: this._nc,
      });
    }

    let response = await this._rawHttp(method, path, encodedBody, authHeader);

    // Handle 401 Unauthorized challenge-response (at most 1 retry per call).
    if (response.statusCode === 401) {
      const challenge = parseWwwAuthenticate(response.headers['www-authenticate']);
      if (!challenge || (!this._config.username && !this._config.password)) {
        this._cachedChallenge = null;
        this._nc = 0;
        throw new VenstarAuthError('Authentication required by Venstar thermostat', {
          scheme: challenge ? challenge.scheme : null,
          statusCode: 401,
        });
      }

      // If we didn't send auth yet, or we sent a cached nonce (stale=true or thermostat reboot), retry once.
      this._cachedChallenge = challenge;
      this._nc = 1;
      const retryAuthHeader = buildAuthHeader({
        challenge,
        method,
        uri: path,
        username: this._config.username,
        password: this._config.password,
        nc: this._nc,
      });

      response = await this._rawHttp(method, path, encodedBody, retryAuthHeader);
      if (response.statusCode === 401) {
        this._cachedChallenge = null;
        this._nc = 0;
        throw new VenstarAuthError('Invalid Venstar Local API credentials', {
          scheme: challenge.scheme,
          statusCode: 401,
        });
      }
    }

    if (optionalEndpoint && (response.statusCode === 404 || response.statusCode === 501)) {
      return null;
    }

    if (response.statusCode < 200 || response.statusCode >= 300) {
      const err = new VenstarApiError(`Unexpected HTTP ${response.statusCode} on ${path}`, {
        reason: `HTTP ${response.statusCode}`,
        endpoint: path,
      });
      err.statusCode = response.statusCode;
      throw err;
    }

    const trimmed = response.body.trim();
    if (!trimmed) {
      if (optionalEndpoint) return null;
      throw new VenstarApiError(`Empty JSON response from ${path}`, {
        reason: 'Empty response',
        endpoint: path,
      });
    }

    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (parseErr) {
      if (optionalEndpoint) return null;
      throw new VenstarApiError(`Invalid JSON response from ${path}`, {
        reason: 'Invalid JSON',
        endpoint: path,
        cause: parseErr,
      });
    }

    if (parsed && parsed.error === true) {
      const reason = String(parsed.reason || 'Request rejected by thermostat');
      if (/pin|lock/i.test(reason)) {
        throw new VenstarPinError(`Screenlock PIN error on ${path}: ${reason}`, { reason });
      }
      throw new VenstarApiError(`Thermostat rejected ${path}: ${reason}`, {
        reason,
        endpoint: path,
      });
    }

    return parsed;
  }

  _rawHttp(method, path, encodedBody, authHeader) {
    return new Promise((resolve, reject) => {
      const transport = this._config.protocol === 'https' ? https : http;
      const headers = {
        Connection: 'close',
        Accept: 'application/json',
      };

      if (authHeader) {
        headers.Authorization = authHeader;
      }

      if (encodedBody !== null) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
        headers['Content-Length'] = Buffer.byteLength(encodedBody, 'utf8');
      }

      const options = {
        protocol: `${this._config.protocol}:`,
        hostname: this._config.host,
        port: this._config.port,
        path,
        method,
        headers,
        agent: this._agent,
        timeout: this._config.timeoutMs,
      };

      let settled = false;
      const finish = (err, result) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve(result);
      };

      let req;
      try {
        req = transport.request(options, (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => {
            finish(null, {
              statusCode: res.statusCode || 0,
              headers: res.headers || {},
              body: Buffer.concat(chunks).toString('utf8'),
            });
          });
          res.on('error', (resErr) => {
            finish(this._wrapTransportError(resErr));
          });
        });
      } catch (syncErr) {
        finish(this._wrapTransportError(syncErr));
        return;
      }

      req.on('timeout', () => {
        const timeoutErr = new Error(`Request timed out after ${this._config.timeoutMs}ms`);
        timeoutErr.code = 'ETIMEDOUT';
        req.destroy(timeoutErr);
      });

      req.on('error', (reqErr) => {
        finish(this._wrapTransportError(reqErr));
      });

      if (encodedBody !== null) {
        req.write(encodedBody, 'utf8');
      }
      req.end();
    });
  }

  _wrapTransportError(err) {
    if (this._config.protocol === 'https') {
      const tlsInfo = classifyTlsError(err);
      if (tlsInfo && tlsInfo.isTls) {
        if (this._logger) {
          this._logger(redactSecrets(`TLS error (${tlsInfo.code}): ${err.message}`));
        }
        return new VenstarTlsError(redactSecrets(err.message || 'TLS handshake failed'), {
          legacyEligible: tlsInfo.legacyEligible,
          code: tlsInfo.code,
          cause: err,
        });
      }
    }

    if (this._logger) {
      this._logger(redactSecrets(`Network error (${err.code || 'UNKNOWN'}): ${err.message}`));
    }

    return new VenstarNetworkError(redactSecrets(err.message || 'Network error'), {
      code: err.code || 'ENETWORK',
      i18nArgs: { host: this._config.host, port: String(this._config.port) },
      cause: err,
    });
  }
}

module.exports = {
  VenstarClient,
  classifyTlsError,
};
