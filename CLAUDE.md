# KingdomEngine 4 — consignes pour Claude Code

Plateforme no-code de mondes interactifs pour Discord, pour Payen Studio (Louis). Reconstruction complète de KingdomEngine2 (Python, devenu trop complexe), en TypeScript.

## Commandes
- `npm install` puis `npm test` : moteur, Taverne, API, voix. Tout doit rester vert.
- `npm start` : compile le Studio (`scripts/build-studio.mjs`) et lance le serveur unique sur http://localhost:8080.
- `npm run typecheck` : TypeScript strict (serveur + Studio).
- `npm run build` : Studio + émulateur autonome (`apps/emulator/dist/index.html`).
- Production Debian : `deploy/install-debian.sh` installe sous le nom **kingdomengineNext** (service systemd `kingdomengineNext`, utilisateur `kingdomnext`, code `/opt/kingdomengineNext`, données `/var/lib/kingdomengineNext`, config `/etc/kingdomengineNext.env`, port 8090). `/opt/kingdomengine` appartient à KingdomEngine2 et ne doit jamais être touché. Mise à jour : `deploy/update.sh` ; sauvegarde : `deploy/backup.sh`. Gabarits systemd/nginx : `deploy/*.in`. Guide : `docs/DEPLOIEMENT.md`.

## Architecture (détails : docs/ARCHITECTURE.md)
- `packages/engine` : moteur **pur, synchrone, sans dépendance**. Modèle de monde (`model.ts`), règles et actions atomiques (`rules.ts`), widgets des modules (`widgets.ts`), sessions et interactions (`engine.ts`), validation (`validate.ts`). Il tourne aussi dans le navigateur (émulateur du Studio).
- `apps/server` : un seul processus. `platform.ts` (SQLite via `node:sqlite` : comptes, serveurs, droits, versions, état, audit), `runtime.ts` (un Engine par serveur), `api.ts` (routes), `http.ts` (micro-routeur), `discord/core.ts` (bot unique multi-serveurs ; mécanique d’accès par salon vocal dans `discord/access.ts`, **aucune commande slash**), `voice/` (pool pur testé + adaptateur `@discordjs/voice`).
- `apps/studio` : Studio web en TypeScript natif **sans framework** (`ui.ts` fournit `h()`), compilé par `tsc` en modules ES.
- `content/` : modèles de mondes en JSON. `le-royaume/world.json` = Taverne d'Edgar V11 (recette d'acceptation) + la Forêt et le chantier de l'Église. `sainte-pelle/world.json` = bêta de 3 h « La Nuit de la Sainte Pelle », **générée** par `node scripts/content/sainte-pelle.mjs` (modifier le script, pas le JSON, puis régénérer ; test : `packages/engine/test/sainte-pelle.test.ts`).
- Combat au tour par tour : `packages/engine/src/combat.ts` (module `combat`, widget `combat.arena`, bestiaire `world.creatures`). Chasse : santé du joueur (statistique), attaque/défense de base + équipement. Duels entre joueurs présents (sessions ouvertes dans le bâtiment), jauge propre au duel, délais gérés par `Engine.tick()`. Pas utilisé par la bêta Sainte Pelle (retiré le 16 novembre).
- Quêtes : `packages/engine/src/quests.ts` (panneau, tirage selon le niveau, étapes visiter/livrer/compter). Les repères comptés automatiquement : `activity:<lieu>/<activité>`, `objective:<lieu>/<objectif>[:<objet>]`, `shop:`, `buy:`, `cook:`, `production:`, `dialogue:<lieu>/<nœud>`, `dice:<lieu>/<module>:win`, `combat:win`, `combat:win:<créature>`, `combat:lose`, `duel:win`, `duel:fought`, `diceduel:<lieu>/<module>:win`, `trade` (échange conclu), `map:explore[:<terrain>]`, `map:investigate[:<terrain>]`, `map:passage:<id>`, `map:zone:<région>` (entrée dans une région), `upgrade:<bâtiment>[:<niveau>]`, `upgrade:deliver`, `learn:<recette>`, `stall:build`, `stall:upgrade`, `stall:sell`, `stall:buy`, `map:encounter:<id>`, `map:site`, `map:deliver`, `map:build:<bâtiment>`, `map:book`, `consume:<objet>`, `repair`, `contract:deliver`, `contract:done`, `ad:post`, `ad:fill`, `lord:claim`, `mint:repair`, `mint:repaired` ; plus l'action `quest.tag`. Tirage sans remise : `PlayerState.questSeen`.
- Vie du Royaume : commandes de réapprovisionnement (`contracts.ts`, module `contracts`), petites annonces (`ads.ts`, module `ads`), titres de propriété, impôt du Roi, fournisseur PNJ et Trésor de la Couronne (`lords.ts`, module `lordship`, condition `lord`), la Couronne (`crown.ts` : Roi et rôle Discord « 👑 Roi », décrets sur les taux, domaines, salle du trône ; page Studio La Couronne), économie de la Couronne (`economy.ts`, `world.economy` : frappe avec le métal de la Monnaie, presse à réparer, Trésor public, impôt sur la fortune ; page Studio Économie), gazette quotidienne (`gazette.ts`, `world.gazette`, événement `gazette` publié par le bot dans un salon créé automatiquement). Outils communs des écrans d'échange : `kit.ts`.
- Refonte du monde (6 décembre 2026, `docs/REFONTE-MONDE.md`) : bâtiments reproductibles et instances (`instances.ts`), points de collecte et secrets (`spots.ts`), navigation du quotidien par menus (`nav.ts`, widget `nav`), expéditions (`expedition.ts`, widget `expedition`), terres sauvages générées et persistantes (`wild.ts`), charrettes sans cumul (`ItemDef.bagSlot`). Repères : `spot:gather[:<point>|:<sorte>]`, `spot:secret:<id>`, `map:spot[:<id>]`, `map:wild`.

## Règles du projet
1. **Aucun contenu d'univers dans le code.** Edgar, la Tempête, etc. sont des données. Toute nouvelle mécanique devient une primitive générique (module, action, condition, widget) configurable dans le Studio.
2. **Toute modification d'état passe par une transaction du moteur** (copie, puis validation en tout-ou-rien). Jamais d'écriture partielle.
3. **Migrations SQLite additives et numérotées** (`apps/server/src/db.ts`). On n'efface jamais une base existante.
4. **La voix et l'audio ne bloquent jamais le jeu.**
5. **Interface en français**, phrases simples, vocabulaire de l'utilisateur (pas de jargon technique). Direction visuelle (demandée par Louis) : fond noir, texte blanc très contrasté, **vert bouteille `#0a6b45`** en aplat aux seuls endroits forts (actif, actions principales, blason), vert clair `#34c27d` pour liens et focus, laiton `#e0b04f` et rouge `#f05252` pour les alertes, titres en serif. L'aperçu Discord garde les couleurs de Discord.
6. Chaque fonctionnalité arrive avec ses tests (`node:test`). Les limites Discord Components V2 sont vérifiées par `validateRendered`.
7. Ne pas fusionner dans `main` sans l'accord de Louis.
8. **Pousser sur `kingdomengine4` déploie** : le serveur de Louis (`kingdomengineNext`) se met à jour tout seul depuis GitHub toutes les 5 minutes (`deploy/auto-update.sh`, reporté si des joueurs ont joué dans les 15 dernières minutes, version refusée si `npm test` échoue). Ne pousser que du code qui passe `npm test` et dont les migrations sont additives.

## État actuel
- Phases 0, 1 et 2 terminées (moteur, plateforme, Studio, bot, voix, outils, activités, objectifs, édition visuelle). Phase 3 en cours : météo, événements programmés et quêtes faits (`packages/engine/src/clock.ts`, `quests.ts`, `Engine.tick()` appelé toutes les 5 s par `apps/server/src/main.ts`, page Studio « En direct »). Bêta prête : `content/sainte-pelle`. Voir `docs/ROADMAP.md`.
- Comptes : connexion Discord (OAuth2), page « Mon profil », jetons d’accès et serveur MCP pour les IA (`/mcp`, `docs/MCP_GUIDE.md`), statistiques pour RoyaumeOS (`/api/stats`). Côté RoyaumeOS : `app/kingdomengine.py`, migration 0008, `docs/KINGDOMENGINE.md` de son dépôt.
- **Jamais testé sur un vrai Discord** : le bot principal et les Voice Workers sont à valider en premier (`.env.example`).
- Inventaire complet de ce qui reste à porter depuis KE2 : `docs/KE2_INVENTAIRE.md`. Ancien code de référence : branche `agent/kingdomengine2-v2` de ce dépôt.

## Prochaines étapes
1. Brancher le bot et les Voice Workers sur un serveur Discord de test et corriger ce qui doit l'être.
2. Phase 2 bis : serment, catégories par bâtiment, métiers et échoppes faits ; restent la désinstallation des salons et les bâtiments réservés à un rôle.
3. Bêta « La Nuit de la Sainte Pelle » : répétition à 2 joueurs (Tester, ▶ scénario, +10 min), import des voix et des 21 ambiances de fond (Médiathèque › sons manquants), un Voice Worker par personnage présent et par lieu occupé sans personnage (`world.characters`, mixage `voice/mixer.ts`) ; à la messe les 7 PNJ sont à l'église, fiche testeur `content/sainte-pelle/fiche-testeur.txt`, réglage des cibles.
4. Combat repensé (décidé avec Louis le 18 novembre, pas encore codé) : rencontres à choix (payer, bluffer, appeler à l'aide, fuir, se battre en lisant l'adversaire) avec mémoire sur la soirée, puis « La Traque » (monstre qui rôde de salon vocal en salon vocal, silence comme arme, village qui se prépare). Détails : `docs/COMBAT_RENCONTRES.md`.
5. Suite de la phase 3 : saisons et jour/nuit, géographie et voyages (voir `docs/KE2_INVENTAIRE.md`).
