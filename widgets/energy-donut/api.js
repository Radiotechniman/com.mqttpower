'use strict';

module.exports = {
  async getSnapshot({ homey, query }) {
    const force = Boolean(query && (query.force === '1' || query.force === 'true'));
    return homey.app.getEnergyDashboardSnapshot({ force });
  },
};
