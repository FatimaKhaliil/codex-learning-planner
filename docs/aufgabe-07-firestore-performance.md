# Aufgabe 07 – Firestore-Reaktionszeiten und datenbezogene Skalierbarkeit

## Stand der ursprünglichen Vorbereitung und Abgrenzung

**Vorbereitung eines Messinstruments, keine durchgeführte Messreihe.** Es wurden keine 150 Emulator-Messungen, Testkonten oder wissenschaftlichen Latenzwerte erzeugt. Die nachfolgend genannten Prüfungen betreffen statische Typprüfung und isolierte Tests mit Test-Doubles. Die spätere echte SDK-/Emulatorintegration ist offen. Die bestehenden 19 manuellen Prüfungen und D0-Daten werden nicht verändert.

Dieser Abschnitt beschreibt die ursprüngliche Vorbereitung. Der später von der Entwicklerin gemeldete unvollständige Windows-Lauf und die daraufhin vorgenommene Korrektur werden im Abschnitt „Nachbesserung nach dem ersten Windows-Lauf“ getrennt dokumentiert.

**Aktueller Benchmark-Stand:** Die Korrektur vom 09.12.2026 unter „Coverage-Response-Limit: Fortsetzung nach Unterbrechung“ ersetzt die wiederholten Coverage-Downloads durch eine begrenzte kombinierte Identitätsprüfung. Die vorherigen Abschnitte und Testergebnisse bleiben als Entwicklungshistorie erhalten; insbesondere beschreibt das dort genannte Coverage-Budget nicht mehr die aktuelle Benchmark-Policy.

Der nachfolgende [D0-Nachtrag im Setup-Dokument](aufgabe-07-setup.md#d0-emulatorprüfung-auf-gemeinsame-begrenzte-identitätsprobe-umgestellt--09122026) stellt auch Seed, Reset und Verify auf diesen gemeinsamen Standard um. Die weiter unten historisch dokumentierte Einschränkung „D0 verwendet noch Coverage“ beschreibt den Stand vor dieser separaten Korrektur; Messdesign und ursprüngliche Run-Dateien bleiben unverändert.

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

## Nachbesserung nach dem ersten Windows-Lauf – 08.12.2026

### Anlass und gesicherter Erkenntnisstand

Auslöser ist der manuelle Hinweis der Entwicklerin: Der erste Windows-Lauf enthielt 50 erfolgreiche Messungen bei N=10 und 100 nicht ausgeführte Messungen. Beim N=100-Warmup CREATE wurde `failureStage: preparation` mit `benchmark/preflight-failed` gemeldet, danach `benchmark/cleanup-failed`. Im Journal stand das N=10-Konto auf `removed/success`, das N=100-Konto auf `active/error`. Ein separat erfolgreicher Coverage-Aufruf benötigte laut Entwicklerin 2830 ms bei einer Frist von 3000 ms. Diese Angaben sind **berichtete lokale Beobachtungen**, keine in dieser Cloud nachgemessenen Ergebnisse. Die ursprünglichen Windows-Rohdateien wurden hier weder eingelesen noch verändert.

Korrekturbasis ist der saubere bestehende Evaluationsbranch mit HEAD `6b15e51fc0f405d4a363821e6be5008dbac16b45`. Der Codevergleich belegt einen **Diagnosefehler**: Die Vorprüfung fing jede Ausnahme ab und ersetzte sie ohne Ursache durch `benchmark/preflight-failed`. Die Bereinigung fasste unterschiedliche Ausnahmen zu `benchmark/cleanup-failed` zusammen. Auch die native Auth-Verwaltung unterschied Timeout, Verbindungsfehler und fehlerhafte Antwort nach außen nicht. Damit ging genau der Nachweis verloren, der zur Bestätigung eines Coverage-Timeouts notwendig wäre.

Ein Coverage-Timeout bleibt deshalb eine **plausible Hypothese**, nicht die nachgewiesene Ursache des Windows-Abbruchs. Alternativen sind unter anderem ein anderer HTTP-Endpunkt, eine fehlerhafte Antwort, eine nicht mehr passende Hub-Registrierung oder ein Verbindungsfehler. Aus dem alten Sammelcode lassen sie sich nicht unterscheiden. `active/error` bezeichnet den letzten bekannten Setupzustand und einen fehlgeschlagenen Bereinigungsversuch; es beweist weder, dass das Konto jetzt noch besteht, noch welche Dokumentanzahl zurückblieb.

### Tatsächliche Reihenfolge und Abbruchpfade

| Phase | Tatsächlicher Ablauf | Bedeutung des möglichen Fehlers |
| --- | --- | --- |
| Rein lesender Preflight | Proxyguard → Auth-Bereitschaft auf 9099 → Demo-Auth-Konfiguration → Firestore Rules Coverage auf 8081 → Hub-Registrierung auf 4400 | Jeder Fehler bricht ab. Ein HTTP 200 allein genügt weiterhin nicht; die bisherigen Antwort-/Identitätsprüfungen bleiben aktiv. |
| Konto/SDK | Frische UUID reservieren und journalisieren → Abwesenheit des exakten Kontos prüfen → projektbezogen anlegen → SDK-Login und Token-/App-/Emulatorbindung prüfen | Nur ein nachweislich vorher abwesendes Konto mit tatsächlichem Erstellungsversuch wird als eigener Bereinigungskandidat behandelt. |
| Vorbereitung eines Warmup-/Messversuchs | `assertSafe()` → komplette Baseline prüfen bzw. herstellen → nochmals `assertSafe()` → erst dann Operation und gegebenenfalls Timer | `preparation` kann vor oder nach der Baselineherstellung scheitern. Daraus folgt keine gesicherte Zahl verbliebener Dokumente. |
| Warmup-Fehler | Warmup mit Phase und Fehler protokollieren → Szenarioabbruch → Cleanup → restliche Planzeilen `not_run` | Keine erfundenen Operationszeiten. Die ursprüngliche Warmup-Ursache bleibt primär; ein späterer Cleanupfehler ersetzt sie nicht. |
| Remote-Cleanup | Sicherheitsvorprüfung → ausschließlich Tasks des eigenen Kontos seitenweise entfernen → exaktes Konto prüfen/löschen und Abwesenheit bestätigen | Bei Fehler sofort die Remote-Kette stoppen. Nach fehlgeschlagener Sicherheits- oder Taskbereinigung wird das Konto nicht gelöscht. |
| Lokales Cleanup | Unabhängig vom Remote-Ergebnis Sign-out, Firestore-Terminierung, App-Freigabe und Journalversuch | Jeder lokale Schritt wird versucht. Mehrere Fehler werden separat aufbewahrt; freigegebene Instanzen werden nicht für blinde Remote-Wiederholungen verwendet. |

Die Taskbereinigung verwendet unverändert das authentifizierte Repository und die bestehenden Rules. Tokenbindung und Sicherheitsprüfungen vor Deletes bleiben erhalten. Die private Kontoreservierung, UID-/E-Mail-Prüfung, feste Demo-Projektkennung und feste IPv4-Loopback-Endpunkte bleiben verbindlich. Es gibt keinen Projektreset, keine Suche nach fremden Konten und keine Bereinigung von D0. `remoteCleanupVerified` wird nur nach vollständig abgeschlossener Remote-Kette auf `true` gesetzt; lokale Ressourcenfehler können trotzdem gesondert `cleanup: error` bewirken.

### Gezielte Korrekturen und sichere Diagnose

- `BenchmarkError` übernimmt nur freigegebene Fehlercodes und gefilterte Diagnosefelder. `originalErrorCode` erhält beispielsweise `evaluation/emulator-timeout`, während der Kontextcode weiterhin `benchmark/preflight-failed` oder `benchmark/cleanup-failed` lautet. Unbekannte Codes werden weiterhin neutralisiert.
- Freigegebene Felder sind `diagnosticStep`, `diagnosticEndpoint`, `diagnosticPhase`, `diagnosticTimeoutMs`, `diagnosticElapsedMs`, `diagnosticNetworkCode`, `diagnosticStatus` und `diagnosticReceivedBytes`. Schritt und Endpunkt müssen einem festen erlaubten Paar entsprechen; Phasen, Netzwerkcodes und numerische Werte werden begrenzt validiert. Request-/Response-Inhalte, E-Mail, Passwort, Tokens, rohe Ausnahmeinformationen und dynamische Personen-/Taskpfade werden nicht übernommen. Es wird kein rohes `Error.cause` gespeichert.
- Fehlerdetails bleiben in Warmups, Messzeilen, `runErrors`, nicht ausgeführten Zeilen und separaten Wiederherstellungsfehlern erhalten. Cleanupfehler werden zusätzlich je Konto als `cleanupErrors` mit der Stufe `remote-preflight`, `documents`, `account`, `local-signout`, `local-firestore-terminate`, `local-app-delete` oder `journal` erfasst. Eine verlorene Journal-Schreibbestätigung kann weiterhin die letzte persistierte Sicht begrenzen; ein fehlgeschlagenes Journal wird nicht als Erfolg gewertet.
- Die Ausgabe neuer Runs verwendet Schema 2 mit zusätzlichen nullable Diagnose-Spalten. Fehlende Angaben sind `null` in JSON bzw. leer in CSV. Es findet **keine Migration und kein erneutes Öffnen alter Runs** statt. Die 150 geplanten Versuche, Reihenfolge, Wiederholungen, Zeitfenster, Baselines, Paginierung und Statistikdefinition bleiben unverändert.

### Begründetes, begrenztes Coverage-Budget

2830 ms entsprechen rund 94,3 % der bisherigen 3000-ms-Frist; es bleiben nur 170 ms Reserve. Für den rein lesenden, ungemessenen Coverage-Endpunkt wird daher **ausschließlich im Benchmark** ein festes Gesamtbudget von **10000 ms** gewählt. Dies ist eine begrenzte Robustheitsentscheidung für lokale Laufzeit-/Lastschwankungen, kein experimentell ermittelter Optimalwert und kein Beweis der ursprünglichen Fehlerursache. Coverage kann von Emulatorzustand und Umfang seiner Antwort abhängen; dieser Einfluss wurde hier nicht gemessen.

Auth, Hub, normale HTTP-Dokumentanfragen und native Auth-Verwaltung behalten **3000 ms**. Der gemeinsam verwendete Transport erhält eine validierte optionale Coverage-Frist zwischen 3000 und 10000 ms; bestehende D0-Aufrufer setzen diese Option nicht und behalten überall ihre unveränderten 3000 ms. Die Deadline begrenzt weiterhin die gesamte Anfrage ab Socketzuweisungsvorbereitung, einschließlich Verbindungsaufbau, Headern und Antwortkörper; Datenhäppchen verlängern sie nicht. Kein Abschalten der Probe, kein Retry und kein Produktionsfallback. Budget und tatsächliche Laufzeit werden diagnostiziert und die Policy steht in neuen Run-Metadaten. Das Budget liegt vollständig außerhalb der gemessenen Repository-Operationen.

### Windows PowerShell: zunächst nur sichere Diagnose

Die laufenden lokalen Demo-Emulatoren mit Auth 9099, Firestore 8081 und Hub 4400 weiterverwenden; D0 und alte Run-Verzeichnisse nicht zurücksetzen. Nach Übernahme der Korrektur auf demselben Branch:

```powershell
Set-Location C:\Projekte\codex-learning-planner
git branch --show-current
.\node_modules\.bin\tsc.cmd --project tsconfig.firestore-benchmark.json --noEmit
if ($LASTEXITCODE -ne 0) { throw "Benchmark-Typprüfung fehlgeschlagen." }
node --experimental-strip-types .\scripts\firestore-benchmark.ts --preflight
if ($LASTEXITCODE -ne 0) { throw "Preflight fehlgeschlagen; sichere Diagnosezeile prüfen. Keine Messreihe starten." }
```

Der neue `--preflight`-Modus führt nur die vier beschriebenen GET-Prüfungen samt Proxyguard aus. Er gibt Start-/Abschluss-/Fehlerereignisse mit festen Endpunkten und Laufzeiten aus, erstellt keine Konten, verändert keine Aufgaben und erzeugt keine Run-Dateien. Der erfolgreiche Abschluss meldet `preflight-only-no-accounts-no-results`. Bei Timeout sind etwa `originalErrorCode: evaluation/emulator-timeout`, `diagnosticStep: firestore-coverage` sowie Phase/Budget/Laufzeit sichtbar. Ein erfolgreicher isolierter Preflight garantiert keine spätere vollständige Messreihe.

Ein später ausdrücklich gestarteter `--run` erzeugt weiterhin ausschließlich einen neuen Run mit neuen Konten. Er setzt den alten Teillauf nicht fort und bereinigt dessen N=100-Konto nicht automatisch. Die alten 50 Erfolge und 100 `not_run` müssen als unvollständiger Lauf erhalten bleiben; sie dürfen nicht nachträglich mit neuen 100 Versuchen zu einem angeblichen vollständigen Run zusammengefügt werden. Vor einer gezielten Bereinigung eines alten Restkontos sind dessen protokollierte UID, aktueller Bestand und ausschließliche Benchmark-Zugehörigkeit gesondert lokal zu prüfen. Ein pauschaler Emulatorreset ist dafür ungeeignet.

### Verifikation dieser Korrektur und offene Punkte

Die neuen Benchmark-/Transportregressionen sind **isolierte Tests mit Test-Doubles, virtuellen Timern und temporären Testverzeichnissen**. Dazu gehört eine Simulation des berichteten Musters mit 50 abgeschlossenen Zeilen, anschließendem N=100-Warmup-Timeout und unabhängigem Cleanup-Verbindungsfehler. Diese Simulation ist kein Nachweis, dass im tatsächlichen Windows-Lauf dieselbe technische Ursache vorlag. Eine weitere Regression schützt einen künstlichen alten Schema-1-Teillauf gegen Lesen/Ändern durch die neue Ausgabe.

| Prüfung nach der Korrektur | Tatsächlich ausgeführtes Ergebnis | Nachweisgrenze |
| --- | --- | --- |
| Vier gezielte Testdateien: Benchmark-Core, Output, Safety, Evaluation-Transport | **59/59 bestanden**, keine Fehler/Skips | Davon 39 Benchmark- und 20 Transport-Testfälle einschließlich Untertests; kein echter Emulator |
| `npm test` | **124/124 bestanden**, keine Fehler/Skips | Bestehende Unit-/Konfigurationsregressionen einschließlich Auth-, Aufgaben-, Kalender-, Dashboard- und D0-Schutzlogik; keine Auth-/Firestore-Integration |
| `node_modules/.bin/tsc --project tsconfig.firestore-benchmark.json --noEmit` | Exit 0 | Strenge Benchmark-Typprüfung |
| `npm run typecheck` | Exit 0 | Anwendungstypprüfung; Anwendung nicht geändert |
| `node --experimental-strip-types --check scripts/firestore-benchmark.ts` und `node --check scripts/evaluation-data-core.mjs` | Beide Exit 0 | Syntax, keine CLI-Netzwerkausführung |
| CLI `--plan` | 150 geplante Versuche; READ_ALL weiterhin 1/3/11 Seitenabrufe | Offline, keine Konten/Dateien/Netzwerkanfragen |
| `git diff --check` und gezielter Datei-/Sicherheitsreview | Erfolgreich | Nur erforderliche Messskript-, Test- und Dokumentationskorrekturen |

Die gezielten Tests lassen sich zusätzlich zur vorhandenen Unit-Test-Suite offline wiederholen:

```powershell
node --experimental-strip-types --test --test-isolation=none tests/firestore-benchmark.test.ts tests/firestore-benchmark-output.test.ts tests/firestore-benchmark-safety.test.ts tests/evaluation-transport.test.ts
```

Die echte SDK-/Emulatorintegration dieser Korrektur bleibt lokal zu verifizieren. In dieser Cloud wurde weder `--preflight` gegen reale Emulatoren noch `--run` ausgeführt und kein Emulator gestartet. Insbesondere ist 8081 in der Cloud-Laufzeit für Systemdienste reserviert; es wurde keine alternative Portkonfiguration als gleichwertiger Nachweis verwendet. Es gibt keine neuen Firestore-Latenzwerte, keine Usability-Evaluation und keinen Nachweis produktiver Cloud-Skalierbarkeit.

Geänderte Dateien dieser Korrektur: `scripts/evaluation-data-core.mjs`, `scripts/firestore-benchmark.ts`, `scripts/firestore-benchmark-core.ts`, `scripts/firestore-benchmark-output.ts`, `scripts/firestore-benchmark-safety.ts`, `tests/evaluation-transport.test.ts`, die drei `tests/firestore-benchmark*.test.ts` und dieses Dokument. Keine Änderungen an `src/`, Rules, Paket-/Lockfile, vorhandenen CSV-Nachweisen oder den 19 manuellen Prüfungen. Keine neue Abhängigkeit, kein Merge und kein Deployment.

Separat gemessene Korrekturphase einschließlich Fehleranalyse, Umsetzung, Dokumentation, isolierten Tests, Review und Remote-Leseprüfung: **08.12.2026, 20:47:48–21:01:50 UTC / 21:47:48–22:01:50 Europe/Berlin**, somit **14 Minuten 2 Sekunden (842 Sekunden)** verstrichene Interaktionszeit. Dies ist keine Benchmarkdauer; parallele Agentenzeiten werden nicht addiert. Die anschließende Git-Veröffentlichung und Abschlussverifikation liegen nach diesem Messpunkt und werden im Abschlussbericht gesondert abgegrenzt. Die ursprüngliche Vorbereitungszeit von 23 Minuten 40 Sekunden bleibt unverändert.

## Coverage-Response-Limit: Fortsetzung nach Unterbrechung – 09.12.2026

### Ausgangszustand und bestätigter aktueller Fehler

Basis ist unverändert `9d76f94c9d06c72134c8192227940d7003c36247` auf `eval/aufgabe-07-security-codequality-2026-12-08`. Bei der Fortsetzung waren HEAD korrekt und der Arbeitsbaum sauber. Der zuvor wegen Nutzungslimits unterbrochene Abschnitt hatte nur Analyse durchgeführt; es gab keine unvollständigen Quelltextänderungen oder neuen Messdateien zu übernehmen. Die bisherigen Fehlerpfad- und Zeitnachweise bleiben erhalten.

Die Entwicklerin meldete vom Windows-Rechner: Auth Ready HTTP 200 in 21 ms, Auth Config HTTP 200 in 6 ms; Coverage HTTP 200, danach `evaluation/response-too-large` in `reading-response`, 8454093 empfangene Bytes und 1152 ms bei 10000 ms Timeout. Vor dem ersten Lauf war die vollständige Coverage-Antwort laut Entwicklerin nur 28049 Bytes groß. Das sind **berichtete lokale Befunde**, keine hier neu gemessenen Emulatorwerte.

Der Transport begrenzte jede Antwort auf **8388608 Bytes (8 MiB)**. Er zählt den nächsten Chunk zunächst mit, speichert ihn bei Überschreitung aber nicht mehr und zerstört die Anfrage. Die gemeldeten 8454093 Bytes liegen 65485 Bytes über dieser Grenze und passen zu diesem Fehlerpfad. Die Zahl bezeichnet empfangene Bytes **bis zum Abbruch**, nicht die vollständige Größe der großen Antwort. Das belegt den Response-Limit-Abbruch dieses neuen Preflights; ein Timeout löste ihn nicht aus. Die ursprünglich maskierte Ursache des älteren Benchmarkabbruchs ist damit nicht rückwirkend bewiesen.

### Wachstum und wiederholte Abfragen

Die Coverage-Antwort ist ein Diagnosebericht zu Regelauswertungen und enthält Auswertungsinformationen bzw. -werte. Sie ist kein konstanter Healthcheck. Der berichtete Empfangsumfang ist bereits mehr als 301-mal so groß wie die ursprünglich gemeldete Antwort. Dieser Vergleich ist nur eine Untergrenze der Größenänderung; es wurde keine vollständige große Antwort eingelesen und keine Wachstumsfunktion pro Dokument oder Request gemessen.

Im bestehenden Code führt jeder erfolgreiche `assertEnvironment()` genau eine Coverage-Abfrage aus. Für einen fehlerfreien vollständigen Lauf lässt sich aus dem Kontrollfluss ableiten:

| Ursprung je Datenmenge N | Abfragen |
| --- | --- |
| 5 Warmups + 50 Messversuche, jeweils drei Sicherheitsvorprüfungen außerhalb des Timers | 55 × 3 = 165 |
| Sessioneinrichtung | 3 |
| Cleanup: Vorprüfung, Prüfung vor jedem Task-Delete, Vorprüfung vor Auth-Delete | N + 2 |
| Summe je Datenmenge | N + 170 |

Das ergibt für N=10/100/500 **180/270/670** und einschließlich einer globalen Startprüfung **1121** Coverage-Downloads. Dies sind **aus dem Code abgeleitete Aufrufzahlen**, keine gemessenen Requests des Windows-Laufs; Fehlerpfade können davon abweichen. Wiederholte Downloads, Pufferung und JSON-Verarbeitung des wachsenden Berichts belasten den Versuchsaufbau. Ein bloßes größeres Limit oder HEAD/OPTIONS ohne positive Antwortvalidierung wäre dafür keine belastbare Lösung. Wie genau der verwendete Emulator einzelne Auswertungswerte intern akkumuliert und welcher zusätzliche Lastanteil dadurch entstand, wurde hier nicht gemessen.

### Ressourcengebundene kombinierte Identitätsprüfung

Der Benchmark verwendet jetzt explizit `firestoreIdentity: 'bounded-document'`. Bei **jeder** Vorprüfung gilt dieselbe Reihenfolge:

1. Proxyguard und die bisherigen Auth-Ready-/Demo-Auth-Konfigurationsprüfungen.
2. Der emulatorbezogene Hub-Endpunkt `http://127.0.0.1:4400/emulators` muss Auth und Firestore mit exakten Namen, `127.0.0.1` und 9099/8081 bestätigen. Bei Abweichung wird Firestore gar nicht angesprochen.
3. Ein rein lesender Firestore-REST-Aufruf auf eine frisch kryptographisch zufällige 128-Bit-Probeadresse: `http://127.0.0.1:8081/v1/projects/demo-learning-planner/databases/(default)/documents/evaluation-preflight-probes/{probe}`. Diese Adresse liegt außerhalb aller `users/.../tasks`-Pfade und wird niemals beschrieben.
4. Erfolg verlangt den vollständigen HTTP-Status **404**, ein gültiges JSON-Fehlerobjekt mit numerischem Code 404, Status `NOT_FOUND` und einer begrenzten Meldung, die die **exakte angefragte Ressourcenadresse einschließlich neuer Zufallskennung** enthält. Eine generische 404-Meldung reicht nicht. HTML, leere/ungültige JSON-Antworten, andere Ressourcen, Redirects, HTTP 200 bzw. eine zufällige Dokumentkollision und andere Statuscodes führen zum Abbruch.

Diese Prüfung verbindet die positive Emulatorregistrierung mit einer frischen, an Projekt, Datenbank und konkrete Ressource gebundenen Firestore-Protokollantwort. Sie ersetzt die Identitätsfunktion der Coverage-Probe; es werden keine Sicherheitsprüfungen übersprungen oder gecacht. Es gibt keinen Fallback auf Produktionsdienste oder eine abgeschwächte Ersatzprüfung. Ein manipulierter lokaler Rechner könnte weiterhin Antworten und Hub fälschen; weder die frühere Coverage-Objektprüfung noch diese lokale Kombination ist kryptographische Serverauthentifizierung. Der Ansatz setzt wie bisher vertrauenswürdige lokale Emulatorprozesse voraus.

Die rein lesende Protokollprobe verwendet wie die vorhandene lokale HTTP-Verwaltung den Emulator-Owner-Header ausschließlich am festgelegten Loopback-Endpunkt. Sie ist kein Security-Rules-Test. Die gemessenen Aufgabenoperationen und die normale Bereinigung verwenden weiterhin den regulär angemeldeten Client und das unveränderte Repository; die Probe ersetzt weder dessen Authentifizierung noch Token- und UID-Bindungsprüfungen.

| Requestart | Maximal gepufferte Antwort | Gesamtfrist |
| --- | --- | --- |
| Neue Firestore-Protokollprobe | **65536 Bytes (64 KiB)** | **3000 ms** |
| Andere vorhandene HTTP-Antworten | **8388608 Bytes (8 MiB), unverändert** | **3000 ms, unverändert** |
| Bestehender D0-Standard mit Coverage | **8 MiB, unverändert** | **3000 ms, unverändert** |

Das Größenlimit wird beim Empfang jedes Chunks überprüft; ein überschreitender Chunk wird nicht in die Antwortpuffer aufgenommen. Eine laufende Anfrage hat eine einzige begrenzte Deadline, die weder durch Datenhäppchen noch durch Retries verlängert wird. Die zufällige Kennung und Antwortinhalte werden nicht protokolliert; Diagnosen enthalten nur das feste `{probe}`-Template, sichere Fehlercodes, Phase, Budget, Status und Bytezähler. `--preflight` zeigt zusätzlich das angewandte Antwortlimit. Im neuen Run-Manifest steht die gemeinsame Policy unter `metadata.design.preflight`.

Die Option betrifft ausschließlich den Benchmark. Der bestehende D0-Client behält seinen bisherigen Coverage-Standard; dessen mögliches Größenproblem bei einem bereits stark belasteten gemeinsamen Emulator wird nicht als gelöst ausgegeben. Kein `.env`-Lader, keine Änderung an `.env.local`, kein neues Paket und keine Änderung von Rules oder Anwendungscode.

### Vorbereitung und Cleanup bei 100 und 500 Dokumenten

Startup, Trialvorbereitung, Wiederherstellung und Cleanup verwenden dieselbe neue Benchmark-Factory. Somit hängt ihre Identitätsprüfung nicht mehr von der historischen Coverage-Größe ab. Die gemessenen CRUD-/Lesemethoden, 150er-Plan, Warmups, Baselines, Cursor mit Seitengröße 50 und Statistikdefinition bleiben unverändert. Die geänderte ungemessene Prüflast kann den Emulatorzustand zwischen Versuchen beeinflussen; Runs verschiedener Harness-Versionen müssen deshalb anhand Commit/Sourcehash/Policy getrennt betrachtet werden.

Die vorhandene Cleanup-Schleife wurde ohne Änderung ihres Ablaufs als `cleanupBenchmarkDocuments()` testbar herausgezogen: immer erste Seite lesen, bis zu 50 Tasks löschen, erneut lesen, bis die Sammlung leer ist; maximal 100 Durchgänge. Vor jedem Delete bleibt `assertSafe()` einschließlich App-, Token-, UID- und Emulatorbindung aktiv. Der Aufrufer übergibt ausschließlich sein privat gebundenes Repository. Bei Fehler stoppt die Remote-Kette vor dem Auth-Delete; lokale Ressourcen werden dennoch freigegeben. Die abschließende Kontoprüfung/-löschung und deren Abwesenheitsnachweis bleiben erhalten.

Isolierte Regressionen prüfen die **tatsächlich verwendete** Cleanup-Funktion mit 100 bzw. 500 synthetischen Dokumenten: 3 bzw. 11 Listenabrufe einschließlich leerer Abschlussseite, je ein neuer erfolgreicher Preflight vor jedem Delete, danach erst Auth-Cleanup. Eine weitere Regression lässt die Identitätsprüfung nach dem ersten Delete scheitern: die übrigen 99 Aufgaben und das Konto bleiben erhalten, lokale Freigabe läuft. Das belegt den Harness-Kontrollfluss, keinen echten Firestore-/Rules-Integrationslauf.

### Sicheres Vorgehen für das verbliebene Konto des ersten Laufs

Der alte Zustand `active/error` beweist weder aktuellen Kontobestand noch Dokumentzahl. Die derzeitige Sessionbereinigung arbeitet absichtlich nur mit prozesslokal reservierten eigenen Konten; Passwörter und private Reservierungsflags wurden nicht persistiert. Der Benchmark übernimmt ein altes Konto deshalb nicht und setzt dessen Kennwort nicht zurück. Ein neuer `--run` würde neue UUIDs verwenden und die alten Reste nicht automatisch bereinigen.

Für eine gesonderte lokale Bereinigung ist folgender Wartungsablauf erforderlich; er wurde hier **anhand des Codes geprüft, nicht am Windows-Emulator ausgeführt**:

1. Das exakte ursprüngliche Run-Verzeichnis und `run.json` ausschließlich lesen, SHA-256 notieren und Rohdaten/Manifest unverändert aufbewahren. Projekt muss `demo-learning-planner` sein, die dokumentierten Endpunkte müssen exakt zu 9099/8081/4400 passen. Die UUID aus dem ursprünglichen Run-Verzeichnis muss genau die UID `e07-perf-<UUID>-n100` ergeben; genau ein Manifest-Kontoeintrag mit Größe 100 muss dazu passen. Kein Präfixscan und keine frei gewählte fremde UID.
2. Nur bestätigte Erstellungszustände `created` oder `active` mit dazu passender Laufhistorie erlauben eine weitere Prüfung. Bei `reserved`, `uncertain`, `not-created`, widersprüchlichem oder fehlendem Manifest abbrechen. Diese Zustände und das lokal vertrauenswürdige Originalmanifest ersetzen keine aktuelle Bestandsprüfung.
3. Den unten angegebenen neuen Preflight erfolgreich ausführen. Danach ausschließlich den projektbezogenen Auth-Lookup `/identitytoolkit.googleapis.com/v1/projects/demo-learning-planner/accounts:lookup` auf 9099 für **genau diese UID und die daraus abgeleitete synthetische `example.test`-Adresse** verwenden. Maximal ein Treffer, beide Identitäten müssen exakt stimmen. Die Rohantwort niemals ausgeben oder speichern: der Emulator-`fakeHash` kann das ursprüngliche Kennwort enthalten.
4. Ausschließlich `users/<exakte UID>/tasks` vollständig, duplikatfrei und begrenzt paginieren. Erwartbar ist eine Teilmenge der 100 Baseline-IDs und gegebenenfalls `benchmark-created`, mit den bekannten synthetischen Feldern/Änderungsvarianten. Fremde Pfade, unerwartete IDs/Felder oder unklare Eigentümerschaft bedeuten Abbruch. UID und ermittelte Anzahl vor dem Löschen gesondert prüfen.
5. Für ein exklusives Wartungsfenster ohne andere Schreiber auf diesem Benchmarkkonto sorgen. Nur die so verifizierten Dokumente löschen; vor jedem Write erneut Emulator- und exakte Kontobindung prüfen. Bei privilegierter lokaler REST-Wartung `currentDocument.updateTime` als Vorbedingung verwenden und bei zwischenzeitlichen Änderungen abbrechen. Erst nach erneut bestätigter leerer Task-Sammlung das exakt zugehörige Auth-Konto über den projektbezogenen `accounts:delete`-Endpunkt löschen und durch Lookup seine Abwesenheit bestätigen.
6. Zeitpunkt, Originalmanifest-Hash, synthetische UID, Anzahl, sichere Fehlercodes und Ergebnis in einem **separaten** Recoveryprotokoll dokumentieren. Keine Passwörter, Tokens oder kompletten Auth-Antworten übernehmen. Originaldateien und D0 bleiben unverändert. Eine privilegierte Wartung wäre kein Nachweis regulärer Client-/Rules-CRUD.

Es werden bewusst keine ungebundenen DELETE-Kommandos oder ein globaler Reset angeboten. Ein ausführbarer Recovery-Helper müsste diese Manifest-/Identitäts- und Schreibschutzprüfungen separat implementieren und testen; die aktuelle Korrektur autorisiert keinen automatischen Zugriff auf alte Konten. Hier wurde das Windows-Restkonto weder gelesen noch gelöscht.

### Windows PowerShell: anschließende lokale Prüfung ohne Messreihe

Bestehende lokale Demo-Emulatoren mit Auth 9099, Firestore 8081 und Hub 4400 weiterverwenden. Keinen Emulatorreset und keinen Neustart zur Verkleinerung der Coverage durchführen. Nach Übernahme des Korrekturcommits auf demselben Branch:

```powershell
Set-Location C:\Projekte\codex-learning-planner
git branch --show-current
.\node_modules\.bin\tsc.cmd --project tsconfig.firestore-benchmark.json --noEmit
if ($LASTEXITCODE -ne 0) { throw "Benchmark-Typprüfung fehlgeschlagen." }
node --experimental-strip-types .\scripts\firestore-benchmark.ts --preflight
if ($LASTEXITCODE -ne 0) { throw "Identitätsprüfung fehlgeschlagen; Diagnose sichern. Keine Messreihe starten." }
```

Erwartet werden vier vollständige GET-Prüfungen in der Reihenfolge Auth Ready, Auth Config, Hub, `firestore-identity`; die letzte Protokollantwort ist **absichtlich HTTP 404**. Erfolg endet mit `status: success`, `preflight-only-no-accounts-no-results`, `firestoreIdentity: bounded-document`, `identityResponseLimitBytes: 65536` und `coverageRequests: false`. Die alte Coverage-Antwort darf dabei nicht angefordert werden. Der Befehl erzeugt keine Konten, verändert keine Aufgaben und legt keine Messdateien an. Bei unbekanntem Antwortformat oder fehlender Ressourcenbindung bricht er ab; dieses Format muss am echten lokalen Emulator noch bestätigt werden.

### Primärquellen und Nachweisgrenzen

- [Firebase CLI v15.34.2: Hub](https://github.com/firebase/firebase-tools/blob/v15.34.2/src/emulator/hub.ts): `GET /emulators` und Registry-Zuordnung.
- [Firebase CLI v15.34.2: Firestore-Emulator](https://github.com/firebase/firebase-tools/blob/v15.34.2/src/emulator/firestoreEmulator.ts): Emulatorinformationen; `:securityRules` ist hier ein **PUT zum Ändern der Regeln**, kein belegter kleiner GET-Healthcheck und wird nicht verwendet.
- [Firestore-API, primäre Protokolldefinition](https://github.com/googleapis/googleapis/blob/master/google/firestore/v1/firestore.proto): `GetDocument` und seine REST-Route. Die API definiert keinen versionsübergreifend garantierten englischen Fehlertext; die Probe verlangt deshalb nur die konkrete Ressourcenbindung und keinen bestimmten Satz.
- [Firebase: Firestore-Emulator, Regelauswertungen](https://firebase.google.com/docs/emulator-suite/connect_firestore#visualize_rules_evaluations): Coverage dient der Regelauswertungsdiagnose. Es wird keine feste Obergrenze des Berichts oder gemessene Wachstumsrate aus der Dokumentation abgeleitet.

Echte Emulator-/SDK-Integration dieser Korrektur wurde in der Cloud nicht durchgeführt. Port 8081 ist dort für Systemdienste reserviert; diese wurden weder beendet noch umkonfiguriert. Die tatsächliche Windows-Prüfung der neuen Probe, der Bestand des Restkontos und ein späterer echter 100-/500-Dokumentlauf bleiben offen. Es wurde **keine vollständige Messreihe gestartet**, kein Produktivdienst angesprochen und kein Usability-Ergebnis erzeugt. Die ursprünglichen Messdaten und die 19 manuellen Prüfungen bleiben unverändert.

### Tatsächlich ausgeführte Regressionen und Korrekturen

| Prüfung | Beobachtetes Ergebnis | Reichweite |
| --- | --- | --- |
| Vier gezielte Testdateien: Benchmark-Core, Output, Safety, Evaluation-Transport | **71/71 bestanden**, keine Fehler/Skips | 44 Benchmark- und 27 Transportfälle einschließlich Untertests; Test-Doubles, virtuelle Uhren, temporäre Dateien |
| `npm test` | **136/136 bestanden**, keine Fehler/Skips | Bestehende Unit-/Konfigurationsregressionen einschließlich Auth, Aufgaben, Kalender, Dashboard und D0-Schutzlogik; keine echte Firebase-Integration |
| `node_modules/.bin/tsc --project tsconfig.firestore-benchmark.json --noEmit` | Exit 0 | Strenge Benchmark-Typprüfung nach Korrektur der Typdeklaration |
| `npm run typecheck` | Exit 0 | Bestehende Anwendungstypprüfung |
| `node --experimental-strip-types --check scripts/firestore-benchmark.ts` und `node --check scripts/evaluation-data-core.mjs` | Beide Exit 0 | Syntax, keine Emulatorausführung |
| CLI `--plan` | 150 geplante Versuche; READ_ALL weiterhin 1/3/11 Abrufe | Rein offline, keine Konten oder Messdateien |
| `git diff --check` und Dateireview | Erfolgreich | Nur erforderliche Messskript-, Test- und Dokumentationskorrekturen |

Neue Regressionen reproduzieren das Größenlimit mit 8454093 **künstlichen** Empfangsbytes und prüfen die separate 64-KiB-Grenze einschließlich Randwert, fehlerhafte und unvollständige Antworten, Redirects, Dokumentkollision, generische bzw. falsch gebundene `NOT_FOUND`-Antworten, fremde Projekte, Query-/Pfadmanipulation, Mutationsverbote und fehlerhafte Hub-Registrierung. Die tatsächliche Cleanup-Funktion wird für 100/500 Dokumente, einen späteren Vorprüfungsfehler und eine endlose Seitenquelle geprüft. Die vorhandenen Outputtests gegen das Überschreiben alter Runs bleiben Bestandteil der Suite. Das sind keine neuen wissenschaftlichen Latenzwerte.

Während der Umsetzung meldete die Benchmark-Typprüfung zunächst `TS2353`: Die aus JavaScript abgeleitete Optionssignatur enthielt nur den neuen Parameter mit Defaultwert, aber nicht `transport`/`onDiagnostic`. Eine explizite JSDoc-Optionsdeklaration korrigiert die Schnittstelle; danach bestanden Typprüfung und Regressionen. Bei der Gestaltung des Probepfads wurde außerdem eine reservierte `__...__`-Collection-ID vermieden. Es wurden keine Sicherheitsguards entfernt, um Prüfungen zum Bestehen zu bringen.

Geänderte Dateien: `scripts/evaluation-data-core.mjs` (optionale Protokollprobe, getrenntes Limit), `scripts/firestore-benchmark-safety.ts` (gemeinsame Policy/Factory und testbare Cleanup-Schleife), `scripts/firestore-benchmark.ts` (Verwendung und Metadaten), `scripts/firestore-benchmark-core.ts` (freigegebene Diagnosevorlage/Policyfehler), `tests/evaluation-transport.test.ts`, `tests/firestore-benchmark-safety.test.ts` und dieses Dokument. Anwendungscode, Rules, Projekt-/Paketkonfiguration, Lockfile und bestehende Evaluationsdaten bleiben unverändert. Kein Merge oder Deployment.

### Zeitnachweis einschließlich unterbrochenem Abschnitt

| Phase | Nachvollziehbare Zeitanker | Aussage |
| --- | --- | --- |
| Analyse vor dem Nutzungslimit, 08.12.2026 | Beginn 21:07:26 UTC / 22:07:26 Europe/Berlin; letzter expliziter Uhrzeitanker 21:09:05 UTC / 22:09:05 Europe/Berlin | **Mindestens 1 Minute 39 Sekunden (99 Sekunden)** sind belegt. Danach fanden noch Quellensuche und Agentenrückmeldungen statt; der genaue Abbruchzeitpunkt wurde nicht gemessen. Keine Änderungen oder abgeschlossenen neuen Tests in dieser Phase. |
| Fortsetzung am 09.12.2026 bis zum dokumentierten Abschlussprüfungsanker | 18:19:11–18:31:32 UTC / 19:19:11–19:31:32 Europe/Berlin | **12 Minuten 21 Sekunden (741 Sekunden)** gemessene verstrichene Interaktionszeit einschließlich Implementierung, Dokumentation, Regressionen, Review und Toolwartezeiten. |

Bis zu diesem letzten Zeitanker sind damit **mindestens 14 Minuten (840 Sekunden)** dieser Coverage-Limit-Korrektur belegt. Das ist bewusst **keine exakt rekonstruierte Gesamtdauer**: Der nicht zeitlich belegte Rest vor dem Nutzungslimit ist zusätzlich angefallen. Die lange Unterbrechung wird nicht als aktive Bearbeitungszeit ausgegeben; parallele Agentenzeiten werden nicht addiert. Git-Veröffentlichung und letzte Abschlusskontrollen nach dem Tabellenanker werden im Abschlussbericht separat zeitlich abgegrenzt. Die früher dokumentierten 23 Minuten 40 Sekunden der ursprünglichen Vorbereitung und die Zeiten der vorherigen Diagnosekorrektur werden nicht überschrieben oder dieser Nachbesserung zugerechnet.
