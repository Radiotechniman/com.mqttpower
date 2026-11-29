'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { EnergyHierarchyEngine } = require('../lib/EnergyHierarchyEngine');
const {
  applySetEnergy,
  applyAddEnergy,
  applySetPower,
} = require('../lib/DummyChildController');

test('Dummy Child Flow actions update dummy values and immediately recalculate linked parent', () => {
  const engine = new EnergyHierarchyEngine();

  engine.registerNode({
    id: 'sensor.stekkerblok_kwh',
    name: 'Stekkerblok',
    type: 'mqtt',
    entityId: 'sensor.stekkerblok_kwh',
    rawKwh: 100,
    rawWatts: 80,
  });

  engine.registerNode({
    id: 'dummy_1',
    name: 'Soundbar Dummy',
    type: 'dummy',
    parentId: 'sensor.stekkerblok_kwh',
    rawKwh: 0,
    rawWatts: 0,
  });

  // 1) Set energy (kWh)
  const setRes = applySetEnergy(engine, 'dummy_1', 25.5);
  assert.equal(setRes.rawKwh, 25.5);
  assert.deepEqual(new Set(setRes.affectedIds), new Set(['dummy_1', 'sensor.stekkerblok_kwh']));
  assert.equal(engine.calculateEffective('dummy_1').effectiveKwh, 25.5);
  assert.equal(engine.calculateEffective('sensor.stekkerblok_kwh').effectiveKwh, 74.5);

  // 2) Add energy (kWh)
  const addRes = applyAddEnergy(engine, 'dummy_1', 14.5);
  assert.equal(addRes.rawKwh, 40);
  assert.equal(engine.calculateEffective('dummy_1').effectiveKwh, 40);
  assert.equal(engine.calculateEffective('sensor.stekkerblok_kwh').effectiveKwh, 60);

  // 3) Set power (W)
  const powRes = applySetPower(engine, 'dummy_1', 35.25);
  assert.equal(powRes.rawWatts, 35.25);
  assert.equal(engine.calculateEffective('dummy_1').effectiveWatts, 35.25);
  assert.equal(engine.calculateEffective('sensor.stekkerblok_kwh').effectiveWatts, 44.75);
});

test('Dummy Child Flow actions clamp negative values to 0 and reject invalid inputs', () => {
  const engine = new EnergyHierarchyEngine();
  engine.registerNode({ id: 'parent', name: 'Parent', rawKwh: 50, rawWatts: 50 });
  engine.registerNode({ id: 'dummy_2', name: 'Dummy 2', type: 'dummy', parentId: 'parent', rawKwh: 5, rawWatts: 10 });

  // Subtracting more than current dummy value clamps dummy to 0
  const negAdd = applyAddEnergy(engine, 'dummy_2', -20);
  assert.equal(negAdd.rawKwh, 0);
  assert.equal(negAdd.warnings.length, 1);
  assert.equal(engine.calculateEffective('parent').effectiveKwh, 50);

  // Setting negative energy clamps to 0
  const negSet = applySetEnergy(engine, 'dummy_2', -4);
  assert.equal(negSet.rawKwh, 0);
  assert.equal(negSet.warnings.length, 1);

  // Setting negative power clamps to 0
  const negPow = applySetPower(engine, 'dummy_2', -10);
  assert.equal(negPow.rawWatts, 0);
  assert.equal(negPow.warnings.length, 1);

  // Non-numeric inputs throw cleanly
  assert.throws(() => applySetEnergy(engine, 'dummy_2', 'not-a-number'));
  assert.throws(() => applyAddEnergy(engine, 'dummy_2', NaN));
  assert.throws(() => applySetPower(engine, 'dummy_2', Infinity));
});

test('Dummy Child exceeding parent clamps parent to 0 with warning', () => {
  const engine = new EnergyHierarchyEngine();
  engine.registerNode({ id: 'parent', name: 'Stekkerblok', rawKwh: 30, rawWatts: 20 });
  engine.registerNode({ id: 'dummy_3', name: 'Dummy Heater', type: 'dummy', parentId: 'parent', rawKwh: 0, rawWatts: 0 });

  applySetEnergy(engine, 'dummy_3', 45);
  applySetPower(engine, 'dummy_3', 60);

  const parentCalc = engine.calculateEffective('parent');
  assert.equal(parentCalc.effectiveKwh, 0);
  assert.equal(parentCalc.effectiveWatts, 0);
  assert.equal(parentCalc.kwhClamped, true);
  assert.equal(parentCalc.wattsClamped, true);
  assert.equal(parentCalc.warnings.length, 2);
});
