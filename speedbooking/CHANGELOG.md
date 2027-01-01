# Changelog

## 202701011832
- Neues Aussehen, gemeinsam mit Auto Logbook und Smarthome Ticket: blauer Kopfbereich statt Gelb, jede Route als eigene Karte, neue Schriften, neues Icon.
- Autostrecken sind grau, Wartezeiten hellgrau. Der Zeitbalken hat eine Kontur, damit auch helle Abschnitte zu sehen sind.
- Sehr große Schrift: Lange Überschriften und Zeitangaben brechen um und laufen nicht mehr aus der Seite.

## 202701011747
- Sicherheit: Nur noch die Cloudflared-App darf sagen, von welcher Adresse ein Besucher kommt. Bisher glaubte SpeedBooking das jeder App in Home Assistant. Verwendest du eine andere Tunnel-App, trage ihren Hostnamen in der neuen Einstellung „Hostname der Tunnel-App“ ein.

## 202701011738
- Sicherheit: „Abmelden“ gilt jetzt auch nach einem Neustart der App. Vorher hätte eine zuvor kopierte Anmeldung danach wieder funktioniert.
- Sicherheit: Ein neues Passwort macht auch die Kennzeichen bekannter Browser ungültig. Wer nur das alte Passwort kennt, hat damit keine zusätzlichen Versuche mehr. Nach diesem Update erhält dein Browser sein Kennzeichen bei der nächsten Anmeldung neu, du bleibst angemeldet.

## 202612311200
- Bei großer Schrift wird nichts mehr abgeschnitten: „Reisende“ rutscht unter den Schalter „Zeit / Kosten“, Datum und Uhrzeit bleiben ganz lesbar.
- Die Zeitbalken zeigen Symbole für Auto, Bahn, Flug, Taxi, Fußweg und Warten, sobald ein Abschnitt breit genug ist. Die Legende steht jetzt über den Routen.
- Neu: „Suche abbrechen“. Danach fragt die App keine Dienste mehr neu ab. Scheitert eine Suche oder brichst du sie ab, bleibt das vorige Ergebnis stehen.

## 202612231300
- Mit dem Auto geht es direkt zum passenden Bahnhof. Die App lässt dich nicht mehr unterwegs in Bus oder S-Bahn umsteigen, wenn du gleich weiterfahren kannst.
- Das eigene Auto steht hin und zurück am selben Bahnhof. Gibt es dafür keine Verbindung, rechnet die App mit dem Taxi und sagt das im Titel.
- Vom Start zum Bahnhof sind jetzt bis zu 75 Minuten Autofahrt möglich statt 30. So kommen auch größere Bahnhöfe infrage.

## 202612231200
- Kosten werden erst berechnet, wenn du auf „Kosten“ umschaltest, und je Suche nur einmal. Vorher sucht die App keine Hotels und spart so Abfragen.
- Der Stundensatz für die Reisezeit und die Diäten sind weg. Es zählen nur noch Einkaufspreise und das Kilometergeld.

## 202612231000
Zweite Iteration: Kosten.

- Neu: Jede Route zeigt, was sie kostet. Mit „Zeit“ und „Kosten“ sortierst du um, „Kosten anzeigen“ listet alles auf: Flüge, Kilometergeld, Taxi, Mietwagen, Bahn, Hotel, Diäten und den Wert der Reisezeit.
- Neu: Bei Übernachtungen sucht die App ein Hotel mit deinem Höchstpreis und deiner Mindestzahl an Sternen. Gibt es keines, sagt sie das und nimmt kein teureres.
- Neu: bis zu vier Reisende. Zeigt auch deutlich günstigere Flüge zu schlechteren Zeiten.
- Bei Terminen über mehrere Tage zählt jede Nacht am Ziel.
- Bahnpreise sind immer eine grobe Schätzung, dafür gibt es keine freie Quelle.
- Wer viele falsche Passwörter schickt, kann Browser nicht mehr aussperren, die schon einmal angemeldet waren.

## 202612230130

- Der Cloudflare-Zusatz Rocket Loader lässt das Skript der App in Ruhe. Sonst könnte er die Seite hinter dem Tunnel lahmlegen.

## 202612230115
Zugriff von außerhalb Home Assistant.

- Neu: eigener Port 28650 mit Passwort, zum Beispiel für einen Cloudflare-Tunnel. Er bleibt geschlossen, bis in der App-Konfiguration ein Passwort mit mindestens 12 Zeichen steht. In der Seitenleiste ändert sich nichts.
- Datum und Uhrzeit stehen am iPhone mittig im Feld.
- Die Dauer neben Hin und Zurück passt jetzt zu den Uhrzeiten. Jede mitgezählte Wartezeit steht darunter, auch wenn sie kurz ist.

## 202612230005
Erster Abgleich mit den echten Diensten.

- Umstiege stehen als ein Schritt im Ablauf, Taxi- und Autofahrten zum Bahnhof nennen ihr Ziel.
- Jede Adresse erscheint nur noch einmal in den Vorschlägen.

## 202612222350
Ergebnis der ersten Sicherheitsprüfung.

- Weiterleitungen fremder Dienste werden abgelehnt, damit Schlüssel und Adressen nie bei einem anderen Server landen.
- Tageslimit für Fahrplan- und Flugabfragen, Obergrenze für die Größe von Antworten.
- Unerwartete Antworten eines Dienstes bringen die Suche nicht mehr zum Absturz.
- Anleitung mit Datenschutzteil: welcher Dienst was bekommt.

## 202612222340
- Neu: „Dienste prüfen“ zeigt, welcher Dienst antwortet und welcher Fehler kommt. Ohne Schlüssel und Adressen, zum Weitergeben geeignet.

## 202612222230
Erste Version.

- Start, Ziel und Termin eingeben, die App sucht Auto, Bahn und Öffis, passende Flughäfen und die letzte Meile und sortiert nach der Gesamtzeit von Tür zu Tür.
- Anreise am Vortag oder Rückreise am nächsten Tag, wenn es sich am selben Tag nicht ausgeht.
- Echte Flugzeiten mit eigenem SerpApi-Schlüssel. Ohne Schlüssel zeigt die App mögliche Flugstrecken als Schätzung.
