'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { EntityRegistry } = require('../lib/EntityRegistry');

test('deduplicates discovered entities strictly by entity_id and filters already-paired devices', () => {
  const registry = new EntityRegistry();

  const first = registry.upsert({
    id: 'sensor.stekkerblok_kwh',
    slug: 'sensor_stekkerblok_kwh',
    topic: 'homey_ha_energy/sensor_stekkerblok_kwh/state',
    name: 'Stekkerblok Woonkamer',
    area: 'Woonkamer',
    kwh: 120.0,
    watts: 45.0,
  });

  assert.equal(first.isNew, true);
  assert.equal(registry.size(), 1);

  // Same entity_id arriving again updates in place without duplicating
  const second = registry.upsert({
    id: 'sensor.stekkerblok_kwh',
    slug: 'sensor_stekkerblok_kwh',
    topic: 'homey_ha_energy/sensor_stekkerblok_kwh/state',
    name: 'Stekkerblok Woonkamer',
    area: 'Woonkamer',
    kwh: 124.56,
    watts: 48.2,
  });

  assert.equal(second.isNew, false);
  assert.equal(registry.size(), 1);
  assert.equal(registry.get('sensor.stekkerblok_kwh').kwh, 124.56);

  // Second distinct entity
  registry.upsert({
    id: 'sensor.tv_kwh',
    slug: 'sensor_tv_kwh',
    topic: 'homey_ha_energy/sensor_tv_kwh/state',
    name: 'TV',
    area: 'Woonkamer',
    kwh: 50.0,
    watts: null,
  });

  const unpaired = registry.getUnpaired(new Set(['sensor.stekkerblok_kwh']));
  assert.equal(unpaired.length, 1);
  assert.equal(unpaired[0].id, 'sensor.tv_kwh');
});

test('hydrates and serializes cached entities across restarts', () => {
  const registry = new EntityRegistry();
  registry.upsert({
    id: 'sensor.a',
    slug: 'sensor_a',
    topic: 'homey_ha_energy/sensor_a/state',
    name: 'Sensor A',
    area: 'Keuken',
    kwh: 12.34,
    watts: 15.5,
  });

  const serialized = registry.toJSON();
  const restored = new EntityRegistry();
  restored.hydrate(serialized);

  assert.equal(restored.size(), 1);
  assert.equal(restored.get('sensor.a').kwh, 12.34);
  assert.equal(restored.get('sensor.a').watts, 15.5);
  assert.equal(restored.get('sensor.a').area, 'Keuken');
});
