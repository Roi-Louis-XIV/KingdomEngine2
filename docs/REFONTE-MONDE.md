# Refonte du monde persistant et de l'exploration — rapport (6 décembre 2026)

Cahier des charges de Louis : « KingdomEngine 4 — Refonte du monde persistant et de l'exploration ». Philosophie : **simple à prendre en main, complexe à maîtriser**. Branche `kingdomengine4-exploration` ; `kingdomengine4` préservée, rien de fusionné dans `main`.

Commits : `2ad5e08` (moteur), `a6193e1` (contenu du Royaume), `bf32efd` (Studio), puis la validation et la documentation.

## 1. Ce qui est fait

### Vie quotidienne : navigation par menus
- **Widget « Se déplacer » (`nav`)**. Il s'adapte au lieu où il est affiché :
  - **au village** : des menus pour aller dans un bâtiment, prendre une sortie (avec le niveau de sa porte) ou voir les lots à bâtir. Un lot verrouillé dit pourquoi (« il faut le plan de la taverne ») ;
  - **dans une sortie** : l'état de la porte, puis « Prendre la route du Nord » ou le retour au village ;
  - **dans le salon d'une région** : la description, puis un menu de ses points de collecte et de ses bâtiments, et le retour au village par sa sortie ;
  - **sur un point de collecte** : récolter (on attend sur place), explorer ses secrets, entrer dans le bâtiment qui s'y élève ou en bâtir un ;
  - **ailleurs** : où l'on est, et le bouton de retour.
- **Localisation** : chaque écran commence par un fil d'Ariane, par exemple « 📍 🌲 La Région Ouest › 🌳 Forêt de chênes de l'Ouest ».
- **Aucun pas à faire au quotidien.** Le bot suit toujours :
  - changer de région donne le rôle de la région et emmène le joueur dans son salon vocal ;
  - entrer dans un bâtiment emmène dans son salon.
- **Pendant une expédition**, les menus du quotidien sont fermés. Le joueur doit d'abord rentrer.

### Village et sorties
- **Village prédéfini** (`map.village`, une région) : la Place et des **terrains réservés**, un par bâtiment (`PlanDef.at`). Ce sont toujours les joueurs qui bâtissent ces bâtiments.
- **Sorties** (`map.exits`) : chaque sortie est un bâtiment avec ses salons et ses **niveaux**, améliorés par chantier collectif. Elle mène à une région.
- **Royaume** : quatre sorties, chacune avec six niveaux réglables :
  1. porte en bois rudimentaire ;
  2. porte en bois renforcée ;
  3. porte fortifiée en bois ;
  4. porte en pierre ;
  5. porte fortifiée en pierre ;
  6. porte monumentale avec tours.

  Les niveaux n'ont pas encore d'effet de jeu : la défense du village viendra plus tard.

### Régions et points de collecte
- **Régions mixtes** : chaque région mêle plusieurs terrains.
- **Points de collecte** (`map.spots`), chacun avec :
  - **sa récolte à la main** : durée, délai, coûts, butin et condition ;
  - **son rendement**, appliqué à la récolte et aux travaux des bâtiments qui s'y élèvent ;
  - **ce qu'il donne** : par exemple, la « bûche de belle essence » devient du chêne dans une chênaie, et le minerai de cuivre devient du fer sur un gisement de fer ;
  - **les bâtiments qu'on peut y bâtir** ;
  - **une rareté** ;
  - **ses secrets** ;
  - **une qualité**, prévue pour plus tard.
- **Secrets** (investigation approfondie) : une condition générique (objet, outil, recette, métier, niveau, quête…), des coûts, une attente, un butin et un récit. Un secret peut révéler un point caché, pour tout le Royaume, ou un passage.
  - Exemple dans le Royaume : la **galerie obscure** du gisement de fer. Il faut une torche, fabriquée chez le charpentier, et un briquet, vendu par le colporteur. Elle révèle le **filon d'argent profond**.
- **Points cachés** : ils se découvrent en fouillant leur case ou grâce à un secret.

### Plusieurs bâtiments identiques
- **Modèle reproductible** (`BuildingDef.repeatable`) : chaque chantier achevé crée une **instance indépendante**.
  - Identifiant : `camp~1`, `camp~2`…
  - Nom d'après l'endroit : « Camp de bûcherons — Forêt de chênes du Nord ».
  - Chaque instance a son emplacement, son point de collecte, son niveau, son propriétaire, son stock, ses commandes, ses chantiers d'amélioration et ses salons Discord.
- **Plusieurs exemplaires dans une même région** : possible, à raison d'un bâtiment par point de collecte.
- **Règles des modèles** : une règle qui cite le modèle (« niveau du camp ≥ 2 ») vise l'instance où l'on se trouve.
- **Quêtes du Royaume** : elles sont accomplies par la première instance construite.
- **Personnages** : un personnage logé dans un modèle (Roland, Agathe, Sylvain) habite la première instance construite.
- **Royaume** :
  - reproductibles : camp de bûcherons, carrière (nouvelle), mine, ferme, forêt de Sylvain, port de pêche ;
  - uniques : taverne, forge, scierie, charpentier (nouveau), église et moulin, au village, et le pont, au vieux gué de la Région Sud.

### Expéditions et monde généré
- **Menu Expéditions** (widget `expedition`) :
  - **préparer** : le sac, le transport, les outils avec leur usure, les provisions ;
  - **choisir sa région de départ** ;
  - **partir** ;
  - **reprendre** une expédition en cours, depuis n'importe quel salon ;
  - **consulter ses découvertes** : points trouvés avec leur rendement, passages, lieux explorés dont ceux en terres inconnues ;
  - **rentrer au point de départ** : le retour prend du temps selon la distance.
- **Exploration** : le déplacement à la première personne existant est réutilisé tel quel (pas à pas, fouille, passages, lisières, chantiers).
- **Terres sauvages** (`map.wild`) : au-delà du bord de la carte, le monde se génère sous les pas.
  - **Cohérence géographique** : deux champs continus, le relief et l'humidité, issus d'un bruit reproductible. Les forêts s'étendent, les montagnes forment des massifs, la mer garde son littoral et les rivières serpentent.
  - **Tendance par région** : le Nord est plus montagneux, le Sud descend vers la mer, l'Ouest est humide et l'Est plus sec.
  - **Persistance** : une case vue est gardée dans l'état et ne change plus, même si les réglages changent. Deux joueurs au même endroit voient la même chose.
  - **Voix et rôles** : chaque case sauvage appartient à la région la plus proche (son salon vocal, son rôle).
  - **Points à découvrir** : tirés une fois pour toutes sur certaines cases, révélés par la fouille. Le Royaume en a 13 sortes, dont les ruines oubliées et leur crypte.
  - **Découvertes** : communes au Royaume et annoncées. Si deux joueurs trouvent le même point, il n'est créé qu'une fois et le premier est crédité.

### Charpentier et charrettes
- **Pas de cumul** (`ItemDef.bagSlot`) : parmi les objets du même emplacement (« transport », « sac »), seul le meilleur compte.
- **Pas d'abus** : on ne peut pas se défaire de sa charrette si le sac déborderait sans elle.
- **Le charpentier fabrique** :
  - du charbon de bois et des torches ;
  - six charrettes :

  | Charrette | Places en plus | Il faut |
  |---|---|---|
  | Rudimentaire | +50 | rien de particulier |
  | Simple | +100 | charpentier niveau 2 |
  | Renforcée | +250 | charpentier niveau 3, atelier agrandi, planches de chêne |
  | Grande | +500 | charpentier niveau 4, atelier renommé, chêne et bouleau |
  | De transport | +700 | charpentier niveau 5, sapin et chêne |
  | De prestige | +500 | charpentier niveau 5, lingots d'or, une bannière |

  Le sac de cuir donne +30 places.
- **Essences de bois** : chaque camp de bûcherons donne l'essence de sa forêt, et la scierie la débite en planches de chêne, de bouleau ou de sapin.

### Studio (KingdomWeb)
- **Page Carte** :
  - Village et sorties ;
  - Points de collecte : récolte, essences, bâtiments possibles, secrets ;
  - Terres sauvages : étendue, échelle, mer, littoral, rivières, règles de terrain selon le relief et l'humidité, points à découvrir avec leur fourchette de rendement ;
  - Plans : reproductible ou unique, réservé aux points de collecte, terrains réservés ;
  - Zones : tendance de chaque région pour les terres sauvages.
- **Grille de la carte** : elle s'étend aux terres découvertes et montre les points de collecte (même cachés, en grisé), les instances, et les joueurs en expédition (pastille laiton).
- **« En direct »** : les bâtiments reproductibles construits, les points découverts (par qui et quand) et les expéditions en cours.
- **Page Bâtiment** : case « reproductible ».
- **Objets** : champ « emplacement » de transport.
- **API** : `GET /map` donne aussi `instances`, `spots`, `wild` et l'expédition de chaque joueur.

## 2. Ce qui a changé dans l'architecture
Les nouvelles notions sont séparées, chacune dans son module : `instances.ts`, `spots.ts`, `nav.ts`, `expedition.ts`, `wild.ts`. Le détail est dans `docs/ARCHITECTURE.md`, section « Refonte du monde persistant ».

**Choix central** : la grille de cases reste la géographie sous-jacente. Chaque lieu (bâtiment, lot, point de collecte) a sa case. Se déplacer par menu place le joueur sur cette case. Ainsi les régions, les salons visibles seulement de près, les rôles et la voix fonctionnent sans changement. Le pas à pas n'est plus qu'une façon de se déplacer, réservée aux expéditions.

**Matérialisation des instances** : le monde publié ne contient que les modèles. `Engine.world` ajoute une définition par instance. Le bot, les écrans et tous les modules les voient comme des bâtiments ordinaires, sans changer une ligne des modules (propriété, commandes, Couronne…).

Les deux nouveaux widgets (`nav`, `expedition`) et tous les nouveaux champs sont facultatifs. Un monde qui ne les utilise pas, comme La Nuit de la Sainte Pelle ou le Royaume actuellement publié, fonctionne exactement comme avant.

## 3. Décisions prises sans ta validation
1. **Déplacements du quotidien instantanés**, sans temps de trajet, à l'intérieur du village comme vers une région. Le retour d'expédition, lui, prend du temps.
2. **Carte du Royaume** :
   - 21 × 21 cases, avec le village (7 × 7) au centre ;
   - une région de chaque côté, séparées par des haies infranchissables ;
   - entre régions, on passe seulement par des passages : le col des Brumes (Nord → Est, caché), le gué aux Saules (Ouest → Sud, avec une corde) et l'éboulis (Est → Sud, avec une pioche).
3. **Lieux d'arrivée des régions** : j'ai repris les quatre lieux existants (refuge, ponton, cabane, camp de l'orée) pour garder leurs salons Discord, avec de nouveaux noms : le relais du Nord, le ponton du Sud, la halte de l'Est, le camp de l'orée.
4. **Un seul bâtiment par point de collecte.** Plusieurs camps dans une région demandent donc plusieurs forêts.
5. **Noms des instances** : « Modèle — Point de collecte ».
6. **Essences** : la bûche ordinaire reste celle des coûts de construction. Les essences viennent d'un travail à part, « Abattre un bel arbre », et d'une partie de la récolte à la main. Ainsi, aucune construction existante ne devient impossible. Pour le minerai, c'est le gisement qui décide : une mine sur du fer donne du fer à la place du cuivre.
7. **Terres sauvages** :
   - le monde peut s'étendre jusqu'à 150 cases au-delà du bord ;
   - 8 % des cases cachent un point de collecte ;
   - une case sauvage appartient à la région la plus proche ;
   - un point découvert apparaît dans le menu de sa région, et on peut s'y rendre directement ensuite.
8. **Charrettes** : les valeurs de ton tableau, plus la charrette de transport (+700) et celle de prestige (+500). La « charrette à bras » devient la « charrette simple » (+100). Le colporteur vend le briquet. Nouveau métier : charpentier.
9. **Titres des bâtiments de collecte** : 8 000 écus (10 000 pour la mine, la ferme et la forêt). La règle d'un seul titre par joueur est inchangée.
10. **Quêtes** :
    - quêtes personnelles réécrites pour les nouvelles régions (q01, q15, q18, q19, q20) ;
    - quatre nouvelles : au-delà de la carte, découvreur, lumière sous la roche, les bonnes essences ;
    - une nouvelle quête du Royaume : le charpentier.
11. **Le mode test rapide est toujours actif**, comme demandé le 3 décembre : chaque action dure au plus environ 20 s, récolte et secrets compris.

## 4. Migrations
Aucune réinitialisation, aucune donnée de joueur supprimée. Au chargement du monde, sans aucune action de ta part :
- **Joueurs** : un joueur resté sur une case qui n'existe plus ou qui est devenue infranchissable revient au village, et son éventuelle expédition est annulée. Son inventaire, son argent, ses quêtes et ses découvertes ne bougent pas.
- **Bâtiments devenus reproductibles** (camp, mine, ferme, forêt) déjà construits : ils deviennent des instances. Leur réserve, leur niveau et leur propriétaire suivent le nouvel identifiant (`camp` devient `camp~1`).
- **Copies d'hier** (« camp-foret »…) : elles deviennent des instances sans changer d'identifiant.
- **Ce qui ne bouge pas** :
  - les bâtiments déjà construits restent sur leurs anciennes cases. Dans la nouvelle géographie, ils peuvent se retrouver loin d'un point de collecte, voire dans une haie ;
  - un ancien bâtiment devenu instance a besoin de nouveaux salons : « Créer les salons » les fait, et les anciens salons restent orphelins.

J'ai vérifié tout cela avec l'ancien Royaume et un état de jeu simulé : un camp, une mine et une ferme construits, un propriétaire, des joueurs dans l'ancienne forêt et l'ancien marais. Tout se charge, les écrans s'affichent sans dépasser les limites de Discord, et le monde n'a aucune erreur de validation.

## 5. Tests
Les **250 tests** passent : les 237 d'avant, réécrits là où la géographie du Royaume a changé, et 13 nouveaux.
- **Navigation** :
  - menus du village (sorties, lots, verrouillages expliqués) ;
  - sortie puis route vers une région, avec le bot qui suit ;
  - récolte avec rendement et essence ;
  - retour au village ;
  - interdiction de sauter d'une région à une autre.
- **Instances** :
  - deux camps sur deux forêts d'une même région, chacun avec son nom, son stock, son essence, son rendement et son propriétaire ;
  - persistance après redémarrage ;
  - adoption des anciennes copies ;
  - niveau propre à chaque instance (les travaux du niveau 2 s'ouvrent seulement dans le camp amélioré).
- **Secrets** : un point caché découvert en fouillant ; une galerie qui exige une torche, la consomme et révèle un filon.
- **Expéditions** : départ, marche au-delà du bord, case gardée, région conservée, retour.
- **Terres sauvages** :
  - le même monde pour tous ;
  - cohérent : plus de 60 % de voisins semblables, contre environ 30 % pour un tirage au hasard ;
  - figé une fois vu, même si les réglages changent ;
  - deux découvreurs du même point : un seul point, au nom du premier.
- **Charrettes** : la meilleure seule compte ; impossible de s'en défaire si le sac déborde.
- **Migration** : positions réparées, inventaire intact.
- **Limites Discord** : chaque écran de chaque bâtiment du Royaume, avec un joueur qui possède tous les objets.

Le Studio compile sans erreur de typage. Je l'ai ouvert dans un vrai navigateur sur un serveur local : la carte, avec un joueur au-delà du bord, et les sections Village et sorties, Points de collecte et Terres sauvages, sans erreur dans la console.

## 6. Ce qui reste à faire
- **Studio** :
  - déplacer, renommer ou supprimer une instance ;
  - retoucher une case des terres sauvages ;
  - une vue « expéditions » plus riche (tracé des parcours) ;
  - la version téléphone ne montre pas encore ces nouveautés.
- **Jeu** :
  - effets des niveaux de portes (défense du village, événements) ;
  - épuisement et qualité des ressources (le champ `quality` est prévu) ;
  - temps de trajet facultatifs pour la vie quotidienne.
- **Plus tard** : plusieurs villages, villes, routes commerciales, expéditions maritimes, conflits. L'architecture le permet, mais rien n'est construit.
- **Équilibrage** : coûts des portes, des charrettes et des titres, progression du métier de charpentier.
- **Sur Discord** : la refonte n'a pas encore été essayée.

## 7. Mise en service sur le serveur expérimental
1. **Mise à jour** : le serveur se met à jour tout seul en 5 minutes au plus, seulement si `npm test` passe. Tu peux aussi lancer `deploy/update.sh`. Fais d'abord une sauvegarde avec `deploy/backup.sh`.
2. **Studio › Publier** : « Reprendre le modèle », vérifie qu'il n'y a pas d'erreur, puis **Publier**.
3. **Discord & voix** :
   - **Créer les salons**, pour les quatre sorties et les nouveaux noms des lieux d'arrivée ;
   - vérifier dans le Bilan Discord que le bot a le droit « Déplacer des membres ».
4. **Parcours de test**, avec un compte joueur (un administrateur voit tous les salons) :
   1. Place : menus des sorties et des lots ;
   2. Sortie Ouest, puis « Prendre la route de l'Ouest » : on arrive au camp de l'orée ;
   3. « Forêt de chênes de l'Ouest », puis « Ramasser du bois » ;
   4. bâtir un camp de bûcherons sur cette forêt : 6 bûches et 2 pierres ;
   5. « Entrer », puis « Abattre un bel arbre » : on obtient des bûches de chêne ;
   6. 🧭 Expéditions, partir vers le nord jusqu'au-delà du bord, fouiller, puis « Rentrer au point de départ » ;
   7. au charpentier (une fois construit) : charbon, torches, charrette rudimentaire.
5. **L'état de jeu actuel** : il est gardé. Si tu préfères repartir de zéro sur la carte, sans toucher aux inventaires, dis-le-moi et je prépare l'outil.

## 8. Ce que je te demande de valider
1. **Trajets du quotidien** : on les garde instantanés, ou on ajoute un petit temps de trajet vers les régions ?
2. **Géographie du Royaume** : le village 7 × 7, les quatre régions et les passages entre régions te conviennent ?
3. **Carte du serveur de test** : on la remet à zéro (les bâtiments déjà construits sont à leurs anciennes cases), ou on garde tout ?
4. **Titres de propriété** : un seul titre par joueur, maintenant qu'il y aura beaucoup de bâtiments de collecte ?
5. **Valeurs** : coûts des six niveaux de porte, et conditions des charrettes (niveau de charpentier, niveau de l'atelier, essences).
6. **Points découverts au loin** : on peut s'y rendre directement par le menu de la région. Ou faut-il refaire le chemin en expédition ?
7. **Noms** : régions, lieux d'arrivée, points de collecte.

## 9. Suite du 6 décembre (après-midi) : tout par salon vocal, réinitialisation, métiers
Demandes de Louis après lecture du rapport. Commits `8624207` et `c7249c5`.
- **Plus de déplacement par menus : tout se fait par salon vocal.** Le joueur est là où il est en vocal, et le bot prévient le moteur à chaque salon rejoint.
  - **Visibilité** : depuis chaque lieu, on ne voit que les salons des lieux voisins.
    - à la Place : les salons du village ;
    - à une porte : ceux du village et ceux des lieux de sa région (forêts, gisements, plaines…) ;
    - dans un lieu naturel : sa porte, ses voisins et les bâtiments qu'on y a bâtis.
  - **Lieux naturels** : chaque point de collecte a son salon dès le départ, ainsi que le vieux gué, où l'on bâtit le pont. On y récolte et on y bâtit ; le bâtiment construit a son propre salon, visible depuis le lieu.
  - **Salons d'expédition** : un par direction, cachés. Depuis une porte, un bouton les ouvre et le bot y emmène le joueur : « Voyager vers les montagnes » (Nord), « vers la mer » (Sud), « vers les collines lointaines » (Est), « vers les grandes forêts » (Ouest).
  - **Explorations** : chaque salon d'expédition en propose trois, avec leurs conditions affichées ligne à ligne :
    - le niveau du joueur (premier, deuxième ou troisième niveau des quêtes) ;
    - une arme pour la troisième exploration ;
    - les vivres emportés (2 à 6, consommés au départ) ;
    - parfois une corde.

    Partir lance la marche à la première personne au-delà de la carte. Quitter le salon d'expédition met fin à l'expédition.
- **Réinitialiser le jeu** (Studio › Carte, en bas de page ; il faut écrire RÉINITIALISER pour confirmer) :
  - tout le monde revient sur la Place, et le bot y ramène les joueurs connectés en vocal ;
  - plus aucun bâtiment construit, chantier, découverte, quête, XP, métier, propriété, échoppe ni annonce ;
  - chacun garde son sac (objets et outils) et son argent, que l'on peut aussi remettre à zéro (case à décocher) ;
  - ce qui était rangé dans une échoppe ou mis de côté pour une annonce revient à son propriétaire ;
  - le Roi et ses décrets restent ;
  - pas besoin de prêter serment à nouveau.
- **Salons des bâtiments disparus** : le bot supprime la catégorie, le salon texte et le salon vocal de tout bâtiment qui n'existe plus. Cela vaut après une réinitialisation, après une publication qui retire un bâtiment, et pour les anciens bâtiments devenus des modèles. Les salons créés à la main ne sont jamais touchés.
- **Métiers** : jusqu'au niveau 20, et chaque niveau coûte 20 % d'XP de plus que le précédent.

  | Niveau | XP au total |
  |---|---|
  | 2 | 1 200 |
  | 3 | 2 640 |
  | 5 | ~6 400 |
  | 10 | ~25 000 |
  | 20 | ~185 000 |

  Environ 3 000 XP, à peu près ce qu'Attila a pu gagner en 3 heures, donnent le niveau 3. Les bonus de niveau sont à régler plus tard.

**Mise en service** :
1. Attendre la mise à jour automatique.
2. Studio › Publier : « Reprendre le modèle », puis « Publier ».
3. Studio › Carte : « Réinitialiser le jeu ».
4. Discord & voix : « Créer les salons ».

## 10. Les expéditions (6 décembre au soir)

Les passages secrets entre régions sont retirés : on passe d'une région à l'autre par le village. Au-delà des portes, les expéditions ont maintenant **un but** : un lieu à trouver dans les terres inconnues. La marche indique sa direction et sa distance (« au nord-est, pas très loin »). En chemin, des **rencontres** ont lieu, au plus une par pas. Certaines dépendent d'une arme : sans arme, on fuit et on perd de l'endurance ou des écus. Le but atteint donne un récit, des objets et un butin, une seule fois par joueur.

| Porte | Expédition | Départ | But et récompense |
|---|---|---|---|
| Nord | ⛺ Le campement des mineurs | 2 vivres | Minerai, torches ; parfois une pioche ou une carte au trésor |
| Nord | 🏔️ Le filon des Crocs | Pionnier, arme, 5 vivres, une torche | Argent, or ; souvent une gemme, rarement un diamant |
| Sud | ⚓ L'épave de la crique | 2 vivres | Cordes, planches, écus ; parfois une carte au trésor |
| Sud | 🐸 Les marais salants | Éclaireur, 4 vivres, une corde | Herbes, écrevisses, anguilles |
| Est | 🐪 La caravane perdue | 3 vivres | Épices, écus |
| Est | 🏰 L'ancien fort | Éclaireur, arme, 4 vivres | Lingots ; parfois le plan de l'église |
| Ouest | 🌳 Le chêne millénaire | 2 vivres | Bûches de chêne, bois noble, miel |
| Ouest | 🐺 La tanière du grand loup | Pionnier, arme, 5 vivres | Viande, écus, gemme |

Les rencontres : chèvres, prospecteur, éboulis, loups, blizzard, pêcheur, marée, sangsues, feu follet, marchand, tempête de poussière, pillards, source, biche, ruche, grand loup, brume.

J'ai vérifié que chaque but est accessible à pied depuis son départ : entre 6 et 26 pas. Les quêtes q13 (« Le campement des mineurs »), q19 (« L'épave de la crique ») et q20 (« Grand explorateur » : 3 expéditions différentes) remplacent celles des passages.

**À valider** :
- les distances ;
- les récompenses : le plan de l'église à l'ancien fort, 25 % de chances ;
- les niveaux demandés : Éclaireur = 150 XP, Pionnier = 400 XP.

**Mise en service** : Studio › Publier : « Reprendre le modèle », puis « Publier ».

## 11. Plus de quêtes (6 décembre au soir)

Le Royaume passe de 32 à **60 quêtes personnelles** (19 faciles, 26 moyennes, 15 difficiles), en plus des quêtes du Royaume. Le panneau en propose toujours 4, tirées selon le niveau du joueur.

- **Faciles** : le tour des quatre portes ; couper du bois et tailler la pierre ; récolter au bord de l'eau, dans les plaines et dans les trois sortes de forêts ; un plat chez Edgar ; partir pour sa première expédition.
- **Moyennes** :
  - le chêne millénaire et la caravane perdue ;
  - trois rencontres en expédition ;
  - la scierie, les torches et le charbon ;
  - la ferme, la mine et le port ;
  - une partie de dés gagnée ;
  - renforcer une porte ;
  - remplir trois commandes.
- **Difficiles** :
  - les marais salants, l'ancien fort, le filon des Crocs et la tanière du grand loup. Pour la tanière, il faut aussi tenir tête au loup, donc avoir une arme ;
  - une expédition par porte ;
  - forger une arme ;
  - fabriquer une charrette ;
  - repousser deux dangers ;
  - explorer 30 lieux des terres inconnues.

Les quêtes sont confiées par les habitants (Maëlis, Sylvain, Roland, Agathe, Edgar, Wagner) ou par le Roi. Celles qui parlaient encore de menus disent maintenant de rejoindre les salons vocaux.

**Correction** : dans un bâtiment reproductible (le camp n° 2…), le travail n'était pas compté pour les quêtes. « Les bonnes essences », par exemple, ne pouvait pas s'accomplir. C'est réparé.

Un test vérifie que chaque quête vise un lieu, un travail ou une expédition qui existe.

**Récompense dans l'inventaire** (même soir) : une quête terminée ne donne plus sa récompense en silence. Le joueur est prévenu (« 🏆 Quête terminée… va récupérer ta récompense dans 🎒 Mon inventaire »). Dans « Mon inventaire », depuis n'importe quel salon, il voit alors la quête terminée, ce qu'elle rapporte et un bouton **🎁 Récupérer ma récompense**. Une fois qu'il a cliqué, la fiche affiche en tête ce qu'il a gagné (« Tu as gagné : 💰 +60 écus · ⭐ +50 XP · 🩶 Minerai d'argent ×2 »). Sa part des quêtes du Royaume accomplies se récupère au même endroit. Le panneau des quêtes rend aussi la récompense. Réglage générique : `quests.claimInInventory`, une case dans Studio › Quêtes.

## 12. Les plans de bâtiments se gardent dans le sac (6 décembre au soir)

Chaque bâtiment a maintenant son **plan**, un parchemin à avoir dans son sac :
- **sans le plan**, le bâtiment n'apparaît pas parmi ceux qu'on peut bâtir : ni dans les lots de la Place, ni dans le menu « Ouvrir un chantier ici » d'un lieu ;
- **ouvrir le chantier utilise le plan**, qui quitte le sac (« Tu as utilisé le Plan du moulin ») ;
- **un chantier ouvert reste visible pour tous** : tout le monde peut y livrer, même sans plan.

Les plans ne s'apprennent plus pour tout le Royaume : il faut un plan par bâtiment construit, donc un par camp, par mine, etc.

**Où trouver les plans** (revu le même soir avec Louis : un seul bâtiment par point de collecte, donc peu de plans)

Il n'y a que peu d'emplacements :
- 5 forêts, que se partagent le camp de bûcherons et la maison forestière ;
- 3 carrières ;
- 3 gisements, dont le filon d'argent caché ;
- 4 plaines ;
- 3 bords d'eau.

Le colporteur n'a donc pas plus de plans que d'emplacements visibles. On ne bâtit pas sur les lieux découverts au loin (voir section 13).

| Plan | Colporteur (stock de départ, prix) | Ailleurs |
|---|---|---|
| Camp de bûcherons | 3 × 60 écus | — |
| Maison forestière | 2 × 120 écus | — |
| Carrière | 3 × 60 écus | — |
| Mine | 2 × 90 écus | La galerie obscure, 25 % (pour le filon d'argent caché) |
| Ferme | 4 × 120 écus | — |
| Scierie | 1 × 180 écus | — |
| Atelier du charpentier | 1 × 220 écus (il faut aussi la scierie construite) | — |
| Port de pêche | — | L'épave de la crique, 45 % ; les marais salants, 25 % ; fouilles au bord de l'eau |
| Forge | — | Le campement des mineurs, 40 % ; fouilles des collines |
| Pont | — | Les marais salants, 40 % |
| Taverne | — | La caravane perdue, 40 % |
| Moulin | — | Le chêne millénaire, 40 % ; ruines oubliées |
| Église | — | L'ancien fort, 25 % ; crypte des ruines |

Il n'y a plus de plan offert au serment. La réserve du colporteur ne se remplit pas d'elle-même. Un test vérifie que le colporteur n'a pas plus de plans que d'emplacements visibles.

Les parchemins de plan déjà trouvés deviennent des plans à garder : on ne les lit plus. Les recettes, elles, se lisent toujours et profitent à leur lecteur.

Réglage générique : `PlanDef.item`, le champ « Plan à avoir dans son sac » de chaque plan dans Studio › Carte.

**À valider** :
- les prix ;
- les stocks du colporteur et leur réapprovisionnement ;
- les chances de trouver les grands plans ;

## 13. Les lieux lointains : on n'y bâtit pas, on y prend ce qui reste (6 décembre au soir)

Précision de Louis : les lieux découverts au loin ne se bâtissent pas. Ce sont des endroits qu'on peut recroiser d'une expédition à l'autre ; ils ont peut-être déjà été pillés, et il y reste ce que personne n'a pris, ni les joueurs ni les pillards qui rôdent. Plus tard, on pourra bâtir une nouvelle place de village pour fonder une nouvelle ville.

- **Réserve commune et limitée**. Chaque lieu lointain (forêt sauvage, filon, ruines…) a une réserve tirée à sa découverte. En expédition, sur le lieu, on voit « 📦 Il reste : 🪙 Pièce ancienne ×9 · 📜 Plan du moulin ×1 » et un bouton pour fouiller ou récolter. Ce qui est pris n'y est plus pour personne. Le bois et la pierre ordinaires restent sans limite.
- **Buts d'expédition** : les objets du but (minerai, torches, plans…) sont maintenant dans une réserve commune. Chaque arrivée en emporte la moitié de ce qui reste, et on peut revenir prendre le reste lors d'une autre expédition. L'XP et les écus du but restent donnés à chacun, la première fois.
- **Pillards** : toutes les 12 heures, ils emportent 20 % de ce qui reste dans chaque réserve. Le lieu le dit : « 🏴 Des pillards sont passés par là : ils ont emporté 2 objets ». Quand tout est parti : « 🕳️ Il ne reste rien à prendre ».
- **Secrets en expédition** : les secrets d'un lieu lointain (la crypte des ruines…) s'explorent depuis l'écran de marche.
- **Plus de bâtiments au loin** : les lieux sauvages n'ont plus de plans. Les plans simples trouvés en expédition (camp, ferme, maison forestière, mine) sont retirés ; restent ceux du port, et celui de la mine dans la galerie obscure, pour le filon d'argent caché.

Réglages génériques :
- `WildSpotDef.stock` : la réserve d'un lieu à découvrir (Studio › Carte › Terres sauvages) ;
- `destination.stock` : la réserve du but d'une expédition ;
- `WildDef.pillage` : les pillards, avec leur période et leur pourcentage (Studio › Terres sauvages).

Les réserves sont gardées dans l'état du monde (`map.stocks`). La réinitialisation du jeu les efface.

**À valider** :
- la fréquence des pillards ;
- la moitié emportée à chaque arrivée ;
- les quantités : une réserve ne se remplit jamais d'elle-même.

## 14. La gazette compte le nouveau monde (6 décembre au soir)

La gazette du 6 décembre disait « journée calme » alors que Nartox et Attila avaient joué le matin. Trois causes, toutes corrigées :

1. **La réinitialisation effaçait le carnet du jour.** Elle le garde maintenant, et son annonce devient une nouvelle du jour.
2. **Les gestes du nouveau monde n'étaient pas comptés.** Les nouveaux « habitants à l'honneur » :
   - 🧺 Récolteur : les récoltes dans les lieux ;
   - 🧭 Explorateur : les expéditions lancées ;
   - 🏁 Découvreur : les buts atteints et les lieux découverts ;
   - 🗺️ Arpenteur : les cases parcourues pour la première fois ;
   - 🔎 Fouilleur : les fouilles.
3. **Chaque case explorée comptait double** (repère général et repère du terrain), et elle comptait comme une « expédition ».

De plus, les annonces publiques de toutes les actions, y compris celles du Studio, entrent dans les nouvelles du jour. Ce qui a été effacé le 6 au matin ne peut pas être retrouvé.

## 15. Expéditions dans le Studio ; salons texte visibles (6 décembre au soir)

- **Studio › Carte › 🧭 Expéditions** : chaque expédition se règle sans code :
  - nom, description et but annoncé ;
  - salon d'expédition et case de départ ;
  - conditions de départ : niveau, équipement, vivres, objets à avoir sur soi, coûts ;
  - le but : son nom, sa case (avec la distance depuis le départ), le récit à l'arrivée, ce que reçoit chacun la première fois, la réserve commune et le butin ;
  - les rencontres : leur chance, une condition éventuelle et ce qui arrive sinon.
- **Salons texte des bâtiments** : ils sont visibles en même temps que leur salon vocal, en lecture seule. Il n'est plus nécessaire d'être dans le salon vocal pour voir le salon texte. On n'entre toujours dans le bâtiment qu'en étant dans le salon vocal. Pour les lieux visibles de près, le salon texte apparaît et disparaît avec le salon vocal. Les salons existants se remettent en ordre avec Discord & voix › « Créer les salons ».
- **La Place n'est plus visible de partout** : comme tout autre lieu, on ne la voit que d'un lieu voisin (le village et ses portes). Depuis une forêt de l'Ouest, on ne voit que la Porte Ouest, ses voisins et les bâtiments construits là. En prêtant serment, le nouvel habitant voit tout de suite la Place et les salons du village. Sans serment, la Place reste ouverte à tous, puisqu'elle est alors la porte d'entrée du jeu.
- **Les expéditions n'agrandissent pas la carte** (Louis) : la carte du Studio et celle du téléphone restent celles du Royaume (21 × 21 cases). Les terres parcourues en expédition restent gardées par le jeu, pour que chacun les retrouve, ainsi que leurs lieux et leurs réserves, mais elles ne s'affichent pas sur la carte. Un réglage générique, « Montrer les terres parcourues sur la carte » (`WildDef.showOnMap`, Studio › Terres sauvages), désactivé par défaut, permettrait de les montrer.

## 16. Stocks dans le Studio ; sacs et vêtements (nuit du 6 au 7 décembre)

**Gérer les stocks** :
- **Le stock de départ** d'une réserve se règle dans Studio › Bâtiments › le bâtiment › module « Réserve » : stock de départ, objectifs, stock maximum. Il ne s'applique qu'à une réserve qui n'existe pas encore dans la partie, par exemple à la construction du bâtiment ou après une réinitialisation.
- **Le stock en cours de partie** se règle dans Studio › En direct › le bâtiment › la réserve : ± sur chaque objet, « ＋ Ajouter un objet ». Il y a maintenant aussi un bouton **↺ Compléter jusqu'au stock de départ**, qui ajoute ce qui manque. C'est ce qu'il faut faire pour la réserve de la Place : elle existait déjà quand les plans y ont été ajoutés.
- **Le colporteur** est un module de la Place : il vend ce qu'il y a dans la réserve de la Place. Ses prix se règlent dans Studio › Bâtiments › Place du village › module « Colporteur » ; son stock, comme celui de toute réserve.

**L'arbre des sacs et des vêtements** :
- **Matières** :
  - lin et laine à la ferme (« Récolter le lin », « Tondre les moutons ») ;
  - peaux à la maison forestière (« Poser des collets »), et en expédition (chèvres, biche, loups).
- **Tannerie** (nouveau bâtiment du village, près de la Porte Sud ; plan chez le colporteur, 180 écus) : tanner les peaux (avec des herbes), découper des lanières, coudre gants, bottes et sac de cuir (+30), faire du cuir épais (tannerie niveau 2).
- **Atelier du tailleur** (nouveau bâtiment du village ; plan chez le colporteur, 220 écus) :
  - filer le lin, tisser la toile, fouler le drap de laine ;
  - les sacs : besace de toile (+15), sac à dos du voyageur (+50 ; atelier niveau 2, tailleur niveau 4), grand sac à dos d'expédition (+80 ; atelier niveau 3, tailleur niveau 8) ;
  - les vêtements : cape de voyage, tunique matelassée.
- **Les vêtements servent en expédition** : la cape protège du blizzard (vers les Crocs), les bottes protègent des sangsues (marais salants). Chaque vêtement donne aussi +1 en défense. Comme pour les charrettes, seul le meilleur sac compte.
- Deux nouveaux métiers, **tanneur** et **tailleur** ; deux quêtes du Royaume, « La tannerie » et « L'atelier du tailleur » ; quatre quêtes personnelles : tanner des peaux, coudre une besace, deux vêtements, un sac à dos du voyageur.

Un test vérifie que chaque matière de l'arbre a une source dans le jeu.
- **Récoltes sans délai** (7 décembre) : il n'y a plus de délai entre deux récoltes (forêts, carrières, plaines, bords d'eau, lieux lointains). On récolte pendant la durée de la récolte, puis on peut recommencer tout de suite. La fouille d'une case en expédition garde son délai. Chaque récolte coûte toujours de l'endurance. Le délai se règle par point de collecte (Studio › Carte › Points de collecte › récolte, « délai »).

## 17. 52 expéditions et 586 quêtes (7 décembre)

Louis a demandé « une petite cinquantaine d'expéditions et au moins 500 quêtes, pour faire vivre le jeu même sans lore ».

**Expéditions** : 52 au total, 13 par porte. Ce sont les 8 premières plus 44 nouvelles.
- **Thèmes par porte** :
  - Nord, montagnes : cairn, source chaude, tour de guet, lac gelé, monastère, mine effondrée, sommet du Géant…
  - Sud, mer : phare éteint, village déserté, crique des contrebandiers, grotte marine, épave du galion, lagune…
  - Est, collines : relais, vignes, champ de bataille, tour du mage, arènes, mine d'or, cité oubliée…
  - Ouest, forêts : clairière des fées, cercle de pierres, if sacré, hutte de la sorcière, pont des trolls, cœur de la forêt…
- **Emplacement des buts** : ils sont posés sur des cases atteignables à pied. L'outil `scripts/content/royaume-sites.ts` les calcule et les écrit dans `royaume-sites.json`. La marche va de 4 à 42 pas.
- **Ce qui suit la distance** : le niveau demandé (1 à 4), les vivres (2 à 6), l'endurance, l'XP et les écus à l'arrivée.
- **Ce qui suit le thème** :
  - l'équipement demandé (arme, cape, bottes) et les objets à emporter (torche, corde) ;
  - la réserve commune du but : les plans rares sont dans les expéditions lointaines.
- **Rencontres** : elles viennent d'un répertoire commun de 27 (`royaume-expeditions.mjs`), avec les mêmes identifiants partout. Certaines dépendent de l'équipement :
  - avec une arme : loups, pillards, sanglier, ours, brigands ;
  - avec une cape : blizzard, nuit glaciale ;
  - avec des bottes : sangsues, serpent.
- **Choisir une expédition** : le salon d'expédition propose maintenant un menu « N expéditions : choisir… », jusqu'à 25 par salon. L'expédition choisie s'affiche dessous, avec ses conditions et le bouton Partir.
- **Gués** (générique, `WildDef.ford` / `fordChance`, Studio › Terres sauvages) : une rivière des terres sauvages peut avoir des gués, un par bloc de 7 × 7 cases selon la probabilité réglée. Le Royaume en met 45 %, car l'Ouest était fermé par une rivière à 9 cases de la porte.

**Quêtes** : 586 au total, 64 écrites à la main et 522 générées (`scripts/content/royaume-quests.mjs`) à partir de ce que le monde contient :
- récolter dans chaque lieu de récolte, en trois paliers ;
- les travaux de chaque bâtiment, en trois paliers. Ces quêtes ne sont proposées que si le bâtiment est construit, avec le même métier ou la même recette que le travail. Les travaux qui dépendent du niveau d'un bâtiment ou du scénario de la bêta n'ont pas de quête.
- chaque expédition : proposée à partir du niveau qu'elle demande ;
- l'ensemble des expéditions d'une porte, et toutes les expéditions ;
- les rencontres : les rencontres « gagnées » demandent le bon équipement ;
- les fouilles par terrain, les terres inconnues, la découverte de chaque lieu lointain ;
- la vie du village : commandes, annonces, échoppe, échanges, chantiers, améliorations, taverne, dés, repas, lectures ;
- le tour de chaque région et les « journées » (trois lieux d'une même région).

Les récompenses sont celles de leur difficulté (Studio › Quêtes). Un test vérifie qu'il y a au moins 48 expéditions et 500 quêtes, et que chaque quête vise quelque chose qui existe.

**Mise en ligne** : Studio › « Reprendre le modèle », puis « Publier ».

## 18. La gazette paraît à 19 h 30 (8 décembre)

À la demande de Louis, la gazette du Royaume paraît maintenant chaque soir à **19 h 30** (heure de Paris), au lieu de 20 h. Le texte de fin de la gazette donne la nouvelle heure.

Nouveau réglage générique : la gazette a maintenant une **minute de publication** (`GazetteDef.minute`), en plus de l'heure. Les deux se règlent dans Studio › Catalogue › Règles du monde › Gazette, et Discord & voix affiche « vers 19 h 30 ».

**Mise en ligne** : Studio › « Reprendre le modèle », puis « Publier ».
