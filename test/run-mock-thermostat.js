#!/usr/bin/env node
'use strict';

const os = require('node:os');
const dgram = require('node:dgram');
const { MockVenstarServer } = require('./mock-venstar-server');
const { redactSecrets } = require('../lib/digest-auth');
const { normalizeMac, formatMacColon } = require('../lib/ssdp-parser');

const SSDP_MULTICAST = '239.255.255.250';
const SSDP_PORT = 1900;

const DEFAULT_MACS = {
  T7900: '0023a73ab272',
  T8850: '0023a73ab850',
  T8900: '0023a73ab900',
};

function printHelp() {
  console.log(`
Venstar Local API Mock Thermostat Runner

Usage:
  node test/run-mock-thermostat.js [options]
  npm run mock -- [options]

Options:
  --profile <T7900|T8850|T8900>   Thermostat profile (default: T7900)
  --port <number>                 TCP port to listen on (default: 8080 HTTP / 8443 HTTPS)
  --host <ip>                     Bind interface (default: 0.0.0.0)
  --advertise-ip <ip>             LAN IP advertised in SSDP Location (auto-detected if omitted)
  --https                         Serve self-signed HTTPS instead of HTTP
  --auth <none|basic|digest>      HTTP authentication mode (default: none)
  --username <string>             HTTP auth username (default: admin)
  --password <string>             HTTP auth password (default: venstar)
  --pin <string>                  Enable Screenlock PIN enforcement (e.g. 1234)
  --mac <12-hex-chars>            Simulated MAC address for SSDP USN
  --no-ssdp                       Disable UDP SSDP discovery responder
  --help                          Show this help message

Examples:
  npm run mock
  npm run mock -- --profile T8850 --port 8080
  npm run mock -- --profile T8900 --https --port 8443 --auth digest --username admin --password venstar --pin 1234
`);
}

function parseArgs(argv) {
  const opts = {
    profile: 'T7900',
    host: '0.0.0.0',
    port: null,
    advertiseIp: null,
    https: false,
    auth: 'none',
    username: 'admin',
    password: 'venstar',
    pin: '',
    mac: null,
    ssdp: true,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--profile') opts.profile = String(next() || 'T7900').toUpperCase();
    else if (arg === '--port') opts.port = Number(next());
    else if (arg === '--host') opts.host = String(next() || '0.0.0.0');
    else if (arg === '--advertise-ip') opts.advertiseIp = String(next() || '');
    else if (arg === '--https') opts.https = true;
    else if (arg === '--auth') opts.auth = String(next() || 'none').toLowerCase();
    else if (arg === '--username') opts.username = String(next() || 'admin');
    else if (arg === '--password') opts.password = String(next() || 'venstar');
    else if (arg === '--pin') opts.pin = String(next() || '');
    else if (arg === '--mac') opts.mac = normalizeMac(next());
    else if (arg === '--no-ssdp') opts.ssdp = false;
  }

  if (!['T7900', 'T8850', 'T8900'].includes(opts.profile)) {
    throw new Error(`Unsupported profile "${opts.profile}". Use T7900, T8850, or T8900.`);
  }
  if (!['none', 'basic', 'digest', 'digest-no-qop'].includes(opts.auth)) {
    throw new Error(`Unsupported auth mode "${opts.auth}". Use none, basic, digest, or digest-no-qop.`);
  }
  if (!opts.port || !Number.isInteger(opts.port) || opts.port < 1 || opts.port > 65535) {
    opts.port = opts.https ? 8443 : 8080;
  }
  if (!opts.mac) {
    opts.mac = DEFAULT_MACS[opts.profile] || DEFAULT_MACS.T7900;
  }
  if (!opts.advertiseIp) {
    opts.advertiseIp = detectLanIp();
  }

  return opts;
}

function detectLanIp() {
  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const net of entries || []) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return '127.0.0.1';
}

function startSsdpResponder({ advertiseIp, port, protocol, mac, name, type }) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const shortType = type === 'commercial' ? 'com' : 'res';
    const encodedName = encodeURIComponent(name);

    socket.on('error', (err) => {
      console.warn(`[SSDP] Disabled (${err.message}). Manual IP pairing still works at ${protocol}://${advertiseIp}:${port}`);
      try { socket.close(); } catch { /* ignore */ }
      resolve(null);
    });

    socket.on('message', (msg, rinfo) => {
      const text = msg.toString('utf8');
      if (!/^M-SEARCH\s+\*\s+HTTP\/1\.1/i.test(text)) return;

      const stMatch = text.match(/^ST:\s*([^\r\n]+)/im);
      const stRaw = stMatch ? stMatch[1].trim().toLowerCase() : '';
      if (stRaw !== 'colortouch:ecp' && stRaw !== 'venstar:thermostat:ecp' && stRaw !== 'ssdp:all') {
        return;
      }

      const replySt = stRaw === 'venstar:thermostat:ecp' ? 'venstar:thermostat:ecp' : 'colortouch:ecp';
      const usn = `${replySt}:${formatMacColon(mac).toLowerCase()}:name:${encodedName}:type:${shortType}`;
      const location = `${protocol}://${advertiseIp}:${port}/`;

      const response = [
        'HTTP/1.1 200 OK',
        'CACHE-CONTROL: max-age=1800',
        `DATE: ${new Date().toUTCString()}`,
        'EXT:',
        `LOCATION: ${location}`,
        'SERVER: VenstarMock/1.0 UPnP/1.0 ColorTouch/1.0',
        `ST: ${replySt}`,
        `USN: ${usn}`,
        '',
        '',
      ].join('\r\n');

      const buf = Buffer.from(response, 'utf8');
      socket.send(buf, 0, buf.length, rinfo.port, rinfo.address, (sendErr) => {
        if (!sendErr) {
          console.log(`[${new Date().toLocaleTimeString()}] SSDP M-SEARCH (${replySt}) from ${rinfo.address}:${rinfo.port} -> replied ${location}`);
        }
      });
    });

    socket.bind(SSDP_PORT, () => {
      try {
        socket.addMembership(SSDP_MULTICAST);
      } catch (err) {
        console.warn(`[SSDP] Could not join multicast group ${SSDP_MULTICAST}: ${err.message}`);
      }
      resolve(socket);
    });
  });
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }

  if (opts.help) {
    printHelp();
    return;
  }

  const server = new MockVenstarServer({
    profile: opts.profile,
    https: opts.https,
    auth: opts.auth,
    username: opts.username,
    password: opts.password,
    pin: opts.pin,
    onRequest: ({ method, url, body, remoteAddress }) => {
      const ts = new Date().toLocaleTimeString();
      const suffix = body ? `  body="${redactSecrets(body)}"` : '';
      console.log(`[${ts}] ${method} ${url} (from ${remoteAddress || 'unknown'})${suffix}`);
    },
  });

  if (opts.pin) {
    server.state.info.screenlock = 1;
  }

  const boundPort = await server.start({ host: opts.host, port: opts.port });
  const protocol = opts.https ? 'https' : 'http';

  let ssdpSocket = null;
  if (opts.ssdp) {
    ssdpSocket = await startSsdpResponder({
      advertiseIp: opts.advertiseIp,
      port: boundPort,
      protocol,
      mac: opts.mac,
      name: server.state.info.name,
      type: server.state.root.type,
    });
  }

  console.log('\n============================================================');
  console.log(` Venstar Mock Thermostat Running (${opts.profile} - ${server.state.root.type})`);
  console.log('============================================================');
  console.log(` Name:        ${server.state.info.name}`);
  console.log(` Endpoint:    ${protocol}://${opts.advertiseIp}:${boundPort}`);
  console.log(` SSDP:        ${ssdpSocket ? `Enabled (MAC ${formatMacColon(opts.mac)})` : 'Disabled (use Manual IP)'}`);
  console.log(` Auth:        ${opts.auth}${opts.auth !== 'none' ? ` (user: ${opts.username}, pass: ${opts.password})` : ''}`);
  console.log(` Screenlock:  ${opts.pin ? `Enabled (PIN: ${opts.pin})` : 'Disabled'}`);
  console.log('------------------------------------------------------------');
  console.log(' Next step (in a 2nd terminal):');
  console.log('   cd /home/devuser/projects/venstar && homey app run --remote');
  console.log(' Then open Homey -> Add Device -> Venstar -> Venstar Thermostat');
  console.log('------------------------------------------------------------');
  if (process.stdin.isTTY) {
    console.log(' Interactive keys: [h] temp +2  [c] temp -2  [a] toggle Air Filter alert  [s] show state  [q] quit');
  }
  console.log('============================================================\n');

  const shutdown = async () => {
    console.log('\nShutting down mock Venstar thermostat...');
    if (ssdpSocket) {
      try { ssdpSocket.close(); } catch { /* ignore */ }
    }
    await server.stop();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (key) => {
      if (key === '\u0003' || key.toLowerCase() === 'q') {
        shutdown();
        return;
      }
      const step = server.state.info.tempunits === 1 ? 1 : 2;
      const unit = server.state.info.tempunits === 1 ? '°C' : '°F';
      if (key.toLowerCase() === 'h') {
        server.state.info.spacetemp += step;
        console.log(`[SIM] Wall spacetemp raised -> ${server.state.info.spacetemp}${unit}`);
      } else if (key.toLowerCase() === 'c') {
        server.state.info.spacetemp -= step;
        console.log(`[SIM] Wall spacetemp lowered -> ${server.state.info.spacetemp}${unit}`);
      } else if (key.toLowerCase() === 'a') {
        const alert = server.state.alerts.alerts.find((a) => a.name.toLowerCase().includes('filter'));
        if (alert) {
          alert.active = !alert.active;
          console.log(`[SIM] Air Filter alert -> ${alert.active ? 'ACTIVE' : 'CLEARED'}`);
        }
      } else if (key.toLowerCase() === 's') {
        console.log('[SIM] Current info:', JSON.stringify({
          name: server.state.info.name,
          mode: server.state.info.mode,
          spacetemp: server.state.info.spacetemp,
          heattemp: server.state.info.heattemp,
          cooltemp: server.state.info.cooltemp,
          fan: server.state.info.fan,
          away: server.state.info.away,
          schedule: server.state.info.schedule,
          tempunits: server.state.info.tempunits,
        }));
      }
    });
  }
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
