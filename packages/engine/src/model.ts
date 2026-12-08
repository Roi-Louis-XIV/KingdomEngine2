/**
 * KingdomEngine — modèle de contenu d'un monde.
 *
 * Tout ce qui est décrit ici est de la DONNÉE : un monde complet (bâtiments, objets,
 * métiers, écrans Discord…) est un simple document JSON édité par le Studio.
 * Le moteur ne contient aucun contenu propre à un univers.
 */

export type Id = string;

// ---------------------------------------------------------------------------
// Textes : un texte peut varier selon des conditions (phase du scénario, métier…)
// et contenir des variables {player.stat.energie}, {npc.name}…
// ---------------------------------------------------------------------------

export interface TextCase {
  /** Absent = cas par défaut. Le premier cas dont la condition est vraie l'emporte. */
  when?: Condition;
  text: string;
}
export type Text = string | { cases: TextCase[] };

// ---------------------------------------------------------------------------
// Conditions : toujours explicables (« pourquoi est-ce refusé ? »)
// ---------------------------------------------------------------------------

export type CompareOp = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte';

export type Condition =
  | { type: 'all'; conditions: Condition[] }
  | { type: 'any'; conditions: Condition[] }
  | { type: 'not'; condition: Condition }
  /** Statistique du joueur (énergie, bourse…). */
  | { type: 'stat'; stat: Id; op: CompareOp; value: number }
  /** Le joueur exerce ce métier (ou n'importe lequel si job est omis). */
  | { type: 'hasJob'; job?: Id }
  | { type: 'jobLevel'; job: Id; op: CompareOp; value: number }
  /** Variable du monde (ex. phase du scénario). */
  | { type: 'variable'; variable: Id; op: CompareOp; value: string | number }
  /** Quantité d'un objet chez le joueur ou dans un inventaire de bâtiment. */
  | { type: 'item'; item: Id; op: CompareOp; value: number; inventory?: Id }
  | { type: 'modifierActive'; modifier?: Id }
  /** Le joueur possède cet outil, en état de servir (durabilité ≥ minDurability, 1 par défaut). */
  | { type: 'tool'; item: Id; minDurability?: number }
  /** Possède un objet d'équipement de cet emplacement (« arme », « armure »…). */
  | { type: 'equipment'; slot: string }
  /** Compare deux variables du monde (ex. votes pour / votes contre). */
  | { type: 'compare'; left: Id; op: CompareOp; right: Id }
  /** Avancement d'un objectif commun, en pourcentage (100 = atteint). */
  | { type: 'objective'; building: Id; objective: Id; op: CompareOp; value: number }
  /** État d'une quête pour le joueur. */
  | { type: 'quest'; quest: Id; status: 'done' | 'active' | 'none' }
  /** Bâtiment d'un plan de la carte déjà construit (pour tout le monde). */
  | { type: 'built'; building: Id }
  /** Niveau d'amélioration d'un bâtiment (1 au départ). */
  | { type: 'buildingLevel'; building: Id; op: CompareOp; value: number }
  /** Recette ou plan connu (du joueur, ou du Royaume pour un savoir partagé). */
  | { type: 'knows'; knowledge: Id }
  /** Quête du Royaume accomplie (pour tout le monde). */
  | { type: 'royalQuest'; quest: Id }
  /** Le joueur est le Roi (désigné dans le Studio). */
  | { type: 'king' }
  /** Le joueur est propriétaire de ce bâtiment (ou d'un bâtiment quelconque si building est omis). */
  | { type: 'lord'; building?: Id };

// ---------------------------------------------------------------------------
// Actions : exécutées dans une transaction atomique (tout ou rien)
// ---------------------------------------------------------------------------

export type Action =
  | { type: 'stat.add'; stat: Id; amount: number }
  | { type: 'stat.set'; stat: Id; value: number }
  | { type: 'item.give'; item: Id; qty: number; inventory?: Id }
  | { type: 'item.take'; item: Id; qty: number; inventory?: Id }
  /** Apprendre une recette ou un plan (refusé s'il est déjà connu). */
  | { type: 'knowledge.learn'; knowledge: Id }
  | { type: 'job.join'; job: Id }
  | { type: 'job.leave'; job?: Id }
  | { type: 'job.xp'; job: Id; amount: number }
  | { type: 'job.setLevel'; job: Id; level: number }
  | { type: 'modifier.apply'; modifier: Id; durationSec: number }
  | { type: 'variable.set'; variable: Id; value: string | number }
  /** Joue un son de la médiathèque dans le vocal du bâtiment (celui de l'action, ou `building`). */
  /** Son joué dans un bâtiment ; avec `character`, c'est une réplique de ce personnage, dite là où il se trouve. */
  /**
   * `repeat` : réplique d'un moment du scénario, répétée pour que les joueurs l'entendent. Elle est dite dès que
   * quelqu'un est avec le personnage (ou dans le lieu), puis toutes les `everySec` secondes, pendant `forSec` secondes.
   */
  | { type: 'audio.play'; sound: Id; building?: Id; character?: Id; repeat?: { forSec: number; everySec: number } }
  /** Ajoute (ou retire) une valeur numérique à une variable du monde. */
  | { type: 'variable.add'; variable: Id; amount: number }
  /** Lance la musique d'un lieu (BuildingAudio.music) pour une durée tirée entre minSec et maxSec. */
  | { type: 'music.play'; building?: Id; minSec: number; maxSec: number }
  /** Si / sinon : actions selon une condition (branches du scénario). */
  | { type: 'if'; when: Condition; then: Action[]; else?: Action[] }
  /** Applique des actions à chaque joueur connu (récompense collective). */
  | { type: 'players.each'; actions: Action[] }
  /** Fait avancer les quêtes du joueur qui comptent ce repère. */
  | { type: 'quest.tag'; tag: string; amount?: number }
  /** Annonce publique dans le salon d'annonces. */
  | { type: 'announce'; text: Text }
  /** Contribue directement à un objectif commun (sans objet à livrer). */
  | { type: 'objective.add'; building: Id; objective: Id; item: Id; qty: number }
  /** Use un outil du joueur. Échoue si l'outil est absent ou cassé. */
  | { type: 'tool.wear'; item: Id; amount: number }
  /** Répare un outil (entièrement si amount est omis). */
  | { type: 'tool.repair'; item: Id; amount?: number }
  /** Impose une météo (pendant `minutes`, sinon pour sa durée habituelle). */
  | { type: 'weather.set'; value: string; minutes?: number };

/** Une règle : conditions → actions → résultat (écran suivant, message). */
export interface Rule {
  when?: Condition;
  actions?: Action[];
  onSuccess?: Outcome;
  /** Résultat si la condition est fausse ou si une action échoue. */
  onFailure?: Outcome;
}
export interface Outcome {
  goto?: Id;
  notice?: Text;
}

// ---------------------------------------------------------------------------
// Définitions globales du monde
// ---------------------------------------------------------------------------

export interface StatDef {
  id: Id;
  name: string;
  emoji?: string;
  min: number;
  max?: number;
  initial: number;
  /** gauge = jauge affichée avec barre ; currency = monnaie. */
  kind?: 'gauge' | 'currency' | 'value';
  /** Unité affichée après une valeur (« écus »). */
  unit?: string;
  /** Évolution toute seule avec le temps (ex. l'ivresse redescend de 5 toutes les minutes), bornée par min et max. */
  drift?: {
    amount: number;
    everySec: number;
    /**
     * Repos : l'évolution ne reprend qu'après ce délai (secondes) sans que la statistique ait baissé
     * (ex. l'endurance remonte seulement quand on ne travaille pas).
     */
    restSec?: number;
  };
  /** Paliers : tant que la valeur atteint `from`, le palier le plus haut atteint s'applique à son travail. */
  levels?: StatLevel[];
  /** Une baisse s'arrête au minimum au lieu d'échouer (ex. boire de l'eau à 8 d'ivresse ramène à 0). */
  floorAtMin?: boolean;
}

/** Palier d'une statistique (ex. ivresse « Éméché » à partir de 50) et ses effets sur les activités de métier. */
export interface StatLevel {
  from: number;
  name: string;
  emoji?: string;
  /** Multiplie les objets récoltés (0.8 = −20 %, 1.1 = +10 %). */
  yield?: number;
  /** Chance (0 à 1) de tout rater : l'effort est dépensé, rien n'est récolté. */
  fumble?: number;
  /** Plus aucune activité de métier possible à ce palier. */
  blocksWork?: boolean;
  /** Phrase affichée au joueur (fiche, activités). */
  text?: string;
}

export interface ItemDef {
  id: Id;
  name: string;
  emoji?: string;
  category?: string;
  description?: string;
  /** Prix de référence (rachat, estimation). */
  baseValue?: number;
  /** Si présent : l'objet peut être consommé depuis l'inventaire du joueur. */
  consumable?: { effects: Action[] };
  /** Si présent : l'objet est un outil qui s'use (une durabilité par joueur et par outil). */
  tool?: { maxDurability: number };
  /** Équipement : emplacement, caractéristiques (pour un futur combat) et aide au travail. */
  equipment?: Equipment;
  /** Place prise dans le sac par unité (défaut 1 ; 0 = ne compte pas : clé, lettre…). */
  bulk?: number;
  /** Agrandit le sac de ce nombre d'objets tant qu'on en possède au moins un (sac de cuir, charrette…). */
  bagBonus?: number;
  /**
   * Emplacement du bonus de sac : parmi les objets du même emplacement, seul le meilleur compte (on ne cumule pas
   * deux charrettes). Sans emplacement, les bonus s'additionnent.
   */
  bagSlot?: string;
}

export interface Equipment {
  /** Emplacement : on compte le meilleur objet de chaque emplacement (arme, armure, tête…). */
  slot: string;
  attack?: number;
  defense?: number;
  /** Réduit d'autant le coût de cette statistique pour chaque activité (ex. endurance). */
  saving?: { stat: Id; amount: number };
}

export interface ModifierDef {
  id: Id;
  name: string;
  emoji?: string;
  /** Libellé court pour les filtres (« Mine », « XP métier »). */
  shortName?: string;
  /** Deux modificateurs du même groupe ne se cumulent pas : le nouveau remplace l'ancien. */
  exclusiveGroup?: string;
  /** Valeur exploitable par d'autres systèmes (ex. 0.15 pour +15 %). */
  value?: number;
}

export interface JobDef {
  id: Id;
  name: string;
  emoji?: string;
  /** XP pour passer du niveau 1 au niveau 2. */
  xpPerLevel: number;
  /**
   * Chaque niveau coûte `xpGrowth` fois plus d'XP que le précédent (1.2 = +20 % par niveau). Absent ou 1 : le même
   * nombre d'XP à chaque niveau.
   */
  xpGrowth?: number;
  maxLevel?: number;
}

export interface VariableDef {
  id: Id;
  name: string;
  options?: { value: string; label: string; emoji?: string }[];
  initial: string | number;
}

export interface WorldDef {
  format: 'kingdom-world@1';
  id: Id;
  name: string;
  description?: string;
  settings: {
    /** Nombre maximal de métiers exercés simultanément. */
    maxActiveJobs: number;
    /**
     * Sac des joueurs : nombre total d'objets transportés (chaque objet compte pour son encombrement, 1 par défaut).
     * Plein : achats, échanges et récompenses sont refusés ; les trouvailles (fouille, travaux, rencontres) sont
     * gardées tant qu'il y a de la place, le reste est perdu. Sans réglage : sac illimité.
     */
    bag?: { capacity: number };
    /**
     * Il faut avoir pris un métier (action « job.join ») pour faire ses travaux (activités liées à ce métier).
     * Sinon (défaut) : tout le monde peut faire tous les travaux et progresse dans le métier en travaillant.
     */
    jobsRequireJoin?: boolean;
    /** Cacher les travaux et recettes qui demandent un niveau de métier pas encore atteint (au lieu de les montrer verrouillés). */
    hideAboveLevel?: boolean;
    /**
     * Nombre maximum de travaux (activités qui durent) menés en même temps par un joueur (sans réglage : illimité).
     * 1 = on ne peut être qu'à un seul endroit. Les productions (qui cuisent seules) ne comptent pas.
     */
    maxActivities?: number;
    /**
     * Volume des voix des personnages (répliques, accueil), multiplié au volume du lieu : 1 = inchangé.
     * Réglé par le serveur, il vaut pour tous les bots vocaux (le volume réglé dans Discord est propre à chaque bot).
     */
    voiceVolume?: number;
    /** Volume des ambiances et musiques de tous les lieux, multiplié au volume de chaque lieu (défaut 1). */
    ambienceVolume?: number;
    /** Fuseau horaire des programmations (défaut : Europe/Paris). */
    timezone?: string;
    /**
     * Ambiance permanente : un Voice Worker reste dans chaque salon vocal de bâtiment (qui a une ambiance),
     * même vide. Il faut au moins autant de Voice Workers que de bâtiments avec ambiance.
     * Sinon (défaut) : un worker n'est présent que dans les salons où il y a des joueurs.
     */
    voiceAlways?: boolean;
  };
  /** Météo automatique (pilote une variable du monde). */
  weather?: WeatherDef;
  /** Événements programmés ou manuels. */
  events?: EventDef[];
  stats: StatDef[];
  items: ItemDef[];
  modifiers: ModifierDef[];
  jobs: JobDef[];
  variables: VariableDef[];
  /** Ce que reçoit un nouveau joueur. */
  newPlayer?: { items?: Record<Id, number> };
  /** Quêtes personnelles (panneau des quêtes). */
  quests?: QuestSystem;
  /** Arrivée dans le monde : serment à prêter avant d'accéder aux bâtiments. */
  onboarding?: Onboarding;
  /**
   * Fermeture du monde (fin de séance, maintenance…) : tant que la condition est vraie, chaque interface
   * de bâtiment n'affiche que ce texte et plus aucune action n'est possible.
   * Dans les textes, {salon.aide} devient un lien vers le salon d'aide choisi dans Discord & voix.
   */
  closure?: { when: Condition; text: Text };
  /**
   * Personnages (PNJ) présents en voix : chacun a son Voice Worker, à son nom, dans le salon vocal du bâtiment
   * où il se trouve (si des joueurs y sont). Sans cette liste, chaque bâtiment a pour personnage son `npc`.
   */
  characters?: CharacterDef[];
  /** Bestiaire : créatures que les modules de combat peuvent faire apparaître. */
  creatures?: CreatureDef[];
  /** Carte à explorer (brouillard propre à chaque joueur, Livre du village, bâtiments à construire). Voir map.ts. */
  map?: MapDef;
  /**
   * Recettes et plans à découvrir : appris en lisant un parchemin (objet consommable dont l'effet est
   * « knowledge.learn ») trouvé en fouillant, dans des ruines, en récompense… La condition « knows » réserve
   * travaux, recettes de production, articles et chantiers à ceux qui les connaissent.
   */
  knowledge?: KnowledgeDef[];
  /** Gazette du Royaume publiée chaque jour sur Discord. */
  gazette?: GazetteDef;
  /** Économie de la Couronne : frappe de la monnaie, Trésor public, impôt sur la fortune. */
  economy?: EconomyDef;
  buildings: BuildingDef[];
}

// ---------------------------------------------------------------------------
// Carte d'exploration
// ---------------------------------------------------------------------------

/** Coordonnées d'une case (x : colonne depuis 0 = « A », y : ligne depuis 0 = « 1 »). */
export interface TileRef {
  x: number;
  y: number;
}

export interface MapDef {
  width: number;
  height: number;
  /** Graine de génération : même graine, même carte. */
  seed: number;
  /** Case de départ (la Place), connue de tous dès l'arrivée. */
  origin: TileRef;
  terrains: TerrainDef[];
  /** Cases placées à la main (le reste est tiré au hasard selon le poids des terrains). */
  tiles?: FixedTileDef[];
  passages?: PassageDef[];
  /** Bâtiments à construire sur la carte : un bâtiment cité ici n'existe qu'une fois construit. */
  plans?: PlanDef[];
  /** Secondes de trajet par case de distance depuis la case de départ (défaut 20). */
  travelSecPerTile?: number;
  /** Rayon de la fenêtre affichée (défaut 4 : 9×9 cases). */
  viewRadius?: number;
  /**
   * Lieux visibles seulement de près : le salon d'un lieu de la carte n'apparaît (et ne s'ouvre) qu'aux joueurs à
   * `nearRadius` cases ou moins (0 : sur sa case). Les lieux d'arrivée des régions restent visibles de toute leur
   * région. Absent : tous les lieux de la région sont visibles.
   */
  nearRadius?: number;
  /** À la marche : secondes par pas (défaut 0 : instantané). Avec des pas qui durent, la fouille dure aussi (investigate.durationSec). */
  stepSec?: number;
  /** Livre du village (indications écrites par les joueurs). */
  book?: { maxEntries?: number };
  /**
   * Zones fermées : chaque zone couvre des rectangles de cases. Une case hors de toute zone est une frontière
   * infranchissable (terrain `zoneBorder`). On ne change de zone que par un passage, et dans une zone on n'a accès
   * qu'aux bâtiments de cette zone. Sans zones : toute la carte est une seule zone.
   */
  zones?: ZoneDef[];
  /** Terrain des frontières entre zones (défaut : le premier terrain infranchissable). */
  zoneBorder?: Id;
  /** Chantiers : gains de celui qui livre, pour chaque matériau livré (écus, XP…). */
  deliverRewards?: Action[];
  /** Chantiers : réserve commune d'un bâtiment dans laquelle on peut aussi puiser pour livrer. */
  reserve?: { building: Id; inventory: Id };
  /**
   * Façon de se déplacer :
   * - « boussole » (défaut) : explorer une case voisine prend du temps (trajet + exploration), fouiller aussi ;
   * - « marche » : à la première personne (avancer, gauche, droite, reculer), instantané ; fouiller est instantané
   *   (avec son délai par case) ; on change de région en passant sa lisière (« Entrer dans la forêt »), et le joueur
   *   est déplacé dans le salon vocal de la région.
   */
  movement?: 'boussole' | 'marche';
  /**
   * Points de collecte placés à la main : une particularité naturelle exploitable (forêt de chênes, gisement de
   * fer…), avec sa récolte, ses bâtiments constructibles et le rendement qu'elle donne aux bâtiments qui s'y élèvent.
   */
  spots?: SpotDef[];
  /**
   * Terres sauvages : au-delà du bord de la carte, le monde se génère au fil des expéditions (relief, humidité,
   * rivières, littoral cohérents), puis reste tel quel pour tous. Absent : la carte s'arrête à son bord.
   */
  wild?: WildDef;
  /** Le village (une région de la carte) : on y circule par menus, de bâtiment en bâtiment. */
  village?: Id;
  /** Sorties du village : chacune est un bâtiment (améliorable : porte en bois, en pierre…) qui mène à une région. */
  exits?: ExitDef[];
  /**
   * Façon de circuler au quotidien. « salons » : tout se fait par salon vocal — le joueur est là où il est en vocal ;
   * de chaque lieu, il voit les salons des lieux liés (`BuildingDef.links`) et peut les rejoindre ; les lieux cachés
   * (`BuildingDef.hidden`) ne s'atteignent qu'en voyageant (`BuildingDef.travel`). Sinon, menus (widget nav).
   */
  navigation?: 'salons';
  /** Explorations proposées dans un salon d'expédition (conditions : niveau, équipement, vivres…). */
  expeditions?: ExplorationDef[];
}

/** Une exploration qu'on peut lancer depuis un salon d'expédition (`from`). */
export interface ExplorationDef {
  id: Id;
  name: string;
  emoji?: string;
  description?: string;
  /** Salon d'expédition où elle se prépare. */
  from: Id;
  /** Où commence la marche (au-delà du bord : les terres sauvages ; la case franchissable la plus proche si besoin). */
  start: TileRef;
  /** Niveau du joueur au moins (rang dans les niveaux des quêtes, 1 = le premier). */
  minLevel?: number;
  /** Équipement à posséder : un objet de chacun de ces emplacements (« arme », « armure »…). */
  equipment?: string[];
  /** Vivres consommés au départ : `qty` objets pris parmi `items` (dans l'ordre). */
  provisions?: { items: Id[]; qty: number };
  /** Objets à posséder (non consommés : une corde, une torche…). */
  items?: Record<Id, number>;
  /** Coûts au départ (endurance…). */
  costs?: Action[];
  /** Autre condition, et son explication. */
  when?: Condition;
  whenText?: string;
  /** Ce que l'on cherche (affiché au départ et pendant la marche). */
  objective?: string;
  /**
   * Le but : un lieu à atteindre (la case franchissable la plus proche). Pendant la marche, une indication dit dans
   * quelle direction il se trouve et s'il est loin. À l'arrivée : récit, gains et butin (une fois par joueur).
   */
  destination?: {
    x: number;
    y: number;
    name: string;
    emoji?: string;
    text?: Text;
    /** Pour chaque joueur, la première fois qu'il l'atteint (XP…). */
    actions?: Action[];
    /** Butin tiré pour chaque joueur, la première fois. */
    loot?: LootDef[];
    /**
     * Réserve commune et limitée, tirée la première fois que quelqu'un atteint le lieu. Chaque arrivée en emporte la
     * moitié de ce qui reste (et les pillards, avec le temps : WildDef.pillage). On peut revenir prendre ce qui reste.
     */
    stock?: LootDef[];
  };
  /** Rencontres en chemin : chacune au plus une fois par expédition, tirée à chaque pas sur une case nouvelle. */
  encounters?: ExpeditionEncounterDef[];
}

/** Rencontre d'expédition ; si la condition manque (pas d'arme face aux loups…), l'issue « sinon ». */
export interface ExpeditionEncounterDef {
  id: Id;
  name: string;
  emoji?: string;
  /** Chance en % à chaque pas sur une case nouvelle. */
  chance: number;
  when?: Condition;
  text: Text;
  actions: Action[];
  otherwise?: { text: Text; actions: Action[] };
}

export interface ExitDef {
  id: Id;
  /** Bâtiment de la sortie (son salon, ses niveaux : de simple chemin à porte monumentale). */
  building: Id;
  /** Région où elle mène. */
  to: Id;
  /** Libellé du bouton (« Prendre la route du nord »). */
  label?: string;
  /** Case d'arrivée dans la région (défaut : son point d'arrivée). */
  arrive?: TileRef;
}

export interface WildDef {
  /** Jusqu'où le monde peut s'étendre au-delà du bord de la carte, en cases (défaut 200). */
  radius?: number;
  /** Taille des grands ensembles (forêts, massifs), en cases (défaut 7). */
  scale?: number;
  /** Mer : en dessous de ce relief (0–1, défaut 0.28), le terrain `sea` ; juste au-dessus, le littoral `coast`. */
  seaLevel?: number;
  sea?: Id;
  coast?: Id;
  /** Rivières : terrain `river`, sur une largeur 0–0.1 (défaut 0.03). */
  river?: Id;
  riverWidth?: number;
  /**
   * Gués : sur certains tronçons de rivière (par carrés de 7 × 7 cases), le terrain `ford` (franchissable) remplace
   * la rivière. `fordChance` : part des tronçons (0–100, défaut 0 : pas de gué).
   */
  ford?: Id;
  fordChance?: number;
  /** Terrains selon le relief et l'humidité (0–1) : le premier qui convient. */
  biomes: { terrain: Id; elevation?: [number, number]; moisture?: [number, number] }[];
  /** Points de collecte que l'on peut découvrir dans les terres générées. */
  spots?: WildSpotDef[];
  /** Chance (%) qu'une case générée cache un point de collecte (défaut 10). */
  spotChance?: number;
  /**
   * Pillards qui rôdent : toutes les `everyHours` heures, ils emportent `percent` % de ce qui reste dans les réserves
   * des lieux lointains (points découverts, buts d'expédition).
   */
  pillage?: { everyHours: number; percent: number };
  /**
   * Montrer les terres parcourues sur la carte du Studio et du téléphone (la carte s'étend). Par défaut non : les
   * expéditions n'agrandissent pas la carte du monde (Louis, 6 décembre 2026).
   */
  showOnMap?: boolean;
}

/** Point de collecte à découvrir dans les terres sauvages (le rendement est tiré dans `yieldRange`). */
export interface WildSpotDef extends Omit<SpotDef, 'x' | 'y' | 'hidden'> {
  terrains: Id[];
  /**
   * Réserve commune et limitée, tirée à la découverte : la récolte y puise pour ces objets (les autres restent sans
   * limite), et les pillards en emportent avec le temps (WildDef.pillage). Ce qui est pris n'y est plus pour personne.
   */
  stock?: LootDef[];
  weight?: number;
  yieldRange?: [number, number];
}

/** Récolte à la main sur un point de collecte (sans bâtiment) : une attente, puis le butin. */
export interface GatherDef {
  /** Libellé du bouton (« Ramasser du bois mort »). */
  label?: string;
  emoji?: string;
  /** Durée de la récolte (on attend sur place). */
  durationSec: number;
  /** Délai avant de pouvoir recommencer ici (par joueur). */
  cooldownSec: number;
  costs?: Action[];
  /** Butin : chaque ligne est tirée séparément (multiplié par le rendement du point). */
  loot: LootDef[];
  /** Gains fixes (XP…). */
  actions?: Action[];
  /** Condition (outil, métier, niveau…), avec le message si elle manque. */
  when?: Condition;
  lockedText?: string;
}

/**
 * Secret d'un lieu (galerie obscure, grotte derrière la cascade…) : une investigation approfondie, à condition
 * (torche et briquet, recette connue, métier…), qui peut révéler un autre point de collecte ou un passage.
 */
export interface SecretDef {
  id: Id;
  name: string;
  emoji?: string;
  /** Ce que l'on voit avant d'y aller (« Une galerie s'enfonce dans le noir. »). */
  description?: string;
  /** Condition pour s'y aventurer, et le message si elle manque (« Il te faut une torche allumée. »). */
  requires?: Condition;
  requiresText?: string;
  durationSec: number;
  /** Coûts au départ (la torche se consume…). */
  costs?: Action[];
  actions?: Action[];
  loot?: LootDef[];
  /** Récit au retour. */
  text?: Text;
  /** Ce que le secret révèle, pour tout le monde : un point de collecte caché, et/ou un passage caché (pour soi). */
  reveals?: { spot?: Id; passage?: Id };
  /** Une seule fois par joueur. */
  once?: boolean;
}

export interface SpotDef {
  id: Id;
  name: string;
  emoji?: string;
  description?: string;
  /** Case du point de collecte. */
  x: number;
  y: number;
  /** Sorte de point (« foret-chene », « gisement-fer ») : deux points de la même sorte peuvent différer. */
  kind?: string;
  /** Rareté affichée (« commun », « rare »…). */
  rarity?: string;
  /** Récolte à la main. */
  gather?: GatherDef;
  /** Modèles de bâtiments que l'on peut bâtir ici (camp de bûcherons, mine…). */
  plans?: Id[];
  /** Rendement des travaux des bâtiments bâtis ici (1.2 = +20 %) et de la récolte à la main. */
  yield?: number;
  /** Ce que donne ce point : remplace les objets des travaux et récoltes (bûche → bûche de chêne). */
  produce?: Record<Id, Id>;
  /** Caché : se découvre en fouillant sa case (chance, condition) ou par un secret ; ensuite visible de tous. */
  hidden?: boolean;
  chance?: number;
  when?: Condition;
  /** Secrets à explorer ici. */
  secrets?: SecretDef[];
  /** Qualité des ressources (réservé pour plus tard). */
  quality?: number;
}

export interface ZoneDef {
  id: Id;
  name: string;
  emoji?: string;
  description?: string;
  /** Rectangles de cases (x, y : coin haut-gauche ; w, h : largeur et hauteur). */
  areas: { x: number; y: number; w: number; h: number }[];
  /** Poids des terrains dans cette zone (remplace les poids généraux) : une forêt profonde, des monts… */
  terrains?: Record<Id, number>;
  /** Point de repère de la zone (son point d'arrivée) : les lieux s'y situent en mots (« 2 au nord du Camp de l'orée »). */
  home?: TileRef;
  /** Salon de la région : le bâtiment dont le salon vocal accueille ceux qui entrent dans la zone (déplacement « marche »). */
  building?: Id;
  /** Bouton pour y entrer depuis une région voisine (« Entrer dans la forêt »). */
  enterLabel?: string;
  /** Bouton pour en sortir vers une région voisine (« Sortir de la forêt ») ; sinon le bouton d'entrée de la voisine. */
  exitLabel?: string;
  /** Terres sauvages au-delà de cette région : relief et humidité ajoutés (−1 à 1 ; le nord plus montagneux…). */
  wild?: { elevation?: number; moisture?: number };
}

export interface TerrainDef {
  id: Id;
  name: string;
  emoji: string;
  description?: string;
  /** Poids dans la génération au hasard (0 = seulement placé à la main). */
  weight: number;
  /** Infranchissable (montagne, rivière…) : on la voit, mais on ne l'explore pas et on ne va pas au-delà, sauf par un passage. */
  blocked?: boolean;
  /** Emplacement constructible. */
  buildable?: boolean;
  /** Durée d'exploration de la case, hors trajet (défaut 60 s). */
  exploreSec?: number;
  /**
   * À la marche : pas qu'il faut pour traverser une case de ce terrain (défaut 1 ; une forêt est grande : 4),
   * et secondes de marche par pas (défaut map.stepSec).
   */
  steps?: number;
  stepSec?: number;
  /** Coûts de l'exploration (endurance…). */
  exploreCosts?: Action[];
  /** Gains de l'exploration (XP…). */
  exploreActions?: Action[];
  /** Investiguer la case (une fois explorée). */
  investigate?: {
    durationSec: number;
    /** Délai avant de pouvoir réinvestiguer la même case (par joueur). */
    cooldownSec: number;
    costs?: Action[];
    actions?: Action[];
    loot?: LootDef[];
  };
  /** Rencontres et trésors, tirés à l'exploration ou à l'investigation. */
  encounters?: EncounterDef[];
}

/** Butin d'une investigation : chaque ligne est tirée séparément. */
export interface LootDef {
  item: Id;
  /** Chance en % (0–100). */
  chance: number;
  min: number;
  max: number;
}

export interface EncounterDef {
  id: Id;
  name: string;
  emoji?: string;
  on: 'explore' | 'investigate';
  /** Chance en % (0–100). */
  chance: number;
  /** Une seule fois par joueur et par case (trésor). */
  once?: boolean;
  when?: Condition;
  text: Text;
  actions: Action[];
}

export interface FixedTileDef extends TileRef {
  terrain: Id;
  /** Nom propre de la case (« Le Gué aux Saules »). */
  name?: string;
  description?: string;
  /** Bâtiment déjà présent sur la case (la Place à l'origine). */
  building?: Id;
}

export interface PassageDef {
  id: Id;
  name: string;
  emoji?: string;
  from: TileRef;
  to: TileRef;
  /** Caché : se découvre en investiguant la case de départ (chance, condition). Sinon visible dès que la case de départ est explorée. */
  hidden?: boolean;
  /** Chance de découverte en % à chaque investigation (défaut 25). */
  chance?: number;
  /** Condition pour le découvrir (passage caché). */
  when?: Condition;
  /** Dans les deux sens : on peut aussi l'emprunter depuis la case d'arrivée. */
  twoWay?: boolean;
  /** Condition pour l'emprunter (une corde, une clé, un niveau…), avec le message si elle manque. */
  requires?: Condition;
  requiresText?: string;
  /** Durée du trajet en secondes (défaut : distance × trajet par case). */
  travelSec?: number;
  /** Texte de la découverte. */
  text?: Text;
}

export interface PlanDef {
  /** Bâtiment du monde construit par ce plan. */
  building: Id;
  /** Terrains où il peut s'élever (constructibles). */
  terrains: Id[];
  /** Régions (map.zones) où il peut s'élever ; toutes si absent. Un plan par région = un bâtiment par région. */
  zones?: Id[];
  /** Matériaux à livrer sur le chantier (tous les joueurs peuvent livrer). */
  costs: Record<Id, number>;
  description?: string;
  /** Actions pour celui qui pose la dernière pierre. */
  onBuilt?: Action[];
  /** Condition pour ouvrir le chantier (plan découvert…). Livrer reste ouvert à tous. */
  when?: Condition;
  /** Seulement sur un point de collecte qui le permet (SpotDef.plans), quel que soit le terrain. */
  atSpots?: boolean;
  /** Emplacements réservés (lots du village prédéfini) : seulement sur ces cases, quel que soit le terrain. */
  at?: TileRef[];
  /**
   * Le plan à avoir dans son sac (un parchemin) : sans lui, le bâtiment n'apparaît pas parmi ceux qu'on peut bâtir ;
   * ouvrir le chantier l'utilise (un exemplaire retiré du sac).
   */
  item?: Id;
}

/** Créature combattue au tour par tour (loup, brigand…). */
export interface CreatureDef {
  id: Id;
  name: string;
  emoji?: string;
  description?: string;
  /** Points de vie. */
  hp: number;
  attack: number;
  defense: number;
  /** Chance d'esquiver une attaque (0 à 0.9). */
  dodge?: number;
  /** Récompenses de la victoire (XP, écus…). */
  rewards: Action[];
  /** Butin : chaque ligne est tirée indépendamment. */
  loot?: { item: Id; qty: number; chance: number }[];
  /** Phrases lancées par la créature quand elle attaque (au hasard). */
  taunts?: string[];
  /** Sons propres à la créature (sinon ceux du module de combat). */
  sounds?: { appear?: Id; attack?: Id; death?: Id };
}

/** Sons d'un module de combat, joués dans le salon vocal du bâtiment. Chacun est facultatif. */
export interface CombatSounds {
  /** Une créature surgit. */
  appear?: Id;
  /** Coup porté, coup critique, coup esquivé. */
  hit?: Id;
  crit?: Id;
  miss?: Id;
  /** Mise en garde. */
  guard?: Id;
  /** Le joueur est touché par une créature. */
  hurt?: Id;
  /** Objet de soin ou soins payants. */
  heal?: Id;
  flee?: Id;
  victory?: Id;
  defeat?: Id;
  /** Duels : défi lancé, duel accepté, fin du duel. */
  challenge?: Id;
  duelStart?: Id;
  duelWin?: Id;
}

export interface CharacterDef {
  id: Id;
  name: string;
  title?: string;
  emoji?: string;
  /** Bâtiment où il se trouve d'habitude : il y joue l'ambiance. */
  home: Id;
  /**
   * Déplacements : la première condition vraie l'emmène dans ce bâtiment (ex. tous à l'église pour la messe).
   * Bâtiment vide = il s'en va (son Voice Worker finit sa phrase puis quitte le vocal).
   */
  moves?: { when: Condition; building: Id }[];
  /**
   * Répliques de vie : de temps en temps (en moyenne toutes les `every` secondes, défaut 90), quand des joueurs
   * sont avec lui et qu'il ne parle pas déjà, le personnage dit une de ces répliques au hasard (jamais deux fois de suite).
   */
  chatter?: { every?: number; lines: ChatterLine[] };
}

export interface ChatterLine {
  sound: Id;
  /** Texte de la réplique (script d'enregistrement ; non affiché en jeu). */
  text?: string;
  /** Seulement à ce moment-là (phase du scénario, météo…). */
  when?: Condition;
}

// ---------------------------------------------------------------------------
// Arrivée (serment)
// ---------------------------------------------------------------------------

export interface Onboarding {
  enabled: boolean;
  /** Nom du salon d'arrivée sur Discord. */
  channelName: string;
  title: string;
  /** Texte du serment (règles du monde). */
  text: Text;
  button: string;
  buttonEmoji?: string;
  /** Nom du rôle Discord donné à ceux qui ont prêté serment. */
  roleName: string;
  /** Message affiché au joueur après le serment. */
  confirmation: Text;
  /** Dotation donnée une seule fois (écus, objets…). */
  actions: Action[];
}

// ---------------------------------------------------------------------------
// Quêtes personnelles
// ---------------------------------------------------------------------------

export interface QuestLevel {
  name: string;
  emoji?: string;
  /** XP minimale pour atteindre ce niveau. */
  minXp: number;
  /** Chances relatives de proposer une quête ★, ★★, ★★★. */
  weights: [number, number, number];
}

export interface QuestSystem {
  /** Statistique servant d'XP (gagnée par les quêtes, fixe le niveau). */
  xpStat: Id;
  levels: QuestLevel[];
  /** Nombre de quêtes proposées sur le panneau. */
  offers: number;
  /** Délai entre deux nouveaux tirages demandés par le joueur. */
  rerollMinutes: number;
  /** Récompenses par difficulté, ajoutées à celles de la quête. */
  rewards?: Partial<Record<'1' | '2' | '3', Action[]>>;
  /**
   * Récompense à récupérer au panneau des quêtes : la quête réussie reste affichée « terminée » (fiche, panneau)
   * jusqu'à ce que le joueur vienne la chercher. Sinon (défaut) : récompense donnée dès la dernière étape.
   */
  claimAtBoard?: boolean;
  /**
   * Récompense à récupérer dans « Mon inventaire » (fiche du joueur), dans n'importe quel bâtiment : la quête réussie y
   * reste affichée avec ce qu'elle rapporte et un bouton « Récupérer ma récompense » ; on voit ensuite ce qu'on a gagné.
   * Le panneau des quêtes la rend aussi.
   */
  claimInInventory?: boolean;
  quests: QuestDef[];
  /**
   * Quêtes du Royaume : communes à tous, en parcours (chacune s'ouvre quand celles d'avant sont accomplies).
   * Accomplie dès que son but est atteint (un bâtiment construit…) ; chaque habitant vient chercher sa récompense
   * au panneau des quêtes. Elles ne prennent pas la place de la quête personnelle.
   */
  royal?: RoyalQuestDef[];
}

export interface RoyalQuestDef {
  id: Id;
  name: string;
  emoji?: string;
  /** Ce qu'il faut faire, et comment (« Ouvrez un chantier en forêt… »). */
  description?: Text;
  /** Quêtes du Royaume à accomplir d'abord. */
  after?: Id[];
  /** But : accomplie (pour tous) dès que cette condition est vraie, par exemple `{ type: 'built', building: 'camp' }`. */
  goal: Condition;
  /** Chantier dont on affiche l'avancement (bâtiment d'un plan). */
  site?: Id;
  /** Récompense de chaque habitant, à récupérer au panneau des quêtes. */
  rewards: Action[];
  /** Annonce publiée quand elle est accomplie. */
  success?: Text;
}

export type QuestStep =
  /** Visiter un bâtiment ; sans bâtiment : visiter `count` lieux différents. */
  | { id: Id; kind: 'visit'; label: string; building?: Id; count?: number }
  /** Livrer des objets (bouton « Livrer » dans l'inventaire, dans le bâtiment indiqué). */
  | { id: Id; kind: 'deliver'; label: string; item: Id; qty: number; building: Id }
  /** Compter des repères (activité récupérée, achat, dialogue, action quest.tag…). */
  | { id: Id; kind: 'count'; label: string; tags: string[]; target: number };

export interface QuestDef {
  id: Id;
  name: string;
  emoji?: string;
  /** Personnage qui confie la quête. */
  giver?: string;
  difficulty: 1 | 2 | 3;
  description?: Text;
  /** Fenêtre de disponibilité (phase du scénario…). */
  when?: Condition;
  /** Toujours proposée en premier tant qu'elle est disponible et non faite (tutoriel). */
  featured?: boolean;
  /** Une seule personne à la fois peut la mener. */
  unique?: boolean;
  /** Étapes à faire dans l'ordre. */
  ordered?: boolean;
  steps: QuestStep[];
  rewards: Action[];
  /** Texte affiché à la réussite. */
  success?: Text;
}

// ---------------------------------------------------------------------------
// Météo et événements
// ---------------------------------------------------------------------------

export interface WeatherState {
  /** Valeur de la variable (doit exister dans ses options). */
  value: string;
  /** Probabilité relative d'être tiré au prochain changement. */
  weight: number;
  minMinutes: number;
  maxMinutes: number;
  /** Annonce publiée quand ce temps s'installe. */
  announce?: Text;
}

export interface WeatherDef {
  /** Variable du monde pilotée (ex. « meteo »). */
  variable: Id;
  states: WeatherState[];
}

export type EventSchedule =
  | { type: 'manual' }
  /** Tous les jours (ou certains jours, 0 = dimanche) à l'heure locale HH:MM. */
  | { type: 'daily'; at: string; days?: number[] }
  | { type: 'interval'; everyMinutes: number }
  /** Une seule fois, à une date ISO (heure locale du monde si sans fuseau). */
  | { type: 'once'; at: string };

export interface EventStep {
  /** Minutes écoulées depuis le début de l'événement (hors pauses). */
  afterMinutes: number;
  name?: string;
  actions: Action[];
  announce?: Text;
}

export interface EventDef {
  id: Id;
  name: string;
  emoji?: string;
  description?: string;
  schedule: EventSchedule;
  /** Durée en minutes ; 0 = jusqu'à l'arrêt manuel. */
  durationMinutes: number;
  onStart: Action[];
  onEnd: Action[];
  steps: EventStep[];
  announce?: { start?: Text; end?: Text };
}

// ---------------------------------------------------------------------------
// Bâtiments = assemblage de modules génériques + écrans Discord
// ---------------------------------------------------------------------------

export interface BuildingDef {
  id: Id;
  name: string;
  emoji?: string;
  /** Couleur d'accent par défaut des encadrés (0xRRGGBB). */
  accentColor?: number;
  npc?: { name: string; emoji?: string; title?: string; avatarUrl?: string };
  /** Panneau d'entrée affiché dans le salon texte du bâtiment (avant d'entrer). */
  entrance?: { text?: string; button?: string; buttonEmoji?: string };
  /** Audio du salon vocal du bâtiment (joué par un Voice Worker). */
  audio?: BuildingAudio;
  modules: ModuleDef[];
  screens: ScreenDef[];
  homeScreen: Id;
  /**
   * Améliorations : niveaux 2, 3… (le bâtiment est au niveau 1 au départ). Chaque niveau se gagne par un chantier
   * collectif (tout le monde livre les matériaux) ; ses effets remplacent ceux du niveau précédent.
   */
  levels?: BuildingLevelDef[];
  /**
   * Modèle reproductible : le bâtiment n'existe jamais lui-même ; chaque chantier achevé d'après son plan crée une
   * instance indépendante (sa réserve, son niveau, son propriétaire, ses salons). Pour les bâtiments de collecte
   * (camp de bûcherons, mine, ferme…) que l'on bâtit sur plusieurs points de collecte.
   */
  repeatable?: boolean;
  /** (Rempli par le moteur) Instance d'un modèle reproductible : l'identifiant du modèle. */
  instanceOf?: Id;
  /** (Rempli par le moteur) Point de collecte où se trouve l'instance (clé de case). */
  spot?: string;
  /** Déplacements par salon vocal : salons visibles depuis ce lieu (et que l'on peut rejoindre). */
  links?: Id[];
  /** Caché : ne se voit que lorsqu'on y est (on y va en voyageant depuis un autre lieu). */
  hidden?: boolean;
  /** Voyages possibles depuis ce lieu vers un lieu caché (« Voyager vers les montagnes »). */
  travel?: { to: Id; label: string; emoji?: string; when?: Condition; text?: string }[];
  /** Lieu naturel (forêt, gisement…) : son salon existe dès le départ, et l'on peut bâtir sur sa case. */
  natural?: boolean;
}

export interface KnowledgeDef {
  id: Id;
  name: string;
  emoji?: string;
  /** Recette (fabriquer, cuisiner) ou plan (construire) : seulement pour l'affichage. */
  kind?: 'recette' | 'plan';
  description?: string;
  /** Appris pour tout le Royaume (un plan trouvé profite à tous) ; sinon chacun le sien. */
  shared?: boolean;
}

export interface BuildingLevelDef {
  /** Nom du niveau (« Atelier agrandi »). */
  name?: string;
  description?: string;
  /** Matériaux à livrer pour atteindre ce niveau. */
  costs: Record<Id, number>;
  /** Stock max par objet de chaque inventaire du bâtiment, à ce niveau (id de l'inventaire → maximum). */
  max?: Record<Id, number>;
  /** Durée des travaux et productions du bâtiment, à ce niveau (0.8 = 20 % plus rapide). */
  speed?: number;
  /** Objets obtenus par les travaux du bâtiment, à ce niveau (1.25 = +25 %). */
  yield?: number;
}

/** Choix d'un son, éventuellement selon des conditions (phase du scénario…). */
export type SoundChoice = Id | { cases: SoundCase[] };

export interface SoundCase {
  when?: Condition;
  /** Son en boucle ; vide = silence. */
  sound: Id;
  /**
   * Musique jouée par-dessus le fond sonore (ex. musiques de soirée sur l'ambiance calme de la taverne).
   * Plusieurs fichiers numérotés (« taverne-soiree-1 »…) : enchaînés au hasard. Absente : la musique du lieu
   * (`BuildingAudio.music`) ; vide : pas de musique dans ce moment.
   */
  music?: Id;
  /** Message répété par-dessus (ex. « rejoignez le salon d'aide »), toutes les `every` secondes (défaut 30). */
  message?: Id;
  every?: number;
}

export interface BuildingAudio {
  /** Fond sonore en boucle (tant que des joueurs sont présents, ou tout le temps avec settings.voiceAlways). */
  ambience?: SoundChoice;
  /**
   * Musique du lieu (autant de morceaux qu'on veut : « eglise-musique-1 », « -2 »… enchaînés au hasard).
   * Elle ne joue pas en permanence : seulement pendant les moments de musique (`musicMoments`, au hasard)
   * ou quand une action `music.play` la lance (ex. « Demander à Edgar de mettre de la musique »).
   * Par-dessus le fond sonore ; une ligne d'ambiance silencieuse ou avec `music: ''` la coupe.
   */
  music?: Id;
  /**
   * Moments de musique au hasard : une pause de gapMin à gapMax minutes, puis durationMin à durationMax minutes de musique.
   * `single` : à chaque moment, un seul morceau joué en entier (pas de durée), puis de nouveau une pause.
   */
  musicMoments?: { gapMin: number; gapMax: number; durationMin: number; durationMax: number; single?: boolean };
  /** Son joué à l'arrivée du Voice Worker. */
  welcome?: Id;
  /** Volume 0–1 (défaut 0.6). */
  volume?: number;
}

export type ModuleDef =
  | InventoryModule
  | ShopModule
  | BuybackModule
  | ProductionModule
  | DialogueModule
  | DiceModule
  | DiceDuelModule
  | TradeModule
  | ActivityModule
  | ObjectiveModule
  | CombatModule
  | StallsModule
  | ContractsModule
  | AdsModule
  | LordshipModule;

/**
 * Commandes de réapprovisionnement : quand un objet de la réserve du bâtiment passe sous sa cible,
 * le bâtiment publie une commande (« 20 bûches pour 3 écus pièce »). Un joueur l'accepte, livre depuis son sac
 * (payé à chaque livraison), et touche une prime en la terminant. Le Studio peut aussi poster des commandes à la main.
 */
export interface ContractsModule {
  type: 'contracts';
  id: Id;
  name: string;
  emoji?: string;
  /** Réserve du bâtiment à réapprovisionner (ses cibles déclenchent les commandes). */
  inventory: Id;
  currency: Id;
  /** Commandes automatiques sous la cible (défaut : oui). */
  auto?: boolean;
  /** Prix payé par objet livré (sinon : valeur de l'objet × priceFactor, au moins 1). */
  prices?: Record<Id, number>;
  /** Défaut 1,5. */
  priceFactor?: number;
  /** Quantité au plus par commande automatique (défaut 20). */
  batch?: number;
  /** Commandes ouvertes au plus en même temps (défaut 4). */
  maxOpen?: number;
  /** Prime versée à qui termine la commande, en % de son total (défaut 20). */
  bonusPercent?: number;
  /** Minutes pour livrer une fois la commande acceptée (défaut 120) ; ensuite elle redevient libre. */
  holdMinutes?: number;
  /** Heures avant qu'une commande que personne ne termine disparaisse (défaut 48). */
  expireHours?: number;
}

/**
 * Petites annonces entre joueurs : « je cherche 10 lingots » (l'argent est mis de côté à la publication)
 * ou « je vends 5 épées » (les objets sont mis de côté). Les autres y répondent même si l'auteur est absent ;
 * une annonce expire après `durationHours` et ce qui reste revient à son auteur.
 */
export interface AdsModule {
  type: 'ads';
  id: Id;
  name: string;
  emoji?: string;
  currency: Id;
  /** Annonces en cours au plus par joueur (défaut 3). */
  maxPerPlayer?: number;
  /** Durée d'une annonce en heures (défaut 72). */
  durationHours?: number;
  /** Catégories d'objets qu'on ne peut ni chercher ni vendre (titres…). */
  excludeCategories?: string[];
}

/**
 * Titre de propriété : un joueur achète le bâtiment à la Couronne. Toutes ses ventes lui reviennent (boutique,
 * taxe du marché des échoppes) ; il paie la paie des employés (productions), les commandes de réapprovisionnement,
 * les rachats aux joueurs et son fournisseur (PNJ), et l'impôt du Roi à chaque période.
 * Personne ne peut le lui racheter tant qu'il est actif et paie ses impôts. Inactif `forSaleDays` jours (ou impôt
 * impayé) : le bâtiment est à vendre, il en reste propriétaire jusqu'à ce qu'on l'achète (l'argent va à la
 * Couronne). Inactif `crownDays` jours (ou trop d'impayés) : il perd son titre, le bâtiment passe sous la tutelle
 * du Roi (toujours à vendre).
 */
export interface LordshipModule {
  type: 'lordship';
  id: Id;
  name: string;
  emoji?: string;
  currency: Id;
  /** Titre affiché (défaut « Seigneur de <bâtiment> »). */
  title?: string;
  /** Prix du titre (versé au Roi) et matériaux éventuels. */
  price: number;
  costs?: Record<Id, number>;
  /** Impôt dû au Roi à chaque période. */
  tax: number;
  /** Durée d'une période en heures (défaut 24). */
  periodHours?: number;
  /** Part des ventes de la boutique du lieu versée au propriétaire, en % (défaut 100). */
  sharePercent?: number;
  /** Impôts impayés tolérés avant de perdre le titre (défaut 1 ; dès le premier, le bâtiment est à vendre). */
  graceMissed?: number;
  /** Jours sans jouer avant que le bâtiment soit à vendre (défaut 7), puis avant la tutelle du Roi (défaut 14). */
  forSaleDays?: number;
  crownDays?: number;
  /** Fournisseur (PNJ) que le propriétaire engage : il livre chaque période la quantité choisie, payée au prix fort. */
  supplier?: SupplierDef;
  /** Seigneuries au plus par joueur, tous lieux confondus (défaut 1). */
  maxPerPlayer?: number;
  /** Titre réservé à… (niveau, quête…). */
  when?: Condition;
}

export interface SupplierDef {
  name: string;
  emoji?: string;
  /** Réserve livrée. */
  inventory: Id;
  /** Prix = valeur de l'objet × facteur (défaut 2), au moins 1. */
  priceFactor?: number;
  /** Objets proposés (défaut : ceux qui ont une cible dans la réserve). */
  items?: Id[];
  /** Quantité au plus par objet et par livraison (défaut 50). */
  maxPerDay?: number;
}

/**
 * Économie de la Couronne. Le Trésor (WorldState.treasury) est la caisse publique, distincte de toute bourse :
 * - la Couronne frappe la monnaie : chaque jour, `mintPerActive` par habitant actif (joué dans les dernières 24 h),
 *   plus les frappes décidées à la main dans le Studio ;
 * - `crownPays` : les bâtiments sans propriétaire encaissent leurs ventes dans le Trésor et paient leurs dépenses
 *   avec (commandes, rachats, paie) ; Trésor vide = dépense refusée (la paie : ce qu'il peut) ;
 * - siphons : impôt des propriétaires, impôt sur la fortune (`wealthTax`), entretien des bâtiments améliorés.
 */
export interface EconomyDef {
  /** Monnaie du Royaume. */
  currency: Id;
  /** Trésor au lancement (défaut 0). */
  startTreasury?: number;
  /** Frappe quotidienne par habitant actif (défaut 0 : pas de frappe automatique). */
  mintPerActive?: number;
  /** Le Trésor paie et encaisse pour les bâtiments sans propriétaire (défaut : non, l'argent est créé). */
  crownPays?: boolean;
  /** Impôt sur la fortune, chaque jour : `percent` % de ce qui dépasse `above` dans la bourse. */
  wealthTax?: { above: number; percent: number };
  /** Impôt des propriétaires majoré de ce % par niveau d'amélioration au-delà du premier (défaut 50). */
  upkeepPercentPerLevel?: number;
  /** La Monnaie : la frappe consomme du métal pris dans un coffre ; sa presse peut casser. Sans elle, frappe libre. */
  mint?: MintDef;
}

export interface MintDef {
  /** Bâtiment et réserve (coffre) où le métal est déposé. */
  building: Id;
  inventory: Id;
  /** Recettes de frappe, essayées dans l'ordre : ce qu'il faut de métal pour combien d'écus. */
  recipes: { inputs: Record<Id, number>; coins: number }[];
  /** Chance que la presse casse, chaque jour (0 à 1 ; défaut 0). */
  breakChance?: number;
  /** Matériaux pour la réparer (livrés par les habitants). */
  repair: Record<Id, number>;
  /** Récompense de chaque objet livré pour la réparation. */
  repairRewards?: Action[];
}

/**
 * Gazette du Royaume : chaque jour à l'heure dite, un récit de la journée (nouvelles, habitants à l'honneur,
 * chiffres) est publié dans le salon de la gazette (créé automatiquement sur Discord).
 */
export interface GazetteDef {
  /** Défaut : oui. */
  enabled?: boolean;
  /** Heure de publication, de 0 à 23 (défaut 20), dans le fuseau du monde. */
  hour?: number;
  /** Minute de publication, de 0 à 59 (défaut 0) : `hour: 19, minute: 30` = 19 h 30. */
  minute?: number;
  /** Titre (défaut « 📰 La Gazette du Royaume »). */
  title?: string;
  /** Texte d'ouverture et de fin ({date} = date du jour). */
  intro?: string;
  outro?: string;
  /** Nom du salon Discord (défaut « la-gazette-du-royaume »). */
  channel?: string;
  /** Pas d'édition les jours sans nouvelles (défaut : oui). */
  skipQuiet?: boolean;
}

/**
 * Échoppes des joueurs : chacun peut bâtir la sienne dans le lieu, y ranger ses affaires (en plus de son sac) et
 * mettre des objets en vente à son prix. Les autres achètent même quand le marchand est absent ; l'argent va
 * directement dans sa bourse.
 */
export interface StallLevelDef {
  name?: string;
  costs: Record<Id, number>;
  price?: number;
  /** Objets rangés au plus à ce niveau. */
  capacity: number;
  /** Objets différents en vente au plus à ce niveau. */
  maxListings: number;
}

export interface StallsModule {
  type: 'stalls';
  id: Id;
  name: string;
  emoji?: string;
  /** Monnaie des ventes. */
  currency: Id;
  /** Pour bâtir son échoppe : matériaux pris dans le sac, et prix. */
  buildCost: Record<Id, number>;
  buildPrice?: number;
  /** Objets rangés au plus dans une échoppe (défaut 100). */
  capacity?: number;
  /** Objets différents en vente au plus (défaut 3). */
  maxListings?: number;
  /** Agrandir son échoppe : niveaux 2, 3… payés par le marchand (matériaux de son sac et prix). */
  levels?: StallLevelDef[];
  /** Part prélevée sur chaque vente, en % (taxe du marché ; défaut 0). */
  taxPercent?: number;
  /** Catégories d'objets qui ne se vendent pas (ex. « Titres »). */
  excludeCategories?: string[];
}

/** Inventaire partagé du bâtiment. Les objectifs sont des repères, jamais des plafonds. */
export interface InventoryModule {
  type: 'inventory';
  id: Id;
  name: string;
  emoji?: string;
  initial: Record<Id, number>;
  targets: Record<Id, number>;
  /** Stock max par objet (les niveaux du bâtiment peuvent l'agrandir). Sans réglage : illimité. */
  max?: number;
}

export interface ShopOffer {
  id: Id;
  name: string;
  emoji?: string;
  category?: string;
  /** Objet prélevé dans l'inventaire du bâtiment à chaque vente. */
  stockItem: Id;
  price: number;
  /** Effets appliqués lors d'une consommation sur place. */
  effects: Action[];
  /** Vente à emporter : le joueur reçoit un objet (consommable plus tard). */
  takeaway?: { item: Id; surcharge: number };
  /** Modificateur mis en avant (filtres « par bonus »). Déduit des effets si absent. */
  highlightModifier?: Id;
  /** Article proposé seulement si… (niveau du bâtiment, phase…). */
  when?: Condition;
}

export interface ShopModule {
  type: 'shop';
  id: Id;
  name: string;
  emoji?: string;
  inventory: Id;
  currency: Id;
  offers: ShopOffer[];
}

/** Rachat de ressources aux joueurs, prix fonction du niveau de réserve. */
export interface BuybackModule {
  type: 'buyback';
  id: Id;
  name: string;
  inventory: Id;
  currency: Id;
  /** Prix de base par objet racheté. */
  prices: Record<Id, number>;
  /** Facteur appliqué si la réserve est vide. */
  emptyFactor: number;
  /** Paliers par ratio réserve/objectif, du plus bas au plus haut. */
  tiers: { maxRatio: number; factor: number }[];
  /** Facteur au-delà du dernier palier. */
  aboveFactor: number;
  /** Quantités proposées en raccourci. */
  quantities: number[];
}

export interface Recipe {
  id: Id;
  name: string;
  emoji?: string;
  level: number;
  durationSec: number;
  inputs: Record<Id, number>;
  outputs: Record<Id, number>;
  xp?: { start: number; collect: number };
  /** Paie versée à celui qui récupère la fournée (salaire de l'établissement). */
  pay?: { stat: Id; amount: number };
  /** Recette proposée seulement si… (recette apprise, niveau du bâtiment…). */
  when?: Condition;
}

/** Postes de production partagés (marmites, forges…) avec cuisson minutée. */
export interface ProductionModule {
  type: 'production';
  id: Id;
  name: string;
  stationName: string;
  stationCount: number;
  /** Métier requis pour lancer et récupérer. */
  job?: Id;
  inputInventory: Id;
  outputInventory: Id;
  /** XP par défaut : au lancement (préparateur) et à la récupération. */
  xp: { start: number; collect: number };
  /** Bruitage joué dans le salon vocal du lieu quand une fournée est lancée (marmite, brassin…). */
  startSound?: Id;
  recipes: Recipe[];
  /** Libellés des boutons de poste (par défaut : Lancer / Détails / Récupérer). */
  labels?: { start?: string; details?: string; collect?: string };
}

export interface DialogueChoice {
  label: string;
  emoji?: string;
  goto?: Id;
  /** Ouvre un écran au lieu d'un sujet. */
  screen?: Id;
  when?: Condition;
}
export interface DialogueNode {
  id: Id;
  title: string;
  /** Répliques ; plusieurs = rotation à chaque visite. Chacune peut varier selon des conditions. */
  lines: Text[];
  choices: DialogueChoice[];
}
export interface DialogueModule {
  type: 'dialogue';
  id: Id;
  name: string;
  speaker: { name: string; emoji?: string };
  narration?: Text;
  start: Id;
  nodes: DialogueNode[];
}

export interface DiceModule {
  type: 'dice';
  id: Id;
  name: string;
  dice: number;
  faces: number;
  opponent: string;
  texts: { win: Text; lose: Text; draw: Text };
}

/**
 * Duel de dés entre joueurs présents dans le bâtiment (dans le salon vocal) : chacun mise la même somme,
 * lance ses dés, le plus gros total remporte les deux mises. Voir diceduel.ts.
 */
export interface DiceDuelModule {
  type: 'diceDuel';
  id: Id;
  name: string;
  emoji?: string;
  /** Dés par joueur, et faces. */
  dice: number;
  faces: number;
  /** Monnaie misée. */
  currency: Id;
  /** Mises proposées (défaut 5, 10, 20, 50). */
  stakes?: number[];
  /** Délai pour accepter un défi, en secondes (défaut 30). */
  expireSec?: number;
  /** Écran du jeu : un défi reçu s'affiche en bannière sur les autres écrans du bâtiment, avec un bouton pour y aller. */
  screen?: Id;
  /** Son joué au lancer des dés. */
  sound?: Id;
}

/**
 * Échange entre joueurs présents dans le même lieu : l'un propose (un objet ou de la monnaie, contre autre chose
 * ou rien), l'autre accepte ou refuse ; tout est transféré d'un coup à l'acceptation. Voir trade.ts.
 */
export interface TradeModule {
  type: 'trade';
  id: Id;
  name: string;
  emoji?: string;
  /** Monnaie échangeable. */
  currency: Id;
  /** Délai pour répondre, en secondes (défaut 60). */
  expireSec?: number;
  /** Écran de l'échange : une proposition reçue s'affiche en bannière sur les autres écrans du lieu. */
  screen?: Id;
  /** Catégories d'objets qui ne s'échangent pas (ex. « Titres »). */
  excludeCategories?: string[];
}

/**
 * Combat au tour par tour : rencontres avec des créatures (le joueur risque sa santé)
 * et duels amicaux entre joueurs présents dans le même bâtiment (points de vie à part, sans risque).
 */
export interface CombatModule {
  type: 'combat';
  id: Id;
  name: string;
  /** Phrase d'ambiance sous le titre de l'arène. */
  description?: Text;
  /** Statistique de santé du joueur (points de vie contre les créatures). */
  health: Id;
  /** Attaque et défense de base, auxquelles s'ajoute l'équipement (meilleur objet de chaque emplacement). */
  base: { attack: number; defense: number; dodge?: number };
  /** Rencontres possibles, tirées au hasard selon leur poids. Vide = pas de chasse ici. */
  encounters: { creature: Id; weight: number; when?: Condition }[];
  /** Coût pour chercher un adversaire (endurance…). */
  costs?: Action[];
  /** Délai entre deux combats (secondes, compté depuis la fin du précédent). */
  cooldownSec?: number;
  /** Chasse possible seulement si… */
  when?: Condition;
  lockedText?: Text;
  /** Chance de réussir à fuir (défaut 0.6). */
  fleeChance?: number;
  /** Défaite : la santé remonte à cette valeur, puis ces actions (perte d'écus…). */
  defeat?: { health: number; actions: Action[]; text?: Text };
  /** Soins payants proposés dans l'arène (prix par point de santé). */
  heal?: { currency: Id; costPerPoint: number; label?: string };
  /** Sons des combats et des duels. */
  sounds?: CombatSounds;
  /** Duels entre joueurs présents dans le bâtiment. */
  duels?: {
    /** Points de vie de chaque duelliste (jauge propre au duel). */
    hp: number;
    /** Récompenses du vainqueur (gloire, XP…). */
    rewards: Action[];
    /** Délai pour jouer son tour, sinon abandon (secondes, défaut 90). */
    turnSec?: number;
    when?: Condition;
  };
}

/** Un résultat possible d'une activité, tiré au hasard selon son poids. */
export interface ActivityResult {
  weight: number;
  /** Libellé affiché au joueur (« Belle récolte ! »). */
  label: string;
  actions: Action[];
  /** Résultat possible seulement si… (niveau de métier, outil…). */
  when?: Condition;
  /** Poids ajouté quand la condition est vraie (meilleur outil, meilleur niveau…). */
  bonus?: { when: Condition; weight: number }[];
}

/** Activité personnelle temporisée : récolte, expédition, entraînement… */
export interface ActivityDef {
  id: Id;
  name: string;
  emoji?: string;
  description?: string;
  /** 0 = résultat immédiat. */
  durationSec: number;
  /** Délai avant de pouvoir recommencer (compté depuis la récupération). */
  cooldownSec: number;
  /** Condition d'accès (métier, niveau, phase…). */
  when?: Condition;
  /** Coûts payés au lancement (énergie…). */
  costs: Action[];
  /** Outil nécessaire, usé au lancement. `anyOf` : outils acceptés à la place, du meilleur au moins bon. */
  tool?: { item: Id; wear: number; anyOf?: Id[] };
  /** Expérience de métier gagnée à la récupération. */
  job?: { id: Id; xp: number };
  /** Nombre de tirages dans la table des résultats. */
  rolls: number;
  results: ActivityResult[];
  /** Bonus qui augmentent les objets obtenus (valeur du bonus : 0.10 = +10 %). */
  boostedBy?: Id[];
  /** Rendement selon l'état du monde : le premier facteur dont la condition est vraie s'applique aux objets reçus. */
  multipliers?: { when: Condition; factor: number; label?: string }[];
  /** Nombre maximal de joueurs menant cette activité en même temps. */
  maxConcurrent?: number;
  /** Message affiché quand la condition d'accès n'est pas remplie (sinon : l'explication automatique). */
  lockedText?: Text;
}

export interface ActivityModule {
  type: 'activity';
  id: Id;
  name: string;
  activities: ActivityDef[];
}

/** Objectif collectif : tous les joueurs apportent des objets jusqu'à atteindre les quantités visées. */
export interface ObjectiveModule {
  type: 'objective';
  id: Id;
  name: string;
  description?: Text;
  goals: Record<Id, number>;
  /** Récompense par unité apportée (ex. 3 écus par planche). */
  currency?: Id;
  unitRewards?: Record<Id, number>;
  quantities: number[];
  /** L'objectif n'accepte de contributions que si… (fenêtre du scénario). */
  when?: Condition;
  /** Message affiché quand il est fermé. */
  closedText?: Text;
  /** XP (ou autre statistique) gagnée par unité apportée. */
  xpPerUnit?: { stat: Id; amount: number };
  /** Quand l'objectif est atteint : actions sur le monde (variable.set…) et annonce. */
  onComplete?: { actions: Action[]; announce?: Text };
}

// ---------------------------------------------------------------------------
// Écrans : une interface Discord = un message, navigation par écrans
// ---------------------------------------------------------------------------

export type ButtonStyle = 'primary' | 'secondary' | 'success' | 'danger';

export interface ButtonDef {
  label: Text;
  emoji?: string;
  style?: ButtonStyle;
  /** Bouton affiché seulement si… */
  visibleIf?: Condition;
  /** Ce qui se passe au clic. Sans actions ni condition : simple navigation. */
  rule: Rule;
}

export type Block =
  | { type: 'text'; text: Text; visibleIf?: Condition }
  | { type: 'container'; accent?: number; children: Block[]; visibleIf?: Condition }
  | { type: 'separator'; large?: boolean; visibleIf?: Condition }
  | { type: 'section'; text: Text; button: ButtonDef; visibleIf?: Condition }
  | { type: 'buttons'; buttons: ButtonDef[]; visibleIf?: Condition }
  /** Emplacement du message de retour (succès, erreur). */
  | { type: 'notice'; visibleIf?: Condition }
  | { type: 'widget'; widget: WidgetDef; visibleIf?: Condition };

export type WidgetDef =
  | { kind: 'player.status'; title?: string; stats: Id[]; showModifier?: boolean; accent?: number }
  | { kind: 'player.consumables'; title?: string; accent?: number; /** Montre aussi les objets non consommables. */ all?: boolean }
  | { kind: 'shop.catalog'; shop: Id; checkoutScreen: Id; accent?: number; filters?: boolean }
  | { kind: 'shop.checkout'; backScreen: Id; prompt?: Text; accent?: number }
  | { kind: 'production.stations'; production: Id; recipeScreen: Id }
  | { kind: 'production.priorities'; production: Id; limit?: number; title?: string; accent?: number }
  | { kind: 'production.recipes'; production: Id; backScreen: Id; accent?: number }
  | {
      kind: 'inventory.stock';
      views: { label: string; emoji?: string; inventory: Id; buyback?: Id }[];
    }
  | { kind: 'buyback.sell'; buyback: Id; accent?: number }
  | { kind: 'dialogue'; dialogue: Id; exitScreen: Id; accent?: number }
  | { kind: 'dice'; dice: Id; accent?: number }
  /** live : seulement les duels en direct (pour les spectateurs, ex. écran des jeux). */
  | { kind: 'diceDuel'; diceDuel: Id; accent?: number; live?: boolean }
  /** Échange entre joueurs présents (module trade). */
  | { kind: 'trade'; trade: Id; accent?: number }
  /** Échoppes des joueurs : la sienne (ranger, vendre) et le marché (acheter aux autres). */
  | { kind: 'stalls.market'; stalls: Id; accent?: number }
  /** Commandes de réapprovisionnement du bâtiment (module contracts). */
  | { kind: 'contracts.board'; contracts: Id; accent?: number }
  /** Petites annonces entre joueurs (module ads). */
  | { kind: 'ads.board'; ads: Id; accent?: number }
  /** Titre de propriété du bâtiment : achat, comptes, fournisseur, impôt du Roi (module lordship). */
  | { kind: 'lordship.manor'; lordship: Id; accent?: number }
  /** Mes bâtiments : l'état de ceux que possède le joueur (ventes, dépenses, réserve, impôt). */
  | { kind: 'player.properties'; accent?: number }
  /** La Monnaie de la Couronne : Trésor, métal du coffre, frappe du jour, presse (réparer en livrant). */
  | { kind: 'economy.mint'; accent?: number }
  /** La salle du trône (réservée au Roi) : Trésor, décrets, domaines, frappe, versements. */
  | { kind: 'crown.throne'; accent?: number }
  /** Carte d'exploration (world.map) : explorer, investiguer, construire. */
  | { kind: 'map'; accent?: number }
  /**
   * Se déplacer (vie quotidienne, par menus) : s'adapte au lieu — au village les bâtiments, sorties et lots ; dans
   * une sortie la route ; dans une région ses points de collecte et ses bâtiments ; sur un point, récolter et bâtir.
   */
  | { kind: 'nav'; accent?: number }
  /** Expéditions : préparer, partir, explorer à la première personne, rentrer ; mes découvertes. */
  | { kind: 'expedition'; accent?: number }
  /** Livre du village : lieux découverts et indications écrites par les joueurs. */
  | { kind: 'map.book'; accent?: number }
  /** Améliorer le bâtiment : chantier collectif vers le niveau suivant (BuildingDef.levels). */
  | { kind: 'building.upgrade'; accent?: number }
  /** Carnet de recettes : les recettes et plans connus du joueur, ce qu'ils permettent, ce qu'il faut et où. */
  | { kind: 'recipes.book'; accent?: number }
  /** Arène : chasse aux créatures et duels entre joueurs (module de combat). */
  | {
      kind: 'combat.arena';
      combat: Id;
      accent?: number;
      /** Affichage résumé (pour l'accueil) : ce qui se passe, et un bouton vers cet écran d'arène. */
      openScreen?: Id;
      /** Libellé du bouton du résumé. */
      openLabel?: string;
    }
  | { kind: 'activity.board'; activity: Id; accent?: number }
  | { kind: 'objective.board'; objective: Id; accent?: number }
  | { kind: 'player.tools'; title?: string; repair?: { currency: Id; costPerPoint: number }; accent?: number }
  /** Panneau des quêtes : propositions, choix, abandon, nouveau tirage. */
  | { kind: 'quest.board'; title?: string; accent?: number }
  /** Fiche du joueur : statistiques, XP et niveau, quête en cours (bouton Livrer si besoin). */
  | { kind: 'player.sheet'; stats: Id[]; /** Affiche les métiers (niveau et expérience). */ jobs?: boolean; accent?: number }
  /** Classement des joueurs selon une statistique. */
  | { kind: 'ranking'; stat: Id; title?: string; limit?: number; accent?: number };

export interface ScreenDef {
  id: Id;
  name: string;
  /** Accès conditionnel : sinon redirection (ex. cuisine réservée aux cuisiniers). */
  guard?: { when: Condition; redirect: Id; notice?: Text };
  blocks: Block[];
}
