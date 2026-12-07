# Venstar Homey Drivers (`drivers/`)

## Overview

`drivers/` groups the two Homey SDK v3 device drivers that present Venstar hardware to Homey Pro: the primary `thermostat` driver (which owns discovery, pairing, repair, HVAC control, Insights, and coordinator registration) and the `sensor` driver (which promotes external wired and wireless probes to standalone Homey Zone-assignable devices backed by their parent thermostat's shared poller).

## Subdirectories & Boundaries

- **Thermostat Driver**: [./thermostat/README.md](./thermostat/README.md) — `ThermostatDriver` and `ThermostatDevice` for Venstar ColorTouch/Explorer LAN discovery, custom pairing/repair UI, dual-setpoint HVAC control, telemetry, alerts, Flows, and daily runtime Insights.
- **Sensor Driver**: [./sensor/README.md](./sensor/README.md) — `SensorDriver` and `SensorDevice` for Zone-assignable external/wireless Venstar sensors fed in-memory from parent thermostat coordinators with zero extra HTTP traffic.
