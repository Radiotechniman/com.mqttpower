'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { EnergyHierarchyEngine } = require('../lib/EnergyHierarchyEngine');
const { RecalculationScheduler } = require('../lib/RecalculationScheduler');

test('batches sequential parent + child MQTT updates so parent meter_power never spikes', async () => {
  const engine = new EnergyHierarchyEngine();
  engine.registerNode({ id: 'parent', name: 'Power Strip', rawKwh: 100, rawWatts: 50 });
  engine.registerNode({ id: 'child', name: 'TV', parentId: 'parent', rawKwh: 60, rawWatts: 30 });

  const appliedHistory = [];
  const scheduler = new RecalculationScheduler({
    delayMs: 40,
    onFlush: async (nodeIds) => {
      for (const id of nodeIds) {
        const calc = engine.calculateEffective(id);
        appliedHistory.push({ id, kwh: calc.effectiveKwh, watts: calc.effectiveWatts });
      }
    },
  });

  // Simulate HA sync loop: parent arrives 15ms BEFORE child, both increased by +1.5 kWh
  const affected1 = engine.updateNodeValues('parent', { rawKwh: 101.5, rawWatts: 55 });
  scheduler.schedule(affected1);

  await new Promise((r) => setTimeout(r, 15));

  const affected2 = engine.updateNodeValues('child', { rawKwh: 61.5, rawWatts: 35 });
  scheduler.schedule(affected2);

  // Wait for debounce flush
  await new Promise((r) => setTimeout(r, 70));

  // Parent should only have been flushed ONCE with effectiveKwh = 40 (no intermediate 41.5 spike!)
  const parentWrites = appliedHistory.filter((entry) => entry.id === 'parent');
  const childWrites = appliedHistory.filter((entry) => entry.id === 'child');

  assert.equal(parentWrites.length, 1);
  assert.equal(parentWrites[0].kwh, 40);
  assert.equal(parentWrites[0].watts, 20);

  assert.equal(childWrites.length, 1);
  assert.equal(childWrites[0].kwh, 61.5);
  assert.equal(childWrites[0].watts, 35);

  scheduler.clear();
});

test('flushNow immediately flushes pending updates together with interactive changes', async () => {
  const flushedBatches = [];
  const scheduler = new RecalculationScheduler({
    delayMs: 5000,
    onFlush: async (ids) => {
      flushedBatches.push(ids);
    },
  });

  scheduler.schedule(['a']);
  assert.equal(scheduler.hasPending(), true);

  await scheduler.flushNow(['b']);
  assert.equal(scheduler.hasPending(), false);
  assert.equal(flushedBatches.length, 1);
  assert.deepEqual(new Set(flushedBatches[0]), new Set(['a', 'b']));

  scheduler.clear();
});
