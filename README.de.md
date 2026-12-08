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
  <a href="https://github.com/y2kwadang666666/Northrealm-Feather/releases/latest"><img alt="Download" src="https://img.shields.io/badge/Download-v0.6.0%20%C2%B7%20Windows%20x64-2ea44f?style=for-the-badge&logo=windows&logoColor=white"></a>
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

---

## Warum Feather

- **Start in ~250 ms.** Keine Installation, kein Build — ein Ordner, Doppelklick, fertig.
- **Läuft auf einer Heim-GPU.** Ausgelegt auf 6–8 GB VRAM, quantisierte Modelle und einen kleinen Arbeitskontext.
- **Null Abhängigkeiten.** Eine mitgelieferte Node.js-Laufzeit und reines JavaScript, ohne Framework oder Datenbank.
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

Feather ist ein einzelner Node.js-22+/-ESM-Prozess mit null dritten Abhängigkeiten.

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

Feather ist so konzipet, den tatsächlichen Nutzen der Intelligenz zu erhöhen, die ein gegebenes Modell bereits besitzt, anstatt ein größeres Modell zu verlangen:

- **Weniger verschwendete Tokens.** Deduplizierung zusammenführt byte-identische Tool-Ausgaben; die Arbeitsmenge behält aktuelle Arbeit und verdrängt nur ältere, wiederherstellbare Details; eine semantische Zusammenfassung wird nur dann aufgerufen, wenn deterministisches Zuschneiden das Budget nicht erfüllen kann.
- **Präfix-Stabilität.** Der Systemprompt ist byte-stabil, sodass ein Modell-Backend seinen KV-Cache-Präfix über Anfragen hinweg wiederverwenden kann. Jede Anfrage erfasst einen Präfix-Hash als Indikator der logischen Präfix-Stabilität (keine physische Cache-Trefferquote).
- **Begrenzte Arbeit.** Ein Schritt-Budget pro Aufgabe und ein No-Progress-Detektor stoppen unproduktive Schleifen, anstatt sie bis zum Limit laufen zu lassen.

Die exakten, umgebungsspezifischen Zahlen hängen von dem verwendeten Modell und der Hardware ab; das Projekt führt gemessene Baselines in seinen internen Audit-Materialien.

## Roadmap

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
