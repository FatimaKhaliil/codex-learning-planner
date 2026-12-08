# Security Audit – Ergebnisse und Bewertung

Datum: 08.12.2026
Projekt: codex-learning-planner
Untersuchung: Aufgabe 07 – Security

## Untersuchungsmethode

Befehl: npm audit --omit=dev
Untersuchungsgegenstand: npm-Produktionsabhängigkeiten
Ergebnisformat: JSON
Audit-Exit-Code: 1

## Ergebnisse

Insgesamt meldet npm audit fünf betroffene Pakete:
- 4 High
- 1 Critical

Direkt gemeldete Schwachstellen:
- @grpc/grpc-js 1.9.16: High
- websocket-driver 0.7.5: Critical

Weitere betroffene Pakete:
- @firebase/firestore
- @firebase/firestore-compat
- firebase

Diese weiteren Meldungen entstehen durch
Abhängigkeitsbeziehungen.

## Abhängigkeitspfade

firebase 13.0.0
  -> @firebase/firestore 4.18.0
  -> @grpc/grpc-js 1.9.16

firebase 13.0.0
  -> @firebase/database 1.1.5
  -> faye-websocket 0.11.4
  -> websocket-driver 0.7.5

## Bewertung und Grenzen

Die Ergebnisse zeigen bekannte Sicherheitsmeldungen
innerhalb der installierten Abhängigkeiten.

Aus npm audit allein lässt sich nicht ableiten,
ob die betroffenen Funktionen im Browser tatsächlich
ausgeführt werden oder über die Anwendung angreifbar sind.

Eine Laufzeit- oder Exploit-Prüfung wurde nicht durchgeführt.
Das tatsächliche Anwendungsrisiko bleibt daher offen.

## Maßnahmen

Es wurden keine automatischen Änderungen durchgeführt.

npm audit schlägt für einen Teil der Meldungen
einen potenziell inkompatiblen Firebase-Versionswechsel vor.

Vor einem Update sind Kompatibilität, Laufzeitrelevanz
und Regressionstests zu prüfen.

## Reproduktion

npm audit --omit=dev

Originalbericht:
docs/verification/aufgabe-07-security-2026-12-08/npm-audit-production.json
