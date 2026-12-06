/** État d'exécution d'un monde : sérialisable en JSON, persistant entre redémarrages. */
import type { Id, WorldDef } from './model.ts';

export interface PlayerState {
  stats: Record<Id, number>;
  items: Record<Id, number>;
  /** Métiers exercés actuellement. */
  activeJobs: Id[];
  /** Progression conservée même après une démission. */
  jobs: Record<Id, { xp: number; level: number }>;
  modifiers: { id: Id; expiresAt: number }[];
  /** Durabilité actuelle de chaque outil possédé. */
  tools: Record<Id, number>;
  /** Fin de temps de recharge, par clé `${bâtiment}/${module}/${activité}`. */
  cooldowns: Record<string, number>;
  /** Activités en cours, par la même clé. Le hasard est tiré au lancement. */
  /** `fumble` : nom du palier qui a fait tout rater (ivresse…). */
  activities: Record<string, { startedAt: number; endsAt: number; results: number[]; fumble?: string }>;
  /** Dernier pas d'évolution automatique de chaque statistique (voir StatDef.drift). */
  driftAt?: Record<Id, number>;
  /** Fin du repos nécessaire avant que la statistique recommence à évoluer seule (StatDef.drift.restSec). */
  restUntil?: Record<Id, number>;
  /** Quête en cours (une seule à la fois). */
  /** Quête en cours ; `done` : réussie, récompense à récupérer au panneau (QuestSystem.claimAtBoard). */
  quest?: { id: Id; since: number; progress: Record<Id, number>; seen?: Record<Id, Id[]>; done?: boolean };
  /** Quêtes réussies (jamais reproposées). */
  questsDone: Id[];
  /** Quêtes du Royaume dont la récompense a été récupérée. */
  royalClaimed?: Id[];
  /** Recettes et plans appris (personnels). */
  known?: Id[];
  /** Compteur de tirages : les propositions du panneau en dépendent (stables d'un affichage à l'autre). */
  questDraws?: number;
  /** Quêtes déjà proposées dans le tour en cours (tirage sans remise). */
  questSeen?: Id[];
  /** Instant du dernier nouveau tirage demandé. */
  questRerollAt?: number;
  /** Combat en cours contre une créature (un seul à la fois). */
  fight?: FightState;
  /** Résultat du dernier duel (affiché dans l'arène). */
  lastDuel?: string;
  /** Dernier résultat de duel de dés (affiché un moment aux deux joueurs). */
  lastDiceDuel?: { text: string; at: number };
  /** Carte : cases explorées, passages trouvés, expédition en cours. */
  map?: PlayerMapState;
  /** Dernier échange (conclu, refusé, expiré), affiché sur l'écran de l'échange. */
  lastTrade?: { text: string; at: number };
  /** Instant où le joueur a prêté serment (dotation versée une seule fois). */
  oathAt?: number;
  /** Dernière action du joueur (inactivité des propriétaires). */
  lastActiveAt?: number;
}

export interface FightState {
  /** Clé `${bâtiment}/${module}`. */
  key: string;
  creature: Id;
  hp: number;
  round: number;
  /** Ce qui s'est passé au dernier tour (mis en avant), puis l'historique des tours précédents. */
  last?: string[];
  log: string[];
}

/** Duel entre deux joueurs : en attente de réponse, puis tour par tour. */
export interface DuelState {
  id: Id;
  /** Clé `${bâtiment}/${module}`. */
  key: string;
  challenger: Id;
  target: Id;
  status: 'pending' | 'active';
  createdAt: number;
  /** Joueur qui doit jouer, et limite pour le faire. */
  turn: Id;
  deadline: number;
  hp: Record<Id, number>;
  guard: Record<Id, boolean>;
  /** Dernière action (mise en avant), puis l'historique. */
  last?: string[];
  log: string[];
}

export interface ObjectiveState {
  progress: Record<Id, number>;
  contributors: Record<Id, number>;
  completedAt?: number;
}

export interface StationState {
  recipe: Id;
  /** Joueur ayant lancé la production. */
  by: Id;
  startedAt: number;
  endsAt: number;
}

export interface SessionState {
  id: Id;
  player: Id;
  building: Id;
  screen: Id;
  /** Nom affiché du joueur (pour les autres joueurs : duels…). */
  name?: string;
  notice?: string;
  /** État d'interface propre à chaque widget (filtres, sélections…). */
  ui: Record<string, unknown>;
  createdAt: number;
}

export interface WorldState {
  format: 'kingdom-state@1';
  revision: number;
  variables: Record<Id, string | number>;
  players: Record<Id, PlayerState>;
  /** Clé : `${bâtiment}/${module}`. */
  inventories: Record<string, Record<Id, number>>;
  /** Clé : `${bâtiment}/${module}` ; null = poste libre. */
  stations: Record<string, (StationState | null)[]>;
  sessions: Record<Id, SessionState>;
  /** Clé : `${bâtiment}/${module}`. */
  objectives: Record<string, ObjectiveState>;
  weather?: { value: string; since: number; until: number; auto: boolean };
  /** Quêtes du Royaume accomplies (instant). */
  royal?: Record<Id, number>;
  /** Recettes et plans partagés appris par le Royaume. */
  known?: Id[];
  /** Échoppes des joueurs, par module (`${bâtiment}/${module}`) puis par joueur. */
  stalls?: Record<string, Record<Id, StallState>>;
  /** Niveau des bâtiments améliorés (absent = 1). */
  levels?: Record<Id, number>;
  /** Chantiers d'amélioration en cours : matériaux livrés vers le niveau suivant. */
  upgrades?: Record<Id, { progress: Record<Id, number>; contributors: Record<Id, number> }>;
  /** Répliques répétées (audio.play avec repeat), par personnage ou par lieu (« @lieu »). */
  lines?: Record<string, { sound: Id; until: number; every: number; since: number; building: Id }>;
  /** Musique des lieux : jouée jusqu'à `until` ; `next` = prochain moment de musique au hasard. */
  music?: Record<Id, { until: number; next?: number }>;
  events: Record<Id, EventRunState>;
  /** Duels en cours ou proposés. */
  duels?: Record<Id, DuelState>;
  /** Défis de duel de dés en attente de réponse (rien n'est prélevé avant l'acceptation). */
  diceDuels?: Record<Id, DiceDuelState>;
  /** Carte : bâtiments construits, chantiers, Livre du village (communs à tous). */
  map?: WorldMapState;
  /** Propositions d'échange en attente de réponse (rien n'est transféré avant l'acceptation). */
  trades?: Record<Id, TradeState>;
  /** Compteur d'identifiants (commandes, annonces). */
  seq?: number;
  /** Commandes de réapprovisionnement, par module (`${bâtiment}/${module}`). */
  contracts?: Record<string, ContractState[]>;
  /** Petites annonces, par module (`${bâtiment}/${module}`). */
  ads?: Record<string, AdState[]>;
  /** Propriétaires, par bâtiment. */
  lords?: Record<Id, LordState>;
  /** Le Roi (désigné dans le Studio) : salle du trône, décrets, rôle Discord « 👑 Roi ». */
  king?: { player: Id; name: string; since: number };
  /** Décrets du Roi : taux en vigueur (remplacent ceux du monde) et historique. */
  decrees?: { rates: Partial<Record<string, number>>; history: { at: number; key: string; value: number; text: string }[] };
  /** Bâtiments sous la tutelle du Roi (propriétaire déchu), à vendre. */
  crown?: Record<Id, { since: number; from: string }>;
  /** Trésor de la Couronne : titres vendus, impôts, frappe ; paie les dépenses publiques (world.economy). */
  treasury?: number;
  /** Registre de l'économie : un relevé par jour (30 derniers jours). */
  economy?: { days: EconomyDay[]; press?: PressState; /** Économie lancée (Trésor de départ versé). */ started?: number };
  /** Gazette : ce qui s'est passé depuis la dernière édition. */
  gazette?: GazetteState;
}

export interface ContractState {
  id: Id;
  item: Id;
  qty: number;
  delivered: number;
  /** Payé par objet livré. */
  unitPrice: number;
  /** Prime à qui termine. */
  bonus: number;
  createdAt: number;
  expiresAt: number;
  /** auto : réserve sous sa cible ; studio : posté à la main. */
  origin: 'auto' | 'studio';
  note?: string;
  /** Joueur qui a accepté la commande, jusqu'à `heldUntil`. */
  holder?: Id;
  holderName?: string;
  heldUntil?: number;
  doneAt?: number;
  /** Livreurs (pour la gazette et l'affichage). */
  by?: Record<Id, number>;
}

export interface AdState {
  id: Id;
  kind: 'buy' | 'sell';
  author: Id;
  authorName: string;
  item: Id;
  /** Quantité annoncée et quantité déjà échangée. */
  qty: number;
  filled: number;
  unitPrice: number;
  text?: string;
  createdAt: number;
  expiresAt: number;
  /** Annonce close (expirée, retirée ou complète) : il reste peut-être de quoi récupérer. */
  closed?: boolean;
  /** Objets qui attendent l'auteur (reçus pour une recherche, invendus d'une vente). */
  collect?: number;
}

export interface LordState {
  player: Id;
  name: string;
  since: number;
  nextTaxAt: number;
  /** Gagné et payé en tout, impôts impayés d'affilée. */
  earned: number;
  paid: number;
  missed: number;
  /** Dépensé en tout (paie, commandes, rachats, fournisseur). */
  spent?: number;
  /** À vendre depuis… (inactif ou impôt impayé) : quelqu'un peut racheter le titre. */
  forSale?: number;
  /** Fournisseur : quantité livrée par objet à chaque période. */
  supplies?: Record<Id, number>;
  nextSupplyAt?: number;
  /** Plus de commandes automatiques (le propriétaire se réapprovisionne autrement). */
  noContracts?: boolean;
  /** Comptes de la période en cours et de la précédente (ventes, paie, commandes, rachats, fournisseur). */
  day?: LordBook;
  lastDay?: LordBook;
}

export interface LordBook {
  sales: number;
  wages: number;
  contracts: number;
  buyback: number;
  supply: number;
}

/** Presse de la Monnaie cassée : réparation en cours (matériaux livrés). */
export interface PressState {
  brokenAt: number;
  progress: Record<Id, number>;
  contributors: Record<Id, number>;
}

/** Un jour de l'économie : masse monétaire en fin de journée et flux du Trésor. */
export interface EconomyDay {
  day: string;
  /** Argent dans les bourses des joueurs, et dans le Trésor (relevé en fin de journée). */
  money?: number;
  treasury?: number;
  /** Habitants actifs ce jour-là. */
  actives?: number;
  /** Entrées du Trésor (frappe, ventes publiques, impôts, titres, fortune) et sorties (commandes, rachats, paie, versements). */
  crownIn: Record<string, number>;
  crownOut: Record<string, number>;
}

export interface GazetteState {
  since: number;
  /** Jour local (AAAA-MM-JJ) de la dernière édition. */
  lastDay?: string;
  lastAt?: number;
  /** Nouvelles du jour (annonces publiques). */
  news: { at: number; text: string }[];
  /** Ce qu'a fait chaque joueur : bâtir, explorer, vendre… */
  acts: Record<Id, Record<string, number>>;
  names: Record<Id, string>;
  /** Monnaie échangée sur le marché et dans les annonces, impôts perçus. */
  sales?: number;
  taxes?: number;
}

export interface TradeState {
  id: Id;
  /** Clé `${bâtiment}/${module}`. */
  key: string;
  from: Id;
  to: Id;
  give: { item?: Id; money?: boolean; qty: number };
  /** null : cadeau. */
  ask: { item?: Id; money?: boolean; qty: number } | null;
  createdAt: number;
}

export interface DiceDuelState {
  id: Id;
  /** Clé `${bâtiment}/${module}`. */
  key: string;
  challenger: Id;
  target: Id;
  stake: number;
  createdAt: number;
  /** pending : en attente de réponse ; live : accepté, joué (mises réglées), dévoilé en direct. */
  status?: 'pending' | 'live';
  acceptedAt?: number;
  /** Lancers successifs (les égalités, puis le lancer décisif). */
  rounds?: { a: number[]; b: number[] }[];
  winner?: Id;
}

export type EventStatus = 'idle' | 'running' | 'paused' | 'finished';

export interface EventRunState {
  status: EventStatus;
  /** Programmation automatique active (sinon : uniquement à la main). */
  auto: boolean;
  startedAt?: number;
  /** Temps écoulé (ms) accumulé avant la dernière reprise. */
  elapsedMs: number;
  resumedAt?: number;
  stepsDone: number;
  nextRunAt: number | null;
  lastEndedAt?: number;
  runs: number;
  /** Dernière erreur rencontrée en appliquant une action (le reste continue). */
  lastError?: string;
}

export const scopeKey = (building: Id, module: Id) => `${building}/${module}`;

export function createInitialState(world: WorldDef): WorldState {
  const state: WorldState = {
    format: 'kingdom-state@1',
    revision: 0,
    variables: {},
    players: {},
    inventories: {},
    stations: {},
    sessions: {},
    objectives: {},
    events: {},
  };
  for (const v of world.variables) state.variables[v.id] = v.initial;
  syncStructure(world, state);
  return state;
}

/**
 * Ajoute les structures manquantes après une modification du contenu
 * (nouvel inventaire, poste supplémentaire…) sans jamais effacer de progression.
 */
export function syncStructure(world: WorldDef, state: WorldState): void {
  state.objectives ??= {};
  state.events ??= {};
  for (const e of world.events ?? []) state.events[e.id] ??= { status: 'idle', auto: e.schedule.type !== 'manual', elapsedMs: 0, stepsDone: 0, nextRunAt: null, runs: 0 };
  // États antérieurs à la phase 2 : champs ajoutés sans perte.
  for (const p of Object.values(state.players)) normalizePlayer(p);
  for (const v of world.variables) if (!(v.id in state.variables)) state.variables[v.id] = v.initial;
  for (const b of world.buildings) syncBuilding(b, state);
}

/** État de départ d'un bâtiment (réserves, objectifs, postes de production), sans rien écraser. */
export function syncBuilding(b: WorldDef['buildings'][number], state: WorldState): void {
  for (const m of b.modules) {
    const key = scopeKey(b.id, m.id);
    if (m.type === 'inventory' && !state.inventories[key]) state.inventories[key] = { ...m.initial };
    if (m.type === 'objective' && !state.objectives[key]) state.objectives[key] = { progress: {}, contributors: {} };
    if (m.type === 'production') {
      const current = state.stations[key] ?? [];
      while (current.length < m.stationCount) current.push(null);
      state.stations[key] = current;
    }
  }
}

export function newPlayer(world: WorldDef): PlayerState {
  const stats: Record<Id, number> = {};
  for (const s of world.stats) stats[s.id] = s.initial;
  const jobs: PlayerState['jobs'] = {};
  const items = { ...(world.newPlayer?.items ?? {}) };
  const tools: Record<Id, number> = {};
  for (const id of Object.keys(items)) {
    const t = world.items.find((i) => i.id === id)?.tool;
    if (t) tools[id] = t.maxDurability;
  }
  return { stats, items, activeJobs: [], jobs, modifiers: [], tools, cooldowns: {}, activities: {}, questsDone: [] };
}

export function normalizePlayer(p: PlayerState): PlayerState {
  p.tools ??= {};
  p.cooldowns ??= {};
  p.activities ??= {};
  p.questsDone ??= [];
  return p;
}

/** Clé d'une case : « x,y ». */
export type TileKey = string;

export interface StallState {
  /** Nom affiché (« L’échoppe d’Alice »). */
  name: string;
  ownerName: string;
  builtAt: number;
  /** Objets rangés. */
  storage: Record<Id, number>;
  /** Objets en vente : prix à l'unité. */
  prices: Record<Id, number>;
  /** Quantité mise en vente de chaque objet (le reste rangé est gardé pour soi ; absent : tout ce qui est rangé). */
  forSale?: Record<Id, number>;
  /** Niveau de l'échoppe (absent = 1). */
  level?: number;
  /** Être prévenu par message privé à chaque vente (non par défaut). */
  notify?: boolean;
  /** Dernières ventes (les plus récentes d'abord). */
  sales?: { item: Id; qty: number; total: number; buyer: string; at: number }[];
  /** Total gagné. */
  earned?: number;
}

export type WalkPending =
  | { type: 'move'; to: TileKey }
  | { type: 'arrive'; to: TileKey; prefix?: string }
  | { type: 'search'; tile: TileKey }
  /** Récolte à la main sur un point de collecte. */
  | { type: 'gather'; tile: TileKey }
  /** Exploration d'un secret (galerie obscure…). */
  | { type: 'secret'; tile: TileKey; secret: Id }
  /** Retour d'expédition vers le point de départ. */
  | { type: 'return'; to: TileKey };

export interface PlayerMapState {
  /** Cases explorées (la case de départ y est d'office). */
  seen: TileKey[];
  /** Passages découverts (id). */
  passages?: Id[];
  /** Là où se trouve le joueur (case de départ par défaut). */
  pos?: TileKey;
  /** Lieux « de près » à sa portée, tels que le bot les lui a ouverts (map.nearRadius). */
  near?: Id[];
  /** À la marche, pas à pas : progression vers la case suivante. */
  stride?: { to: TileKey; done: number; need: number };
  /** En train de marcher ou de fouiller jusqu'à `until` ; `pending` : ce qui arrive au bout (arrivée, fouille). */
  busy?: { until: number; since: number; text: string; pending?: WalkPending; place?: Id };
  /**
   * Dernier résultat d'une marche ou d'une fouille terminée (affiché en haut de l'écran un moment). `place` : le lieu
   * (salon) où il a commencé ; ailleurs, il ne s'affiche pas.
   */
  result?: { text: string; at: number; place?: Id };
  /** Déplacement « marche » : direction du regard (nord par défaut). */
  facing?: 'n' | 'e' | 's' | 'o';
  /** Région d'où l'on vient (pour « tu as tourné en rond »). */
  zoneFrom?: Id;
  /** Pas faits dans la région actuelle (on n'a « tourné en rond » qu'après s'y être promené). */
  zoneSteps?: number;
  /** Récit de l'arrivée dans la région (affiché en haut de l'écran du salon de la région, juste après le passage). */
  arrival?: { text: string; at: number };
  /** Trajet ou expédition en cours : un seul à la fois. */
  trip?: { kind: 'explore' | 'investigate' | 'travel'; tile: TileKey; startedAt: number; endsAt: number };
  /** Fin du délai avant de réinvestiguer une case. */
  cooldowns?: Record<TileKey, number>;
  /** Rencontres « une fois » déjà faites : « case|rencontre ». */
  once?: string[];
  /** Dernier compte rendu d'expédition. */
  last?: { text: string; at: number };
  /** Expédition en cours (menu Expéditions) : région de départ, point de départ, début ; exploration choisie. */
  expedition?: { zone: Id; from: TileKey; since: number; id?: Id; dest?: TileKey; met?: Id[]; done?: boolean };
  /** Déplacements par salon vocal : le lieu (bâtiment) où se trouve le joueur. */
  at?: Id;
}

export interface WorldMapState {
  built?: Record<Id, { x: number; y: number; by: Id; at: number }>;
  /** Instances des bâtiments reproductibles (modèle, nom, point de collecte) ; leur case est dans `built`. */
  instances?: Record<Id, InstanceState>;
  /** Compteur des identifiants d'instances (jamais réutilisés). */
  instanceSeq?: number;
  /** Points de collecte découverts (cachés ou dans les terres sauvages), par case : visibles de tous ensuite. */
  spots?: Record<TileKey, { id: Id; name: string; by: Id; at: number; yield?: number }>;
  /** Réserves des lieux lointains (case d'un point découvert, ou `exp:<expédition>`) : ce qu'il reste à prendre. */
  stocks?: Record<string, StockState>;
  /** Terres sauvages déjà vues : terrain de chaque case (le monde ne change plus une fois découvert). */
  wild?: Record<TileKey, Id>;
  sites?: Record<TileKey, { plan: Id; progress: Record<Id, number>; by: Id; startedAt: number; contributors: Record<Id, number> }>;
  book?: BookEntry[];
}

/** Réserve d'un lieu lointain : ce qu'il reste, depuis quand, ce que les pillards ont emporté. */
export interface StockState {
  items: Record<Id, number>;
  /** Tirée à cette date. */
  at: number;
  /** Pillards comptés jusqu'à cette date. */
  checked: number;
  /** Total emporté par les pillards. */
  pillaged?: number;
}

export interface InstanceState {
  template: Id;
  name: string;
  /** Point de collecte exploité (clé de case), s'il y en a un. */
  spot?: string;
  /** Lieu naturel où il a été bâti (son salon le voit). */
  place?: Id;
  at: number;
  by: Id;
}

export interface BookEntry {
  id: Id;
  x: number;
  y: number;
  title: string;
  text: string;
  author: Id;
  authorName: string;
  at: number;
}
