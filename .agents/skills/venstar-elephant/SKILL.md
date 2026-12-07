---
name: venstar-elephant
description: >-
  Loads project-specific Elephant context for the Venstar Local API Homey Pro
  app (com.ArkieNet.venstar): design specs, EGM directory README contracts,
  dev environment workflow (LXC / Homey CLI --remote), and hardware verification
  checklist. Use before EGM brainstorming, drafting, reviewing, drift checking,
  or modifying Venstar features.
---

# Venstar Elephant Context Loader

Use this skill to quickly load canonical architecture, contracts, and dev-environment context for the **Venstar Local API Homey Pro App** (`com.ArkieNet.venstar`).

## Canonical Specifications & History

1. **Design Sitemap:** `docs/designs/SITEMAP.md`
2. **Approved Specification:** `docs/designs/venstar-homey.md`
3. **Original Concept Brief:** `concepts_brief.md`
4. **Latest Drift Report (if present):** `docs/designs/*_DRIFT_REPORT.md`

## Bootstrapped EGM Code Contracts (Peanuts & Hay)

- **System Blueprint:** `README.md`
- **Core Library (`lib/`):** `lib/README.md`
  - Pure domain modules (zero `homey` dependency): `errors.js`, `digest-auth.js`, `ssdp-parser.js`, `temperature-math.js`, `capability-mapper.js`
  - Transport & shared poller: `venstar-client.js`, `venstar-coordinator.js`, `coordinator-registry.js`
- **Drivers Blueprint (`drivers/`):** `drivers/README.md`
  - Thermostat driver: `drivers/thermostat/README.md`
  - External/wireless sensor driver: `drivers/sensor/README.md`

## Core Architectural Invariants to Preserve

- **Local-only LAN:** Zero Skyport cloud calls, zero external runtime npm dependencies (`node:http`, `node:https`, `node:crypto` only).
- **Single-flight `keepAlive: false`:** At most one `VenstarCoordinator` and one active HTTP/HTTPS socket per physical thermostat (`Connection: close`, 2-lane priority queue). Child `SensorDevice` instances subscribe in-memory via `VenstarCoordinatorRegistry` and never open sockets.
- **Store as single source of truth for connection/secrets:** `protocol`, `host`, `port`, `legacyTls`, `username`, `password`, and `pin` live exclusively in Thermostat device `store` (never duplicated in editable `settings`, never returned raw to Repair UI, always redacted in logs).
- **Homey Compose:** Author manifest, capability, discovery, and Flow changes in `.homeycompose/` and `drivers/*/driver*.compose.json`, then rebuild `app.json` via `npm run build`.

## Dev Environment & Verification Commands

This dev environment runs in an **Ubuntu LXC container (no Docker)** connected over LAN to a **Homey Pro** (`local`, API v3).

- **Unit & mock-server integration tests:** `npm test` (`node --test test/*.test.js`)
- **Build Homey Compose manifests:** `npm run build` (`homey app build`)
- **Publish-level validation:** `npm run validate` (`homey app validate --level publish`)
- **Live deploy to Homey Pro (no Docker):** `homey app run --remote` (or `homey app install`)

## Remaining Live-Hardware Checklist (When Physical Thermostat Arrives)

Refer to the Verification Plan in `docs/designs/venstar-homey.md`:
1. Enable **Menu > Wi-Fi > Local API Option > ON** on the thermostat; verify SSDP auto-discovery, pairing capabilities, and rename + DHCP IP recovery.
2. Verify cross-VLAN manual IP pairing, HTTPS (and opt-in legacy TLS if prompted), Basic/Digest auth, Screenlock PIN live validation, and Repair credential/PIN clearing.
3. Verify Auto-mode `target_temperature` `±0.5°C` drag (no °F snap-back), `.heat`/`.cool` deadband nudge, Residential `Away` lockout message, `temp_units` Settings toggle, and bi-directional wall-touchscreen sync (`<= 30s`).
4. Pair external/wireless sensors into distinct Homey Zones; verify zero Zone double-counting, battery/alert updates, daily Heating/Cooling Insights, and 24-hour stability without Wi-Fi lockup.
