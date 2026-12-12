'use strict';

const Homey = require('homey');
const { VenstarCoordinatorRegistry } = require('./lib/coordinator-registry');
const { localizeError } = require('./lib/errors');

const DEVICE_TRIGGER_IDS = [
  'heat_setpoint_changed',
  'cool_setpoint_changed',
  'hvac_state_changed',
  'active_stage_changed',
  'fan_mode_changed',
  'fan_state_changed',
  'schedule_enabled_changed',
  'schedule_part_changed',
  'away_mode_changed',
  'holiday_mode_changed',
  'override_state_changed',
  'force_unocc_changed',
  'hum_active_changed',
  'dehum_active_changed',
  'maintenance_alert_changed',
  'iaq_changed',
];

class VenstarApp extends Homey.App {
  async onInit() {
    this.registry = new VenstarCoordinatorRegistry(this.homey);
    this._triggerCards = new Map();

    this._registerTriggerCards();
    this._registerConditionCards();
    this._registerActionCards();

    this.log('Venstar Local API app initialized');
  }

  async onUninit() {
    if (this.registry) {
      this.registry.destroyAll();
    }
  }

  _registerTriggerCards() {
    for (const id of DEVICE_TRIGGER_IDS) {
      try {
        this._triggerCards.set(id, this.homey.flow.getDeviceTriggerCard(id));
      } catch (err) {
        this.error(`Failed to bind trigger card ${id}:`, err.message);
      }
    }
  }

  /**
   * Fires a cached device trigger card safely without breaking polling loops.
   *
   * @param {string} cardId
   * @param {Homey.Device} device
   * @param {object} [tokens]
   * @param {object} [state]
   */
  async triggerDeviceFlow(cardId, device, tokens = {}, state = {}) {
    const card = this._triggerCards.get(cardId);
    if (!card) return;
    try {
      await card.trigger(device, tokens, state);
    } catch (err) {
      this.error(`Failed to trigger flow card ${cardId}:`, err.message);
    }
  }

  _registerConditionCards() {
    const bindCondition = (id, handler) => {
      this.homey.flow.getConditionCard(id).registerRunListener(async (args, state) => {
        try {
          return Boolean(await handler(args, state));
        } catch (err) {
          throw localizeError(this.homey, err);
        }
      });
    };

    bindCondition('hvac_state_is', (args) => args.device.getCapabilityValue('venstar_hvac_state') === args.state);
    bindCondition('active_stage_is', (args) => args.device.getCapabilityValue('venstar_active_stage') === Number(args.stage));
    bindCondition('fan_mode_is', (args) => args.device.getCapabilityValue('venstar_fan_mode') === args.mode);
    bindCondition('fan_is_running', (args) => args.device.getCapabilityValue('venstar_fan_state') === true);
    bindCondition('schedule_is_enabled', (args) => args.device.getCapabilityValue('venstar_schedule_enabled') === true);
    bindCondition('schedule_part_is', (args) => args.device.getCapabilityValue('venstar_schedule_part') === args.period);
    bindCondition('away_mode_is_active', (args) => args.device.getCapabilityValue('venstar_away') === true);
    bindCondition('holiday_mode_is_active', (args) => args.device.getCapabilityValue('venstar_holiday') === true);
    bindCondition('override_is_active', (args) => args.device.getCapabilityValue('venstar_override') === true);
    bindCondition('force_unocc_is_active', (args) => args.device.getCapabilityValue('venstar_force_unocc') === true);
    bindCondition('hum_is_active', (args) => args.device.getCapabilityValue('venstar_hum_active') === true);
    bindCondition('dehum_is_active', (args) => args.device.getCapabilityValue('venstar_dehum_active') === true);
    bindCondition('maintenance_alert_is_active', (args) => args.device.isMaintenanceAlertActive(args.alert));
  }

  _registerActionCards() {
    const bindAction = (id, handler) => {
      this.homey.flow.getActionCard(id).registerRunListener(async (args, state) => {
        try {
          return await handler(args, state);
        } catch (err) {
          throw localizeError(this.homey, err);
        }
      });
    };

    bindAction('set_heat_cool_setpoints', (args) => args.device.setHeatCoolSetpoints({
      heatTempC: Number(args.heat_temp),
      coolTempC: Number(args.cool_temp),
      switchToAuto: Boolean(args.switch_to_auto),
    }));

    bindAction('set_fan_mode', (args) => args.device.setFanMode(args.mode));
    bindAction('set_schedule_enabled', (args) => args.device.setScheduleEnabled(args.enabled === 'on'));
    bindAction('set_away_mode', (args) => args.device.setAwayMode(args.away === 'away'));
    bindAction('set_hum_setpoint', (args) => args.device.setHumidifySetpoint(Number(args.humidity)));
    bindAction('set_dehum_setpoint', (args) => args.device.setDehumidifySetpoint(Number(args.humidity)));
    bindAction('refresh_thermostat', (args) => args.device.refreshNow({ includeSlow: true }));
    bindAction('refresh_sensor', (args) => args.device.refresh());
  }
}

module.exports = VenstarApp;
