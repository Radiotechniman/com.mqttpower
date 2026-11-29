'use strict';

const crypto = require('crypto');
const Homey = require('homey');
const { parseFiniteNumber } = require('../../lib/PayloadParser');

class DummyChildDriver extends Homey.Driver {
  async onInit() {
    this.log('DummyChildDriver initialized');
  }

  async onPair(session) {
    session.setHandler('get_parents', async () => {
      return this.homey.app.getAvailableParentOptions();
    });

    session.setHandler('create_dummy', async (payload = {}) => {
      const name = typeof payload.name === 'string' && payload.name.trim()
        ? payload.name.trim()
        : 'Dummy Energy Child';

      const rawKwhParsed = parseFiniteNumber(payload.initialKwh);
      const rawWattsParsed = parseFiniteNumber(payload.initialWatts);
      const initialKwh = rawKwhParsed !== null && rawKwhParsed >= 0 ? rawKwhParsed : 0;
      const initialWatts = rawWattsParsed !== null && rawWattsParsed >= 0 ? rawWattsParsed : 0;
      const parentDeviceId = typeof payload.parentDeviceId === 'string'
        ? payload.parentDeviceId.trim()
        : '';

      const id = `dummy_${crypto.randomUUID()}`;

      return {
        name,
        data: { id },
        capabilities: ['meter_power', 'meter_power.exported', 'measure_power'],
        settings: {
          parent_device_id: parentDeviceId,
          include_power_subtraction: true,
        },
        store: {
          rawKwh: initialKwh,
          rawWatts: initialWatts,
        },
      };
    });
  }
}

module.exports = DummyChildDriver;
