'use strict';

class VenstarError extends Error {
  constructor(message, { i18nKey = null, i18nArgs = null, code = null, cause = null } = {}) {
    super(message);
    this.name = this.constructor.name;
    this.i18nKey = i18nKey;
    this.i18nArgs = i18nArgs;
    if (code) this.code = code;
    if (cause) this.cause = cause;
  }
}

class VenstarNetworkError extends VenstarError {
  constructor(message, opts = {}) {
    super(message, { i18nKey: 'errors.network_unreachable', ...opts });
  }
}

class VenstarTlsError extends VenstarError {
  constructor(message, { legacyEligible = true, ...opts } = {}) {
    super(message, {
      i18nKey: legacyEligible ? 'errors.tls_legacy_required' : 'errors.tls_wrong_protocol',
      ...opts,
    });
    this.legacyEligible = legacyEligible;
  }
}

class VenstarAuthError extends VenstarError {
  constructor(message, { scheme = null, statusCode = 401, ...opts } = {}) {
    super(message, { i18nKey: 'errors.invalid_credentials', ...opts });
    this.scheme = scheme;
    this.statusCode = statusCode;
  }
}

class VenstarPinError extends VenstarError {
  constructor(message, { reason = null, ...opts } = {}) {
    super(message, { i18nKey: 'errors.pin_required_or_invalid', ...opts });
    this.reason = reason;
  }
}

class VenstarApiError extends VenstarError {
  constructor(message, { reason = null, endpoint = null, ...opts } = {}) {
    super(message, {
      i18nKey: opts.i18nKey || 'errors.api_rejected',
      i18nArgs: opts.i18nArgs || (reason ? { reason } : null),
      ...opts,
    });
    this.reason = reason;
    this.endpoint = endpoint;
  }
}

/**
 * Translates any VenstarError (or standard Error) at the Homey boundary.
 *
 * @param {object} homey - Homey instance providing `__(key, args)`
 * @param {Error} err - Error to localize
 * @returns {Error}
 */
function localizeError(homey, err) {
  if (err && err.i18nKey && homey && typeof homey.__ === 'function') {
    const translated = homey.__(err.i18nKey, err.i18nArgs || {});
    if (translated && translated !== err.i18nKey) {
      const wrapped = new Error(translated);
      wrapped.code = err.code;
      wrapped.i18nKey = err.i18nKey;
      wrapped.originalName = err.name;
      return wrapped;
    }
  }
  return err;
}

module.exports = {
  VenstarError,
  VenstarNetworkError,
  VenstarTlsError,
  VenstarAuthError,
  VenstarPinError,
  VenstarApiError,
  localizeError,
};
