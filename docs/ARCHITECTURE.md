# Architecture de KingdomEngine 4

## Vue d’ensemble

```
                    ┌──────────── apps/server (un seul processus) ────────────┐
 Navigateur ──HTTP──▶ API du Studio ─┐                                         │
 (apps/studio)      │                ▼                                         │
                    │  Platform (SQLite) : comptes, serveurs, droits,          │
                    │  versions de contenu, état, joueurs, activité, audit     │
                    │                ▲                                         │
                    │  Runtimes : un Engine par serveur ◀── publication        │
                    │     │  signaux « changed / reloaded / engine »          │
                    │     ▼                                                    │
 Discord ◀──────────┤  CoreBot (discord.js) : accès vocal, entrées, interfaces │
                    │  VoiceWorkers (@discordjs/voice) : présences vocales     │
                    └──────────────────────────────────────────────────────────┘
                                     ▲
                       packages/engine (pur, sans dépendance)
                       — aussi exécuté dans le navigateur pour l’émulateur —
```

## Principes

1. **Le moteur ne connaît ni Discord ni la base.** Il reçoit un monde (`WorldDef`) et un état (`WorldState`). Il expose des opérations synchrones et atomiques et rend un arbre neutre calqué sur Components V2.
2. **Le même moteur partout.** L’émulateur du Studio fait tourner exactement le code du bot, sur le brouillon.
3. **Contenu ≠ code.** Un monde est un document JSON versionné. Publier recharge le moteur à chaud, sans perdre aucune progression.
4. **Un seul processus.** Studio, API, bot et voix partagent la même mémoire : pas de file d’attente entre services, pas de désynchronisation. La base SQLite en mode WAL est la seule source de vérité.
5. **Discord est un afficheur.** Le bot ouvre des interfaces, transmet les clics, rafraîchit les messages et ne décide de rien.
6. **La voix ne bloque jamais le jeu.** Un son ou un worker manquant laisse le bâtiment silencieux, sans erreur côté joueur.

## Données (`apps/server/src/db.ts`)

| Table | Contenu |
|---|---|
| `accounts`, `sessions` | Comptes (mot de passe scrypt facultatif, compte Discord relié), sessions (jetons hachés, appareil, dernière activité) |
| `api_tokens`, `oauth_states` | Jetons d’accès des IA (hachés, niveau lecture / brouillon / publication), connexions Discord en cours (usage unique, 10 min) |
| `servers`, `access` | Mondes, serveur Discord associé (unique), droits par compte |
| `content` | Versions du monde : un brouillon, une version publiée, des archives |
| `states` | État de jeu de chaque monde (joueurs, réserves, postes, variables) |
| `players`, `activity` | Noms Discord des joueurs, fil d’activité |
| `audit` | Historique des modifications et interventions |
| `audio`, `server_settings` | Médiathèque, salons Discord des bâtiments |

Les migrations sont numérotées et additives : une base existante n’est jamais vidée.

## Droits

| Rôle | Peut |
|---|---|
| Lecture | Tout consulter |
| Éditeur | Modifier le contenu et le publier |
| Gestionnaire | En plus : intervenir sur les joueurs, changer le scénario, Discord, sons |
| Propriétaire | En plus : gérer les accès, renommer, supprimer le monde |
| Administrateur plateforme | Tous les mondes, comptes, état des bots |

Chaque requête vérifie le droit côté serveur. Un monde inaccessible répond « introuvable » pour ne pas révéler son existence. Les écritures exigent le cookie `SameSite=Strict` et un en-tête propre au Studio.

## Comptes, IA et suivi

- **Connexion** (`account-api.ts`, `discord/oauth.ts`) : identifiant et mot de passe, ou Discord en OAuth2.
  - Discord ne demande que le scope `identify`, et son jeton n'est pas conservé.
  - L'état OAuth est lié au navigateur par un cookie `Lax` limité à `/api/auth/discord`, et ne sert qu'une fois.
  - Pour relier un compte, on se fie à l'état enregistré côté serveur : le cookie de session `Strict` n'est pas envoyé au retour de Discord.
- **Profil** (`#/profil`) : toute opération sensible exige le mot de passe actuel. Un compte sans mot de passe la confirme par une connexion Discord de moins de 15 minutes (`Platform.confirmIdentity`). Changer de mot de passe ferme les autres sessions.
- **MCP** (`mcp.ts`, `POST /mcp`, JSON-RPC 2.0 sans flux) :
  - authentification par `Bearer ke4_…`, sans cookie ni contrôle CSRF ;
  - un en-tête `Origin` étranger est refusé ;
  - le niveau du jeton filtre les outils, et les droits du compte sur chaque monde s'appliquent en plus ;
  - les écritures passent par `saveDraft` / `publish`, avec contrôle de révision, et sont auditées ;
  - `preview_play` joue un essai dans un moteur neuf et isolé ;
  - guide pour l'IA : `docs/MCP_GUIDE.md`.
- **Statistiques** (`stats.ts`, `GET /api/stats`) :
  - jeton `KINGDOM_STATS_TOKEN` comparé à temps constant ;
  - chiffres agrégés et liste des mondes, sans donnée personnelle ;
  - lues par RoyaumeOS (Observatoire › KingdomEngine) ;
  - `KINGDOM_STATS_LISTEN` ouvre une écoute qui ne sert que cette route.

## Fermeture du monde et salon d'aide

- `world.closure` (`{ when, text }`, Studio › Objets & règles › Règles générales) : tant que la condition est vraie, chaque interface n'affiche que le texte et toute action est refusée. Les interfaces ouvertes basculent au rafraîchissement suivant.
- `{salon.aide}` dans un texte (écran, annonce, fermeture) devient `<#id>` du salon choisi dans Discord & voix › Salon d'aide (`discord.helpChannel`), « #aide » sinon (`discord/access.ts › channelTokens`).

## Contenu et publication

- **Brouillon.** Le Studio édite une copie locale du monde. La barre d’enregistrement apparaît dès qu’il y a une modification.
- **Concurrence.** L’enregistrement envoie la révision lue ; si quelqu’un a enregistré entre-temps, le serveur répond 409.
- **Publication.** `validateWorld` doit être sans erreur. La version précédente est archivée, le moteur rechargé à chaud, les panneaux d’entrée des bâtiments mis à jour sur Discord.
- **Restauration.** Toute version archivée peut redevenir le brouillon.

## Discord : entrer dans un bâtiment

Mécanique reprise de KingdomEngine2. **Aucune commande slash : tout se fait au clic.**

1. Chaque bâtiment a un **salon vocal** (la porte, avec l’ambiance) et un **salon texte** en lecture seule.
2. Le salon texte est **visible en même temps que son salon vocal** (depuis le 6 décembre 2026, demande de Louis) : il reprend les permissions du salon vocal en lecture seule (`textFollowingVoice`), y compris les joueurs à portée d’un lieu « de près ». Il y a un seul message : le **panneau d’entrée** commun (`entrancePanel`, texte et bouton réglables dans l’onglet Général du bâtiment). On n’entre qu’en étant dans le salon vocal.
3. « Entrer » ouvre l’**interface personnelle** du joueur (message éphémère, visible de lui seul) sur l’écran d’accueil. Chaque clic **modifie ce message sur place**. Une seule interface par joueur et par bâtiment.
4. Quitter le salon vocal **efface** ses interfaces et ferme ses sessions. Au retour, il ne voit que l’entrée.

**Arrivée et catégories.** Si le monde demande un serment (`world.onboarding`, Studio › Objets & règles › Serment d’arrivée), « Créer les salons manquants » crée une catégorie d’accueil avec le salon du serment (lisible par tous, personne n’y écrit) et le rôle des habitants. Le bouton « Je le jure » (`ke:oath`) donne ce rôle et verse la dotation une seule fois (`Engine.acceptOath`). Chaque bâtiment a **sa propre catégorie** (salon texte + salon vocal côte à côte) ; avec un serment, catégories et salons vocaux ne sont visibles que des habitants. Les salons existants sont déplacés dans la catégorie de leur bâtiment. Le rôle du bot doit être placé au-dessus du rôle des habitants.

Détails techniques :
- `discord/access.ts` : règles pures et testées (permissions, déplacements vocaux, réconciliation, nettoyage). `packages/engine/src/entrance.ts` : le panneau, partagé avec l’émulateur du Studio (« Tester » commence devant l’entrée, avec un bouton pour quitter le salon vocal).
- Le bouton d’entrée a un identifiant sans état (`ke:enter|<bâtiment>`) : il fonctionne après un redémarrage.
- Au démarrage, à la publication et via « Remettre les salons en ordre » (page Discord & voix), le bot vérifie les permissions, redonne l’accès aux joueurs réellement présents, retire celui des absents, met à jour le panneau et supprime tout autre message. Un message posté malgré tout (par un administrateur) est supprimé aussitôt.
- Un jeton d’interaction Discord vit 15 minutes : passé ce délai sans clic, l’interface n’est plus rafraîchie automatiquement (le prochain clic la remet à jour).
- Permissions du bot : Voir les salons, Envoyer des messages, Lire l’historique, Gérer les messages, Gérer les salons, Gérer les rôles (pour les permissions de salon), Se connecter. Intents : Guilds, GuildVoiceStates, GuildMessages (aucun intent privilégié).

## Quêtes personnelles

- `quests.claimAtBoard` : la quête réussie n’est pas payée tout de suite. Elle reste affichée « terminée » (fiche du joueur, panneau) avec un rappel d’aller au panneau des quêtes ; le bouton « 🎁 Récupérer ma récompense » donne les récompenses et libère le panneau. Elle compte comme réussie dès la dernière étape (conditions, tirages). Bêta : activé.
- Boutiques : le filtre de catégorie n’a pas d’option « Toutes » ; une catégorie à la fois, par défaut la première qui a du stock (articles sans catégorie : « Autres »).
- `world.quests` : statistique d’XP, niveaux (chances ★ / ★★ / ★★★), nombre de propositions, délai de nouveau tirage, récompenses par difficulté, liste des quêtes (fenêtre de disponibilité, étapes, récompenses propres).
- Le widget `quest.board` affiche les propositions (tirage reproductible : stables d’un affichage à l’autre, renouvelées après une quête, un abandon ou un nouveau tirage). Le joueur en choisit **une**. Le widget `player.sheet` montre endurance, ivresse, XP, niveau et la quête en cours, avec un bouton « Livrer » dans le bon bâtiment.
- L’avancement passe par des **repères** émis par le moteur (activité récupérée, apport à un objectif, achat, dialogue, dés gagnés, objet consommé, réparation) ou par l’action `quest.tag`. Entrer dans un lieu compte pour les étapes « visiter ». Une quête dont la fenêtre se ferme est rendue sans pénalité.

## Métiers à prendre

Réglage `settings.jobsRequireJoin` (Studio : Objets & règles › Règles générales) : une activité liée à un métier n’est possible que si le joueur a **pris** ce métier (`job.join`), dans la limite de `maxActiveJobs` ; il **démissionne** (`job.leave`) pour en changer, et garde niveau et XP. Le niveau ouvre les recettes (conditions `jobLevel`). Bêta : les menus de travail (coins de récolte, catalogue et fonderie de la Forge) n’apparaissent qu’avec le métier pris (`visibleIf` + `guard` `hasJob`) ; les services restent ouverts à tous (échoppe, réparation, discussion, urgences, éclats). Avec `settings.hideAboveLevel`, ce qui demande un niveau pas encore atteint n’apparaît pas du tout (travaux des tableaux d’activités ; pour les boutons, `visibleIf` sur le niveau). La fiche du joueur ne montre que les métiers déjà exercés. Les travaux lancés avant une démission restent récupérables. Supervision : Studio › Joueurs (métier actuel, niveaux, inventaire, outils ; attribuer ou retirer un métier). Bêta : écrans « Devenir … » et « Démission » sur la Mine, la Forge, la Forêt, la Ferme, le Pont (et la Taverne pour cuisinier et brasseur).

## Sons fournis avec un modèle

Les fichiers de `content/<modèle>/sons/<clé>.mp3` (ou .ogg, .wav…) voyagent avec le dépôt. La Médiathèque signale les sons manquants qui sont fournis (`bundled` dans `GET /api/servers/:id/audio`) et les importe d’un clic (`POST /api/servers/:id/audio/from-template`). « Reprendre la dernière version du modèle » les importe aussi. Un son déjà présent n’est jamais remplacé. Le type (voix, ambiance, bruitage) est déduit de l’usage dans le monde. Bêta Sainte Pelle : les 47 répliques d’Edgar, Roland et Wagner enregistrées par Louis le 16 novembre.

## Statistiques vivantes : évolution automatique et paliers

- `StatDef.drift` `{ amount, everySec }` : la statistique bouge toute seule (ex. l’ivresse redescend de 5 toutes les 90 s), bornée par min et max. Appliqué par `Engine.tick()` (`driftStats` dans `rules.ts`), par pas, à partir du premier passage de l’horloge ; le compteur (`player.driftAt`) s’efface à la borne, donc rien n’est écrit quand il n’y a rien à faire.
- `StatDef.levels` : paliers (`from`, nom, symbole, phrase). Le plus haut atteint s’applique au **travail d’un métier** (activités avec `job`) : `yield` multiplie les objets récoltés, `fumble` = risque de tout rater (tiré au lancement, l’effort est dépensé), `blocksWork` = plus d’activité de métier. Le palier s’affiche sur la fiche, en tête des tableaux d’activités et dans le message de récolte. Studio : Objets & règles › Statistiques.
- `drift.restSec` : **repos**. Toute baisse de la statistique (`stat.add` négatif : travail, combat…) relance un délai (`player.restUntil`) pendant lequel elle n’évolue pas ; elle reprend ensuite à partir de la fin du repos. Bêta : l’endurance remonte de 2 par minute après 2 minutes sans travailler.
- Bêta : l’ivresse (Pompette 30 : +10 % ; Éméché 50 : −15 %, 10 % de maladresse ; Ivre 75 : −40 %, 25 % ; Ivre mort 100 : plus de travail). L’eau (−10), le jus (−5) et le cierge béni (−20) dessoûlent.

## Équipement et paie de production

- La fiche du joueur (`player.sheet`) montre l’**équipement porté** : le meilleur objet de chaque emplacement possédé. Sans module `combat` dans le monde, armes et armures sont décoratives : ni attaque ni défense affichées (fiche et sac). Bêta : plus aucune armure n’économise d’endurance.
- `Recipe.pay` `{ stat, amount }` : paie versée à celui qui récupère une fournée (cuisine, brasserie), affichée dans la confirmation et les détails du poste.
- `settings.maxActivities` : nombre de travaux (activités avec durée, de métier ou chantier commun) qu’un joueur mène de front, tous lieux confondus ; un travail fini mais pas encore récupéré libère sa place. Les productions (cuisine, brassage) cuisent seules et ne comptent pas. À 1, le message dit à quoi le joueur est occupé et où. Sans ce réglage, on peut lancer tout un lieu d’un coup et les durées ne comptent plus. Bêta : 1 (on ne peut être qu’à un seul endroit).
- Bêta : l’XP par niveau de chaque métier est calculée par le générateur pour qu’un joueur assidu atteigne le niveau 5 en environ 1 heure (un travail sur place à la fois, deux productions à la taverne, 6 points d’endurance dépensés par minute au plus).
- Bêta : `scripts/content/sainte-pelle.mjs` équilibre toutes les tâches de métier à la génération (difficulté = endurance × niveau × outil ou matière × durée ; 1 écu et 1 XP par point) et écrit le rapport `content/sainte-pelle/equilibrage.md`.

## Combat au tour par tour

`packages/engine/src/combat.ts`, module `combat` et widget `combat.arena`, créatures dans `world.creatures` (Studio : Objets & règles › Bestiaire). **Retiré de la bêta Sainte Pelle** (décision de Louis, 16 novembre) : la primitive reste disponible pour d’autres mondes.

- **Chasse** : « Chercher un adversaire » tire une rencontre (poids et conditions), après le coût (endurance) et le repos. Chaque tour : le joueur attaque, se défend (dégâts reçus ×0,4, 35 % de chance de riposte), utilise un objet de soin ou fuit ; puis la créature riposte. La santé est une statistique : elle reste entamée. Victoire : récompenses, butin tiré ligne par ligne. Défaite : la santé remonte à la valeur prévue, pénalité appliquée sans bloquer (une perte impossible est ignorée). Soins payants facultatifs.
- **Coup** : esquive possible ; dégâts = attaque × (0,8 à 1,2) − défense/2, au moins 1 ; critique 10 % (×1,5). Attaque et défense du joueur = base du module + équipement (meilleur objet de chaque emplacement).
- **Duels** : un joueur défie un joueur présent (interface ouverte dans le même bâtiment ; son nom vient de la session). État partagé `state.duels` : défi (2 min pour répondre), puis tours alternés avec une jauge propre au duel (on ne risque pas sa santé). Qui ne joue pas à temps perd : `Engine.tick()` applique les délais. Le vainqueur reçoit les récompenses du module.
- Repères de quête : `combat:win`, `combat:win:<créature>`, `combat:lose`, `duel:win`, `duel:fought`.
- **Affichage** : l'arène montre en haut l'état des combattants (jauges), puis « Ce qui vient de se passer » (le dernier tour en clair, les tours précédents résumés en petit), puis les actions. Chaque créature affiche une pastille de difficulté calculée pour ce joueur (🟢 à ta portée, 🟡 coriace, 🔴 dangereux). Avec `openScreen`, le widget devient un **résumé pour l'accueil** : une ligne qui dit ce qui se passe (combat en cours, duel, défi reçu, bêtes qui rôdent, duels à regarder) avec un bouton vers l'arène.
- **Sons** (`sounds` du module, `sounds` de chaque créature) : apparition, coup, critique, esquive, garde, blessure, soin, fuite, victoire, défaite, défi, début et fin de duel ; joués dans le salon vocal du bâtiment par l'événement `audio.play`. Ils apparaissent dans Médiathèque › sons manquants.

## Voix

- `voice/planner.ts` : pour chaque salon vocal de bâtiment où il y a des joueurs, **un Voice Worker par personnage présent**, à son nom (`world.characters` : domicile + déplacements conditionnels, ex. tous à l'église pour la messe ; à défaut, le `npc` de chaque bâtiment). L'ambiance est jouée par le personnage qui habite le lieu, sinon par un autre présent, sinon par un worker au nom du bâtiment. Un personnage qui se déplace garde son worker, qui change de salon.
- `voice/mixer.ts` : chaque worker **mixe** l'ambiance en boucle et les répliques par-dessus (ffmpeg → PCM 48 kHz, somme par trames de 20 ms → Opus). Les répliques d'un même worker s'enchaînent. Un worker sans ambiance n'émet que pendant ses répliques (on voit sur Discord qui parle).
- Déplacement vers « nulle part » (bâtiment vide) : le personnage s'en va ; son worker finit sa phrase (15 s au plus) puis quitte le vocal, sans délai de grâce.
- Ambiance : une ligne au son vide = **silence** ; une ligne peut porter un **message répété** par-dessus la musique (`message`, toutes les `every` secondes).
- `audio.play` avec `character` = réplique dite par ce personnage là où il se trouve ; sans, le son est joué par le worker qui tient l'ambiance du bâtiment.
- **Ambiance permanente** (`world.settings.voiceAlways`) : les workers restent même dans les salons vides (désactivé dans la bêta).
- `voice/pool.ts` : attribue les présences aux workers libres et installés sur le bon serveur. Une présence garde son worker tant qu’elle est souhaitée, avec 30 s de grâce après le départ du dernier joueur. Si l’ambiance change (Tempête), le son est mis à jour sans changer de worker.
- `voice/workers.ts` : applique ces décisions sur Discord. Le worker rejoint le salon, prend le nom du personnage, joue l’accueil puis l’ambiance en boucle, ainsi que les sons déclenchés par l’action `audio.play`.

## Horloge du monde

- `packages/engine/src/clock.ts` : fuseau horaire (heure de Paris par défaut, changements d’heure gérés), prochaine programmation, tirage de la météo. Fonctions pures.
- `Engine.tick()` fait avancer la météo et les événements. Le serveur l’appelle toutes les 5 s (`KINGDOM_TICK_SECONDS`). Une nouvelle révision n’est créée que si quelque chose change.
- Un événement compte son temps **hors pauses**. Ses étapes et sa fin sont rejouées au bon moment, même après un redémarrage du serveur. Les créneaux manqués pendant un arrêt ne sont pas rejoués en rafale.
- Les annonces (`EngineEvent` de type `announce`) sont journalisées et publiées dans le salon d’annonces Discord choisi.

## Le modèle d’un monde

Voir `packages/engine/src/model.ts`.

- **Global** : statistiques, objets, bonus, métiers, variables.
- **Bâtiments** : modules génériques (`inventory`, `shop`, `buyback`, `production`, `dialogue`, `dice`) + écrans faits de blocs (texte, encadré, boutons, widgets de modules) + audio.
- **Boutons** : règle *condition → actions → résultat*.
- **Textes** : conditionnels, avec variables (`{player.stat.ecus}`, `{var.phase.label}`…).

## Studio mobile

- `apps/studio/src/mobile.ts` : sur un écran de moins de 760 px, le Studio passe en vue de supervision épurée. Elle a trois onglets en bas : Accueil (événement en cours, chiffres, activité récente), En direct (météo affichée, événements à lancer, arrêter, recommencer ou reprendre, avec confirmation) et Joueurs (liste, puis fiche en lecture seule : statistiques, métiers, équipement, sac).
- Tester vite sur Discord : `Engine.eventSeek(id, minutes)` (route `POST /api/servers/:id/events/:eid/seek {minutes}`) avance un événement en cours jusqu’à une minute de son déroulé ; toutes les étapes d’ici là s’exécutent dans l’ordre, on ne revient pas en arrière, une pause reste une pause ; le saut ne passe jamais par-dessus une séquence rapprochée (étapes à moins d’une minute d’écart : arrivées à la messe, finale), il s’arrête à son début. Studio › En direct : boutons « ⏩ +5 min », « ⏩ +15 min » et « ⏩ y aller » sur chaque étape à venir ; vue mobile : « ⏩ +10 min ».
- Rien ne s'y modifie à part les événements : les pages de création et de réglage (bâtiments, météo, quêtes, objets, Discord…) affichent « À faire sur ordinateur ».
- Le menu ⋯ permet de changer de serveur, d'afficher la version complète (choix mémorisé dans `localStorage` sous la clé `ke-vue`) ou de se déconnecter. En version complète sur un petit écran, le bouton « 📱 Version mobile » du menu revient à la vue mobile.

## Demandes d'accès

- Inscriptions fermées (`KINGDOM_ALLOW_REGISTRATION=0`, le réglage par défaut d'une installation) : une connexion Discord sans compte ne crée rien. Elle est enregistrée comme **demande d'accès** (table `access_requests`, migration 3) et la personne voit « Ta demande d'accès a bien été transmise ».
- L'administrateur voit les demandes en haut de la page Administration, dans la page Comptes sur mobile (menu ⋯) et en badge (`/api/session` → `accessRequests`). « Créer son compte » crée un compte relié à ce Discord, sans mot de passe, et peut ouvrir un monde avec un rôle (`POST /api/admin/requests/:discordId/accept`). « Ignorer » efface la demande.

## Simulation de la soirée (joueurs virtuels)

- `scripts/simulation/soiree.ts` joue la bêta entière (T+0 à T+176) avec des joueurs virtuels qui passent par les **vrais écrans** du moteur : prendre un métier, travailler, récupérer, manger à la Taverne, acheter, revendre, livrer aux objectifs, voter, puiser de l'eau, dégager l'arbre et assembler la charpente. `ui.ts` sait aller sur n'importe quel écran en « cliquant » un bouton qui y mène.
- Arguments : métiers (un par joueur, séparés par des virgules), issue du vote (`forge` ou `mine`), efficacité (0 à 1 : part des passages où le joueur agit), graine. `TRAVEL=2` compte 30 s pour changer de lieu. Sortie : objectifs réussis et à quelle minute, niveaux, écus, faims.
- Le 23 novembre (bêta à 7 joueurs), elle a révélé et fait corriger :
  - l'eau sans source (les recettes puisent désormais des seaux du puits, rachetés par Edgar) ;
  - le minerai introuvable pour le forgeron (en vente à la mine et à la forge) ;
  - des prix d'échoppe inférieurs au rachat (argent infini) ;
  - la hausse d'endurance des récoltes qui nourrissent la Taverne ;
  - un niveau 5 atteint en 25 minutes au lieu d'une heure (`SIM_FACTOR` dans le générateur).
- Résultat à 7 comme à 8 joueurs, avec un métier chacun : tous les objectifs collectifs réussissent, même à 60 % d'efficacité. Sans aucun bûcheron, mineur, fermier ou cuisinier, l'objectif qui dépend de ce métier échoue (les joueurs virtuels ne changent jamais de métier).

## Bande finale de la bêta

- Fin de soirée (Louis, 30 novembre). Messe : appel à 160 min ; Anselme accueille à 168:45 ; les 6 autres PNJ arrivent à l'église un par un toutes les 10 s (variable `arrivees`), chacun dit sa phrase de messe une seule fois 6 s après son arrivée ; plus aucun bavardage à partir de 165 min. À 170 min, la messe, la même quelle que soit la fin (`anselme-messe` ≈ 56 s : un morceau de musique d'église puis le sermon d'Anselme enregistré par Louis ; durée dans `messe.json`), ambiance de l'église coupée jusqu'à la finale. Fin de séance juste après la messe, et la finale 3 s plus tard.
- Finale : `scripts/content/sainte-pelle-finale.mjs` (ffmpeg) mixe UNE bande, `finale-apocalypse.mp3` : le grondement synthétisé monte, le cri de la bête le chevauche (le grondement s'éteint sous lui), et vers le milieu du cri les 7 PNJ paniquent l'un après l'autre en se chevauchant un peu (Roland d'abord, voix réparties à gauche et à droite, le cri baisse sous elles). À 172 min la bande joue dans tous les lieux ; d'après `finale-apocalypse.json`, chaque PNJ quitte le vocal 1 s après la fin de sa phrase (variable `fuite`), Anselme, qui joue la bande à l'église, seulement quand elle est finie (un worker qui part finit le son en cours, 40 s au plus). Les répliques répétées sont liées au lieu où elles ont été données. 3 s de silence, puis musique d'attente et message du narrateur ; le monde est fermé.
- À relancer si une des voix sources (`*-panique`, `roland-il-est-revenu`, `monstre-cri`) est réenregistrée, puis régénérer le monde.

## Duel de dés entre joueurs

- Module `diceDuel` (`packages/engine/src/diceduel.ts`), widget `diceDuel`. Un joueur choisit un adversaire parmi les joueurs présents dans le bâtiment (interface ouverte, donc dans le salon vocal ; les bots n'ont pas d'interface) et une mise parmi `stakes`. Seul, il voit pourquoi il ne peut pas jouer.
- Le défi s'affiche chez l'adversaire sur l'écran du jeu et, si `screen` est réglé, en bannière en tête des autres écrans du bâtiment avec un bouton « Voir le défi » (customId de type `g` : aller à un écran).
- Rien n'est prélevé avant l'acceptation. À l'acceptation, dans une seule transaction : vérification que le défieur est toujours là et peut suivre, prélèvement des deux mises, lancer des dés par le moteur côté serveur (`random` du moteur), relance en cas d'égalité, le gagnant reçoit les deux mises. Le résultat reste affiché 10 min aux deux joueurs (`PlayerState.lastDiceDuel`).
- Panneau en direct : à l'acceptation, mises prélevées, gains versés et lancers tirés (égalités comprises) dans la même transaction ; le duel passe `live` et se dévoile au fil du temps chez tous les joueurs présents : écrans portant le widget du module (option `live: true` pour n'afficher que les panneaux, ex. écran des jeux), bannière « 👀 Regarder » sur les autres écrans. Un bandeau (titre, duellistes, mise, cagnotte, compte à rebours en grand puis verdict) et une case par joueur (Discord n’a pas de colonnes : l’une sous l’autre, rouge et bleu, dés en chiffres encadrés en grand, total, case du vainqueur en or), compte à rebours de 3 s (une image par seconde via `wakeAt`), chaque égalité montrée 2,5 s puis un nouveau compte à rebours de 3 s avant la relance, puis totaux et « 👑 Vainqueur ». Le temps réel est celui de toutes les interfaces : `discord/core.ts` redessine chaque seconde les interfaces dont la révision a changé ou dont `wakeAt` est passé. Le panneau reste 45 s puis disparaît (`Engine.tick()`).
- Défi sans réponse après `expireSec` (30 s par défaut) ou joueur parti : supprimé par `Engine.tick()`, rien n'est prélevé. Ce n'est pas un travail : n'entre pas dans `settings.maxActivities`. Repère de quête : `diceduel:<lieu>/<module>:win`.
- Bêta : Taverne › 🎲 Jeux (dés d'Edgar, ⚔️ Duel, mises 5 à 100 écus, son `taverne-des`).

## Répliques du scénario répétées

- `audio.play` avec `repeat: { forSec, everySec }` : la réplique n'est pas jouée une seule fois mais gardée (`WorldState.lines`, par personnage ou « @lieu », `Engine.lineFor`). Les Voice Workers la disent dès qu'un joueur est avec le personnage (sa présence n'existe que si le salon est occupé), puis toutes les `everySec` secondes jusqu'à la fin de la fenêtre (`Presence.line`, `repeatLine`). Personne : elle attend qu'un joueur arrive. Une nouvelle réplique du même personnage remplace la précédente. La fenêtre suit l’heure du scénario : après un saut dans le temps (`eventSeek`, `Ctx.lagMs`), une réplique déjà passée n’est plus redite. Bêta : toutes les répliques des étapes et des objectifs collectifs (`story()` du générateur), redites toutes les 2 min 30 pendant 8 min ; pas les phrases de messe, la messe ni la finale.

## Salut d'arrivée

- Quand un salon vocal vide se remplit, le personnage qui tient le lieu salue (`Presence.greet`) : la phrase d'accueil du lieu (`audio.welcome`, dite seulement par celui qui y habite), sinon une de ses répliques de vie du moment. Seulement si l'un des joueurs présents vient dans ce lieu pour la première fois (`firstVisit`, mémoire du serveur, remise à zéro au redémarrage). Jamais quand le monde est fermé ni dans un moment silencieux (messe, finale) : la fin de la bêta ne fait entendre que la musique d'attente (baissée à −26 LUFS) et le message du narrateur.

## Variantes de sons

- Une clé jouée par le monde (ex. `foret-hache`) peut exister telle quelle dans la Médiathèque, ou en prises numérotées `foret-hache-1`, `foret-hache-2`… (`apps/server/src/voice/variants.ts`). La clé exacte passe d'abord ; sinon une variante est tirée au hasard, jamais la même deux fois de suite. La liste des sons manquants et l'import des sons fournis tiennent compte des variantes.
- Musique par-dessus : deux couches de fond mixées ensemble (`Presence.music`, `Mixer.setMusic`, `Engine.musicFor`). Une ligne d'ambiance peut avoir sa musique (`SoundCase.music`, ex. soirée, fête, incendie) ou la couper (`music: ''` ; une ligne silencieuse la coupe aussi). Hors de ces moments, la musique du lieu (`BuildingAudio.music`) ne joue que pendant un moment de musique : au hasard (`musicMoments` : pause puis durée, en minutes, planifiées par `Engine.tick()` dans `WorldState.music`) ou lancée par l'action `music.play` (durée tirée entre minSec et maxSec ; refusée si la musique joue déjà). `musicMoments.single` : un seul morceau joué en entier à chaque moment (événement `audio.play` émis par `Engine.tick()`, jamais dans un moment silencieux ou sans musique). Bêta : taverne (`taverne-soiree`, bouton « Demander à Edgar », 5 à 10 min toutes les 15 à 35 min) ; église (`eglise-musique`, un morceau toutes les 10 à 25 min, pas pendant la tempête ni à partir de 160 min) ; `taverne-soiree` en soirée, `place-fete-musique` la veille de fête, `forge-incendie-musique` pendant l'incendie ; rien pendant la tempête, l'éboulement et la finale.
- Mixeur : un flux arrêté faute de son (`Mixer.finished`, ex. après la messe ambiance coupée) n'accepte plus rien ; le worker en recrée un au son suivant (sinon la bande finale n'était pas jouée).
- Ambiances et musiques : une clé en plusieurs fichiers numérotés (ex. `taverne-soiree-1` à `-4`, quatre musiques) devient une liste de lecture aléatoire (`Mixer.setAmbience` avec plusieurs chemins) : un morceau au hasard, puis un autre à la fin, jamais le même deux fois de suite. Même liste et même volume : le morceau en cours continue. Un seul fichier : joué en boucle.
- Les bruitages (sons joués sans personnage) se superposent dans le mixeur (`Mixer.effect`, 6 au plus par salon) : ils n'attendent pas la réplique en cours et ne la bloquent pas. Les répliques des personnages restent en file, l'une après l'autre.
- Bêta : bruitages de travail `foret-hache`, `mine-pioche`, `ferme-faux`, `pont-ligne`, `forge-fonte`, `forge-marteau` (coûts `audio.play` des activités) et `taverne-marmite`, `taverne-brassin` (`ProductionModule.startSound`).

## Échange entre joueurs (module `trade`, 3 décembre)
- `packages/engine/src/trade.ts`, widget `trade`, état `WorldState.trades`, `PlayerState.lastTrade`.
- Un joueur choisit un partenaire présent dans le lieu (session ouverte), ce qu'il donne (objet de son sac ou monnaie `currency`) et ce qu'il demande (objet, monnaie, ou rien : cadeau). Rien n'est prélevé avant l'acceptation ; à l'acceptation, les deux côtés passent dans la même transaction (tout ou rien). Expiration `expireSec` (60 s), ou si l'un quitte le lieu. Catégories exclues : `excludeCategories` (ex. Titres). Repère de quête : `trade`.
- Proposition reçue : bannière en tête des autres écrans du lieu (bouton vers `screen`).
- Filet de sécurité (`fitDiscord` dans engine.ts) : au-delà de 40 composants, les bannières deviennent une ligne de texte, puis les séparateurs disparaissent.
- Voix des PNJ : `settings.voiceVolume` (multiplié au volume du lieu), appliqué par le mixeur du serveur, donc identique quel que soit le bot vocal.

## Carte d'exploration (`world.map`, branche `kingdomengine4-exploration`)
- Moteur : `packages/engine/src/map.ts`. Widgets `map` (exploration à la boussole) et `map.book` (Livre du village).
- **Aucune carte dans Discord** : le joueur voit le lieu où il se trouve et ses quatre voisins, explore au nord/sud/est/ouest, se rend dans un lieu connu, fouille, ouvre un chantier, livre des matériaux. Les lieux sont situés en mots par rapport à la case de départ (« 2 au nord et 1 à l’est de la Place »), jamais par des coordonnées.
- Brouillard propre à chaque joueur (`PlayerState.map` : cases connues, position, passages trouvés, trajet en cours, délais, rencontres faites). Commun : bâtiments construits, chantiers, Livre (`WorldState.map`).
- Terrains : poids de génération (graine), infranchissable, constructible, exploration (durée, coûts, gains), fouille (durée, délai, coûts, gains, butin), rencontres (exploration ou fouille, chance, une fois). Cases fixes, passages (cachés : découverts en fouillant), plans de construction.
- Un bâtiment cité dans un plan n’existe qu’une fois construit (`Engine.isUnbuilt`) : le bot ne crée pas ses salons ; à la dernière livraison, l’événement `building.built` lui fait créer catégorie, salons et panneau d’entrée.
- Fenêtres de saisie : un widget peut renvoyer `modal` ; `InteractionResult.modal` ; le bot ouvre la fenêtre Discord et renvoie les champs dans l’ordre (`interact(customId, valeurs)`). L’aperçu du Studio fait de même.
- Studio : page « Carte » (réglages, grille cliquable avec brouillard d’un joueur, terrains, passages, plans, Livre et chantiers en direct, interventions). API : `GET /map`, `POST /map/intervention` (reveal, finish, book.remove).
- Modèle : `content/royaume-exploration` (généré par `scripts/content/royaume.mjs`).
- **Zones fermées** (`map.zones`) : rectangles de cases ; hors zone = frontière infranchissable (`zoneBorder`). On ne change de zone que par un passage (`twoWay`, `requires`/`requiresText`, `travelSec`, caché ou non). Dans une zone, on n’a accès qu’à ses bâtiments (`zoneDenied` : entrée refusée par le bot, interface d’une autre zone qui ne répond plus). Chaque zone a un point d’arrivée (`home`, bâtiment fixe) pour continuer d’explorer. Poids des terrains propres à chaque zone.
- **Déplacement « marche »** (`map.movement: 'marche'`) : à la première personne, sans temps de trajet. Boutons Gauche / Avancer / Droite / Reculer (gauche et droite pivotent puis avancent ; reculer garde le regard, `PlayerMapState.facing`). Un lieu nouveau se découvre au premier pas (gains et rencontres d'exploration) ; Fouiller est instantané (délai par case). Deux régions qui se touchent communiquent par leur **lisière** : bouton `exitLabel` de la région quittée, sinon `enterLabel` de la région visée. Changer de région émet `player.zone` (le bot donne le rôle « 📍 Région », déplace le membre dans le salon vocal du bâtiment `zone.building`, retire l'ancien rôle) ; « tu as tourné en rond » si l'on ressort vers la région d'où l'on venait après au moins 3 pas. Le récit de l'arrivée (`arrival`) s'affiche en haut de l'écran du salon de la région pendant 2 min. Un bâtiment sur la case : bouton « Entrer » (`player.goto`, le bot y déplace le membre). Salons par région : catégorie et salon vocal d'un bâtiment situé dans une région réservés au rôle de la région (sans serment, la région de départ reste visible de tous). Le bot a besoin du droit « Déplacer des membres ».
- Salons texte des bâtiments : jamais ouverts par un rôle (habitants, voix, régions, ou tout rôle autorisé à les voir, par exemple après une synchronisation de catégorie faite à la main) ; seuls les joueurs présents dans le salon vocal les voient (`lockChannel`).
- **Quêtes du Royaume** (`quests.royal`) : communes à tous, en parcours (`after`), accomplies dès que leur but (`goal`, ex. condition `built`) est vrai — vérifié à chaque tour d'horloge et à la dernière livraison d'un chantier (`checkRoyal`), avec annonce. Affichées en tête du panneau des quêtes (avancement du chantier `site`) ; chaque habitant récupère sa récompense une fois (`royalClaimed`). Conditions `built` et `royalQuest`.
- Chantiers : `map.deliverRewards` (gains par matériau livré de son sac) et `map.reserve` (réserve commune d'un bâtiment où l'on peut puiser pour livrer, sans gain).
- Secours : `Engine.adminPlace` (replacer un joueur ; `player.zone` si la région change), API `POST /players/:pid/place` et `POST /players/:pid/resync` (le bot redonne le rôle de la région et emmène le joueur dans son salon), `GET /discord/diagnose` (bilan : droits du bot, ordre des rôles, rôles de région, salons manquants ou texte ouverts). Journal : entrées dans une région, entrées dans un lieu, échecs de déplacement vocal.
- **Sac des joueurs** (`settings.bag.capacity`, total d'objets ; `ItemDef.bulk` place par unité, 0 = ne compte pas ; `ItemDef.bagBonus` agrandit le sac tant qu'on en a un). **Stock max** des bâtiments (`InventoryModule.max`, par objet ; agrandi par les niveaux). Plein : `item.give` refuse l'action par défaut (achat, échange, vente au comptoir, récompense) ; `ctx.overflow = 'drop'` garde ce qui rentre et perd le reste (fouille, rencontres, travaux : change `lost`, « sac plein : … perdus ») ; `'ignore'` pour les interventions du Studio (le réassort s'arrête au stock max). Inventaire : « Sac : n/max » et menu « Jeter un objet » (fenêtre de quantité).
- **Améliorer les bâtiments** (`BuildingDef.levels`, widget `building.upgrade`, `upgrade.ts`) : niveaux 2, 3… par chantier collectif (matériaux livrés par tous, ou puisés dans la réserve) ; effets du niveau : `max` (stock max par inventaire), `speed` (durée des travaux et productions), `yield` (objets des travaux). Condition `buildingLevel` (travaux, articles `ShopOffer.when`, boutons réservés). État `levels`, `upgrades` ; annonce, repères `upgrade:<bâtiment>[:<niveau>]`, `upgrade:deliver`. Studio : éditeur de niveaux (page du bâtiment), niveau et avancement dans la Vue d'ensemble (avec réglage manuel, `POST /buildings/:bid/level`).
- **Recettes et plans à découvrir** (`world.knowledge` : recette ou plan, personnel ou partagé par le Royaume). Action `knowledge.learn` (refusée si déjà connu ; en général l'effet d'un parchemin consommable : « Lire ce parchemin »), condition `knows`, état `PlayerState.known` / `WorldState.known`, repère `learn:<id>`. La condition réserve travaux, recettes de production (`Recipe.when`), articles (`ShopOffer.when`) et chantiers (`PlanDef.when`, seule l'ouverture du chantier). Widget `recipes.book` (carnet du joueur : ce que chaque recette connue permet, ce qu'il faut, où, à quelles conditions). La validation signale une recette que rien n'apprend.
- **Codex** (`packages/engine/src/codex.ts`, pur) : `itemSources`, `itemUses`, `knowledgeUnlocks`, `knowledgeSources`, `describeCondition`. Page Studio « Recettes » : pour chaque objet, comment l'obtenir, à quoi il sert, conditions (métier, niveau, recette, bâtiment construit ou amélioré) ; filtre des objets introuvables ; édition des recettes et plans.
- **Échoppes des joueurs** (module `stalls`, widget `stalls.market`, `stalls.ts`) : chacun bâtit la sienne (matériaux du sac + prix), y range ses affaires (contenance, sans compter dans le sac ; pas d'outils ni de catégories exclues), met en vente à son prix une partie de ce qui est rangé (`forSale` : le reste est gardé pour soi ; nombre d'objets différents limité, 3 par défaut), agrandit son échoppe (`StallsModule.levels` : contenance et objets en vente, payés par le marchand) ; le marché liste les offres des autres (filtre par objet) ; à l'achat (fenêtre de quantité, refusé si sac plein ou bourse vide), le marchand est payé tout de suite, même absent, moins la taxe du marché. État `WorldState.stalls[bâtiment/module][joueur]` (nom, rangement, prix, ventes récentes, total gagné). Repères `stall:build`, `stall:upgrade`, `stall:sell` (pour le marchand), `stall:buy`. Visiter l'échoppe d'un habitant (vue `visit`, acheter chez lui). Option « Me prévenir des ventes en MP » (`StallState.notify`, non par défaut) : événement `player.dm`, que le bot envoie en message privé (MP fermés : ignoré). Vue d'ensemble du Studio : échoppes et offres.
- **Commandes de réapprovisionnement** (module `contracts`, widget `contracts.board`, `contracts.ts`) : à chaque `tick`, les objets de la réserve sous leur cible (les plus en manque d'abord, `maxOpen` commandes, lot `batch`) deviennent des commandes (non annoncées, pour ne pas faire de bruit ; celles postées par le Studio, `Engine.adminContract`, le sont). Un joueur accepte (réservée `holdMinutes`), livre depuis son sac (dans la limite du stock max), payé à chaque livraison ; prime `bonusPercent` à qui termine. État `WorldState.contracts[bâtiment/module]`. Repères `contract:deliver`, `contract:done`.
- **Petites annonces** (module `ads`, widget `ads.board`, `ads.ts`) : « je cherche » (argent mis de côté ; qui fournit est payé, les objets attendent l'auteur dans « Mes annonces ») et « je vends » (objets mis de côté ; l'auteur est payé tout de suite). Expiration à `durationHours` (argent rendu, invendus à récupérer). « Écrire à l'auteur » : message privé (`player.dm`). État `WorldState.ads`. Repères `ad:post`, `ad:fill`.
- **Titres de propriété** (module `lordship`, widget `lordship.manor`, `lords.ts`) : un joueur achète le bâtiment à la Couronne (`WorldState.treasury`, distinct de toute bourse ; le Studio peut y puiser pour verser à un habitant, `Engine.adminTreasury`). Toutes les ventes du lieu lui reviennent (`lordIncome`, `sharePercent` 100 par défaut) ; il paie les dépenses du lieu (`ownerPay`) : paie des productions (`Recipe.pay`, partielle si sa bourse est vide), commandes livrées, rachats (refusés s'il ne peut pas payer), fournisseur PNJ (`LordshipModule.supplier`, livraison à chaque période au prix fort). Impôt à chaque période. Pas rachetable tant qu'il joue (`PlayerState.lastActiveAt`) et paie ; absent `forSaleDays` jours ou impôt impayé : à vendre (`LordState.forSale`, l'acheteur paie la Couronne et remplace l'ancien) ; absent `crownDays` jours ou trop d'impayés : tutelle du Roi (`WorldState.crown`). Comptes du jour et de la veille (`LordState.day`/`lastDay`), fiche « Mes bâtiments » dans `player.sheet`. Condition `lord`, texte `{building.lord}`, repère `lord:claim`.
- **Économie de la Couronne** (`world.economy`, `economy.ts`) : le Trésor (`WorldState.treasury`) est la banque du Royaume, chaque mouvement inscrit au registre du jour (`WorldState.economy.days`, 30 jours : entrées et sorties par nature, masse monétaire et actifs relevés en fin de journée). Au changement de jour, `tickEconomy` frappe `mintPerActive` par habitant actif (`lastActiveAt` sur 24 h, un clic refusé compte) et prélève l'impôt sur la fortune (`wealthTax`). Avec `mint` (la Monnaie) : la frappe consomme le métal d'un coffre (recettes `inputs → coins`), rien si la presse est cassée (`economy.press`, casse aléatoire `breakChance` ou `Engine.adminBreakPress`, réparée par les habitants via le widget `economy.mint`, repères `mint:repair`, `mint:repaired`). `crownPays` : les lieux sans propriétaire encaissent leurs ventes au Trésor et paient leurs dépenses avec (`crownPay`, refus quand il est vide). Entretien : impôt des propriétaires majoré par niveau (`upkeepPercentPerLevel`). Studio : page Économie (frapper, verser, casser la presse), Objets & règles › Règles, onglet Serveur du téléphone.
- **La Couronne** (`crown.ts`) : le Roi (`WorldState.king`, désigné dans le Studio par son identifiant Discord, `Engine.adminSetKing` ; événement `king` → le bot donne le rôle « 👑 Roi », doré et affiché à part, et le retire à l'ancien ; condition `king`, texte `{king.name}`, signature de la gazette). Décrets (`WorldState.decrees`, `DECREES`) : impôt sur la fortune et seuil, impôt des propriétaires et entretien, taxe du marché, frappe par habitant actif, prix des titres ; à chaud, sans republier, annoncés à tous (`decree`, `Engine.adminDecree`, `rate()` lu par `economy.ts`, `lords.ts`, `stalls.ts`). Domaines (`domains`) : chaque bâtiment, à la Couronne, sous tutelle ou à un propriétaire. Widget `crown.throne` (salle du trône, réservé au Roi : Trésor, entrées et sorties, taux, domaines, décret, frappe, versement). Studio : page La Couronne.
- **Marche pas à pas** (`map.stepSec`, `TerrainDef.steps` / `stepSec`) : à la marche, aller à la case voisine demande `round((pas d'ici + pas de là-bas) / 2)` pas (`PlayerMapState.stride`), chacun durant `stepSec` du terrain où l'on est ; on ne change de case qu'au bout du dernier. Pendant l'attente (`PlayerMapState.busy`), les boutons sont grisés et un bandeau compte le temps (`wakeAt`). Ce qui arrive au bout (`WalkPending` : arrivée, lisière, passage, fouille) est résolu par `settleWalk`, au clic suivant ou par `Engine.tick()` (le bot suit les changements de région) ; le récit reste affiché (`PlayerMapState.result`). La fouille dure `investigate.durationSec`, sur place ; lisière, passage (`travelSec`) et retour vers un lieu connu prennent aussi du temps. `stepSec` absent et `steps` à 1 : marche instantanée, comme avant.
- **Lieux visibles seulement de près** (`map.nearRadius`) : un lieu de la carte (construit, pas un lieu d'arrivée de région) n'est visible et ouvert qu'aux joueurs à `nearRadius` cases ou moins, dans la même région (`nearBuildings`, refus dans `zoneDenied`). Après chaque déplacement, le moteur émet `player.near` si la liste change (`PlayerMapState.near`) ; le bot ajoute ou retire une permission par joueur sur la catégorie et le salon vocal (`nearOverwrites`, `onNear`). Les administrateurs du serveur Discord voient tous les salons quoi qu'il arrive.
- **Volume des ambiances** (`settings.ambienceVolume`) : multiplie le volume des ambiances et musiques de tous les lieux, sans toucher aux voix (`voice/planner.ts`).
- **Niveaux des bâtiments** : les joueurs ne voient jamais le niveau maximal (sensation d'infini, demandé par Louis) ; `{building.levels}` reste disponible pour le Studio.
- **Gazette** (`world.gazette`, `gazette.ts`) : les annonces publiques de la journée (nouvelles) et ce que fait chaque joueur (repères de quête, par famille : bâtir, explorer, vendre, commandes, quêtes…) sont notés dans `WorldState.gazette` ; chaque jour après `hour` (fuseau du monde), `tick` rédige l'édition et émet `{ type: 'gazette', text, channel }` ; le bot crée le salon (lecture seule, `discord.gazetteChannel`) s'il manque et publie en morceaux de moins de 2000 caractères. Studio : réglages (Objets & règles › Règles), aperçu et « Publier maintenant » (Discord & voix, onglet Serveur du téléphone).
- **Tirage des quêtes sans remise** : `PlayerState.questSeen` ; les quêtes pas encore proposées passent d'abord, un nouveau tour commence quand toutes l'ont été.
- **Écran de marche** : un encadré « où je suis » (lieu, région, regard, lieux découverts, description ; sections pour entrer dans un lieu de la case ou emprunter un passage ; chantier), un encadré « autour de moi » (une section par direction : ce qu'on y voit et le bouton pour y aller, ou celui de la lisière, `cross` avec `région:direction`), puis Fouiller / Décrire, le retour vers un lieu connu et un seul menu de livraison au chantier (`sac:` ou `reserve:`).
- **Limites Discord** : `validateRendered` vérifie aussi les textes de menus, les valeurs d'options (non vides, uniques) et les options par défaut. `sanitizeRendered` (filet de sécurité appliqué à chaque affichage) raccourcit ou réorganise ce qui dépasserait au lieu de laisser Discord refuser le message ; ses corrections sont notées dans `Engine.discordFixes`, que les tests `limites.test.ts` exigent vides (Royaume plein : joueur riche, 30 échoppes, carte entière dans les 4 directions). Les fenêtres de saisie passent par `fitModal` (titre et libellés de 45 caractères, 5 champs, valeur ≤ longueur max).
- Studio, page Carte : grille précise, régions colorées et cernées d'un trait laiton, pinceau des régions (cliquer-glisser), joueurs en direct (initiales et direction du regard, toutes les 3 s), légende des régions avec le nombre de joueurs.

## Refonte du monde persistant (6 décembre 2026)
Cahier des charges de Louis : « simple à prendre en main, complexe à maîtriser ». Détails, choix et décisions : `docs/REFONTE-MONDE.md`.
- **Notions** : monde (`WorldDef`), village (`map.village`, une région), sortie (`map.exits` : un bâtiment améliorable qui mène à une région), région (`map.zones`), terrain (`map.terrains`), territoire généré (terres sauvages, `map.wild` + `state.map.wild`), point de collecte (`map.spots`, `map.wild.spots`, `state.map.spots`), modèle de bâtiment (`BuildingDef.repeatable`), instance (`state.map.instances`, identifiant `modèle~n`), passage (`map.passages`), investigation (fouille + secrets `SpotDef.secrets`), expédition (`PlayerMapState.expedition`), équipement de transport (`ItemDef.bagBonus` + `bagSlot`).
- **Instances** (`instances.ts`) : le monde publié ne contient que le modèle ; le moteur matérialise une définition par instance (`Engine.world` = monde publié + instances, recalculé après chaque transaction si `instancesKey` change). Tout l'état étant rangé par identifiant de bâtiment, chaque instance a sa réserve, son niveau, son propriétaire, ses commandes, ses salons. `here(ctx, id)` : une règle d'un modèle qui cite le modèle (« niveau du camp ≥ 2 ») vise l'instance où l'on est. Condition `built` sur un modèle : vraie dès qu'une instance existe. Personnage logé dans un modèle : habite la première instance (`Engine.characterHome`). Migration : `adoptLegacy` transforme en instances les anciennes copies (`camp-foret`) et un modèle déjà construit (renommé `modèle~n`, état déplacé).
- **Points de collecte** (`spots.ts`) : récolte à la main temporisée (`GatherDef`, attente `WalkPending.gather`), rendement (`yield`) et essence (`produce`) appliqués aussi aux travaux des instances bâties dessus (`claimActivity` → `spotOfBuilding`), bâtiments constructibles (`SpotDef.plans`, `PlanDef.atSpots`), découverte commune et sans doublon (`discoverSpot`, première écriture), secrets à condition (`SecretDef` : coûts, attente `WalkPending.secret`, butin, révèle un point caché et/ou un passage).
- **Navigation du quotidien** (`nav.ts`, widget `nav`) : au village (bâtiments, sorties avec leur niveau, lots à bâtir `PlanDef.at`), dans une sortie (prendre la route : `takeExit`, changement de région), dans le salon d'une région (points et bâtiments ; sur un point : récolter, secrets, entrer, chantier), ailleurs (fil d'Ariane et retour). Se déplacer place le joueur sur la case du lieu (`teleport`), si bien que régions, salons « de près » et voix continuent de marcher ; `player.goto` / `player.zone` pour le bot. Interdit pendant une expédition.
- **Expéditions** (`expedition.ts`, widget `expedition`) : équipement (sac, transport, outils, provisions), région de départ, départ (`departExpedition`), l'écran de marche existant (`renderMap`), « Mes découvertes », retour temporisé (`WalkPending.return`).
- **Terres sauvages** (`wild.ts`) : au-delà du rectangle de la carte (`isWild`, `withinWild`, rayon `wild.radius`), relief / humidité / rivières par bruit de valeur lissé à 3 octaves (`fbm`), tendance par région (`ZoneDef.wild`), mer et littoral, règles de terrain (`wild.biomes`). Chaque case sauvage appartient à la région la plus proche (`nearestZone`). Mémoire : `state.map.wild` (case vue = figée), branchée sur la carte par `bindWild` (WeakMap). Points cachés tirés une fois pour toutes (`wildSpotAt`, rendement dans `yieldRange`), révélés à la fouille.
- **Charrettes** : `ItemDef.bagSlot` — parmi les objets du même emplacement, seul le meilleur bonus compte (`bagBonusTotal`) ; `item.take` refuse de se défaire d'un objet de sac si le sac déborderait.
- **Migration douce** (`repairPositions`) : au chargement, un joueur sur une case disparue ou infranchissable revient au départ, expédition annulée ; rien d'autre ne change.
- **Studio** : page Carte (sections Village et sorties, Points de collecte, Terres sauvages ; plans : reproductible, points de collecte, terrains réservés ; zones : tendance des terres sauvages ; grille étendue aux terres découvertes, points, instances et expéditions ; En direct : instances, découvertes, expéditions), page Bâtiment (case « reproductible »), Objets (« emplacement » de transport). API `GET /map` : `instances`, `spots`, `wild`, `players[].expedition`.
- **Déplacements par salon vocal** (`map.navigation: 'salons'`, `places.ts`, 6 décembre après-midi) : le joueur est là où il est en vocal (`PlayerMapState.at`) ; le bot appelle `Runtime.arrive` → `Engine.arrive` à chaque salon rejoint (la case du lieu suit, sans déplacer personne ; quitter le salon d'expédition met fin à l'expédition). Visibilité : un lieu voit ses liens (`BuildingDef.links`), les instances bâties chez lui (`InstanceState.place`, sinon la porte de la région) et, pour une instance, son lieu parent et ses liens ; les lieux cachés (`hidden`) ne se voient que lorsqu'on y est ; un point de collecte caché non découvert masque son lieu naturel. Seul le lieu de départ est public ; tous les autres passent par `player.near` (une permission par joueur, `onNear`), et le bot attend que les salons soient ouverts avant un `player.goto`. Lieux naturels (`natural`) : leur salon existe dès le départ et ne prend pas la place d'un bâtiment sur leur case. Voyages (`travel`) vers un lieu caché. Explorations (`map.expeditions`, widget `expedition` dans un salon d'expédition) : niveau (`minLevel`, rang dans les niveaux des quêtes), équipement par emplacement, vivres consommés, objets requis, condition ; départ sur la case franchissable la plus proche de `start`. `zoneDenied` → `salonDenied` ; pas de rôles de région dans ce mode.
- **Réinitialisation** (`Engine.adminReset`, `POST /reset` avec la phrase RÉINITIALISER, Studio › Carte) : état neuf ; chaque joueur garde objets, usure des outils, argent (option), serment ; ce qui est rangé dans les échoppes ou mis de côté pour les annonces lui revient ; le Roi et les décrets restent. Événements `player.near`, `player.goto` (retour à la Place) et `building.removed`.
- **Salons des bâtiments disparus** (`DiscordCore.pruneRemoved`, `removedBuildings`) : à chaque synchronisation et à chaque `building.removed`, les salons enregistrés d'un bâtiment retiré du monde ou plus construit (catégorie, texte, vocal) sont supprimés et oubliés ; les salons créés à la main ne sont jamais touchés.
- **Progression des métiers** (`JobDef.xpGrowth`) : XP du niveau n → n+1 = `xpPerLevel × xpGrowth^(n-1)` (`jobXpFor`, `jobLevelFor`).
- **Expéditions à but** (6 décembre au soir) : `ExplorationDef.objective` (texte), `destination {x, y, name, emoji?, text?, actions?, loot?}` (une case, en général dans les terres sauvages ; ramenée à la case franchissable la plus proche au départ, gardée dans `expedition.dest`) et `encounters` (`ExpeditionEncounterDef {id, name, chance, when?, text, actions, otherwise?}`). En marchant (`expeditionStep`, appelé par `settleWalk` et `walk`) : sur une case encore inconnue, au plus une rencontre par pas et chacune au plus une fois par expédition (`expedition.met`) ; si `when` échoue, c'est `otherwise` qui s'applique (sans arme, on fuit). Le but atteint : récit, actions et butin une seule fois par joueur (`once 'exp:<id>'`), annonce, `expedition.done`. L'en-tête de la marche indique la direction du but (« au nord-est, pas très loin »). Nouvelle condition `equipment {slot}`. Repères : `expedition:done:<id>`, `expedition:encounter:<id>`. Le Royaume n'a plus de passages secrets.
- **Réserves des lieux lointains** (`stocks.ts`) : réserve commune et limitée d'un point sauvage (`WildSpotDef.stock`, tirée à la découverte, clé = case) ou du but d'une expédition (`destination.stock`, clé `exp:<id>`, chaque arrivée en prend la moitié). La récolte d'un point plafonne les objets de sa réserve. Pillards comptés à la lecture (`WildDef.pillage {everyHours, percent}`), sans horloge. État : `map.stocks`.
- **Carte sur téléphone** (Studio mobile, onglet « Carte », `apps/studio/src/mapview.ts`) : carte dessinée sur un canevas (couleur par terrain, régions cernées de laiton, bâtiments, chantiers, points de collecte, joueurs en pastilles, vert ou doré en expédition), terres sauvages découvertes seulement, zoom, toucher une case pour voir ce qu'il y a, liste « Où est tout le monde » (lieu de chacun, `players[].at` dans `GET /map`), rafraîchie toutes les 5 s. `mapview.ts` est fait pour servir aussi à une future carte publique des joueurs.
