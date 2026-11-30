'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildEnergySnapshot,
  listAllPowerDevices,
} = require('../lib/EnergyDashboardService');

const sampleZones = {
  home: { id: 'home', name: 'Home', parent: null },
  ground: { id: 'ground', name: 'Ground Floor', parent: 'home' },
  first: { id: 'first', name: 'First Floor', parent: 'home' },
  living: { id: 'living', name: 'Living Room', parent: 'ground' },
  kitchen: { id: 'kitchen', name: 'Kitchen', parent: 'ground' },
  office: { id: 'office', name: 'Office', parent: 'first' },
};

const sampleDevices = {
  p1: {
    id: 'p1',
    name: 'P1 Smart Meter',
    zone: 'ground',
    capabilities: ['measure_power', 'meter_power'],
    capabilitiesObj: { measure_power: { value: 850 }, meter_power: { value: 12000 } },
    energyObj: { cumulative: true },
    class: 'sensor',
  },
  tv: {
    id: 'tv',
    name: 'Living Room TV',
    zone: 'living',
    capabilities: ['measure_power', 'meter_power'],
    capabilitiesObj: { measure_power: { value: 140 }, meter_power: { value: 210.5 } },
    driverUri: 'homey:app:com.mqttpower.rtm',
    class: 'sensor',
  },
  fridge: {
    id: 'fridge',
    name: 'Fridge Plug (Shelly)',
    zone: 'kitchen',
    capabilities: ['measure_power'],
    capabilitiesObj: { measure_power: { value: 85 } },
    driverUri: 'homey:app:cloud.shelly',
    class: 'socket',
  },
  pc: {
    id: 'pc',
    name: 'Workstation',
    zone: 'office',
    capabilities: ['measure_power'],
    capabilitiesObj: { measure_power: { value: 225 } },
    driverUri: 'homey:app:com.tuya',
    class: 'socket',
  },
  homeyExcludedPlug: {
    id: 'homeyExcludedPlug',
    name: 'Duplicate Strip',
    zone: 'living',
    capabilities: ['measure_power'],
    capabilitiesObj: { measure_power: { value: 99 } },
    energyObj: { exclude: true },
    class: 'socket',
  },
  solar: {
    id: 'solar',
    name: 'Roof Solar Inverter',
    zone: 'first',
    capabilities: ['measure_power'],
    capabilitiesObj: { measure_power: { value: 300 } },
    class: 'solarpanel',
  },
};

test('aggregates live Watts across Home -> Floors -> Rooms -> Devices and computes Other from P1 + Solar', () => {
  const snap = buildEnergySnapshot({
    zones: sampleZones,
    devices: sampleDevices,
    config: { respectHomeyExclude: true, p1DeviceId: 'auto' },
  });

  assert.equal(snap.rootZoneId, 'home');
  assert.equal(snap.summary.p1DeviceId, 'p1');
  assert.equal(snap.summary.p1Watts, 850);
  assert.equal(snap.summary.productionWatts, 300);

  // Measured: TV (140) + Fridge (85) + PC (225) = 450 W (P1, Solar, and Homey-excluded plug are not counted as room loads)
  assert.equal(snap.summary.measuredWatts, 450);
  assert.equal(snap.summary.deviceCount, 3);
  assert.equal(snap.summary.excludedCount, 1);

  // Estimated home consumption = P1 (850) + Solar (300) = 1150 W -> Other = 1150 - 450 = 700 W
  assert.equal(snap.summary.otherWatts, 700);
  assert.equal(snap.summary.totalWatts, 1150);

  // Check zone rollups
  assert.equal(snap.zonesById.living.totalWatts, 140);
  assert.equal(snap.zonesById.kitchen.totalWatts, 85);
  assert.equal(snap.zonesById.ground.totalWatts, 225); // 140 + 85
  assert.equal(snap.zonesById.office.totalWatts, 225);
  assert.equal(snap.zonesById.first.totalWatts, 225);
  assert.equal(snap.zonesById.home.totalWatts, 450);
});

test('custom excludedDeviceIds excludes any Homey device (including non-MQTT apps)', () => {
  const snap = buildEnergySnapshot({
    zones: sampleZones,
    devices: sampleDevices,
    config: {
      excludedDeviceIds: ['fridge', 'pc'],
      respectHomeyExclude: true,
      p1DeviceId: 'none',
    },
  });

  assert.equal(snap.summary.p1DeviceId, null);
  assert.equal(snap.summary.otherWatts, 0);
  assert.equal(snap.summary.measuredWatts, 140); // Only TV left
  assert.equal(snap.summary.totalWatts, 140);
  assert.equal(snap.summary.deviceCount, 1);
  assert.equal(snap.summary.excludedCount, 3); // fridge + pc + homeyExcludedPlug
  assert.equal(snap.zonesById.office.totalWatts, 0);
  assert.equal(snap.zonesById.kitchen.totalWatts, 0);
});

test('respectHomeyExclude=false includes devices excluded in Homey settings unless custom-excluded', () => {
  const snap = buildEnergySnapshot({
    zones: sampleZones,
    devices: sampleDevices,
    config: {
      respectHomeyExclude: false,
      p1DeviceId: 'none',
    },
  });

  assert.equal(snap.summary.measuredWatts, 549); // 450 + 99
  assert.equal(snap.zonesById.living.totalWatts, 239); // 140 + 99
});

test('listAllPowerDevices lists all power devices across apps with zone paths and exclusion metadata', () => {
  const list = listAllPowerDevices({
    zones: sampleZones,
    devices: sampleDevices,
    config: { excludedDeviceIds: ['pc'], respectHomeyExclude: true },
  });

  assert.equal(list.detectedP1Id, 'p1');
  assert.equal(list.devices.length, 6);

  const pc = list.devices.find((d) => d.id === 'pc');
  assert.equal(pc.zonePath, 'Home / First Floor / Office');
  assert.equal(pc.customExcluded, true);
  assert.equal(pc.effectivelyExcluded, true);
  assert.equal(pc.isMqttPower, false);

  const tv = list.devices.find((d) => d.id === 'tv');
  assert.equal(tv.isMqttPower, true);
  assert.equal(tv.effectivelyExcluded, false);
});

test('includes devices with Homey constant power (usageConstant / energy_value_constant) and energyObj.W approximation', () => {
  const approxDevices = {
    constantByEnergyObj: {
      id: 'router',
      name: 'Router',
      zone: 'living',
      capabilities: [],
      capabilitiesObj: {},
      energyObj: { W: 1, approximation: { usageConstant: 1 } },
      class: 'other',
    },
    constantBySetting: {
      id: 'switch_box',
      name: 'Network Switch',
      zone: 'office',
      capabilities: [],
      capabilitiesObj: {},
      settings: { energy_value_constant: 4.5 },
      class: 'other',
    },
    hueLamp: {
      id: 'hue_lamp',
      name: 'Hue Lamp',
      zone: 'living',
      capabilities: ['onoff', 'dim'],
      capabilitiesObj: { onoff: { value: true }, dim: { value: 0.5 } },
      energyObj: { approximation: { usageOn: 10, usageOff: 0.4 } },
      class: 'light',
    },
  };

  const snap = buildEnergySnapshot({
    zones: sampleZones,
    devices: approxDevices,
    config: { p1DeviceId: 'none' },
  });

  // Router (1 W) + Switch (4.5 W) + Hue at 50% dim (0.4 + 9.6 * 0.5 = 5.2 W) = 10.7 W
  assert.equal(snap.summary.deviceCount, 3);
  assert.equal(snap.summary.measuredWatts, 10.7);
  assert.equal(snap.zonesById.living.totalWatts, 6.2);
  assert.equal(snap.zonesById.office.totalWatts, 4.5);

  const list = listAllPowerDevices({ zones: sampleZones, devices: approxDevices });
  assert.equal(list.devices.length, 3);
  assert.equal(list.devices.find((d) => d.id === 'router').watts, 1);
  assert.equal(list.devices.find((d) => d.id === 'router').isEstimated, true);
});
