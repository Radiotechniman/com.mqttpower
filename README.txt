MQTT Power & Energy imports Home Assistant energy (kWh) and power (W) sensors into Homey via the official MQTT Client app (nl.scanno.mqtt).

Features:
- Connects through the Homey MQTT Client app (nl.scanno.mqtt) with automatic reconnect/resubscribe and full retained message support.
- Automatically discovers incoming Home Assistant energy and power sensors (default topic: homey_ha_energy/<entity_slug>/state) with strict entity_id deduplication and Homey Energy support (meter_power and optional measure_power).
- Parent/child energy and power deduction (ideal for smart power strips) with circular-link protection and safe clamping at 0 so Homey Energy never double-counts.
- Flow-controllable Dummy Child devices (without an MQTT source) with Flow actions to set energy (kWh), add energy (kWh), and set power (W), immediately recalculating the linked parent device.
- Interactive Energy Overview Dashboard Widget (live Watt donut chart with Home -> Floor -> Room -> Device drill-down across all Homey devices, with per-device include/exclude controls) plus a built-in lightweight LAN Web Energy Dashboard.

Developer: Radiotechniman
Setup & Home Assistant YAML:
https://github.com/Radiotechniman/com.mqttpower
