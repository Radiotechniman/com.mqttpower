'use strict';

function round1(value) {
  return Math.round(value * 10) / 10;
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

function toArray(collection) {
  if (!collection) return [];
  if (Array.isArray(collection)) return collection;
  if (typeof collection === 'object') return Object.values(collection);
  return [];
}

function extractCapabilityNumber(device, capabilityId) {
  if (!device) return null;
  const capObj = device.capabilitiesObj && device.capabilitiesObj[capabilityId];
  if (capObj && typeof capObj.value === 'number' && Number.isFinite(capObj.value)) {
    return capObj.value;
  }
  if (typeof device[capabilityId] === 'number' && Number.isFinite(device[capabilityId])) {
    return device[capabilityId];
  }
  return null;
}

function toFiniteNumber(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val.trim());
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function getApproximationConfig(device) {
  const s = (device && device.settings) || {};
  const approx = (device && device.energyObj && device.energyObj.approximation)
    || (device && device.energy && device.energy.approximation)
    || {};

  const usageConstant = toFiniteNumber(
    s.energy_value_constant !== undefined && s.energy_value_constant !== null && s.energy_value_constant !== ''
      ? s.energy_value_constant
      : approx.usageConstant,
  );
  const usageOn = toFiniteNumber(
    s.energy_value_on !== undefined && s.energy_value_on !== null && s.energy_value_on !== ''
      ? s.energy_value_on
      : approx.usageOn,
  );
  const usageOff = toFiniteNumber(
    s.energy_value_off !== undefined && s.energy_value_off !== null && s.energy_value_off !== ''
      ? s.energy_value_off
      : approx.usageOff,
  );

  return { usageConstant, usageOn, usageOff };
}

/**
 * Extracts live power (Watts) from a Homey device:
 * 1) Real `measure_power` capability
 * 2) Homey's computed `energyObj.W` (includes constant & on/off approximation)
 * 3) Direct approximation fallback (`usageConstant` / `usageOn` / `usageOff`)
 *
 * @param {object} device
 * @returns {{watts: number|null, source: string|null}}
 */
function extractDevicePower(device) {
  if (!device) return { watts: null, source: null };

  const measured = extractCapabilityNumber(device, 'measure_power');
  if (measured !== null) {
    return { watts: measured, source: 'measure_power' };
  }

  if (device.energyObj && typeof device.energyObj.W === 'number' && Number.isFinite(device.energyObj.W)) {
    return { watts: device.energyObj.W, source: 'energyObj' };
  }

  const { usageConstant, usageOn, usageOff } = getApproximationConfig(device);
  if (usageConstant !== null) {
    return { watts: usageConstant, source: 'approximation' };
  }

  if (usageOn !== null || usageOff !== null) {
    const onoffCap = device.capabilitiesObj && device.capabilitiesObj.onoff;
    const isOn = onoffCap ? Boolean(onoffCap.value) : false;
    if (isOn) {
      const dimCap = device.capabilitiesObj && device.capabilitiesObj.dim;
      const dimVal = dimCap && typeof dimCap.value === 'number' && Number.isFinite(dimCap.value)
        ? Math.max(0, Math.min(1, dimCap.value))
        : 1;
      const onW = usageOn !== null ? usageOn : 0;
      const offW = usageOff !== null ? usageOff : 0;
      return { watts: offW + (onW - offW) * dimVal, source: 'approximation' };
    }
    return { watts: usageOff !== null ? usageOff : 0, source: 'approximation' };
  }

  return { watts: null, source: null };
}

function hasPowerCapability(device) {
  if (!device) return false;
  if (Array.isArray(device.capabilities) && device.capabilities.includes('measure_power')) {
    return true;
  }
  if (device.capabilitiesObj && device.capabilitiesObj.measure_power) {
    return true;
  }
  if (device.energyObj && typeof device.energyObj.W === 'number' && Number.isFinite(device.energyObj.W)) {
    return true;
  }
  const { usageConstant, usageOn, usageOff } = getApproximationConfig(device);
  return usageConstant !== null || usageOn !== null || usageOff !== null;
}

function isHomeyEnergyExcluded(device) {
  if (!device) return false;
  if (device.energyObj && device.energyObj.exclude === true) return true;
  if (device.settings && (device.settings.energy_exclude === true || device.settings.exclude_from_energy === true)) {
    return true;
  }
  return false;
}

function isCumulativeMeter(device) {
  return Boolean(device && device.energyObj && device.energyObj.cumulative === true);
}

function isSolarDevice(device) {
  if (!device) return false;
  return device.class === 'solarpanel' || device.virtualClass === 'solarpanel';
}

function isMqttPowerAppDevice(device) {
  if (!device) return false;
  const driverUri = device.driverUri || device.ownerUri || '';
  return String(driverUri).includes('com.mqttpower.rtm');
}

function buildZoneMaps(zonesInput) {
  const zoneList = toArray(zonesInput);
  const rawZones = new Map();

  for (const z of zoneList) {
    if (!z || !z.id) continue;
    rawZones.set(z.id, {
      id: z.id,
      name: z.name || 'Zone',
      parentId: z.parent || null,
    });
  }

  let rootZoneId = null;
  for (const z of rawZones.values()) {
    if (!z.parentId || !rawZones.has(z.parentId)) {
      if (!rootZoneId) {
        rootZoneId = z.id;
      }
    }
  }

  if (!rootZoneId) {
    rootZoneId = '__root__';
    rawZones.set(rootZoneId, {
      id: rootZoneId,
      name: 'Home',
      parentId: null,
    });
  }

  // Build paths safely (guarding against malformed parent cycles)
  const getPath = (zoneId) => {
    const parts = [];
    const seen = new Set();
    let cursor = zoneId;
    while (cursor && rawZones.has(cursor) && !seen.has(cursor)) {
      seen.add(cursor);
      const z = rawZones.get(cursor);
      parts.unshift(z.name);
      cursor = z.parentId;
    }
    return parts;
  };

  return { rawZones, rootZoneId, getPath };
}

function resolveP1Device(deviceList, excludedSet, config) {
  const mode = config.p1DeviceId || 'auto';
  if (mode === 'none') {
    return null;
  }

  if (mode !== 'auto') {
    const manual = deviceList.find((d) => d && d.id === mode);
    if (manual && extractCapabilityNumber(manual, 'measure_power') !== null) {
      return manual;
    }
    return null;
  }

  // Auto-detect: first non-excluded cumulative whole-home meter with numeric measure_power
  return deviceList.find((d) => (
    d
    && !excludedSet.has(d.id)
    && isCumulativeMeter(d)
    && extractCapabilityNumber(d, 'measure_power') !== null
  )) || null;
}

/**
 * Builds a complete hierarchical live-power snapshot for the Homey Widget and Web Dashboard.
 *
 * @param {object} params
 * @param {object|Array} params.zones Zones from HomeyAPI
 * @param {object|Array} params.devices Devices from HomeyAPI
 * @param {object} [params.config]
 * @param {string[]} [params.config.excludedDeviceIds]
 * @param {boolean} [params.config.respectHomeyExclude=true]
 * @param {string} [params.config.p1DeviceId='auto']
 * @returns {object}
 */
function buildEnergySnapshot({ zones, devices, config = {} }) {
  const excludedSet = new Set(Array.isArray(config.excludedDeviceIds) ? config.excludedDeviceIds : []);
  const respectHomeyExclude = config.respectHomeyExclude !== false;

  const { rawZones, rootZoneId, getPath } = buildZoneMaps(zones);
  const deviceList = toArray(devices);

  const p1Device = resolveP1Device(deviceList, excludedSet, config);
  const p1RawWatts = p1Device ? extractCapabilityNumber(p1Device, 'measure_power') : null;

  // Prepare zone accumulator nodes
  const zonesById = {};
  for (const z of rawZones.values()) {
    zonesById[z.id] = {
      id: z.id,
      name: z.name,
      parentId: z.parentId && rawZones.has(z.parentId) ? z.parentId : null,
      path: getPath(z.id),
      totalWatts: 0,
      directWatts: 0,
      deviceCount: 0,
      childZoneIds: [],
      directDevices: [],
    };
  }

  for (const z of Object.values(zonesById)) {
    if (z.parentId && zonesById[z.parentId] && z.id !== z.parentId) {
      zonesById[z.parentId].childZoneIds.push(z.id);
    } else if (z.id !== rootZoneId) {
      // Orphan top-level zone: attach under root
      z.parentId = rootZoneId;
      zonesById[rootZoneId].childZoneIds.push(z.id);
    }
  }

  let includedCount = 0;
  let excludedCount = 0;
  let productionWatts = 0;

  for (const device of deviceList) {
    if (!device || !device.id || !hasPowerCapability(device)) {
      continue;
    }

    const { watts, source: powerSource } = extractDevicePower(device);
    if (watts === null) {
      continue;
    }

    // Never count the main P1 meter or other cumulative whole-home meters as individual room loads
    if (p1Device && device.id === p1Device.id) {
      continue;
    }
    if (isCumulativeMeter(device)) {
      continue;
    }

    const customExcluded = excludedSet.has(device.id);
    const homeyExcluded = respectHomeyExclude && isHomeyEnergyExcluded(device);
    if (customExcluded || homeyExcluded) {
      excludedCount += 1;
      continue;
    }

    // Track solar panel generation separately so it doesn't distort consumption slices
    if (isSolarDevice(device)) {
      productionWatts += Math.abs(watts);
      continue;
    }

    const positiveWatts = watts > 0 ? round1(watts) : 0;
    const kwh = extractCapabilityNumber(device, 'meter_power');
    const zoneId = device.zone && zonesById[device.zone] ? device.zone : rootZoneId;
    const zone = zonesById[zoneId];

    zone.directDevices.push({
      id: device.id,
      name: device.name || device.id,
      watts: positiveWatts,
      kwh: kwh !== null ? round3(kwh) : null,
      zoneId,
      zoneName: zone.name,
      className: device.class || 'other',
      isMqttPower: isMqttPowerAppDevice(device),
      isEstimated: powerSource !== 'measure_power',
    });

    zone.directWatts = round1(zone.directWatts + positiveWatts);
    includedCount += 1;
  }

  // Recursively aggregate totals bottom-up and sort children/devices by descending Watts
  const visited = new Set();
  const aggregate = (zoneId) => {
    if (visited.has(zoneId)) {
      return { watts: 0, count: 0 };
    }
    visited.add(zoneId);

    const zone = zonesById[zoneId];
    zone.directDevices.sort((a, b) => (b.watts - a.watts) || a.name.localeCompare(b.name));

    let totalWatts = zone.directWatts;
    let totalCount = zone.directDevices.length;

    for (const childId of zone.childZoneIds) {
      const childTotals = aggregate(childId);
      totalWatts += childTotals.watts;
      totalCount += childTotals.count;
    }

    zone.totalWatts = round1(totalWatts);
    zone.deviceCount = totalCount;
    zone.childZoneIds.sort((a, b) => (
      (zonesById[b].totalWatts - zonesById[a].totalWatts)
      || zonesById[a].name.localeCompare(zonesById[b].name)
    ));

    return { watts: zone.totalWatts, count: zone.deviceCount };
  };

  aggregate(rootZoneId);

  const measuredWatts = zonesById[rootZoneId].totalWatts;
  const roundedProduction = round1(productionWatts);
  const p1Watts = p1RawWatts !== null ? round1(p1RawWatts) : null;

  let otherWatts = 0;
  if (p1Watts !== null) {
    const estimatedHomeWatts = Math.max(0, p1Watts + roundedProduction);
    otherWatts = round1(Math.max(0, estimatedHomeWatts - measuredWatts));
  }

  const totalWatts = round1(measuredWatts + otherWatts);

  return {
    generatedAt: new Date().toISOString(),
    rootZoneId,
    summary: {
      totalWatts,
      measuredWatts,
      otherWatts,
      p1Watts,
      p1DeviceId: p1Device ? p1Device.id : null,
      p1DeviceName: p1Device ? (p1Device.name || p1Device.id) : null,
      productionWatts: roundedProduction,
      deviceCount: includedCount,
      excludedCount,
    },
    zonesById,
  };
}

/**
 * Lists all Homey devices that expose `measure_power` so users can include/exclude
 * any device (MQTT Power & Energy or any other Homey app) in App Settings.
 */
function listAllPowerDevices({ zones, devices, config = {} }) {
  const excludedSet = new Set(Array.isArray(config.excludedDeviceIds) ? config.excludedDeviceIds : []);
  const respectHomeyExclude = config.respectHomeyExclude !== false;

  const { rawZones, getPath } = buildZoneMaps(zones);
  const deviceList = toArray(devices);
  const p1Device = resolveP1Device(deviceList, excludedSet, config);

  const items = [];
  for (const device of deviceList) {
    if (!device || !device.id || !hasPowerCapability(device)) {
      continue;
    }

    const { watts, source: powerSource } = extractDevicePower(device);
    const zonePath = device.zone && rawZones.has(device.zone)
      ? getPath(device.zone).join(' / ')
      : 'Home';

    const homeyExcluded = isHomeyEnergyExcluded(device);
    const customExcluded = excludedSet.has(device.id);
    const cumulative = isCumulativeMeter(device);
    const isP1 = Boolean(p1Device && p1Device.id === device.id);

    items.push({
      id: device.id,
      name: device.name || device.id,
      zoneId: device.zone || null,
      zonePath,
      watts: watts !== null ? round1(watts) : null,
      className: device.class || 'other',
      isMqttPower: isMqttPowerAppDevice(device),
      isEstimated: powerSource !== 'measure_power',
      isCumulative: cumulative,
      isP1,
      homeyExcluded,
      customExcluded,
      effectivelyExcluded: customExcluded || (respectHomeyExclude && homeyExcluded),
    });
  }

  items.sort((a, b) => (
    a.zonePath.localeCompare(b.zonePath)
    || a.name.localeCompare(b.name)
  ));

  return {
    devices: items,
    detectedP1Id: p1Device ? p1Device.id : null,
    detectedP1Name: p1Device ? (p1Device.name || p1Device.id) : null,
  };
}

module.exports = {
  buildEnergySnapshot,
  listAllPowerDevices,
  extractCapabilityNumber,
  extractDevicePower,
  isHomeyEnergyExcluded,
  isCumulativeMeter,
};
