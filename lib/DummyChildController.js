'use strict';

const { parseFiniteNumber } = require('./PayloadParser');
const { roundTo } = require('./EnergyHierarchyEngine');

/**
 * Pure controller helpers for Flow-driven Dummy Child actions.
 * Validates numeric input, updates raw values in the hierarchy engine,
 * and returns the updated raw values plus all affected node IDs.
 */
function applySetEnergy(engine, deviceId, kwhInput) {
  const kwh = parseFiniteNumber(kwhInput);
  if (kwh === null) {
    throw new Error('Energy (kWh) must be a valid finite number');
  }

  const clampedKwh = kwh < 0 ? 0 : roundTo(kwh, 4);
  const warnings = kwh < 0
    ? [`Negative dummy energy (${kwh} kWh) clamped to 0 kWh`]
    : [];

  const affectedIds = engine.updateNodeValues(deviceId, { rawKwh: clampedKwh });
  return {
    rawKwh: clampedKwh,
    affectedIds,
    warnings,
  };
}

function applyAddEnergy(engine, deviceId, deltaKwhInput) {
  const deltaKwh = parseFiniteNumber(deltaKwhInput);
  if (deltaKwh === null) {
    throw new Error('Delta energy (kWh) must be a valid finite number');
  }

  const node = engine.getNode(deviceId);
  if (!node) {
    throw new Error(`Dummy child "${deviceId}" is not registered`);
  }

  const rawSum = (Number.isFinite(node.rawKwh) ? node.rawKwh : 0) + deltaKwh;
  const nextKwh = rawSum < 0 ? 0 : roundTo(rawSum, 4);
  const warnings = rawSum < 0
    ? [`Dummy energy sum (${roundTo(rawSum, 4)} kWh) clamped to 0 kWh`]
    : [];

  const affectedIds = engine.updateNodeValues(deviceId, { rawKwh: nextKwh });
  return {
    rawKwh: nextKwh,
    affectedIds,
    warnings,
  };
}

function applySetPower(engine, deviceId, wattsInput) {
  const watts = parseFiniteNumber(wattsInput);
  if (watts === null) {
    throw new Error('Power (W) must be a valid finite number');
  }

  const clampedWatts = watts < 0 ? 0 : roundTo(watts, 2);
  const warnings = watts < 0
    ? [`Negative dummy power (${watts} W) clamped to 0 W`]
    : [];

  const affectedIds = engine.updateNodeValues(deviceId, { rawWatts: clampedWatts });
  return {
    rawWatts: clampedWatts,
    affectedIds,
    warnings,
  };
}

module.exports = {
  applySetEnergy,
  applyAddEnergy,
  applySetPower,
};
