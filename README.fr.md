<div align="center">

# PLUME DU ROYAUME DU NORD

### NORTHREALM FEATHER · 北境灵羽

**Laissez vos idées prendre leur envol.**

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
</p>


---

Plume du Royaume du Nord est un **Agent Harness** généraliste, développé de façon indépendante, léger et efficace en ressources. Il est optimisé pour les modèles locaux et les environnements de calcul contraints — VRAM limitée, poids quantifiés, petit cache KV, fenêtres de contexte de 8K à 32K — tout en restant totalement indépendant du modèle : il fonctionne avec tout endpoint compatible OpenAI, qu'il s'agisse d'un serveur d'inférence local ou d'une API cloud.

Plume embarque son propre runtime Node.js fixé à une version précise, compte zéro dépendance tierce d'application et s'exécute sous la forme d'un simple dossier portable.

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

## Performance et ressources

Plume est conçu pour augmenter l'exploitation effective de l'intelligence que le modèle possède déjà, plutôt que pour exiger un modèle plus grand :

- **Moins de tokens gaspillés.** La déduplication regroupe les sorties d'outils strictement identiques ; l'ensemble de travail conserve le travail récent et n'évictue que les détails plus anciens, encore récupérables ; un résumé sémantique n'est invoqué que lorsque l'élagage déterministe ne peut pas satisfaire le budget.
- **Stabilité du préfixe.** L'invite système est stable à l'octet, de sorte que l'arrière-plan du modèle peut réutiliser le préfixe de son cache KV d'une requête à l'autre. Chaque requête enregistre un hachage de préfixe, à titre d'indicateur de stabilité logique du préfixe (et non comme une mesure de taux de cache physique).
- **Travail borné.** Un budget de pas par tâche et un détecteur d'absence de progrès stoppent les boucles improductives au lieu de les laisser courir jusqu'à épuisement du budget.

Les chiffres exacts dépendent du modèle et du matériel utilisés ; le projet consigne des lignes de base mesurées dans ses documents d'audit internes.

## Feuille de route

- Ajustement de la compaction sémantique sous pression de contexte soutenue.
- Interface bureau (une surface uniquement CLI existe aujourd'hui).
- Harnais de longévité à longue durée et de détection de fuites.
- Benchmarks comparatifs à conditions identiques.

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
