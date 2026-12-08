# Production-Bundle-Analyse – Sicherheitsbewertung

Datum: 08.12.2026
Projekt: codex-learning-planner
Untersuchung: Aufgabe 07 – Security

## Ziel

Untersucht wird, ob die durch npm audit
identifizierten Abhängigkeiten in den Source Maps
des Browser-Produktionsbundles erscheinen.

## Methode

1. npm run build -- --sourcemap
2. Untersuchung der sources-Einträge aller
   erzeugten JavaScript-Source-Maps unter dist/assets/.
3. Suche nach den betroffenen Paketnamen.

## Ergebnisse

Untersuchte Source Maps: 4
Quellmodul-Referenzen insgesamt: 55

@firebase/firestore:
Zwei passende Quellmodul-Referenzen.

Keine passenden Referenzen für:
- @grpc/grpc-js
- websocket-driver
- faye-websocket
- @firebase/database

## Interpretation

Der npm-Audit-Bericht meldet fünf betroffene
Pakete in der Produktions-Abhängigkeitsstruktur.

Die Source-Map-Analyse ergab dagegen keine
direkten Treffer für die beiden unmittelbar
mit Sicherheitsmeldungen verbundenen Pakete
@grpc/grpc-js und websocket-driver.

Diese Beobachtung deutet darauf hin, dass
die betreffenden Pakete nicht als eigenständige
Quellmodule in den untersuchten Browser-Bundles
enthalten sind.

## Grenzen

Source Maps bilden nicht zwangsläufig jede
eingebundene Implementierung eindeutig ab.

Das Fehlen eines Paketnamens beweist nicht,
dass sämtliche betroffenen Codepfade ausgeschlossen
oder sämtliche Sicherheitsrisiken beseitigt sind.

Eine dynamische Sicherheitsprüfung wurde nicht
durchgeführt. Die tatsächliche Ausnutzbarkeit
der gemeldeten Schwachstellen bleibt ungeklärt.

## Reproduktion

npm run build -- --sourcemap

Gespeicherte Auswertung:
docs/verification/aufgabe-07-security-2026-12-08/bundle-sourcemap-results.json

Die Source Maps selbst werden nicht veröffentlicht.
