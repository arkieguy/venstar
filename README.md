# Venstar Homey Pro App Blueprint

## System Overview

The **Venstar** Homey Pro application (`com.ArkieNet.venstar`, Homey Apps SDK v3, `platforms: ["local"]`, Homey OS `>=12.3.0`) provides local-only LAN monitoring and control for Venstar ColorTouch (T7900, T8850, T8900, T7850) and Explorer Wi-Fi thermostats plus their external wired and wireless (`ACC-TSENWIFI`) sensors.

The system separates Homey presentation (`app.js` and `drivers/`) from zero-dependency transport, math, and polling coordination (`lib/`):

- **Design Specification & Sitemap:** [./docs/designs/SITEMAP.md](./docs/designs/SITEMAP.md) · [./docs/designs/venstar-homey.md](./docs/designs/venstar-homey.md) · [./concepts_brief.md](./concepts_brief.md)
- **Homey Compose Manifests:** `.homeycompose/` compiles into `app.json` via `npm run build` (`homey app build`).

## Local Interface & Invariants

- `[app.js:VenstarApp]` — `Homey.App` entry point initializing `this.registry = new VenstarCoordinatorRegistry(this.homey)` synchronously in `onInit()`, caching 14 device trigger cards (`DEVICE_TRIGGER_IDS`), registering 13 Flow condition listeners and 8 Flow action listeners, and calling `this.registry.destroyAll()` in `onUninit()`.
- `[app.js:VenstarApp.triggerDeviceFlow]` — Safely invokes cached device trigger cards, catching and logging failures so polling loops never abort.
- `[app.js:VenstarApp._registerConditionCards]` / `[app.js:VenstarApp._registerActionCards]` — Coerce condition/action inputs and wrap thrown errors through `localizeError(this.homey, err)`.

## Subdirectories & System Boundaries

- **Core Library (`lib/`)**: [./lib/README.md](./lib/README.md) — Pure domain math, Basic/Digest auth, SSDP parsing, dynamic capability mapping, `keepAlive: false` HTTP/HTTPS `VenstarClient`, 2-lane priority single-flight `VenstarCoordinator`, and `VenstarCoordinatorRegistry`.
- **Homey Drivers (`drivers/`)**: [./drivers/README.md](./drivers/README.md) — `thermostat` ([./drivers/thermostat/README.md](./drivers/thermostat/README.md)) and `sensor` ([./drivers/sensor/README.md](./drivers/sensor/README.md)) SDK v3 drivers, pairing/repair views, Insights, and device lifecycle hooks.

## Global Invariants

- **Single Shared Poller per Thermostat:** Each physical thermostat owns at most one `VenstarCoordinator` and executes at most one in-flight `keepAlive: false` HTTP/HTTPS request at a time; child `SensorDevice` instances consume snapshots in-memory via `VenstarCoordinatorRegistry` and never open HTTP sockets directly.
- **Boot-Order Safety & Orphan Isolation:** `VenstarApp.onInit()` initializes `this.registry` before drivers/devices start; `SensorDevice` late-binds via `subscribe(parentId)` with a `60s` startup orphan grace window; `ThermostatDevice.onUninit()` preserves child sensors (`orphan: false`), while `onDeleted()` orphans them immediately (`orphan: true`).
- **Single Source of Truth for Connection & Secrets:** Host, port, protocol, `legacyTls`, username, password, and Screenlock PIN live exclusively in Thermostat device `store` (managed via Pairing, Repair, and SSDP updates), are never returned raw to Repair UI, and are redacted from logs/errors via `redactSecrets`.
- **Zero External Runtime Dependencies:** All transport, TLS, crypto, and domain logic uses Node.js built-in modules (`node:http`, `node:https`, `node:crypto`).

## Global Side Effects

- Outbound local LAN HTTP/HTTPS requests (`GET /`, `/query/info`, `/query/sensors`, `/query/alerts`, `/query/runtimes`, `POST /control`, `POST /settings`) to paired Venstar thermostats.
- Local UDP SSDP discovery subscriptions (`colortouch:ecp` and `venstar:thermostat:ecp`).
- Homey runtime mutations: device capabilities/options/store/settings/availability, custom Flow triggers, and per-thermostat daily Heating/Cooling `ManagerInsights` logs.

## System Verification

- Run unit & mock-server integration tests: `npm test`
- Build & validate Homey App Store bundle: `npm run build && npm run validate`
- Deploy live to Homey Pro (without Docker): `homey app run --remote`
