'use strict';

const { VenstarApiError } = require('./errors');

const DEFAULT_LIMITS_F = Object.freeze({
  heatMin: 35,
  heatMax: 99,
  coolMin: 35,
  coolMax: 99,
  delta: 2,
});

const DEFAULT_LIMITS_C = Object.freeze({
  heatMin: 2,
  heatMax: 37,
  coolMin: 2,
  coolMax: 37,
  delta: 1,
});

function round1(val) {
  return Math.round(val * 10) / 10;
}

function roundHalf(val) {
  return Math.round(val * 2) / 2;
}

function isFiniteNumber(val) {
  return typeof val === 'number' && Number.isFinite(val);
}

/**
 * Extracts and normalizes hardware temperature limits from /query/info with safe defaults.
 *
 * @param {object} info
 * @param {0|1} tempUnits - 0 = Fahrenheit, 1 = Celsius
 * @returns {{ heatMin: number, heatMax: number, coolMin: number, coolMax: number, delta: number }}
 */
function resolveHardwareLimits(info = {}, tempUnits = 0) {
  const defaults = tempUnits === 1 ? DEFAULT_LIMITS_C : DEFAULT_LIMITS_F;
  const heatMin = isFiniteNumber(info.heattempmin) ? info.heattempmin : defaults.heatMin;
  const heatMax = isFiniteNumber(info.heattempmax) ? info.heattempmax : defaults.heatMax;
  const coolMin = isFiniteNumber(info.cooltempmin) ? info.cooltempmin : defaults.coolMin;
  const coolMax = isFiniteNumber(info.cooltempmax) ? info.cooltempmax : defaults.coolMax;
  const rawDelta = isFiniteNumber(info.setpointdelta) && info.setpointdelta >= 0
    ? info.setpointdelta
    : defaults.delta;

  const safeHeatMax = Math.max(heatMin, heatMax);
  const safeCoolMax = Math.max(coolMin, coolMax);
  const maxFeasibleDelta = Math.max(0, safeCoolMax - heatMin);
  const delta = Math.min(rawDelta, maxFeasibleDelta);

  return {
    heatMin,
    heatMax: safeHeatMax,
    coolMin,
    coolMax: safeCoolMax,
    delta,
  };
}

/**
 * Converts a Venstar native temperature (°F when tempUnits === 0, °C when tempUnits === 1)
 * to Homey's canonical °C representation.
 *
 * @param {number} rawValue
 * @param {0|1} tempUnits
 * @param {boolean} [isSetpoint=false]
 * @returns {number|null}
 */
function venstarToHomeyTemp(rawValue, tempUnits = 0, isSetpoint = false) {
  if (!isFiniteNumber(rawValue)) return null;
  const celsius = tempUnits === 1 ? rawValue : ((rawValue - 32) * 5) / 9;
  return isSetpoint ? roundHalf(celsius) : round1(celsius);
}

/**
 * Converts a Homey °C setpoint to Venstar native units with ±1°F anti-snap-back protection.
 *
 * @param {number} targetC
 * @param {0|1} tempUnits
 * @param {{ prevC?: number|null, prevRaw?: number|null }} [context]
 * @returns {number}
 */
function homeyToVenstarTemp(targetC, tempUnits = 0, context = {}) {
  if (tempUnits === 1) {
    return roundHalf(targetC);
  }

  let rawF = Math.round((targetC * 9) / 5 + 32);
  const { prevC = null, prevRaw = null } = context || {};

  if (isFiniteNumber(prevC) && isFiniteNumber(prevRaw) && rawF === prevRaw) {
    if (targetC > prevC) rawF = prevRaw + 1;
    else if (targetC < prevC) rawF = prevRaw - 1;
  }

  return rawF;
}

/**
 * Computes the Auto-mode primary dial display temperature in Homey °C (rounded to 0.5°C).
 *
 * @param {number} rawHeat
 * @param {number} rawCool
 * @param {0|1} tempUnits
 * @returns {number|null}
 */
function computeAutoDisplayTargetC(rawHeat, rawCool, tempUnits = 0) {
  if (!isFiniteNumber(rawHeat) || !isFiniteNumber(rawCool)) return null;
  const heatC = tempUnits === 1 ? rawHeat : ((rawHeat - 32) * 5) / 9;
  const coolC = tempUnits === 1 ? rawCool : ((rawCool - 32) * 5) / 9;
  return roundHalf((heatC + coolC) / 2);
}

/**
 * Shifts both rawHeat and rawCool by an identical native-unit delta when the user adjusts
 * the primary target_temperature dial in Auto mode, preserving their exact spread up to rails.
 *
 * @param {object} opts
 * @param {number} opts.newTargetC
 * @param {number} opts.prevTargetC
 * @param {number} opts.rawHeat
 * @param {number} opts.rawCool
 * @param {0|1} opts.tempUnits
 * @param {{ heatMin: number, heatMax: number, coolMin: number, coolMax: number, delta: number }} opts.limits
 * @returns {{ rawHeat: number, rawCool: number }}
 */
function applyAutoTargetShift({ newTargetC, prevTargetC, rawHeat, rawCool, tempUnits = 0, limits }) {
  const safeLimits = resolveHardwareLimits({
    heattempmin: limits && limits.heatMin,
    heattempmax: limits && limits.heatMax,
    cooltempmin: limits && limits.coolMin,
    cooltempmax: limits && limits.coolMax,
    setpointdelta: limits && limits.delta,
  }, tempUnits);

  const diffC = newTargetC - prevTargetC;
  if (Math.abs(diffC) < 1e-6) {
    return { rawHeat, rawCool };
  }

  let deltaNative;
  if (tempUnits === 1) {
    deltaNative = roundHalf(diffC);
    if (deltaNative === 0) deltaNative = diffC > 0 ? 0.5 : -0.5;
  } else {
    deltaNative = Math.round((diffC * 9) / 5);
    if (deltaNative === 0) deltaNative = diffC > 0 ? 1 : -1;
  }

  // Pre-clamp deltaNative so neither endpoint violates hardware rails and spread stays intact.
  const minDelta = Math.max(safeLimits.heatMin - rawHeat, safeLimits.coolMin - rawCool);
  const maxDelta = Math.min(safeLimits.heatMax - rawHeat, safeLimits.coolMax - rawCool);

  let clampedDelta = deltaNative;
  if (minDelta <= maxDelta) {
    clampedDelta = Math.max(minDelta, Math.min(maxDelta, deltaNative));
  } else {
    clampedDelta = 0;
  }

  const nextHeat = rawHeat + clampedDelta;
  const nextCool = rawCool + clampedDelta;

  return enforceDeadbandAndClamp({
    rawHeat: nextHeat,
    rawCool: nextCool,
    editedField: 'mode',
    tempUnits,
    limits: safeLimits,
  });
}

/**
 * Clamps heat/cool setpoints into hardware limits and enforces Venstar's setpointdelta deadband.
 *
 * @param {object} opts
 * @param {number} opts.rawHeat
 * @param {number} opts.rawCool
 * @param {'heat'|'cool'|'both'|'mode'} opts.editedField
 * @param {0|1} [opts.tempUnits=0]
 * @param {{ heatMin: number, heatMax: number, coolMin: number, coolMax: number, delta: number }} opts.limits
 * @returns {{ rawHeat: number, rawCool: number }}
 */
function enforceDeadbandAndClamp({ rawHeat, rawCool, editedField, tempUnits = 0, limits }) {
  const safeLimits = resolveHardwareLimits({
    heattempmin: limits && limits.heatMin,
    heattempmax: limits && limits.heatMax,
    cooltempmin: limits && limits.coolMin,
    cooltempmax: limits && limits.coolMax,
    setpointdelta: limits && limits.delta,
  }, tempUnits);

  const { heatMin, heatMax, coolMin, coolMax, delta } = safeLimits;
  const stepRound = (v) => (tempUnits === 1 ? roundHalf(v) : Math.round(v));

  let nextHeat = stepRound(Math.max(heatMin, Math.min(heatMax, rawHeat)));
  let nextCool = stepRound(Math.max(coolMin, Math.min(coolMax, rawCool)));

  if (editedField === 'both') {
    if (nextCool - nextHeat < delta - 1e-6) {
      const unit = tempUnits === 1 ? '°C' : '°F';
      throw new VenstarApiError(
        `Cool setpoint must be at least ${delta} ${unit} higher than Heat setpoint.`,
        {
          i18nKey: 'errors.deadband_violation',
          i18nArgs: { delta: String(delta), unit },
        },
      );
    }
    return { rawHeat: nextHeat, rawCool: nextCool };
  }

  if (nextCool - nextHeat < delta - 1e-6) {
    if (editedField === 'heat') {
      nextCool = stepRound(Math.min(coolMax, nextHeat + delta));
      if (nextCool - nextHeat < delta - 1e-6) {
        nextHeat = stepRound(Math.max(heatMin, nextCool - delta));
      }
    } else if (editedField === 'cool') {
      nextHeat = stepRound(Math.max(heatMin, nextCool - delta));
      if (nextCool - nextHeat < delta - 1e-6) {
        nextCool = stepRound(Math.min(coolMax, nextHeat + delta));
      }
    } else if (editedField === 'mode') {
      // Expanding into Auto mode: push cool up first, then pull heat down if cool hits rail.
      nextCool = stepRound(Math.min(coolMax, nextHeat + delta));
      if (nextCool - nextHeat < delta - 1e-6) {
        nextHeat = stepRound(Math.max(heatMin, nextCool - delta));
      }
    }
  }

  return { rawHeat: nextHeat, rawCool: nextCool };
}

/**
 * Computes Homey UI min/max options in °C clamped safely to [4, 40] °C.
 *
 * @param {number} rawMin
 * @param {number} rawMax
 * @param {0|1} tempUnits
 * @returns {{ min: number, max: number, step: number }}
 */
function computeUiTempBounds(rawMin, rawMax, tempUnits = 0) {
  const minC = venstarToHomeyTemp(rawMin, tempUnits, true);
  const maxC = venstarToHomeyTemp(rawMax, tempUnits, true);
  const clampedMin = Math.max(4, Math.min(39, isFiniteNumber(minC) ? minC : 4));
  const clampedMax = Math.max(clampedMin + 0.5, Math.min(40, isFiniteNumber(maxC) ? maxC : 37));
  return { min: clampedMin, max: clampedMax, step: 0.5 };
}

function isValidTemperatureC(tempC) {
  return isFiniteNumber(tempC) && tempC >= -40 && tempC <= 85;
}

function isValidHumidity(hum) {
  return isFiniteNumber(hum) && hum >= 0 && hum <= 100;
}

function isValidCo2(co2) {
  return isFiniteNumber(co2) && co2 >= 200 && co2 <= 10000;
}

function isValidIaq(iaq) {
  return isFiniteNumber(iaq) && iaq >= 0 && iaq <= 500;
}

function isValidBattery(batt) {
  return isFiniteNumber(batt) && batt >= 0 && batt <= 100;
}

module.exports = {
  DEFAULT_LIMITS_F,
  DEFAULT_LIMITS_C,
  round1,
  roundHalf,
  resolveHardwareLimits,
  venstarToHomeyTemp,
  homeyToVenstarTemp,
  computeAutoDisplayTargetC,
  applyAutoTargetShift,
  enforceDeadbandAndClamp,
  computeUiTempBounds,
  isValidTemperatureC,
  isValidHumidity,
  isValidCo2,
  isValidIaq,
  isValidBattery,
};
