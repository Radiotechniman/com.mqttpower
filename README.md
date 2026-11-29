# MQTT Power & Energy voor Homey (SDK v3)

> **GitHub repository:** https://github.com/Radiotechniman/com.mqttpower

Een **Homey SDK v3**-app die energie- (`kWh`) en vermogenssensoren (`W`) vanuit **Home Assistant** via **MQTT** automatisch ontdekt en omzet in **Homey Energy**-apparaten — inclusief **ouder/kind-verrekening** (ideaal voor slimme stekkerblokken), **via Flows aanstuurbare Dummy-kinderen**, en een kant-en-klaar **Home Assistant YAML-script/automation**.

---

## Inhoudsopgave

1. [Architectuuroverzicht & afhankelijkheden](#1-architectuuroverzicht--afhankelijkheden)
2. [MQTT-topicstructuur & JSON-schema](#2-mqtt-topicstructuur--json-schema)
3. [Stapsgewijze installatie](#3-stapsgewijze-installatie)
4. [Ouder/kind-verrekening (stekkerblokken)](#4-ouderkind-verrekening-stekkerblokken)
5. [Dummy-kinderen aansturen via Homey Flows](#5-dummy-kinderen-aansturen-via-homey-flows)
6. [Testen & valideren](#6-testen--valideren)
7. [Troubleshooting](#7-troubleshooting)

---

## 1. Architectuuroverzicht & afhankelijkheden

Deze app maakt **geen eigen directe MQTT-verbinding**, maar koppelt op exact dezelfde manier als [RonnyWinkler/homey.mqtthub](https://github.com/RonnyWinkler/homey.mqtthub) met de officiële Homey **MQTT Client**-app (`nl.scanno.mqtt`) via de Homey App API (`this.homey.api.getApiApp('nl.scanno.mqtt')`) en het `realtime`-eventkanaal.

```mermaid
flowchart LR
    HA["Home Assistant<br/>(ha_energy_to_mqtt.yaml)"] -- "MQTT publish (retain: true)<br/>homey_ha_energy/&lt;slug&gt;/state" --> Broker["MQTT Broker<br/>(bijv. Mosquitto)"]
    Broker <--> Client["Homey App:<br/>MQTT Client (nl.scanno.mqtt)"]
    Client -- "Homey App API<br/>subscribe + realtime events" --> Bridge["MQTT Power & Energy<br/>(MqttClientBridge + PayloadParser)"]
    Bridge --> Registry["EntityRegistry<br/>(deduplicatie op entity_id)"]
    Bridge --> Engine["EnergyHierarchyEngine<br/>(ouder/kind-aftrek & clamp >= 0)"]
    Flows["Homey Flows<br/>(Dummy Kind acties)"] --> Engine
    Engine --> HomeyEnergy["Homey Devices &<br/>Homey Energy"]
```

### Belangrijkste kenmerken

- **Afhankelijkheid van `nl.scanno.mqtt`**: Gebruikt de bestaande broker-verbinding en wacht automatisch (en abonneert opnieuw) wanneer `nl.scanno.mqtt` nog opstart of herstart wordt.
- **Retained messages & lokale cache**: Door `retain: true` op de broker én lokale caching in Homey-instellingen zijn de laatst bekende waarden direct beschikbaar na een herstart van Homey of de app.
- **Homey Energy-compatibel**: Alle apparaten gebruiken `class: "sensor"` met `meter_power` (`kWh`), optioneel `measure_power` (`W`) en `"energy": { "cumulative": true }`.
- **Deduplicatie op `entity_id`**: Inkomende MQTT-entiteiten worden strikt ontdubbeld op `id` (`entity_id`), zodat dezelfde Home Assistant-sensor nooit dubbel wordt aangemaakt.
- **Homey SDK v3 pairing-model**: Homey staat om veiligheidsredenen niet toe dat apps volledig onzichtbaar zonder gebruikersbevestiging apparaten injecteren. Zodra *Automatisch ontdekken & synchroniseren* aan staat, registreert de app nieuwe MQTT-entiteiten direct in de achtergrond, waarna je ze met één klik tegelijk (bulk-selectie) toevoegt via *Apparaten -> + -> MQTT Power & Energy -> MQTT Energiesensor*.

---

## 2. MQTT-topicstructuur & JSON-schema

- **Standaard topic-prefix**: `homey_ha_energy/` *(aanpasbaar in de app-instellingen)*
- **Abonnement**: `<prefix>#` (standaard `homey_ha_energy/#`)
- **Verwacht state-topic per entiteit**: `<prefix><entity_slug>/state` met **`retain: true`**

### Voorbeeldpayload (volledig)

Topic: `homey_ha_energy/sensor_stekkerblok_kwh/state`

```json
{
  "id": "sensor.stekkerblok_kwh",
  "name": "Stekkerblok Woonkamer",
  "area": "Woonkamer",
  "kwh": 124.56,
  "watts": 48.2,
  "unit": "kWh",
  "updated_at": "2026-11-29T17:00:00+01:00"
}
```

### Minimale payload (optionele velden weggelaten)

Topic: `homey_ha_energy/koelkast_kwh/state`

```json
{
  "kwh": 88.4
}
```

### Veldbeschrijving

| Veld | Type | Verplicht | Omschrijving |
| --- | --- | --- | --- |
| `kwh` | `number` | **Ja** | Cumulatieve energie in `kWh` (eindig getal `>= 0`). Ongeldige waarden zoals `"unavailable"` worden veilig genegeerd zonder crash. |
| `id` | `string` | Nee | Home Assistant `entity_id` voor deduplicatie. Valt terug op `<entity_slug>`. |
| `name` | `string` | Nee | Weergavenaam in Homey. Valt terug op `id` of een leesbare versie van `<entity_slug>`. |
| `area` | `string` | Nee | Home Assistant-ruimte (`area_name`), zichtbaar in de apparaatinstellingen. |
| `watts` | `number` | Nee | Actueel vermogen in Watt (`W`). Als aanwezig wordt `measure_power` automatisch toegevoegd/bijgewerkt. |
| `unit` | `string` | Nee | Eenheid (standaard `"kWh"`). |
| `updated_at` | `string` | Nee | ISO-8601 tijdstempel van de laatste meting. |

---

## 3. Stapsgewijze installatie

### Stap A — Home Assistant configureren

1. Zorg dat de **MQTT-integratie** in Home Assistant actief is en verbonden met dezelfde broker als Homey.
2. Schakel Home Assistant Packages in via `configuration.yaml` (als je dat nog niet hebt gedaan):
   ```yaml
   homeassistant:
     packages: !include_dir_named packages
   ```
3. Kopieer [`home_assistant/ha_energy_to_mqtt.yaml`](home_assistant/ha_energy_to_mqtt.yaml) naar `/config/packages/ha_energy_to_mqtt.yaml`.
4. Kies bovenaan in `script.publish_all_homey_energy_sensors` je filterstrategie:
   - **Label-filter (opt-in, aanbevolen bij grote installaties)**: zet `use_label_filter: true`, maak in Home Assistant het label `homey_energy` aan en wijs dat toe aan de gewenste kWh-sensoren.
   - **Alle kWh-sensoren + uitsluitingslijst**: laat `use_label_filter: false` staan en voeg ongewenste sensoren toe onder `exclude_entities`.
   - De script-template zoekt automatisch een bijbehorende vermogenssensor (`device_class: power` / `W`) op hetzelfde Home Assistant-apparaat en stuurt die mee als `watts`.
5. Controleer de YAML in Home Assistant (**Ontwikkelhulpmiddelen -> YAML -> Configuratie controleren**) en herlaad Scripts & Automatiseringen (of herstart Home Assistant).
6. Optioneel: start `script.publish_all_homey_energy_sensors` eenmaal handmatig om direct retained berichten op de broker te plaatsen.

### Stap B — Homey configureren

1. Installeer en configureer eerst de officiële **MQTT Client**-app (`nl.scanno.mqtt`) op je Homey en verbind deze met je MQTT-broker.
2. Installeer deze app op je Homey via de [GitHub-repository](https://github.com/Radiotechniman/com.mqttpower) en de Homey CLI:
   ```bash
   git clone https://github.com/Radiotechniman/com.mqttpower.git
   cd com.mqttpower
   homey app install
   ```
3. Open op Homey **Apps -> MQTT Power & Energy -> Instellingen**:
   - Controleer of de status **Connected** toont (verbonden met `nl.scanno.mqtt`).
   - Controleer de **MQTT Topic-prefix** (standaard `homey_ha_energy/`).
   - Onder **Ontdekte Home Assistant-entiteiten** verschijnen direct alle ontvangen retained sensoren.
4. Voeg de ontdekte sensoren toe via **Apparaten -> + -> MQTT Power & Energy -> MQTT Energiesensor**. Alle nog niet gekoppelde sensoren staan direct klaar en kunnen in één keer worden toegevoegd.

---

## 4. Ouder/kind-verrekening (stekkerblokken)

Wanneer je een slim stekkerblok meet (**Ouder**) én losse apparaten die op datzelfde stekkerblok zitten (**Kinderen**), telt Homey Energy het verbruik standaard dubbel. Met ouder/kind-verrekening trekt deze app automatisch het verbruik van alle directe kinderen af van de ouder.

### Rekenvoorbeeld

Stel:
- **Stekkerblok Woonkamer** (Ouder, MQTT): `124.56 kWh` / `48.2 W`
- **TV** (Kind 1, MQTT): `80.12 kWh` / `30.5 W`
- **Soundbar** (Kind 2, Dummy Kind): `20.44 kWh` / `10.2 W`

Dan toont Homey Energy:
- **TV**: `80.12 kWh` / `30.5 W`
- **Soundbar**: `20.44 kWh` / `10.2 W`
- **Stekkerblok Woonkamer (resterend)**: `124.56 - (80.12 + 20.44) = 24.00 kWh` en `48.2 - (30.5 + 10.2) = 7.5 W`
- **Totaal in Homey Energy**: `80.12 + 20.44 + 24.00 = 124.56 kWh` (geen dubbeltelling!).

Ook meerlaagse bomen (bijv. **Groep -> Stekkerblok -> PC**) werken exact zonder dubbeltelling: elke ouder trekt de ruwe meting van zijn directe kinderen af.

### Koppelen van een kind aan een ouder

Je kunt de koppeling op twee manieren instellen (beide blijven automatisch gesynchroniseerd):

1. **In de apparaatinstellingen van het kind**: open het kind-apparaat -> **Instellingen -> Ouder-apparaat** en vul het `entity_id` (bijv. `sensor.stekkerblok_kwh`) of de exacte apparaatnaam van de ouder in.
2. **Via het keuzemenu in de App-instellingen**: open **Apps -> MQTT Power & Energy -> Instellingen -> Ouder / Kind-verrekening** en kies de ouder uit de dropdown.

### Beveiligingen

- **Circulaire controle**: Zelf-koppelingen (`A -> A`), directe lussen (`A -> B -> A`) en meerlaagse lussen (`A -> B -> C -> A`) worden geweigerd met een duidelijke foutmelding.
- **Clamping op `0`**: Als de som van kinderen ooit hoger is dan de ouder (bijvoorbeeld door meetafwijking of vertraagde updates), wordt het resterende verbruik van de ouder veilig geclampt op `0` én wordt er een duidelijke waarschuwing gelogd.

---

## 5. Dummy-kinderen aansturen via Homey Flows

Heb je een apparaat achter een stekkerblok zonder eigen kWh-meter (bijvoorbeeld een lamp, router of soundbar met bekend vast verbruik of eigen Flow-berekening)? Gebruik dan een **Dummy Energiekind**.

1. Ga naar **Apparaten -> + -> MQTT Power & Energy -> Dummy Energiekind**.
2. Geef een naam op, kies optioneel direct het gekoppelde **Ouder-apparaat** en eventuele startwaarden.
3. Gebruik de volgende **Flow-actiekaarten** (DAN-kaarten) om het Dummy Kind bij te werken:
   - **Stel energie (kWh) in** (`dummy_set_energy`): zet `meter_power` op een exacte cumulatieve waarde.
   - **Tel energie (kWh) op** (`dummy_add_energy`): telt een delta (bijv. `+0.05 kWh` per uur) op bij de huidige waarde (minimaal `0`).
   - **Stel vermogen (W) in** (`dummy_set_power`): zet `measure_power` op het huidige vermogen (bijv. `25 W` wanneer apparaat aan gaat, `0 W` wanneer het uit gaat).

Na elke Flow-actie worden zowel het **Dummy Kind** als het gekoppelde **Ouder-apparaat** direct herberekend en opgeslagen (blijft behouden na een Homey-herstart).

---

## 6. Testen & valideren

De unit-tests gebruiken de ingebouwde Node.js test runner (`node --test`, Node 18+):

```bash
# Draai alle unit-tests
npm test

# Valideer de Homey app-structuur (publish-niveau)
npm run validate
```

De testsuite dekt:
- MQTT-payload parsing, optionele velden, ongeldige JSON en niet-numerieke waarden (`test/payloadParser.test.js`)
- Ouder/kind-aftrek, meerlaagse bomen, circulaire-check en clamping op `0` (`test/hierarchyEngine.test.js`)
- Dummy Kind Flow-acties (`setEnergy`, `addEnergy`, `setPower`) (`test/dummyChild.test.js`)
- `nl.scanno.mqtt` API-integratie, reconnect/herstart, retry en retained/realtime berichten (`test/mqttClientBridge.test.js`)
- `entity_id`-deduplicatie en cache-hydratatie (`test/entityRegistry.test.js`)

---

## 7. Troubleshooting

| Probleem | Oorzaak | Oplossing |
| --- | --- | --- |
| **Status toont `nl.scanno.mqtt not found`** | De officiële Homey MQTT Client-app is niet geïnstalleerd of uitgeschakeld. | Installeer **MQTT Client** (`nl.scanno.mqtt`) uit de Homey App Store, configureer de broker en klik in de app-instellingen op **Herverbinden / Opnieuw abonneren**. |
| **Geen waarden na herstart van Homey** | Home Assistant publiceert zonder `retain: true`, of `nl.scanno.mqtt` is nog aan het opstarten. | Controleer of `retain: true` aan staat in `ha_energy_to_mqtt.yaml`. De app wacht automatisch na herstart van `nl.scanno.mqtt` en herstelt ook de laatst gecachte waarden uit Homey-opslag. |
| **Geen sensoren bij "Apparaat toevoegen"** | Topic-prefix komt niet overeen, of HA heeft nog niets gepubliceerd. | Controleer met bijv. MQTT Explorer of berichten binnenkomen op `homey_ha_energy/<slug>/state` en vergelijk de prefix in de Homey app-instellingen. |
| **Waarschuwing `clamped to 0 kWh` / `clamped to 0 W`** | De som van de kind-sensoren is tijdelijk groter dan de ruwe waarde van de ouder. | Controleer of alle kinderen fysiek achter dit ouder-apparaat hangen, of de eenheden gelijk zijn (`kWh` / `W`), en of een ouder-sensor later wordt ververst dan een kind. De ouder wordt veilig op `0` gehouden. |
| **Sensor toont `unavailable` in Home Assistant** | Een slimme stekker is offline of herstart. | De Home Assistant-automation slaat niet-numerieke waarden over, en de Homey-app negeert ongeldige/niet-numerieke `kwh`- en `watts`-waarden veilig zonder te crashen. |
| **Foutmelding over circulaire koppeling** | Je probeert A aan B te koppelen terwijl B (direct of indirect) al kind is van A. | Verwijder eerst de omgekeerde ouder-koppeling via de App-instellingen of apparaatinstellingen. |

---

## Broncode & Issues

- Repository: https://github.com/Radiotechniman/com.mqttpower
- Issues & feedback: https://github.com/Radiotechniman/com.mqttpower/issues
