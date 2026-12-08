# Aufgabe 07 – Firestore-Reaktionszeiten und datenbezogene Skalierbarkeit

## Stand und Abgrenzung

**Vorbereitung eines Messinstruments, keine durchgeführte Messreihe.** Es wurden keine 150 Emulator-Messungen, Testkonten oder wissenschaftlichen Latenzwerte erzeugt. Die nachfolgend genannten Prüfungen betreffen statische Typprüfung und isolierte Tests mit Test-Doubles. Die spätere echte SDK-/Emulatorintegration ist offen. Die bestehenden 19 manuellen Prüfungen und D0-Daten werden nicht verändert.

- Repository: `FatimaKhaliil/codex-learning-planner`.
- Bestehender Remote-Branch: `eval/aufgabe-07-security-codequality-2026-12-08`; nach sauberem Start lokal von `FETCH_HEAD` bereitgestellt.
- Ausgangscommit: `b5b406508209876640caa6ae1fbdb7ea87d5f526`.
- Keine Änderungen an `src/`, Firestore-Regeln, Projekt-/Paketkonfiguration oder bestehenden Evaluationsnachweisen. Keine Optimierung der Anwendung und keine neue Abhängigkeit.
- Kein Commit, Push, Merge oder Deployment.

## Forschungsfrage und Messgegenstand

Untersucht wird, wie sich die Dauer vorhandener Repository-Operationen bei 10, 100 und 500 Aufgaben **pro synthetischem Konto** unter kontrollierten lokalen Bedingungen verändert. Das Skript importiert unverändert `createTaskRepository` aus `src/tasks/repository.ts`. Es misst die gesamte asynchrone Repository-Methode einschließlich SDK-/Transportanteilen, Normalisierung und beim Erstellen der vorhandenen Transaktion. Kleine synchrone Sicherheitsguards des Messadapters liegen ebenfalls innerhalb dieses Aufrufs.

Unter Node wählt das installierte Firebase-Paket den **Node-/gRPC-Transport**. Die React-Anwendung im Browser verwendet einen anderen SDK-Transport. Die Ergebnisse sind deshalb weder reine Firestore-Serverzeiten noch Browser-, Render- oder Endnutzer-Reaktionszeiten. CREATE enthält den Existenz-Read und gegebenenfalls SDK-interne Transaktionswiederholungen. Das Skript fügt keine automatischen Wiederholungen fehlgeschlagener Messversuche hinzu.

Die Untersuchung behandelt Datenmengenwachstum im vorhandenen Datenzugriff. Sie belegt keine produktive Cloud-Skalierbarkeit, Nutzerkapazität oder Unterstützung einer Million Nutzer. Eine solche Kapazitätsanalyse bleibt eine separate theoretische Untersuchung mit expliziten Annahmen.

## Festgelegtes Messdesign

| Faktor | Festlegung |
| --- | --- |
| Dokumentanzahl vor jedem Versuch | 10, 100, 500 |
| Operationen | CREATE, READ_FIRST_PAGE, UPDATE, DELETE, READ_ALL |
| Wiederholungen | 10 je Kombination |
| Geplante Einzelmessungen | 3 × 5 × 10 = **150** |
| Reihenfolge | Datenmengen aufsteigend; Operationen in obiger Reihenfolge; Wiederholungen 1–10 |
| Aufwärmen | Ein vollständiger Zyklus der fünf Operationen je Datenmenge: 15 geplante, ungemessene Aufwärmversuche, separat protokolliert |
| Uhr | `performance.now()` aus `node:perf_hooks`; Differenz in Millisekunden |
| Parallelität | Keine parallelen Versuche oder Wiederherstellungsoperationen |
| Datensätze | Deterministische IDs `benchmark-base-0001` usw.; gleiche synthetische Fachfelder, Status Offen, Fälligkeit `2030-01-15` |

Aufwärmen, Kontoanlage, Datensatzerstellung, Emulatorproben, Ausgangsdatenprüfung, Verifikation, Wiederherstellung, Ergebnisspeicherung und Bereinigung werden **außerhalb** der Zeitmessung ausgeführt. Vor **jedem** Aufwärm- und Messversuch wird der vollständige Bestand geprüft und nötigenfalls auf die Ausgangsdaten zurückgeführt. Unmittelbar vor Beginn erfolgt erneut die Sicherheitsprüfung.

| Operation | Zeitfenster | Prüfung nach Timerstopp und Wiederherstellung |
| --- | --- | --- |
| CREATE | `repository.create` eines zusätzlichen festen Probe-Dokuments | N+1 Aufgaben, erwartete IDs und alle Fachfelder; Probe anschließend entfernen, wieder N |
| READ_FIRST_PAGE | Ein `repository.list()`-Aufruf | Genau min(N, 50) korrekte, geordnete Aufgaben und passendes `hasMore`; vollständiger Bestand unverändert |
| UPDATE | `repository.update` einer vorhandenen Baseline-Aufgabe | Geänderte Fachfelder korrekt, übrige Aufgaben und Anzahl N unverändert; ursprüngliche Felder wiederherstellen |
| DELETE | `repository.remove` einer vorhandenen Baseline-Aufgabe | Ziel fehlt, N−1 korrekte Aufgaben verbleiben; Ziel mit gleicher ID und gleichen Fachfeldern wieder anlegen |
| READ_ALL | Sequenz der tatsächlichen `repository.list(cursor)`-Aufrufe samt notwendiger Schleifen-/Ergebnisbuchführung | Vollständige IDs/Felder und Reihenfolge, keine Duplikate, korrekte Cursor und unveränderte N Aufgaben |

Die Baseline bedeutet gleiche IDs, Anzahl und Fachfelder des `Task`-Modells. Serverzeitstempel werden bei Writes entsprechend der unveränderten Implementierung neu gesetzt; es wird kein byteidentischer Datenbankzustand behauptet. Alle Fälligkeiten sind identisch, sodass die bestehende Sortierung nach Dokument-ID bewusst mitgeprüft wird.

### Paginierung und Zähler

Das aktuelle Repository setzt `hasMore = snapshot.size === 50`. Bei einem exakten Vielfachen von 50 wird daher eine weitere leere Seite gelesen. Das Skript verlangt vor dem Start `TASK_PAGE_SIZE === 50` und erwartet für READ_ALL:

| N | Nichtleere Seiten | Leere Abschlussseite | Gesamte Seitenabrufe | Gelesene Dokumente |
| --- | --- | --- | --- | --- |
| 10 | 1 | 0 | 1 | 10 |
| 100 | 2 | 1 | 3 | 100 |
| 500 | 10 | 1 | 11 | 500 |

READ_FIRST_PAGE hat immer einen Seitenabruf und liest 10/50/50 Dokumente. Die Zähler beziehen sich nur auf den gemessenen logischen Repository-Lesevorgang. Sie sind **keine Firestore-Abrechnungszähler**: Vorbereitung, Kontrollreads, CREATE-Transaktionsreads und interne Netz-/Transaktionswiederholungen sind darin nicht enthalten. Duplikate werden nach der Zeitmessung als Fehler erkannt und nicht durch eine Map stillschweigend entfernt.

## Sicherheit und Trennung von D0

Es werden ausschließlich feste Werte verwendet:

- Projekt `demo-learning-planner`.
- Auth `http://127.0.0.1:9099`.
- Firestore `127.0.0.1:8081`.
- Emulator Hub `http://127.0.0.1:4400`, erforderlich für die vorhandene Identitäts-/Portprüfung.

Vor dem Start und außerhalb jedes Messfensters prüft der vorhandene rein lesende Emulator-Vorlauf Auth-Bereitschaft, Demo-Konfiguration, Firestore-Coverage-Endpunkt und Hub-Registrierung. Kein `.env`-Lader und kein Zugriff auf `.env.local`, D0-Kontodateien oder das D0-Manifest.

Für jede Datenmenge entsteht ein neues synthetisches Konto mit zufälliger Run-UUID, UID `e07-perf-<UUID>-n<N>` und Adresse unter `example.test`. Kontoanlage und Löschung verwenden ausschließlich projektbezogene lokale Auth-Verwaltungsendpunkte. Diese Einrichtung ist kein gemessener CRUD-Vorgang. Danach erfolgt ein echter SDK-Login. Audience, Issuer und UID des Tokens müssen zum Demo-Projekt und reservierten Konto passen, bevor Firestore genutzt wird. Ein falsch gestarteter Auth-Emulator darf kein Konto in einem anderen Projektnamensraum anlegen.

Die gemessenen Datenoperationen verwenden regulär authentifizierte Client-SDK-Aufrufe und die vorhandenen Rules. Unmittelbar vor jedem Repositoryzugriff werden App-/Emulator-/Kontobindung synchron geprüft. Konto-UID und Bereinigungsberechtigung sind prozesslokal reserviert; ein bereits vorhandenes Konto oder ein fehlgeschlagener Kollisionscheck berechtigt nicht zur Löschung. Es gibt keinen globalen Emulator- oder Projektreset. Alle Taskpfade sind an das eigene frische Konto gebunden; D0 und andere Konten sind außerhalb dieses Scopes.

Passwörter und Tokens bleiben ausschließlich im Arbeitsspeicher. Logs/Ergebnisdateien enthalten keine solchen Werte, E-Mail-Adressen oder Request-/Response-Inhalte. Nur synthetische Konto-UIDs stehen zur Nachvollziehbarkeit einer gegebenenfalls unvollständigen Bereinigung im Run-Manifest.

Native Verwaltungsanfragen verwenden direkte IPv4-Loopbackverbindungen ohne Redirects oder Proxy-Fallback. Da der Node-SDK zusätzlich gRPC verwendet, bricht das Skript bei Proxykonfiguration ohne ausdrücklich passenden Loopback-Bypass ab, statt Proxywerte zu ändern oder auszugeben. Für das installierte `grpc-js` ist ein exakter `127.0.0.1`-Eintrag in der wirksamen `no_grpc_proxy`-/`no_proxy`-Liste nötig; `*`, ein Eintrag mit Port oder führendem Leerzeichen reichen dort nicht. Die Proxyumgebung muss bei Bedarf durch die lokale Umgebungsverantwortliche geprüft werden.

## Rohdaten und Auswertung

Erst `--run` erstellt ein **neues**, exklusives Verzeichnis:

```text
.evaluation/firestore-benchmark/<UTC-Datum-Uhrzeit>-<UUID>/
  raw.csv
  raw.json
  summary.csv
  summary.json
  run.json
```

Der vorhandene Git-Ignore-Eintrag `.evaluation/` wird vor jedem Schreiben überprüft. Bereits vorhandene Runs werden nicht geöffnet oder überschrieben. Symlinks, Hardlinks sowie ausgetauschte Ordner/Dateien werden abgewiesen. Checkpoints ersetzen nur Dateien, die dieser Prozess im eigenen neuen Run erzeugt hat. Jede Datei wird atomar ersetzt; die Dateigruppe ist nicht als Ganzes atomar. Nach einem Abbruch ist `raw.json` der maßgebliche letzte Rohdaten-Checkpoint. Während des Laufs keine Ergebnisdatei in Excel geöffnet halten, da Windows das Ersetzen offener Dateien blockieren kann.

CSV verwendet UTF-8-BOM, Semikolon und CRLF. Dezimalwerte bleiben ungerundet mit Dezimalpunkt erhalten; beim Excel-Import das Zahlenformat entsprechend wählen. Leere numerische Felder bedeuten nicht gemessen und niemals null Millisekunden.

| Rohdatenfeld | Bedeutung |
| --- | --- |
| `size`, `operation`, `repetition` | Ausgangsdatenmenge, Operation und Wiederholungsnummer |
| `durationMs` | Gemessene Dauer; leer/null, wenn die Operation nicht begonnen wurde |
| `status` | `success`, `error` oder `not_run` |
| `attempted` | Ob das Zeitfenster tatsächlich begonnen wurde |
| `documentsRead`, `pageRequests` | Tatsächlich empfangene Dokumente/versuchte Seitenabrufe bei gemessenen Reads, einschließlich gegebenenfalls partieller Fehlerresultate |
| `failureStage`, `errorCode` | Vorbereitung, Operation, Verifikation oder Wiederherstellung; ausschließlich freigegebene Fehlercodes |

Eine fehlgeschlagene Operation bleibt auch bei anschließend erfolgreicher Reparatur ein Fehler. Ein Verifikations- oder Wiederherstellungsfehler wird nicht als erfolgreicher Messwert gewertet. Bei unsicherer Umgebung oder nicht wiederherstellbarer Baseline wird die Reihe abgebrochen; restliche geplante Versuche werden als `not_run` mit leerer Dauer dokumentiert. Ein Vorlauf-Abbruch **vor** Einrichtung eines Runs erzeugt keine angeblichen Messwerte.

Insgesamt entstehen **15 Zusammenfassungen**, eine je Kombination aus Datenmenge und Operation. Minimum, Maximum, Median und arithmetischer Mittelwert verwenden ausschließlich vollständig verifizierte und wiederhergestellte Erfolge. Die Standardabweichung ist die **Stichprobenstandardabweichung** mit Nenner n−1; bei weniger als zwei Erfolgen bleibt sie leer. Ohne Erfolge bleiben auch die anderen Zeitstatistiken leer.

`successRate = erfolgreiche Versuche / 10 geplante Versuche` ist eine Zahl von 0 bis 1. Zusätzlich wird `attemptedSuccessRate` über tatsächlich begonnene Messungen angegeben; ohne begonnene Messung bleibt sie leer. Fehler und nicht ausgeführte Versuche werden separat gezählt. Aufwärmversuche stehen nur im Run-Zustand und niemals in `raw.*` oder den Latenzstatistiken.

`run.json` enthält Design, Versions-/Maschinenangaben, Git-Commit/Branch/Dirty-Status, SHA-256 der relevanten Quellen, Rules und des Lockfiles sowie Status, Aufwärmen und Bereinigung. Da diese Aufgabe ausdrücklich ohne Commit endet, ist der Sourcehash besonders wichtig. Die tatsächliche Emulator-/Java-Version wird nicht automatisch aus einem HTTP-200-Status abgeleitet und muss zusätzlich anhand des lokalen Startprotokolls festgehalten werden.

## Windows PowerShell: Vorbereitung und spätere Ausführung

Benötigt werden **Node.js mindestens 24.12.0** wegen des festgeschriebenen Firebase-Node-Paketstands, Java mindestens 21 für die hier festgelegte Firebase CLI und die vorhandenen Abhängigkeiten aus dem Lockfile. Geprüfte Cloud-Node-Version: 24.19.0. Die allgemeinere Node-Angabe in `package.json` wurde nicht geändert. Vite und Browser sind für diesen Repository-Benchmark nicht erforderlich.

Vorhandene laufende Demo-Emulatoren mit D0 weiterverwenden und weder zurücksetzen noch für den Benchmark neu starten. Nur wenn noch keine entsprechende Instanz läuft, Terminal 1 verwenden:

```powershell
Set-Location C:\Projekte\codex-learning-planner
git branch --show-current
node --version
java -version
npx.cmd --yes firebase-tools@15.34.2 emulators:start --only "auth,firestore" --project demo-learning-planner --config firebase.json
```

Keine produktive Projektkennung einsetzen. Terminal 1 geöffnet lassen. Die CLI reserviert zusätzlich einen lokalen Logging-Port; Startprotokoll und genaue CLI-/Emulatorversion für die Auswertung aufbewahren. Nicht parallel an den Benchmarkkonten arbeiten. D0 darf in seiner eigenen UID unverändert bestehen bleiben.

Terminal 2, zunächst nur Vorbereitung und Offline-Prüfung:

```powershell
Set-Location C:\Projekte\codex-learning-planner
npm.cmd ci
if ($LASTEXITCODE -ne 0) { throw "Abhängigkeiten fehlen." }
.\node_modules\.bin\tsc.cmd --project tsconfig.firestore-benchmark.json --noEmit
if ($LASTEXITCODE -ne 0) { throw "Benchmark-Typprüfung fehlgeschlagen." }
node --experimental-strip-types .\scripts\firestore-benchmark.ts --plan
```

`--plan` sowie Aufruf ohne Flag zeigen nur den 150er-Plan: **kein Netzwerk, keine Konten, keine Ergebnisdateien**. Andere Argumente oder frei wählbare Projekt-/Host-/UID-Parameter werden nicht angeboten.

**Die folgende Zeile ist ausschließlich für die spätere ausdrücklich gestartete Messreihe vorgesehen; sie wurde in dieser Aufgabe nicht ausgeführt:**

```powershell
node --experimental-strip-types .\scripts\firestore-benchmark.ts --run
```

Exitcode 0 verlangt 150 erfolgreiche Messungen und erfolgreiche Bereinigung. Die letzte Konsolenzeile nennt das Run-Verzeichnis. Exitcode 1 kennzeichnet einen unvollständigen oder fehlerhaften Lauf; `run.json`, Rohdaten und Fehlerzähler auswerten. Vor einem Vergleich mehrere vollständige Runs unter gleich dokumentierten Bedingungen durchführen; keine nachträgliche Auswahl nur günstiger Läufe.

## Abbruch und Einschränkungen

- Strg+C setzt ein Abbruchflag. Ein bereits laufendes SDK-Promise wird abgewartet; Wiederherstellung oder Bereinigung startet nicht parallel zu einem noch laufenden Write. Es gibt bewusst kein `Promise.race`, das einen verspäteten Write in den nächsten Versuch laufen lassen könnte. SDK-interne Warte-/Wiederholungszeiten können deshalb einen Abbruch verzögern.
- Bei normalem Abschluss werden ausschließlich Dokumente und Konten dieses Runs bereinigt. Lokale SDK-Ressourcen werden auch bei fehlgeschlagener Remote-Bereinigung freigegeben. Deren Fehler bleiben im Manifest erkennbar.
- Ein harter Prozessabbruch, Emulatorausfall oder verlorenes Verwaltungs-Acknowledgement kann eigene synthetische Restdaten hinterlassen. Reservierte UIDs und Bereinigungsstatus stehen im Manifest. Unsichere Bereinigung nicht als Erfolg ausgeben und keinesfalls als Ersatz das gesamte Demo-Projekt oder D0 löschen. Gegebenenfalls gezielte manuelle Bereinigung ausschließlich dieser protokollierten Benchmark-UIDs durchführen.
- Vorabprüfungen lesen den Bestand vollständig und wärmen SDK/Emulator. Die Messung untersucht deshalb einen warmen Zustand, keine Cold Starts. Feste Reihenfolge, lokales Caching, JIT, Garbage Collection, Rechnerlast und n=10 begrenzen die Aussagekraft.
- Metadaten-/Checkpoint-Schreibvorgänge liegen außerhalb der Operation, können aber den Rechnerzustand zwischen Versuchen beeinflussen. Sie sind keine Datenbank-Latenz.
- Query-/Dokumentzähler sind logisch, keine Kostenmessung. Lokale gRPC-/Emulatorwerte sind nicht auf produktive Firestore-Regionen, Netzwerke, Quoten oder Browser übertragbar. Sicherheitsregeln werden nicht als wissenschaftlich vollständig geprüft ausgegeben.

## Tatsächlich ausgeführte Prüfungen und geänderte Dateien

| Prüfung | Tatsächlich beobachtetes Ergebnis | Reichweite |
| --- | --- | --- |
| `node_modules/.bin/tsc --project tsconfig.firestore-benchmark.json --noEmit` | Exit 0 | Separate strenge Typprüfung des neuen Messcodes und seiner Tests; Anwendungscode nur über unveränderte Imports |
| `npm run typecheck` | Exit 0 | Bestehende Anwendungstypprüfung; kein Build/Deployment erforderlich |
| `node --experimental-strip-types --check scripts/firestore-benchmark.ts` | Exit 0 | Statische Syntaxprüfung des CLI, keine Ausführung |
| Neue gezielte Testdateien | **24/24 bestanden**: zwölf Core-, zehn Output- und zwei Safety-Tests | Ausschließlich In-Memory-Repositories, virtuelle Uhren und temporäre Testverzeichnisse; keine Firebase-Messwerte |
| `node --experimental-strip-types scripts/firestore-benchmark.ts --plan` | 150 geplante Versuche; READ_ALL erwartet 1/3/11 Abrufe | Nur Offline-Plan. Kein Netzwerk, keine neuen Run-Dateien |
| Sicherheits-/Methodenreview | Keine offenen Blocker nach Korrekturen | Kontoscopes, Proxytransport, Zeitfenster, Fehlerbehandlung und Cleanup anhand des Codes geprüft; kein echter SDK-/Emulatornachweis |
| Git-/Dateiabgleich | Ausgangscommit unverändert; nur neun neue Dateien | `src/`, Rules, Paket-/Lockfile, bestehende CSVs und Nachweise unverändert; nichts gestaged/committet/gepusht |

Testbefehl (offline, auch später vor einem Lauf möglich):

```powershell
node --experimental-strip-types --test --test-isolation=none tests/firestore-benchmark.test.ts tests/firestore-benchmark-output.test.ts tests/firestore-benchmark-safety.test.ts
```

Ein isolierter Test simuliert den vollständigen 150er-Plan mit einer künstlichen Uhr, um Zählung und Zeitfenster zu prüfen; dessen Zahlen werden nicht als wissenschaftliche Rohdaten exportiert. Es wurde **kein `--run`** ausgeführt, keine Emulatorinstanz gestartet und kein SDK-/Emulator-Schreibzugriff vorgenommen. Das tatsächliche `.evaluation/firestore-benchmark`-Verzeichnis war nach den Prüfungen nicht vorhanden.

Im Review korrigiert: mögliche ausbleibende Bereinigung bei fehlerndem Fortschrittscallback, sichere lokale SDK-Ressourcenfreigabe trotz Remote-/Dateifehlern und vollständig außerhalb des Timers vorbereitete CREATE-/UPDATE-Eingaben. Eine anfängliche Typprüfung meldete außerdem einen möglicherweise undefinierten Run-Rückgabewert; dieser Pfad wird jetzt vor der Abschlussauswertung geprüft.

Installationsproblem: `npm ci` scheiterte zunächst am nicht schreibbaren Standardcache mit `ENOENT` unter `/home/agent/.npm/_cacache`. Die unveränderten Lockfile-Abhängigkeiten wurden anschließend erfolgreich mit `--cache /tmp/e07-benchmark-npm-cache --ignore-scripts --no-audit --no-fund` installiert. Keine Manifest-/Lockfileänderung und keine neue Abhängigkeit. Das ist eine Cloud-Umgebungsabweichung, kein gemessener Firestore-Fehler.

Neu: `scripts/firestore-benchmark.ts` (CLI/SDK-Adapter), `firestore-benchmark-core.ts` (Messprotokoll/Statistik), `firestore-benchmark-output.ts` (geschützte Ausgabe), `firestore-benchmark-safety.ts` (Identitäts-/Proxyguards), drei zugehörige `tests/firestore-benchmark*.test.ts`, `tsconfig.firestore-benchmark.json` und dieses Dokument.

Bearbeitungszeit dieser Vorbereitung: **08.12.2026, 19:59:51 UTC / 20:59:51 Europe/Berlin bis 20:23:31 UTC / 21:23:31 Europe/Berlin**, somit **23 Minuten 40 Sekunden (1420 Sekunden)**. Dies ist die gemessene verstrichene Interaktionszeit einschließlich Planung, Implementierung, Paketwiederherstellung, statischen Prüfungen, isolierten Tests und Review-/Toolwartezeiten; keine Firestore-Messdauer und keine reine CPU-/Schreibzeit. Parallele Agentenzeiten werden nicht addiert. Abschließende Zeiteintragung und Abschlussbericht folgen anschließend. Frühere Aufgabenzeiten und die 19 manuellen Prüfungen bleiben unverändert.
