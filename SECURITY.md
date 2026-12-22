# Sicherheit

Bitte melde Sicherheitslücken nicht als öffentliches Issue, sondern vertraulich über
[Security → Report a vulnerability](https://github.com/DerKoller-eu/SpeedBooking/security/advisories/new).
Unterstützt wird jeweils die neueste Version.

## So ist die App geschützt

- Nur der Ingress-Proxy von Home Assistant darf sich verbinden, geprüft wird die echte Absenderadresse. Kein eigener Port.
- Keine Rechte für die Home-Assistant-API, den Supervisor, Ordner oder Geräte. Der Server gibt Root-Rechte nach dem Lesen der Optionen ab.
- Eingaben werden im Server geprüft, Texte fremder Dienste nie als HTML eingefügt. Eine strenge Content Security Policy verbietet fremde Skripte.
- Der SerpApi-Schlüssel bleibt im Server. Er steht weder in Antworten noch im Protokoll.
- Begrenzte Zahl an Anfragen je Minute und Tag, feste Zieladressen für alle Dienste, keine Weiterleitungen, begrenzte Antwortgröße.
- Eine einzige Laufzeit-Bibliothek (Express), feste Versionen, wöchentliche Prüfung durch Dependabot.
