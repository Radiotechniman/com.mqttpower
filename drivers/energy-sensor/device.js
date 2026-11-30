'use strict';

const Homey = require('homey');

class EnergySensorDevice extends Homey.Device {
  async onInit() {
    const { id } = this.getData();
    const settings = this.getSettings();

    // Load last known raw values from store or hydrated EntityRegistry cache
    const cached = this.homey.app.getCachedEntity(id);
    const storedKwh = this.getStoreValue('rawKwh');
    const storedWatts = this.getStoreValue('rawWatts');

    const initialKwh = typeof storedKwh === 'number' && Number.isFinite(storedKwh)
      ? storedKwh
      : (cached && typeof cached.kwh === 'number' ? cached.kwh : 0);

    const initialWatts = typeof storedWatts === 'number' && Number.isFinite(storedWatts)
      ? storedWatts
      : (cached && typeof cached.watts === 'number' ? cached.watts : null);

    await this._syncEnergyConfig(Boolean(settings.is_cumulative_meter));

    if (initialWatts !== null && !this.hasCapability('measure_power')) {
      await this.addCapability('measure_power');
    }

    await this.homey.app.registerDevice(this, {
      id,
      name: this.getName(),
      type: 'mqtt',
      entityId: id,
      parentId: settings.parent_device_id || null,
      rawKwh: initialKwh,
      rawWatts: initialWatts,
      includePower: settings.include_power_subtraction !== false,
    });

    this.log(`EnergySensorDevice initialized: ${this.getName()} (${id})`);
  }

  async onSettings({ newSettings, changedKeys }) {
    const { id } = this.getData();

    if (changedKeys.includes('parent_device_id')) {
      const result = await this.homey.app.validateAndSetParent(id, newSettings.parent_device_id);
      const canonical = result.newParentId || '';

      // Normalize friendly name / entity_id to canonical ID after Homey commits settings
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

    if (changedKeys.includes('is_cumulative_meter')) {
      await this._syncEnergyConfig(Boolean(newSettings.is_cumulative_meter));
    }
  }

  async _syncEnergyConfig(isCumulativeMeter) {
    try {
      if (isCumulativeMeter) {
        if (!this.hasCapability('meter_power.exported')) {
          await this.addCapability('meter_power.exported');
        }
        if (this.getCapabilityValue('meter_power.exported') === null) {
          await this.setCapabilityValue('meter_power.exported', 0);
        }
        await this.setEnergy({
          cumulative: true,
          cumulativeImportedCapability: 'meter_power',
          cumulativeExportedCapability: 'meter_power.exported',
        });
      } else {
        await this.setEnergy({ cumulative: false });
        if (this.hasCapability('meter_power.exported')) {
          await this.removeCapability('meter_power.exported');
        }
      }
    } catch (err) {
      this.error('Failed to sync energy configuration:', err.message);
    }
  }

  async onRenamed(name) {
    const { id } = this.getData();
    await this.homey.app.updateDeviceRawValues(id, { name });
  }

  async onDeleted() {
    const { id } = this.getData();
    await this.homey.app.unregisterDevice(id);
    this.log(`EnergySensorDevice deleted: ${id}`);
  }

  async applyRawFromMqtt(entity) {
    const { id } = this.getData();

    const prevKwh = this.getStoreValue('rawKwh');
    const prevWatts = this.getStoreValue('rawWatts');
    const kwhChanged = prevKwh !== entity.kwh;
    const wattsChanged = prevWatts !== entity.watts;

    if (kwhChanged) {
      await this.setStoreValue('rawKwh', entity.kwh);
    }
    if (wattsChanged) {
      await this.setStoreValue('rawWatts', entity.watts);
    }
    if (kwhChanged || wattsChanged) {
      await this.setStoreValue('updatedAt', entity.updatedAt || null);
    }

    if (entity.watts !== null && !this.hasCapability('measure_power')) {
      await this.addCapability('measure_power');
    }

    const currentSettings = this.getSettings();
    const metadataUpdates = {};
    if (entity.topic && currentSettings.mqtt_topic !== entity.topic) {
      metadataUpdates.mqtt_topic = entity.topic;
    }
    const nextArea = entity.area || '';
    if (currentSettings.area !== nextArea) {
      metadataUpdates.area = nextArea;
    }
    if (Object.keys(metadataUpdates).length > 0) {
      await this.setSettings(metadataUpdates).catch(() => {});
    }

    if (kwhChanged || wattsChanged) {
      await this.homey.app.updateDeviceRawValues(id, {
        rawKwh: entity.kwh,
        rawWatts: entity.watts,
      }, { deferRecalculation: true });
    }
  }

  async applyEffectiveValues(calc) {
    if (this.hasCapability('meter_power')) {
      const current = this.getCapabilityValue('meter_power');
      if (current !== calc.effectiveKwh) {
        await this.setCapabilityValue('meter_power', calc.effectiveKwh);
      }
    }

    if (calc.effectiveWatts !== null) {
      if (!this.hasCapability('measure_power')) {
        await this.addCapability('measure_power');
      }
      const currentW = this.getCapabilityValue('measure_power');
      if (currentW !== calc.effectiveWatts) {
        await this.setCapabilityValue('measure_power', calc.effectiveWatts);
      }
    }
  }
}

module.exports = EnergySensorDevice;
