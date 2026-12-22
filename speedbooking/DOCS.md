# SpeedBooking

Start, Ziel und Termin eingeben, „Schnellste Route suchen“ antippen. Die App vergleicht Auto, Bahn und Bus sowie Flüge und sortiert nach der Zeit von Tür zu Tür, hin und zurück. „Ablauf anzeigen“ öffnet die einzelnen Schritte.

Zeiten mit „ca.“ sind berechnet oder geschätzt. Zeiten ohne Zusatz stammen aus Fahr- oder Flugplänen. Prüfe sie vor der Reise beim Anbieter.

## Echte Flugzeiten einschalten

Ohne Schlüssel zeigt die App unter der Rangliste nur, welche Flugstrecken sich lohnen könnten.

1. Kostenloses Konto auf [serpapi.com](https://serpapi.com/) anlegen und den Schlüssel („API Key“) kopieren.
2. In Home Assistant: Einstellungen → Apps → SpeedBooking → Konfiguration → SerpApi-Schlüssel.
3. Speichern und die App neu starten.

Eine Suche mit Flügen verbraucht meist zwei bis vier Abfragen. Gleiche Suchen innerhalb von sechs Stunden kosten nichts.

## Zugriff von außen

In der Seitenleiste von Home Assistant brauchst du kein Passwort. Zusätzlich kann die App über einen eigenen Port erreichbar sein, zum Beispiel über einen Cloudflare-Tunnel unter einer eigenen Adresse.

1. In der App-Konfiguration ein **Passwort für Zugriff von außen** eintragen, mindestens 12 Zeichen, am besten zufällig aus einem Passwortmanager. Speichern und die App neu starten. Ohne Passwort bleibt der Port geschlossen.
2. Auf der Info-Seite der App den **Hostnamen** ablesen. Er endet auf `-speedbooking`.
3. In der Cloudflared-App unter `additional_hosts` ergänzen und sie neu starten:
   ```yaml
   - hostname: speedbooking.example.com
     service: http://<Hostname der App>:28650
   ```
   Wird der Tunnel im Cloudflare-Dashboard verwaltet, dort einen öffentlichen Hostnamen mit demselben Ziel anlegen.

Verwende als Ziel den Hostnamen der App, nicht die IP-Adresse von Home Assistant. Nur dann erkennt die App einzelne Besucher und sperrt bei Fehlversuchen nicht alle gemeinsam.

- Nach fünf falschen Passwörtern ist der Anschluss 15 Minuten gesperrt. Wer angemeldet ist, bleibt es.
- Die Anmeldung gilt 30 Tage je Browser. Ein neues Passwort meldet alle ab.
- Wer angemeldet ist, verbraucht deine SerpApi-Suchen mit. Gib das Passwort nur Leuten, denen du vertraust.
- Unter „Netzwerk“ brauchst du für den Tunnel nichts einzutragen. Ein Host-Port macht die App zusätzlich im Heimnetz erreichbar, dort aber unverschlüsselt.

## Einstellungen

| Einstellung | Bedeutung | Standard |
|---|---|---|
| Puffer vor dem Termin | So lange vor dem Beginn willst du am Ziel sein | 30 Minuten |
| Zeit am Flughafen | Vom Eintreffen im Terminal bis zum Abflug | 90 Minuten |
| Früheste Abfahrt | Müsstest du früher los, reist du am Vortag an | 05:00 |
| Passwort für Zugriff von außen | Öffnet Port 28650 mit Anmeldung, siehe oben | leer |
| Späteste Heimkehr | Kämst du später an, fährst du am nächsten Tag zurück | 23:00 |

## So wird gerechnet

- **Auto:** Fahrzeit ohne Stau, dazu 15 Minuten Pause je 2,5 Stunden.
- **Flug:** 10 Minuten zwischen Parkplatz und Terminal, 20 Minuten nach der Landung. Zum Ziel bis 60 km Taxi, darüber Mietwagen, oder Öffis, wenn sie schneller sind.
- **Gesamtzeit:** Reisezeit beider Richtungen samt Wartezeit vor und nach dem Termin. Bei einer Übernachtung zählt die Nacht nicht mit, sie steht als Hinweis dabei.

## Datenschutz

Die App läuft bei dir, braucht für die Suche aber fremde Dienste. Alle sehen dabei die öffentliche IP-Adresse deines Anschlusses.

- **Transitous** bekommt, was du ins Adressfeld tippst, und zwar schon während des Tippens ab drei Zeichen. Bei der Suche kommen Start, Ziel und Reisezeit als Koordinaten und Uhrzeit dazu. Laut [Datenschutzerklärung](https://transitous.org/privacy) speichert Transitous IP-Adresse, Zeit und vollständige Abfrage bis zu zwei Tage.
- **OSRM bei FOSSGIS** bekommt die Koordinaten von Start, Ziel und Flughäfen für die Fahrzeiten und schreibt Abfragen in ein [Server-Protokoll](https://routing.openstreetmap.de/about.html).
- **SerpApi**, nur mit eingetragenem Schlüssel, bekommt Flughäfen, Datum und deinen Schlüssel und fragt damit Google Flights ab. Deine Adressen bekommt es nicht.

Zuletzt gesuchte Orte liegen nur in deinem Browser. Antworten der Dienste bleiben höchstens 24 Stunden im Arbeitsspeicher der App und sind nach einem Neustart weg. Deine Adressen stehen nicht im Protokoll der App.

## Wenn etwas nicht klappt

„Dienste prüfen“ unten in der App fragt jeden Dienst einmal ab und zeigt, wer antwortet und welcher Fehler kommt. Das Ergebnis enthält weder deinen Schlüssel noch deine Adressen, du kannst also einen Screenshot davon weitergeben. Eine Flugsuche wird dabei nicht verbraucht.

## Grenzen

- Zum Schutz der Gratisdienste stellt die App in 24 Stunden höchstens 500 Fahrplan- und 40 Flugabfragen. Das reicht für mindestens zehn verschiedene Reisen mit Flügen, ohne Flüge für deutlich mehr. Ein Neustart setzt den Zähler zurück.
- „Bahn mit Auto/Taxi zum Bahnhof“ kann hin und zurück verschiedene Bahnhöfe nutzen. Dann passt es nur, wenn dich jemand bringt oder du ein Taxi nimmst.
- Flughäfen sind derzeit nur für Europa hinterlegt.
- Fahrpläne reichen oft nur einige Wochen voraus.
- Fällt ein Dienst aus, rechnet die App mit den übrigen weiter und sagt, was fehlt.
