# Venstar Thermostat Driver (`drivers/thermostat/`)

## Overview

`drivers/thermostat/` implements the primary Homey SDK v3 `thermostat` driver for Venstar ColorTouch (T7900, T8850, T8900, T7850) and Explorer Local API thermostats. It handles dual SSDP auto-discovery (`venstar-ecp` and `venstar-thermostat-ecp`), custom pairing views (`discover`, `manual_ip`, `credentials`), custom connection/credential repair (`repair`), dynamic hardware-adaptive capability provisioning, batched setpoint/mode writes, daily Heating/Cooling Homey Insights logging, and custom Flow triggers/conditions/actions.

## Interface

- `[driver.js:ThermostatDriver]` — `Homey.Driver` subclass implementing `onInit()`, `onPair(session)`, and `onRepair(session, device)`.
- `[driver.js:ThermostatDriver.onPair]` — Registers pairing IPC handlers `list_discovered`, `probe_connection`, `verify_credentials`, and `create_device_descriptor` consumed by `pair/discover.html`, `pair/manual_ip.html`, and `pair/credentials.html`.
- `[driver.js:ThermostatDriver.onRepair]` — Registers repair IPC handlers `get_current_config` and `probe_and_save` consumed by `repair/repair.html`.
- `[device.js:ThermostatDevice]` — `Homey.Device` subclass implementing `onInit()`, `onDiscoveryResult(discoveryResult)`, `onDiscoveryAvailable(discoveryResult)`, `onDiscoveryAddressChanged(discoveryResult)`, `handleDiscoveryUpdate(discoveryResult)`, `applyRepairedConnection(config)`, `onRenamed(name)`, `onSettings(...)`, `onUninit()`, and `onDeleted()`.
- `[device.js:ThermostatDevice]` Public Flow action & condition methods: `setHeatCoolSetpoints({ heatTempC, coolTempC, switchToAuto })`, `setFanMode(modeStr)`, `setScheduleEnabled(enabled)`, `setAwayMode(away)`, `setHumidifySetpoint(humidity)`, `setDehumidifySetpoint(humidity)`, `refreshNow({ includeSlow })`, and `isMaintenanceAlertActive(alertKey)`.
- `[device.js:CONTROL_CAPABILITIES]` — `['target_temperature', 'target_temperature.heat', 'target_temperature.cool', 'thermostat_mode', 'venstar_fan_mode']`.
- `[device.js:SETTING_CAPABILITIES]` — `['venstar_schedule_enabled', 'venstar_away', 'target_humidity.humidify', 'target_humidity.dehumidify']`.
- `[driver.compose.json:class]` — Declares `class: "thermostat"`, `platforms: ["local"]`, `connectivity: ["lan"]`, primary discovery `venstar-ecp`, baseline capabilities/options, pair views (`discover`, `manual_ip`, `credentials`), and repair view (`repair`).
- `[driver.settings.compose.json:poll_interval]` — Editable settings `poll_interval` (`15..300` s, default `30`), `temp_units` (`"0"` °F / `"1"` °C), and read-only diagnostic labels (`host_info`, `model_info`, `type_info`, `firmware_info`, `mac_info`).

## Invariants

- `[driver.js:ThermostatDriver._collectDiscoveredThermostats]` Merges primary `venstar-ecp` and secondary `venstar-thermostat-ecp` SSDP results, deduplicating by MAC or `host:port` and filtering out already-paired devices by `data.id`, `store.mac`, or `store.host`.
- `[driver.js:ThermostatDriver.onPair]` Validates Screenlock PIN live via a state-preserving no-op `POST /settings` (re-posting the current `schedule` value) and returns `VenstarTlsError` metadata without silently downgrading TLS; assigns `data.id` as `mac:<12hex>` when MAC is known or `manual:<uuid>` otherwise.
- `[driver.js:ThermostatDriver.onRepair]` Never returns raw `password` or `pin` to `repair/repair.html` (`hasPassword` / `hasPin` booleans only), and honors explicit `clearPassword` / `clearPin` flags before persisting to `store`.
- `[device.js:ThermostatDevice._registerAttachedListeners]` Binds active `CONTROL_CAPABILITIES` via one `500` ms debounced `registerMultipleCapabilityListener` (re-bound only when the active capability set changes) and binds `SETTING_CAPABILITIES` once per attached capability.
- `[device.js:ThermostatDevice._onControlCapabilitiesChanged]` Enforces batch precedence: (1) mode/fan, (2) explicit `.heat`/`.cool` sub-capabilities with deadband enforcement (or single-axis hardware min/max clamping on Heat-only/Cool-only units), (3) primary `target_temperature` evaluated against `nextMode` (throwing `errors.off_mode_target` in `off` mode, shifting via `applyAutoTargetShift` in `auto` mode), and (4) `editedField: 'mode'` expansion when switching into `auto`.
- `[device.js:ThermostatDevice._onSettingCapabilityChanged]` Converts Homey's `0..1` fractional `target_humidity.*` scale to integer `%` via `Math.round(Number(value) * 100)`; `setHumidifySetpoint` clamps to `[0, 60]` and `setDehumidifySetpoint` clamps to `[25, 99]`.
- `[device.js:ThermostatDevice._handleSnapshot]` Reconciles optional capabilities additively (removing only `target_temperature.heat` / `target_temperature.cool` when excluded by `availablemodes`), diff-checks `setCapabilityOptions`, `setCapabilityValue`, and runtime `store` cache (`lastKnownTempUnits`, `lastRawHeatTemp`, `lastRawCoolTemp`, `lastSetpointDelta`), and suppresses custom Flow triggers until `_hydrated === true`.
- `[device.js:ThermostatDevice._initInsightsLogs]` Localizes Insights log titles via `insights.daily_heat_title` and `insights.daily_cool_title` in `locales/en.json`.
- `[device.js:ThermostatDevice._handleRuntimes]` Deduplicates daily Insights log writes by `${summary.ts}:${minutes}`.
- `[device.js:ThermostatDevice.onDiscoveryResult]` Matches primarily by normalized `store.mac`; opportunistic MAC binding for manual-IP units requires no stored MAC plus case-insensitive match on both host/address and thermostat name.
- `[device.js:ThermostatDevice.onUninit]` Unregisters from `this.homey.app.registry` with `{ orphan: false }`; `[device.js:ThermostatDevice.onDeleted]` unregisters with `{ orphan: true }` so child sensors transition to unavailable only on actual deletion.

## Side Effects

- `[driver.js:ThermostatDriver._setupSecondaryDiscovery]` Subscribes to Homey's `venstar-thermostat-ecp` SSDP strategy `result` and per-result `addressChanged` events and forwards matches to `device.handleDiscoveryUpdate()`.
- `[driver.js:ThermostatDriver.onPair]` / `[driver.js:ThermostatDriver.onRepair]` Opens temporary `VenstarClient` LAN HTTP/HTTPS connections (destroyed in `finally`) to probe/verify devices and updates device `store` via `applyRepairedConnection()`.
- `[device.js:ThermostatDevice.onInit]` Registers a per-thermostat `VenstarCoordinator` in `this.homey.app.registry`, creates/loads `venstar_${shortId}_daily_heat_min` and `venstar_${shortId}_daily_cool_min` Insights logs, and starts polling.
- `[device.js:ThermostatDevice]` Writes device capabilities, options, store values, diagnostic settings, availability state, Homey Insights entries, and 16 custom device Flow triggers via `this.homey.app.triggerDeviceFlow()`; deletes Insights logs on `onDeleted()`.
- `[pair/discover.html:btnConnect]`, `[pair/manual_ip.html:manual-form]`, `[pair/credentials.html:creds-form]`, `[repair/repair.html:repair-form]` Read/write `window.sessionStorage` (`venstar_manual_prefill`, `venstar_creds_hint`) and invoke Homey pairing/repair view navigation and `Homey.createDevice()` / `Homey.done()`.

## Verification

- Run: `npm test`
