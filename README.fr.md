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
  <a href="https://github.com/y2kwadang666666/Northrealm-Feather/releases/latest"><img alt="Download" src="https://img.shields.io/badge/Download-v0.6.0%20%C2%B7%20Windows%20x64-2ea44f?style=for-the-badge&logo=windows&logoColor=white"></a>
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

---

## Pourquoi Plume

- **Démarrage en ~250 ms.** Aucune installation ni compilation : un dossier, un double-clic.
- **Fonctionne sur un GPU domestique.** Conçu pour 6–8 Go de VRAM, des modèles quantifiés et un contexte de travail réduit.
- **Zéro dépendance.** Un runtime Node.js intégré et du JavaScript simple, sans framework ni base de données.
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

Plume est conçu pour augmenter l'exploitation effective de l'intelligence que le modèle possède déjà, plutôt que pour exiger un modèle plus grand :

- **Moins de tokens gaspillés.** La déduplication regroupe les sorties d'outils strictement identiques ; l'ensemble de travail conserve le travail récent et n'évictue que les détails plus anciens, encore récupérables ; un résumé sémantique n'est invoqué que lorsque l'élagage déterministe ne peut pas satisfaire le budget.
- **Stabilité du préfixe.** L'invite système est stable à l'octet, de sorte que l'arrière-plan du modèle peut réutiliser le préfixe de son cache KV d'une requête à l'autre. Chaque requête enregistre un hachage de préfixe, à titre d'indicateur de stabilité logique du préfixe (et non comme une mesure de taux de cache physique).
- **Travail borné.** Un budget de pas par tâche et un détecteur d'absence de progrès stoppent les boucles improductives au lieu de les laisser courir jusqu'à épuisement du budget.

Les chiffres exacts dépendent du modèle et du matériel utilisés ; le projet consigne des lignes de base mesurées dans ses documents d'audit internes.

## Feuille de route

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
