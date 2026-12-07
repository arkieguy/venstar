# Venstar Core Library (`lib/`)

## Overview

`lib/` contains all Homey-independent domain logic, HTTP/HTTPS transport, authentication, SSDP parsing, temperature/deadband math, capability mapping, per-thermostat polling coordination, and the app-owned coordinator registry. Pure domain modules (`errors.js`, `digest-auth.js`, `ssdp-parser.js`, `temperature-math.js`, `capability-mapper.js`) have zero runtime dependency on `homey`, while the transport and orchestration modules (`venstar-client.js`, `venstar-coordinator.js`, `coordinator-registry.js`) isolate all local LAN sockets behind a single-flight, `keepAlive: false` priority queue.

## Interface

- `[errors.js:VenstarError]`, `[errors.js:VenstarNetworkError]`, `[errors.js:VenstarTlsError]`, `[errors.js:VenstarAuthError]`, `[errors.js:VenstarPinError]`, `[errors.js:VenstarApiError]` — Typed error hierarchy carrying `i18nKey`, `i18nArgs`, `code`, and optional `cause`.
- `[errors.js:localizeError]` — `localizeError(homey, err)` translates `VenstarError` instances via `homey.__()` at the Homey boundary.
- `[digest-auth.js:parseWwwAuthenticate]` — Parses HTTP `WWW-Authenticate` headers for `Digest` (`MD5`, `MD5-SESS`, `SHA-256`, `SHA-256-SESS`, `qop`, `stale`, `opaque`) and `Basic` challenges.
- `[digest-auth.js:buildAuthHeader]` — Builds RFC-compliant `Basic` and `Digest` (RFC 2069/2617/7616) `Authorization` headers.
- `[digest-auth.js:formatNc]` — Formats positive integers as 8-character zero-padded lowercase hex nonce counts.
- `[digest-auth.js:redactSecrets]` — Replaces `Basic`/`Digest` credentials and `pin`/`password`/`pass` parameters with `[REDACTED]`.
- `[ssdp-parser.js:parseUsn]`, `[ssdp-parser.js:parseLocation]`, `[ssdp-parser.js:normalizeMac]`, `[ssdp-parser.js:formatMacColon]` — Parse `colortouch:ecp:` and `venstar:thermostat:ecp:` SSDP `USN` / `Location` headers and normalize 12-hex MAC addresses.
- `[temperature-math.js:DEFAULT_LIMITS_F]`, `[temperature-math.js:DEFAULT_LIMITS_C]`, `[temperature-math.js:round1]`, `[temperature-math.js:roundHalf]`, `[temperature-math.js:resolveHardwareLimits]` — Native °F/°C limit defaults and rounding helpers.
- `[temperature-math.js:venstarToHomeyTemp]`, `[temperature-math.js:homeyToVenstarTemp]`, `[temperature-math.js:computeAutoDisplayTargetC]`, `[temperature-math.js:applyAutoTargetShift]`, `[temperature-math.js:enforceDeadbandAndClamp]`, `[temperature-math.js:computeUiTempBounds]` — Canonical °C ↔ native °F/°C conversion, `±1°F` anti-snap-back, rail-safe Auto target shifting, deadband enforcement, and UI bounds calculation.
- `[temperature-math.js:isValidTemperatureC]`, `[temperature-math.js:isValidHumidity]`, `[temperature-math.js:isValidCo2]`, `[temperature-math.js:isValidIaq]`, `[temperature-math.js:isValidBattery]` — Shared physical range sanity validators.
- `[capability-mapper.js:MODE_TO_HOMEY]`, `[capability-mapper.js:HOMEY_TO_MODE]`, `[capability-mapper.js:STATE_TO_HOMEY]`, `[capability-mapper.js:FAN_TO_HOMEY]`, `[capability-mapper.js:HOMEY_TO_FAN]`, `[capability-mapper.js:SCHEDULE_PART_TO_HOMEY]`, `[capability-mapper.js:RESIDENTIAL_SCHEDULE_TITLES]`, `[capability-mapper.js:COMMERCIAL_SCHEDULE_TITLES]`, `[capability-mapper.js:normalizeBool]`, `[capability-mapper.js:getAllowedModes]` — Protocol-to-Homey enum/boolean mapping tables and helpers.
- `[capability-mapper.js:findOnboardSensorEntries]`, `[capability-mapper.js:classifyAlert]`, `[capability-mapper.js:computeThermostatCapabilities]`, `[capability-mapper.js:mapInfoToCapabilityValues]`, `[capability-mapper.js:extractExternalSensors]`, `[capability-mapper.js:computeDailyRuntimes]`, `[capability-mapper.js:sanitizeInsightsShortId]` — Dynamic capability provisioning, telemetry mapping, external sensor extraction, daily runtime aggregation, and Insights ID sanitization.
- `[venstar-client.js:VenstarClient]` — Local API client (`getConfig`, `updateConfig`, `destroy`, `getRoot`, `getInfo`, `getSensors`, `getAlerts`, `getRuntimes`, `postControl`, `postSettings`, `probeConnection`).
- `[venstar-client.js:classifyTlsError]` — Classifies OpenSSL 3 / Node.js TLS handshake errors into `{ isTls, legacyEligible, code }` (excluding `ERR_SSL_WRONG_VERSION_NUMBER` from legacy TLS eligibility).
- `[venstar-coordinator.js:VenstarCoordinator]` — `EventEmitter` per-thermostat runtime (`start`, `stop`, `markOrphanedAndDestroy`, `setThermostatName`, `setPollIntervalSeconds`, `updateConnection`, `enqueue`, `refreshNow`, `writeControl`, `writeSettings`; emits `info`, `sensors`, `alerts`, `runtimes`, `availability`, `configUpdated`, `orphan`), plus constants `[venstar-coordinator.js:BACKOFF_STEPS_MS]` and `[venstar-coordinator.js:OFFLINE_FAILURE_THRESHOLD]`.
- `[coordinator-registry.js:VenstarCoordinatorRegistry]` — App-owned registry (`registerThermostat`, `unregisterThermostat`, `getCoordinator`, `getAllCoordinators`, `subscribe`, `destroyAll`).

## Invariants

- `[errors.js:localizeError]` Only wraps errors when `err.i18nKey` is set, `homey.__` is a function, and translation returns a non-key string; otherwise returns `err` unmodified.
- `[digest-auth.js:parseWwwAuthenticate]` Prefers `Digest` over `Basic`, defaults `algorithm` to `MD5`, selects `qop: 'auth'` only if present in comma-separated `qopList`, and parses `stale` case-insensitively.
- `[ssdp-parser.js:normalizeMac]` Accepts only exact 12-character lowercase hex strings after stripping non-hex characters; `[ssdp-parser.js:parseLocation]` restricts protocol to `http` or `https` and port to `[1, 65535]`.
- `[temperature-math.js:homeyToVenstarTemp]` Prevents `±0.5°C` Fahrenheit snap-back by nudging `±1°F` whenever `targetC !== prevC` rounds to `prevRaw`.
- `[temperature-math.js:enforceDeadbandAndClamp]` Clamps `rawHeat`/`rawCool` to resolved hardware bounds and enforces `nextCool - nextHeat >= delta` (throwing `VenstarApiError('errors.deadband_violation')` for `editedField: 'both'`, nudging the opposing setpoint for `'heat'`/`'cool'`, and expanding outward for `'mode'`).
- `[temperature-math.js:isValidTemperatureC]` (`[-40, 85]`), `[temperature-math.js:isValidHumidity]` (`[0, 100]`), `[temperature-math.js:isValidCo2]` (`[200, 10000]`), `[temperature-math.js:isValidIaq]` (`[0, 500]`), and `[temperature-math.js:isValidBattery]` (`[0, 100]`) reject out-of-range sentinel readings.
- `[capability-mapper.js:computeThermostatCapabilities]` Attaches `venstar_away` only on residential models and `venstar_holiday`/`venstar_override`/`venstar_override_time`/`venstar_force_unocc` only on commercial models; scales `target_humidity.humidify` (`[0, 0.6]`) and `target_humidity.dehumidify` (`[0.25, 0.99]`) to Homey's `0..1` fractional scale with `step: 0.01`.
- `[capability-mapper.js:extractExternalSensors]` Excludes entries with `type === 'thermostat'` or normalized `name` in `['space temp', 'thermostat', 'local']`, produces collision-free `:id:` / `:slot:` IDs, and sets `alarm_battery = battery <= 20`.
- `[capability-mapper.js:computeDailyRuntimes]` Selects the entry with highest finite `ts`, returns `null` when `|nowSec - latest.ts| > 36 * 3600`, and sums non-negative `heat1+heat2+aux1+aux2` and `cool1+cool2`.
- `[venstar-client.js:VenstarClient._rebuildAgent]` Always creates `keepAlive: false` agents (`Connection: close`); HTTPS sets `rejectUnauthorized: false` and applies legacy TLS (`minVersion: 'TLSv1'`, `ciphers: 'ALL:@SECLEVEL=0'`, `SSL_OP_LEGACY_SERVER_CONNECT`) only when `legacyTls: true` is explicitly configured.
- `[venstar-client.js:VenstarClient.getConfig]` Never returns raw `password` or `pin` (only boolean `hasPassword` / `hasPin`).
- `[venstar-client.js:VenstarClient._requestJson]` Retries HTTP `401` at most once per call; treats `404`/`501`/empty/invalid JSON as `null` only on optional slow-tier endpoints (`/query/alerts`, `/query/runtimes`); maps `body.error === true` to `VenstarPinError` (matching `/pin|lock/i`) or `VenstarApiError`.
- `[venstar-coordinator.js:VenstarCoordinator.enqueue]` Enforces strict single-flight execution with a 2-lane priority queue (`_highQueue` strictly ahead of `_lowQueue`) and resolves queued tasks to `null` once `_stopped` is `true`.
- `[venstar-coordinator.js:VenstarCoordinator._executeFastPoll]` Discards stale fast-poll payloads if `_writeEpoch` incremented synchronously when a user write was requested; `[venstar-coordinator.js:VenstarCoordinator._isNetworkFailure]` counts only `VenstarNetworkError` and `VenstarTlsError` toward `OFFLINE_FAILURE_THRESHOLD` (`3`), activating exponential backoff (`BACKOFF_STEPS_MS`: `30s -> 60s -> 120s -> 300s`) starting at `>= 3` consecutive failures and always rescheduling `_fastTimer` in `finally` after `refreshNow`, `writeControl`, or `writeSettings` cancels backoff.
- `[venstar-coordinator.js:VenstarCoordinator.writeControl]` Pre-validates `availablemodes` and residential `away` lockout on setpoint edits; `[venstar-coordinator.js:VenstarCoordinator.writeSettings]` atomically re-fetches `/query/info` and `/query/sensors` when `isTempUnitsBarrier: true`.
- `[coordinator-registry.js:VenstarCoordinatorRegistry]` Guarantees at most one coordinator per `parentId`, supports late-binding `subscribe()` with immediate replay of cached availability/sensors, and emits `'orphan'` only when `unregisterThermostat(parentId, { orphan: true })` is called.

## Side Effects

- `[digest-auth.js:buildAuthHeader]` Reads OS cryptographic randomness via `crypto.randomBytes(8)` when generating a Digest `cnonce`.
- `[capability-mapper.js:computeDailyRuntimes]` Reads system clock via `Date.now()` when `nowSec` is omitted.
- `[venstar-client.js:VenstarClient]` Opens local LAN `node:http`/`node:https` sockets (`Connection: close`, 8s default timeout), allocates/destroys HTTP(S) `Agent` instances, caches Digest challenges (`_cachedChallenge`, `_nc`), and invokes optional redacted logger callbacks.
- `[venstar-coordinator.js:VenstarCoordinator]` Schedules chained `setTimeout` poll/backoff timers, issues Local API GET/POST calls, mutates cached snapshots and `_writeEpoch`, and emits coordinator lifecycle/telemetry events.
- `[coordinator-registry.js:VenstarCoordinatorRegistry]` Mutates `_coordinators` and `_subscribers` maps, attaches/detaches `EventEmitter` listeners, and synchronously invokes subscriber callbacks on replay.

## Verification

- Run: `npm test`
