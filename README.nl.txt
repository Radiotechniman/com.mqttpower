MQTT Power & Energy importeert Home Assistant energie- (kWh) en vermogenssensoren (W) in Homey via de officiële MQTT Client-app (nl.scanno.mqtt).

Functies:
- Koppelt via de Homey MQTT Client-app (nl.scanno.mqtt) met automatisch herverbinden/opnieuw abonneren en volledige ondersteuning voor retained berichten.
- Ontdekt automatisch binnenkomende Home Assistant energie- en vermogenssensoren (standaard topic: homey_ha_energy/<entity_slug>/state) met strikte deduplicatie op entity_id en Homey Energy-ondersteuning (meter_power en optioneel measure_power).
- Ouder/kind-verrekening voor energie en vermogen (ideaal voor slimme stekkerblokken) met bescherming tegen circulaire koppelingen en veilige clamping op 0, zodat Homey Energy niets dubbel telt.
- Via Flows aanstuurbare Dummy Kind-apparaten (zonder MQTT-bron) met Flow-acties om energie (kWh) in te stellen, energie (kWh) op te tellen en vermogen (W) in te stellen, waarbij het gekoppelde ouder-apparaat direct wordt herberekend.
- Interactieve Energie Overzicht Widget (live Watt-taartdiagram met drill-down Thuis -> Verdieping -> Kamer -> Apparaten voor alle Homey-apparaten, met in-/uitschakelen per apparaat) én een lichte ingebouwde lokale Web Energy Dashboard-server.

Ontwikkelaar: Radiotechniman
Installatie & Home Assistant YAML:
https://github.com/Radiotechniman/com.mqttpower
