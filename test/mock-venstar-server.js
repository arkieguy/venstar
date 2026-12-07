'use strict';

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseWwwAuthenticate, buildAuthHeader } = require('../lib/digest-auth');

const FIXTURES_DIR = path.resolve(__dirname, 'fixtures');

function createProfileState(profileName) {
  const nowTs = Math.floor(Date.now() / 1000) - 3600;

  if (profileName === 'T8850') {
    return {
      root: { api_ver: 9, type: 'commercial', model: 'T8850', firmware: '6.12' },
      info: {
        name: 'Retail Floor',
        mode: 3,
        state: 2,
        activestage: 1,
        fan: 0,
        fanstate: 1,
        tempunits: 0,
        schedule: 1,
        schedulepart: 1,
        holiday: 0,
        override: 0,
        overridetime: 0,
        forceunocc: 0,
        spacetemp: 73,
        heattemp: 68,
        cooltemp: 74,
        cooltempmin: 50,
        cooltempmax: 99,
        heattempmin: 35,
        heattempmax: 99,
        setpointdelta: 3,
        availablemodes: 0,
        hum: 52,
        dehum_setpoint: 55,
        dehum_active: 0,
      },
      sensors: {
        sensors: [
          { name: 'Thermostat', temp: 73, hum: 52 },
          { name: 'Space Temp', temp: 73 },
          { name: 'Supply 1', temp: 58, type: 'Supply' },
          { name: 'Supply 2', temp: 59, type: 'Supply' },
          { name: 'Return', temp: 74, type: 'Return' },
        ],
      },
      alerts: {
        alerts: [
          { name: 'Air Filter', active: false },
          { name: 'Service', active: false },
        ],
      },
      runtimes: {
        runtimes: [
          { ts: nowTs - 86400, heat1: 20, heat2: 0, cool1: 80, cool2: 10, aux1: 0, aux2: 0, fc: 15, ov: 0 },
          { ts: nowTs, heat1: 10, heat2: 5, cool1: 60, cool2: 25, aux1: 0, aux2: 0, fc: 5, ov: 10 },
        ],
      },
    };
  }

  if (profileName === 'T8900') {
    return {
      root: { api_ver: 9, type: 'commercial', model: 'T8900', firmware: '6.15' },
      info: {
        name: 'Conference Room',
        mode: 3,
        state: 0,
        activestage: 0,
        fan: 0,
        fanstate: 0,
        tempunits: 1,
        schedule: 1,
        schedulepart: 0,
        holiday: 0,
        override: 1,
        overridetime: 45,
        forceunocc: 0,
        spacetemp: 22.0,
        heattemp: 20.0,
        cooltemp: 24.0,
        cooltempmin: 10.0,
        cooltempmax: 37.0,
        heattempmin: 4.5,
        heattempmax: 35.0,
        setpointdelta: 1.5,
        availablemodes: 0,
        hum: 46,
        hum_setpoint: 40,
        dehum_setpoint: 55,
        hum_active: 0,
        dehum_active: 0,
        screenlock: 1,
      },
      sensors: {
        sensors: [
          { name: 'Thermostat', temp: 22.0, hum: 46, co2: 620, iaq: 38 },
          { name: 'Space Temp', temp: 22.0 },
          { name: 'Outdoor', temp: 12.5, type: 'Outdoor' },
          { id: 12, name: 'Boardroom East', temp: 21.5, hum: 45, co2: 580, iaq: 32, battery: 88, type: 'Remote' },
        ],
      },
      alerts: {
        alerts: [
          { name: 'Air Filter', active: false },
          { name: 'UV Lamp', active: true },
          { name: 'Service', active: false },
        ],
      },
      runtimes: {
        runtimes: [
          { ts: nowTs, heat1: 30, heat2: 10, cool1: 20, cool2: 0, aux1: 5, aux2: 0, fc: 0, ov: 30 },
        ],
      },
    };
  }

  // Default: T7900 Residential (°F, hum + dehum, Away, wireless ACC-TSENWIFI + Outdoor)
  return {
    root: { api_ver: 9, type: 'residential', model: 'T7900', firmware: '6.10' },
    info: {
      name: 'Living Room',
      mode: 3,
      state: 1,
      activestage: 1,
      fan: 0,
      fanstate: 1,
      tempunits: 0,
      schedule: 1,
      schedulepart: 1,
      away: 0,
      spacetemp: 71,
      heattemp: 68,
      cooltemp: 74,
      cooltempmin: 50,
      cooltempmax: 99,
      heattempmin: 35,
      heattempmax: 99,
      setpointdelta: 3,
      availablemodes: 0,
      hum: 44,
      hum_setpoint: 40,
      dehum_setpoint: 55,
      hum_active: 1,
      dehum_active: 0,
    },
    sensors: {
      sensors: [
        { name: 'Thermostat', temp: 71, hum: 44 },
        { name: 'Space Temp', temp: 71 },
        { name: 'Outdoor', temp: 45, type: 'Outdoor' },
        { id: 6, name: 'Master Bedroom', temp: 70, hum: 43, battery: 95, type: 'Remote' },
      ],
    },
    alerts: {
      alerts: [
        { name: 'Air Filter', active: true },
        { name: 'UV Lamp', active: false },
        { name: 'Service', active: false },
      ],
    },
    runtimes: {
      runtimes: [
        { ts: nowTs, heat1: 50, heat2: 15, cool1: 0, cool2: 0, aux1: 5, aux2: 0 },
      ],
    },
  };
}

class MockVenstarServer {
  /**
   * @param {object} [opts]
   * @param {'T7900'|'T8850'|'T8900'} [opts.profile='T7900']
   * @param {boolean} [opts.https=false]
   * @param {'none'|'basic'|'digest'|'digest-no-qop'} [opts.auth='none']
   * @param {string} [opts.username='admin']
   * @param {string} [opts.password='secret']
   * @param {string} [opts.pin='']
   * @param {boolean} [opts.alerts404=false]
   * @param {boolean} [opts.runtimes404=false]
   * @param {number} [opts.responseDelayMs=0]
   */
  constructor(opts = {}) {
    this.profile = opts.profile || 'T7900';
    this.useHttps = Boolean(opts.https);
    this.authMode = opts.auth || 'none';
    this.username = opts.username || 'admin';
    this.password = opts.password || 'secret';
    this.pin = opts.pin || '';
    this.alerts404 = Boolean(opts.alerts404);
    this.runtimes404 = Boolean(opts.runtimes404);
    this.responseDelayMs = Number(opts.responseDelayMs) || 0;
    this.onRequest = typeof opts.onRequest === 'function' ? opts.onRequest : null;
    this.failNetwork = false;

    this.state = createProfileState(this.profile);
    this.realm = 'Venstar ColorTouch';
    this.nonce = crypto.randomBytes(8).toString('hex');
    this.opaque = 'venstaropaque';
    this.forceNextStale = false;
    this.requests = [];
    this.maxConcurrentSeen = 0;
    this._inFlight = 0;
    this._server = null;
    this.port = 0;
  }

  rotateNonce(markStale = true) {
    this.nonce = crypto.randomBytes(8).toString('hex');
    this.forceNextStale = markStale;
  }

  async start({ host = '127.0.0.1', port = 0 } = {}) {
    const handler = (req, res) => {
      this._handleRequest(req, res);
    };

    if (this.useHttps) {
      const key = fs.readFileSync(path.join(FIXTURES_DIR, 'test-key.pem'));
      const cert = fs.readFileSync(path.join(FIXTURES_DIR, 'test-cert.pem'));
      this._server = https.createServer({ key, cert }, handler);
    } else {
      this._server = http.createServer(handler);
    }

    await new Promise((resolve, reject) => {
      this._server.once('error', reject);
      this._server.listen(port, host, () => {
        this._server.removeListener('error', reject);
        this.port = this._server.address().port;
        resolve();
      });
    });

    return this.port;
  }

  async stop() {
    if (!this._server) return;
    await new Promise((resolve) => this._server.close(resolve));
    this._server = null;
  }

  _checkAuth(req, res) {
    if (this.authMode === 'none') return true;
    const authHeader = req.headers.authorization || '';

    if (this.authMode === 'basic') {
      const expected = `Basic ${Buffer.from(`${this.username}:${this.password}`).toString('base64')}`;
      if (authHeader === expected) return true;
      res.writeHead(401, {
        'WWW-Authenticate': `Basic realm="${this.realm}"`,
        Connection: 'close',
      });
      res.end('Unauthorized');
      return false;
    }

    const qopPart = this.authMode === 'digest-no-qop' ? '' : ', qop="auth,auth-int"';
    if (!authHeader.startsWith('Digest ')) {
      res.writeHead(401, {
        'WWW-Authenticate': `Digest realm="${this.realm}", nonce="${this.nonce}", opaque="${this.opaque}", algorithm=MD5${qopPart}`,
        Connection: 'close',
      });
      res.end('Unauthorized');
      return false;
    }

    const parsed = parseWwwAuthenticate(authHeader);
    if (!parsed || parsed.nonce !== this.nonce) {
      const staleAttr = this.forceNextStale ? ', stale=true' : '';
      this.forceNextStale = false;
      res.writeHead(401, {
        'WWW-Authenticate': `Digest realm="${this.realm}", nonce="${this.nonce}", opaque="${this.opaque}", algorithm=MD5${qopPart}${staleAttr}`,
        Connection: 'close',
      });
      res.end('Unauthorized');
      return false;
    }

    // Recompute expected Digest response
    const challenge = {
      scheme: 'Digest',
      realm: this.realm,
      nonce: this.nonce,
      opaque: this.opaque,
      algorithm: 'MD5',
      qop: this.authMode === 'digest-no-qop' ? null : 'auth',
    };

    const ncMatch = authHeader.match(/nc=([0-9a-f]+)/i);
    const cnonceMatch = authHeader.match(/cnonce="([^"]+)"/i);
    const responseMatch = authHeader.match(/response="([^"]+)"/i);

    const expectedHeader = buildAuthHeader({
      challenge,
      method: req.method,
      uri: req.url,
      username: this.username,
      password: this.password,
      nc: ncMatch ? parseInt(ncMatch[1], 16) : 1,
      cnonce: cnonceMatch ? cnonceMatch[1] : 'test',
    });
    const expectedRespMatch = expectedHeader.match(/response="([^"]+)"/i);

    if (responseMatch && expectedRespMatch && responseMatch[1] === expectedRespMatch[1]) {
      return true;
    }

    res.writeHead(401, {
      'WWW-Authenticate': `Digest realm="${this.realm}", nonce="${this.nonce}", opaque="${this.opaque}", algorithm=MD5${qopPart}`,
      Connection: 'close',
    });
    res.end('Unauthorized');
    return false;
  }

  _handleRequest(req, res) {
    if (this.failNetwork) {
      req.socket.destroy();
      return;
    }

    this._inFlight += 1;
    if (this._inFlight > this.maxConcurrentSeen) {
      this.maxConcurrentSeen = this._inFlight;
    }

    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const finish = () => {
        this._inFlight = Math.max(0, this._inFlight - 1);
        const bodyStr = Buffer.concat(chunks).toString('utf8');
        this.requests.push({
          method: req.method,
          url: req.url,
          headers: { ...req.headers },
          body: bodyStr,
        });
        if (this.onRequest) {
          this.onRequest({
            method: req.method,
            url: req.url,
            body: bodyStr,
            remoteAddress: req.socket && req.socket.remoteAddress,
          });
        }

        if (!this._checkAuth(req, res)) return;

        const sendJson = (status, obj) => {
          const data = JSON.stringify(obj);
          res.writeHead(status, {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(data, 'utf8'),
            Connection: 'close',
          });
          res.end(data);
        };

        if (req.method === 'GET' && req.url === '/') {
          return sendJson(200, this.state.root);
        }
        if (req.method === 'GET' && req.url === '/query/info') {
          return sendJson(200, this.state.info);
        }
        if (req.method === 'GET' && req.url === '/query/sensors') {
          return sendJson(200, this.state.sensors);
        }
        if (req.method === 'GET' && req.url === '/query/alerts') {
          if (this.alerts404) {
            res.writeHead(404, { Connection: 'close' });
            return res.end('Not Found');
          }
          return sendJson(200, this.state.alerts);
        }
        if (req.method === 'GET' && req.url === '/query/runtimes') {
          if (this.runtimes404) {
            res.writeHead(404, { Connection: 'close' });
            return res.end('Not Found');
          }
          return sendJson(200, this.state.runtimes);
        }

        if (req.method === 'POST' && (req.url === '/control' || req.url === '/settings')) {
          const params = new URLSearchParams(bodyStr);
          if (this.pin && params.get('pin') !== this.pin) {
            return sendJson(200, { error: true, reason: 'Invalid Screenlock PIN' });
          }

          if (req.url === '/control') {
            if (this.state.root.type === 'residential' && this.state.info.away === 1) {
              return sendJson(200, { error: true, reason: 'Cannot change setpoints while Away mode is active' });
            }

            const mode = params.has('mode') ? Number(params.get('mode')) : this.state.info.mode;
            const fan = params.has('fan') ? Number(params.get('fan')) : this.state.info.fan;
            const heattemp = params.has('heattemp') ? Number(params.get('heattemp')) : this.state.info.heattemp;
            const cooltemp = params.has('cooltemp') ? Number(params.get('cooltemp')) : this.state.info.cooltemp;

            if (mode === 3 && (cooltemp - heattemp) < this.state.info.setpointdelta) {
              return sendJson(200, { error: true, reason: 'Setpoint delta violation' });
            }

            this.state.info.mode = mode;
            this.state.info.fan = fan;
            this.state.info.heattemp = heattemp;
            this.state.info.cooltemp = cooltemp;
            return sendJson(200, { success: true });
          }

          if (req.url === '/settings') {
            if (params.has('schedule')) this.state.info.schedule = Number(params.get('schedule'));
            if (params.has('away') && this.state.root.type === 'residential') {
              this.state.info.away = Number(params.get('away'));
            }
            if (params.has('hum_setpoint')) this.state.info.hum_setpoint = Number(params.get('hum_setpoint'));
            if (params.has('dehum_setpoint')) this.state.info.dehum_setpoint = Number(params.get('dehum_setpoint'));
            if (params.has('tempunits')) {
              const nextUnits = Number(params.get('tempunits'));
              if (nextUnits !== this.state.info.tempunits) {
                this._convertStateUnits(this.state.info.tempunits, nextUnits);
              }
            }
            return sendJson(200, { success: true });
          }
        }

        res.writeHead(404, { Connection: 'close' });
        res.end('Not Found');
      };

      if (this.responseDelayMs > 0) {
        setTimeout(finish, this.responseDelayMs);
      } else {
        finish();
      }
    });
  }

  _convertStateUnits(fromUnits, toUnits) {
    const convert = (v, isSetpoint) => {
      if (typeof v !== 'number') return v;
      if (fromUnits === 0 && toUnits === 1) {
        const c = ((v - 32) * 5) / 9;
        return isSetpoint ? Math.round(c * 2) / 2 : Math.round(c * 10) / 10;
      }
      if (fromUnits === 1 && toUnits === 0) {
        return Math.round((v * 9) / 5 + 32);
      }
      return v;
    };

    const info = this.state.info;
    info.tempunits = toUnits;
    info.spacetemp = convert(info.spacetemp, false);
    info.heattemp = convert(info.heattemp, true);
    info.cooltemp = convert(info.cooltemp, true);
    info.heattempmin = convert(info.heattempmin, true);
    info.heattempmax = convert(info.heattempmax, true);
    info.cooltempmin = convert(info.cooltempmin, true);
    info.cooltempmax = convert(info.cooltempmax, true);
    info.setpointdelta = toUnits === 1 ? 1.5 : 3;

    if (this.state.sensors && Array.isArray(this.state.sensors.sensors)) {
      for (const s of this.state.sensors.sensors) {
        if (typeof s.temp === 'number') s.temp = convert(s.temp, false);
      }
    }
  }
}

module.exports = {
  MockVenstarServer,
  createProfileState,
};
