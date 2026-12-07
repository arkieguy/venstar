'use strict';

const Homey = require('homey');
const { extractExternalSensors } = require('../../lib/capability-mapper');
const { localizeError } = require('../../lib/errors');

class SensorDriver extends Homey.Driver {
  async onInit() {
    this.log('Venstar SensorDriver initialized');
  }

  async onPairListDevices() {
    const registry = this.homey.app && this.homey.app.registry;
    const coordinators = registry ? registry.getAllCoordinators() : [];

    if (coordinators.length === 0) {
      throw localizeError(this.homey, {
        i18nKey: 'errors.no_parent_thermostat',
        message: 'No Venstar Thermostat is paired yet.',
      });
    }

    const pairedSensorIds = new Set(
      this.getDevices().map((d) => d.getData().id),
    );

    const candidates = [];
    let totalExternalSensors = 0;

    for (const coordinator of coordinators) {
      if (!coordinator.sensors || !coordinator.info) {
        try {
          await coordinator.refreshNow({ includeSlow: false });
        } catch (err) {
          this.error(`Failed to refresh parent thermostat ${coordinator.parentId} during sensor pairing:`, err.message);
          continue;
        }
      }

      if (!coordinator.sensors || !coordinator.info) continue;

      const tempUnits = coordinator.info.tempunits === 1 ? 1 : 0;
      const externalSensors = extractExternalSensors(coordinator.sensors, coordinator.parentId, tempUnits);

      for (const sensor of externalSensors) {
        if (!sensor.valid) continue;
        totalExternalSensors += 1;
        if (pairedSensorIds.has(sensor.id)) continue;

        candidates.push({
          name: `${coordinator.thermostatName} — ${sensor.name}`,
          data: {
            id: sensor.id,
            parentId: sensor.parentId,
            matchType: sensor.matchType,
            sensorId: sensor.sensorId,
            slotKey: sensor.slotKey,
          },
          capabilities: sensor.capabilities,
          store: {
            sensorName: sensor.name,
            sensorType: sensor.type,
          },
          settings: {
            parent_thermostat: coordinator.thermostatName,
            sensor_type: sensor.type,
            sensor_key: sensor.matchType === 'id' ? `ID ${sensor.sensorId}` : sensor.slotKey,
          },
        });
      }
    }

    if (candidates.length === 0) {
      if (totalExternalSensors === 0) {
        throw localizeError(this.homey, {
          i18nKey: 'errors.no_unpaired_sensors',
          message: 'No unpaired external Venstar sensors found.',
        });
      }
      return [];
    }

    return candidates;
  }
}

module.exports = SensorDriver;
