MQTT Power & Energy imports Home Assistant energy (kWh) and power (W) sensors into Homey via the official MQTT Client app (nl.scanno.mqtt).

Features:
- Subscribes to Home Assistant retained MQTT topics (default: homey_ha_energy/<entity_slug>/state) via nl.scanno.mqtt.
- Automatically discovers incoming energy and power sensors with entity_id deduplication and Homey Energy support (meter_power and optional measure_power).
- Parent/child energy and power deduction (ideal for smart power strips) with cycle prevention and safe clamping at 0.
- Flow-controllable Dummy Child devices without MQTT source to subtract manual or Flow-calculated energy from a parent sensor.
