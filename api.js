'use strict';

module.exports = {
  async getStatus({ homey }) {
    return homey.app.getStatus();
  },

  async updateConfig({ homey, body }) {
    return homey.app.updateConfig(body || {});
  },

  async reconnectMqtt({ homey }) {
    return homey.app.reconnectMqtt();
  },

  async updateHierarchy({ homey, body }) {
    const { childId, parentId } = body || {};
    if (!childId) {
      throw new Error('Missing childId');
    }
    return homey.app.updateHierarchyFromSettings({ childId, parentId });
  },

  async clearLogs({ homey }) {
    return homey.app.clearLogs();
  },

  async removeDiscoveredEntity({ homey, params }) {
    const entityId = params && params.entityId ? decodeURIComponent(params.entityId) : '';
    return homey.app.removeDiscoveredEntity(entityId);
  },

  async getDashboardDevices({ homey, query }) {
    const force = Boolean(query && (query.force === '1' || query.force === 'true'));
    return homey.app.getDashboardDevices({ force });
  },

  async updateDashboardConfig({ homey, body }) {
    return homey.app.updateDashboardConfig(body || {});
  },

  async getEnergySnapshot({ homey }) {
    return homey.app.getEnergyDashboardSnapshot();
  },
};
