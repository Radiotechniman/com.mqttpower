MQTT Power & Energy importeert Home Assistant energie- (kWh) en vermogenssensoren (W) in Homey via de officiële MQTT Client-app (nl.scanno.mqtt).

Functies:
- Abonneert via nl.scanno.mqtt op retained MQTT-topics uit Home Assistant (standaard: homey_ha_energy/<entity_slug>/state).
- Ontdekt automatisch binnenkomende energie- en vermogenssensoren met deduplicatie op entity_id en Homey Energy-ondersteuning (meter_power en optioneel measure_power).
- Ouder/kind-verrekening voor energie en vermogen (ideaal voor stekkerblokken) met bescherming tegen circulaire koppelingen en veilige clamping op 0.
- Dummy Kind-apparaten zonder MQTT-bron die via Homey Flows aangestuurd worden en direct van een gekoppeld ouder-apparaat worden afgetrokken.
