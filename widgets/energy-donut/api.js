'use strict';

module.exports = {
  async getSnapshot({ homey }) {
    return homey.app.getEnergyDashboardSnapshot();
  },
};
