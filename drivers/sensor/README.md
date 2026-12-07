# Venstar Sensor Driver (`drivers/sensor/`)

## Overview

`drivers/sensor/` implements the dedicated Homey SDK v3 `sensor` driver for external wired (`Outdoor`, `Supply`, `Return`) and wireless (`ACC-TSENWIFI`) Venstar sensors reported by `/query/sensors`. Each external sensor pairs as its own Zone-assignable Homey device and receives all telemetry in-memory via `VenstarCoordinatorRegistry` subscriptions to its parent thermostat's shared poller, opening zero HTTP sockets of its own.

## Interface

- `[driver.js:SensorDriver]` — `Homey.Driver` subclass implementing `onInit()` and `onPairListDevices()`.
- `[device.js:SensorDevice]` — `Homey.Device` subclass implementing `onInit()`, `refresh()`, `onUninit()`, and `onDeleted()`.
- `[device.js:SENSOR_MISSING_DEBOUNCE]` — Constant `3` (consecutive missing/invalid polls before marking unavailable).
- `[device.js:STARTUP_ORPHAN_GRACE_MS]` — Constant `60000` (ms startup grace period before marking unavailable if no parent coordinator registers).
- `[driver.compose.json:class]` — Declares `class: "sensor"`, `platforms: ["local"]`, `connectivity: ["lan"]`, baseline `capabilities: ["measure_temperature"]`, and built-in `list_devices` → `add_devices` pairing templates.
- `[driver.settings.compose.json:children]` — Read-only `Sensor Info` diagnostic labels: `parent_thermostat`, `sensor_type`, and `sensor_key`.

## Invariants

- `[driver.js:SensorDriver.onPairListDevices]` Throws localized `errors.no_parent_thermostat` when zero thermostats are registered in `this.homey.app.registry`; refreshes any parent coordinator missing `sensors` or `info` via `refreshNow({ includeSlow: false })`; excludes virtual/onboard entries via `extractExternalSensors` and already-paired sensor IDs; returns `[]` when external sensors exist and are all already paired, or throws localized `errors.no_unpaired_sensors` when zero external sensors exist on any paired thermostat.
- `[device.js:SensorDevice.onInit]` Subscribes to `this.homey.app.registry.subscribe(this._parentId, { onSensors, onAvailability, onOrphan })` using late-binding so boot order relative to `ThermostatDevice` never fails; marks unavailable with `errors.parent_removed` if no parent signal arrives within `STARTUP_ORPHAN_GRACE_MS` (`60000` ms) and no coordinator exists.
- `[device.js:SensorDevice._handleSensorsUpdate]` Matches by `(s.matchType === 'id' && s.sensorId === this._sensorId)` when `_matchType === 'id'`, else by `s.id === this._sensorDataId || (s.matchType === 'slot' && s.slotKey === this._slotKey)`.
- `[device.js:SensorDevice._handleSensorsUpdate]` Requires `SENSOR_MISSING_DEBOUNCE` (`3`) consecutive missing/invalid snapshots before marking unavailable with `errors.sensor_missing`; restores availability only when `_parentAvailable` is `true` and `_missedPolls < 3`.
- `[device.js:SensorDevice._handleSensorsUpdate]` Diff-checks `getCapabilityValue(cap) !== val` before calling `setCapabilityValue`, and suppresses `iaq_changed` triggers until after initial hydration (`_hydrated === true`).
- `[device.js:SensorDevice.refresh]` Throws localized `errors.parent_removed` if no parent coordinator is registered.

## Side Effects

- `[driver.js:SensorDriver.onPairListDevices]` May trigger `coordinator.refreshNow({ includeSlow: false })` on parent thermostat coordinators that have not completed their initial poll.
- `[device.js:SensorDevice.onInit]` Registers a registry subscription, optionally starts `_orphanTimer` via `setTimeout`, and updates availability via `setUnavailable()` / `setAvailable()`.
- `[device.js:SensorDevice._handleSensorsUpdate]` Dynamically attaches newly reported capabilities via `addCapability()`, updates capability values via `setCapabilityValue()`, toggles availability, and emits the `iaq_changed` device Flow trigger via `this.homey.app.triggerDeviceFlow()`.
- `[device.js:SensorDevice.refresh]` Triggers an immediate fast-tier poll on the parent thermostat coordinator.
- `[device.js:SensorDevice.onUninit]` / `[device.js:SensorDevice.onDeleted]` Clears `_orphanTimer` and invokes the registry unsubscribe callback.

## Verification

- Run: `npm test`
