# Sicherheit

Bitte melde Sicherheitslücken nicht als öffentliches Issue, sondern vertraulich über
[Security → Report a vulnerability](https://github.com/DerKoller-eu/SpeedBooking/security/advisories/new).
Unterstützt wird jeweils die neueste Version.

## So ist die App geschützt

- Nur der Ingress-Proxy von Home Assistant darf sich verbinden, geprüft wird die echte Absenderadresse.
- Der Zugriff von außen hat einen eigenen Port, der erst mit einem Passwort ab 12 Zeichen öffnet. Anmeldung mit signiertem Cookie (HttpOnly, SameSite, bei HTTPS Secure), Sperre nach fünf Fehlversuchen je Anschluss und hundert insgesamt in 15 Minuten. Browser, die schon einmal angemeldet waren, tragen ein signiertes Kennzeichen und zählen für sich, damit fremde Fehlversuche sie nicht aussperren. Das Kennzeichen allein öffnet nichts und verfällt mit einem neuen Passwort. Abmeldungen gelten auch nach einem Neustart. Die Besucheradresse aus dem Cloudflare-Header zählt nur, wenn die Anfrage von der Tunnel-App selbst kommt, nicht von anderen Apps.
- Keine Rechte für die Home-Assistant-API, den Supervisor, Ordner oder Geräte. Der Server gibt Root-Rechte nach dem Lesen der Optionen ab.
- Eingaben werden im Server geprüft, Texte fremder Dienste nie als HTML eingefügt. Eine strenge Content Security Policy verbietet fremde Skripte.
- Der SerpApi-Schlüssel bleibt im Server. Er steht weder in Antworten noch im Protokoll.
- Begrenzte Zahl an Anfragen je Minute und Tag, feste Zieladressen für alle Dienste, keine Weiterleitungen, begrenzte Antwortgröße.
- Eine einzige Laufzeit-Bibliothek (Express), feste Versionen, wöchentliche Prüfung durch Dependabot.
