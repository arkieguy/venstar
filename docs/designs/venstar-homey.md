# Venstar Local API App for Homey Pro

*   **Author:** Wendell Brown
*   **Status:** Approved
*   **Date:** 2026-12-05

--------------------------------------------------------------------------------

## Overview

The **Venstar** Homey application (`com.ArkieNet.venstar`, Homey Apps SDK v3, `platforms: ["local"]`, Homey OS `>=12.3.0`, targeting **Homey Pro (2026)**, **Homey Pro mini**, and **Homey Pro (Early 2023)** on Node.js 22) provides local-first, bi-directional monitoring and control for **Venstar Wi-Fi thermostats**—targeting the flagship **ColorTouch T7900, T8850, and T8900** models while dynamically supporting compatible ColorTouch (e.g., T7850) and Explorer Local API models—for publication on the official [Homey App Store](https://homey.app/en-us/apps/homey-pro/).

Communicating exclusively over the local area network (LAN) via the thermostat's built-in REST Local API (zero Venstar Skyport cloud dependency), the app provides:

1.  **Two-Driver Architecture:** A `thermostat` driver for primary HVAC control, space temperature, onboard humidity/CO₂/IAQ telemetry, maintenance alerts, and daily runtime Insights; plus a dedicated `sensor` driver that pairs every external wired or wireless sensor (`Outdoor`, `Supply`, `Return`, wireless `ACC-TSENWIFI` room probes) as its own Homey Zone-assignable device fed by the parent thermostat's single shared polling loop.
2.  **Deterministic Dual-Setpoint & Unit Conversion:** Canonical Homey °C representation mapped cleanly to Venstar native °F (`1°F` integer steps) or °C (`0.5°C` steps), combining Homey's standard `target_temperature` dial with `availablemodes`-filtered `target_temperature.heat` and `target_temperature.cool` sub-capabilities, automatic `setpointdelta` deadband protection, and `±1°F` anti-snap-back quantization.
3.  **Hardware-Adaptive Capability Probing:** Pairing-time and runtime probing of `GET /` and `GET /query/info` distinguishes Residential (`away`) vs. Commercial (`holiday`, `override`, `overridetime`, `forceunocc` read-only telemetry) units, probes `hum_setpoint` and `dehum_setpoint` independently (supporting dehumidification-only models like T8850 alongside full humidity/dehumidity models like T7900 and T8900), and aligns `thermostat_mode` options with `availablemodes`.
4.  **Resilient Local Transport & Full Flow Suite:** Dual SSDP auto-discovery (`colortouch:ecp` + `venstar:thermostat:ecp`) with regex MAC extraction + manual IP/hostname fallback, custom Repair flow, zero-dependency `node:http`/`node:https`/`node:crypto` client (`keepAlive: false`), self-signed HTTPS with opt-in OpenSSL 3 legacy TLS compatibility, HTTP Basic and Digest auth, Screenlock PIN support, and a full capability-filtered suite of **When**, **And**, and **Then** Homey Flow cards.

### Resource Cost, Risks, and Delivery Scope

*   **Infrastructure & Runtime Cost:** `$0` in cloud services, API fees, or external runtime npm dependencies. The app executes locally inside Homey Pro's Node.js 22 container using `< 20 MB` RSS memory and `<= 0.07` HTTP requests/second per thermostat (`2` sequential GET calls every `30s` fast tier + `2` sequential GET calls every `600s` slow tier).
*   **Primary Risks & Payoffs:** The main technical risks are (a) exhausting Venstar's resource-constrained embedded Wi-Fi TCP stack via concurrent or persistent `keep-alive` sockets, (b) Node.js 22 / OpenSSL 3 rejecting legacy TLS parameters on older ColorTouch HTTPS firmware, and (c) °F integer quantization / deadband snap-back loops in dual-setpoint Auto mode. Mitigating these delivers the first full-featured local Venstar integration on the Homey App Store with zero cloud latency or outage risk.
*   **Delivery Timeline & Milestones:** Structured into three build phases: Phase 1 (Zero-dependency Venstar HTTP/TLS/Auth client, temperature/deadband math engine, App-owned coordinator registry, and deterministic mock T7900/T8850/T8900 server with unit tests), Phase 2 ([Homey Compose](https://apps.developer.homey.app/the-basics/app/manifest#homey-compose) manifests, `thermostat` and `sensor` drivers, custom pairing & repair views, capability-filtered Flow cards, Insights logs, and SVG/PNG assets), and Phase 3 (End-to-end integration tests, `homey app validate --level publish` verification, and App Store submission package).

## The Problem

### Current Landscape & Integration Gaps

No Venstar thermostat application currently exists on the official Homey App Store. Homeowners and commercial installers running Venstar ColorTouch (T7900, T8850, T8900, T7850) or Explorer thermostats alongside Homey Pro face four concrete gaps:

1.  **No Local Homey Control:** Users cannot monitor ambient/remote temperatures, switch HVAC modes, coordinate Home/Away occupancy, or react to equipment stage/alert changes in Homey Flows without building fragile custom HTTP webhook scripts or bridging through third-party platforms like Home Assistant.
2.  **Remote Sensor Isolation:** Venstar ecosystems frequently pair wired outdoor/duct probes and multiple wireless `ACC-TSENWIFI` room sensors with a single thermostat. Without a Homey driver that promotes external sensors to standalone devices, Homey's Zone-based climate averages and room-level automations cannot utilize those sensors.
3.  **Dual-Setpoint & Unit Complexity:** North American ColorTouch thermostats operate primarily in Fahrenheit (`1°F` integers) with dual-setpoint Auto deadbands (`setpointdelta`), whereas Homey requires canonical °C values (`0.5°C` steps) and a primary `target_temperature` wheel. Naive integrations suffer from slider snap-back, deadband API rejections, and feedback loops.
4.  **Embedded Wi-Fi & Firmware Fragility:** Venstar's onboard Wi-Fi web server drops connections under concurrent requests or `keep-alive` sockets, and varies across firmware in HTTP/HTTPS, Basic vs. Digest authentication, Screenlock PIN enforcement, and Residential vs. Commercial `/query/info` fields.

### Proposed Approach & Impact

The app separates **protocol transport & polling** (an `App`-owned `VenstarCoordinatorRegistry` hosting one `keepAlive: false`, 2-lane priority single-flight `VenstarCoordinator` per thermostat) from **Homey device presentation** (`thermostat` and `sensor` drivers) and **pure domain math** (temperature conversion, deadband clamping, SSDP parsing, and capability mapping):

*   **Homey Pro users** pair ColorTouch/Explorer thermostats in seconds via SSDP auto-discovery (or manual IP across VLANs), assign every external/wireless Venstar sensor to its real Homey Zone, and automate every readable state and writable HVAC control via capability-filtered Flow cards.
*   **Embedded Venstar hardware** experiences strict single-flight, closed-connection HTTP traffic (`1` socket at a time, zero extra polling per child sensor) and cleanly bounded writes.
*   **Athom App Store reviewers** receive a clean, zero-dependency SDK v3 codebase passing `homey app validate --level publish` with automated test verification across T7900, T8850, and T8900 profiles.

## Goals

Success is verified against the following measurable milestones:

*   **Milestone 1 (Core Transport, Math & Coordinator Foundation):**
    *   **G1 — Flagship T7900, T8850 & T8900 Local API Control:** Provide reliable, local-only bi-directional control over Venstar T7900 (Residential), T8850 (Commercial/Dehumidification), and T8900 (Commercial/Full Humidity) thermostats—plus compatible ColorTouch (e.g., T7850) and Explorer Local API units—via pairing-time and runtime capability probing of `/`, `/query/info`, `/query/sensors`, `/query/alerts`, `/query/runtimes`, `/control`, and `/settings`.
    *   **G2 — Resilient Discovery, Auth & Embedded Wi-Fi Stability:** Support dual SSDP discovery (`colortouch:ecp` and `venstar:thermostat:ecp`) with regex MAC extraction for rename-proof DHCP IP recovery, manual IP/hostname pairing fallback, custom Repair flow, HTTP + self-signed HTTPS (with opt-in OpenSSL 3 legacy TLS compatibility), HTTP Basic and Digest auth (`qop="auth"` and RFC 2069 no-`qop`, MD5/MD5-sess/SHA-256, `stale=true`/reboot nonce retry), Screenlock PIN injection, and a `keepAlive: false` 2-lane priority single-flight queue per thermostat.
    *   **G3 — Deterministic Dual-Setpoint & °C/°F Math:** Convert canonically between Homey °C and Venstar native °F (`1°F` integer) or °C (`0.5°C` step) with `±1°F` anti-snap-back protection, `target_temperature` + `availablemodes`-filtered `target_temperature.heat`/`.cool`, native-unit delta shifting in `auto` mode, automatic `setpointdelta` deadband enforcement (including mode-switch-to-Auto), hardware `min`/`max` clamping, and native `registerMultipleCapabilityListener` batching with write-epoch poll suppression.
*   **Milestone 2 (Drivers, Sensor Architecture, Telemetry & Flows):**
    *   **G4 — Dedicated Zone-Assignable `sensor` Driver:** Pair every external wired or wireless sensor from `/query/sensors` (excluding virtual `Space Temp` and onboard `Thermostat`/`Local` entries from the `sensor` driver to prevent Zone double-counting) as its own Homey device fed in-memory by the `App`-owned `VenstarCoordinatorRegistry`, with collision-free deterministic sensor IDs, physical range sanity filtering (`-40°C..85°C`, `0..100%` RH, `200..10000` ppm CO₂, `0..500` IAQ), 3-poll individual sensor dropout debouncing, and immediate orphan unavailability if the parent thermostat is deleted.
    *   **G5 — Complete Telemetry, Alerts & Runtime Insights:** Expose primary `measure_temperature`, `thermostat_mode`, `venstar_fan_mode`, HVAC operating state (`idle`/`heating`/`cooling`/`lockout`/`error`), active stage (`0..4`), fan running state, schedule state & period (`schedulepart`), Residential `away`, Commercial read-only `holiday`/`override`/`overridetime`/`forceunocc`, independently probed humidity/dehumidification controls & active states, onboard CO₂ (ppm -> `measure_co2`) and unitless IAQ (`venstar_iaq`), maintenance alerts (`alarm_generic.air_filter`, `alarm_generic.uv_lamp`, `alarm_generic.service`), and daily aggregated Heating/Cooling runtime Insights logs.
    *   **G6 — Complete Capability-Filtered Flow Card Suite:** Provide idiomatic **When**, **And**, and **Then** Flow cards covering every readable status/alert/sensor and every verified writable `/control` and `/settings` action without colliding with Homey built-ins, using valid SDK v3 `capabilities=` filter syntax so irrelevant cards never appear on incompatible models.
*   **Milestone 3 (App Store Readiness & Verification):**
    *   **G7 — Homey App Store Certification & Automated Testing:** Ship Homey Compose manifests (`.homeycompose/`), mandatory `README.txt`, monochrome SVG driver/capability icons, App Store PNG assets, `locales/en.json`, zero external runtime npm dependencies, passing `homey app validate --level publish`, and a comprehensive `node --test` unit/integration suite backed by a deterministic mock Venstar server covering T7900, T8850, and T8900 behaviors.

## Non-Goals

*   **NG1 — Venstar Skyport Cloud API:** Strictly local LAN; no cloud login, OAuth, or Skyport relay.
*   **NG2 — Weekly 7-Day Schedule Program Editing:** Venstar's Local API does not expose CRUD for schedule time/temperature tables—only schedule enable/hold (`schedule`) and read-only current period (`schedulepart`).
*   **NG3 — Commercial Occupancy Writes (`holiday`, `override`, `forceunocc`):** Exposed strictly as read-only telemetry per official Venstar Local API documentation; no speculative write actions against `/settings` or `/control`.
*   **NG4 — Homey Cloud (`platforms: ["cloud"]`) & Legacy SDK v2 Hubs:** Local LAN HTTP/SSDP requires `platforms: ["local"]` on Homey Pro (Early 2023), Homey Pro mini, and Homey Pro (2026); legacy Homey Pro (2016–2019) / Node 12 / SDK v2 is excluded.
*   **NG5 — Touchscreen Wallpapers, Unitless Ambient Light (`intensity`), & Local TLS Certificate Pinning:** Excluded as low-value or support-brittle (firmware updates regenerate self-signed certs).

## Open Questions

None. All baseline architectural choices are locked: two-driver split (`thermostat` + `sensor`), `App`-owned shared 2-lane priority single-flight poller (`keepAlive: false`), `target_temperature` + `availablemodes`-filtered `.heat`/`.cool` with native-delta Auto shifting, independent humidity/dehumidity probing across T7900/T8850/T8900, read-only commercial occupancy telemetry, Repair-owned connection/credential management (single source of truth in `store`), and zero-dependency Node.js built-in transport.

## Critical User Journeys (CUJs)

### CUJ 1: Pairing a T7900, T8850, or T8900 Thermostat (SSDP or Cross-VLAN Manual IP)

1.  **Prerequisite:** User enables **Menu > Wi-Fi > Local API Option > ON** on the physical Venstar thermostat (optionally enabling HTTPS, username/password, or Screenlock PIN).
2.  **Discovery / Entry:** User opens **Add Device -> Venstar -> Venstar Thermostat** in the Homey app. Homey displays unpaired thermostats discovered across both SSDP strategies (`colortouch:ecp` and `venstar:thermostat:ecp`, deduplicated against already-paired units by `data.id`, `store.mac`, and `store.host`) alongside a **"Connect manually by IP address"** option.
3.  **Auto-Probe & Conditional Auth / Optional PIN:** Selecting a discovered unit uses its SSDP `Location` scheme/port; manual entry probes HTTP then HTTPS (offering an explicit legacy TLS confirmation if OpenSSL 3 rejects older HTTPS firmware). The `credentials.html` step collects HTTP Username/Password whenever the probe returns `401 Unauthorized`, and always offers an optional Screenlock PIN field (pre-highlighted if `screenlock === 1` is reported). When a PIN is entered, `verify_credentials` validates it live via a state-preserving no-op `POST /settings` (re-posting the current `schedule` value with `pin`).
4.  **Capability Provisioning:** Before creating the device, `create_device_descriptor` reads `GET /`, `GET /query/info`, `GET /query/sensors`, and `GET /query/alerts`, calls `computeThermostatCapabilities({ rootInfo, info, sensors, alerts })` to assemble the exact hardware-accurate `capabilities` array and `capabilitiesOptions`, and completes pairing via `Homey.createDevice(descriptor)` + `Homey.done()`.

### CUJ 2: Pairing External & Wireless Remote Sensors into Their Own Homey Zones

1.  After pairing one or more Venstar thermostats, the user opens **Add Device -> Venstar -> Venstar Sensor**.
2.  If no thermostat is paired yet, `onPairListDevices()` throws a localized error instructing the user to pair a Venstar Thermostat first. If thermostats are paired but have not completed their first poll yet (`coordinator.sensors === null`), `onPairListDevices()` awaits `coordinator.refreshNow({ includeSlow: false })`.
3.  The driver filters out virtual `Space Temp` and onboard `Thermostat`/`Local` entries, deduplicates already-paired sensors, and lists all unpaired external sensors labeled with their parent thermostat's Homey name (e.g., *"Living Room — Outdoor"*, *"Living Room — Master Bedroom"*). If thermostats exist but zero unpaired external sensors remain, it returns an empty list (or localized error when zero external sensors exist on any thermostat).
4.  The user selects desired sensors and assigns each to its true Homey Zone (*Outdoor*, *Master Bedroom*, *Attic*). Each sensor receives only the capabilities present and sanity-validated in its payload and updates automatically from the parent thermostat's existing poll cycle with zero extra network calls.

### CUJ 3: Dual-Setpoint Auto Control, Deadband Protection & Bi-Directional Sync

1.  A T7900 running in °F (`tempunits: 0`, `setpointdelta: 3`) is in `auto` mode at `heattemp: 68°F` (`20.0°C`) and `cooltemp: 74°F` (`23.3°C`).
2.  **Direct Sub-Setpoint Adjustment:** User raises `target_temperature.heat` from `20.0°C` to `22.5°C` (`72.5°F` -> `73°F`). Because `74 - 73 < 3`, `enforceDeadbandAndClamp` automatically nudges `cooltemp` to `76°F` (within `cooltempmax`), batches the write through `registerMultipleCapabilityListener`, sends one `POST /control` (`mode=3&fan=0&heattemp=73&cooltemp=76`), suppresses stale polls via write-epoch, and runs a confirmation poll updating all three setpoint capabilities consistently.
3.  **Primary Dial Adjustment in Auto Mode:** User taps `+0.5°C` on the primary `target_temperature` tile. `applyAutoTargetShift` converts the delta into a guaranteed minimum `+1°F` native shift, moves both `heattemp` and `cooltemp` by `+1°F` (pre-clamped to preserve the exact `6°F` spread without rounding snap-back), and confirms on the thermostat.
4.  **Wall Touchscreen Change:** Someone adjusts the physical thermostat to `heat` mode `70°F`. Within the next fast-tier poll tick (`<= 30s`), Homey updates `thermostat_mode`, `target_temperature`, `target_temperature.heat`, and triggers matching **When** Flow cards.

### CUJ 4: Rich Homey Flow Automation (When / And / Then)

1.  **High-Stage Heating Alert Flow:** *WHEN* Active HVAC Stage changes (`stage` token) -> *AND* Homey Logic `stage >= 2` -> *AND* Outdoor Sensor temperature (`Venstar Sensor` in *Outdoor* Zone) is `< 0°C` -> *THEN* send a Homey push notification and lower `target_temperature.heat` by `1°C`.
2.  **Nighttime Atomic Dual-Setpoint Flow:** *WHEN* Bedtime scene triggers -> *AND* Thermostat Away mode is not active -> *THEN* run **Set Heat & Cool setpoints** (`Heat: 18.5°C`, `Cool: 23.0°C`, `Switch to Auto: checked`) and **Set Fan Mode** (`Auto`).
3.  **Air Filter Maintenance Flow:** *WHEN* Maintenance Alert changes (`alert_name` = `"Air Filter"`, `active` = `true`) -> *THEN* create a Homey Timeline notification reminding the homeowner to replace the filter.

## Technical Plan (Architecture)

### System Architecture & Data Flow

```mermaid
flowchart TB
    subgraph HomeyApp["Homey Pro App Process (Node.js 22, SDK v3)"]
        App["VenstarApp (app.js)"]
        Registry["VenstarCoordinatorRegistry (lib/coordinator-registry.js)"]
        App --> Registry

        subgraph CoordPerUnit["Per-Thermostat Runtime (1 per paired Thermostat)"]
            Coord["VenstarCoordinator (lib/venstar-coordinator.js)"]
            Queue["2-Lane Priority Single-Flight Queue + Chained Poll Timers"]
            Client["VenstarClient (lib/venstar-client.js)"]
            Auth["Digest/Basic Auth Helpers (lib/digest-auth.js)"]
            Math["TemperatureMath & Deadband (lib/temperature-math.js)"]
            Coord --> Queue --> Client --> Auth
            Coord --> Math
        end

        Registry --> CoordPerUnit

        ThermoDriver["ThermostatDriver (drivers/thermostat/driver.js)"]
        ThermoDev["ThermostatDevice (drivers/thermostat/device.js)"]
        SensorDriver["SensorDriver (drivers/sensor/driver.js)"]
        SensorDev["SensorDevice (drivers/sensor/device.js)"]
        Insights["Homey.ManagerInsights (Daily Heat/Cool Logs)"]

        ThermoDriver --> ThermoDev
        SensorDriver --> SensorDev
        ThermoDev <-->|"register / write / subscribe"| Registry
        SensorDev <-->|"late-bind subscribe(parentId)"| Registry
        ThermoDev --> Insights
    end

    subgraph LAN["Local Area Network"]
        SSDP["UDP 239.255.255.250:1900 (SSDP)"]
        Tstat["Venstar Thermostat (T7900 / T8850 / T8900)<br/>HTTP or Self-Signed HTTPS (keepAlive: false)"]
    end

    Client <-->|"GET /, GET /query/*, POST /control, POST /settings"| Tstat
    ThermoDriver -.->|"SSDP M-SEARCH"| SSDP
    SSDP -.->|"200 OK (USN + Location)"| ThermoDriver
```

**Core Architectural Invariants:**
1.  `VenstarApp.onInit()` synchronously initializes `this.registry = new VenstarCoordinatorRegistry(this.homey)` before any driver or device initializes, eliminating boot-order races between `ThermostatDevice` and `SensorDevice`.
2.  Every physical thermostat has **at most one** `VenstarCoordinator` and **at most one** in-flight HTTP request at any instant (`keepAlive: false`, `Connection: close`), with user writes/repairs/manual refreshes scheduled ahead of background polls in a 2-lane priority queue.
3.  All `SensorDevice` instances receive telemetry exclusively via in-memory pub/sub events emitted by their parent's `VenstarCoordinator`; sensors never open HTTP sockets directly.
4.  Pure domain modules (`errors.js`, `temperature-math.js`, `digest-auth.js`, `capability-mapper.js`, `ssdp-parser.js`) have zero dependency on the `homey` runtime (emitting `i18nKey` + `i18nArgs` translated at the Homey boundary via `this.homey.__()`) so they are 100% unit-testable with `node --test`.

### Venstar Local API Wire Contracts

The driver targets Venstar Local API v4–v9 (ColorTouch T7850/T7900/T8850/T8900 and Explorer Wi-Fi):

*   **`GET /` (Device Root Info):**
    `{ "api_ver": 9, "type": "residential" | "commercial", "model": "COLORTOUCH", "firmware": "6.10" }`
*   **`GET /query/info` (Runtime State & Configuration):**
    `{ "name": "Living Room", "mode": 3, "state": 1, "activestage": 1, "fan": 0, "fanstate": 1, "tempunits": 0, "schedule": 1, "schedulepart": 1, "away": 0, "holiday": 0, "override": 0, "overridetime": 0, "forceunocc": 0, "spacetemp": 71, "heattemp": 68, "cooltemp": 74, "cooltempmin": 50, "cooltempmax": 99, "heattempmin": 35, "heattempmax": 99, "setpointdelta": 3, "availablemodes": 0, "hum": 45, "hum_setpoint": 40, "dehum_setpoint": 55, "hum_active": 0, "dehum_active": 0 }`
    *(Residential models expose `away`; Commercial models expose `holiday`, `override`, `overridetime`, `forceunocc`; T8850 may expose `dehum_setpoint` without `hum_setpoint`; boolean flags vary across firmware between `0`/`1` and `false`/`true` and are normalized via `val === true || val === 1 || val === '1'`.)*
*   **`GET /query/sensors`:**
    `{ "sensors": [{ "name": "Thermostat", "temp": 71, "hum": 45, "co2": 560, "iaq": 40 }, { "name": "Space Temp", "temp": 71 }, { "name": "Outdoor", "temp": 45, "type": "Outdoor" }, { "id": 6, "name": "Master Bedroom", "temp": 70, "hum": 44, "battery": 95, "type": "Remote" }] }`
*   **`GET /query/alerts` (Optional on older Explorer firmware):**
    `{ "alerts": [{ "name": "Air Filter", "active": false }, { "name": "UV Lamp", "active": false }, { "name": "Service", "active": false }] }`
*   **`GET /query/runtimes` (Optional on older Explorer firmware):**
    `{ "runtimes": [{ "ts": 1764892800, "heat1": 45, "heat2": 10, "cool1": 0, "cool2": 0, "aux1": 0, "aux2": 0, "fc": 0, "ov": 0 }] }`
    *(Where `ts` is thermostat-local Unix epoch seconds for each daily bucket, `fc` = Free Cooling minutes, `ov` = Override minutes.)*
*   **`POST /control` (`application/x-www-form-urlencoded`):**
    Always sends `mode` (`0..3`), `fan` (`0|1`), `heattemp` (native units, omitted only if absent in `/query/info`), `cooltemp` (native units, omitted only if absent in `/query/info`), plus `pin` (when configured). Returns `{"success": true}` or `{"error": true, "reason": "..."}`.
*   **`POST /settings` (`application/x-www-form-urlencoded`):**
    Sends one or more of `schedule` (`0` = hold/off, `1` = run/on), `away` (`0` = home, `1` = away, Residential only), `hum_setpoint` (integer `%`), `dehum_setpoint` (integer `%`), `tempunits` (`0` = °F, `1` = °C), plus `pin` (when configured). Returns `{"success": true}` or `{"error": true, "reason": "..."}`.

### Data Model & Homey Storage Contracts

#### 1. Thermostat Device Storage (`drivers/thermostat`) — Single Source of Truth

Connection details and credentials live **exclusively in `store`** (managed via Pairing and Homey's native **Repair** flow) rather than being duplicated in editable `settings`, eliminating store/settings drift and allowing users to explicitly clear saved passwords or PINs during Repair.

*   **`data` (Immutable identity):**
    *   SSDP-paired: `{ "id": "mac:0023a73ab272" }` (normalized lowercase 12-hex MAC extracted from SSDP `USN`).
    *   Manual-IP-paired: `{ "id": "manual:<uuid-v4>" }` (immutable UUID; `GET /` does not guarantee MAC).
*   **`store` (Connection config, secrets & runtime metadata):**
    *   Connection & Auth (edited via Pairing / Repair / SSDP address recovery): `protocol` (`"http" | "https"`), `host` (`string`), `port` (`number`), `legacyTls` (`boolean`), `username` (`string`), `password` (`string`), `pin` (`string`).
    *   Hardware & Runtime Cache: `mac` (`string | null`), `deviceType` (`"residential" | "commercial"` from `GET /`), `model` (`string`), `apiVersion` (`number`), `firmware` (`string`), `lastKnownTempUnits` (`0 | 1`), `lastRawHeatTemp` (`number | null`), `lastRawCoolTemp` (`number | null`), `lastSetpointDelta` (`number`).
*   **`settings` (Advanced Device Settings in `driver.settings.compose.json`):**
    *   `poll_interval` (`number`, default `30`, min `15`, max `300`, units `s`): Fast-tier poll interval for `/query/info` + `/query/sensors`.
    *   `temp_units` (`dropdown`, string values `"0"` Fahrenheit | `"1"` Celsius): Thermostat wall-display units (user edit triggers a write-barrier `POST /settings` with `tempunits` followed by immediate `/query/info` + `/query/sensors` refresh; external wall-unit changes sync back via diff-checked `this.setSettings`).
    *   Read-only diagnostic labels (`label`, diff-checked on updates): `host_info` (e.g., `https://192.168.1.50:443`), `model_info`, `type_info`, `firmware_info`, `mac_info`.

#### 2. Sensor Device Storage (`drivers/sensor`)

*   **`data` (Immutable identity):**
    *   Wireless sensor with numeric `id` (e.g., `ACC-TSENWIFI`): `{ "id": "${parentId}:id:${sensor.id}", "parentId": "${parentId}", "matchType": "id", "sensorId": 6 }`.
    *   Wired/built-in auxiliary sensor without numeric `id`: `{ "id": "${parentId}:slot:${slotKey}", "parentId": "${parentId}", "matchType": "slot", "slotKey": "${slotKey}" }`, where `slotKey = sensor.type ? "${slug(sensor.type)}:${slug(sensor.name)}" : slug(sensor.name)` (eliminating collisions if a commercial T8850/T8900 has multiple sensors of the same type such as `"Supply 1"` and `"Supply 2"`).
*   **`store`:** `{ "sensorName": "Outdoor", "sensorType": "Outdoor" }`.
*   **`settings`:** Read-only diagnostic labels (`parent_thermostat`, `sensor_type`, `sensor_key`).

#### 3. Thermostat Capabilities Catalog (System + 14 Custom Capabilities)

All `enum` capabilities strictly set `"insights": false` (Homey schema validation rejects `insights: true` on enums). All `boolean` capabilities with `"insights": true` provide localized `insightsTitleTrue` and `insightsTitleFalse`. All 7 system sub-capabilities define localized `title` (and `min`/`max`/`step` or `insightsTitle*`) in `capabilitiesOptions`.

| Capability ID | Type / UI / Insights | Source Field(s) | Writable / Endpoint | Dynamic Attachment Rule & Sanity Guard |
| :--- | :--- | :--- | :--- | :--- |
| `measure_temperature` | System `number` (°C, insights) | `/query/info.spacetemp` | Read-only | Always; sanity-guarded `[-40, 85]` °C |
| `target_temperature` | System `number` (°C, `thermostat` dial) | `heattemp`/`cooltemp`/midpoint | `POST /control` | Always (primary Homey tile dial) |
| `target_temperature.heat` | System sub-cap `number` (°C) | `/query/info.heattemp` | `POST /control` | Attached when `availablemodes` is `0`, `1`, or `2` (omitted on Cool-only `3`) |
| `target_temperature.cool` | System sub-cap `number` (°C) | `/query/info.cooltemp` | `POST /control` | Attached when `availablemodes` is `0`, `1`, or `3` (omitted on Heat-only `2`) |
| `thermostat_mode` | System `enum` (`off`/`heat`/`cool`/`auto`) | `/query/info.mode` | `POST /control` | Always; `capabilitiesOptions.values` dynamically filtered by `availablemodes` |
| `venstar_fan_mode` | Custom `enum` (`auto`/`on`, `picker`, insights: `false`) | `/query/info.fan` | `POST /control` | Always (`icon: fan_mode.svg`) |
| `venstar_hvac_state` | Custom `enum` (`idle`/`heating`/`cooling`/`lockout`/`error`, `sensor`, insights: `false`) | `/query/info.state` | Read-only | Always (`icon: hvac_state.svg`) |
| `venstar_active_stage` | Custom `number` (`0..4`, `sensor`, insights: `true`) | `/query/info.activestage` | Read-only | Attached when `activestage` is numeric (`0..4`) (`icon: active_stage.svg`) |
| `venstar_fan_state` | Custom `boolean` (`sensor`, insights: `true` + titles) | `/query/info.fanstate` | Read-only | Always (`icon: fan_state.svg`) |
| `venstar_schedule_enabled` | Custom `boolean` (`toggle`, insights: `true` + titles) | `/query/info.schedule` | `POST /settings` | Always (`icon: schedule_enabled.svg`) |
| `venstar_schedule_part` | Custom `enum` (`period_0`..`period_3`/`inactive`, `sensor`, insights: `false`) | `/query/info.schedulepart` | Read-only | Always (`icon: schedule_part.svg`). Residential titles: `Morning`, `Day`, `Evening`, `Night`, `Inactive`; Commercial titles: `Occupied 1`, `Occupied 2`, `Occupied 3`, `Unoccupied`, `Inactive` |
| `venstar_away` | Custom `boolean` (`toggle`, insights: `true` + titles) | `/query/info.away` | `POST /settings` | Attached when `rootInfo.type === "residential"` and `away` key is present (`icon: away.svg`) |
| `venstar_holiday` | Custom `boolean` (`sensor`, insights: `true` + titles) | `/query/info.holiday` | **Read-only** | Attached when `rootInfo.type === "commercial"` and `holiday` key is present (`icon: holiday.svg`) |
| `venstar_override` | Custom `boolean` (`sensor`, insights: `true` + titles) | `/query/info.override` | **Read-only** | Attached when `rootInfo.type === "commercial"` and `override` key is present (`icon: override.svg`) |
| `venstar_override_time` | Custom `number` (`min`, `0..1440`, `sensor`, insights: `true`) | `/query/info.overridetime` | **Read-only** | Attached when `rootInfo.type === "commercial"` and `overridetime` key is present (`icon: override_time.svg`) |
| `venstar_force_unocc` | Custom `boolean` (`sensor`, insights: `true` + titles) | `/query/info.forceunocc` | **Read-only** | Attached when `rootInfo.type === "commercial"` and `forceunocc` key is present (`icon: force_unocc.svg`) |
| `measure_humidity` | System `number` (`%`) | `/query/info.hum` -> onboard `"Thermostat"` -> `"Space Temp"` | Read-only | Attached when `hum` is finite in `[0, 100]` |
| `target_humidity.humidify` | System sub-cap `number` (`%`, `0..60`, step `1`) | `/query/info.hum_setpoint` | `POST /settings` | Attached **independently** when `hum_setpoint` key is present (T7900, T8900) |
| `target_humidity.dehumidify` | System sub-cap `number` (`%`, `25..99`, step `1`) | `/query/info.dehum_setpoint` | `POST /settings` | Attached **independently** when `dehum_setpoint` key is present (T7900, T8850, T8900) |
| `venstar_hum_active` | Custom `boolean` (`sensor`, insights: `true` + titles) | `/query/info.hum_active` | Read-only | Attached when `hum_active` key is present (`icon: hum_active.svg`) |
| `venstar_dehum_active` | Custom `boolean` (`sensor`, insights: `true` + titles) | `/query/info.dehum_active` | Read-only | Attached when `dehum_active` key is present (`icon: dehum_active.svg`) |
| `measure_co2` | System `number` (`ppm`) | Onboard `"Thermostat"` sensor `co2` | Read-only | Attached strictly when numeric `co2` in `[200, 10000]` |
| `venstar_iaq` | Custom `number` (`0..500`, `sensor`, insights: `true`) | Onboard `"Thermostat"` sensor `iaq` | Read-only | Attached strictly when numeric `iaq` in `[0, 500]` (`icon: iaq.svg`) |
| `alarm_generic.air_filter` | System sub-cap `boolean` | `/query/alerts` (case-insensitive `"air filter"`) | Read-only | Attached when entry exists in `/query/alerts` |
| `alarm_generic.uv_lamp` | System sub-cap `boolean` | `/query/alerts` (case-insensitive `"uv lamp"`) | Read-only | Attached when entry exists in `/query/alerts` |
| `alarm_generic.service` | System sub-cap `boolean` | `/query/alerts` (case-insensitive `"service"`) | Read-only | Attached when entry exists in `/query/alerts` |

*(Note: Verify `target_humidity` numeric scale (`0..100` vs `0..1`) against `homey-lib` during `homey app validate`; adapt scaling helper cleanly if Homey requires fractional `0..1`.)*

*   **Daily Equipment Runtime Insights (`Homey.ManagerInsights`):**
    *   Sanitized `shortId = deviceDataId.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 16)`.
    *   Log IDs: `venstar_${shortId}_daily_heat_min` and `venstar_${shortId}_daily_cool_min`.
    *   Lifecycle helper `getOrCreateLog(id, options)`: calls `this.homey.insights.getLog(id)` and creates via `createLog(id, { title: { en: ... }, type: 'number', units: 'min', decimals: 0 })` only if absent (`units` is a plain string per SDK v3). On `onDeleted()`, fetches and deletes each `InsightsLog` object inside `try/catch`.
    *   Polling & deduplication: `computeDailyRuntimes(runtimesPayload)` sorts entries by `ts` descending, checks recency (`Math.abs(nowSec - latest.ts) <= 36 * 3600`), sums `heat1 + heat2 + aux1 + aux2` and `cool1 + cool2`, and calls `log.createEntry(val)` only when `(ts, heatMinutes)` or `(ts, coolMinutes)` changes from the last recorded entry.

#### 4. Sensor Device Capabilities Catalog (`drivers/sensor`)

| Capability ID | Type | Source Field (`/query/sensors`) | Attachment Rule & Sanity Guard |
| :--- | :--- | :--- | :--- |
| `measure_temperature` | System `number` (°C) | `temp` (converted via parent `tempunits`) | Attached when `temp` is finite and converted value is in `[-40, 85]` °C |
| `measure_humidity` | System `number` (`%`) | `hum` | Attached when `hum` is finite in `[0, 100]` |
| `measure_battery` | System `number` (`%`) | `battery` | Attached strictly when `battery` is finite in `[0, 100]` (wireless `ACC-TSENWIFI` only) |
| `alarm_battery` | System `boolean` | `battery <= 20` | Attached alongside `measure_battery` |
| `measure_co2` | System `number` (`ppm`) | `co2` | Attached strictly when numeric `co2` in `[200, 10000]` |
| `venstar_iaq` | Custom `number` (`0..500`, insights: `true`) | `iaq` | Attached strictly when numeric `iaq` in `[0, 500]` |

*   **Virtual/Onboard Exclusion (Applies to `sensor` Driver Only):** `extractExternalSensors` excludes entries whose `type` (lowercased) is `"thermostat"` OR whose normalized `name` is in `["space temp", "thermostat", "local"]` so Homey Zones never double-count the thermostat's room temperature. (`ThermostatDevice` still reads onboard `hum`/`co2`/`iaq` from the `"Thermostat"` entry directly.)

### Dual-Setpoint, Unit Conversion & Deadband Math Engine (`lib/temperature-math.js`)

All conversions operate deterministically with zero dependency on `homey` (throwing typed errors with `i18nKey` + `i18nArgs`):

1.  **Read Conversion (Venstar -> Homey °C):**
    *   `tempunits === 0` (°F): measured temperatures round to `0.1°C`; setpoints round to `0.5°C` while caching exact raw integer `heattemp`/`cooltemp` on the coordinator.
    *   `tempunits === 1` (°C): pass through rounded to `0.1°C` (measured) or `0.5°C` (setpoints).
2.  **Write Conversion (Homey °C -> Venstar Native Units) with Anti-Snap-Back:**
    *   `tempunits === 1` (°C): `Math.round(targetC * 2) / 2`.
    *   `tempunits === 0` (°F): `rawF = Math.round(targetC * 9 / 5 + 32)`. Compare `targetC` against `prevC` (derived from `prevRawF`): if `targetC > prevC && rawF === prevRawF` increment to `prevRawF + 1`; if `targetC < prevC && rawF === prevRawF` decrement to `prevRawF - 1`. Every `±0.5°C` Homey tap moves a °F Venstar thermostat by at least `±1°F`.
3.  **Hardware Limit Defaults & Guardrails:**
    *   When older firmware omits limits or `setpointdelta`, fall back to safe defaults: °F `{ heatMin: 35, heatMax: 99, coolMin: 35, coolMax: 99, delta: 2 }`; °C `{ heatMin: 2, heatMax: 37, coolMin: 2, coolMax: 37, delta: 1 }`. Guard `delta = Math.min(delta, Math.max(0, coolMax - heatMin))`.
4.  **Primary `target_temperature` Dial Semantics & `applyAutoTargetShift`:**
    *   `mode === 'heat'`: mirrors and writes `heattemp`.
    *   `mode === 'cool'`: mirrors and writes `cooltemp`.
    *   `mode === 'auto'`:
        *   Display value: `roundHalf((heatC + coolC) / 2)`.
        *   Write handling (`applyAutoTargetShift`): Compute native delta (`tempunits === 0`: `Math.round((newTargetC - prevTargetC) * 9 / 5)` with minimum `±1°F` when `newTargetC !== prevTargetC`; `tempunits === 1`: `Math.round((newTargetC - prevTargetC) * 2) / 2`). Pre-clamp `deltaNative` to `[Math.max(heatMin - rawHeat, coolMin - rawCool), Math.min(heatMax - rawHeat, coolMax - rawCool)]` so both endpoints shift identically, preserving the user's exact Heat–Cool spread cleanly up to either hardware rail without collapsing `cool - heat < delta`.
    *   `mode === 'off'`: displays last active setpoint (`heattemp` if available, else `cooltemp`); direct writes to `target_temperature` while `off` throw `VenstarApiError` (`i18nKey: 'errors.off_mode_target'`), while direct writes to `target_temperature.heat` or `target_temperature.cool` succeed cleanly.
5.  **Deadband & Hardware Bounds Enforcement (`enforceDeadbandAndClamp`):**
    *   Supports `editedField: 'heat' | 'cool' | 'both' | 'mode'`:
        *   Clamp `nextHeat` into `[heatMin, heatMax]` and `nextCool` into `[coolMin, coolMax]`.
        *   `'heat'`: if `nextCool - nextHeat < delta`, push `nextCool = Math.min(coolMax, nextHeat + delta)` and if still `< delta`, pull `nextHeat = nextCool - delta`.
        *   `'cool'`: if `nextCool - nextHeat < delta`, pull `nextHeat = Math.max(heatMin, nextCool - delta)` and if still `< delta`, push `nextCool = nextHeat + delta`.
        *   `'mode'` (switching into `auto` from `heat`/`cool` where `cool - heat` may be `< delta`): symmetrically expand `[nextHeat, nextCool]` outward within `[heatMin, heatMax]` and `[coolMin, coolMax]` until `nextCool - nextHeat >= delta` (pushing `nextCool` up first, then pulling `nextHeat` down if `coolMax` is hit).
        *   `'both'` (atomic dual-setpoint Flow action or simultaneous `.heat` + `.cool` edit): if `nextCool - nextHeat < delta`, throw `VenstarApiError` (`i18nKey: 'errors.deadband_violation'`, `i18nArgs: { delta, unit }`).
6.  **Multi-Capability Batch Precedence (Inside `registerMultipleCapabilityListener`):**
    *   (a) Resolve `nextMode = values.thermostat_mode ?? currentMode` and `nextFan = values.venstar_fan_mode ?? currentFan` first.
    *   (b) If `target_temperature.heat` and/or `target_temperature.cool` are in `values`, convert them directly (taking precedence over `target_temperature`) with `editedField: 'both' | 'heat' | 'cool'`.
    *   (c) Else if `target_temperature` is in `values`, evaluate it against `nextMode` (never stale `currentMode`).
    *   (d) Else (mode/fan change only), run `enforceDeadbandAndClamp` with `editedField: 'mode'` when `nextMode === 'auto'`.
7.  **UI Bounds Sync (`setCapabilityOptions`):**
    *   Diff-check before calling `setCapabilityOptions`. Map hardware bounds cleanly: `target_temperature.heat` -> `[heatMinC, heatMaxC]`, `target_temperature.cool` -> `[coolMinC, coolMaxC]`, `target_temperature` -> active-mode bounds (`[heatMinC, heatMaxC]` in `heat`, `[coolMinC, coolMaxC]` in `cool`, union `[Math.min(heatMinC, coolMinC), Math.max(heatMaxC, coolMaxC)]` in `auto`/`off`), clamped to `[4, 40]` °C (supporting Commercial 99°F / 37.2°C cooling limits) with `step: 0.5`.

### Venstar Local API Client, TLS, Auth & 2-Lane Priority Queue (`lib/venstar-client.js`, `lib/digest-auth.js`, `lib/venstar-coordinator.js`)

1.  **Stateless Zero-Dependency Transport (`lib/venstar-client.js`):**
    *   Owns a dedicated `http.Agent({ keepAlive: false })` or `https.Agent({ keepAlive: false, rejectUnauthorized: false, ...legacyOptions })` destroyed cleanly in `destroy()`.
    *   Sets `Connection: close`, `Accept: application/json`, `timeout: 8000` ms (`req.destroy()` on timeout), and serializes POST bodies with `URLSearchParams` + explicit `Content-Length`.
2.  **OpenSSL 3 / Node.js 22 Legacy TLS Compatibility:**
    *   Default HTTPS agent: `{ keepAlive: false, rejectUnauthorized: false }`.
    *   Opt-in legacy HTTPS agent (`legacyTls: true`, enabled during Pairing/Repair confirmation—never silently downgraded at runtime): `{ keepAlive: false, rejectUnauthorized: false, minVersion: 'TLSv1', ciphers: 'ALL:@SECLEVEL=0', secureOptions: crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT }`.
    *   TLS error classifier recognizes OpenSSL 3 legacy handshake errors (`EPROTO`, `ERR_SSL_UNSUPPORTED_PROTOCOL`, `ERR_SSL_NO_PROTOCOLS_AVAILABLE`, `ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION`, `ERR_SSL_DH_KEY_TOO_SMALL`, `ERR_SSL_EE_KEY_TOO_SMALL`, `ERR_SSL_CIPHER_OR_HASH_UNAVAILABLE`, `ERR_SSL_INVALID_SIGNATURE_ALGORITHM`, `UNSAFE_LEGACY_RENEGOTIATION_DISABLED`) while explicitly **excluding** `ERR_SSL_WRONG_VERSION_NUMBER` (protocol mismatch against a plain HTTP port — fails fast).
3.  **HTTP Basic & Digest Authentication (`lib/digest-auth.js`):**
    *   Parses `WWW-Authenticate` for `Basic` or `Digest` (`realm`, `nonce`, `qop`, `opaque`, `algorithm` case-insensitive `MD5`/`MD5-sess`/`SHA-256`, `stale`).
    *   Splits comma-delimited `qop` lists (e.g., `"auth,auth-int"`) to select `"auth"`, formats 8-char lowercase zero-padded hex `nc` (`00000001`), computes `MD5-sess` `HA1 = H(H(u:r:p):nonce:cnonce)`, and supports legacy RFC 2069 no-`qop`.
    *   Caches active Digest challenge for 1-RTT subsequent calls; retries **at most once** on any `401` when a cached nonce was sent (covering both `stale=true` and thermostat reboots that omit `stale=true`). Never logs `Authorization`, `password`, or `pin`.
4.  **API Semantic Error Handling & Coordinator Pre-Validation:**
    *   `VenstarClient` inspects `body.error === true` and throws `VenstarPinError` (when `reason` matches `/pin|lock/i`) or `VenstarApiError(reason)`—never triggering offline backoff.
    *   `VenstarCoordinator.writeControl()` (stateful layer, not stateless client) pre-validates `availablemodes` and Residential `away === 1` (blocking setpoint edits while `away === 1` with `i18nKey: 'errors.away_lockout'`; letting mode/fan writes pass through and surfacing any firmware rejection as `VenstarApiError`).
5.  **2-Lane Priority Single-Flight Queue & Write Barrier (`lib/venstar-coordinator.js`):**
    *   Strictly 1 active HTTP socket at a time, drained from a **high-priority lane** (user writes, Repair re-probes, manual `refreshNow`) ahead of a **low-priority lane** (scheduled fast/slow polls), ensuring `< 1.5s` LAN command latency even when a slow-tier poll is queued.
    *   Chained `setTimeout` scheduling (never `setInterval`) with `0–5000ms` randomized startup jitter. Fast tier (`GET /query/info` + `GET /query/sensors`) defaults to `30s` (`15s–300s`); slow tier (`GET /query/alerts` + `GET /query/runtimes`) runs every `600s` + startup + manual refresh.
    *   `404`/`501`/empty body on optional `/query/alerts` or `/query/runtimes` is treated as unsupported feature—never incrementing `consecutiveFailures`.
    *   Transient network errors increment `consecutiveFailures`; at `>= 3`, mark thermostat and subscribed child sensors unavailable and apply exponential backoff (`30s -> 60s -> 120s -> 300s` cap). Any user write, `refreshNow`, Repair save, or SSDP address update cancels the backoff timer immediately for instant recovery.
    *   **Write-Epoch & `temp_units` Barrier:** Every write increments `writeEpoch` (discarding any stale in-flight poll started earlier) and runs an immediate confirmation `GET /query/info` inside the same high-priority operation. A `temp_units` change via Device Settings runs `POST /settings (tempunits)` + `GET /query/info` + `GET /query/sensors` atomically before releasing the queue so cached sensor snapshots never convert old-unit values under new `tempunits`.
    *   **`_stopped` Guard:** `stop()` and `markOrphanedAndDestroy()` set `_stopped = true`, clear `_fastTimer`/`_slowTimer`, destroy `VenstarClient`, and drop/short-circuit any pending queued tasks without unhandled promise rejections.

### Discovery, Pairing & Repair Architecture

1.  **Dual SSDP Discovery Strategies & Rename-Proof DHCP Recovery:**
    *   Primary strategy `.homeycompose/discovery/venstar-ecp.json` (`ST: colortouch:ecp`) bound via `"discovery": "venstar-ecp"` in `drivers/thermostat/driver.compose.json`.
    *   Secondary strategy `.homeycompose/discovery/venstar-thermostat-ecp.json` (`ST: venstar:thermostat:ecp`) explicitly subscribed in `ThermostatDriver.onInit()` via `this.homey.discovery.getStrategy('venstar-thermostat-ecp')` (`'result'` + per-result `'addressChanged'`) forwarding matches to `device.handleDiscoveryUpdate(discoveryResult)`.
    *   `lib/ssdp-parser.js` generalizes `parseUsn` to `/^(?:colortouch|venstar:thermostat):ecp:([0-9a-f]{2}(?::?[0-9a-f]{2}){5})(?::name:([^:]+))?(?::type:([^:]+))?/i` (stripping colons to 12 lowercase hex chars) and parses `Location` via `new URL(location)`.
    *   `ThermostatDevice` implements **both** `onDiscoveryAvailable(discoveryResult)` AND `onDiscoveryAddressChanged(discoveryResult)` (both delegating to `handleDiscoveryUpdate(discoveryResult)`) so renaming the thermostat (changing `USN`) AND receiving a new DHCP IP recovers cleanly.
    *   Opportunistic MAC binding for manual-IP devices: `onDiscoveryResult` matches `discoveryResult.address === store.host` ONLY when the parsed USN `name` matches `info.name` (case-insensitively), preventing cross-thermostat MAC hijack on reassigned IPs.
2.  **Thermostat Pairing Flow (`drivers/thermostat/pair/`):**
    *   `driver.compose.json` declares `"pair": [{ "id": "discover" }, { "id": "manual_ip" }, { "id": "credentials" }]`.
    *   `discover.html`: Lists SSDP-discovered thermostats (merged across both strategies, deduplicated against already-paired thermostats by `data.id`, `store.mac`, and `store.host`), displays prerequisite hint (*"Enable Menu > Wi-Fi > Local API Option > ON"*), and offers **"Connect manually by IP address"**.
    *   `manual_ip.html`: Host/IP, optional Port, Protocol (`Auto-detect` / `HTTP` / `HTTPS`), and explicit `Legacy TLS Compatibility` checkbox (offered when auto-probe hits a legacy OpenSSL 3 handshake error).
    *   `credentials.html`: Shown when probe returns `401` (Username + Password) OR when the user clicks *"Thermostat has a Screenlock PIN"* / `screenlock === 1` is reported. Validates credentials and optional PIN live (`verify_credentials`).
    *   Completion: `create_device_descriptor` returns the fully probed Homey device descriptor (with initial `capabilities`, `capabilitiesOptions`, `data`, `store`, `settings`), and the frontend calls `Homey.createDevice(descriptor)` + `Homey.done()`.
3.  **Thermostat Repair Flow (`drivers/thermostat/repair/repair.html`):**
    *   `driver.compose.json` declares `"repair": [{ "id": "repair" }]`.
    *   `repair.html` calls `get_current_config` (receiving `host`, `port`, `protocol`, `legacyTls`, `username`, `hasPassword`, `hasPin`—never raw secrets) and submits edits (including explicit *"Clear saved password"* and *"Clear saved PIN"* checkboxes) to `probe_and_save`, which validates live, persists to `store`, syncs read-only `settings.host_info`, cancels backoff, and reconfigures the live `VenstarCoordinator`.
4.  **Sensor Pairing Flow (`drivers/sensor/driver.compose.json`):**
    *   Uses built-in `"pair": [{ "id": "list_devices", "template": "list_devices", "navigation": { "next": "add_devices" } }, { "id": "add_devices", "template": "add_devices" }]` (no custom HTML files needed).

### Complete Capability-Filtered Flow Card Catalog

Homey SDK v3 automatically provides Flow cards for built-in system capabilities (`measure_temperature`, `target_temperature*`, `thermostat_mode` trigger/condition/action, `measure_humidity`, `measure_co2`, `measure_battery`, `alarm_battery`, `alarm_generic.*`). Custom Flow cards complement those built-ins without duplicating `thermostat_mode` conditions or generic Logic numeric thresholds, using valid comma-separated `capabilities=` AND filters and pipe `|` OR driver filters. All device triggers are invoked via `this.homey.flow.getDeviceTriggerCard(id).trigger(device, tokens, state)`.

#### Triggers ("When") — 16 Custom Cards

| Flow Card ID | Filter | Tokens | Description |
| :--- | :--- | :--- | :--- |
| `heat_setpoint_changed` | `driver_id=thermostat&capabilities=target_temperature.heat` | `temperature` (number) | Fires when the Heat setpoint changes |
| `cool_setpoint_changed` | `driver_id=thermostat&capabilities=target_temperature.cool` | `temperature` (number) | Fires when the Cool setpoint changes |
| `hvac_state_changed` | `driver_id=thermostat` | `state` (string) | Fires when HVAC operating state changes (`idle`, `heating`, `cooling`, `lockout`, `error`) |
| `active_stage_changed` | `driver_id=thermostat&capabilities=venstar_active_stage` | `stage` (number) | Fires when active heating/cooling stage changes (`0`..`4`) |
| `fan_mode_changed` | `driver_id=thermostat` | `mode` (string: `auto`/`on`) | Fires when fan mode changes |
| `fan_state_changed` | `driver_id=thermostat` | `running` (boolean) | Fires when blower fan starts or stops running |
| `schedule_enabled_changed` | `driver_id=thermostat` | `enabled` (boolean) | Fires when schedule is enabled or placed on hold |
| `schedule_part_changed` | `driver_id=thermostat` | `period` (string) | Fires when active schedule period changes |
| `away_mode_changed` | `driver_id=thermostat&capabilities=venstar_away` | `away` (boolean) | Fires when Residential Away mode changes |
| `holiday_mode_changed` | `driver_id=thermostat&capabilities=venstar_holiday` | `holiday` (boolean) | Fires when Commercial Holiday state changes |
| `override_state_changed` | `driver_id=thermostat&capabilities=venstar_override` | `override` (boolean), `minutes_remaining` (number) | Fires when Commercial temporary override starts or ends |
| `force_unocc_changed` | `driver_id=thermostat&capabilities=venstar_force_unocc` | `unoccupied` (boolean) | Fires when Commercial Force Unoccupied state changes |
| `hum_active_changed` | `driver_id=thermostat&capabilities=venstar_hum_active` | `active` (boolean) | Fires when Humidifier output turns on or off |
| `dehum_active_changed` | `driver_id=thermostat&capabilities=venstar_dehum_active` | `active` (boolean) | Fires when Dehumidifier output turns on or off |
| `maintenance_alert_changed` | `driver_id=thermostat` | `alert_name` (string), `active` (boolean) | Fires when any maintenance alert (`Air Filter`, `UV Lamp`, `Service`, or firmware-defined alert) triggers or clears |
| `iaq_changed` | `driver_id=thermostat\|sensor&capabilities=venstar_iaq` | `iaq` (number) | Fires when unitless IAQ index changes on a Thermostat or Sensor device |

#### Conditions ("And") — 13 Custom Cards

| Flow Card ID | Filter | Arguments | Description |
| :--- | :--- | :--- | :--- |
| `hvac_state_is` | `driver_id=thermostat` | `state` dropdown (`idle`/`heating`/`cooling`/`lockout`/`error`) | Checks current HVAC operating state |
| `active_stage_is` | `driver_id=thermostat&capabilities=venstar_active_stage` | `stage` number (`0..4`) | Checks active HVAC stage |
| `fan_mode_is` | `driver_id=thermostat` | `mode` dropdown (`auto`/`on`) | Checks fan mode setting |
| `fan_is_running` | `driver_id=thermostat` | — | Checks whether blower fan is actively running |
| `schedule_is_enabled` | `driver_id=thermostat` | — | Checks whether program schedule is active (vs. Hold) |
| `schedule_part_is` | `driver_id=thermostat` | `period` dropdown (`period_0` *Morning / Occupied 1* .. `period_3` *Night / Unoccupied*, `inactive` *Inactive*) | Checks current schedule period |
| `away_mode_is_active` | `driver_id=thermostat&capabilities=venstar_away` | — | Checks whether Residential Away mode is active |
| `holiday_mode_is_active` | `driver_id=thermostat&capabilities=venstar_holiday` | — | Checks whether Commercial Holiday mode is active |
| `override_is_active` | `driver_id=thermostat&capabilities=venstar_override` | — | Checks whether Commercial Override is active |
| `force_unocc_is_active` | `driver_id=thermostat&capabilities=venstar_force_unocc` | — | Checks whether Commercial Force Unoccupied is active |
| `hum_is_active` | `driver_id=thermostat&capabilities=venstar_hum_active` | — | Checks whether Humidifier output is active |
| `dehum_is_active` | `driver_id=thermostat&capabilities=venstar_dehum_active` | — | Checks whether Dehumidifier output is active |
| `maintenance_alert_is_active` | `driver_id=thermostat` | `alert` dropdown (`any`/`air_filter`/`uv_lamp`/`service`) | Checks whether any (`alerts.some(a => a.active)`) or a specific alert is active |

#### Actions ("Then") — 8 Custom Cards

| Flow Card ID | Filter | Arguments | Wire Mapping / Endpoint |
| :--- | :--- | :--- | :--- |
| `set_heat_cool_setpoints` | `driver_id=thermostat&capabilities=target_temperature.heat,target_temperature.cool` | `heat_temp` (number °C), `cool_temp` (number °C), `switch_to_auto` (`checkbox`, default `false`) | `POST /control` (atomic dual-setpoint write; rejects `switch_to_auto: true` if `availablemodes === 1`) |
| `set_fan_mode` | `driver_id=thermostat` | `mode` dropdown (`auto`/`on`) | `POST /control` (`fan: mode === 'on' ? 1 : 0`) |
| `set_schedule_enabled` | `driver_id=thermostat` | `enabled` dropdown (`on`/`off`) | `POST /settings` (`schedule: enabled === 'on' ? 1 : 0`) |
| `set_away_mode` | `driver_id=thermostat&capabilities=venstar_away` | `away` dropdown (`home`/`away`) | `POST /settings` (`away: away === 'away' ? 1 : 0`) |
| `set_hum_setpoint` | `driver_id=thermostat&capabilities=target_humidity.humidify` | `humidity` (`number`, `0..60`, step `1`) | `POST /settings` (`hum_setpoint`, ergonomic range-bound action) |
| `set_dehum_setpoint` | `driver_id=thermostat&capabilities=target_humidity.dehumidify` | `humidity` (`number`, `25..99`, step `1`) | `POST /settings` (`dehum_setpoint`, ergonomic range-bound action) |
| `refresh_thermostat` | `driver_id=thermostat` | — | Triggers immediate high-priority fast + slow poll |
| `refresh_sensor` | `driver_id=sensor` | — | Triggers immediate high-priority fast poll on parent thermostat |

*(Note: Setting `target_temperature`, `target_temperature.heat`, `target_temperature.cool`, and `thermostat_mode`—plus checking `thermostat_mode` condition—are handled natively by Homey's built-in system capability Flow cards. `set_hum_setpoint` and `set_dehum_setpoint` are intentionally included for unambiguous Humidify `0..60%` vs. Dehumidify `25..99%` Flow ergonomics.)*

## Alternatives Considered

### Alternative A: Exposing External/Wireless Sensors as Sub-Capabilities on the Thermostat Device

*   **Trade-off:** Simpler pairing (one device only), but prevents assigning Outdoor, Bedroom, Attic, or Duct sensors to their actual Homey Zones, breaks Homey Zone climate averages, and bloats one thermostat tile with up to 20+ sensor sub-capabilities. Rejected in favor of the dedicated `sensor` driver backed by the shared `App`-owned poller.

### Alternative B: Independent HTTP Polling per `SensorDevice`

*   **Trade-off:** Decouples sensor devices from the parent coordinator, but multiplies concurrent TCP sockets against Venstar's embedded Wi-Fi module (which stalls easily under concurrency). Rejected in favor of single-flight shared polling in `VenstarCoordinatorRegistry`.

### Alternative C: Exposing All 8 `/query/runtimes` Stage Fields as Thermostat Capabilities

*   **Trade-off:** Surfaces per-stage counters directly in the Sensors tab, but clutters residential thermostats with 5–6 permanently zero capabilities and generates sawtooth midnight-reset charts. Rejected in favor of 2 clean aggregated daily Heating/Cooling `Homey.ManagerInsights` logs.

### Alternative D: Duplicating Connection & Credentials in Both `settings` and `store`

*   **Trade-off:** Lets users edit IP/password inside Advanced Settings, but creates two sources of truth, breaks when `setSettings()` is called inside `onSettings()`, and prevents cleanly clearing previously saved passwords/PINs. Rejected in favor of storing connection & auth state exclusively in `store` managed via Homey's native **Repair** flow (`drivers/thermostat/repair/repair.html`).

### Alternative E: Third-Party HTTP/Digest Libraries (`axios`, `digest-fetch`) or Global TLS Disable

*   **Trade-off:** Third-party packages add supply-chain weight and often lack fine-grained OpenSSL 3 legacy TLS options; setting `NODE_TLS_REJECT_UNAUTHORIZED=0` globally violates App Store security best practices. Zero-dependency `node:http`/`node:https`/`node:crypto` with per-client `Agent` isolation is smaller, safer, and easier for Athom to audit.

### Alternative F: Treating Commercial `holiday` / `override` / `forceunocc` as Writable Controls

*   **Trade-off:** Would offer extra Commercial action cards if supported, but Venstar's official Local API treats these fields as read-only telemetry on `/query/info`, causing `{"error": true}` failures in production. Kept strictly read-only.

## Risks & Mitigations

| Risk | Severity | Likelihood | Mitigation |
| :--- | :--- | :--- | :--- |
| Venstar embedded Wi-Fi TCP lockup under concurrent/keep-alive requests | High | High | Strict 2-lane priority single-flight queue per thermostat, `keepAlive: false` (`Connection: close`), `8s` timeout, chained `setTimeout`, randomized startup jitter (`0–5s`). |
| OpenSSL 3 on Node.js 22 rejecting older ColorTouch HTTPS firmware | High | Medium | Pairing/Repair opt-in device-scoped legacy TLS agent (`TLSv1`, `ALL:@SECLEVEL=0`, `SSL_OP_LEGACY_SERVER_CONNECT`), explicitly excluding `ERR_SSL_WRONG_VERSION_NUMBER` protocol mismatches. |
| Thermostat rename + DHCP lease change breaking IP recovery | Medium | High | Dual SSDP strategy coverage (`venstar-ecp` + `venstar-thermostat-ecp`), broad regex MAC extraction from `USN`, and both `onDiscoveryAvailable` + `onDiscoveryAddressChanged` wired to `handleDiscoveryUpdate`. |
| Dual-setpoint °F snap-back, mode-switch-to-Auto, or deadband rejection | High | High | Native-unit delta shifting (`±1°F` anti-snap-back), rail-safe pre-clamping, `editedField: 'mode'` deadband expansion, `registerMultipleCapabilityListener` batch precedence, write-epoch suppression. |
| Boot-time init-order race, app restart false-orphaning, or deleted parent thermostat | Medium | High | `VenstarCoordinatorRegistry` created synchronously in `App.onInit()` with late-binding pub/sub; `unregisterThermostat(id, { orphan })` orphans child sensors on `onDeleted()` only (not `onUninit()`); `60s` startup orphan check on `SensorDevice`. |
| Offline wireless sensor sentinel readings or single-poll flapping | Medium | Medium | Shared sanity bounds (`[-40, 85]` °C, `[0, 100]` % RH, `[200, 10000]` ppm CO₂, `[0, 500]` IAQ) and 3-poll debounce for individual sensor dropout while keeping parent-offline & `onOrphan` immediate. |
| Credential or Screenlock PIN leakage in Homey diagnostic logs | High | Low | Secret redaction helper in `lib/digest-auth.js` (`Authorization`, `password`, `pin` never logged); secrets stored exclusively in `store` and never returned to Repair UI. |
| Older Explorer firmware omitting `/query/alerts`, `/query/runtimes`, or hardware limits | Medium | Medium | Treat `404`/`501`/empty body on slow-tier optional endpoints as unsupported (never incrementing `consecutiveFailures`); supply safe default limits in `temperature-math.js`. |

## Non-Functional Requirements

*   **Performance & Network Budget:** Fast-tier polling (`2` sequential GETs) defaults to `30s` (`<= 0.07 req/s` per thermostat, configurable `15s–300s`). Slow-tier polling (`2` sequential GETs) runs every `600s`. User writes enter the high-priority queue lane and complete in `< 1.5s` over LAN.
*   **Memory & Lifecycle Hygiene:** Zero external runtime npm packages; `< 20 MB` RSS across 5 paired thermostats + 20 remote sensors. Every `Device.onDeleted()` / `Device.onUninit()` clears all timers, unsubscribes pub/sub listeners, sets `_stopped = true`, destroys `http.Agent`/`https.Agent` instances, and deletes Insights logs on `onDeleted()`.
*   **Compatibility:** Homey Apps SDK v3, `platforms: ["local"]`, `compatibility: ">=12.3.0"` (Homey Pro 2026, Homey Pro mini, and Homey Pro Early 2023 on Node.js 22; pure CommonJS compatible with Node.js `>=18.19.0` for local testing).
*   **Security & Privacy:** Strictly local LAN; zero telemetry or outbound internet calls; scoped per-client TLS without global TLS overrides; password & PIN redaction in all logs and error strings.
*   **App Store Compliance:** Passes `homey app validate --level publish`, includes mandatory `README.txt` (with clear community/unofficial disclosure), zero unnecessary permissions in `app.json`, `images` and `support` metadata, `locales/en.json`, monochrome SVG icons, and compliant store PNGs.

## Additional Resources

*   [Homey Apps SDK v3 Documentation](https://apps.developer.homey.app/)
*   [Homey App Store Guidelines](https://apps.developer.homey.app/app-store/guidelines)
*   [Homey Compose Reference](https://apps.developer.homey.app/the-basics/app/manifest#homey-compose)
*   [Venstar Local API Reference](https://developer.venstar.com/) (ColorTouch T7850 / T7900 / T8850 / T8900 & Explorer Local API)

## Future Improvements

*   Additional localizations (`nl`, `de`, `fr`) via `locales/*.json` for European Homey users.
*   Optional opt-in per-stage runtime Insights logs (`heat2`, `aux1`, `fc` [Free Cooling], `ov` [Override]) for commercial HVAC energy auditing on T8850/T8900 sites.
*   Custom Homey Dashboard widget showing live multi-room remote sensor overview alongside dual-setpoint deadband visualization.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Directory & File Layout (`Venstar/`)

```text
Venstar/
├── package.json
├── README.txt
├── app.js
├── .homeyignore
├── .homeycompose/
│   ├── app.json
│   ├── capabilities/
│   │   ├── venstar_fan_mode.json
│   │   ├── venstar_fan_state.json
│   │   ├── venstar_hvac_state.json
│   │   ├── venstar_active_stage.json
│   │   ├── venstar_schedule_enabled.json
│   │   ├── venstar_schedule_part.json
│   │   ├── venstar_away.json
│   │   ├── venstar_holiday.json
│   │   ├── venstar_override.json
│   │   ├── venstar_override_time.json
│   │   ├── venstar_force_unocc.json
│   │   ├── venstar_hum_active.json
│   │   ├── venstar_dehum_active.json
│   │   └── venstar_iaq.json
│   ├── discovery/
│   │   ├── venstar-ecp.json
│   │   └── venstar-thermostat-ecp.json
│   └── flow/
│       ├── triggers/     (16 files)
│       ├── conditions/   (13 files)
│       └── actions/      (8 files)
├── assets/
│   ├── icon.svg
│   ├── icons/
│   │   ├── fan_mode.svg, fan_state.svg, hvac_state.svg, active_stage.svg
│   │   ├── schedule_enabled.svg, schedule_part.svg, away.svg, holiday.svg
│   │   ├── override.svg, override_time.svg, force_unocc.svg
│   │   └── hum_active.svg, dehum_active.svg, iaq.svg
│   └── images/
│       ├── small.png (250x175)
│       ├── large.png (500x350)
│       └── xlarge.png (1000x700)
├── locales/
│   └── en.json
├── lib/
│   ├── errors.js
│   ├── digest-auth.js
│   ├── ssdp-parser.js
│   ├── temperature-math.js
│   ├── capability-mapper.js
│   ├── venstar-client.js
│   ├── venstar-coordinator.js
│   └── coordinator-registry.js
├── drivers/
│   ├── thermostat/
│   │   ├── driver.compose.json
│   │   ├── driver.settings.compose.json
│   │   ├── driver.js
│   │   ├── device.js
│   │   ├── pair/
│   │   │   ├── discover.html
│   │   │   ├── manual_ip.html
│   │   │   └── credentials.html
│   │   ├── repair/
│   │   │   └── repair.html
│   │   └── assets/
│   │       ├── icon.svg
│   │       └── images/{small,large,xlarge}.png
│   └── sensor/
│       ├── driver.compose.json
│       ├── driver.settings.compose.json
│       ├── driver.js
│       ├── device.js
│       └── assets/
│           ├── icon.svg
│           └── images/{small,large,xlarge}.png
└── test/
    ├── helpers/
    │   └── mock-homey.js
    ├── fixtures/
    │   ├── test-cert.pem
    │   └── test-key.pem
    ├── mock-venstar-server.js
    ├── temperature-math.test.js
    ├── digest-auth.test.js
    ├── ssdp-parser.test.js
    ├── capability-mapper.test.js
    ├── venstar-client.test.js
    └── coordinator-and-drivers.test.js
```

### Target Files to Create/Modify

#### 1. `Venstar/package.json`, `Venstar/README.txt`, & `Venstar/.homeyignore`

*   **`package.json`:** Zero runtime `dependencies`; `scripts`: `"test": "node --test test/*.test.js"`, `"validate": "homey app validate --level publish"`, `"build": "homey app build"`.
*   **`README.txt`:** Mandatory Homey App Store summary detailing supported Venstar models (T7900, T8850, T8900, T7850, Explorer Local API), Local API setup prerequisite (`Menu > Wi-Fi > Local API Option > ON`), multi-zone sensor support, and explicit community/unofficial integration attribution.
*   **`.homeyignore`:** Excludes `test/`, `docs/`, `concepts_brief.md`, and `*.md` from the Homey App Store bundle while retaining `README.txt`.

#### 2. `Venstar/.homeycompose/app.json` & `Venstar/locales/en.json`

*   **`.homeycompose/app.json`:**
    *   `id`: `"com.ArkieNet.venstar"`, `version`: `"1.0.0"`, `compatibility`: `">=12.3.0"`, `sdk`: `3`, `platforms`: `["local"]`
    *   `name`: `{ "en": "Venstar" }`, `description`: `{ "en": "Local LAN control and multi-zone sensor monitoring for Venstar ColorTouch & Explorer Wi-Fi thermostats." }`
    *   `category`: `["climate"]`, `brandColor`: `"#005A9C"`, `permissions`: `[]`
    *   `images`: `{ "small": "/assets/images/small.png", "large": "/assets/images/large.png", "xlarge": "/assets/images/xlarge.png" }`
    *   `author`: `{ "name": "Wendell Brown" }`, `support`: `"https://community.homey.app/"` (updatable to dedicated GitHub/forum thread before store submission)
*   **`locales/en.json`:** Complete localized strings for pairing views, repair view, settings labels, unavailability reasons, and all `lib/errors.js` `i18nKey` messages.

#### 3. `Venstar/.homeycompose/capabilities/*.json` (14 Custom Capability Schemas)

*   Defines exact Homey SDK v3 schemas for all 14 custom capabilities listed in the Capabilities Catalog above:
    *   `enum` (`insights: false`): `venstar_fan_mode` (`setable: true`, `picker`), `venstar_hvac_state` (`setable: false`, `sensor`), `venstar_schedule_part` (`setable: false`, `sensor`).
    *   `boolean` (`insights: true`, each with localized `insightsTitleTrue` and `insightsTitleFalse`): `venstar_fan_state`, `venstar_schedule_enabled` (`setable: true`, `toggle`), `venstar_away` (`setable: true`, `toggle`), `venstar_holiday`, `venstar_override`, `venstar_force_unocc`, `venstar_hum_active`, `venstar_dehum_active`.
    *   `number` (`insights: true`, explicit `min`/`max`/`step`): `venstar_active_stage` (`0..4`, step `1`), `venstar_override_time` (`0..1440`, step `1`, units `min`), `venstar_iaq` (`0..500`, step `1`).
    *   Each references its matching monochrome icon in `/assets/icons/<name>.svg`.

#### 4. `Venstar/.homeycompose/discovery/venstar-ecp.json` & `venstar-thermostat-ecp.json`

*   `venstar-ecp.json`: `type: "ssdp"`, `ssdp.search: "colortouch:ecp"`, `id: "{{headers.usn}}"`, `conditions` matching `headers.usn` regex `^colortouch:ecp:`.
*   `venstar-thermostat-ecp.json`: `type: "ssdp"`, `ssdp.search: "venstar:thermostat:ecp"`, `id: "{{headers.usn}}"`, `conditions` matching `headers.st` string `"venstar:thermostat:ecp"`.
*   *(Exact `ssdp.search` structure verified with `homey app validate --level publish` during build.)*

#### 5. `Venstar/.homeycompose/flow/{triggers,conditions,actions}/*.json`

*   Defines all **16 custom triggers**, **13 custom conditions**, and **8 custom actions** from the Flow Card Catalog above, with valid comma-separated `capabilities=` AND filters (`set_heat_cool_setpoints`), pipe OR driver filter (`iaq_changed`), valid `"type": "checkbox"` for `switch_to_auto`, and localized `title`/`titleFormatted` metadata.

#### 6. Pure Domain Modules (`Venstar/lib/{errors,digest-auth,ssdp-parser,temperature-math,capability-mapper}.js`)

*   **`lib/errors.js`:** Typed error hierarchy (`VenstarNetworkError`, `VenstarTlsError`, `VenstarAuthError`, `VenstarPinError`, `VenstarApiError`) carrying optional `i18nKey` and `i18nArgs` so pure modules never depend on `homey`.
*   **`lib/digest-auth.js`:** Exports `parseWwwAuthenticate`, `buildAuthHeader` (Basic + Digest `MD5`/`MD5-sess`/`SHA-256`, comma-delimited `qop` parsing selecting `"auth"`, 8-hex zero-padded `nc`, RFC 2069 no-`qop`), and `redactSecrets`.
*   **`lib/ssdp-parser.js`:** Exports `parseUsn` (supporting both `colortouch:ecp:` and `venstar:thermostat:ecp:` prefixes with colon or bare 12-hex MACs), `parseLocation`, and `normalizeMac`.
*   **`lib/temperature-math.js`:** Exports `venstarToHomeyTemp`, `homeyToVenstarTemp` (`±1°F` anti-snap-back), `computeAutoDisplayTargetC`, `applyAutoTargetShift` (rail-safe pre-clamped symmetric shift), `enforceDeadbandAndClamp` (`'heat' | 'cool' | 'both' | 'mode'` with default limit fallbacks), and shared sanity validators (`isValidTemperatureC`, `isValidHumidity`, `isValidCo2`, `isValidIaq`, `isValidBattery`).
*   **`lib/capability-mapper.js`:** Exports `getAllowedModes`, `computeThermostatCapabilities({ rootInfo, info, sensors, alerts })` (returning `{ capabilities, capabilitiesOptions }` including all localized sub-capability titles and Residential/Commercial `schedulepart` titles), `mapInfoToCapabilityValues`, `extractExternalSensors` (virtual/onboard exclusion for `sensor` driver + collision-free `:id:`/`:slot:` IDs), and `computeDailyRuntimes` (sorted descending by `ts`, `<= 36h` recency check, aggregated daily heat/cool minutes).

#### 7. Transport & Coordinator Layer (`Venstar/lib/{venstar-client,venstar-coordinator,coordinator-registry}.js`)

*   **`lib/venstar-client.js`:** Stateless HTTP/HTTPS transport (`keepAlive: false`, `8s` timeout, `URLSearchParams` + `Content-Length`, Basic/Digest single-retry challenge handling, OpenSSL 3 legacy TLS error classification excluding `ERR_SSL_WRONG_VERSION_NUMBER`, and `body.error === true` -> `VenstarPinError`/`VenstarApiError` mapping). Exposes `getRoot`, `getInfo`, `getSensors`, `getAlerts`, `getRuntimes`, `postControl`, `postSettings`, `probeConnection`, `updateConfig`, and `destroy`.
*   **`lib/venstar-coordinator.js`:** Per-thermostat `EventEmitter` owning one `VenstarClient`, 2-lane priority single-flight queue, chained `setTimeout` fast/slow pollers with startup jitter, `writeEpoch`, `thermostatName`, exponential backoff (`30s..300s`, cancelled immediately on user writes/repairs/SSDP updates), `404`/`501` tolerance on optional `/query/alerts` & `/query/runtimes`, pre-validation (`availablemodes` + Residential `away === 1`), `temp_units` atomic barrier (`POST /settings` + `GET /query/info` + `GET /query/sensors`), and `_stopped` shutdown guard.
*   **`lib/coordinator-registry.js`:** App-owned registry providing `registerThermostat(parentId, config)`, `unregisterThermostat(parentId, { orphan = false })` (emitting `'orphan'` ONLY when `orphan === true`), `getCoordinator(parentId)`, `getAllCoordinators()`, `subscribe(parentId, handlers)` (late-binding pub/sub), and `destroyAll()`.

#### 8. `Venstar/app.js`

*   `VenstarApp extends Homey.App`: Synchronously initializes `this.registry = new VenstarCoordinatorRegistry(this.homey)` in `onInit()`, registers all 13 condition and 8 action run listeners, caches all 16 device trigger cards via `this.homey.flow.getDeviceTriggerCard(id)`, and tears down via `this.registry.destroyAll()` in `onUninit()`.

#### 9. `Venstar/drivers/thermostat/*`

*   **`driver.compose.json`:** `class: "thermostat"`, `discovery: "venstar-ecp"`, baseline `capabilities` + localized `capabilitiesOptions` for all 7 system sub-capabilities, `pair: [{ id: "discover" }, { id: "manual_ip" }, { id: "credentials" }]`, `repair: [{ id: "repair" }]`, and driver `images` (`75x75`, `500x500`, `1000x1000`).
*   **`driver.settings.compose.json`:** `poll_interval`, `temp_units` (`"0"` / `"1"`), and read-only diagnostic labels (`host_info`, `model_info`, `type_info`, `firmware_info`, `mac_info`).
*   **`driver.js` (`ThermostatDriver`):**
    *   `onInit()`: Subscribes to secondary `venstar-thermostat-ecp` strategy (`result` + `addressChanged`) forwarding matches to `device.handleDiscoveryUpdate(result)`.
    *   `onPair(session)`: Implements `list_discovered`, `probe_connection`, `verify_credentials` (including no-op `POST /settings` PIN verification), and `create_device_descriptor` (deduplicating against already-paired units by `data.id`, `store.mac`, `store.host`).
    *   `onRepair(session, device)`: Implements `get_current_config` and `probe_and_save` (supporting explicit credential/PIN clearing, live probe, `store` update, `settings.host_info` sync, and coordinator reconfiguration).
*   **`device.js` (`ThermostatDevice`):**
    *   Registers with `this.homey.app.registry`, initializes idempotent daily Heat/Cool `InsightsLog`s (`getOrCreateLog`), binds `registerMultipleCapabilityListener` filtered strictly to `CONTROL_CAPS.filter(c => this.hasCapability(c))` (enforcing batch precedence) and `hasCapability`-guarded individual `/settings` listeners (tracking bound listeners in a `Set` for dynamic `addCapability` reconciliation; additive-only except confirmed `availablemodes` `.heat`/`.cool` updates).
    *   Implements `onDiscoveryResult` (MAC match + safe name-verified manual-IP MAC binding), `onDiscoveryAvailable`, `onDiscoveryAddressChanged` -> `handleDiscoveryUpdate`, `onRenamed` (updating `coordinator.thermostatName`), `onSettings` (`poll_interval` and write-barrier `temp_units`), `onUninit` (`unregisterThermostat(id, { orphan: false })`), and `onDeleted` (`unregisterThermostat(id, { orphan: true })` + `safeDeleteLog`).

#### 10. `Venstar/drivers/sensor/*`

*   **`driver.compose.json` & `driver.settings.compose.json`:** `class: "sensor"`, baseline `capabilities: ["measure_temperature"]`, built-in `list_devices` + `add_devices` pairing templates, read-only settings labels (`parent_thermostat`, `sensor_type`, `sensor_key`), and driver `images`.
*   **`driver.js` (`SensorDriver`):** `onPairListDevices()` throws localized error when zero thermostats are paired, awaits `coordinator.refreshNow({ includeSlow: false })` if `coordinator.sensors === null`, and returns all unpaired external sensors labeled `"<Thermostat Name> — <Sensor Name>"` with pre-computed initial capabilities.
*   **`device.js` (`SensorDevice`):** Late-binds via `registry.subscribe(parentId, { onSensors, onAvailability, onOrphan })`, runs a `60s` startup orphan check timer (cleared on first event or teardown), debounces individual sensor missing/sentinel readings by 3 consecutive polls (immediate unavailability on parent offline or `onOrphan`), emits `iaq_changed` when `venstar_iaq` updates, implements `refresh()` for the `refresh_sensor` Flow action, and unsubscribes cleanly in `onUninit()`/`onDeleted()`.

#### 11. Assets (`Venstar/assets/*` & `drivers/*/assets/*`)

*   Clean original monochrome SVG icons (`icon.svg` for app, both drivers, and all 14 files in `assets/icons/`) plus exact-dimension store/driver PNGs (`250x175`, `500x350`, `1000x700` for app; `75x75`, `500x500`, `1000x1000` for drivers).

#### 12. Automated Test Suite (`Venstar/test/*`)

*   **`test/helpers/mock-homey.js`:** Lightweight zero-dependency Homey SDK v3 test harness (`Homey.App`, `Homey.Driver`, `Homey.Device`, `ManagerFlow`, `ManagerInsights`, `DiscoveryStrategy`, and Node `Module._resolveFilename` hook for `require('homey')`).
*   **`test/fixtures/test-{cert,key}.pem`:** Static test-only self-signed localhost TLS keypair for HTTPS integration tests.
*   **`test/mock-venstar-server.js`:** Deterministic HTTP + self-signed HTTPS mock server supporting three profiles:
    *   **T7900 (Residential):** °F, `hum_setpoint` + `dehum_setpoint`, `away` + Away lockout rejection, wireless `ACC-TSENWIFI` + wired `Outdoor` sensors, `Air Filter` alert, daily runtimes.
    *   **T8850 (Commercial):** °F, `dehum_setpoint` only (no `hum_setpoint`), `holiday`/`override`/`overridetime`/`forceunocc`, multi-duct `Supply 1`/`Supply 2`/`Return` sensors.
    *   **T8900 (Commercial):** °C, full `hum_setpoint` + `dehum_setpoint`, onboard CO₂/IAQ, Screenlock PIN enforcement, HTTP Basic & Digest auth (`qop="auth"` + RFC 2069 + `stale=true` rotation), deadband rejection.
*   **Test Files (`node --test test/*.test.js`):**
    *   `temperature-math.test.js`: °F/°C conversion, `±1°F` anti-snap-back, rail-safe Auto shift, `editedField: 'mode'` Auto expansion, deadband nudges & atomic rejection, default limit fallbacks, sanity guards.
    *   `digest-auth.test.js`: Basic auth, Digest `MD5`/`MD5-sess`/`SHA-256`, comma-delimited `qop`, `nc` zero-padding, RFC 2069 no-`qop`, secret redaction.
    *   `ssdp-parser.test.js`: `colortouch:ecp:` & `venstar:thermostat:ecp:` USNs (colon & bare MACs, URL-encoded renames), `Location` HTTP/HTTPS/custom-port parsing.
    *   `capability-mapper.test.js`: T7900 vs T8850 vs T8900 capabilities, `availablemodes` `0..3`, independent `hum_setpoint`/`dehum_setpoint`, Residential vs Commercial `schedulepart` titles, onboard exclusion, collision-free sensor slot IDs, `/query/runtimes` sorting & recency check.
    *   `venstar-client.test.js`: HTTP/HTTPS Basic, Digest, `stale=true`/reboot retry, Screenlock PIN, Away lockout (`VenstarApiError`), `keepAlive: false`, timeout, and OpenSSL 3 legacy TLS error classification (including `ERR_SSL_WRONG_VERSION_NUMBER` fast-fail).
    *   `coordinator-and-drivers.test.js`: 2-lane priority ordering, write-epoch suppression, `temp_units` full barrier (info + sensors), `404` slow-tier tolerance, late-binding `SensorDevice` boot before `ThermostatDevice`, 3-poll sensor dropout debounce, `onUninit` (no orphan) vs `onDeleted` (orphan), `onDiscoveryAvailable`/`onDiscoveryAddressChanged` rename recovery, `onPair`/`onRepair`/`onPairListDevices`, `ManagerInsights` idempotency/dedup/cleanup, and Flow trigger/condition/action execution.

### Verification Plan

1.  **Automated Test Suite:** Run `npm test` (`node --test test/*.test.js`) inside `Venstar/`; verify 100% pass rate across all unit and mock-server integration tests (T7900, T8850, T8900 profiles).
2.  **Homey Manifest & Publish-Level Validation:** Run `npx homey app build` and `npx homey app validate --level publish` inside `Venstar/` to verify SDK v3 schema compliance, Homey Compose compilation, `README.txt`, icon/image dimensions, Flow card filters, and zero validation errors.
3.  **Pre-Publish Hardware Smoke Checklist (Physical T7900 / T8850 / T8900):**
    *   Enable Local API on thermostat; verify SSDP auto-discovery, pairing capability accuracy, and rename + DHCP IP change recovery.
    *   Verify cross-VLAN manual IP pairing, HTTPS (including legacy TLS if prompted), HTTP Basic/Digest auth, Screenlock PIN verification, and Repair credential/PIN clearing.
    *   Verify Auto-mode `target_temperature` `±0.5°C` drag (no °F snap-back), `.heat`/`.cool` deadband nudge, `Away` lockout message, `temp_units` Settings toggle, and bi-directional wall-touchscreen sync within `30s`.
    *   Pair external/wireless sensors into distinct Homey Zones; verify zero Zone double-counting, battery/alert updates, Insights daily runtime charts, and 24-hour stability without Wi-Fi lockup.
