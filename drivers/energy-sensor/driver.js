'use strict';

const Homey = require('homey');

class EnergySensorDriver extends Homey.Driver {
  async onInit() {
    this.log('EnergySensorDriver initialized');
  }

  async onPairListDevices() {
    const candidates = this.homey.app.getUnpairedSensorCandidates();

    return candidates.map((entity) => {
      const capabilities = entity.watts !== null
        ? ['meter_power', 'measure_power']
        : ['meter_power'];

      return {
        name: entity.name,
        data: {
          id: entity.id,
        },
        capabilities,
        settings: {
          entity_id: entity.id,
          mqtt_topic: entity.topic || '',
          area: entity.area || '',
          parent_device_id: '',
          include_power_subtraction: true,
          is_cumulative_meter: false,
        },
        store: {
          rawKwh: entity.kwh,
          rawWatts: entity.watts,
          updatedAt: entity.updatedAt || null,
        },
      };
    });
  }
}

module.exports = EnergySensorDriver;
