# SpeedBooking

**Die schnellste und die günstigste Route von Tür zu Tür, als App für Home Assistant.**

Du gibst zwei Adressen und deinen Termin ein. SpeedBooking sucht selbst, was infrage kommt: Auto, Bahn und Bus, passende Flughäfen auf beiden Seiten und die letzte Meile mit Taxi, Mietwagen oder Öffis. Sortiert wird nach der Zeit, die du hin und zurück wirklich unterwegs bist, oder nach den gesamten Kosten.

*SpeedBooking is a self-hosted, open source door-to-door travel planner that runs as a Home Assistant app. Enter two addresses and an appointment; it compares car, train, bus and flights including the first and last mile, and ranks them by total travel time or total cost, including the hotel. User interface in German.*

## Was die App macht

- **Nur vier Angaben:** Start, Ziel, Beginn und Ende des Termins.
- **Von Tür zu Tür:** mit Weg zum Flughafen, Parken, Check-in, Umsteigen und letzter Meile.
- **Übernachtung erkannt:** Geht es sich am selben Tag nicht aus, plant sie die Anreise am Vortag oder die Rückreise am nächsten Tag und sagt das dazu.
- **Kosten bis zum Schluss gerechnet:** Flüge, Kilometergeld, Taxi, Mietwagen und Hotel, für bis zu vier Reisende. Hotelpreise werden erst abgefragt, wenn du auf „Kosten“ umschaltest.
- **Hotel nach deinen Grenzen:** mit Höchstpreis und Mindestzahl an Sternen. Gibt es keines, sagt die App das.
- **Ehrlich bei Schätzungen:** Zeiten aus Fahr- und Flugplänen stehen ohne Zusatz, alles andere mit „ca.“. Bahnpreise sind immer geschätzt, dafür gibt es keine freie Quelle.
- **Läuft bei dir zu Hause:** kein Konto, keine Werbung, keine Statistik.

Buchen kann die App nicht.

## Installieren

1. In Home Assistant: Einstellungen → Apps → App Store → ⋮ → Repositorys.
2. Diese Adresse hinzufügen:
   ```
   https://github.com/DerKoller-eu/SpeedBooking
   ```
3. SpeedBooking auswählen, installieren und starten. „In Seitenleiste anzeigen“ einschalten.

Voraussetzung ist Home Assistant OS (oder Supervised) auf `aarch64` oder `amd64`.

Ein Schlüssel ist nicht nötig. Nur für **echte Flugzeiten, Flugpreise und Hotels** brauchst du ein kostenloses Konto bei [SerpApi](https://serpapi.com/) und trägst den Schlüssel in der App-Konfiguration ein. Mehr dazu in der [Anleitung](speedbooking/DOCS.md).

## Woher die Daten kommen

| Dienst | Wofür | Quellenangabe und Regeln |
|---|---|---|
| [Transitous](https://transitous.org/) | Adressen, Bahn, Bus, Öffis | [Quellen](https://transitous.org/sources/), [Regeln](https://transitous.org/api/): nur nicht kommerziell und Open Source |
| [OSRM bei FOSSGIS](https://routing.openstreetmap.de/about.html) | Fahrzeiten mit dem Auto | höchstens eine Abfrage pro Sekunde, keine starke Nutzung |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) | Kartendaten hinter beiden | © OpenStreetMap-Mitwirkende, ODbL |
| [SerpApi](https://serpapi.com/) (freiwillig) | Flüge und Hotels aus Google Flights und Google Hotels | eigenes Konto, [Bedingungen](https://serpapi.com/legal) |
| [OurAirports](https://ourairports.com/data/) | Liste der Flughäfen (Europa) | gemeinfrei, liegt der App bei |

Die App hält die Grenzen dieser Dienste ein, merkt sich Antworten und nennt die Quellen auf jeder Seite. Danke an alle, die sie betreiben.

## Datenschutz und Sicherheit

- Adressen gehen schon beim Tippen an Transitous, bei der Suche auch die Reisezeit. OSRM bekommt die Koordinaten. SerpApi erhält nur mit eingetragenem Schlüssel Flughäfen, Zielort und Datum und fragt damit Google Flights und Google Hotels ab, deine Adressen nicht. Alle sehen deine öffentliche IP-Adresse. Was sie speichern, steht in der [Anleitung](speedbooking/DOCS.md#datenschutz).
- Erreichbar ist die App über die Anmeldung von Home Assistant. Auf Wunsch gibt es einen zweiten Zugang [mit Passwort](speedbooking/DOCS.md#zugriff-von-außen), er ist ab Werk aus. Die App hat keinen Zugriff auf deine Geräte, Dateien oder die Home-Assistant-API.
- Zuletzt gesuchte Orte liegen nur in deinem Browser.

Sicherheitslücke gefunden? Siehe [SECURITY.md](SECURITY.md).

## Entwickeln und testen

```bash
cd speedbooking
npm ci
npm test            # Routensuche, Server, Schutz
npm run test:ui     # Oberfläche im iPhone-Format (einmal vorher: npx playwright install chromium)
npm start           # http://localhost:8099
```

Die Tests ersetzen alle fremden Dienste durch Nachbauten und brauchen kein Internet. GitHub führt sie bei jeder Änderung aus und baut dabei auch das Docker-Image.

## Lizenz

SpeedBooking steht unter der [GNU Affero General Public License 3.0](LICENSE) (nur Version 3). Du darfst die App nutzen, ändern und weitergeben. Wer eine geänderte Fassung weitergibt oder anderen über ein Netzwerk anbietet, muss deren Quellcode offenlegen. Für eine Nutzung zu anderen Bedingungen kann der Rechteinhaber eine eigene kommerzielle Lizenz vergeben. Damit das möglich bleibt, werden Code-Beiträge derzeit nur nach vorheriger Absprache angenommen. Fehlermeldungen und Ideen sind jederzeit willkommen.

Die Lizenz gilt für den Code, **nicht für die Dienste**. Vor einer kommerziellen Nutzung müssten sie geklärt oder ersetzt werden:

- **Transitous** schließt kommerzielle Nutzung aus. Ersatz: eigener Server mit [MOTIS](https://github.com/motis-project/motis) (Fahrplandaten je Quelle prüfen) oder ein bezahlter Dienst.
- **OSRM bei FOSSGIS** ist ein Gemeinschaftsserver ohne Garantie. Ersatz: eigener OSRM-Server oder ein bezahlter Dienst.
- **SerpApi** untersagt den Weiterverkauf des Dienstes ohne schriftliche Erlaubnis. Eine kommerzielle Nutzung vorher klären oder einen lizenzierten Flugdatenanbieter verwenden.

Mitgeliefert: Schriften Inter und Space Grotesk (SIL Open Font License, [Inter](speedbooking/frontend/fonts/OFL-Inter.txt), [Space Grotesk](speedbooking/frontend/fonts/OFL-SpaceGrotesk.txt)), Flughafenliste von OurAirports. Verwendete Bibliothek: Express (MIT).
