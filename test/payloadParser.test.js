'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULT_TOPIC_PREFIX,
  normalizeTopicPrefix,
  buildSubscriptionTopic,
  extractEntitySlug,
  parseFiniteNumber,
  parseEnergyMessage,
} = require('../lib/PayloadParser');

test('normalizeTopicPrefix normalizes slashes and falls back to default', () => {
  assert.equal(normalizeTopicPrefix(), DEFAULT_TOPIC_PREFIX);
  assert.equal(normalizeTopicPrefix(''), DEFAULT_TOPIC_PREFIX);
  assert.equal(normalizeTopicPrefix('   '), DEFAULT_TOPIC_PREFIX);
  assert.equal(normalizeTopicPrefix('///'), DEFAULT_TOPIC_PREFIX);
  assert.equal(normalizeTopicPrefix('homey_ha_energy'), 'homey_ha_energy/');
  assert.equal(normalizeTopicPrefix('/custom//prefix/'), 'custom/prefix/');
  assert.equal(buildSubscriptionTopic('custom_prefix'), 'custom_prefix/#');
});

test('extractEntitySlug matches only <prefix><slug>/state', () => {
  assert.equal(extractEntitySlug('homey_ha_energy/sensor_stekkerblok_kwh/state'), 'sensor_stekkerblok_kwh');
  assert.equal(extractEntitySlug('custom/my_plug/state', 'custom'), 'my_plug');
  assert.equal(extractEntitySlug('homey_ha_energy/nested/slug/state'), null);
  assert.equal(extractEntitySlug('homey_ha_energy/sensor_a/attributes'), null);
  assert.equal(extractEntitySlug('other_prefix/sensor_a/state'), null);
  assert.equal(extractEntitySlug('homey_ha_energy//state'), null);
});

test('parseFiniteNumber handles valid numbers and rejects invalid values', () => {
  assert.equal(parseFiniteNumber(124.56), 124.56);
  assert.equal(parseFiniteNumber('48.2'), 48.2);
  assert.equal(parseFiniteNumber(' 0 '), 0);
  assert.equal(parseFiniteNumber('unavailable'), null);
  assert.equal(parseFiniteNumber('unknown'), null);
  assert.equal(parseFiniteNumber(''), null);
  assert.equal(parseFiniteNumber(NaN), null);
  assert.equal(parseFiniteNumber(Infinity), null);
  assert.equal(parseFiniteNumber(true), null);
  assert.equal(parseFiniteNumber(null), null);
});

test('parseEnergyMessage parses complete JSON payload string', () => {
  const raw = JSON.stringify({
    id: 'sensor.stekkerblok_kwh',
    name: 'Stekkerblok Woonkamer',
    area: 'Woonkamer',
    kwh: 124.56,
    watts: 48.2,
    unit: 'kWh',
    updated_at: '2026-11-29T17:00:00+01:00',
  });

  const res = parseEnergyMessage('homey_ha_energy/sensor_stekkerblok_kwh/state', raw);
  assert.equal(res.ok, true);
  assert.deepEqual(res.warnings, []);
  assert.deepEqual(res.entity, {
    id: 'sensor.stekkerblok_kwh',
    slug: 'sensor_stekkerblok_kwh',
    topic: 'homey_ha_energy/sensor_stekkerblok_kwh/state',
    name: 'Stekkerblok Woonkamer',
    area: 'Woonkamer',
    kwh: 124.56,
    watts: 48.2,
    unit: 'kWh',
    updatedAt: '2026-11-29T17:00:00+01:00',
  });
});

test('parseEnergyMessage supports pre-parsed object and Buffer payloads', () => {
  const objRes = parseEnergyMessage(
    'homey_ha_energy/plug_1/state',
    { id: 'sensor.plug_1', name: 'Plug 1', kwh: '10.5', watts: '12.34' },
  );
  assert.equal(objRes.ok, true);
  assert.equal(objRes.entity.kwh, 10.5);
  assert.equal(objRes.entity.watts, 12.34);

  const bufRes = parseEnergyMessage(
    'homey_ha_energy/plug_2/state',
    Buffer.from(JSON.stringify({ kwh: 5.25 })),
  );
  assert.equal(bufRes.ok, true);
  assert.equal(bufRes.entity.id, 'plug_2');
  assert.equal(bufRes.entity.name, 'Plug 2');
  assert.equal(bufRes.entity.area, null);
  assert.equal(bufRes.entity.watts, null);
  assert.equal(bufRes.entity.unit, 'kWh');
});

test('parseEnergyMessage safely handles missing optional fields and invalid optional watts', () => {
  const res = parseEnergyMessage(
    'homey_ha_energy/koelkast_kwh/state',
    JSON.stringify({
      id: 'sensor.koelkast_kwh',
      kwh: 42.1,
      watts: 'unavailable',
    }),
  );

  assert.equal(res.ok, true);
  assert.equal(res.entity.kwh, 42.1);
  assert.equal(res.entity.watts, null);
  assert.equal(res.entity.area, null);
  assert.equal(res.warnings.length, 1);
  assert.match(res.warnings[0], /non-numeric watts/i);
});

test('parseEnergyMessage clamps negative values with warnings', () => {
  const res = parseEnergyMessage(
    'homey_ha_energy/bad_sensor/state',
    JSON.stringify({ id: 'sensor.bad', kwh: -3.5, watts: -12 }),
  );

  assert.equal(res.ok, true);
  assert.equal(res.entity.kwh, 0);
  assert.equal(res.entity.watts, 0);
  assert.equal(res.warnings.length, 2);
});

test('parseEnergyMessage rejects malformed JSON, arrays, empty payloads, and non-numeric kwh without crashing', () => {
  const invalidJson = parseEnergyMessage('homey_ha_energy/a/state', '{bad json');
  assert.equal(invalidJson.ok, false);
  assert.match(invalidJson.reason, /Invalid JSON/i);

  const cleared = parseEnergyMessage('homey_ha_energy/a/state', '');
  assert.equal(cleared.ok, false);
  assert.equal(cleared.cleared, true);

  const arrayPayload = parseEnergyMessage('homey_ha_energy/a/state', '[1,2,3]');
  assert.equal(arrayPayload.ok, false);

  const missingKwh = parseEnergyMessage('homey_ha_energy/a/state', JSON.stringify({ name: 'No kWh' }));
  assert.equal(missingKwh.ok, false);
  assert.match(missingKwh.reason, /kwh/i);

  const unavailableKwh = parseEnergyMessage('homey_ha_energy/a/state', JSON.stringify({ kwh: 'unavailable' }));
  assert.equal(unavailableKwh.ok, false);

  const nonMatchingTopic = parseEnergyMessage('other/a/state', JSON.stringify({ kwh: 10 }));
  assert.equal(nonMatchingTopic.ok, false);
  assert.equal(nonMatchingTopic.ignored, true);
});
