'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('events');

const { MqttClientBridge, MQTT_CLIENT_APP_ID } = require('../lib/MqttClientBridge');

function createMockClientApp({ installed = true, failNextSubscribeCount = 0 } = {}) {
  const emitter = new EventEmitter();
  let isInstalled = installed;
  let remainingFailures = failNextSubscribeCount;

  emitter.calls = [];
  emitter.unregistered = false;

  emitter.setInstalled = (val) => {
    isInstalled = val;
  };

  emitter.getInstalled = async () => isInstalled;

  emitter.post = async (endpoint, payload) => {
    emitter.calls.push({ endpoint, payload });
    if (endpoint === 'subscribe' && remainingFailures > 0) {
      remainingFailures -= 1;
      throw new Error('MQTT client not ready');
    }
    return { ok: true };
  };

  emitter.unregister = async () => {
    emitter.unregistered = true;
  };

  return emitter;
}

function createMockHomey(mockClientApp) {
  let requestedAppId = null;
  return {
    getRequestedAppId: () => requestedAppId,
    api: {
      getApiApp(appId) {
        requestedAppId = appId;
        return mockClientApp;
      },
    },
    log() {},
    error() {},
  };
}

test('connects to nl.scanno.mqtt via homey.api.getApiApp, subscribes immediately, and forwards retained/live realtime messages', async () => {
  const mockClientApp = createMockClientApp({ installed: true });
  const homey = createMockHomey(mockClientApp);

  const bridge = new MqttClientBridge(homey, {
    reference: 'com.mqttpower.rtm',
    startupDelayMs: 20,
    retryDelayMs: 20,
    pollIntervalMs: 0,
  });

  assert.equal(homey.getRequestedAppId(), MQTT_CLIENT_APP_ID);

  const received = [];
  bridge.on('message', (topic, message) => received.push({ topic, message }));

  await bridge.subscribe('homey_ha_energy/#');
  await bridge.connect();

  // Wait a microtask tick for _onReady
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(bridge.isRegistered(), true);
  assert.equal(mockClientApp.calls.length, 1);
  assert.deepEqual(mockClientApp.calls[0], {
    endpoint: 'subscribe',
    payload: { topic: 'homey_ha_energy/#', reference: 'com.mqttpower.rtm' },
  });

  // Simulate retained message arriving via realtime event
  const payload = JSON.stringify({ id: 'sensor.a', kwh: 12.34 });
  mockClientApp.emit('realtime', 'homey_ha_energy/sensor_a/state', payload);

  assert.equal(received.length, 1);
  assert.equal(received[0].topic, 'homey_ha_energy/sensor_a/state');
  assert.equal(received[0].message, payload);

  await bridge.disconnect();
  assert.equal(mockClientApp.unregistered, true);
  assert.equal(bridge.isRegistered(), false);
});

test('waits when nl.scanno.mqtt is not installed yet and resubscribes automatically after restart', async () => {
  const mockClientApp = createMockClientApp({ installed: false });
  const homey = createMockHomey(mockClientApp);

  const bridge = new MqttClientBridge(homey, {
    reference: 'com.mqttpower.rtm',
    startupDelayMs: 25,
    retryDelayMs: 20,
    pollIntervalMs: 0,
  });

  const events = [];
  bridge.on('registered', () => events.push('registered'));
  bridge.on('unregistered', () => events.push('unregistered'));

  await bridge.subscribe('homey_ha_energy/#');
  await bridge.connect();

  assert.equal(bridge.isRegistered(), false);
  assert.equal(mockClientApp.calls.length, 0);

  // Messages emitted while unregistered are ignored
  let msgCount = 0;
  bridge.on('message', () => { msgCount += 1; });
  mockClientApp.emit('realtime', 'homey_ha_energy/x/state', '{}');
  assert.equal(msgCount, 0);

  // Now simulate nl.scanno.mqtt installing/starting
  mockClientApp.setInstalled(true);
  mockClientApp.emit('install');

  await new Promise((r) => setTimeout(r, 50));

  assert.equal(bridge.isRegistered(), true);
  assert.equal(mockClientApp.calls.length, 1);
  assert.deepEqual(events, ['registered']);

  // Simulate nl.scanno.mqtt restart (uninstall -> install)
  mockClientApp.emit('uninstall');
  assert.equal(bridge.isRegistered(), false);

  mockClientApp.emit('install');
  await new Promise((r) => setTimeout(r, 50));

  assert.equal(bridge.isRegistered(), true);
  assert.equal(mockClientApp.calls.length, 2);
  assert.deepEqual(events, ['registered', 'unregistered', 'registered']);

  await bridge.disconnect();
});

test('retries failed subscription and supports switching subscription topic prefix cleanly', async () => {
  const mockClientApp = createMockClientApp({ installed: true, failNextSubscribeCount: 1 });
  const homey = createMockHomey(mockClientApp);

  const bridge = new MqttClientBridge(homey, {
    reference: 'com.mqttpower.rtm',
    startupDelayMs: 10,
    retryDelayMs: 25,
    pollIntervalMs: 0,
  });

  await bridge.connect();
  await new Promise((r) => setTimeout(r, 15));

  const firstAttempt = await bridge.subscribe('homey_ha_energy/#');
  assert.equal(firstAttempt, false);
  assert.equal(bridge.getStatus().failedSubscriptions, true);

  // Wait for automatic retry
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(mockClientApp.calls.filter((c) => c.endpoint === 'subscribe').length, 2);

  // Switch topic prefix -> unsubscribes old and subscribes new
  await bridge.setSubscriptionTopic('custom_energy/#');
  const endpoints = mockClientApp.calls.map((c) => `${c.endpoint}:${c.payload.topic}`);
  assert.ok(endpoints.includes('unsubscribe:homey_ha_energy/#'));
  assert.ok(endpoints.includes('subscribe:custom_energy/#'));

  await bridge.disconnect();
});
