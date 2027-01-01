# SpeedBooking

Start, Ziel und Termin eingeben, „Beste Route suchen“ antippen. Die App vergleicht Auto, Bahn und Bus sowie Flüge und sortiert nach der Zeit von Tür zu Tür, hin und zurück. „Ablauf anzeigen“ öffnet die einzelnen Schritte.

Über den Ergebnissen schaltest du zwischen **Zeit** und **Kosten** um. Erst beim Umschalten auf Kosten werden sie berechnet und Hotels gesucht. Dort stellst du auch die Zahl der Reisenden ein, „Kosten anzeigen“ listet jeden Posten auf.

Zeiten mit „ca.“ sind berechnet oder geschätzt. Zeiten ohne Zusatz stammen aus Fahr- oder Flugplänen. Prüfe sie vor der Reise beim Anbieter.

## Echte Flüge und Hotels einschalten

Ohne Schlüssel zeigt die App unter der Rangliste nur, welche Flugstrecken sich lohnen könnten, und rechnet Hotels mit deinem Höchstpreis.

1. Kostenloses Konto auf [serpapi.com](https://serpapi.com/) anlegen und den Schlüssel („API Key“) kopieren.
2. In Home Assistant: Einstellungen → Apps → SpeedBooking → Konfiguration → SerpApi-Schlüssel.
3. Speichern und die App neu starten.

Eine Suche mit Flügen verbraucht meist zwei bis vier Abfragen, das erste Umschalten auf Kosten bei einer Übernachtung eine weitere. Zurückschalten und mehr Reisende verbrauchen nichts. Gleiche Suchen innerhalb von sechs Stunden kosten nichts. Nach „Suche abbrechen“ startet die App keine neuen Abfragen mehr, schon gestartete zählen trotzdem.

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

Nutzt du für den Tunnel eine andere App als die übliche Cloudflared-App, trage deren Hostnamen unter **Hostname der Tunnel-App** ein. Ob SpeedBooking sie findet, steht beim Start im Protokoll.

- Nach fünf falschen Passwörtern ist der Anschluss 15 Minuten gesperrt. Wer angemeldet ist, bleibt es. Browser, die schon einmal angemeldet waren, haben eigene fünf Versuche und werden von fremden Fehlversuchen nicht gesperrt.
- Die Anmeldung gilt 30 Tage je Browser. „Abmelden“ beendet sie in diesem Browser endgültig, auch nach einem Neustart der App. Ein neues Passwort meldet alle ab.
- Wer angemeldet ist, verbraucht deine SerpApi-Suchen mit. Gib das Passwort nur Leuten, denen du vertraust.
- Unter „Netzwerk“ brauchst du für den Tunnel nichts einzutragen. Ein Host-Port macht die App zusätzlich im Heimnetz erreichbar, dort aber unverschlüsselt.

## Einstellungen

| Einstellung | Bedeutung | Standard |
|---|---|---|
| Puffer vor dem Termin | So lange vor dem Beginn willst du am Ziel sein | 30 Minuten |
| Zeit am Flughafen | Vom Eintreffen im Terminal bis zum Abflug | 90 Minuten |
| Früheste Abfahrt | Müsstest du früher los, reist du am Vortag an | 05:00 |
| Passwort für Zugriff von außen | Öffnet Port 28650 mit Anmeldung, siehe oben | leer |
| Hostname der Tunnel-App | Nur dieser App glaubt SpeedBooking die Adresse eines Besuchers | `9074a9fa-cloudflared` |
| Späteste Heimkehr | Kämst du später an, fährst du am nächsten Tag zurück | 23:00 |
| Hotel, Höchstpreis | Je Nacht für ein Zimmer mit einer Person, 0 = kein Höchstpreis | 150 € |
| Hotel, Sterne | Mindestens so viele, 0 = egal | 3 |
| Kilometergeld | Eigenes Auto, deckt Maut und Parken ab | 0,50 € |
| Zuschlag je Mitfahrer | Je km ab dem zweiten Reisenden | 0,15 € |
| Bahn, geschätzter Preis | Je km. Mit Klimaticket, Vorteilscard oder BahnCard weniger eintragen | 0,20 € |

## So wird gerechnet

- **Auto:** Fahrzeit ohne Stau, dazu 15 Minuten Pause je 2,5 Stunden.
- **Bahn mit Auto:** von zu Hause direkt zum Bahnhof, höchstens 75 Minuten, dazu 5 Minuten zum Bahnsteig. Ein Umstieg weniger zählt bei der Auswahl wie 10 Minuten. Das Auto wird am selben Bahnhof abgeholt, an dem es steht. Gibt es dafür keine Verbindung, steht „mit Taxi“ im Titel. Ob Parkplätze frei sind, weiß die App nicht.
- **Flug:** 10 Minuten zwischen Parkplatz und Terminal, 20 Minuten nach der Landung. Zum Ziel bis 60 km Taxi, darüber Mietwagen, oder Öffis, wenn sie schneller sind.
- **Gesamtzeit:** Reisezeit beider Richtungen samt Wartezeit vor und nach dem Termin. Bei einer Übernachtung zählt die Nacht nicht mit, sie steht als Hinweis dabei.

### Kosten

- **Kosten** sind alle Ausgaben, hin und zurück für alle Reisenden. Reisezeit und Diäten zählen nicht dazu. Routen, bei denen ein Preis fehlt, stehen hinten.
- **Flüge:** Preise von Google Flights, Hin- und Rückflug einzeln, meist ohne Aufgabegepäck. Einen deutlich günstigeren Flug zu einer schlechteren Zeit zeigt die App in der Kostenansicht zusätzlich.
- **Bahn und Öffis:** Entfernung mal Preis je km. Das ist eine grobe Schätzung in der Nähe des Normalpreises, Spartickets sind oft viel billiger.
- **Taxi:** 5 € und 2,70 € je km. **Mietwagen:** 60 € je Tag und 0,12 € Sprit je km. Beides sind Annahmen.
- **Hotel:** gesucht wird einmal je Reise, für die Nächte, die die meisten Routen brauchen. Genommen wird das günstigste innerhalb von 5 km, sonst bis 15 km, ein Zimmer je Person. Liegt keines in deinen Grenzen, bleibt der Posten offen.

## Datenschutz

Die App läuft bei dir, braucht für die Suche aber fremde Dienste. Alle sehen dabei die öffentliche IP-Adresse deines Anschlusses.

- **Transitous** bekommt, was du ins Adressfeld tippst, und zwar schon während des Tippens ab drei Zeichen. Bei der Suche kommen Start, Ziel und Reisezeit als Koordinaten und Uhrzeit dazu. Laut [Datenschutzerklärung](https://transitous.org/privacy) speichert Transitous IP-Adresse, Zeit und vollständige Abfrage bis zu zwei Tage.
- **OSRM bei FOSSGIS** bekommt die Koordinaten von Start, Ziel, Flughäfen und Bahnhöfen für die Fahrzeiten und schreibt Abfragen in ein [Server-Protokoll](https://routing.openstreetmap.de/about.html).
- **SerpApi**, nur mit eingetragenem Schlüssel, bekommt Flughäfen, Datum und deinen Schlüssel, beim Berechnen der Kosten mit Übernachtung auch den Zielort, und fragt damit Google Flights und Google Hotels ab. Deine Adressen bekommt es nicht.

Zuletzt gesuchte Orte liegen nur in deinem Browser. Antworten der Dienste bleiben höchstens 24 Stunden im Arbeitsspeicher der App, deine Suche mit Start, Ziel und Termin bis zu 6 Stunden. Nach einem Neustart ist beides weg. Deine Adressen stehen nicht im Protokoll der App.

## Wenn etwas nicht klappt

„Dienste prüfen“ unten in der App fragt jeden Dienst einmal ab und zeigt, wer antwortet und welcher Fehler kommt. Das Ergebnis enthält weder deinen Schlüssel noch deine Adressen, du kannst also einen Screenshot davon weitergeben. Eine Flugsuche wird dabei nicht verbraucht.

## Grenzen

- Zum Schutz der Gratisdienste stellt die App in 24 Stunden höchstens 500 Fahrplanabfragen und 40 Abfragen für Flüge und Hotels. Das reicht für mindestens acht verschiedene Reisen mit Flügen, ohne Flüge für deutlich mehr. Ein Neustart setzt den Zähler zurück.
- Flughäfen sind derzeit nur für Europa hinterlegt.
- Fahrpläne reichen oft nur einige Wochen voraus.
- Fällt ein Dienst aus, rechnet die App mit den übrigen weiter und sagt, was fehlt.
