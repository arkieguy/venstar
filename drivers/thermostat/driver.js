'use strict';

const crypto = require('node:crypto');
const Homey = require('homey');
const { VenstarClient } = require('../../lib/venstar-client');
const { parseUsn, parseLocation, normalizeMac, formatMacColon } = require('../../lib/ssdp-parser');
const { computeThermostatCapabilities, normalizeBool } = require('../../lib/capability-mapper');
const { resolveHardwareLimits } = require('../../lib/temperature-math');
const { VenstarTlsError, VenstarAuthError, VenstarPinError, localizeError } = require('../../lib/errors');

class ThermostatDriver extends Homey.Driver {
  async onInit() {
    this._secondaryStrategy = null;
    this._setupSecondaryDiscovery();
    this.log('Venstar ThermostatDriver initialized');
  }

  _setupSecondaryDiscovery() {
    try {
      const strategy = this.homey.discovery.getStrategy('venstar-thermostat-ecp');
      if (!strategy) return;
      this._secondaryStrategy = strategy;

      const forwardToMatchingDevice = (result) => {
        const devices = this.getDevices();
        for (const device of devices) {
          if (typeof device.onDiscoveryResult === 'function' && device.onDiscoveryResult(result)) {
            if (typeof device.handleDiscoveryUpdate === 'function') {
              device.handleDiscoveryUpdate(result);
            }
          }
        }
      };

      const attachResultListeners = (result) => {
        forwardToMatchingDevice(result);
        if (result && typeof result.on === 'function') {
          result.on('addressChanged', () => forwardToMatchingDevice(result));
        }
      };

      strategy.on('result', attachResultListeners);
      const existing = strategy.getDiscoveryResults ? strategy.getDiscoveryResults() : {};
      for (const result of Object.values(existing || {})) {
        attachResultListeners(result);
      }
    } catch (err) {
      this.log('Secondary SSDP strategy not active:', err.message);
    }
  }

  _getPairedIdentifiers() {
    const ids = new Set();
    const macs = new Set();
    const hosts = new Set();

    for (const device of this.getDevices()) {
      const data = device.getData();
      if (data && data.id) ids.add(data.id);
      const mac = normalizeMac(device.getStoreValue('mac'));
      if (mac) macs.add(mac);
      const host = String(device.getStoreValue('host') || '').trim().toLowerCase();
      if (host) hosts.add(host);
    }

    return { ids, macs, hosts };
  }

  _collectDiscoveredThermostats() {
    const byKey = new Map();
    const paired = this._getPairedIdentifiers();

    const strategies = [];
    try {
      const primary = this.getDiscoveryStrategy();
      if (primary) strategies.push(primary);
    } catch {
      // Ignore if discovery strategy unavailable in test harness
    }
    if (this._secondaryStrategy) strategies.push(this._secondaryStrategy);

    for (const strategy of strategies) {
      const results = strategy.getDiscoveryResults ? strategy.getDiscoveryResults() : {};
      for (const result of Object.values(results || {})) {
        if (!result) continue;
        const headers = result.headers || {};
        const parsedUsn = parseUsn(headers.usn || result.id);
        const parsedLoc = parseLocation(headers.location, result.address);
        if (!parsedLoc) continue;

        const mac = parsedUsn ? parsedUsn.mac : null;
        const deviceDataId = mac ? `mac:${mac}` : null;
        const alreadyPaired = Boolean(
          (deviceDataId && paired.ids.has(deviceDataId))
          || (mac && paired.macs.has(mac))
          || paired.hosts.has(parsedLoc.host.toLowerCase()),
        );
        if (alreadyPaired) continue;

        const dedupKey = mac || `${parsedLoc.host.toLowerCase()}:${parsedLoc.port}`;
        if (!byKey.has(dedupKey)) {
          byKey.set(dedupKey, {
            key: dedupKey,
            mac,
            macFormatted: mac ? formatMacColon(mac) : '',
            name: (parsedUsn && parsedUsn.name) || `Venstar (${parsedLoc.host})`,
            type: (parsedUsn && parsedUsn.type) || null,
            protocol: parsedLoc.protocol,
            host: parsedLoc.host,
            port: parsedLoc.port,
          });
        }
      }
    }

    return Array.from(byKey.values());
  }

  async onPair(session) {
    let pendingTarget = null;

    session.setHandler('list_discovered', async () => {
      return this._collectDiscoveredThermostats();
    });

    session.setHandler('probe_connection', async (payload = {}) => {
      const host = String(payload.host || '').trim();
      if (!host) {
        throw localizeError(this.homey, { i18nKey: 'errors.invalid_host', message: 'Invalid host' });
      }

      const paired = this._getPairedIdentifiers();
      const normalizedMac = normalizeMac(payload.mac);
      if (
        (normalizedMac && (paired.macs.has(normalizedMac) || paired.ids.has(`mac:${normalizedMac}`)))
        || paired.hosts.has(host.toLowerCase())
      ) {
        throw localizeError(this.homey, { i18nKey: 'errors.already_paired', message: 'Already paired' });
      }

      const autoDetect = payload.protocol === 'auto' || !payload.protocol;
      const protocol = payload.protocol === 'https' ? 'https' : 'http';
      const port = Number(payload.port) || (protocol === 'https' ? 443 : 80);
      const legacyTls = Boolean(payload.legacyTls);

      const client = new VenstarClient({
        protocol,
        host,
        port,
        legacyTls,
        timeoutMs: 8000,
      });

      try {
        const probe = await client.probeConnection({ autoDetectProtocol: autoDetect });
        let screenlock = false;

        if (!probe.authRequired) {
          try {
            const info = await client.getInfo();
            screenlock = normalizeBool(info && info.screenlock);
          } catch (infoErr) {
            if (infoErr instanceof VenstarAuthError) {
              probe.authRequired = true;
              probe.authScheme = infoErr.scheme;
            } else {
              throw infoErr;
            }
          }
        }

        pendingTarget = {
          mac: normalizedMac,
          name: payload.name || null,
          protocol: probe.protocol,
          host,
          port: probe.port,
          legacyTls: probe.legacyTls,
          authRequired: probe.authRequired,
          authScheme: probe.authScheme,
          screenlock,
          username: '',
          password: '',
          pin: '',
        };

        return {
          ok: true,
          protocol: probe.protocol,
          port: probe.port,
          legacyTls: probe.legacyTls,
          authRequired: probe.authRequired,
          authScheme: probe.authScheme,
          screenlock,
          needsCredentialsView: probe.authRequired || screenlock,
          rootInfo: probe.rootInfo,
        };
      } catch (err) {
        if (err instanceof VenstarTlsError) {
          return {
            ok: false,
            tlsError: true,
            legacyEligible: err.legacyEligible,
            message: localizeError(this.homey, err).message,
          };
        }
        throw localizeError(this.homey, err);
      } finally {
        client.destroy();
      }
    });

    session.setHandler('verify_credentials', async (payload = {}) => {
      if (!pendingTarget) {
        throw new Error('No thermostat selected. Go back and select or enter a thermostat first.');
      }

      const username = String(payload.username || '').trim();
      const password = String(payload.password || '');
      const pin = String(payload.pin || '').trim();

      const client = new VenstarClient({
        protocol: pendingTarget.protocol,
        host: pendingTarget.host,
        port: pendingTarget.port,
        legacyTls: pendingTarget.legacyTls,
        username,
        password,
        pin,
        timeoutMs: 8000,
      });

      try {
        const rootInfo = await client.getRoot();
        const info = await client.getInfo();

        // Validate Screenlock PIN live via a state-preserving no-op POST /settings (current schedule value).
        if (pin) {
          const currentSchedule = normalizeBool(info.schedule) ? 1 : 0;
          await client.postSettings({ schedule: currentSchedule, pin });
        }

        pendingTarget.username = username;
        pendingTarget.password = password;
        pendingTarget.pin = pin;

        return { ok: true, rootInfo, info };
      } catch (err) {
        throw localizeError(this.homey, err);
      } finally {
        client.destroy();
      }
    });

    session.setHandler('create_device_descriptor', async (payload = {}) => {
      if (!pendingTarget) {
        throw new Error('No thermostat selected.');
      }

      if (payload.username !== undefined) pendingTarget.username = String(payload.username || '').trim();
      if (payload.password !== undefined) pendingTarget.password = String(payload.password || '');
      if (payload.pin !== undefined) pendingTarget.pin = String(payload.pin || '').trim();

      const client = new VenstarClient({
        protocol: pendingTarget.protocol,
        host: pendingTarget.host,
        port: pendingTarget.port,
        legacyTls: pendingTarget.legacyTls,
        username: pendingTarget.username,
        password: pendingTarget.password,
        pin: pendingTarget.pin,
        timeoutMs: 8000,
      });

      try {
        const rootInfo = await client.getRoot();
        const info = await client.getInfo();
        const sensors = await client.getSensors().catch(() => null);
        const alerts = await client.getAlerts().catch(() => null);

        const { capabilities, capabilitiesOptions } = computeThermostatCapabilities({
          rootInfo,
          info,
          sensors,
          alerts,
        });

        const mac = pendingTarget.mac || normalizeMac(rootInfo && rootInfo.mac);
        const dataId = mac ? `mac:${mac}` : `manual:${crypto.randomUUID()}`;
        const deviceType = String((rootInfo && rootInfo.type) || '').toLowerCase() === 'commercial'
          ? 'commercial'
          : 'residential';

        const displayName = (info && info.name) || pendingTarget.name || `Venstar (${pendingTarget.host})`;
        const hostInfo = `${pendingTarget.protocol}://${pendingTarget.host}:${pendingTarget.port}`;

        const tempUnits = info && info.tempunits === 1 ? 1 : 0;
        const limits = resolveHardwareLimits(info || {}, tempUnits);

        return {
          name: displayName,
          data: { id: dataId },
          capabilities,
          capabilitiesOptions,
          store: {
            mac: mac || null,
            protocol: pendingTarget.protocol,
            host: pendingTarget.host,
            port: pendingTarget.port,
            legacyTls: pendingTarget.legacyTls,
            username: pendingTarget.username,
            password: pendingTarget.password,
            pin: pendingTarget.pin,
            deviceType,
            model: String((rootInfo && rootInfo.model) || 'COLORTOUCH'),
            apiVersion: Number((rootInfo && rootInfo.api_ver) || 0),
            firmware: String((rootInfo && rootInfo.firmware) || ''),
            lastKnownTempUnits: tempUnits,
            lastRawHeatTemp: info && typeof info.heattemp === 'number' ? info.heattemp : null,
            lastRawCoolTemp: info && typeof info.cooltemp === 'number' ? info.cooltemp : null,
            lastSetpointDelta: limits.delta,
          },
          settings: {
            poll_interval: 30,
            temp_units: info && info.tempunits === 1 ? '1' : '0',
            host_info: hostInfo,
            model_info: String((rootInfo && rootInfo.model) || 'COLORTOUCH'),
            type_info: deviceType === 'commercial' ? 'Commercial' : 'Residential',
            firmware_info: String((rootInfo && rootInfo.firmware) || 'Unknown'),
            mac_info: mac ? formatMacColon(mac) : 'Manual IP (no SSDP MAC)',
          },
        };
      } catch (err) {
        throw localizeError(this.homey, err);
      } finally {
        client.destroy();
      }
    });
  }

  async onRepair(session, device) {
    session.setHandler('get_current_config', async () => {
      return {
        host: device.getStoreValue('host') || '',
        port: Number(device.getStoreValue('port')) || 80,
        protocol: device.getStoreValue('protocol') || 'http',
        legacyTls: Boolean(device.getStoreValue('legacyTls')),
        username: device.getStoreValue('username') || '',
        hasPassword: Boolean(device.getStoreValue('password')),
        hasPin: Boolean(device.getStoreValue('pin')),
      };
    });

    session.setHandler('probe_and_save', async (payload = {}) => {
      const host = String(payload.host || '').trim();
      if (!host) {
        throw localizeError(this.homey, { i18nKey: 'errors.invalid_host', message: 'Invalid host' });
      }

      const protocol = payload.protocol === 'https' ? 'https' : 'http';
      const port = Number(payload.port) || (protocol === 'https' ? 443 : 80);
      const legacyTls = Boolean(payload.legacyTls);
      const username = String(payload.username || '').trim();

      let password = device.getStoreValue('password') || '';
      if (payload.clearPassword) {
        password = '';
      } else if (payload.password !== undefined && String(payload.password).length > 0) {
        password = String(payload.password);
      }

      let pin = device.getStoreValue('pin') || '';
      if (payload.clearPin) {
        pin = '';
      } else if (payload.pin !== undefined && String(payload.pin).trim().length > 0) {
        pin = String(payload.pin).trim();
      }

      const client = new VenstarClient({
        protocol,
        host,
        port,
        legacyTls,
        username,
        password,
        pin,
        timeoutMs: 8000,
      });

      try {
        const rootInfo = await client.getRoot();
        const info = await client.getInfo();

        if (pin && (payload.pin || payload.clearPin === false)) {
          const currentSchedule = normalizeBool(info.schedule) ? 1 : 0;
          await client.postSettings({ schedule: currentSchedule, pin });
        }

        await device.applyRepairedConnection({
          protocol,
          host,
          port,
          legacyTls,
          username,
          password,
          pin,
          rootInfo,
        });

        return { ok: true };
      } catch (err) {
        if (err instanceof VenstarPinError) {
          throw localizeError(this.homey, err);
        }
        throw localizeError(this.homey, err);
      } finally {
        client.destroy();
      }
    });
  }
}

module.exports = ThermostatDriver;
