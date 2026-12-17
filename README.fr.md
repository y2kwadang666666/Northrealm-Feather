<div align="center">

# PLUME DU ROYAUME DU NORD

### NORTHREALM FEATHER · 北境灵羽

**Laissez vos idées prendre leur envol.**

**有限算力，无限思想。**
*Limited computing power. Unlimited imagination.*

`Open source` · `Léger` · `Efficace en ressources` · `Modèles locaux d'abord`

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [Русский](README.ru.md)

</div>
<p>
  <img alt="License" src="https://img.shields.io/badge/License-Apache--2.0-blue.svg">
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-%3E%3D22-purple.svg">
  <img alt="Dependencies" src="https://img.shields.io/badge/Dependencies-Zero-brightgreen.svg">
  <img alt="Deployment" src="https://img.shields.io/badge/Deployment-Portable-blueviolet.svg">
  <img alt="GUI" src="https://img.shields.io/badge/GUI-Built--in-orange.svg">
  <img alt="Models" src="https://img.shields.io/badge/Models-OpenAI--compatible-green.svg">
  <a href="https://github.com/y2kwadang666666/Northrealm-Feather/releases/latest"><img alt="Télécharger" src="https://img.shields.io/badge/Télécharger-v0.95.0%20%C2%B7%20Windows%20x64-2ea44f?style=for-the-badge&logo=windows&logoColor=white"></a>
</p>


---

<div align="center">

## Une base Agent locale légère, conçue pour le GPU que vous possédez déjà.

</div>


**Northrealm Feather est une base Agent locale pure pour les développeurs** — un runtime
propre, rapide et stable qui gère la compréhension, la planification, la mémoire, la
programmation et l'exécution. Ce n'est **pas** un ensemble de fonctions intégrées, mais une
base épurée que les programmeurs étendent avec leurs propres outils via une interface
d'extension unifiée. Deux audiences :

- **Utilisateurs domestiques / bricoleurs :** installer, pointer vers un modèle local,
  utiliser. Aucune configuration au-delà d'un service de modèle.
- **Programmeurs :** une base Agent stable, rapide et minimale pour le développement local.
  Écrivez vos propres outils, branchez-les, étendez — sans toucher au cœur.

**Optimisé de bout en bout pour les modèles de basse précision (Q4/Q5/Q8), les GPU de
consommation (6–8 Go VRAM) et les caches KV petits (4K–8K de contexte de travail).** Pas
de datacenter, pas de fenêtre 128K, pas de verrouillage éditeur. Feather est réglée pour
qu'un modèle 9B quantifié sur un PC domestique accomplisse un vrai travail d'ingénierie
en secondes — pas en minutes.


## Captures d'écran

| Nouvelle conversation | Conversation |
|---|---|
| ![Nouvelle conversation](docs/screenshots/en/01-new-chat.png) | ![Conversation](docs/screenshots/en/02-conversation.png) |

| Paramètres | Sélecteur de modèle |
|---|---|
| ![Paramètres](docs/screenshots/en/03-settings.png) | ![Sélecteur de modèle](docs/screenshots/en/04-model-menu.png) |
| Champion mode | Dual-Agent (Developer + Reviewer) |
|---|---|
| ![Champion mode](docs/screenshots/en/05-champion.png) | ![Dual-Agent](docs/screenshots/en/06-dual-agent.png) |

---

## Pourquoi Plume

- **Démarrage en ~250 ms.** Aucune installation ni compilation : un dossier, un double-clic.
- **Fonctionne sur un GPU domestique.** Conçu pour 6–8 Go de VRAM, des modèles quantifiés et un contexte de travail réduit.
- **Aucune installation.** Un runtime Node.js intégré et du JavaScript simple, sans framework ni base de données. Les trois paquets utilisés pour générer des documents (docx, exceljs, pptxgenjs) sont fournis dans le dossier de release — rien à installer.
- **Mémoire entre les sessions.** L'historique daté et les notes de projet résident sur disque, indépendamment de la taille du contexte.
- **Compatible avec tout modèle.** Tout endpoint compatible OpenAI, local ou cloud, sans dépendance à un fournisseur.

- **Protège votre service de modèle.** Feather considère le backend de modèle comme une capacité externe qu'elle ne doit jamais arrêter. Elle détecte le profil de chaque backend (Ollama / llama.cpp / vLLM / cloud / inconnu) et adapte l'intensité des requêtes ; elle refuse de démarrer, arrêter, redémarrer, tuer ou reconfigurer un service de modèle — cette décision appartient à l'utilisateur.
- **Protège votre environnement.** La charge est régulée par backend : Ollama démarre en conservateur, llama.cpp en modéré, vLLM en haut débit, les backends inconnus en conservateur. La dégradation est rapide, la promotion lente et observée ; l'expérience opérationnelle par backend est persistée dans un petit fichier local, pour que le redémarrage reprenne avec prudence.
- **Ne s'écarte jamais des objectifs de votre projet.** Les contraintes du projet vivent dans le prompt système (une couche permanente, jamais évacuée) et sur le disque (les exigences remplacées sont marquées invalides, non supprimées). Même après 10 000 messages, les objectifs du projet sont conservés — les contraintes sont protégées par l'architecture, pas par la mémoire du modèle.

**Conçu pour le GPU grand public que vous possédez déjà.** Plume est un **Agent Harness**
universel pensé pour un PC familial ordinaire, pas pour un datacenter : **8 à 12 Go de VRAM**,
un **modèle quantifié** (Q4/Q5/Q8), un **cache KV quantifié** et un **petit cache KV**
(4K–8K de contexte réellement utilisé plutôt que 128K nominaux). Tout est réglé à l'intérieur de
ces limites vers un seul objectif : **la vitesse**. Il reste totalement indépendant du modèle —
tout endpoint compatible OpenAI, local ou cloud — mais les modèles locaux sur matériel modeste
sont la cible de conception principale, pas un ajout tardif.

**La pureté par construction.** Zéro dépendance applicative, pas de `npm install`, pas de
framework web, pas d'Electron, pas de démon de base de données, pas de conteneur, pas
d'installateur, aucune écriture dans le registre, aucune modification du PATH. Le produit
entier tient dans un dossier qui démarre instantanément : un runtime Node.js embarqué à version
fixe et du JavaScript pur. Rien d'autre — pas de plugins, pas de télémétrie, pas de services en
arrière-plan.


## Fonctionnalités

- **Noyau d'agent indépendant.** Une boucle complète d'appels au modèle — streaming, exécution d'outils, gestion de l'état de la tâche — sans aucun framework d'agent externe requis.
- **Indépendant du modèle.** Fonctionne avec tout endpoint de modèle compatible OpenAI (local ou cloud) ; les modèles locaux constituent un cas d'usage de première classe, et non un après-coup.
- **Hiérarchie des tâches.** Décompose le travail complexe en sous-tâches exécutées dans des contextes isolés, afin de garder une fenêtre unique débarrassée des détails sans rapport. Les sous-tâches héritent des autorisations, du signal d'annulation et du budget de la tâche parente, et renvoient leurs résultats à la parente.
- **Contrôle de l'attention.** Construit chaque requête au modèle à travers un constructeur de contexte unique qui applique un budget de tokens, protège les objectifs et contraintes de l'utilisateur, dédoublonne les sorties d'outils répétées et — seulement lorsque l'élagage déterministe est insuffisant — recourt à un résumé sémantique.
- **Exécution fiable.** Un modèle de tâche à sept états, une récupération sûre des effets de bord (un appel d'outil en suspens n'est jamais rejoué à l'aveugle), une annulation qui met fin à l'arborescence de processus, et une politique de commandes qui rejette les commandes dangereuses avant leur exécution.
- **Persistance de session.** Les sessions sont stockées sous forme de journaux d'événements en append-only ; une tâche peut être reprise après une interruption, avec le travail déjà accompli préservé.
- **Déploiement portable.** Un seul dossier avec un runtime Node.js embarqué. Aucun installateur, aucun gestionnaire de paquets, aucun droit d'administrateur.

## Démarrage rapide

Plume est fourni sous forme de programme portable. Téléchargez l'archive de publication, décompressez-la, puis exécutez `Start-GUI.cmd` (Windows) ou `node app/cli/main.mjs` (si vous disposez déjà de Node.js 22+) :

```
node app/cli/main.mjs doctor                       # signale le runtime, la configuration et les modèles disponibles
node app/cli/main.mjs run "Lis le dossier src/ et résume ce que fait ce projet"
node app/cli/main.mjs run "Écris fizzbuzz.mjs, exécute-le et confirme les 15 premiers résultats"
node app/cli/main.mjs chat                         # session interactive
node app/cli/main.mjs resume <id-tâche>            # reprendre une tâche interrompue
node app/cli/main.mjs log <id-session>             # consulter le journal d'événements d'une session
```

### Configuration

Modifiez `config/feather.json`. Vous pouvez définir plusieurs endpoints de modèles et en sélectionner un à l'exécution :

```jsonc
{
  "activeModel": "local",              // entrée actuellement active dans "models"
  "models": [
    {
      "name": "local",
      "baseURL": "http://127.0.0.1:11434/v1",   // tout endpoint compatible OpenAI
      "modelId": "qwen3-8b",       // nom du modèle, tel que signalé par votre service
      "contextWindow": 32768,      // fenêtre de contexte logique visée par le harness
      "maxOutputTokens": 4096,
      "timeoutMs": 120000
    }
  ],
  "maxSteps": 12,                    // budget de pas par tâche
  "language": "auto"                 // "zh" | "en" | "auto"
}
```

`Doctor` liste les modèles exposés par votre endpoint configuré, afin que vous puissiez copier le nom exact. Le service de modèle est une capacité externe fournie par l'utilisateur : Plume démarre et reste utilisable (sessions, configuration, journaux) même lorsque ce service est hors ligne.

## Architecture

Plume est un processus Node.js 22+ unique, en ESM, sans aucune dépendance tierce.

```
cli/main.mjs                 point d'entrée : run / resume / chat / sessions / log / doctor
  core/loop.mjs              boucle d'agent : construire le contexte → appeler le modèle → exécuter les outils → continuer
    core/context.mjs         constructeur de contexte (budget, ensemble de travail, déduplication, repli sur compaction)
    core/budget.mjs          estimation des tokens et planification du budget
    core/state.mjs           machine à états de la tâche
    models/gateway.mjs       appels streaming au modèle, classification des erreurs, retry borné
    tools/registry.mjs       exécution des outils, délai d'attente, annulation, budget de sortie
    tools/fs.mjs             outils de fichiers (lister / lire / écrire / éditer / rechercher)
    tools/terminal.mjs       exécution de commandes (annulable, démontage de l'arborescence de processus)
    storage/session.mjs      persistance des sessions (journal d'événements + artefacts)
  core/task.mjs              hiérarchie des tâches (sous-tâches en contexte isolé)
  runtime/paths.mjs          garde des chemins de l'espace de travail (fermeture en cas d'échec)
  runtime/policy.mjs         politique d'autorisation des commandes (liste de refus, garde pré-exécution)
```

Les contrats complets des modules — états, formes de données, sémantique des erreurs et règles de stratification du contexte — sont documentés dans [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md).

## Mémoire

Feather conserve la mémoire sur disque et ne charge que ce dont la tâche courante a besoin : la capacité de mémoire est donc indépendante de la fenêtre de contexte du modèle. L'expérience à long terme est archivée par date à partir du journal d'événements de session (append-only), et la continuité du projet est mantenue dans une structure à trois niveaux (aperçu du projet, index des modules, notes par module). À chaque exécution, la mémoire pertinente du projet est chargée dans le prompt système, puis le résultat est réécrit à la fin. Le modèle peut utiliser l'outil `search_memory` pour retrouver ses sessions passées et les notes du projet à la demande.

Différences avec les approches courantes :

- **Aucune base vectorielle, aucun embedding, aucun service supplémentaire.** La mémoire est le journal d'événements existant plus de simples fichiers Markdown ; la recherche est déterministe, sur CPU, sans dépendance tierce.
- **Pas de tampon de résumé de taille fixe.** L'historique n'est pas compressé en un seul paragraphe roulant ; il reste dans des fichiers datés et n'est récupéré qu'au besoin, donc le travail ancien ne consomme pas le budget de contexte.
- **L'état du projet survit aux sessions.** Conventions, structure des modules et exigences enregistrées sont rechargés dans une nouvelle session, sans reconstruction à partir de la conversation à chaque fois.
- **La mémoire est une donnée, pas une instruction.** Elle est fournie comme document de référence, pas comme directive ; les instructions explicites de l'utilisateur priment toujours.

## Performance et ressources

Mesuré sur un poste de travail classique avec un GPU grand public ; la latence concerne les points d'accès de l'interface locale, les durées une même tâche de 8K sous deux configurations. Les chiffres proviennent des exécutions de ce dépôt et sont reproductibles.

### Latence de l'interface locale (p50 / p95, ms)

```mermaid
xychart-beta
    title "Local GUI endpoint latency (ms)"
    x-axis ["page", "app.js", "style.css", "config", "list sessions", "create session"]
    y-axis "milliseconds" 0 --> 6
    bar [1.0, 1.4, 1.1, 0.6, 0.8, 3.0]
    line [2.0, 2.2, 1.9, 0.8, 0.9, 5.2]
```

### Stabilité du préfixe : même tâche 8K, deux dispositions

```mermaid
xychart-beta
    title "Prefix reuse rate by list position"
    x-axis ["original position", "end of request"]
    y-axis "percent" 0 --> 100
    bar [44.1, 54.7]
```

Déplacer la liste d'éviction en fin de requête a fait passer la réutilisation du préfixe de 44,1 % à 54,7 % et réduit la durée de la tâche de 27,2 s à 20,6 s (−24 %). À 16K, la réutilisation intra-tâche a atteint 81,9 %.

### Débit de tâches

```mermaid
xychart-beta
    title "Tasks completed per run (9B, local)"
    x-axis ["8-task eval", "10-task stability", "30-task long session", "20-task resource audit"]
    y-axis "tasks" 0 --> 35
    bar [8, 10, 30, 20]
```

| Exécution | Tâches | Temps total | Moy. / tâche | p50 | p95 | Échecs |
|---|---|---|---|---|---|---|
| Ligne de base de capacité (6 catégories) | 12 | 88,5 s | 7,4 s | 6,6 s | 12,6 s | 0 |
| Stabilité, 10 tâches | 10 | 67,6 s | 6,8 s | — | — | 0 |
| Longue session, 30 tâches | 30 | 106,1 s | 3,5 s | — | — | 0 |
| Audit de ressources, 20 tâches | 20 | — | — | — | — | 0 |
| Éval 8 tâches (T01–T08) | 8 | 50,0 s | 6,2 s | 6,2 s | 14,3 s | 0 |

30 tâches consécutives dans une session sont terminées en **106 s** (3,5 s de moyenne), avec **0 dépassement de contexte, 0 stagnation sans progression, 0 échec**, et une différence de RSS de 24,7 Mo sur l'ensemble de l'exécution.

### Capacité d'un modèle petit (qwen3.5:4b, 4B)

| Scénario | Résultat |
|---|---|
| Récupération de projet entre sessions | PASS |
| Travail inter-module | PASS |
| Changement de exigence en cours de tâche | PASS |
| Chaîne longue complexe en une seule tâche (8 étapes) | PASS |
| Échec d'outil → auto-réparation | PASS |
| Objectif atteint : aucune modification indue | PASS |

Un modèle quantifié de 4B accomplit un travail d'ingénierie multi-étapes — lecture, édition, exécution, vérification — avec 0 service externe.

### Récupération mémoire (qwen3.5:4b)

| Scénario | Résultat |
|---|---|
| Récupération de projet entre sessions (R01) | PASS |
| Contexte inter-module (R02) | PASS |
| Changement d'exigence (R03) | PASS |

### Empreinte de ressources

| Métrique | Valeur |
|---|---|
| Croissance RSS sur 20 tâches | 3,2 Mo au total (~160 Ko / tâche) |
| Croissance heap sur 20 tâches | 680 Ko au total (~34 Ko / tâche) |
| Récupération au repos après GC | 12 Ko RSS, 22 Ko heap |
| RSS sur session de 30 tâches | 53,7 → 79,6 Mo (delta 24,7 Mo) |

### Acceptation multi-backend (v0.5.0)

Le harnais a été exercé contre quatre backends locaux, chacun via son propre `chatStream` de Plume (pas du HTTP brut) : découverte du modèle, détection du profil, une vraie question, un appel d'outil, streaming et une vérification de santé. Les quatre ont passé avec 0 anomalie.

| Classe de backend | Classe de modèle | Profil détecté | Q&R | Appel d'outil | Santé |
|---|---|---|---|---|---|
| Ollama (monoprocès) | 9B, Q4 | ollama / conservateur | 1624 ms | 1121 ms | 207 ms |
| vLLM (serveur par lots) | 27B dense | vllm / haut débit | 317 ms | 527 ms | 22 ms |
| llama.cpp (MTP) | 27B dense, PQ2_0, 240K ctx, spéculatif | llama-cpp / modéré | 648 ms | 607 ms | 75 ms |
| Strata (MoE) | QWEN4 35B MoE, 256K ctx, 8070 experts | llama-cpp / modéré | 1768 ms | 4559 ms | 11 ms |

Q&R est une question factuelle courte (« réponds juste avec le nombre ») ; l'appel d'outil est une requête `get_weather` ; santé est un aller-retour de liste de modèles. Le backend MoE est le plus lent à la première requête à froid (les experts se chargent dans la VRAM) mais atteint 111–127 tok/s une fois en cache ; vLLM est le plus stable (108 / 115 / 115 ms sur trois requêtes consécutives, ~7 ms d'écart).

### Latence agent bout en bout (backend MoE, v0.5.0)

Cinq tâches représentatives, exécutées deux fois chacune (R1 = à froid, R2 = cache chaud) à travers l'AgentLoop complet (construction du contexte → appel au modèle → exécution des outils → vérification) :

| Tâche | R1 total | R2 total | R2 TTFT | R2 tok/s | Résultat |
|---|---|---|---|---|---|
| Question simple | 163 ms | 46 ms | 30 ms | 43,5 | PASS |
| Raisonnement | 851 ms | 57 ms | 34 ms | 35,1 | PASS |
| Génération de code | 1178 ms | 161 ms | 27 ms | 111,8 | PASS |
| Appel d'outil | 1711 ms | 241 ms | 25 ms | 112,0 | PASS |
| Sortie longue (107 tok) | 2729 ms | 846 ms | 24 ms | 126,5 | PASS |

10 / 10 réussis ; total moyen 798 ms, TTFT moyen 338 ms, 40,5 tok/s agrégés. Le TTFT à cache chaud reste sous 35 ms, si bien que le surcoût du harnais (streaming, contrôle de charge, convergence des outils) est négligeable face au temps du modèle.

### La mémoire ne dérive pas (v0.5.0)

Les objectifs du projet sont conservés dans deux endroits que la couche d'éviction ne touche jamais : le prompt système (permanent) et le stockage projet sur disque (les exigences remplacées sont marquées invalides, non supprimées). Un test de charge du constructeur de contexte confirme la garantie :

| Messages de tâches anciennes dans l'historique | Temps de construction | Requête finale | Évacués | Objectif projet conservé |
|---|---|---|---|---|
| 500 | 40 ms | 484 tok | 63K tok | oui |
| 1 000 | 59 ms | 485 tok | 127K tok | oui |
| 5 000 | 182 ms | 505 tok | 675K tok | oui |
| 10 000 | 354 ms | 507 tok | 1,36M tok | oui |

Après 10 000 messages d'historique, la requête sortante est toujours ~507 tokens et les contraintes du projet sont intactes — on ne demande jamais au modèle de « se souvenir » de l'objectif, car l'objectif vit dans la couche protégée, pas dans l'historique de messages. Un changement d'exigence invalide l'ancienne entrée sur disque (elle ne revient pas à la lecture suivante), et une contre-proposition du modèle n'est jamais promue en exigence utilisateur enregistrée. 31 tests déterministes couvrent ces chemins ; 388 / 388 passent.

Plume est conçu pour augmenter l'exploitation effective de l'intelligence que le modèle possède déjà, plutôt que pour exiger un modèle plus grand :

- **Moins de tokens gaspillés.** La déduplication regroupe les sorties d'outils strictement identiques ; l'ensemble de travail conserve le travail récent et n'évictue que les détails plus anciens, encore récupérables ; un résumé sémantique n'est invoqué que lorsque l'élagage déterministe ne peut pas satisfaire le budget.
- **Stabilité du préfixe.** L'invite système est stable à l'octet, de sorte que l'arrière-plan du modèle peut réutiliser le préfixe de son cache KV d'une requête à l'autre. Chaque requête enregistre un hachage de préfixe, à titre d'indicateur de stabilité logique du préfixe (et non comme une mesure de taux de cache physique).
- **Travail borné.** Un budget de pas par tâche et un détecteur d'absence de progrès stoppent les boucles improductives au lieu de les laisser courir jusqu'à épuisement du budget.

Les chiffres exacts dépendent du modèle et du matériel utilisés ; le projet consigne des lignes de base mesurées dans ses documents d'audit internes.


### v0.9.0 - 4-Group Adaptive Benchmark (qwen38-27b-vllm, 12/15)

Four groups x three file tiers (S=2 files, M=6 files, L=15 files), each run through
the full AgentLoop with `--no-adaptive` (deterministic path, no subtask delegation):

| Group | Config | S (2 files) | M (6 files) | L (15 files) |
|---|---|---|---|---|
| A | layering off, attention off | 14054 tok, 2 req, PASS | 15727 tok, 2 req, PASS | 19619 tok, 2 req, PASS |
| B | layering on, attention off | 14630 tok, 2 req, PASS | 16303 tok, 2 req, PASS | 20110 tok, 2 req, PASS |
| C | layering off, attention on | 14054 tok, 2 req, PASS | 15727 tok, 2 req, PASS | 19619 tok, 2 req, PASS |
| D | all on | 14630 tok, 2 req, PASS x3 | 16303 tok, 2 req, PASS x3 | 20110 tok, 2 req, PASS x3 |

D vs A token overhead: **2-4%** (was 7-14% on 12/06 baseline). D group ran 3x per tier
for stability; all 18 runs passed with 0 failures, 0 subtasks, 0 compactions.
TTFT: 97-258 ms (warm), first request 468-1620 ms (cold).

### v0.9.0 - B-E Benchmark (qwen3.5:9b Ollama, 12/15)

Baseline (layering off) vs adaptive (layering auto), S (2 files) and L (8 files), 3 runs each:

| Run | Config | Tier | Avg Token | Avg Requests | Median Wall | Median Cached | Success |
|---|---|---|---|---|---|---|---|
| AS | baseline | S (2) | 28792 | 3 | 6041 ms | 25980 | 3/3 |
| AL | baseline | L (8) | 242435 | 9 | 21288 ms | 226116 | 3/3 |
| ES | adaptive | S (2) | 29935 | 3 | 5904 ms | 27126 | 3/3 |
| EL | adaptive | L (8) | 251019 | 9 | 21399 ms | 234711 | 3/3 |

Adaptive mode adds **~4% tokens** (ES vs AS: 29935 vs 28792; EL vs AL: 251019 vs 242435)
for the layering overhead. Wall time is within 2% between baseline and adaptive.
TTFT after cold start: 112-215 ms (S), 118-276 ms (L). Cached tokens: 85-93% of prompt.
All 12 runs passed, 0 failures, 0 compactions, 0 subtasks.

## API d'extension (v0.8.0)

v0.8.0 définit l'**interface d'extension d'outil générique**. Les programmeurs peuvent enregistrer leurs propres outils comme des fichiers ES Module autonomes — sans modification du cœur, sans recompilation, sans framework de plugins.

### Contrat du module

Chaque extension est un fichier `.mjs` placé dans le répertoire des extensions (par défaut `~/.feather/data/extensions/`, surchargeable via `FEATHER_EXTENSIONS_DIR`) :

```javascript
export default {
  name: 'my_tool',           // identifiant unique (snake_case)
  description: 'What it does.',  // le modèle lit ceci pour décider quand l'appeler
  parameters: {              // sous-ensemble de JSON Schema
    type: 'object',
    properties: {
      input: { type: 'string', description: 'Input' },
    },
    required: ['input'],
  },
  sideEffect: false,        // true = peut modifier l'état externe
  timeoutMs: 30000,         // délai d'exécution (par défaut 30 s)

  async handler(args, ctx) {
    // args : paramètres validés du modèle
    // ctx :  { workspace: { resolve(path), root }, signal, dataDir }
    return { content: 'result text sent back to the model' };
  },
};
```

### Ce que Plume fournit

| Préoccupation | Géré par |
|---|---|
| Découverte | Balayage des fichiers `.mjs` au démarrage (trié, déterministe) |
| Enregistrement | `registry.register()` — même chemin que les outils intégrés |
| Validation des paramètres | Sous-ensemble JSON Schema (type / required / enum) |
| Exécution | Exécuteur unifié : timeout / annulation / budget de sortie |
| Livraison du résultat | Résultat structuré → message d'outil → le modèle le voit à l'étape suivante |
| Isolation des erreurs | Un module cassé ne bloque ni les autres ni le démarrage |
| Conflit de nom | Les outils intégrés ne sont jamais écrasés (Fail-Closed) |

### Ce que Plume **ne fournit pas**

- Marketplace de plugins, gestionnaire de dépendances ni résolveur de versions
- Autorisations multi-utilisateurs ni contrôle d'accès d'entreprise
- Chargement à chaud ni observateur en arrière-plan
- Sandbox au niveau OS (les extensions tournent avec les propres privilèges du processus — c'est un code de confiance que vous avez écrit ou installé délibérément)

### Flux de travail du développeur

```bash
# 1. Déposez votre outil dans le répertoire des extensions
cp my-tool.mjs ~/.feather/data/extensions/

# 2. Redémarrez Plume — l'outil est enregistré automatiquement
#    stderr: [ext] my-tool.mjs: tool "my_tool" registered

# 3. Le modèle le voit maintenant et peut l'appeler
$ feather run "Use my_tool to process report.csv"
```

Référence complète : [docs/EXTENSION_DEVELOPMENT.md](docs/EXTENSION_DEVELOPMENT.md).
Exemple fonctionnel : [examples/extensions/file-info.mjs](examples/extensions/file-info.mjs).

## Feuille de route
- **v0.95.0** — Publication de flux de travail d'ingénierie. Ajout d'une intelligence de code : recherche de symboles, consultation des définitions et des références, analyse des dépendances inter-fichiers et analyse statique d'impact du graphe d'appels. Ajout d'une édition précise : correspondance exacte du texte, modifications multi-occurrences et édition par lot de plusieurs fichiers avec récupération par points de contrôle. Ajout d'instantanés de fichiers au niveau de la tâche, avec revue des changements et annulation au niveau d'un fichier / de toute la tâche (GUI et CLI). Ajout de la découverte du AGENTS.md du projet à la racine de l'espace de travail et dans les sous-répertoires, restreinte aux fichiers auxquels s'applique chaque convention. Amélioration du rendu navigateur et de la capture d'écran, plus un retour de base des outils multimodaux. Correction des titres surdimensionnés dans la barre latérale de l'historique de conversations (les titres de la barre latérale repassent à 12,5 px tandis que le titre de l'en-tête de chat reste à 15,5 px). Lors de la réouverture ou du rafraîchissement d'une conversation, les groupes d'appels d'outils repliables et le rapport de collaboration segmenté sont restaurés, les comptages succès/échec étant dérivés des résultats structurés des outils. 1223 tests automatisés au vert.
- **v0.9.0** — Major release: dual-Agent collaboration (Developer + Reviewer), AI Champion competition with arbitration, free model role assignment, full GUI internationalization (10 languages), model configuration center, file preview (SVG/HTML/PNG/TXT/JSON with source toggle), adaptive load control, dynamic execution budget, project memory, 1004 automated tests.

- **v0.8.2** — Fondation de création de documents natifs publiée : Word (création / images / tableaux / sections), Excel (création / plusieurs feuilles / formules / mise en forme conditionnelle / **graphiques natifs réellement modifiables** — barres/lignes/circle), PowerPoint (création / mises en page / images / design visuel de base), Markdown, HTML, synthèse de documents multi-source, modification de Word existant, lecture de documents et gestion des pièces jointes, entrée unifiée d'outils GUI/CLI/sous-tâche. 667/669 tests automatisés, vérifié avec Microsoft Excel 16 réel (5/5 scénarios, sans boîte de réparation).
- **v0.8.0** — Génération de documents : préservation des en-têtes H1 en Markdown→Word/Excel/PPT, références de graphiques natifs Excel avec noms de feuilles corrects, fusion multi-source avec H1 par source, modification de documents Word (modify_word_doc), 77/77 tests, vérifié avec MS Office COM.
- **v0.7.0** — Protection des données : fiabilité de la corbeille (tolérance EXDEV + vérification de restauration + protection des métadonnées + 18 tests d'injection de défauts), vérification de connectivité du proxy Git.
- **v0.6.2** — Corbeille du projet, proxy Git, interception des commandes de suppression avec protection Git.
- **v0.6.1** — Développement Git natif, outil `http_get`, support proxy (HTTP/HTTPS/SOCKS5).
- **v0.6.0** — API d'extension : interface d'outil générique, documentation développeur, exemples de référence.
- Édition de documents Office comme premier cas d'extension communautaire (pas dans le cœur).
- Réglage de la compaction sémantique sous pression de contexte soutenue.
- GUI plus riche : pièces jointes, glisser-déposer d'images, et options de raisonnement par modèle.
- Benchmark comparatif face à d'autres harness d'agents dans des conditions de modèle et de matériel identiques.
- Multi-GPU et backends CPU seul.


## Contribuer

Les issues et pull requests sont les bienvenues. La base de code est volontairement petite ; les contributions qui gardent le noyau léger et sans dépendances sont préférées. Consultez [docs/CORE_CONTRACTS.md](docs/CORE_CONTRACTS.md) pour les frontières de modules et le processus de modification.

## Licence

**Apache License 2.0. Voir [LICENSE](LICENSE).**

Le runtime Node.js embarqué est un logiciel tiers sous licence MIT ; voir `licenses/THIRD-PARTY-NOTICES.md` dans le paquet de distribution.

---

<div align="center">

**Laissez vos idées prendre leur envol.**

*Let your ideas take flight.*

</div>
