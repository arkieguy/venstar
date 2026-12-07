'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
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
} = require('../lib/temperature-math');
const { VenstarApiError } = require('../lib/errors');

test('venstarToHomeyTemp converts Fahrenheit and Celsius with proper rounding', () => {
  assert.equal(venstarToHomeyTemp(68, 0, false), 20);
  assert.equal(venstarToHomeyTemp(71, 0, false), 21.7);
  assert.equal(venstarToHomeyTemp(71, 0, true), 21.5);
  assert.equal(venstarToHomeyTemp(21.3, 1, false), 21.3);
  assert.equal(venstarToHomeyTemp(21.3, 1, true), 21.5);
  assert.equal(venstarToHomeyTemp(null, 0, false), null);
});

test('homeyToVenstarTemp prevents ±0.5°C snap-back in Fahrenheit mode', () => {
  // 70°F = 21.11°C -> rounded to 21.0°C in Homey; user taps +0.5°C -> 21.5°C -> 70.7°F -> 71°F
  assert.equal(homeyToVenstarTemp(21.5, 0, { prevC: 21.0, prevRaw: 70 }), 71);
  // Case where round(targetC * 9/5 + 32) equals prevRaw: 21.5°C (71°F) tapped down to 21.0°C -> 69.8°F -> 70°F
  assert.equal(homeyToVenstarTemp(21.0, 0, { prevC: 21.5, prevRaw: 71 }), 70);
  // Subtle edge: 68°F (20.0°C), small downward nudge 19.7°C (67.46°F -> 67°F); even tiny 19.9°C -> forced 67°F
  assert.equal(homeyToVenstarTemp(19.9, 0, { prevC: 20.0, prevRaw: 68 }), 67);
  assert.equal(homeyToVenstarTemp(20.1, 0, { prevC: 20.0, prevRaw: 68 }), 69);
  // Celsius mode rounds to 0.5°C
  assert.equal(homeyToVenstarTemp(21.26, 1), 21.5);
});

test('applyAutoTargetShift preserves exact odd/even spread and respects hardware rails', () => {
  const limits = { heatMin: 50, heatMax: 90, coolMin: 55, coolMax: 95, delta: 3 };
  const prevMid = computeAutoDisplayTargetC(68, 73, 0); // 70.5°F = 21.39°C -> 21.5°C
  assert.equal(prevMid, 21.5);

  // Tap +0.5°C: shifts both by +1°F, preserving exact 5°F spread (69 / 74)
  const up = applyAutoTargetShift({
    newTargetC: 22.0,
    prevTargetC: 21.5,
    rawHeat: 68,
    rawCool: 73,
    tempUnits: 0,
    limits,
  });
  assert.deepEqual(up, { rawHeat: 69, rawCool: 74 });

  // Rail pre-clamp: shifting (88, 93) up by +5°C (+9°F) clamps delta to +2°F (90, 95) preserving spread
  const clamped = applyAutoTargetShift({
    newTargetC: 38.0,
    prevTargetC: 32.5,
    rawHeat: 88,
    rawCool: 93,
    tempUnits: 0,
    limits,
  });
  assert.deepEqual(clamped, { rawHeat: 90, rawCool: 95 });
});

test('enforceDeadbandAndClamp nudges opposing setpoint on heat/cool edit and expands on mode=auto', () => {
  const limits = { heatMin: 50, heatMax: 90, coolMin: 55, coolMax: 95, delta: 3 };

  // Heat edit encroaching on cool pushes cool up
  assert.deepEqual(
    enforceDeadbandAndClamp({ rawHeat: 73, rawCool: 74, editedField: 'heat', tempUnits: 0, limits }),
    { rawHeat: 73, rawCool: 76 },
  );

  // Cool edit encroaching on heat pulls heat down
  assert.deepEqual(
    enforceDeadbandAndClamp({ rawHeat: 72, rawCool: 73, editedField: 'cool', tempUnits: 0, limits }),
    { rawHeat: 70, rawCool: 73 },
  );

  // Mode switch to Auto when heat/cool are closer than delta expands cleanly
  assert.deepEqual(
    enforceDeadbandAndClamp({ rawHeat: 72, rawCool: 72, editedField: 'mode', tempUnits: 0, limits }),
    { rawHeat: 72, rawCool: 75 },
  );

  // Mode switch near upper rail pulls heat down once cool hits max
  assert.deepEqual(
    enforceDeadbandAndClamp({ rawHeat: 94, rawCool: 95, editedField: 'mode', tempUnits: 0, limits }),
    { rawHeat: 90, rawCool: 95 },
  );

  // Atomic dual-setpoint violation throws VenstarApiError with i18nKey
  assert.throws(
    () => enforceDeadbandAndClamp({ rawHeat: 72, rawCool: 73, editedField: 'both', tempUnits: 0, limits }),
    (err) => err instanceof VenstarApiError && err.i18nKey === 'errors.deadband_violation',
  );
});

test('resolveHardwareLimits provides safe fallbacks for older Explorer firmware', () => {
  const f = resolveHardwareLimits({}, 0);
  assert.deepEqual(f, { heatMin: 35, heatMax: 99, coolMin: 35, coolMax: 99, delta: 2 });

  const c = resolveHardwareLimits({}, 1);
  assert.deepEqual(c, { heatMin: 2, heatMax: 37, coolMin: 2, coolMax: 37, delta: 1 });

  // Commercial 99°F maps up to 37°C (not clipped to 35°C)
  const bounds = computeUiTempBounds(50, 99, 0);
  assert.equal(bounds.min, 10);
  assert.equal(bounds.max, 37);
  assert.equal(bounds.step, 0.5);
});

test('sanity bounds reject sentinel and out-of-range readings', () => {
  assert.equal(isValidTemperatureC(21.5), true);
  assert.equal(isValidTemperatureC(-45), false);
  assert.equal(isValidTemperatureC(99), false);
  assert.equal(isValidHumidity(45), true);
  assert.equal(isValidHumidity(105), false);
  assert.equal(isValidCo2(600), true);
  assert.equal(isValidCo2(50), false);
  assert.equal(isValidIaq(120), true);
  assert.equal(isValidIaq(600), false);
  assert.equal(isValidBattery(85), true);
  assert.equal(isValidBattery(-1), false);
});
