# SpeedBooking

Start, Ziel und Termin eingeben, „Schnellste Route suchen“ antippen. Die App vergleicht Auto, Bahn und Bus sowie Flüge und sortiert nach der Zeit von Tür zu Tür, hin und zurück. „Ablauf anzeigen“ öffnet die einzelnen Schritte.

Zeiten mit „ca.“ sind berechnet oder geschätzt. Zeiten ohne Zusatz stammen aus Fahr- oder Flugplänen. Prüfe sie vor der Reise beim Anbieter.

## Echte Flugzeiten einschalten

Ohne Schlüssel zeigt die App unter der Rangliste nur, welche Flugstrecken sich lohnen könnten.

1. Kostenloses Konto auf [serpapi.com](https://serpapi.com/) anlegen und den Schlüssel („API Key“) kopieren.
2. In Home Assistant: Einstellungen → Apps → SpeedBooking → Konfiguration → SerpApi-Schlüssel.
3. Speichern und die App neu starten.

Eine Suche mit Flügen verbraucht meist zwei bis vier Abfragen. Gleiche Suchen innerhalb von sechs Stunden kosten nichts.

## Einstellungen

| Einstellung | Bedeutung | Standard |
|---|---|---|
| Puffer vor dem Termin | So lange vor dem Beginn willst du am Ziel sein | 30 Minuten |
| Zeit am Flughafen | Vom Eintreffen im Terminal bis zum Abflug | 90 Minuten |
| Früheste Abfahrt | Müsstest du früher los, reist du am Vortag an | 05:00 |
| Späteste Heimkehr | Kämst du später an, fährst du am nächsten Tag zurück | 23:00 |

## So wird gerechnet

- **Auto:** Fahrzeit ohne Stau, dazu 15 Minuten Pause je 2,5 Stunden.
- **Flug:** 10 Minuten zwischen Parkplatz und Terminal, 20 Minuten nach der Landung. Zum Ziel bis 60 km Taxi, darüber Mietwagen, oder Öffis, wenn sie schneller sind.
- **Gesamtzeit:** Reisezeit beider Richtungen samt Wartezeit vor und nach dem Termin. Bei einer Übernachtung zählt die Nacht nicht mit, sie steht als Hinweis dabei.

## Wenn etwas nicht klappt

„Dienste prüfen“ unten in der App fragt jeden Dienst einmal ab und zeigt, wer antwortet und welcher Fehler kommt. Das Ergebnis enthält weder deinen Schlüssel noch deine Adressen, du kannst also einen Screenshot davon weitergeben. Eine Flugsuche wird dabei nicht verbraucht.

## Grenzen

- Flughäfen sind derzeit nur für Europa hinterlegt.
- Fahrpläne reichen oft nur einige Wochen voraus.
- Fällt ein Dienst aus, rechnet die App mit den übrigen weiter und sagt, was fehlt.
