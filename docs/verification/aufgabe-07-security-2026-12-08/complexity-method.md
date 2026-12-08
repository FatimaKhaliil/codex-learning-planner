# Code Complexity – Messmethodik

Datum: 08.12.2026
Projekt: codex-learning-planner
Untersuchung: Aufgabe 07 – Codequalität

## Werkzeug

Skript: scripts/measure-complexity.cjs
Paket: @typescript/typescript6, Version 6.0.2
Intern gemeldete Compiler-Version: 6.0.3
Methode: Statische Analyse des TypeScript-AST

## Untersuchungsumfang

Analysiert werden alle .ts- und .tsx-Dateien unter src/.
Deklarationsdateien (.d.ts) werden ausgeschlossen.
Funktionen ohne Funktionskörper werden nicht gezählt.

## Berechnung

Jede Funktion beginnt mit CC = 1.

Jeweils +1 für:
- if
- for, for-in, for-of, while, do-while
- catch
- bedingte Ausdrücke (?:)
- case-Klauseln
- logische Operatoren &&, || und ??

Verschachtelte Funktionen werden getrennt analysiert.
Bedingte JSX-Ausdrücke werden mitgezählt.

## Ergebnisse

Analysierte Dateien: 28
Analysierte Funktionen: 215
Durchschnittliche CC: 2.95
Maximale CC: 45
Funktionen mit CC > 10: 12

Höchster Wert:
src/tasks/TaskWorkspace.tsx, Zeile 19, CC = 45

## Grenzen

Es handelt sich um eine projektspezifische
Cyclomatic-Complexity-Operationalisierung,
nicht um einen offiziellen ESLint-Messwert.

Der Grenzwert CC > 10 dient hier zur Priorisierung
der manuellen Überprüfung und ist kein Nachweis
eines Qualitätsmangels.

Die Ergebnisse belegen weder automatisch schlechte
Wartbarkeit noch die Einhaltung von Clean Code oder SOLID.
Diese Aspekte benötigen zusätzliche Untersuchungen.

## Reproduktion

node scripts/measure-complexity.cjs

Ergebnisdatei:
docs/verification/aufgabe-07-security-2026-12-08/complexity-results.txt
