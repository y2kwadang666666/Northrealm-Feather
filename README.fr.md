<div align="center">

# PLUME DU ROYAUME DU NORD

### NORTHREALM FEATHER · 北境灵羽

**Laissez vos idées prendre leur envol.**

`Open source` · `Natif IA` · `Compatible LLM locaux` · `Ingénierie indépendante`

***Puissance de calcul limitée. Imagination illimitée.***

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [Русский](README.ru.md)

</div>

---

## Pourquoi ce projet existe

Une plume est légère, et pourtant elle peut voler très loin portée par le vent.

Il en va de même des idées : personne ne devrait perdre la possibilité d'explorer, d'apprendre, de créer et de réaliser ce qu'il imagine, simplement parce qu'il ne dispose pas d'un cluster de GPU, d'une carte graphique haut de gamme ou d'un budget cloud confortable.

Feather n'a pas besoin d'être l'IA la plus puissante du monde. Il doit être ce qui porte *votre* pensée plus loin que vous ne pourriez aller seul.

Feather ne met en avant ni la puissance du modèle, ni le prix du matériel nécessaire. Ce qu'il affirme est ceci : **quelle que soit la puissance de calcul dont vous disposez, vous ne devriez pas perdre la chance d'explorer, de créer et de réaliser vos propres idées.**

> **Une plume est légère. La pensée n'a pas de poids. La création ne devrait pas avoir de frontières.**

---

## Marque

**Mission**

> Que les idées soient aussi libres qu'une plume. Que la création ne soit plus limitée par la puissance de calcul.
>
> Northrealm Feather porte vos idées et les fait voler plus loin.

**Slogan**

> **Penser léger. Aller loin.**
>
> *Let your ideas take flight.*

**Nomenclature**

| Élément | Nom |
|---|---|
| Nom complet (chinois) | 北境灵羽 |
| Nom complet (anglais) | NORTHREALM FEATHER |
| Nom court (chinois) | 灵羽 |
| Produit | Feather Agent |
| Moteur central | Feather Core |
| Nom d'ingénierie | Northrealm Feather |

**La famille Northrealm**

| Produit | Ce qu'il incarne |
|---|---|
| 北境灵典 · CODEX | Que le savoir devienne puissance |
| 北境灵枢 · NEXUS | Que l'intelligence élargisse le possible |
| 北境灵导 · LINGDAO | Que la gestion retrouve l'ordre |
| **北境灵羽 · FEATHER** | **Que les idées volent loin** |

---

## Ce qu'est Feather

Un **Agent Harness** léger, généraliste, développé de façon entièrement indépendante.

- Fonctionne en **un seul processus** : sans serveur de base de données, sans démon persistant, sans conteneur.
- **Indépendant du modèle** : fonctionne avec des modèles cloud performants comme avec de petits modèles locaux sur GPU grand public.
- **Conçu pour les contraintes réelles** : VRAM limitée, poids quantifiés, petit cache KV, fenêtres de contexte de 8K à 32K.
- **Trois moteurs centraux** : logique d'exécution, hiérarchie des tâches, contrôle de l'attention.

La valeur de Feather n'est pas un modèle plus intelligent, mais **obtenir davantage de travail réel de l'intelligence que le modèle possède déjà** : moins de tokens, moins de prefill répété, plus de tâches menées à bien.

## Ce que Feather n'est pas

- Pas un client de chat enrobant une API de modèle.
- Pas une fine surcouche d'un autre framework d'agents.
- Pas une place de marché de plugins, ni une plateforme d'entreprise, ni un simulateur de société multi-agents.
- Pas un fork, une traduction ou un repackaging d'un produit d'agents existant.

L'architecture, les frontières de modules, les structures de données et le code sont l'implémentation propre de Feather.

---

## Objectifs

### Objectif 1 — Un véritable noyau d'agent généraliste

Achever un Agent Harness capable de **fonctionner de façon autonome, de travailler longtemps et d'exécuter des tâches complexes en continu**.

Feather n'est pas un client de chat pour un modèle, ni une application périphérique qui aurait besoin d'un autre framework d'agents pour fonctionner.

Il doit posséder son propre **moteur d'exécution, mécanisme d'appel de modèles, mécanisme d'organisation des tâches, mécanisme de contrôle de l'attention, mécanisme de gestion d'état et mécanisme de reprise après défaillance**.

### Objectif 2 — Une exécution efficace en environnement à faibles ressources

| Ce que vit l'utilisateur | Ce que Feather doit résoudre |
|---|---|
| VRAM insuffisante | Réduire le contexte et la concurrence inutiles |
| Prefill lent | Éviter les entrées répétées et les recalculs |
| Decode lent | Supprimer la sortie inutile et le raisonnement superflu |
| Petit cache KV | Augmenter l'utilisation effective du contexte |
| Faible précision du cache KV | Réduire les interférences en contexte long |
| Faible précision de quantification | Améliorer le suivi d'instructions et la fiabilité des outils |
| Petits modèles limités | Réduire la charge cognitive d'une tâche |
| Tâches longues interrompues | Persistance d'état et reprise fiables |
| Oubli après compactage | Meilleure fidélité lors du compactage du contexte |
| Le modèle répète les mêmes actions | Détecter les boucles inefficaces et le travail dupliqué |

---

## État actuel

> **Phase 0 — Définition de l'architecture et préparation d'ingénierie.**
> **Aucun agent exécutable pour l'instant. Cette page n'affirme aucune fonctionnalité sans preuve d'exécution réelle.**

| Phase | Contenu | État |
|---|---|---|
| 00 | Architecture, stack technique, frontières de modules, références de base | **en cours** |
| 01 | Cœur de l'agent : appels modèle, boucle d'exécution, streaming, outils de base | planifié |
| 02 | Fiabilité d'exécution : persistance, classes d'erreurs, reprises, annulation, récupération | planifié |
| 03 | Hiérarchie des tâches : décomposition, isolation du contexte, retour des résultats | planifié |
| 04 | Contrôle de l'attention : budget de tokens, admission, élagage, compaction, restauration | planifié |
| 05 | Optimisation basse ressource : fenêtres 32K, petits modèles, quantification, réutilisation de cache | planifié |
| 06 | Surface produit minimale : CLI/UI, configuration des modèles, sessions, état d'exécution | planifié |
| 07 | Tests de stress longue durée : exécution continue, injection de pannes, détection de fuites | planifié |
| 08 | Comparaison avec des harness comparables à conditions identiques | planifié |
| 09 | Publication officielle en open source | planifié |

---

## Principes d'ingénierie

1. **Justesse de la tâche** avant tout.
2. **Stabilité d'exécution** avant la vitesse.
3. **Débit réel de tâches** avant les chiffres de tokens.
4. **Efficacité tokens et cache KV** avant l'élégance architecturale.
5. **Surcoût du framework** volontairement faible.
6. **Finition de surface** en dernier.

Règles non négociables :

- Un modèle qui dit « terminé » n'est pas une preuve que la tâche est terminée.
- Un résultat d'outil inconnu n'est jamais réessayé aveuglément : on vérifie d'abord l'effet de bord.
- « Défini », « implémenté », « câblé », « exécuté », « vérifié », « livré » sont six états distincts ; nous ne les confondons pas.

---

## Licence

**À déterminer.** La préférence actuelle est [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0). Aucun fichier de licence n'est inclus avant décision formelle.

---

<div align="center">

**Conçu pour tous. Optimisé pour le matériel que vous possédez déjà.**

*Un cadeau à la communauté de l'IA open source.*

**Puissance de calcul limitée. Imagination illimitée.**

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
