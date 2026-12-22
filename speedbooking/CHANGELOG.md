# Changelog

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
