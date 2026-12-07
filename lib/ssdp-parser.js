'use strict';

const USN_REGEX = /^(?:colortouch|venstar:thermostat):ecp:([0-9a-f]{2}(?::?[0-9a-f]{2}){5})(?::name:([^:]+))?(?::type:([^:]+))?/i;

/**
 * Normalizes a MAC address string to 12 lowercase hex characters without separators.
 *
 * @param {string} raw
 * @returns {string|null}
 */
function normalizeMac(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const hex = raw.replace(/[^0-9a-f]/gi, '').toLowerCase();
  return /^[0-9a-f]{12}$/.test(hex) ? hex : null;
}

/**
 * Safely URL-decodes a string without throwing on malformed percent sequences.
 *
 * @param {string} value
 * @returns {string}
 */
function safeDecodeUri(value) {
  if (!value) return '';
  try {
    return decodeURIComponent(value.replace(/\+/g, ' ')).trim();
  } catch {
    return String(value).trim();
  }
}

/**
 * Parses a Venstar SSDP USN header across ColorTouch and Explorer firmware formats.
 * Examples:
 * - colortouch:ecp:00:23:a7:3a:b2:72:name:Living%20Room:type:residential
 * - venstar:thermostat:ecp:0023a73ab272:name:Office:type:commercial
 *
 * @param {string} usn
 * @returns {{ mac: string, name: string|null, type: string|null }|null}
 */
function parseUsn(usn) {
  if (!usn || typeof usn !== 'string') return null;
  const match = usn.trim().match(USN_REGEX);
  if (!match) return null;

  const mac = normalizeMac(match[1]);
  if (!mac) return null;

  const name = match[2] ? safeDecodeUri(match[2]) : null;
  const typeRaw = match[3] ? safeDecodeUri(match[3]).toLowerCase() : null;
  let type = null;
  if (typeRaw === 'residential' || typeRaw === 'res') type = 'residential';
  else if (typeRaw === 'commercial' || typeRaw === 'com') type = 'commercial';
  else if (typeRaw) type = typeRaw;

  return { mac, name, type };
}

/**
 * Parses an SSDP Location header into { protocol, host, port }.
 * Falls back to http://<fallbackAddress>:80 if Location is missing or unparseable.
 *
 * @param {string|null|undefined} location
 * @param {string|null|undefined} fallbackAddress
 * @returns {{ protocol: 'http'|'https', host: string, port: number }|null}
 */
function parseLocation(location, fallbackAddress = null) {
  if (location && typeof location === 'string') {
    try {
      const parsed = new URL(location.trim());
      const protocol = parsed.protocol === 'https:' ? 'https' : 'http';
      const host = parsed.hostname;
      if (host) {
        const port = parsed.port
          ? Number(parsed.port)
          : (protocol === 'https' ? 443 : 80);
        if (Number.isInteger(port) && port >= 1 && port <= 65535) {
          return { protocol, host, port };
        }
      }
    } catch {
      // Fall through to fallbackAddress
    }
  }

  if (fallbackAddress && typeof fallbackAddress === 'string' && fallbackAddress.trim()) {
    return {
      protocol: 'http',
      host: fallbackAddress.trim(),
      port: 80,
    };
  }

  return null;
}

/**
 * Formats a normalized 12-hex MAC as colon-separated uppercase (e.g., 00:23:A7:3A:B2:72).
 *
 * @param {string|null} mac
 * @returns {string}
 */
function formatMacColon(mac) {
  const norm = normalizeMac(mac);
  if (!norm) return '';
  return norm.match(/.{2}/g).join(':').toUpperCase();
}

module.exports = {
  parseUsn,
  parseLocation,
  normalizeMac,
  formatMacColon,
};
