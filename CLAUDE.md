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

## Design

Gemeinsames Schema aller Apps, hell und dunkel. Farben stehen als CSS-Variablen in `speedbooking/frontend/style.css`, nie als feste Werte im Markup.

- **Blau** `#1554AD` mit weißer Schrift (gedrückt `#104289`) zeigt, wo man ist: Kopfbereich mit App-Name, aktiver Reiter, Links.
  Als Text: hell `#1554AD` auf Tönung `#E3EDFB`, dunkel `#9DC3F8` auf `#122B4D`.
- **Hauptknopf** immer in Schriftfarbe gefüllt, nie in Blau.
- **Hell**: Grund `#F3F4F5`, Karte `#FFFFFF`, vertieft `#E7E9EC`, Schrift und Kontur `#17181B`, Nebentext `#5A5E66`, Trennlinie `#DADCE0`.
  **Dunkel**: Grund `#0F1012`, Karte `#1B1D20`, Kontur `#7B8089`, Schrift `#F2F3F5`, Nebentext `#A3A8B0`, Trennlinie `#34373C`.
- **Status**, immer mit Wort: erledigt `#3F6B2A` auf `#E6F0DF`, bald `#A63A08` auf `#FDEADB`, defekt/fällig/löschen `#B00018` auf `#FBE3E6`.
  Dunkel: `#8FC274` auf `#1F2E18`, `#FF9A66` auf `#3D2113`, `#FF8A96` auf `#43141B`.
- **Schrift**: Space Grotesk 700 für Überschriften und große Zahlen, Inter 400/600 für alles andere, nie unter 14 px. Beide liegen in der App, nichts von Google laden.
- **Form**: Kontur 1,5 px, Ecken 4 px, Abstände 4/8/12/16/24/32 px, Tippflächen ab 44 px, Schatten nur bei Menüs über dem Inhalt.
- **App-Icon**: weiße Linien ohne Füllung auf flächigem Blau, Motiv in den mittleren 69 % der Kante, Linie 34 px bei 1024 px, runde Enden,
  PNG quadratisch und randlos. Motiv: Abbiegepfeil.
- Kontrast von Text mindestens 4,5 : 1.
- **Streckenfarben**: Auto grau `#5A5E66` (dunkel `#A3A8B0`), damit es nicht wie das App-Blau wirkt. Warten `#DADCE0` (dunkel `#34373C`),
  deshalb hat der Balken eine Kontur. Keine Strecke wird blau, ein Test wacht darüber.

## Regeln der Dienste

- Transitous: nicht kommerziell, Open Source, User-Agent mit Kontakt, Quellen sichtbar verlinken, ab 720 Abfragen in 24 Stunden vorher melden.
- OSRM bei FOSSGIS: höchstens eine Abfrage pro Sekunde.
- SerpApi: 250 Suchen im Monat frei. Eine Reise braucht zwei bis vier für Flüge und höchstens eine für Hotels, wenn jemand die Kosten sehen will. An SerpApi geht nur der Ort, nie die Adresse.

Die App braucht keine Rechte in Home Assistant (`homeassistant_api`, `map`), und Port 28650 bleibt in `config.yaml` auf `null`. Ein Test wacht darüber.
Code-Beiträge anderer nur nach Absprache annehmen, damit eine zweite, kommerzielle Lizenz möglich bleibt.
