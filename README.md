# MQTT Power & Energy for Homey (SDK v3)

> **GitHub repository:** https://github.com/Radiotechniman/com.mqttpower

A **Homey SDK v3** app that automatically discovers energy (`kWh`) and power (`W`) sensors from **Home Assistant** over **MQTT** and turns them into **Homey Energy** devices — including **parent/child energy deduction** (ideal for smart power strips), **Flow-controllable Dummy Child devices**, and a ready-to-use **Home Assistant YAML script & automation**.

The Homey app is fully localized in **English** and **Dutch** (including Homey App Store descriptions in [`README.txt`](README.txt) and [`README.nl.txt`](README.nl.txt)).

---

## Table of Contents

1. [Architecture Overview & Dependencies](#1-architecture-overview--dependencies)
2. [MQTT Topic Structure & JSON Schema](#2-mqtt-topic-structure--json-schema)
3. [Step-by-Step Installation](#3-step-by-step-installation)
4. [Parent / Child Energy Deduction (Power Strips)](#4-parent--child-energy-deduction-power-strips)
5. [Dummy Child Devices via Homey Flows](#5-dummy-child-devices-via-homey-flows)
6. [Testing & Validation](#6-testing--validation)
7. [Troubleshooting](#7-troubleshooting)

---

## 1. Architecture Overview & Dependencies

Instead of opening a separate MQTT connection, this app integrates with the official Homey **MQTT Client** app (`nl.scanno.mqtt`) in the exact same way as [RonnyWinkler/homey.mqtthub](https://github.com/RonnyWinkler/homey.mqtthub) — using Homey's App API (`this.homey.api.getApiApp('nl.scanno.mqtt')`) and its `realtime` event stream.

```mermaid
flowchart LR
    HA["Home Assistant<br/>(ha_energy_to_mqtt.yaml)"] -- "MQTT publish (retain: true)<br/>homey_ha_energy/&lt;slug&gt;/state" --> Broker["MQTT Broker<br/>(e.g. Mosquitto)"]
    Broker <--> Client["Homey App:<br/>MQTT Client (nl.scanno.mqtt)"]
    Client -- "Homey App API<br/>subscribe + realtime events" --> Bridge["MQTT Power & Energy<br/>(MqttClientBridge + PayloadParser)"]
    Bridge --> Registry["EntityRegistry<br/>(deduplication by entity_id)"]
    Bridge --> Engine["EnergyHierarchyEngine<br/>(parent/child deduction & clamp >= 0)"]
    Flows["Homey Flows<br/>(Dummy Child actions)"] --> Engine
    Engine --> HomeyEnergy["Homey Devices &<br/>Homey Energy"]
```

### Key Features

- **`nl.scanno.mqtt` integration**: Shares your existing Homey MQTT Client broker connection and automatically waits, reconnects, and re-subscribes if `nl.scanno.mqtt` starts late or restarts.
- **Retained messages & local cache**: Uses `retain: true` on the MQTT broker plus local caching in Homey settings so the last known values are immediately available after a Homey or app restart.
- **Homey Energy ready**: Creates `class: "sensor"` devices with `meter_power` (`kWh`), optional `measure_power` (`W`), and `"energy": { "cumulative": true }` (`cumulativeImportedCapability` & `cumulativeExportedCapability`).
- **Strict `entity_id` deduplication**: Discovered MQTT entities are strictly deduplicated by `id` (`entity_id`) so the same Home Assistant sensor is never added twice.
- **Homey SDK v3 pairing model**: For platform security, Homey does not allow apps to silently inject devices without user confirmation. With *Auto-discover & sync* enabled, all incoming MQTT entities are discovered and cached in the background and can be added in one bulk tap via *Devices -> + -> MQTT Power & Energy -> MQTT Energy Sensor*.

---

## 2. MQTT Topic Structure & JSON Schema

- **Default topic prefix**: `homey_ha_energy/` *(configurable in App Settings)*
- **Subscription wildcard**: `<prefix>#` (default `homey_ha_energy/#`)
- **Expected state topic per entity**: `<prefix><entity_slug>/state` with **`retain: true`**

### Full Payload Example

Topic: `homey_ha_energy/sensor_powerstrip_livingroom_kwh/state`

```json
{
  "id": "sensor.powerstrip_livingroom_kwh",
  "name": "Living Room Power Strip",
  "area": "Living Room",
  "kwh": 124.56,
  "watts": 48.2,
  "unit": "kWh",
  "updated_at": "2026-11-29T17:00:00+01:00"
}
```

### Minimal Payload Example (Optional Fields Omitted)

Topic: `homey_ha_energy/fridge_kwh/state`

```json
{
  "kwh": 88.4
}
```

### Field Reference

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `kwh` | `number` | **Yes** | Cumulative energy in `kWh` (finite number `>= 0`). Non-numeric values such as `"unavailable"` are safely ignored without crashing. |
| `id` | `string` | No | Home Assistant `entity_id` used for deduplication. Falls back to `<entity_slug>`. |
| `name` | `string` | No | Display name in Homey. Falls back to `id` or a readable form of `<entity_slug>`. |
| `area` | `string` | No | Home Assistant area name (`area_name`), displayed in device settings. |
| `watts` | `number` | No | Live power in Watts (`W`). When present, `measure_power` is automatically added and updated. |
| `unit` | `string` | No | Energy unit (defaults to `"kWh"`). |
| `updated_at` | `string` | No | ISO-8601 timestamp of the latest reading. |

---

## 3. Step-by-Step Installation

### Step A — Configure Home Assistant

1. Ensure the official **MQTT** integration is active in Home Assistant and connected to the same MQTT broker as Homey.
2. Enable Home Assistant Packages in `configuration.yaml` (if not already enabled):
   ```yaml
   homeassistant:
     packages: !include_dir_named packages
   ```
3. Copy [`home_assistant/ha_energy_to_mqtt.yaml`](home_assistant/ha_energy_to_mqtt.yaml) to `/config/packages/ha_energy_to_mqtt.yaml`.
4. Choose your filtering mode at the top of `script.publish_all_homey_energy_sensors`:
   - **Label filter (opt-in, recommended for large setups)**: Set `use_label_filter: true`, create a `homey_energy` label in Home Assistant (*Settings -> Labels*), and assign it to the energy sensors you want to export.
   - **All kWh sensors + exclusion list**: Keep `use_label_filter: false` and list any sensors to ignore under `exclude_entities`.
   - The script automatically looks up a matching power (`W`) sensor on the same Home Assistant device (`device_class: power` / `W`) and includes it as `watts`.
5. Validate your YAML in Home Assistant (**Developer Tools -> YAML -> Check Configuration**) and reload Scripts & Automations (or restart Home Assistant).
6. Optionally run `script.publish_all_homey_energy_sensors` once manually to immediately publish retained states to the broker.

### Step B — Configure Homey

1. Install and configure the official **MQTT Client** app (`nl.scanno.mqtt`) on your Homey and connect it to your MQTT broker.
2. Install this app on Homey from the [GitHub repository](https://github.com/Radiotechniman/com.mqttpower) using the Homey CLI:
   ```bash
   git clone https://github.com/Radiotechniman/com.mqttpower.git
   cd com.mqttpower
   homey app install
   ```
3. Open **Apps -> MQTT Power & Energy -> Settings** in the Homey app:
   - Verify the status badge shows **Connected** (`nl.scanno.mqtt`).
   - Verify the **MQTT Topic Prefix** (default `homey_ha_energy/`).
   - Check **Discovered Home Assistant Entities** to confirm retained sensors are arriving.
4. Add discovered sensors via **Devices -> + -> MQTT Power & Energy -> MQTT Energy Sensor**. All unpaired entities appear immediately and can be added in bulk.

---

## 4. Parent / Child Energy Deduction (Power Strips)

When you monitor a smart power strip (**Parent**) as well as individual devices plugged into that same strip (**Children**), Homey Energy would normally double-count their consumption. With parent/child deduction enabled, this app automatically subtracts all direct children from the parent so the parent shows only the remaining unmeasured load.

### Calculation Example

Suppose:
- **Living Room Power Strip** (Parent, MQTT): `124.56 kWh` / `48.2 W`
- **TV** (Child 1, MQTT): `80.12 kWh` / `30.5 W`
- **Soundbar** (Child 2, Dummy Child): `20.44 kWh` / `10.2 W`

Homey Energy then displays:
- **TV**: `80.12 kWh` / `30.5 W`
- **Soundbar**: `20.44 kWh` / `10.2 W`
- **Living Room Power Strip (remaining)**: `124.56 - (80.12 + 20.44) = 24.00 kWh` and `48.2 - (30.5 + 10.2) = 7.5 W`
- **Total in Homey Energy**: `80.12 + 20.44 + 24.00 = 124.56 kWh` (zero double counting).

Multi-level hierarchies (e.g., **Circuit Breaker -> Power Strip -> PC**) also work without double counting because each parent subtracts the raw reading of its direct children.

### Linking a Child to a Parent

You can configure parent/child links in two ways (both stay automatically synchronized):

1. **Device Settings**: Open the child device -> **Settings -> Parent device** and enter the parent's `entity_id` (e.g. `sensor.powerstrip_livingroom_kwh`) or exact Homey device name.
2. **App Settings dropdown**: Open **Apps -> MQTT Power & Energy -> Settings -> Parent / Child Energy Deduction** and select the parent from the dropdown menu.

### Safeguards

- **Circular link protection**: Self-parenting (`A -> A`), direct loops (`A -> B -> A`), and transitive loops (`A -> B -> C -> A`) are rejected with a clear error message.
- **Zero clamping**: If the sum of children ever exceeds the parent's raw reading (e.g. due to meter drift or staggered update intervals), the parent's effective value is safely clamped to `0` and a clear warning is logged.

---

## 5. Dummy Child Devices via Homey Flows

Have an appliance on a power strip without its own energy meter (such as a lamp, router, or soundbar with a known wattage or Flow-calculated usage)? Add a **Dummy Energy Child**.

1. Go to **Devices -> + -> MQTT Power & Energy -> Dummy Energy Child**.
2. Enter a name, optionally select the linked **Parent device**, and set any initial values.
3. Use the included **Flow Action Cards** (THEN cards) to update the Dummy Child:
   - **Set energy (kWh)** (`dummy_set_energy`): sets `meter_power` to an exact cumulative value.
   - **Add energy (kWh)** (`dummy_add_energy`): adds a delta (e.g. `+0.05 kWh` per hour) to the current value (minimum `0`).
   - **Set power (W)** (`dummy_set_power`): sets `measure_power` to the current power draw (e.g. `25 W` when turned on, `0 W` when turned off).

Every Flow update persists the Dummy Child state across restarts and immediately recalculates both the Dummy Child and its linked Parent device.

---

## 6. Testing & Validation

The automated unit tests use the built-in Node.js test runner (`node --test`, Node 18+):

```bash
# Run all unit tests
npm test

# Validate Homey app manifest & structure (publish level)
npm run validate
```

Test coverage includes:
- MQTT payload parsing, optional fields, malformed JSON, and non-numeric values (`test/payloadParser.test.js`)
- Parent/child deduction, multi-level trees, circular link prevention, and clamping at `0` (`test/hierarchyEngine.test.js`)
- Dummy Child Flow actions (`setEnergy`, `addEnergy`, `setPower`) (`test/dummyChild.test.js`)
- `nl.scanno.mqtt` API bridge, reconnect/restart handling, retry logic, and retained/realtime messages (`test/mqttClientBridge.test.js`)
- `entity_id` deduplication and restart cache hydration (`test/entityRegistry.test.js`)

---

## 7. Troubleshooting

| Issue | Cause | Solution |
| --- | --- | --- |
| **Status shows `nl.scanno.mqtt not found`** | The official Homey MQTT Client app is not installed or disabled. | Install **MQTT Client** (`nl.scanno.mqtt`) from the Homey App Store, configure your broker, and click **Reconnect / Resubscribe** in App Settings. |
| **No values after a Homey restart** | Home Assistant is publishing without `retain: true`, or `nl.scanno.mqtt` is still starting up. | Ensure `retain: true` is set in `ha_energy_to_mqtt.yaml`. The app waits automatically after an `nl.scanno.mqtt` restart and also restores cached values from Homey storage. |
| **No sensors shown in "Add Device"** | Topic prefix mismatch, or Home Assistant has not published yet. | Verify with MQTT Explorer that messages arrive on `homey_ha_energy/<slug>/state` and confirm the prefix matches App Settings. |
| **Warning `clamped to 0 kWh` / `clamped to 0 W`** | The sum of child sensors temporarily exceeds the parent's raw reading. | Verify all linked children are physically downstream of the parent, units match (`kWh` / `W`), and allow staggered updates to settle. The parent safely stays at `0`. |
| **Sensor reports `unavailable` in Home Assistant** | A smart plug is offline or rebooting. | The Home Assistant script skips non-numeric sensors, and the Homey app safely ignores invalid `kwh` / `watts` values without crashing. |
| **Circular relationship error** | Attempting to link A as a child of B while B is already a (direct or indirect) child of A. | Remove the reverse parent link first in App Settings or Device Settings. |

---

## Source & Issues

- Repository: https://github.com/Radiotechniman/com.mqttpower
- Issues & feedback: https://github.com/Radiotechniman/com.mqttpower/issues
