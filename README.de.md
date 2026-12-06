<div align="center">

# FEDER AUS DEM NORDLAND

### NORTHREALM FEATHER · 北境灵羽

**Lass deine Ideen Flügel bekommen.**

`Open Source` · `KI-nativ` · `Lokale LLMs freundlich` · `Unabhängige Entwicklung`

***Begrenzte Rechenleistung. Unbegrenzte Vorstellungskraft.***

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [Русский](README.ru.md)

</div>

---

## Warum es dieses Projekt gibt

Eine Feder ist leicht – und kann doch vom Wind sehr weit getragen werden.

Dasselbe gilt für Ideen: Niemand sollte die Möglichkeit verlieren, zu erforschen, zu lernen, zu gestalten und eigene Vorstellungen Wirklichkeit werden zu lassen – nur weil ihm kein GPU-Cluster, keine Spitzen-Grafikkarte oder kein großzügiges Cloud-Budget zur Verfügung steht.

Feather muss nicht die stärkste KI der Welt sein. Es muss das sein, was *dein* Denken weiter trägt, als du allein kommst.

Feather betont weder, wie leistungsfähig ein Modell ist, noch wie teuer die Hardware sein muss. Es betont dies: **Egal wie viel Rechenleistung du hast – du solltest nie die Chance verlieren, zu erforschen, zu erschaffen und deine eigenen Ideen Wirklichkeit werden zu lassen.**

> **Eine Feder ist leicht. Denken hat kein Gewicht. Schaffen sollte keine Grenzen haben.**

---

## Marke

**Mission**

> Ideen so frei wie eine Feder. Schaffen nicht länger durch Rechenleistung begrenzt.
>
> Northrealm Feather trägt deine Ideen und lässt sie weiter fliegen.

**Slogan**

> **Leicht packen. Weit denken.**
>
> *Let your ideas take flight.*

**Bezeichnungen**

| Element | Name |
|---|---|
| Vollständiger Name (Chinesisch) | 北境灵羽 |
| Vollständiger Name (Englisch) | NORTHREALM FEATHER |
| Kurzname (Chinesisch) | 灵羽 |
| Produkt | Feather Agent |
| Kern-Engine | Feather Core |
| Engineering-Name | Northrealm Feather |

**Die Northrealm-Familie**

| Produkt | Wofür es steht |
|---|---|
| 北境灵典 · CODEX | Wissen zur Kraft werden lassen |
| 北境灵枢 · NEXUS | Intelligenz erweitert Möglichkeit |
| 北境灵导 · LINGDAO | Management kehrt zur Ordnung zurück |
| **北境灵羽 · FEATHER** | **Ideen weiter fliegen lassen** |

---

## Was Feather ist

Ein unabhängig entwickelter, leichter, universeller **Agent Harness**.

- Läuft in **einem einzigen Prozess**: kein Datenbankserver, kein Dauer-Daemon, kein Container.
- **Modellunabhängig**: funktioniert mit leistungsfähigen Cloud-Modellen und mit kleinen lokalen Modellen auf Consumer-GPUs.
- **Für reale Grenzen entwickelt**: begrenzter VRAM, quantisierte Gewichte, kleiner KV-Cache, 8K–32K-Kontextfenster.
- **Drei Kern-Engines**: Ausführungslogik, Aufgaben-Hierarchie, Aufmerksamkeitssteuerung.

Der Wert von Feather ist kein klügeres Modell, sondern **mehr tatsächliche Arbeit aus der Intelligenz zu holen, die das Modell bereits hat** – mit weniger Tokens, weniger wiederholtem Prefill und höherer Erfolgsquote.

## Was Feather nicht ist

- Kein Chat-Client, der eine Modell-API umhüllt.
- Kein dünner Wrapper um ein anderes Agent-Framework.
- Kein Plugin-Marktplatz, keine Enterprise-Plattform, kein Multi-Agent-Gesellschaftssimulator.
- Kein Fork, keine Übersetzung und kein Umbranding eines bestehenden Agent-Produkts.

Architektur, Modulgrenzen, Datenstrukturen und Code sind Feathers eigene Implementierung.

---

## Ziele

### Ziel 1 — Ein wirklich guter universeller Agent-Kern

Ein Agent Harness fertigstellen, das **eigenständig läuft, über lange Zeit arbeitet und komplexe Aufgaben fortlaufend ausführt**.

Feather ist kein Chat-Client für ein Modell und keine Peripherie-Anwendung, die ein anderes Agent-Framework zum Funktionieren braucht.

Es muss **Ausführungs-Engine, Modellaufruf-Mechanismus, Aufgabenorganisation, Aufmerksamkeitssteuerung, Zustandsverwaltung und Fehlerwiederherstellung** selbst besitzen.

### Ziel 2 — Effiziente Ausführung bei geringen Ressourcen

| Problem der Nutzer | Was Feather lösen muss |
|---|---|
| Zu wenig VRAM | Unnötigen Kontext- und Nebenläufigkeitsbedarf reduzieren |
| Langsamer Prefill | Wiederholte Eingaben und Neuberechnungen vermeiden |
| Langsamer Decode | Unnützen Output und überflüssiges Reasoning kappen |
| Kleiner KV-Cache | Effektive Kontextnutzung erhöhen |
| Geringe KV-Cache-Präzision | Informationsstörungen bei langem Kontext verringern |
| Geringe Quantisierungspräzision | Instruktionsbefolgung und Tool-Zuverlässigkeit verbessern |
| Begrenzte kleine Modelle | Kognitive Last pro Aufgabe senken |
| Lange Aufgaben brechen ab | Zuverlässige Zustandspersistenz und Wiederaufnahme |
| Vergessen nach Kompaktierung | Höhere Treue bei der Kontextkompaktierung |
| Modell wiederholt dieselben Aktionen | Ineffiziente Schleifen und Doppelarbeit erkennen |

---

## Aktueller Stand

> **Phase 0 — Architekturdefinition und Engineering-Vorbereitung.**
> **Es gibt noch keinen lauffähigen Agenten. Diese Seite behauptet keine Funktion ohne echten Laufzeitnachweis.**

| Phase | Inhalt | Status |
|---|---|---|
| 00 | Architektur, Tech-Stack, Modulgrenzen, Baseline | **in Arbeit** |
| 01 | Agent-Kern: Modellaufrufe, Ausführungsschleife, Streaming, Basistools | geplant |
| 02 | Ausführungszuverlässigkeit: Persistenz, Fehlerklassen, Retries, Abbruch, Wiederaufnahme | geplant |
| 03 | Aufgaben-Hierarchie: Zerlegung, Kontextisolation, Ergebnisrückgabe | geplant |
| 04 | Aufmerksamkeitssteuerung: Token-Budget, Admission, Pruning, Kompaktierung | geplant |
| 05 | Optimierung für wenig Ressourcen: 32K-Fenster, kleine Modelle, Quantisierung, Cache-Wiederverwendung | geplant |
| 06 | Minimale Produktoberfläche: CLI/UI, Modellkonfiguration, Sitzungen, Laufstatus | geplant |
| 07 | Langzeit-Stresstests: Dauerbetrieb, Fehlerinjektion, Leck-Erkennung | geplant |
| 08 | Vergleich mit vergleichbaren Harnesses unter identischen Bedingungen | geplant |
| 09 | Offizielles Open-Source-Release | geplant |

---

## Engineering-Prinzipien

1. **Korrektheit der Aufgabe** vor allem anderen.
2. **Ausführungsstabilität** vor Geschwindigkeit.
3. **Echter Aufgaben-Durchsatz** vor Token-Zahlen.
4. **Token- und KV-Cache-Effizienz** vor architektonischer Eleganz.
5. **Overhead des Frameworks** bewusst klein.
6. **Oberflächen-Politur** zuletzt.

Nicht verhandelbare Regeln:

- Ein Modell, das „fertig" sagt, ist kein Nachweis, dass die Aufgabe fertig ist.
- Ein unbekanntes Tool-Ergebnis wird niemals blind erneut ausgeführt – zuerst wird der Seiteneffekt geprüft.
- „Definiert", „implementiert", „verdrahtet", „ausgeführt", „verifiziert", „geliefert" sind sechs verschiedene Zustände; wir vermischen sie nicht.

---

## Lizenz

**Noch offen.** Aktuell wird [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0) bevorzugt. Bis zur formalen Entscheidung wird keine Lizenzdatei beigelegt.

---

<div align="center">

**Für alle gebaut. Optimiert für die Hardware, die du bereits hast.**

*Ein Geschenk an die Open-Source-KI-Community.*

**Begrenzte Rechenleistung. Unbegrenzte Vorstellungskraft.**

</div>

---

## Green release (portable, zero-install)

**Unzip. Double-click `Start.cmd`. That is the entire installation.**

No `npm install`, no Python, no Java, no database server, no daemon, no container, no admin rights,
no PATH changes, no registry writes. Feather bundles its own pinned Node.js runtime and derives every
path from **where the program lives** — so it runs from a Chinese path, a path with spaces, another
drive, or any working directory, and keeps its config and history when the folder is moved.
There are **zero third-party application dependencies**, and the program still starts when the
model service is offline.
