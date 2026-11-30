'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const Homey = require('homey');
const { HomeyAPI } = require('homey-api');
const {
  DEFAULT_TOPIC_PREFIX,
  normalizeTopicPrefix,
  buildSubscriptionTopic,
  parseEnergyMessage,
} = require('./lib/PayloadParser');
const { MqttClientBridge } = require('./lib/MqttClientBridge');
const { EntityRegistry } = require('./lib/EntityRegistry');
const { EnergyHierarchyEngine } = require('./lib/EnergyHierarchyEngine');
const { RecalculationScheduler } = require('./lib/RecalculationScheduler');
const {
  buildEnergySnapshot,
  listAllPowerDevices,
} = require('./lib/EnergyDashboardService');
const {
  WebDashboardServer,
  DEFAULT_WEB_PORT,
  normalizePort,
} = require('./lib/WebDashboardServer');

const SETTINGS_KEYS = {
  TOPIC_PREFIX: 'mqtt_topic_prefix',
  AUTO_SYNC: 'auto_sync_enabled',
  DISCOVERED_ENTITIES: 'discovered_entities_cache',
  DASHBOARD_EXCLUDED: 'dashboard_excluded_devices',
  DASHBOARD_P1_ID: 'dashboard_p1_device_id',
  DASHBOARD_RESPECT_HOMEY_EXCLUDE: 'dashboard_respect_homey_exclude',
  WEB_SERVER_ENABLED: 'web_server_enabled',
  WEB_SERVER_PORT: 'web_server_port',
};

const MAX_LOG_ENTRIES = 120;
const MQTT_RECALC_DEBOUNCE_MS = 2000;
const REALTIME_EMIT_DEBOUNCE_MS = 2000;
const ENTITY_CACHE_PERSIST_MS = 15000;
const ZONES_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const DEVICES_CACHE_TTL_MS = 10 * 1000;   // 10 seconds
const SNAPSHOT_CACHE_TTL_MS = 10 * 1000;  // 10 seconds

class MqttPowerApp extends Homey.App {
  async onInit() {
    this._logs = [];
    this._devices = new Map();
    this._persistTimer = null;
    this._realtimeTimer = null;
    this._homeyApi = null;
    this._localAddress = null;
    this._dashboardHtml = null;

    this._zonesCache = null;
    this._zonesCacheAt = 0;
    this._zonesInFlight = null;

    this._devicesCache = null;
    this._devicesCacheAt = 0;
    this._devicesInFlight = null;

    this._snapshotCache = null;
    this._snapshotCacheAt = 0;

    this.entityRegistry = new EntityRegistry();
    this.hierarchyEngine = new EnergyHierarchyEngine();
    this.recalcScheduler = new RecalculationScheduler({
      delayMs: MQTT_RECALC_DEBOUNCE_MS,
      onFlush: async (nodeIds) => {
        await this.recalculateNodes(nodeIds);
        this._emitRealtimeState();
      },
    });

    this._topicPrefix = normalizeTopicPrefix(
      this.homey.settings.get(SETTINGS_KEYS.TOPIC_PREFIX) || DEFAULT_TOPIC_PREFIX,
    );
    const storedAutoSync = this.homey.settings.get(SETTINGS_KEYS.AUTO_SYNC);
    this._autoSyncEnabled = storedAutoSync === null || storedAutoSync === undefined
      ? true
      : Boolean(storedAutoSync);

    const storedExcluded = this.homey.settings.get(SETTINGS_KEYS.DASHBOARD_EXCLUDED);
    this._excludedDeviceIds = Array.isArray(storedExcluded)
      ? storedExcluded.filter((id) => typeof id === 'string' && id.trim())
      : [];

    const storedP1 = this.homey.settings.get(SETTINGS_KEYS.DASHBOARD_P1_ID);
    this._p1DeviceId = typeof storedP1 === 'string' && storedP1.trim() ? storedP1.trim() : 'auto';

    const storedRespectExclude = this.homey.settings.get(SETTINGS_KEYS.DASHBOARD_RESPECT_HOMEY_EXCLUDE);
    this._respectHomeyExclude = storedRespectExclude === null || storedRespectExclude === undefined
      ? true
      : Boolean(storedRespectExclude);

    const storedWebEnabled = this.homey.settings.get(SETTINGS_KEYS.WEB_SERVER_ENABLED);
    this._webServerEnabled = storedWebEnabled === null || storedWebEnabled === undefined
      ? true
      : Boolean(storedWebEnabled);

    this._webServerPort = normalizePort(
      this.homey.settings.get(SETTINGS_KEYS.WEB_SERVER_PORT) || DEFAULT_WEB_PORT,
    );

    // Load standalone web dashboard HTML once
    try {
      this._dashboardHtml = fs.readFileSync(path.join(__dirname, 'web', 'dashboard.html'), 'utf8');
    } catch (err) {
      this.addLog('error', `Could not read web/dashboard.html: ${err.message}`);
      this._dashboardHtml = '<html><body><h1>Dashboard HTML missing</h1></body></html>';
    }

    // Hydrate last known entity values so they are available right away after restart
    const cachedEntities = this.homey.settings.get(SETTINGS_KEYS.DISCOVERED_ENTITIES);
    if (Array.isArray(cachedEntities)) {
      this.entityRegistry.hydrate(cachedEntities);
      this.addLog('info', `Hydrated ${this.entityRegistry.size()} cached MQTT entities from storage`);
    }

    this._registerFlowActions();

    // Initialize HomeyAPI (for Energy Widget & Local Web Dashboard across all Homey zones/devices)
    await this._ensureHomeyApi();
    this._localAddress = await this._resolveLocalAddress();

    // Start optional lightweight local web dashboard server
    this.webDashboardServer = new WebDashboardServer({
      getSnapshot: (opts) => this.getEnergyDashboardSnapshot(opts),
      getHtml: () => this._dashboardHtml,
      logger: {
        log: (...args) => this.addLog('info', args.join(' ')),
        error: (...args) => this.addLog('error', args.join(' ')),
      },
    });

    if (this._webServerEnabled) {
      await this.webDashboardServer.start(this._webServerPort);
    }

    // Connect to official MQTT Client app (`nl.scanno.mqtt`)
    this.mqttBridge = new MqttClientBridge(this.homey, {
      reference: 'com.mqttpower.rtm',
      logger: {
        log: (...args) => this.addLog('info', args.join(' ')),
        error: (...args) => this.addLog('error', args.join(' ')),
      },
    });

    this.mqttBridge.on('message', (topic, message) => {
      this._handleMqttMessage(topic, message).catch((err) => {
        this.addLog('error', `Unhandled MQTT message error on "${topic}": ${err.message}`);
      });
    });

    this.mqttBridge.on('registered', () => {
      this.addLog('info', 'MQTT Client (nl.scanno.mqtt) is ready and subscribed');
      this._emitRealtimeState();
    });

    this.mqttBridge.on('unregistered', () => {
      this.addLog('warn', 'MQTT Client (nl.scanno.mqtt) disconnected or restarted; waiting for reconnect');
      this._emitRealtimeState();
    });

    this.mqttBridge.on('status', () => {
      this._emitRealtimeState();
    });

    const subscriptionTopic = buildSubscriptionTopic(this._topicPrefix);
    await this.mqttBridge.subscribe(subscriptionTopic);
    await this.mqttBridge.connect();

    this.addLog('info', `MQTT Power & Energy initialized (prefix: "${this._topicPrefix}", auto-sync: ${this._autoSyncEnabled})`);
  }

  async onUninit() {
    if (this.recalcScheduler) {
      this.recalcScheduler.clear();
    }

    if (this._realtimeTimer) {
      clearTimeout(this._realtimeTimer);
      this._realtimeTimer = null;
    }

    if (this.webDashboardServer) {
      await this.webDashboardServer.stop();
    }

    if (this._persistTimer) {
      clearTimeout(this._persistTimer);
      this._persistTimer = null;
      this._flushEntityCache();
    }

    if (this.mqttBridge) {
      await this.mqttBridge.disconnect();
    }
  }

  async _resolveLocalAddress() {
    try {
      if (this.homey.cloud && typeof this.homey.cloud.getLocalAddress === 'function') {
        const addr = await this.homey.cloud.getLocalAddress();
        if (addr && typeof addr === 'string' && addr.trim()) {
          return addr.trim();
        }
      }
    } catch (err) {
      this.addLog('warn', `homey.cloud.getLocalAddress failed: ${err.message}`);
    }

    // Fallback: inspect local IPv4 network interfaces
    try {
      const interfaces = os.networkInterfaces();
      for (const list of Object.values(interfaces)) {
        for (const iface of list || []) {
          if (iface && iface.family === 'IPv4' && !iface.internal && iface.address) {
            return iface.address;
          }
        }
      }
    } catch (err) {
      this.addLog('warn', `Could not resolve local IPv4 address: ${err.message}`);
    }

    return null;
  }

  async _ensureHomeyApi() {
    if (this._homeyApi) {
      return this._homeyApi;
    }
    try {
      this._homeyApi = await HomeyAPI.createAppAPI({ homey: this.homey });
      return this._homeyApi;
    } catch (err) {
      this.addLog('warn', `HomeyAPI unavailable (${err.message}); whole-home widget/web dashboard will retry later`);
      return null;
    }
  }

  _getDashboardConfig() {
    return {
      excludedDeviceIds: this._excludedDeviceIds,
      p1DeviceId: this._p1DeviceId,
      respectHomeyExclude: this._respectHomeyExclude,
      webServerEnabled: this._webServerEnabled,
      webServerPort: this._webServerPort,
    };
  }

  _invalidateSnapshotCache() {
    this._snapshotCache = null;
    this._snapshotCacheAt = 0;
  }

  async _fetchZonesAndDevices({ force = false, forceZones = false } = {}) {
    const api = await this._ensureHomeyApi();
    if (!api) {
      throw new Error('HomeyAPI is not initialized (check homey:manager:api permission)');
    }

    const now = Date.now();

    // Zones rarely change: cache for 5 minutes with single-flight deduplication
    let zonesPromise;
    if (!forceZones && this._zonesCache && (now - this._zonesCacheAt) < ZONES_CACHE_TTL_MS) {
      zonesPromise = Promise.resolve(this._zonesCache);
    } else if (this._zonesInFlight) {
      zonesPromise = this._zonesInFlight;
    } else {
      this._zonesInFlight = api.zones.getZones()
        .then((zones) => {
          this._zonesCache = zones;
          this._zonesCacheAt = Date.now();
          return zones;
        })
        .finally(() => {
          this._zonesInFlight = null;
        });
      zonesPromise = this._zonesInFlight;
    }

    // Devices: cache for 10 seconds with single-flight deduplication
    let devicesPromise;
    if (!force && this._devicesCache && (now - this._devicesCacheAt) < DEVICES_CACHE_TTL_MS) {
      devicesPromise = Promise.resolve(this._devicesCache);
    } else if (this._devicesInFlight) {
      devicesPromise = this._devicesInFlight;
    } else {
      this._devicesInFlight = api.devices.getDevices()
        .then((devices) => {
          this._devicesCache = devices;
          this._devicesCacheAt = Date.now();
          return devices;
        })
        .finally(() => {
          this._devicesInFlight = null;
        });
      devicesPromise = this._devicesInFlight;
    }

    const [zones, devices] = await Promise.all([zonesPromise, devicesPromise]);
    return { zones, devices };
  }

  async getEnergyDashboardSnapshot({ force = false } = {}) {
    const now = Date.now();
    if (!force && this._snapshotCache && (now - this._snapshotCacheAt) < SNAPSHOT_CACHE_TTL_MS) {
      return this._snapshotCache;
    }

    const { zones, devices } = await this._fetchZonesAndDevices({ force });
    const snapshot = buildEnergySnapshot({
      zones,
      devices,
      config: this._getDashboardConfig(),
    });
    this._snapshotCache = snapshot;
    this._snapshotCacheAt = Date.now();
    return snapshot;
  }

  async getDashboardDevices({ force = false } = {}) {
    const { zones, devices } = await this._fetchZonesAndDevices({ force, forceZones: force });
    const result = listAllPowerDevices({
      zones,
      devices,
      config: this._getDashboardConfig(),
    });
    return {
      ...result,
      config: this._getDashboardConfig(),
      webServer: this.webDashboardServer
        ? this.webDashboardServer.getStatus(this._localAddress)
        : null,
    };
  }

  async updateDashboardConfig(patch = {}) {
    if (Array.isArray(patch.excludedDeviceIds)) {
      this._excludedDeviceIds = Array.from(
        new Set(patch.excludedDeviceIds.filter((id) => typeof id === 'string' && id.trim())),
      );
      this.homey.settings.set(SETTINGS_KEYS.DASHBOARD_EXCLUDED, this._excludedDeviceIds);
    }

    if (typeof patch.p1DeviceId === 'string' && patch.p1DeviceId.trim()) {
      this._p1DeviceId = patch.p1DeviceId.trim();
      this.homey.settings.set(SETTINGS_KEYS.DASHBOARD_P1_ID, this._p1DeviceId);
    }

    if (typeof patch.respectHomeyExclude === 'boolean') {
      this._respectHomeyExclude = patch.respectHomeyExclude;
      this.homey.settings.set(SETTINGS_KEYS.DASHBOARD_RESPECT_HOMEY_EXCLUDE, this._respectHomeyExclude);
    }

    const webChanged = (typeof patch.webServerEnabled === 'boolean') || (patch.webServerPort !== undefined);
    if (typeof patch.webServerEnabled === 'boolean') {
      this._webServerEnabled = patch.webServerEnabled;
      this.homey.settings.set(SETTINGS_KEYS.WEB_SERVER_ENABLED, this._webServerEnabled);
    }

    if (patch.webServerPort !== undefined) {
      this._webServerPort = normalizePort(patch.webServerPort);
      this.homey.settings.set(SETTINGS_KEYS.WEB_SERVER_PORT, this._webServerPort);
    }

    if (webChanged && this.webDashboardServer) {
      await this.webDashboardServer.reconfigure({
        enabled: this._webServerEnabled,
        port: this._webServerPort,
      });
    }

    this._invalidateSnapshotCache();
    this._emitRealtimeState();
    return this.getStatus();
  }

  _registerFlowActions() {
    const setEnergyCard = this.homey.flow.getActionCard('dummy_set_energy');
    setEnergyCard.registerRunListener(async (args) => {
      await args.device.setDummyEnergy(args.kwh);
      return true;
    });

    const addEnergyCard = this.homey.flow.getActionCard('dummy_add_energy');
    addEnergyCard.registerRunListener(async (args) => {
      await args.device.addDummyEnergy(args.delta_kwh);
      return true;
    });

    const setPowerCard = this.homey.flow.getActionCard('dummy_set_power');
    setPowerCard.registerRunListener(async (args) => {
      await args.device.setDummyPower(args.watts);
      return true;
    });

    const webServerActionCard = this.homey.flow.getActionCard('webserver_set_enabled');
    webServerActionCard.registerRunListener(async (args) => {
      const enabled = args.state === 'on';
      await this.updateDashboardConfig({ webServerEnabled: enabled });
      this.addLog('info', `Local Web Energy Dashboard turned ${enabled ? 'on' : 'off'} via Flow`);
      return true;
    });

    const webServerConditionCard = this.homey.flow.getConditionCard('webserver_is_running');
    webServerConditionCard.registerRunListener(async () => {
      return Boolean(this.webDashboardServer && this.webDashboardServer.getStatus().running);
    });
  }

  addLog(level, message) {
    const entry = {
      ts: new Date().toISOString(),
      level,
      message: String(message),
    };
    this._logs.unshift(entry);
    if (this._logs.length > MAX_LOG_ENTRIES) {
      this._logs.length = MAX_LOG_ENTRIES;
    }

    if (level === 'error') {
      this.error(message);
    } else if (level === 'warn') {
      this.log(`[WARN] ${message}`);
    } else {
      this.log(message);
    }
  }

  _schedulePersistEntityCache() {
    if (this._persistTimer) {
      return;
    }
    this._persistTimer = setTimeout(() => {
      this._persistTimer = null;
      this._flushEntityCache();
    }, ENTITY_CACHE_PERSIST_MS);
    if (typeof this._persistTimer.unref === 'function') {
      this._persistTimer.unref();
    }
  }

  _flushEntityCache() {
    try {
      this.homey.settings.set(SETTINGS_KEYS.DISCOVERED_ENTITIES, this.entityRegistry.toJSON());
    } catch (err) {
      this.error('Failed to persist entity cache:', err.message);
    }
  }

  _emitRealtimeState() {
    if (this._realtimeTimer) {
      return;
    }
    this._realtimeTimer = setTimeout(() => {
      this._realtimeTimer = null;
      try {
        this.homey.api.realtime('status_updated', this.getStatus());
      } catch (err) {
        // Realtime may not have active listeners
      }
    }, REALTIME_EMIT_DEBOUNCE_MS);
    if (typeof this._realtimeTimer.unref === 'function') {
      this._realtimeTimer.unref();
    }
  }

  async _handleMqttMessage(topic, rawMessage) {
    const result = parseEnergyMessage(topic, rawMessage, this._topicPrefix);

    if (!result.ok) {
      if (result.ignored) {
        return;
      }
      if (result.cleared) {
        this.addLog('info', `Retained MQTT topic cleared: ${topic}`);
        return;
      }
      this.addLog('warn', `Skipped invalid MQTT payload on "${topic}": ${result.reason}`);
      return;
    }

    for (const warning of result.warnings) {
      this.addLog('warn', warning);
    }

    const { entity } = result;
    const pairedDevice = this._devices.get(entity.id);

    if (this._autoSyncEnabled || pairedDevice || this.entityRegistry.has(entity.id)) {
      const { isNew } = this.entityRegistry.upsert(entity);
      this._schedulePersistEntityCache();

      if (isNew && !pairedDevice) {
        this.addLog(
          'info',
          `Discovered new Home Assistant energy entity "${entity.id}" (${entity.name}, ${entity.kwh} kWh${entity.watts !== null ? `, ${entity.watts} W` : ''}). Ready to add via Homey Devices.`,
        );
      }
    }

    if (pairedDevice && typeof pairedDevice.applyRawFromMqtt === 'function') {
      await pairedDevice.applyRawFromMqtt(entity);
    }

    this._emitRealtimeState();
  }

  /**
   * Registers a Homey device instance (MQTT Energy Sensor or Dummy Child) with the app & hierarchy engine.
   */
  async registerDevice(device, nodeConfig) {
    const id = nodeConfig.id;
    this._devices.set(id, device);

    const affectedIds = this.hierarchyEngine.registerNode(nodeConfig);
    await this.recalcScheduler.flushNow(affectedIds);
  }

  /**
   * Unregisters a deleted Homey device and recalculates any former parent or detached children.
   */
  async unregisterDevice(deviceId) {
    this._devices.delete(deviceId);
    const affectedIds = this.hierarchyEngine.unregisterNode(deviceId);
    await this.recalcScheduler.flushNow(affectedIds);
  }

  /**
   * Updates raw values for a registered device and recalculates it + its parent.
   * When `deferRecalculation` is true (MQTT burst updates), coalesces recalculations
   * over a short debounce window so parent & children from one sync settle together.
   */
  async updateDeviceRawValues(deviceId, values, options = {}) {
    const affectedIds = this.hierarchyEngine.updateNodeValues(deviceId, values);
    if (options.deferRecalculation) {
      this.recalcScheduler.schedule(affectedIds);
    } else {
      await this.recalcScheduler.flushNow(affectedIds);
    }
  }

  /**
   * Validates and sets a device's parent link. Throws localized error on self/circular/unknown parent.
   */
  async validateAndSetParent(childId, parentReference) {
    try {
      const result = this.hierarchyEngine.setParent(childId, parentReference);
      await this.recalcScheduler.flushNow(result.affectedIds);
      return result;
    } catch (err) {
      if (err.code === 'SELF_PARENT') {
        throw new Error(this.homey.__('errors.selfParent'));
      }
      if (err.code === 'CIRCULAR_PARENT') {
        throw new Error(this.homey.__('errors.circularParent'));
      }
      if (err.code === 'UNKNOWN_PARENT') {
        throw new Error(this.homey.__('errors.unknownParent'));
      }
      throw err;
    }
  }

  /**
   * Recalculates effective energy/power for the given device IDs and pushes updates to Homey capabilities.
   */
  async recalculateNodes(nodeIds) {
    const uniqueIds = new Set(nodeIds);
    for (const id of uniqueIds) {
      const calc = this.hierarchyEngine.calculateEffective(id);
      if (!calc) {
        continue;
      }

      for (const warning of calc.warnings) {
        this.addLog('warn', warning);
      }

      const device = this._devices.get(id);
      if (device && typeof device.applyEffectiveValues === 'function') {
        try {
          await device.applyEffectiveValues(calc);
        } catch (err) {
          this.addLog('error', `Failed to apply effective values to "${id}": ${err.message}`);
        }
      }
    }
  }

  getCachedEntity(entityId) {
    return this.entityRegistry.get(entityId);
  }

  getPairedEntityIds() {
    const ids = new Set();
    for (const [id, device] of this._devices.entries()) {
      const data = device.getData();
      if (data && data.id) {
        ids.add(data.id);
      } else {
        ids.add(id);
      }
    }
    return ids;
  }

  /**
   * Returns discovered MQTT entities that are not yet paired as Homey devices (strictly deduplicated by entity_id).
   */
  getUnpairedSensorCandidates() {
    const pairedIds = this.getPairedEntityIds();
    return this.entityRegistry.getUnpaired(pairedIds);
  }

  /**
   * Returns all currently paired devices eligible as parents (for pairing/settings dropdowns).
   */
  getAvailableParentOptions(excludeId = null) {
    return this.hierarchyEngine.getSnapshot()
      .filter((node) => node.id !== excludeId)
      .map((node) => ({
        id: node.id,
        name: node.name,
        type: node.type,
        entityId: node.entityId,
      }));
  }

  getStatus() {
    const pairedIds = this.getPairedEntityIds();
    const discovered = this.entityRegistry.getAll().map((entity) => ({
      ...entity,
      paired: pairedIds.has(entity.id),
    }));

    return {
      config: {
        topicPrefix: this._topicPrefix,
        subscriptionTopic: buildSubscriptionTopic(this._topicPrefix),
        autoSyncEnabled: this._autoSyncEnabled,
      },
      dashboardConfig: this._getDashboardConfig(),
      webServer: this.webDashboardServer
        ? this.webDashboardServer.getStatus(this._localAddress)
        : null,
      mqtt: this.mqttBridge ? this.mqttBridge.getStatus() : null,
      devices: this.hierarchyEngine.getSnapshot(),
      discoveredEntities: discovered,
      logs: this._logs.slice(0, 50),
    };
  }

  async updateConfig({ topicPrefix, autoSyncEnabled }) {
    const nextPrefix = normalizeTopicPrefix(topicPrefix);
    const nextAutoSync = Boolean(autoSyncEnabled);
    const prefixChanged = nextPrefix !== this._topicPrefix;

    this._topicPrefix = nextPrefix;
    this._autoSyncEnabled = nextAutoSync;

    this.homey.settings.set(SETTINGS_KEYS.TOPIC_PREFIX, this._topicPrefix);
    this.homey.settings.set(SETTINGS_KEYS.AUTO_SYNC, this._autoSyncEnabled);

    this.addLog('info', `Updated configuration (prefix: "${this._topicPrefix}", auto-sync: ${this._autoSyncEnabled})`);

    if (prefixChanged && this.mqttBridge) {
      await this.mqttBridge.setSubscriptionTopic(buildSubscriptionTopic(this._topicPrefix));
    }

    this._invalidateSnapshotCache();
    this._emitRealtimeState();
    return this.getStatus();
  }

  async reconnectMqtt() {
    if (!this.mqttBridge) {
      return this.getStatus();
    }
    this.addLog('info', 'Manual MQTT reconnect / resubscribe requested');
    await this.mqttBridge.resubscribeAll();
    this._invalidateSnapshotCache();
    this._emitRealtimeState();
    return this.getStatus();
  }

  async updateHierarchyFromSettings({ childId, parentId }) {
    const result = await this.validateAndSetParent(childId, parentId || null);

    // Keep Homey device settings synchronized with the App Settings dropdown
    const childDevice = this._devices.get(childId);
    if (childDevice && typeof childDevice.setSettings === 'function') {
      try {
        await childDevice.setSettings({
          parent_device_id: result.newParentId || '',
        });
      } catch (err) {
        this.addLog('warn', `Hierarchy updated, but could not sync device settings for "${childId}": ${err.message}`);
      }
    }

    this.addLog(
      'info',
      result.newParentId
        ? `Linked child "${childId}" to parent "${result.newParentId}"`
        : `Detached child "${childId}" from parent`,
    );

    return this.getStatus();
  }

  clearLogs() {
    this._logs = [];
    this._emitRealtimeState();
    return { ok: true };
  }

  removeDiscoveredEntity(entityId) {
    const removed = this.entityRegistry.remove(entityId);
    if (removed) {
      this._flushEntityCache();
      this.addLog('info', `Removed cached entity "${entityId}" from discovered list`);
      this._emitRealtimeState();
    }
    return { ok: removed };
  }
}

module.exports = MqttPowerApp;
