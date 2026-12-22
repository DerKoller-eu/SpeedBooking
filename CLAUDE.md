# SpeedBooking

Dieses Repo ist öffentlich. Keine Schlüssel, Tokens, Adressen oder persönlichen Daten hineinschreiben, auch nicht in Tests oder Beispiele.

## Bei jeder Iteration

1. Für jede neue Funktion und jeden behobenen Fehler einen Test ergänzen.
2. `cd speedbooking && npm ci && npm run check && npm test && npm run test:ui`. Alles muss grün sein.
   Mit `SCREENSHOTS=<Ordner> npm run test:ui` entstehen Bilder der Oberfläche. Ansehen, wenn sich die Oberfläche ändert.
3. `version` in `speedbooking/config.yaml` erhöhen (Format `YYYYMMDDHHMM`) und einen Eintrag mit derselben Nummer in
   `speedbooking/CHANGELOG.md` schreiben. Ohne neue Version bietet Home Assistant kein Update an.
4. Erst dann auf `main` pushen und dort die GitHub Action „Tests“ abwarten. Sie baut zusätzlich das Docker-Image.

## Aufbau (`speedbooking/`)

- `backend/planner.js`: Routensuche und Rangliste. Kennt weder Netz noch Oberfläche, alle Annahmen stehen in `DEFAULTS`.
- `backend/costs.js`: Kosten je Route und Hotelwahl, alle Sätze in `COSTS`. Jeder Posten besteht aus einem Anteil für die Gruppe und einem je Person,
  damit die Oberfläche für mehr Reisende ohne neue Suche rechnet.
  Gerechnet und nach Hotels gesucht wird erst bei `/api/costs`, nie schon bei `/api/plan`. Ein Test wacht darüber.
- `backend/sources.js`: einziger Zugang zu fremden Diensten, mit Zwischenspeicher und Abfragegrenzen.
- `backend/input.js`: prüft Optionen und Eingaben. `backend/server.js`: HTTP, Schutz, Ingress.
- `backend/access.js`: Zugang von außen (Port 28650) mit Passwort, Cookie und Sperre. Der Ingress-Zugang (8099) läuft als eigener
  Eingang daran vorbei. Beide teilen sich in `server.js` dieselbe App. Neue Routen gehören dorthin, nie direkt an einen Eingang.
- `backend/time.js`: Zeitzonen. Gerechnet wird in UTC, angezeigt in Ortszeit.
- `frontend/`: ohne Framework und Build-Schritt. Relative Adressen verwenden (Ingress), kein `innerHTML`, keine Inline-Styles (CSP).
- `test/helpers.js`: Nachbauten aller Dienste. Tests greifen nie auf echte Dienste zu.

## Regeln der Dienste

- Transitous: nicht kommerziell, Open Source, User-Agent mit Kontakt, Quellen sichtbar verlinken, ab 720 Abfragen in 24 Stunden vorher melden.
- OSRM bei FOSSGIS: höchstens eine Abfrage pro Sekunde.
- SerpApi: 250 Suchen im Monat frei. Eine Reise braucht zwei bis vier für Flüge und höchstens eine für Hotels, wenn jemand die Kosten sehen will. An SerpApi geht nur der Ort, nie die Adresse.

Die App braucht keine Rechte in Home Assistant (`homeassistant_api`, `map`), und Port 28650 bleibt in `config.yaml` auf `null`. Ein Test wacht darüber.
Code-Beiträge anderer nur nach Absprache annehmen, damit eine zweite, kommerzielle Lizenz möglich bleibt.
