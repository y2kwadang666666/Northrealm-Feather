<div align="center">

# FEDER AUS DEM NORDLAND

### NORTHREALM FEATHER · 北境灵羽

**Lass deine Ideen Flügel bekommen.**

**有限算力，无限思想。**
*Limited computing power. Unlimited imagination.*

`Open Source` · `Leichtgewichtig` · `Ressourceneffizient` · `Lokale Modelle zuerst`

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [Русский](README.ru.md)

</div>
<p>
  <img alt="License" src="https://img.shields.io/badge/License-Apache--2.0-blue.svg">
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-%3E%3D22-purple.svg">
  <img alt="Dependencies" src="https://img.shields.io/badge/Dependencies-Zero-brightgreen.svg">
  <img alt="Deployment" src="https://img.shields.io/badge/Deployment-Portable-blueviolet.svg">
  <img alt="GUI" src="https://img.shields.io/badge/GUI-Built--in-orange.svg">
  <img alt="Models" src="https://img.shields.io/badge/Models-OpenAI--compatible-green.svg">
  <a href="https://github.com/y2kwadang666666/Northrealm-Feather/releases/latest"><img alt="Herunterladen" src="https://img.shields.io/badge/Herunterladen-v0.95.0%20%C2%B7%20Windows%20x64-2ea44f?style=for-the-badge&logo=windows&logoColor=white"></a>
</p>


---

<div align="center">

## Eine leichte, lokale Agent-Grundlage, gebaut für die GPU, die du bereits besitzt.

</div>


**Northrealm Feather ist eine reine lokale Agent-Grundlage für Entwickler** — ein sauberes,
schnelles, stabiles Laufwerk, das Verständnis, Planung, Gedächtnis, Scheduling und Ausführung
übernimmt. Es ist **kein** Sammelbecken eingebauter Funktionen, sondern eine schlanke Basis,
die Programmierer durch eine einheitliche Erweiterungs-Schnittstelle mit eigenen Tools erweitern.
Zwei Zielgruppen:

- **Heim-Nutzer / Tüftler:** installieren, auf ein lokales Modell zeigen, benutzen. Keine
  Einrichtung außer einem Modell-Service.
- **Programmierer:** eine stabile, schnelle, minimale Agent-Grundlage für lokale Entwicklung.
  Eigene Tools schreiben, einstecken, erweitern — ohne den Kern anzufassen.

**End-to-End optimiert für Niedrig-Präzisions-Modelle (Q4/Q5/Q8), Consumer-GPUs (6–8 GB VRAM)
und kleine KV-Caches (4K–8K Arbeitskontext).** Kein Rechenzentrum, kein 128K-Fenster, keine
Herstellerbindung. Feather ist so abgestimmt, dass ein 9B-quantisiertes Modell auf einem
Heim-PC in Sekunden echte Ingenieursarbeit erledigt — nicht in Minuten.


## Screenshots

| Frischer Chat | Unterhaltung |
|---|---|
| ![Neuer Chat](docs/screenshots/en/01-new-chat.png) | ![Unterhaltung](docs/screenshots/en/02-conversation.png) |

| Einstellungen | Modellauswahl |
|---|---|
| ![Einstellungen](docs/screenshots/en/03-settings.png) | ![Modellauswahl](docs/screenshots/en/04-model-menu.png) |
| Champion mode | Dual-Agent (Developer + Reviewer) |
|---|---|
| ![Champion mode](docs/screenshots/en/05-champion.png) | ![Dual-Agent](docs/screenshots/en/06-dual-agent.png) |

---

## Warum Feather

- **Start in ~250 ms.** Keine Installation, kein Build — ein Ordner, Doppelklick, fertig.
- **Läuft auf einer Heim-GPU.** Ausgelegt auf 6–8 GB VRAM, quantisierte Modelle und einen kleinen Arbeitskontext.
- **Keine Installation nötig.** Eine mitgelieferte Node.js-Laufzeit und reines JavaScript, ohne Framework oder Datenbank. Die drei Pakete für die Dokumenterzeugung (docx, exceljs, pptxgenjs) liegen dem Release bei.
- **Gedächtnis über Sitzungen.** Datierte Historie und Projektnotizen liegen auf der Festplatte, unabhängig von der Kontextgröße.
- **Mit jedem Modell nutzbar.** Jeder OpenAI-kompatible Endpoint, lokal oder in der Cloud, ohne Herstellerbindung.

- **Schützt deinen Modell-Service.** Feather behandelt das Modell-Backend als externe Fähigkeit, die es niemals ausschalten darf. Es erkennt das Profil jedes Backends (Ollama / llama.cpp / vLLM / Cloud / unbekannt) und passt die Anfrage-Intensität daran an; es verweigert es, einen Modell-Service zu starten, zu stoppen, neu zu starten, zu killen oder umzukonfigurieren — diese Entscheidung liegt beim Nutzer.
- **Schützt deine Umgebung.** Die Last wird pro Backend gedrosselt: Ollama startet konservativ, llama.cpp moderat, vLLM mit hoher Durchsatzrate, unbekannte Backends konservativ. Herabstufung ist schnell, Hochstufung langsam und beobachtet; pro Backend wird die Betriebserfahrung in einer kleinen lokalen Datei persistiert, so dass ein Neustart vorsichtig wiederaufnimmt.
- **Weicht nie von deinen Projektzielen ab.** Projektbeschränkungen leben im System-Prompt (ein permanenter, nie verdrängter Layer) und auf der Festplatte (abgelöste Anforderungen werden als ungültig markiert, nicht gelöscht). Selbst nach 10.000 Nachrichten bleibt das Projektziel erhalten — die Einschränkungen werden durch Architektur geschützt, nicht durch das Modellgedächtnis.

**Gebaut für die Consumer-GPU, die du bereits besitzt.** Feather ist ein universelles
**Agent Harness** für einen normalen Heim-PC statt für ein Rechenzentrum: **6–8 GB VRAM**,
ein **quantisiertes Modell** (Q4/Q5/Q8), ein **quantisierter KV-Cache** und ein **kleiner
KV-Cache** (4K–8K tatsächlich genutzter Kontext statt nomineller 128K). Alles ist innerhalb
dieser Grenzen auf ein einziges Ziel ausgerichtet: **Geschwindigkeit**. Feather bleibt
vollständig modellunabhängig — jeder OpenAI-kompatible Endpoint, lokal oder Cloud — doch lokale
Modelle auf bescheidener Hardware sind das primäre Designziel, kein Nachtrag.

**Reinheit durch Konstruktion.** Null Anwendungsabhängigkeiten, kein `npm install`, kein
Web-Framework, kein Electron, kein Datenbank-Daemon, kein Container, kein Installer, keine
Registry-Einträge, keine PATH-Änderungen. Das gesamte Produkt ist ein Ordner, der sofort
startet: eine mitgelieferte, versionsgenaue Node.js-Runtime plus reines JavaScript. Sonst
nichts — keine Plugins, keine Telemetrie, keine Hintergrunddienste.


## Kernfeatures

- **Unabhängiger Agent-Kern.** Eine vollständige Modell-Aufruf-Schleife mit Streaming, Tool-Ausführung und Zustandsverwaltung der Aufgaben – ohne externes Agent-Framework.
- **Modellunabhängig.** Funktioniert mit jedem OpenAI-kompatiblen Modell-Endpoint (lokal oder in der Cloud); lokale Modelle sind ein First-Class-Fall und kein nachträglicher Zusatz.
- **Aufgaben-Hierarchie.** Zerlegt komplexe Arbeit in Subtasks, die in isolierten Kontexten ausgeführt werden und so ein einzelnes Fenster vor irrelevanten Details schützen. Subtasks erben die Berechtigungen, das Abbruch-Signal und das Budget des Elternelements und melden ihre Ergebnisse zurück.
- **Aufmerksamkeitssteuerung.** Jeder Modell-Anfrage durchläuft einen einzigen Kontext-Builder, der ein Token-Budget durchsetzt, die Ziele und Einschränkungen des Nutzers schützt, doppelt auftretende Tool-Ausgaben zusammenführt und – nur wenn deterministisches Zuschneiden nicht ausreicht – auf eine semantische Zusammenfassung zurückfällt.
- **Zuverlässige Ausführung.** Ein 7-Zustands-Modell, eine seitenwirkungssichere Wiederherstellung (ein ungesicherter Tool-Aufruf wird nie blind erneut ausgeführt), ein Abbruch, der den Kindprozess-Baum tötet, und eine Befehlspolitik, die gefährliche Befehle vor ihrer Ausführung ablehnt.
- **Sitzungspersistenz.** Sitzungen werden als append-only-Ereignislogs gespeichert; eine Aufgabe kann nach einer Unterbrechung fortgesetzt werden, wobei bereits erledigte Arbeit erhalten bleibt.
- **Portables Deployment.** Ein einzelnes Verzeichnis mit eingebettetem Node.js-Runtime. Kein Installer, kein Paketmanager, keine Admin-Rechte.

## Schnellstart

Feather wird als portables Programm ausgeliefert. Lade das Release-Archiv herunter, entpacke es und führe `Start-GUI.cmd` (Windows) oder `node app/cli/main.mjs` aus (falls du bereits Node.js 22+ hast):

```
node app/cli/main.mjs doctor                       # Runtime, Konfiguration und verfügbare Modelle berichten
node app/cli/main.mjs run "Lies das src/-Verzeichnis und fasse zusammen, was dieses Projekt tut"
node app/cli/main.mjs run "Schreibe fizzbuzz.mjs, führe es aus und bestätige die ersten 15 Ausgaben"
node app/cli/main.mjs chat                         # interaktive Sitzung
node app/cli/main.mjs resume <task-id>             # eine unterbrochene Aufgabe fortsetzen
node app/cli/main.mjs log <session-id>             # das Ereignislog einer Sitzung prüfen
```

### Konfiguration

Bearbeite `config/feather.json`. Du kannst mehrere Modell-Endpoints definieren und zur Laufzeit auswählen:

```jsonc
{
  "activeModel": "local",              // aktuell aktiver Eintrag in "models"
  "models": [
    {
      "name": "local",
      "baseURL": "http://127.0.0.1:11434/v1",   // jeder OpenAI-kompatible Endpoint
      "modelId": "qwen3-8b",       // Modellname, so wie er von deinem Service gemeldet wird
      "contextWindow": 32768,      // logisches Kontextfenster, das das Harness anspeist
      "maxOutputTokens": 4096,
      "timeoutMs": 120000
    }
  ],
  "maxSteps": 12,                     // Schritt-Budget pro Aufgabe
  "language": "auto"                  // "zh" | "en" | "auto"
}
```

`Doctor` listet die Modelle, die von deinem konfigurierten Endpoint bereitgestellt werden, sodass du den exakten Modellnamen kopieren kannst. Ein Modell-Service ist eine von der Nutzerin bzw. dem Nutzer bereitgestellte externe Fähigkeit: Feather startet und bleibt nutzbar (Sitzungen, Konfiguration, Logs) auch dann, wenn der Service offline ist.

## Architektur

Feather ist ein einzelner Node.js-22+/-ESM-Prozess ohne externen Dienst, Framework oder Datenbank.

```
cli/main.mjs                 Einstiegspunkt: run / resume / chat / sessions / log / doctor
  core/loop.mjs              Agent-Schleife: Kontext bauen → Modell aufrufen → Tools ausführen → weiter
    core/context.mjs         Kontext-Builder (Budget, Arbeitsmenge, Dedupe, Kompaktierungs-Backstop)
    core/budget.mjs          Token-Schätzung und Budgetplanung
    core/state.mjs           Aufgaben-Zustandsautomat
    models/gateway.mjs       Streaming-Modellaufrufe, Fehlerklassifizierung, begrenztes Retry
    tools/registry.mjs       Tool-Ausführung, Timeout, Abbruch, Ausgabe-Budget
    tools/fs.mjs             Datei-Tools (list / read / write / edit / search)
    tools/terminal.mjs       Befehlsausführung (abbrechbar, Abbau des Prozess-Baums)
    storage/session.mjs      Sitzungspersistenz (Ereignislog + Artefakte)
  core/task.mjs              Aufgaben-Hierarchie (Subtasks in isolierten Kontexten)
  runtime/paths.mjs          Arbeitsraum-Pfad-Guard (Fail-Closed)
  runtime/policy.mjs         Befehl-Berechtigungs-Politik (Deny-List, Vorlauf-Wache)
```

Die vollständigen Modulverträge – Zustände, Datenformen, Fehlersemantik und die Regeln der Kontextschichtung – sind in [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md) dokumentiert.

## Gedächtnis

Feather speichert das Gedächtnis auf der Festplatte und lädt nur, was die aktuelle Aufgabe benötigt; die Gedächtniskapazität ist daher unabhängig vom Kontextfenster des Modells. Langfristige Erfahrungen werden aus dem nur-anhängenden Sitzungsereignisprotokoll nach Datum archiviert, die Projektkontinuität liegt in einer dreistufigen Struktur (Projektübersicht, Modulindex, Notizen pro Modul). Bei jedem Lauf wird das relevante Projektgedächtnis in den System-Prompt geladen und das Ergebnis danach zurückgeschrieben. Über das Werkzeug `search_memory` kann das Modell frühere Sitzungen und Projektnotizen bei Bedarf abrufen.

Unterschiede zu gängigen Ansätzen:

- **Keine Vektordatenbank, keine Embeddings, keine zusätzlichen Dienste.** Das Gedächtnis besteht aus dem vorhandenen Ereignisprotokoll und einfachen Markdown-Dateien; die Suche läuft deterministisch auf der CPU, ohne Fremdabhängigkeiten.
- **Kein Puffer mit fester Länge.** Der Verlauf wird nicht in einen einzigen rollenden Absatz verdichtet, sondern bleibt in datierten Dateien und wird bei Bedarf geladen, sodass alte Arbeit kein Kontextbudget verbraucht.
- **Projektzustand überdauert Sitzungen.** Projektkonventionen, Modulstruktur und erfasste Anforderungen werden in einer neuen Sitzung wieder geladen, statt jedes Mal aus dem Gespräch rekonstruiert zu werden.
- **Gedächtnis ist Daten, keine Anweisung.** Geladenes Gedächtnis wird als Referenzmaterial behandelt, nicht als Handlungsanweisung; explizite Benutzeranweisungen haben immer Vorrang.

## Leistung und Ressourcennutzung

Gemessen auf einem normalen Desktop mit Verbraucher-GPU; die Latenz betrifft lokale UI-Endpunkte, die Laufzeiten dieselbe 8K-Aufgabe unter zwei Konfigurationen. Die Zahlen stammen aus Läufen dieses Repositories und sind reproduzierbar.

### Latenz der lokalen Oberfläche (p50 / p95, ms)

```mermaid
xychart-beta
    title "Local GUI endpoint latency (ms)"
    x-axis ["page", "app.js", "style.css", "config", "list sessions", "create session"]
    y-axis "milliseconds" 0 --> 6
    bar [1.0, 1.4, 1.1, 0.6, 0.8, 3.0]
    line [2.0, 2.2, 1.9, 0.8, 0.9, 5.2]
```

### Präfixstabilität: gleiche 8K-Aufgabe, zwei Anordnungen

```mermaid
xychart-beta
    title "Prefix reuse rate by list position"
    x-axis ["original position", "end of request"]
    y-axis "percent" 0 --> 100
    bar [44.1, 54.7]
```

Das Verschieben der Entfernungsliste an das Ende der Anfrage erhöhte die Präfix-Wiederverwendung von 44,1 % auf 54,7 % und verkürzte die Aufgabenzeit von 27,2 s auf 20,6 s (−24 %). Bei 16K erreichte die Wiederverwendung innerhalb der Aufgabe 81,9 %.

### Aufgabe-Durchsatz

```mermaid
xychart-beta
    title "Tasks completed per run (9B, local)"
    x-axis ["8-task eval", "10-task stability", "30-task long session", "20-task resource audit"]
    y-axis "tasks" 0 --> 35
    bar [8, 10, 30, 20]
```

| Lauf | Aufgaben | Gesamtzeit | Ø / Aufgabe | p50 | p95 | Fehler |
|---|---|---|---|---|---|---|
| Fähigkeits-Referenz (6 Kategorien) | 12 | 88,5 s | 7,4 s | 6,6 s | 12,6 s | 0 |
| Stabilität, 10 Aufgaben | 10 | 67,6 s | 6,8 s | — | — | 0 |
| Lange Sitzung, 30 Aufgaben | 30 | 106,1 s | 3,5 s | — | — | 0 |
| Ressourcen-Audit, 20 Aufgaben | 20 | — | — | — | — | 0 |
| 8-Aufgaben-Eval (T01–T08) | 8 | 50,0 s | 6,2 s | 6,2 s | 14,3 s | 0 |

30 aufeinanderfolgende Aufgaben in einer Sitzung werden in **106 s** (Ø 3,5 s) abgearbeitet, mit **0 Kontextüberlauf, 0 Stillständen ohne Fortschritt, 0 Fehlern** und einer RSS-Differenz von 24,7 MiB über den gesamten Lauf.

### Kleine-Modell-Fähigkeit (qwen3.5:4b, 4B)

| Szenario | Ergebnis |
|---|---|
| Cross-Session-Projekt-Wiederherstellung | PASS |
| Quermodul-Arbeit | PASS |
| Anforderungsänderung während der Aufgabe | PASS |
| Komplette Einzel-Aufgabe mit langer Kette (8 Schritte) | PASS |
| Tool-Fehler → Selbstreparatur | PASS |
| Erreichtes Ziel: keine unnötigen Änderungen | PASS |

Ein 4B-quantisiertes Modell erledigt mehrstufige Ingenieursarbeit — Lesen, Bearbeiten, Ausführen, Verifizieren — mit 0 externen Diensten.

### Gedächtnisabruf (qwen3.5:4b)

| Szenario | Ergebnis |
|---|---|
| Cross-Session-Projekt-Wiederherstellung (R01) | PASS |
| Cross-Modul-Kontext (R02) | PASS |
| Anforderungsänderung (R03) | PASS |

### Ressourcen-Fußabdruck

| Metrik | Wert |
|---|---|
| RSS-Wachstum über 20 Aufgaben | 3,2 MiB gesamt (~160 KB / Aufgabe) |
| Heap-Wachstum über 20 Aufgaben | 680 KB gesamt (~34 KB / Aufgabe) |
| Leerlauf-Wiederherstellung nach GC | 12 KB RSS, 22 KB Heap |
| RSS über 30-Aufgaben-Sitzung | 53,7 → 79,6 MiB (24,7 MiB Delta) |

### Multi-Backend-Akzeptanz (v0.5.0)

Das Harness wurde gegen vier lokale Backends getestet, jedes über Feathers eigenen `chatStream`-Pfad (nicht rohes HTTP): Modell-Discovery, Profil-Erkennung, eine echte Frage, ein Tool-Aufruf, Streaming und ein Health-Check. Alle vier bestanden mit 0 Anomalien.

| Backend-Klasse | Modell-Klasse | Erkanntes Profil | Q&A | Tool-Aufruf | Health |
|---|---|---|---|---|---|
| Ollama (Ein-Prozess) | 9B, Q4 | ollama / konservativ | 1624 ms | 1121 ms | 207 ms |
| vLLM (Batch-Server) | 27B dense | vllm / hoher Durchsatz | 317 ms | 527 ms | 22 ms |
| llama.cpp (MTP) | 27B dense, PQ2_0, 240K ctx, spekulativ | llama-cpp / moderat | 648 ms | 607 ms | 75 ms |
| Strata (MoE) | QWEN4 35B MoE, 256K ctx, 8070 Experten | llama-cpp / moderat | 1768 ms | 4559 ms | 11 ms |

Q&A ist eine kurze Faktfrage („antworte nur mit der Zahl"); Tool-Aufruf ist eine `get_weather`-Anfrage; Health ist eine Modell-Liste-Runde. Das MoE-Backend ist am langsamsten beim ersten kalten Request (Experten werden in den VRAM geladen), erreicht aber 111–127 tok/s nach dem Caching; vLLM ist das stabilste (108 / 115 / 115 ms bei drei aufeinanderfolgenden Requests, ~7 ms Streuung).

### End-to-End-Agent-Latenz (MoE-Backend, v0.5.0)

Fünf repräsentative Aufgaben, je zweimal ausgeführt (R1 = kalt, R2 = warmer Cache) durch den vollständigen AgentLoop (Kontext-Bau → Modell-Aufruf → Tool-Ausführung → Verifizierung):

| Aufgabe | R1 gesamt | R2 gesamt | R2 TTFT | R2 tok/s | Ergebnis |
|---|---|---|---|---|---|
| Einfache Frage | 163 ms | 46 ms | 30 ms | 43,5 | PASS |
| Reasoning | 851 ms | 57 ms | 34 ms | 35,1 | PASS |
| Code-Generierung | 1178 ms | 161 ms | 27 ms | 111,8 | PASS |
| Tool-Aufruf | 1711 ms | 241 ms | 25 ms | 112,0 | PASS |
| Lange Ausgabe (107 tok) | 2729 ms | 846 ms | 24 ms | 126,5 | PASS |

10 / 10 erfolgreich; Ø gesamt 798 ms, Ø TTFT 338 ms, aggregiert 40,5 tok/s. Der Warm-Cache-TTFT bleibt unter 35 ms, daher ist der Harness-Overhead (Streaming, Lastkontrolle, Tool-Konvergenz) vernachlässigbar gegenüber der Modellzeit.

### Gedächtnis driftet nicht (v0.5.0)

Projektziele werden in zwei Orten gespeichert, die die Eviktions-Schicht nie berührt: dem System-Prompt (permanent) und dem Projekt-Speicher auf Festplatte (abgelöste Anforderungen werden als ungültig markiert, nicht gelöscht). Ein Kontext-Builder-Stresstest bestätigt diese Garantie:

| Alt-Aufgaben-Nachrichten in Historie | Bauzeit | Finale Anfrage | Eviziert | Projektziel erhalten |
|---|---|---|---|---|
| 500 | 40 ms | 484 tok | 63K tok | ja |
| 1.000 | 59 ms | 485 tok | 127K tok | ja |
| 5.000 | 182 ms | 505 tok | 675K tok | ja |
| 10.000 | 354 ms | 507 tok | 1,36M tok | ja |

Nach 10.000 Nachrichten Historie ist die ausgehende Anfrage weiterhin ~507 Token und die Projektbeschränkungen intakt — das Modell wird nie aufgefordert, das Ziel „zu erinnern", weil das Ziel in der geschützten Schicht lebt, nicht in der Nachrichten-Historie. Eine Anforderungsänderung macht den alten Eintrag auf Festplatte ungültig (er kommt beim nächsten Lesen nicht zurück), und ein Modells-Gegenvorschlag wird nie zu einer protokollierten Nutzeranforderung hochgestuft. 31 deterministische Tests decken diese Pfade ab; 388 / 388 bestanden.

Feather ist so konzipet, den tatsächlichen Nutzen der Intelligenz zu erhöhen, die ein gegebenes Modell bereits besitzt, anstatt ein größeres Modell zu verlangen:

- **Weniger verschwendete Tokens.** Deduplizierung zusammenführt byte-identische Tool-Ausgaben; die Arbeitsmenge behält aktuelle Arbeit und verdrängt nur ältere, wiederherstellbare Details; eine semantische Zusammenfassung wird nur dann aufgerufen, wenn deterministisches Zuschneiden das Budget nicht erfüllen kann.
- **Präfix-Stabilität.** Der Systemprompt ist byte-stabil, sodass ein Modell-Backend seinen KV-Cache-Präfix über Anfragen hinweg wiederverwenden kann. Jede Anfrage erfasst einen Präfix-Hash als Indikator der logischen Präfix-Stabilität (keine physische Cache-Trefferquote).
- **Begrenzte Arbeit.** Ein Schritt-Budget pro Aufgabe und ein No-Progress-Detektor stoppen unproduktive Schleifen, anstatt sie bis zum Limit laufen zu lassen.

Die exakten, umgebungsspezifischen Zahlen hängen von dem verwendeten Modell und der Hardware ab; das Projekt führt gemessene Baselines in seinen internen Audit-Materialien.

## Erweiterungs-API (v0.8.0)

v0.8.0 definiert die **generische Tool-Erweiterungs-Schnittstelle**. Programmierer können eigene Tools als eigenständige ES-Module-Dateien registrieren — ohne Kernänderung, ohne Rebuild, ohne Plugin-Framework.

### Modul-Vertrag

Jede Erweiterung ist eine `.mjs`-Datei im Erweiterungs-Verzeichnis (Standard `~/.feather/data/extensions/`, überschreibbar via `FEATHER_EXTENSIONS_DIR`):

```javascript
export default {
  name: 'my_tool',           // eindeutiger Bezeichner (snake_case)
  description: 'What it does.',  // das Modell liest dies, um zu entscheiden, wann es aufruft
  parameters: {              // JSON-Schema-Untermenge
    type: 'object',
    properties: {
      input: { type: 'string', description: 'Input' },
    },
    required: ['input'],
  },
  sideEffect: false,        // true = kann externen Zustand ändern
  timeoutMs: 30000,         // Ausführung-Timeout (Standard 30 s)

  async handler(args, ctx) {
    // args: validierte Parameter vom Modell
    // ctx:  { workspace: { resolve(path), root }, signal, dataDir }
    return { content: 'result text sent back to the model' };
  },
};
```

### Was Feather bereitstellt

| Aspekt | Gehandhabt von |
|---|---|
| Discovery | Start-Scan von `.mjs`-Dateien (sortiert, deterministisch) |
| Registrierung | `registry.register()` — gleicher Pfad wie eingebaute Tools |
| Parameter-Validierung | JSON-Schema-Untermenge (type / required / enum) |
| Ausführung | Einheitlicher Executor: Timeout / Abbruch / Ausgabe-Budget |
| Ergebnis-Lieferung | Strukturiertes Ergebnis → Tool-Nachricht → Modell sieht es im nächsten Schritt |
| Fehler-Isolation | Ein kaputtes Modul blockiert keine anderen und nicht den Start |
| Namenskonflikt | Eingebaute Tools werden nie überschrieben (Fail-Closed) |

### Was Feather **nicht** bereitstellt

- Plugin-Marktplatz, Abhängigkeitsmanager oder Versions-Resolver
- Multi-User-Berechtigungen oder Unternehmens-Zugriffskontrolle
- Hot-Reload oder Hintergrund-Watcher
- OS-Level-Sandbox (Erweiterungen laufen mit den eigenen Rechten des Prozesses — es ist vertrauenswürdiger Code, den du geschrieben oder bewusst installiert hast)

### Entwickler-Workflow

```bash
# 1. Tool ins Erweiterungs-Verzeichnis legen
cp my-tool.mjs ~/.feather/data/extensions/

# 2. Feather neu starten — das Tool wird automatisch registriert
#    stderr: [ext] my-tool.mjs: tool "my_tool" registered

# 3. Das Modell sieht es jetzt und kann es aufrufen
$ feather run "Use my_tool to process report.csv"
```

Vollständige Referenz: [docs/EXTENSION_DEVELOPMENT.md](docs/EXTENSION_DEVELOPMENT.md).
Lauffähiges Beispiel: [examples/extensions/file-info.mjs](examples/extensions/file-info.mjs).


### v0.9.0 — 4-Group Adaptive Benchmark (qwen38-27b-vllm, 12/15)

Four groups × three file tiers (S=2 files, M=6 files, L=15 files), each run through
the full AgentLoop with `--no-adaptive` (deterministic path, no subtask delegation):

| Group | Config | S (2 files) | M (6 files) | L (15 files) |
|---|---|---|---|---|
| A | layering off, attention off | 14054 tok, 2 req, PASS | 15727 tok, 2 req, PASS | 19619 tok, 2 req, PASS |
| B | layering on, attention off | 14630 tok, 2 req, PASS | 16303 tok, 2 req, PASS | 20110 tok, 2 req, PASS |
| C | layering off, attention on | 14054 tok, 2 req, PASS | 15727 tok, 2 req, PASS | 19619 tok, 2 req, PASS |
| D | all on | 14630 tok, 2 req, PASS ×3 | 16303 tok, 2 req, PASS ×3 | 20110 tok, 2 req, PASS ×3 |

D vs A token overhead: **2–4%** (was 7–14% on 12/06 baseline). D group ran 3× per tier
for stability; all 18 runs passed with 0 failures, 0 subtasks, 0 compactions.
TTFT: 97–258 ms (warm), first request 468–1620 ms (cold).

### v0.9.0 — B-E Benchmark (qwen3.5:9b Ollama, 12/15)

Baseline (layering off) vs adaptive (layering auto), S (2 files) and L (8 files), 3 runs each:

| Run | Config | Tier | Avg Token | Avg Requests | Median Wall | Median Cached | Success |
|---|---|---|---|---|---|---|---|
| AS | baseline | S (2) | 28792 | 3 | 6041 ms | 25980 | 3/3 |
| AL | baseline | L (8) | 242435 | 9 | 21288 ms | 226116 | 3/3 |
| ES | adaptive | S (2) | 29935 | 3 | 5904 ms | 27126 | 3/3 |
| EL | adaptive | L (8) | 251019 | 9 | 21399 ms | 234711 | 3/3 |

Adaptive mode adds **~4% tokens** (ES vs AS: 29935 vs 28792; EL vs AL: 251019 vs 242435)
for the layering overhead. Wall time is within 2% between baseline and adaptive.
TTFT after cold start: 112–215 ms (S), 118–276 ms (L). Cached tokens: 85–93% of prompt.
All 12 runs passed, 0 failures, 0 compactions, 0 subtasks.


## Roadmap
- **v0.95.0** — Release des Engineering-Workflows. Hinzugefügt: Code-Intelligenz (Symbol-Suche, Definition- und Referenzabfrage, Queldatei-Abhängigkeitsanalyse, statische Call-Graph-Auswirkungsanalyse), präzises Bearbeiten (exakte Textzuordnung, Mehrfachstellen-Bearbeitung, Mehrdatei-Stapelbearbeitung mit Checkpoint-Wiederherstellung), dateibasierte Task-Snapshots mit Änderungsprüfung und Rücknahme auf Einzeldatei-/Task-Ebene (GUI und CLI), Projekt-AGENTS.md-Erkennung in der Workspace-Wurzel und in Unterverzeichnissen (auf die Dateien beschränkt, auf die jede Konvention zutrifft), verbesserte Browser-Darstellung und Screenshot-Erfassung plus grundlegendes multimodales Tool-Feedback. Behoben: übermäßige Titelgrößen in der Seitenleiste des Konversationsverlaufs (Seitenleisten-Titel zurück auf 12,5 px, Chat-Header-Titel bleibt bei 15,5 px). Beim Neuführen oder Aktualisieren einer Konversation werden die aufklappbaren Tool-Aufruf-Gruppen und der segmentierte Kollaborationsbericht wiederhergestellt; die Erfolgs-/Fehlzahlen stammen aus strukturierten Tool-Ergebnissen. 1223 Automatisierte Tests bestanden.
- **v0.9.0** — Major release: dual-Agent collaboration (Developer + Reviewer), AI Champion competition with arbitration, free model role assignment, full GUI internationalization (10 languages), model configuration center, file preview (SVG/HTML/PNG/TXT/JSON with source toggle), adaptive load control, dynamic execution budget, project memory, 1004 automated tests.

- **v0.8.2** — Natives Dokumentenerstellungs-Fundament veröffentlicht: Word (Erstellen / Bilder / Tabellen / Abschnitte), Excel (Erstellen / mehrere Blätter / Formeln / bedingtes Formatieren / **natürlich editierbare native Charts** — Balken/Linien/Torte), PowerPoint (Erstellen / Layouts / Bilder / basisch visuelles Design), Markdown, HTML, Multi-Quellen-Dokument-Synthese, Änderung bestehender Word-Dokumente, Dokumenten-Lektüre und Anhang-Handhabung, einheitlicher GUI/CLI/Unteraufgabe-Tool-Einstieg. 667/669 automatisierte Tests, mit echtem Microsoft Excel 16 verifiziert (5/5 Szenarien, ohne Reparatur-Dialog).
- **v0.8.0** — Dokumentenerstellung: H1-Überschriften in Markdown→Word/Excel/PPT, native Excel-Chart-Referenzen mit korrekten Blatt-Namen, Multi-Quellen-Zusammenführung, Word-Dokumentmodifikation (modify_word_doc), 77/77 Dokument-Tests, MS Office COM verifiziert.
- **v0.7.0** — Datenschutzaufwertung: Mülleimer-Zuverlässigkeit (EXDEV-Fehlertoleranz + Wiederherstellungsprüfung + Metadatenschutz + 18 Fehlerinjektionstests), Git-Proxy-Verbindlichkeitsprüfung.
- **v0.6.2** — Projektmülleimer, Git-Proxy, Löschbefehl-Interception mit Git-Schutz.
- **v0.6.1** — Git-natives Entwickeln, `http_get`-Tool, Proxy-Unterstützung (HTTP/HTTPS/SOCKS5).
- **v0.6.0** — Erweiterungs-API: generische Tool-Schnittstelle, Entwicklerdokumentation, Referenzbeispiele.
- Office-Dokumenteneditierung als erster Community-Erweiterungsfall (nicht im Kern).
- Abstimmung der semantischen Kompaktierung unter anhaltendem Kontextdruck.
- Reichere GUI-Fähigkeiten: Anhänge, Drag-and-Drop-Bilder und pro Modell optionale Reasoning-Optionen.
- Vergleichende Benchmarks gegen andere Agent-Harnesses unter identischen Modell- und Hardwarebedingungen.
- Multi-GPU und reine CPU-Backends.


## Mitwirken

Issues und Pull Requests sind willkommen. Die Codebasis ist bewusst klein; bevorzugt werden Beiträge, die den Kern schlank und abhängigkeitsfrei halten. Siehe [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md) für die Modulgrenzen und den Änderungsprozess.

## Lizenz

**Apache License 2.0. Siehe [LICENSE](LICENSE).**

Die eingebettete Node.js-Runtime ist Drittanbieter-Software unter MIT-Lizenz; siehe `licenses/THIRD-PARTY-NOTICES.md` im Release-Paket.

---

<div align="center">

**Lass deine Ideen Flügel bekommen.**

*Let your ideas take flight.*

</div>
