Take full, instant control of your Venstar Wi-Fi thermostats and remote room sensors directly over your local network — with zero cloud dependency, zero subscriptions, and no Skyport account required.

Built from the ground up for Homey Pro, this app adapts automatically to your exact Venstar model (Residential or Commercial) and turns your thermostat plus every wired and wireless sensor into first-class Homey devices ready for Zones, Insights, and Flows.

HIGHLIGHTS

- 100% Local LAN Control
  Communicates directly with your thermostat's built-in Local API. Automations keep running fast and reliably even if your internet goes down, using a gentle single-connection design engineered specifically for Venstar's embedded Wi-Fi stack.

- Dedicated Multi-Zone Sensor Driver
  Promote wired Outdoor, Supply/Return duct, and wireless ACC-TSENWIFI room sensors to their own standalone Homey devices. Assign each sensor to its real Homey Zone (Bedroom, Outdoor, Attic, Duct) for accurate Zone climate averages, temperature, humidity, CO2, IAQ, and low-battery alerts — with zero extra polling traffic on your thermostat.

- Effortless Dual-Setpoint Auto Mode
  Full Fahrenheit and Celsius support with automatic Heat/Cool deadband protection, hardware min/max guardrails, and smooth Auto-mode shifting that prevents slider snap-back.

- Hardware-Adaptive Residential & Commercial Features
  Automatically detects what your specific thermostat supports so your Homey UI stays clean and accurate:
  - Residential models (e.g., T7900, T7850): Home/Away control, schedule run/hold, and period tracking (Morning, Day, Evening, Night).
  - Commercial models (e.g., T8850, T8900): Read-only monitoring of Holiday, Temporary Override, Override Time Remaining, Force Unoccupied, and Occupied/Unoccupied periods.
  - Humidity & Air Quality: Independent Humidify and Dehumidify setpoints and active output indicators, plus onboard CO2 (ppm) and Indoor Air Quality (IAQ) monitoring where supported.

- Maintenance Alerts & Daily Runtime Insights
  Get notified immediately when Air Filter, UV Lamp, or Service alerts trigger, and track daily Heating and Cooling runtime totals automatically in Homey Insights.

- Complete Homey Flow Automation Suite
  Combines Homey's native thermostat Flow cards with a rich, capability-filtered suite of custom When, And, and Then cards — including HVAC operating state (Idle, Heating, Cooling, Lockout, Error), active equipment stage, fan running state, schedule period, Away/Commercial occupancy states, humidity outputs, maintenance alerts, IAQ changes, and atomic dual-setpoint Heat + Cool actions.

- Voice Assistant Ready (Google Home & Amazon Alexa)
  Uses Homey's standard thermostat and sensor device classes so Google Home and Amazon Alexa automatically support room temperature, humidity, target temperature, HVAC modes (Off, Heat, Cool, Auto), and remote Zone sensors through Homey's built-in integrations. Trigger advanced Venstar features like Away mode, Fan mode, or dual-setpoint presets by voice using Homey Favorite Flows.

- Flexible & Secure Network Setup
  Pairs automatically via local network discovery (with rename-proof DHCP IP recovery) or manually by IP address/hostname across VLANs. Supports HTTP and self-signed HTTPS (with optional Legacy TLS compatibility for older firmware), HTTP Basic and Digest authentication, Screenlock PIN protection, and a built-in Repair screen to update IPs or credentials anytime.

SUPPORTED MODELS

- Flagship targets: Venstar ColorTouch T7900 (Residential), T8850 (Commercial / Dehumidification), and T8900 (Commercial / Full Humidity & IAQ).
- Compatible models: Dynamically adapts to other Venstar ColorTouch (e.g., T7850) and Explorer Wi-Fi thermostats with the Venstar Local API enabled.

QUICK SETUP

1. On your physical Venstar thermostat, enable Local API:
   Menu > Wi-Fi > Local API Option > ON
2. In Homey, go to Devices > Add Device > Venstar > Venstar Thermostat to pair automatically or by IP address.
3. Optional: Repeat with Venstar Sensor to add any wired or wireless remote sensors into their own Homey Zones.

DISCLAIMER

This is an independent, community-developed local integration for Venstar thermostats and is not officially affiliated with, sponsored by, or endorsed by Venstar, Inc.
