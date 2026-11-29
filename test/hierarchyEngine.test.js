'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { EnergyHierarchyEngine } = require('../lib/EnergyHierarchyEngine');

test('subtracts single and multiple children (MQTT + Dummy) from parent without double counting', () => {
  const engine = new EnergyHierarchyEngine();

  engine.registerNode({
    id: 'sensor.stekkerblok_kwh',
    name: 'Stekkerblok Woonkamer',
    type: 'mqtt',
    entityId: 'sensor.stekkerblok_kwh',
    rawKwh: 124.56,
    rawWatts: 48.2,
  });

  engine.registerNode({
    id: 'sensor.tv_kwh',
    name: 'TV',
    type: 'mqtt',
    entityId: 'sensor.tv_kwh',
    parentId: 'sensor.stekkerblok_kwh',
    rawKwh: 80.12,
    rawWatts: 30.5,
  });

  engine.registerNode({
    id: 'dummy_soundbar',
    name: 'Soundbar Dummy',
    type: 'dummy',
    parentId: 'sensor.stekkerblok_kwh',
    rawKwh: 20.44,
    rawWatts: 10.2,
  });

  const parentCalc = engine.calculateEffective('sensor.stekkerblok_kwh');
  const tvCalc = engine.calculateEffective('sensor.tv_kwh');
  const dummyCalc = engine.calculateEffective('dummy_soundbar');

  assert.equal(parentCalc.effectiveKwh, 24);
  assert.equal(parentCalc.effectiveWatts, 7.5);
  assert.equal(parentCalc.kwhClamped, false);
  assert.equal(parentCalc.wattsClamped, false);
  assert.deepEqual(parentCalc.warnings, []);

  // Sum of effective values equals raw total of parent -> zero double counting
  const totalKwh = parentCalc.effectiveKwh + tvCalc.effectiveKwh + dummyCalc.effectiveKwh;
  const totalWatts = parentCalc.effectiveWatts + tvCalc.effectiveWatts + dummyCalc.effectiveWatts;
  assert.equal(Math.round(totalKwh * 10000) / 10000, 124.56);
  assert.equal(Math.round(totalWatts * 100) / 100, 48.2);
});

test('supports multi-level hierarchy (Grandparent -> Parent -> Child) without double counting', () => {
  const engine = new EnergyHierarchyEngine();

  engine.registerNode({ id: 'main', name: 'Groep 1', rawKwh: 200, rawWatts: 500 });
  engine.registerNode({ id: 'strip', name: 'Stekkerblok', parentId: 'main', rawKwh: 120, rawWatts: 300 });
  engine.registerNode({ id: 'pc', name: 'PC', parentId: 'strip', rawKwh: 70, rawWatts: 200 });

  const mainCalc = engine.calculateEffective('main');
  const stripCalc = engine.calculateEffective('strip');
  const pcCalc = engine.calculateEffective('pc');

  assert.equal(pcCalc.effectiveKwh, 70);
  assert.equal(stripCalc.effectiveKwh, 50); // 120 - 70
  assert.equal(mainCalc.effectiveKwh, 80); // 200 - 120
  assert.equal(mainCalc.effectiveKwh + stripCalc.effectiveKwh + pcCalc.effectiveKwh, 200);

  assert.equal(pcCalc.effectiveWatts, 200);
  assert.equal(stripCalc.effectiveWatts, 100);
  assert.equal(mainCalc.effectiveWatts, 200);
  assert.equal(mainCalc.effectiveWatts + stripCalc.effectiveWatts + pcCalc.effectiveWatts, 500);
});

test('clamps parent energy and power to 0 with clear warning when children exceed parent', () => {
  const engine = new EnergyHierarchyEngine();

  engine.registerNode({ id: 'parent', name: 'Stekkerblok', rawKwh: 50, rawWatts: 20 });
  engine.registerNode({ id: 'child1', name: 'Kind 1', parentId: 'parent', rawKwh: 35, rawWatts: 15 });
  engine.registerNode({ id: 'child2', name: 'Kind 2', parentId: 'parent', rawKwh: 25, rawWatts: 12 });

  const calc = engine.calculateEffective('parent');
  assert.equal(calc.effectiveKwh, 0);
  assert.equal(calc.effectiveWatts, 0);
  assert.equal(calc.kwhClamped, true);
  assert.equal(calc.wattsClamped, true);
  assert.equal(calc.warnings.length, 2);
  assert.match(calc.warnings[0], /clamped to 0 kWh/i);
  assert.match(calc.warnings[1], /clamped to 0 W/i);
});

test('prevents self-parenting, direct cycles, and transitive cycles', () => {
  const engine = new EnergyHierarchyEngine();

  engine.registerNode({ id: 'A', name: 'Device A', rawKwh: 100 });
  engine.registerNode({ id: 'B', name: 'Device B', rawKwh: 50 });
  engine.registerNode({ id: 'C', name: 'Device C', rawKwh: 20 });

  // Self-parenting
  assert.throws(
    () => engine.setParent('A', 'A'),
    (err) => err.code === 'SELF_PARENT',
  );

  // Direct cycle: B -> A, then A -> B
  engine.setParent('B', 'A');
  assert.throws(
    () => engine.setParent('A', 'B'),
    (err) => err.code === 'CIRCULAR_PARENT',
  );

  // Transitive cycle: C -> B -> A, then A -> C
  engine.setParent('C', 'B');
  assert.throws(
    () => engine.setParent('A', 'C'),
    (err) => err.code === 'CIRCULAR_PARENT',
  );
});

test('resolves parent by id, entityId, or case-insensitive device name and rejects unknown parent', () => {
  const engine = new EnergyHierarchyEngine();

  engine.registerNode({
    id: 'sensor.stekkerblok_kwh',
    name: 'Stekkerblok Woonkamer',
    entityId: 'sensor.stekkerblok_kwh',
    rawKwh: 100,
  });
  engine.registerNode({ id: 'child', name: 'Lamp', rawKwh: 10 });

  const res = engine.setParent('child', 'stekkerblok woonkamer');
  assert.equal(res.newParentId, 'sensor.stekkerblok_kwh');
  assert.equal(engine.calculateEffective('sensor.stekkerblok_kwh').effectiveKwh, 90);

  // Unknown parent throws
  assert.throws(
    () => engine.setParent('child', 'non_existent_device'),
    (err) => err.code === 'UNKNOWN_PARENT',
  );

  // Clearing parent recalculates old parent
  const clearRes = engine.setParent('child', '');
  assert.equal(clearRes.newParentId, null);
  assert.ok(clearRes.affectedIds.includes('sensor.stekkerblok_kwh'));
  assert.equal(engine.calculateEffective('sensor.stekkerblok_kwh').effectiveKwh, 100);
});

test('handles optional watts cleanly on parent and children, and includePower=false', () => {
  const engine = new EnergyHierarchyEngine();

  engine.registerNode({ id: 'parent_no_w', name: 'No Watts Parent', rawKwh: 100, rawWatts: null });
  engine.registerNode({ id: 'child_with_w', name: 'Child W', parentId: 'parent_no_w', rawKwh: 30, rawWatts: 50 });

  const noWattsCalc = engine.calculateEffective('parent_no_w');
  assert.equal(noWattsCalc.effectiveKwh, 70);
  assert.equal(noWattsCalc.effectiveWatts, null);

  engine.registerNode({ id: 'parent_w', name: 'Watts Parent', rawKwh: 100, rawWatts: 100 });
  engine.registerNode({ id: 'child_no_w', name: 'Child No W', parentId: 'parent_w', rawKwh: 20, rawWatts: null });
  engine.registerNode({ id: 'child_excluded_w', name: 'Child Excl W', parentId: 'parent_w', rawKwh: 10, rawWatts: 40, includePower: false });

  const wattsCalc = engine.calculateEffective('parent_w');
  assert.equal(wattsCalc.effectiveKwh, 70);
  assert.equal(wattsCalc.effectiveWatts, 100);
});

test('unregistering a child or parent recalculates remaining devices', () => {
  const engine = new EnergyHierarchyEngine();

  engine.registerNode({ id: 'p', name: 'Parent', rawKwh: 100, rawWatts: 50 });
  engine.registerNode({ id: 'c', name: 'Child', parentId: 'p', rawKwh: 40, rawWatts: 20 });

  assert.equal(engine.calculateEffective('p').effectiveKwh, 60);

  const affected = engine.unregisterNode('c');
  assert.deepEqual(affected, ['p']);
  assert.equal(engine.calculateEffective('p').effectiveKwh, 100);
  assert.equal(engine.calculateEffective('p').effectiveWatts, 50);
});
