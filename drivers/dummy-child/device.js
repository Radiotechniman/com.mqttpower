'use strict';

const Homey = require('homey');
const {
  applySetEnergy,
  applyAddEnergy,
  applySetPower,
} = require('../../lib/DummyChildController');

class DummyChildDevice extends Homey.Device {
  async onInit() {
    const { id } = this.getData();
    const settings = this.getSettings();

    const storedKwh = this.getStoreValue('rawKwh');
    const storedWatts = this.getStoreValue('rawWatts');

    const initialKwh = typeof storedKwh === 'number' && Number.isFinite(storedKwh) ? storedKwh : 0;
    const initialWatts = typeof storedWatts === 'number' && Number.isFinite(storedWatts) ? storedWatts : 0;

    try {
      await this.setEnergy({ cumulative: false });
      if (this.hasCapability('meter_power.exported')) {
        await this.removeCapability('meter_power.exported');
      }
    } catch (err) {
      this.error('Failed to sync dummy child energy configuration:', err.message);
    }

    await this.homey.app.registerDevice(this, {
      id,
      name: this.getName(),
      type: 'dummy',
      entityId: null,
      parentId: settings.parent_device_id || null,
      rawKwh: initialKwh,
      rawWatts: initialWatts,
      includePower: settings.include_power_subtraction !== false,
    });

    this.log(`DummyChildDevice initialized: ${this.getName()} (${id})`);
  }

  async onSettings({ newSettings, changedKeys }) {
    const { id } = this.getData();

    if (changedKeys.includes('parent_device_id')) {
      const result = await this.homey.app.validateAndSetParent(id, newSettings.parent_device_id);
      const canonical = result.newParentId || '';

      if (canonical !== (newSettings.parent_device_id || '')) {
        this.homey.setTimeout(() => {
          this.setSettings({ parent_device_id: canonical }).catch(() => {});
        }, 100);
      }
    }

    if (changedKeys.includes('include_power_subtraction')) {
      await this.homey.app.updateDeviceRawValues(id, {
        includePower: newSettings.include_power_subtraction !== false,
      });
    }
  }

  async onRenamed(name) {
    const { id } = this.getData();
    await this.homey.app.updateDeviceRawValues(id, { name });
  }

  async onDeleted() {
    const { id } = this.getData();
    await this.homey.app.unregisterDevice(id);
    this.log(`DummyChildDevice deleted: ${id}`);
  }

  async setDummyEnergy(kwh) {
    const { id } = this.getData();
    const res = applySetEnergy(this.homey.app.hierarchyEngine, id, kwh);
    for (const warning of res.warnings) {
      this.homey.app.addLog('warn', warning);
    }
    await this.setStoreValue('rawKwh', res.rawKwh);
    await this.homey.app.recalcScheduler.flushNow(res.affectedIds);
    this.homey.app.addLog('info', `Dummy child "${this.getName()}" energy set to ${res.rawKwh} kWh`);
    return res.rawKwh;
  }

  async addDummyEnergy(deltaKwh) {
    const { id } = this.getData();
    const res = applyAddEnergy(this.homey.app.hierarchyEngine, id, deltaKwh);
    for (const warning of res.warnings) {
      this.homey.app.addLog('warn', warning);
    }
    await this.setStoreValue('rawKwh', res.rawKwh);
    await this.homey.app.recalcScheduler.flushNow(res.affectedIds);
    this.homey.app.addLog('info', `Dummy child "${this.getName()}" energy updated by ${deltaKwh} kWh -> ${res.rawKwh} kWh`);
    return res.rawKwh;
  }

  async setDummyPower(watts) {
    const { id } = this.getData();
    const res = applySetPower(this.homey.app.hierarchyEngine, id, watts);
    for (const warning of res.warnings) {
      this.homey.app.addLog('warn', warning);
    }
    await this.setStoreValue('rawWatts', res.rawWatts);
    await this.homey.app.recalcScheduler.flushNow(res.affectedIds);
    this.homey.app.addLog('info', `Dummy child "${this.getName()}" power set to ${res.rawWatts} W`);
    return res.rawWatts;
  }

  async applyEffectiveValues(calc) {
    if (this.hasCapability('meter_power')) {
      const current = this.getCapabilityValue('meter_power');
      if (current !== calc.effectiveKwh) {
        await this.setCapabilityValue('meter_power', calc.effectiveKwh);
      }
    }

    if (this.hasCapability('measure_power') && calc.effectiveWatts !== null) {
      const currentW = this.getCapabilityValue('measure_power');
      if (currentW !== calc.effectiveWatts) {
        await this.setCapabilityValue('measure_power', calc.effectiveWatts);
      }
    }
  }
}

module.exports = DummyChildDevice;
