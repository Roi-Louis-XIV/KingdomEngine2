/**
 * Carte d'exploration (world.map).
 *
 * - Chaque joueur a son brouillard : il ne voit que les cases qu'il a explorées (la case de départ d'office),
 *   plus, en bordure, les terrains infranchissables qui les touchent (on voit la montagne, on ne la traverse pas).
 * - Explorer une case voisine (ou au bout d'un passage découvert) prend du temps : trajet + exploration.
 *   Au retour, la case est connue ; des rencontres peuvent survenir.
 * - Investiguer une case connue : butin au hasard, rencontres, découverte des passages cachés. Délai par case.
 * - Construire : sur un emplacement constructible, n'importe qui ouvre un chantier (plan) et tous y livrent les
 *   matériaux ; à la dernière livraison, le bâtiment existe (événement building.built : le bot crée ses salons).
 * - Livre du village : les joueurs y écrivent le nom d'un lieu qu'ils connaissent et les indications pour y aller.
 *
 * Tout ce qui change passe par la transaction en cours (ctx) : tout ou rien.
 */
import type { Action, Id, MapDef, PassageDef, PlanDef, TerrainDef, TileRef, ZoneDef, WorldDef } from './model.ts';
import type { BookEntry, PlayerMapState, TileKey, WalkPending, WorldMapState, WorldState } from './state.ts';
import type { RButton, RContainer, RSelectOption, RTopLevel } from './components.ts';
import { type Ctx, RuleError, applyAction, describeChanges, evaluate, itemName, pickText } from './rules.ts';
import { checkRoyal, questTag } from './quests.ts';
import { scopeKey, syncBuilding } from './state.ts';
import { instanceDef, isTemplate, newInstanceId } from './instances.ts';
import { discoverSpot, resolveGather, resolveSecret, spotAt, startGather, startSecret } from './spots.ts';
import { ensureStock, stockLine } from './stocks.ts';
import { isWild, nearestZone, wildSpotAt, wildTerrain, withinWild } from './wild.ts';
import { originBuilding, salonDenied, salonsMode, visibleFor } from './places.ts';
import { expeditionStep } from './expedition.ts';

// ---------------------------------------------------------------------------
// Géométrie et génération
// ---------------------------------------------------------------------------

export const tileKey = (x: number, y: number): TileKey => `${x},${y}`;
export function parseKey(k: string): TileRef {
  const [x, y] = k.split(',').map(Number);
  return { x: x ?? 0, y: y ?? 0 };
}
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** Nom d'une case : colonne en lettre, ligne en chiffre (« C4 »). */
export function coord(x: number, y: number): string {
  const col = x < 26 ? LETTERS[x]! : `${LETTERS[Math.floor(x / 26) - 1]}${LETTERS[x % 26]}`;
  return `${col}${y + 1}`;
}
/** Dans le monde : sur la carte, ou (terres sauvages) dans leur rayon autour d'elle. */
export const inside = (m: MapDef, x: number, y: number) => (x >= 0 && y >= 0 && x < m.width && y < m.height) || (!!m.wild && withinWild(m, x, y));
const dist = (a: TileRef, b: TileRef) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

/** Hasard reproductible par case : la carte est la même pour tous et à chaque chargement. */
function hash(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  h = (h + 0x6d2b79f5) | 0;
  let t = h;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** Zone d'une case (sans zones définies : undefined partout, la carte entière est une seule zone). */
export function zoneAt(m: MapDef, x: number, y: number): ZoneDef | undefined {
  // Terres sauvages : la région la plus proche (on y reste, en terres inconnues).
  if (isWild(m, x, y)) return nearestZone(m, x, y);
  return m.zones?.find((z) => z.areas.some((a) => x >= a.x && y >= a.y && x < a.x + a.w && y < a.y + a.h));
}
/** Deux cases dans la même zone (toujours vrai sans zones). */
export const sameZone = (m: MapDef, a: TileRef, b: TileRef) => !m.zones?.length || (zoneAt(m, a.x, a.y)?.id ?? '') === (zoneAt(m, b.x, b.y)?.id ?? '');

export function terrainAt(m: MapDef, x: number, y: number): TerrainDef {
  const fixed = m.tiles?.find((t) => t.x === x && t.y === y);
  const byId = (id: Id) => m.terrains.find((t) => t.id === id);
  if (fixed) return byId(fixed.terrain) ?? m.terrains[0]!;
  if (isWild(m, x, y)) return wildTerrain(m, x, y);
  const zone = m.zones?.length ? zoneAt(m, x, y) : undefined;
  // Hors de toute zone : frontière infranchissable.
  if (m.zones?.length && !zone) return (m.zoneBorder ? byId(m.zoneBorder) : undefined) ?? m.terrains.find((t) => t.blocked) ?? m.terrains[0]!;
  const weights = zone?.terrains;
  const pool = weights ? m.terrains.filter((t) => (weights[t.id] ?? 0) > 0) : m.terrains.filter((t) => t.weight > 0);
  const w = (t: TerrainDef) => (weights ? weights[t.id] ?? 0 : t.weight);
  const total = pool.reduce((a, t) => a + w(t), 0);
  if (!pool.length || total <= 0) return m.terrains[0]!;
  let r = hash(`${m.seed}|${x}|${y}`) * total;
  for (const t of pool) {
    r -= w(t);
    if (r < 0) return t;
  }
  return pool.at(-1)!;
}

/** Infranchissable : terrain bloqué, ou frontière entre zones. */
export const isBlocked = (m: MapDef, x: number, y: number) => terrainAt(m, x, y).blocked === true || (!!m.zones?.length && !zoneAt(m, x, y));

export interface TileInfo {
  x: number;
  y: number;
  key: TileKey;
  coord: string;
  terrain: TerrainDef;
  name?: string;
  description?: string;
  /** Bâtiment présent (placé à la main ou construit). */
  building?: Id;
  /** Lieu naturel de la case (son salon), s'il y en a un. */
  place?: Id;
  site?: NonNullable<WorldMapState['sites']>[string];
}

export function tileInfo(ctx: Ctx, x: number, y: number): TileInfo {
  const m = ctx.world.map!;
  const fixed = m.tiles?.find((t) => t.x === x && t.y === y);
  const key = tileKey(x, y);
  const built = Object.entries(ctx.state.map?.built ?? {}).find(([, b]) => b.x === x && b.y === y)?.[0];
  // Un lieu naturel (forêt, gisement…) ne prend pas la place d'un bâtiment : on peut bâtir sur sa case.
  const natural = !!fixed?.building && !!ctx.world.buildings.find((b) => b.id === fixed.building)?.natural;
  return { x, y, key, coord: coord(x, y), terrain: terrainAt(m, x, y), name: fixed?.name, description: fixed?.description, building: (natural ? undefined : fixed?.building) ?? built, place: natural ? fixed!.building : undefined, site: ctx.state.map?.sites?.[key] };
}

// ---------------------------------------------------------------------------
// Bâtiments à construire
// ---------------------------------------------------------------------------

/** Un bâtiment cité dans un plan n'existe qu'une fois construit. */
export function isUnbuilt(world: { map?: MapDef }, state: WorldState, buildingId: Id): boolean {
  return !!world.map?.plans?.some((p) => p.building === buildingId) && !state.map?.built?.[buildingId];
}

/** Case où se trouve un bâtiment : placé à la main sur une case fixe, ou construit. */
export function buildingTile(world: WorldDef, state: WorldState, buildingId: Id): TileRef | undefined {
  const m = world.map;
  if (!m) return undefined;
  const fixed = m.tiles?.find((t) => t.building === buildingId);
  if (fixed) return { x: fixed.x, y: fixed.y };
  const b = state.map?.built?.[buildingId];
  return b ? { x: b.x, y: b.y } : undefined;
}

/**
 * Zones fermées : un joueur n'a accès qu'aux bâtiments de la zone où il se trouve.
 * Renvoie le refus à afficher, ou undefined si l'accès est libre.
 */
export function zoneDenied(world: WorldDef, state: WorldState, playerId: Id, buildingId: Id): string | undefined {
  const m = world.map;
  // Déplacements par salon vocal : on n'accède qu'aux lieux visibles d'où l'on est.
  if (m && salonsMode(world)) return salonDenied(world, state, playerId, buildingId);
  if (!m?.zones?.length) return nearDenied(world, state, playerId, buildingId);
  const bt = buildingTile(world, state, buildingId);
  if (!bt) return undefined;
  const bz = zoneAt(m, bt.x, bt.y);
  const pos = state.players[playerId]?.map?.pos;
  const here = pos ? parseKey(pos) : m.origin;
  const pz = zoneAt(m, here.x, here.y);
  if (!bz || bz.id === pz?.id) return nearDenied(world, state, playerId, buildingId);
  return `🧭 **Tu es loin d’ici.** Tu te trouves dans ${pz ? `${pz.emoji ?? ''} **${pz.name}**`.replace('  ', ' ') : 'une autre zone'} ; ce lieu est dans ${bz.emoji ?? ''} **${bz.name}**. Pour y retourner, repasse par la lisière ou le passage par où tu es venu·e.`.replace('dans  ', 'dans ');
}

/** Lieu « de près » trop loin du joueur : refus (undefined s'il est assez proche ou si la règle ne s'applique pas). */
function nearDenied(world: WorldDef, state: WorldState, playerId: Id, buildingId: Id): string | undefined {
  if (!isProximityBuilding(world, state, buildingId) || nearBuildings(world, state, playerId).includes(buildingId)) return undefined;
  const b = world.buildings.find((x) => x.id === buildingId);
  return `🧭 **Tu es trop loin de ${b?.name ?? 'ce lieu'}.** Approche-toi sur la carte (🧭 Explorer) : de près, son salon apparaît et s’ouvre.`;
}

/** Lieu d'arrivée d'une région (son salon vocal est celui de la région) : visible de toute la région. */
export const isRegionHub = (world: WorldDef, buildingId: Id) => !!world.map?.zones?.some((z) => z.building === buildingId);

/** Lieu « visible seulement de près » (map.nearRadius) : sur la carte, construit, pas un lieu d'arrivée de région. */
export function isProximityBuilding(world: WorldDef, state: WorldState, buildingId: Id): boolean {
  // Par salon vocal : chacun ne voit que ce qui est visible d'où il est, le lieu de départ compris (depuis une forêt,
  // on ne voit pas la Place). Sans serment, le lieu de départ reste ouvert à tous : c'est la porte d'entrée du jeu.
  if (salonsMode(world)) {
    if (buildingId === originBuilding(world) && !world.onboarding?.enabled) return false;
    return world.buildings.some((b) => b.id === buildingId) || !!state.map?.instances?.[buildingId];
  }
  if (world.map?.nearRadius === undefined || isRegionHub(world, buildingId)) return false;
  return !!buildingTile(world, state, buildingId);
}

/** Lieux « de près » à portée d'un joueur (même région, à nearRadius cases ou moins), construits. */
export function nearBuildings(world: WorldDef, state: WorldState, playerId: Id): Id[] {
  const m = world.map;
  if (m && salonsMode(world)) return visibleFor(world, state, playerId).filter((id) => isProximityBuilding(world, state, id));
  if (!m || m.nearRadius === undefined) return [];
  const pos = state.players[playerId]?.map?.pos;
  const here = pos ? parseKey(pos) : m.origin;
  const pz = m.zones?.length ? zoneAt(m, here.x, here.y)?.id : undefined;
  return world.buildings
    .filter((b) => isProximityBuilding(world, state, b.id) && !isUnbuilt(world, state, b.id))
    .filter((b) => {
      const t = buildingTile(world, state, b.id)!;
      if (m.zones?.length && zoneAt(m, t.x, t.y)?.id !== pz) return false;
      return Math.max(Math.abs(t.x - here.x), Math.abs(t.y - here.y)) <= m.nearRadius!;
    })
    .map((b) => b.id);
}

/** Région d'un bâtiment (sa case), ou undefined (hors carte, pas de zones). */
export function buildingZone(world: WorldDef, state: WorldState, buildingId: Id): Id | undefined {
  const m = world.map;
  if (!m?.zones?.length) return undefined;
  const t = buildingTile(world, state, buildingId);
  return t ? zoneAt(m, t.x, t.y)?.id : undefined;
}

/** Région où se trouve un joueur (case de départ s'il n'a pas bougé). */
export function playerZone(world: WorldDef, state: WorldState, playerId: Id): Id | undefined {
  const m = world.map;
  if (!m?.zones?.length) return undefined;
  const pos = state.players[playerId]?.map?.pos;
  const t = pos ? parseKey(pos) : m.origin;
  return zoneAt(m, t.x, t.y)?.id;
}

// ---------------------------------------------------------------------------
// État du joueur
// ---------------------------------------------------------------------------

export function playerMap(ctx: Ctx): PlayerMapState {
  const m = ctx.world.map!;
  const pm = (ctx.player.map ??= { seen: [] });
  const origin = tileKey(m.origin.x, m.origin.y);
  if (!pm.seen.includes(origin)) pm.seen.unshift(origin);
  return pm;
}

/** Lecture seule (rendu) : même chose sans rien écrire. */
export function readMap(ctx: Ctx): PlayerMapState {
  const m = ctx.world.map!;
  const pm = ctx.player.map ?? { seen: [] };
  const origin = tileKey(m.origin.x, m.origin.y);
  return pm.seen.includes(origin) ? pm : { ...pm, seen: [origin, ...pm.seen] };
}

/** Passage orienté utilisable : départ, arrivée (les passages à double sens donnent deux sens). */
export interface PassageEdge {
  def: PassageDef;
  from: TileRef;
  to: TileRef;
}
/** Passages connus de ce joueur, dans chaque sens praticable. */
function knownPassages(ctx: Ctx, pm: PlayerMapState): PassageEdge[] {
  const out: PassageEdge[] = [];
  for (const p of ctx.world.map!.passages ?? []) {
    if (p.hidden && !pm.passages?.includes(p.id)) continue;
    if (pm.seen.includes(tileKey(p.from.x, p.from.y))) out.push({ def: p, from: p.from, to: p.to });
    if (p.twoWay && pm.seen.includes(tileKey(p.to.x, p.to.y))) out.push({ def: p, from: p.to, to: p.from });
  }
  return out;
}

/**
 * Cases que ce joueur peut explorer : voisines d'une case connue franchissable, ou au bout d'un passage connu.
 * Avec `from` : seulement depuis cette case (là où il se trouve).
 */
export function frontier(ctx: Ctx, pm: PlayerMapState, from?: TileRef): TileRef[] {
  const m = ctx.world.map!;
  const seen = new Set(pm.seen);
  const out = new Map<TileKey, TileRef>();
  for (const k of from ? [tileKey(from.x, from.y)] : pm.seen) {
    const { x, y } = parseKey(k);
    if (isBlocked(m, x, y)) continue;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = x + dx;
      const ny = y + dy;
      const nk = tileKey(nx, ny);
      // On ne passe pas d'une zone à l'autre à pied : seulement par un passage.
      if (!inside(m, nx, ny) || seen.has(nk) || isBlocked(m, nx, ny) || !sameZone(m, { x, y }, { x: nx, y: ny })) continue;
      out.set(nk, { x: nx, y: ny });
    }
  }
  for (const p of knownPassages(ctx, pm)) {
    if (from && (p.from.x !== from.x || p.from.y !== from.y)) continue;
    const k = tileKey(p.to.x, p.to.y);
    if (!seen.has(k) && inside(m, p.to.x, p.to.y)) out.set(k, p.to);
  }
  return [...out.values()];
}

function travelSec(ctx: Ctx, from: TileRef, to: TileRef): number {
  return dist(from, to) * (ctx.world.map!.travelSecPerTile ?? 20);
}

export const fmt = (sec: number) => (sec >= 3600 ? `${Math.floor(sec / 3600)} h ${String(Math.round((sec % 3600) / 60)).padStart(2, '0')}` : sec >= 60 ? `${Math.round(sec / 60)} min` : `${Math.max(1, Math.round(sec))} s`);

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

function runAll(ctx: Ctx, actions: Action[] | undefined) {
  for (const a of actions ?? []) applyAction(ctx, a);
}

export function startExplore(ctx: Ctx, t: TileRef, travel?: number) {
  const pm = playerMap(ctx);
  if (pm.trip) throw new RuleError('Tu es déjà en route : attends d’arriver.');
  const here = position(ctx, pm);
  if (!frontier(ctx, pm, here).some((f) => f.x === t.x && f.y === t.y)) throw new RuleError('Tu ne peux pas aller par là d’ici.');
  const terrain = terrainAt(ctx.world.map!, t.x, t.y);
  runAll(ctx, terrain.exploreCosts);
  const sec = (travel ?? travelSec(ctx, here, t)) + (terrain.exploreSec ?? 60);
  pm.trip = { kind: 'explore', tile: tileKey(t.x, t.y), startedAt: ctx.now, endsAt: ctx.now + sec * 1000 };
  return `🧭 Tu pars vers l’inconnu. Retour dans ${fmt(sec)}.`;
}

/** Se rendre dans un lieu déjà connu (trajet seulement). */
export function startTravel(ctx: Ctx, t: TileRef, viaPassage?: number) {
  const pm = playerMap(ctx);
  if (pm.trip) throw new RuleError('Tu es déjà en route : attends d’arriver.');
  const k = tileKey(t.x, t.y);
  if (!pm.seen.includes(k)) throw new RuleError('Tu ne connais pas encore ce lieu.');
  const m = ctx.world.map!;
  if (isBlocked(m, t.x, t.y)) throw new RuleError('On ne peut pas aller là.');
  const here = position(ctx, pm);
  if (here.x === t.x && here.y === t.y) throw new RuleError('Tu y es déjà.');
  if (viaPassage === undefined && !sameZone(m, here, t)) throw new RuleError('Ce lieu est dans une autre zone : il faut repasser par un passage.');
  const sec = Math.max(5, viaPassage ?? travelSec(ctx, here, t));
  pm.trip = { kind: 'travel', tile: k, startedAt: ctx.now, endsAt: ctx.now + sec * 1000 };
  return `🚶 En route vers **${placeName(ctx, tileInfo(ctx, t.x, t.y))}**. Arrivée dans ${fmt(sec)}.`;
}

export function startInvestigate(ctx: Ctx, t: TileRef) {
  const pm = playerMap(ctx);
  const k = tileKey(t.x, t.y);
  if (pm.trip) throw new RuleError('Tu es déjà en route : attends d’arriver.');
  if (!pm.seen.includes(k)) throw new RuleError('Tu ne connais pas encore ce lieu.');
  const terrain = terrainAt(ctx.world.map!, t.x, t.y);
  if (!terrain.investigate) throw new RuleError('Il n’y a rien à fouiller ici.');
  const until = pm.cooldowns?.[k] ?? 0;
  if (until > ctx.now) throw new RuleError(`Tu as déjà fouillé ce lieu : reviens dans ${fmt((until - ctx.now) / 1000)}.`);
  runAll(ctx, terrain.investigate.costs);
  const sec = terrain.investigate.durationSec;
  pm.trip = { kind: 'investigate', tile: k, startedAt: ctx.now, endsAt: ctx.now + sec * 1000 };
  return `🔎 Tu fouilles les environs. Retour dans ${fmt(sec)}.`;
}

/** Retour d'expédition : la case est connue (exploration) ou fouillée (investigation). */
export function finishTrip(ctx: Ctx, random: () => number): string {
  const pm = playerMap(ctx);
  const trip = pm.trip;
  if (!trip) throw new RuleError('Tu n’es pas en expédition.');
  if (trip.endsAt > ctx.now) throw new RuleError(`Pas encore : retour dans ${fmt((trip.endsAt - ctx.now) / 1000)}.`);
  pm.trip = undefined;
  return resolveAt(ctx, pm, trip.kind, trip.tile, random);
}

/**
 * Change la position du joueur. S'il passe dans une autre région : événement player.zone (le bot lui donne le rôle
 * de la région et le déplace dans son salon vocal) ; renvoie la région quittée.
 */
export function moveTo(ctx: Ctx, pm: PlayerMapState, k: TileKey): { from?: ZoneDef; to?: ZoneDef } {
  const m = ctx.world.map!;
  const before = position(ctx, pm);
  const t = parseKey(k);
  pm.pos = k;
  pm.arrival = undefined;
  const from = zoneAt(m, before.x, before.y);
  const to = zoneAt(m, t.x, t.y);
  if (!to || from?.id === to.id) {
    pm.zoneSteps = (pm.zoneSteps ?? 0) + 1;
    return {};
  }
  pm.zoneSteps = 0;
  if (from) pm.zoneFrom = from.id;
  // Par salon vocal, le joueur reste dans son salon (celui de l'expédition) : pas de déplacement vers la région.
  if (!salonsMode(ctx.world)) ctx.events.push({ type: 'player.zone', player: ctx.playerId, zone: to.id, ...(from ? { from: from.id } : {}), ...(to.building ? { building: to.building } : {}) });
  questTag(ctx, `map:zone:${to.id}`);
  return { from, to };
}

/** Arrivée sur une case (exploration, trajet) ou fouille terminée : découverte, butin, rencontres. */
function resolveAt(ctx: Ctx, pm: PlayerMapState, kind: 'explore' | 'investigate' | 'travel', tile: TileKey, random: () => number, prefix: string[] = []): string {
  const m = ctx.world.map!;
  const t = parseKey(tile);
  const info = tileInfo(ctx, t.x, t.y);
  const before = ctx.changes.length;
  const lines: string[] = [...prefix];
  // Trouvailles : sac plein, on garde ce qui rentre, le reste est perdu (et dit).
  const prevOverflow = ctx.overflow;
  ctx.overflow = prevOverflow ?? 'drop';
  try {
    return resolveInner();
  } finally {
    ctx.overflow = prevOverflow;
  }
  function resolveInner(): string {
  if (kind !== 'investigate') moveTo(ctx, pm, tile);
  if (kind === 'travel') {
    lines.push(`🚶 Te voici : **${info.terrain.emoji} ${placeName(ctx, info)}**.`);
    const text = lines.join('\n');
    pm.last = { text, at: ctx.now };
    return text;
  }
  if (kind === 'explore') {
    if (!pm.seen.includes(tile)) pm.seen.push(tile);
    // Terres sauvages : la case vue entre dans le monde commun (elle ne changera plus).
    if (isWild(m, t.x, t.y)) {
      const ws = (ctx.state.map ??= {});
      if (!ws.wild?.[tile]) {
        (ws.wild ??= {})[tile] = info.terrain.id;
        questTag(ctx, 'map:wild');
      }
    }
    runAll(ctx, info.terrain.exploreActions);
    // À la marche, l'écran décrit déjà le lieu juste en dessous : pas de description en double.
    lines.push(`🧭 **Découverte : ${info.terrain.emoji} ${info.name ?? info.terrain.name}**${m.movement === 'marche' ? '' : ` (${relative(ctx, t)})`}.${info.terrain.description && m.movement !== 'marche' ? `\n*${info.terrain.description}*` : ''}`);
    if (info.building) lines.push(`🏠 On y trouve : **${ctx.world.buildings.find((b) => b.id === info.building)?.name ?? info.building}**.`);
    if (info.site) lines.push('🏗️ Un chantier est ouvert ici.');
    questTag(ctx, 'map:explore');
    questTag(ctx, `map:explore:${info.terrain.id}`);
  } else {
    const inv = info.terrain.investigate!;
    (pm.cooldowns ??= {})[tile] = ctx.now + inv.cooldownSec * 1000;
    runAll(ctx, inv.actions);
    for (const l of inv.loot ?? []) {
      if (random() * 100 >= l.chance) continue;
      const qty = l.min + Math.floor(random() * (l.max - l.min + 1));
      if (qty > 0) applyAction(ctx, { type: 'item.give', item: l.item, qty });
    }
    lines.push(`🔎 **${m.movement === 'marche' ? 'Tu fouilles' : 'Fouille terminée'} : ${info.terrain.emoji} ${placeName(ctx, info)}.**`);
    // Passages cachés au départ de cette case.
    for (const p of m.passages ?? []) {
      const atEnd = (p.from.x === t.x && p.from.y === t.y) || (p.twoWay && p.to.x === t.x && p.to.y === t.y);
      if (!p.hidden || !atEnd || pm.passages?.includes(p.id)) continue;
      if (!evaluate(ctx, p.when).ok || random() * 100 >= (p.chance ?? 25)) continue;
      (pm.passages ??= []).push(p.id);
      lines.push(pickText(ctx, p.text) || `${p.emoji ?? '🚪'} **Passage découvert : ${p.name}** ! Tu peux l’emprunter depuis ici.`);
      questTag(ctx, `map:passage:${p.id}`);
    }
    // Terres sauvages : un point de collecte caché ici (tiré une fois pour toutes) se révèle à la fouille.
    if (isWild(m, t.x, t.y) && !ctx.state.map?.spots?.[tile]) {
      const ws_ = wildSpotAt(m, t.x, t.y, info.terrain.id);
      const z = zoneAt(m, t.x, t.y);
      if (ws_ && discoverSpot(ctx, tile, ws_.def.id, `${ws_.def.name}${z ? ` (${z.name})` : ''}`, ws_.yield)) {
        ensureStock(ctx, tile, ws_.def.stock, random);
        lines.push(`${ws_.def.emoji ?? '📍'} **Découverte : ${ws_.def.name}** ! Rendement ${ws_.yield >= 1 ? '+' : '−'}${Math.round(Math.abs(ws_.yield - 1) * 100)} %. Ce lieu est désormais connu de tout le Royaume.`);
        ctx.events.push({ type: 'announce', text: `${ws_.def.emoji ?? '📍'} Une expédition a découvert **${ws_.def.name}** en terres inconnues (${z?.name ?? 'au loin'}).`, source: 'Carte' });
      }
    }
    // Points de collecte cachés sur cette case (placés à la main) : découverts pour tout le Royaume.
    for (const sp of m.spots ?? []) {
      if (!sp.hidden || sp.x !== t.x || sp.y !== t.y || ctx.state.map?.spots?.[tile]) continue;
      if (!evaluate(ctx, sp.when).ok || random() * 100 >= (sp.chance ?? 25)) continue;
      if (discoverSpot(ctx, tile, sp.id, sp.name)) {
        lines.push(`${sp.emoji ?? '📍'} **Découverte : ${sp.name}** ! Ce lieu est désormais connu de tout le Royaume.`);
        ctx.events.push({ type: 'announce', text: `${sp.emoji ?? '📍'} **${sp.name}** vient d’être découvert (${relative(ctx, t)}).`, source: 'Carte' });
      }
    }
    questTag(ctx, 'map:investigate');
    questTag(ctx, `map:investigate:${info.terrain.id}`);
  }
  // Rencontres et trésors.
  for (const e of info.terrain.encounters ?? []) {
    if (e.on !== kind) continue;
    const onceKey = `${tile}|${e.id}`;
    if (e.once && pm.once?.includes(onceKey)) continue;
    if (!evaluate(ctx, e.when).ok || random() * 100 >= e.chance) continue;
    if (e.once) (pm.once ??= []).push(onceKey);
    runAll(ctx, e.actions);
    lines.push(`${e.emoji ?? '✨'} **${e.name}** — ${pickText(ctx, e.text)}`);
    questTag(ctx, `map:encounter:${e.id}`);
  }
  const gains = describeChanges(ctx, ctx.changes.slice(before));
  if (gains) lines.push(gains);
  const text = lines.join('\n');
  pm.last = { text, at: ctx.now };
  return text;
  }
}

// ---------------------------------------------------------------------------
// Déplacement « marche » : à la première personne, instantané
// ---------------------------------------------------------------------------

const ORDER = ['n', 'e', 's', 'o'] as const;
type Facing = (typeof ORDER)[number];
export type Step = 'avant' | 'gauche' | 'droite' | 'arriere';
const turn = (d: Facing, k: number): Facing => ORDER[(ORDER.indexOf(d) + k + 4) % 4]!;
/** Direction (sur la carte) d'un pas relatif au regard. */
const stepDir = (f: Facing, s: Step): Facing => (s === 'avant' ? f : s === 'gauche' ? turn(f, -1) : s === 'droite' ? turn(f, 1) : turn(f, 2));
const CARDINAL: Record<Facing, string> = { n: 'le nord', e: 'l’est', s: 'le sud', o: 'l’ouest' };

// ---------------------------------------------------------------------------
// Marche qui prend du temps (map.stepSec, terrain.steps / stepSec) : pas à pas, fouille qui dure
// ---------------------------------------------------------------------------

/** La marche prend-elle du temps dans ce monde ? (sinon : déplacements instantanés, comme avant) */
export const timedWalk = (m: MapDef) => m.movement === 'marche' && ((m.stepSec ?? 0) > 0 || m.terrains.some((t) => (t.stepSec ?? 0) > 0 || (t.steps ?? 1) > 1));
const stepSecAt = (m: MapDef, at: TileRef) => terrainAt(m, at.x, at.y).stepSec ?? m.stepSec ?? 0;
/** Pas pour aller d'une case à la voisine : la moitié de chacune (une forêt est longue à traverser). */
const stepsBetween = (m: MapDef, a: TileRef, b: TileRef) => Math.max(1, Math.round(((terrainAt(m, a.x, a.y).steps ?? 1) + (terrainAt(m, b.x, b.y).steps ?? 1)) / 2));

/** Refuse si le joueur est encore en train de marcher ou de fouiller. */
export function notBusy(ctx: Ctx, pm: PlayerMapState) {
  const b = pm.busy;
  if (b && b.until > ctx.now) throw new RuleError(`⏳ ${b.text.replace(/…$/, '')} : encore ${fmt((b.until - ctx.now) / 1000)}.`);
}

/** Commence une attente (marche, fouille) ; sans durée, ce qui doit arriver arrive tout de suite. */
export function startBusy(ctx: Ctx, pm: PlayerMapState, sec: number, text: string, pending: WalkPending | undefined, random: () => number): string {
  if (sec <= 0) {
    if (!pending) return text;
    pm.busy = { until: ctx.now, since: ctx.now, text, pending, ...(pm.at ? { place: pm.at } : {}) };
    return settleWalk(ctx, pm, random) ?? text;
  }
  pm.busy = { until: ctx.now + Math.round(sec * 1000), since: ctx.now, text, ...(pending ? { pending } : {}), ...(pm.at ? { place: pm.at } : {}) };
  return ''; // le bandeau d'attente en haut de l'écran le dit déjà
}

/**
 * Au bout de l'attente : arrivée sur la case, passage de lisière, résultat de la fouille. Appelé au clic suivant
 * et par l'horloge du monde. Renvoie le récit (gardé aussi dans pm.result pour l'écran), ou undefined.
 */
export function settleWalk(ctx: Ctx, pm: PlayerMapState, random: () => number): string | undefined {
  const b = pm.busy;
  if (!b || b.until > ctx.now) return undefined;
  delete pm.busy;
  const p = b.pending;
  if (!p) return undefined;
  const m = ctx.world.map!;
  let text: string;
  const fresh = (p.type === 'move' || p.type === 'arrive') && !pm.seen.includes(p.to);
  if (p.type === 'search') text = resolveAt(ctx, pm, 'investigate', p.tile, random);
  else if (p.type === 'gather') text = resolveGather(ctx, pm, p.tile, random);
  else if (p.type === 'secret') text = resolveSecret(ctx, pm, p.tile, p.secret, random);
  else if (p.type === 'return') {
    moveTo(ctx, pm, p.to);
    if (!pm.seen.includes(p.to)) pm.seen.push(p.to);
    delete pm.expedition;
    const t = parseKey(p.to);
    const info = tileInfo(ctx, t.x, t.y);
    text = `🏕️ **De retour d’expédition** : ${info.terrain.emoji} ${placeName(ctx, info)}.`;
    pm.arrival = { text, at: ctx.now };
  }
  else if (p.type === 'arrive') text = `${p.prefix ? `${p.prefix}\n` : ''}${arrive(ctx, pm, parseKey(p.to), random)}`;
  else if (pm.seen.includes(p.to)) {
    moveTo(ctx, pm, p.to);
    const t = parseKey(p.to);
    const info = tileInfo(ctx, t.x, t.y);
    text = `👣 ${info.terrain.emoji} **${placeName(ctx, info)}**`;
    pm.last = { text, at: ctx.now };
  } else {
    const t = parseKey(p.to);
    runAll(ctx, terrainAt(m, t.x, t.y).exploreCosts);
    text = resolveAt(ctx, pm, 'explore', p.to, random);
  }
  // En expédition : rencontres en chemin, et le but quand on l'atteint.
  if ((p.type === 'move' || p.type === 'arrive') && pm.expedition) {
    const extra = expeditionStep(ctx, pm, fresh, random);
    if (extra) text = `${text}\n${extra}`;
  }
  pm.result = { text, at: ctx.now, ...(b.place ? { place: b.place } : {}) };
  return text;
}

/** Avancer ou reculer d'un pas (reculer garde le regard) ; gauche et droite font seulement tourner, sur place. */
export function walk(ctx: Ctx, s: Step, random: () => number): string {
  const m = ctx.world.map!;
  const pm = playerMap(ctx);
  if (pm.trip) throw new RuleError('Tu es déjà en route : attends d’arriver.');
  notBusy(ctx, pm);
  const facing = pm.facing ?? 'n';
  if (s === 'gauche' || s === 'droite') {
    pm.facing = stepDir(facing, s);
    return '';
  }
  const d = stepDir(facing, s);
  const here = position(ctx, pm);
  const t = { x: here.x + DIRS[d].dx, y: here.y + DIRS[d].dy };
  if (!inside(m, t.x, t.y)) throw new RuleError('🌫️ C’est le bout du Royaume : impossible d’aller plus loin.');
  const terrain = terrainAt(m, t.x, t.y);
  if (isBlocked(m, t.x, t.y)) throw new RuleError(`${terrain.emoji} ${terrain.name} : impossible de passer par là.`);
  if (!sameZone(m, here, t)) {
    const z = zoneAt(m, t.x, t.y);
    throw new RuleError(`${z?.emoji ?? '🗺️'} Tu arrives à la lisière de **${z?.name ?? 'une autre région'}** : utilise le bouton pour y aller.`);
  }
  if (s !== 'arriere') pm.facing = d;
  const k = tileKey(t.x, t.y);
  if (timedWalk(m)) {
    // Pas à pas : on ne quitte la case qu'au dernier pas ; changer de direction recommence le chemin.
    const need = stepsBetween(m, here, t);
    if (pm.stride?.to !== k) pm.stride = { to: k, done: 0, need };
    pm.stride.done += 1;
    const herein = terrainAt(m, here.x, here.y);
    const target = pm.seen.includes(k) ? placeName(ctx, tileInfo(ctx, t.x, t.y)) : `l’inconnu (${terrain.emoji} ${terrain.name})`;
    if (pm.stride.done < pm.stride.need) return startBusy(ctx, pm, stepSecAt(m, here), `🚶 Tu avances ${herein.id === 'foret' || herein.id === 'marais' ? 'péniblement ' : ''}vers ${target}…`, undefined, random);
    delete pm.stride;
    return startBusy(ctx, pm, stepSecAt(m, here), `🚶 Encore quelques pas vers ${target}…`, { type: 'move', to: k }, random);
  }
  const fresh = !pm.seen.includes(k);
  let text: string;
  if (!fresh) {
    moveTo(ctx, pm, k);
    const info = tileInfo(ctx, t.x, t.y);
    text = `👣 ${info.terrain.emoji} **${placeName(ctx, info)}**`;
    pm.last = { text, at: ctx.now };
  } else {
    runAll(ctx, terrain.exploreCosts);
    text = resolveAt(ctx, pm, 'explore', k, random);
  }
  const extra = pm.expedition ? expeditionStep(ctx, pm, fresh, random) : '';
  return extra ? `${text}\n${extra}` : text;
}

/** Régions voisines atteignables à pied depuis ici (lisières), dans l'ordre devant, gauche, droite, derrière. */
export function borders(ctx: Ctx, pm: PlayerMapState): { zone: ZoneDef; to: TileRef; dir: Facing }[] {
  const m = ctx.world.map!;
  if (!m.zones?.length) return [];
  const here = position(ctx, pm);
  const f = pm.facing ?? 'n';
  const out: { zone: ZoneDef; to: TileRef; dir: Facing }[] = [];
  for (const s of ['avant', 'gauche', 'droite', 'arriere'] as Step[]) {
    const d = stepDir(f, s);
    const t = { x: here.x + DIRS[d].dx, y: here.y + DIRS[d].dy };
    if (!inside(m, t.x, t.y) || isBlocked(m, t.x, t.y) || sameZone(m, here, t)) continue;
    const z = zoneAt(m, t.x, t.y);
    if (z && !out.some((o) => o.zone.id === z.id)) out.push({ zone: z, to: t, dir: d });
  }
  return out;
}

/** Texte du bouton pour passer d'une région à l'autre. */
export function borderLabel(m: MapDef, from: ZoneDef | undefined, to: ZoneDef): string {
  return (from?.exitLabel || to.enterLabel || `Aller vers ${to.name}`).slice(0, 80);
}

/** Arrivée dans une autre région (lisière ou passage) : texte d'accueil, « tourné en rond » si l'on revient d'où l'on venait. */
function arrive(ctx: Ctx, pm: PlayerMapState, to: TileRef, random: () => number): string {
  const m = ctx.world.map!;
  const here = position(ctx, pm);
  const from = zoneAt(m, here.x, here.y);
  const z = zoneAt(m, to.x, to.y);
  const back = !!z && !!from && pm.zoneFrom === z.id && (pm.zoneSteps ?? 0) >= 3;
  const hub = z?.building ? ctx.world.buildings.find((b) => b.id === z.building) : undefined;
  const head = !z || z.id === from?.id
    ? []
    : back
      ? [`🔄 **Tu as tourné en rond !** Te revoilà : ${z.emoji ?? ''} **${hub?.name ?? z.name}**.`.replace(':  ', ': ')]
      : [`${z.emoji ?? '🗺️'} **${z.name}**${z.description ? `\n*${z.description}*` : ''}`];
  const k = tileKey(to.x, to.y);
  let text: string;
  if (pm.seen.includes(k)) {
    moveTo(ctx, pm, k);
    const info = tileInfo(ctx, to.x, to.y);
    text = [...head, `👣 ${info.terrain.emoji} **${placeName(ctx, info)}**`].join('\n');
    pm.last = { text, at: ctx.now };
  } else {
    runAll(ctx, terrainAt(m, to.x, to.y).exploreCosts);
    text = resolveAt(ctx, pm, 'explore', k, random, head);
  }
  // Le joueur change de salon : le récit l'attend en haut de l'écran du salon de la région.
  if (head.length) pm.arrival = { text, at: ctx.now };
  return text;
}

/**
 * Migration douce (la carte a changé à la publication) : un joueur resté sur une case qui n'existe plus, ou devenue
 * infranchissable, revient à la case de départ (le village). Rien d'autre ne change (inventaire, découvertes…).
 * Renvoie le nombre de joueurs replacés.
 */
export function repairPositions(world: WorldDef, state: WorldState): number {
  const m = world.map;
  if (!m) return 0;
  let n = 0;
  for (const p of Object.values(state.players)) {
    const pm = p.map;
    if (!pm?.pos) continue;
    const t = parseKey(pm.pos);
    if (inside(m, t.x, t.y) && !isBlocked(m, t.x, t.y)) continue;
    pm.pos = tileKey(m.origin.x, m.origin.y);
    delete pm.busy;
    delete pm.stride;
    delete pm.expedition;
    delete pm.trip;
    n++;
  }
  return n;
}

/** Studio (secours) : replacer un joueur sur une case (connue d'office) ; s'il change de région, le bot suit. */
export function placePlayer(ctx: Ctx, x: number, y: number): string {
  const m = ctx.world.map!;
  if (!inside(m, x, y)) throw new RuleError('Case hors de la carte.');
  if (isBlocked(m, x, y)) throw new RuleError('Case infranchissable : on ne peut pas y placer un joueur.');
  const pm = playerMap(ctx);
  pm.trip = undefined;
  const k = tileKey(x, y);
  if (!pm.seen.includes(k)) pm.seen.push(k);
  const { to } = moveTo(ctx, pm, k);
  const info = tileInfo(ctx, x, y);
  return `placé·e sur ${isWild(m, x, y) ? `${x},${y} (terres sauvages)` : coord(x, y)} (${placeName(ctx, info)})${to ? `, région ${to.name}` : ''}`;
}

/** Passer la lisière vers une région voisine. */
export function crossBorder(ctx: Ctx, zoneId: Id, random: () => number): string {
  const pm = playerMap(ctx);
  if (pm.trip) throw new RuleError('Tu es déjà en route : attends d’arriver.');
  notBusy(ctx, pm);
  const b = borders(ctx, pm).find((x) => x.zone.id === zoneId);
  if (!b) throw new RuleError('Cette région n’est pas à côté d’ici.');
  pm.facing = b.dir;
  if (timedWalk(ctx.world.map!)) return borderWalk(ctx, pm, b.to, random);
  return arrive(ctx, pm, b.to, random);
}

/** Passer la lisière dans une direction (relative au regard). */
export function crossToward(ctx: Ctx, s: Step, random: () => number): string {
  const m = ctx.world.map!;
  const pm = playerMap(ctx);
  if (pm.trip) throw new RuleError('Tu es déjà en route : attends d’arriver.');
  const d = stepDir(pm.facing ?? 'n', s);
  const here = position(ctx, pm);
  const t = { x: here.x + DIRS[d].dx, y: here.y + DIRS[d].dy };
  if (!inside(m, t.x, t.y) || isBlocked(m, t.x, t.y) || sameZone(m, here, t) || !zoneAt(m, t.x, t.y)) throw new RuleError('Il n’y a pas de lisière par là.');
  notBusy(ctx, pm);
  pm.facing = d;
  if (timedWalk(m)) return borderWalk(ctx, pm, t, random);
  return arrive(ctx, pm, t, random);
}

/** Passer une lisière à pied : toute la traversée d'une case d'un coup (on change de région). */
function borderWalk(ctx: Ctx, pm: PlayerMapState, to: TileRef, random: () => number): string {
  const m = ctx.world.map!;
  const here = position(ctx, pm);
  delete pm.stride;
  const z = zoneAt(m, to.x, to.y);
  return startBusy(ctx, pm, stepSecAt(m, here) * stepsBetween(m, here, to), `🚶 Tu marches vers ${z?.emoji ?? ''} ${z?.name ?? 'la région voisine'}…`.replace('  ', ' '), { type: 'arrive', to: tileKey(to.x, to.y) }, random);
}

/** Fouiller tout de suite (déplacement « marche »). */
export function searchNow(ctx: Ctx, random: () => number): string {
  const pm = playerMap(ctx);
  const here = position(ctx, pm);
  const k = tileKey(here.x, here.y);
  const terrain = terrainAt(ctx.world.map!, here.x, here.y);
  if (!terrain.investigate) throw new RuleError('Il n’y a rien à fouiller ici.');
  const until = pm.cooldowns?.[k] ?? 0;
  if (until > ctx.now) throw new RuleError(`Tu as déjà fouillé ici : reviens dans ${fmt((until - ctx.now) / 1000)}.`);
  notBusy(ctx, pm);
  runAll(ctx, terrain.investigate.costs);
  // La fouille dure (investigate.durationSec) quand la marche prend du temps : on attend sur place.
  if (timedWalk(ctx.world.map!) && terrain.investigate.durationSec > 0) return startBusy(ctx, pm, terrain.investigate.durationSec, '🔎 Tu fouilles les environs…', { type: 'search', tile: k }, random);
  return resolveAt(ctx, pm, 'investigate', k, random);
}

export function openSite(ctx: Ctx, t: TileRef, planId: Id): string {
  const m = ctx.world.map!;
  const pm = playerMap(ctx);
  const k = tileKey(t.x, t.y);
  if (!pm.seen.includes(k)) throw new RuleError('Tu ne connais pas encore cette case.');
  const info = tileInfo(ctx, t.x, t.y);
  const plan = m.plans?.find((p) => p.building === planId);
  if (!plan) throw new RuleError('Plan inconnu.');
  if (!canPlanHere(ctx, plan, info)) throw new RuleError('On ne peut pas bâtir cela ici.');
  const zid = zoneAt(m, t.x, t.y)?.id;
  if (plan.zones?.length && !(zid && plan.zones.includes(zid))) throw new RuleError('Ce bâtiment se bâtit dans une autre région.');
  const can = evaluate(ctx, plan.when);
  if (!can.ok) throw new RuleError(`📜 Pas encore : ${can.reason}.`);
  if (!planInHand(ctx, plan)) throw new RuleError(`📜 Il te faut ${itemName(ctx.world, plan.item!)} pour ouvrir ce chantier.`);
  if (info.building || info.site) throw new RuleError('Cet emplacement est déjà occupé.');
  const ws = (ctx.state.map ??= {});
  // Un bâtiment unique n'a qu'un chantier et qu'un exemplaire ; un modèle reproductible, autant que d'emplacements.
  if (!isTemplate(ctx.world, plan.building)) {
    if (ws.built?.[plan.building]) throw new RuleError('Ce bâtiment existe déjà dans le Royaume.');
    if (Object.values(ws.sites ?? {}).some((s) => s.plan === plan.building)) throw new RuleError('Un chantier pour ce bâtiment est déjà ouvert ailleurs.');
  }
  (ws.sites ??= {})[k] = { plan: plan.building, progress: {}, by: ctx.playerId, startedAt: ctx.now, contributors: {} };
  // Le plan sert au chantier : il quitte le sac.
  if (plan.item) applyAction(ctx, { type: 'item.take', item: plan.item, qty: 1 });
  questTag(ctx, 'map:site');
  const name = ctx.world.buildings.find((b) => b.id === plan.building)?.name ?? plan.building;
  ctx.events.push({ type: 'announce', text: `🏗️ Un chantier s’ouvre : **${name}** (${relative(ctx, t)}). Tout le monde peut y livrer des matériaux.`, source: 'Carte' });
  return `🏗️ Chantier ouvert : **${name}**.${plan.item ? ` Tu as utilisé ${itemName(ctx.world, plan.item)}.` : ''} Tout le monde peut maintenant y livrer des matériaux.`;
}

/** Le joueur a-t-il le plan en main ? (PlanDef.item : le parchemin à avoir sur soi pour voir et ouvrir ce chantier.) */
export function planInHand(ctx: Ctx, plan: PlanDef): boolean {
  return !plan.item || (ctx.player.items[plan.item] ?? 0) > 0;
}

/**
 * Ce plan peut-il s'élever sur cette case ? Sur un point de collecte qui le permet (SpotDef.plans), quel que soit
 * le terrain ; sinon sur un terrain constructible qu'il accepte (pas pour un plan réservé aux points de collecte).
 */
export function canPlanHere(ctx: Ctx, plan: PlanDef, info: TileInfo): boolean {
  if (plan.at?.length) return plan.at.some((t) => t.x === info.x && t.y === info.y);
  const spot = spotAt(ctx.world, ctx.state, info.key);
  if (spot?.def.plans?.includes(plan.building)) return true;
  if (plan.atSpots) return false;
  return !!info.terrain.buildable && plan.terrains.includes(info.terrain.id);
}

export const remaining = (plan: PlanDef, progress: Record<Id, number>) =>
  Object.entries(plan.costs)
    .map(([item, need]) => ({ item, need, have: progress[item] ?? 0 }))
    .filter((x) => x.have < x.need);

/** Applique des actions n fois, en une seule fois quand c'est possible (gains additionnés : un seul message). */
export function applyTimes(ctx: Ctx, actions: Action[] | undefined, n: number) {
  if (n <= 0) return;
  for (const a of actions ?? []) {
    if (a.type === 'stat.add') applyAction(ctx, { ...a, amount: a.amount * n });
    else if (a.type === 'item.give') applyAction(ctx, { ...a, qty: a.qty * n });
    else for (let i = 0; i < n; i++) applyAction(ctx, a);
  }
}

/** Réserve commune où l'on peut puiser pour les chantiers (map.reserve). */
export function reserveStock(ctx: Ctx): Record<Id, number> | undefined {
  const r = ctx.world.map?.reserve;
  return r ? (ctx.state.inventories[scopeKey(r.building, r.inventory)] ??= {}) : undefined;
}

/** Livrer au chantier, de son sac ou (fromReserve) de la réserve du village. */
export function deliverSite(ctx: Ctx, t: TileRef, item: Id, fromReserve = false): string {
  const m = ctx.world.map!;
  const k = tileKey(t.x, t.y);
  const site = ctx.state.map?.sites?.[k];
  if (!site) throw new RuleError('Il n’y a pas de chantier ici.');
  const plan = m.plans!.find((p) => p.building === site.plan)!;
  const left = remaining(plan, site.progress).find((x) => x.item === item);
  if (!left) throw new RuleError('Ce matériau n’est plus attendu sur ce chantier.');
  const reserve = fromReserve ? reserveStock(ctx) : undefined;
  if (fromReserve && !reserve) throw new RuleError('Il n’y a pas de réserve commune.');
  const stock = reserve ?? ctx.player.items;
  const qty = Math.min(stock[item] ?? 0, left.need - left.have);
  if (qty <= 0) throw new RuleError(fromReserve ? `La réserve n’a plus de ${itemName(ctx.world, item)}.` : `Tu n’as pas de ${itemName(ctx.world, item)}.`);
  const before = ctx.changes.length;
  if (reserve) {
    reserve[item] = (reserve[item] ?? 0) - qty;
    if (!reserve[item]) delete reserve[item];
  } else applyAction(ctx, { type: 'item.take', item, qty });
  site.progress[item] = left.have + qty;
  site.contributors[ctx.playerId] = (site.contributors[ctx.playerId] ?? 0) + qty;
  questTag(ctx, 'map:deliver', qty);
  // Gains de celui qui livre, par matériau (pas pour ce qui vient de la réserve commune).
  if (!reserve) applyTimes(ctx, m.deliverRewards, qty);
  const gains = describeChanges(ctx, ctx.changes.slice(before).filter((c) => !(c.kind === 'item' && c.item === item && c.delta < 0)));
  const name = ctx.world.buildings.find((b) => b.id === plan.building)?.name ?? plan.building;
  if (remaining(plan, site.progress).length) return `📦 ${reserve ? 'Tu puises dans la réserve et livres' : 'Tu livres'} ${qty} × ${itemName(ctx.world, item)} au chantier : **${name}**.${gains ? `\n${gains}` : ''}`;
  // Dernière livraison : le bâtiment existe.
  delete ctx.state.map!.sites![k];
  const built = finishBuilding(ctx, plan, t, ctx.playerId);
  runAll(ctx, plan.onBuilt);
  checkRoyal(ctx);
  return `🎉 Dernière pierre posée : **${built.name}** est construit !${gains ? `\n${gains}` : ''}`;
}

/**
 * Le bâtiment d'un plan existe : un bâtiment unique prend sa place ; un modèle reproductible donne une nouvelle
 * instance (nommée d'après l'endroit). Annonce, repères de quêtes et événement pour le bot (création des salons).
 */
export function finishBuilding(ctx: Ctx, plan: PlanDef, t: TileRef, by: Id): { id: Id; name: string } {
  const ws = (ctx.state.map ??= {});
  const tpl = ctx.world.buildings.find((b) => b.id === plan.building);
  let id = plan.building;
  let name = tpl?.name ?? plan.building;
  if (tpl?.repeatable) {
    id = newInstanceId(ctx.state, tpl.id);
    const k = tileKey(t.x, t.y);
    const spot = spotAt(ctx.world, ctx.state, k);
    const where = spot?.name ?? m_tileName(ctx, t) ?? zoneAt(ctx.world.map!, t.x, t.y)?.name;
    name = where ? `${tpl.name} — ${where}` : tpl.name;
    const taken = (n: string) => Object.values(ws.instances ?? {}).some((i) => i.name === n) || ctx.world.buildings.some((b) => b.name === n);
    for (let i = 2; taken(name); i++) name = `${tpl.name} — ${where ?? ''} ${i}`.replace(' —  ', ' — ');
    const place = tileInfo(ctx, t.x, t.y).place;
    (ws.instances ??= {})[id] = { template: tpl.id, name, at: ctx.now, by, ...(spot ? { spot: k } : {}), ...(place ? { place } : {}) };
    syncBuilding(instanceDef(tpl, id, name, spot ? k : undefined), ctx.state);
  }
  (ws.built ??= {})[id] = { x: t.x, y: t.y, by, at: ctx.now };
  questTag(ctx, `map:build:${plan.building}`);
  if (id !== plan.building) questTag(ctx, `map:build:${id}`);
  ctx.events.push({ type: 'building.built', building: id, x: t.x, y: t.y });
  ctx.events.push({ type: 'announce', text: `🎉 **${name}** est construit (${relative(ctx, t)}) ! Ses salons ouvrent.`, source: 'Carte' });
  return { id, name };
}

const m_tileName = (ctx: Ctx, t: TileRef) => ctx.world.map!.tiles?.find((x) => x.x === t.x && x.y === t.y)?.name;

// ---------------------------------------------------------------------------
// Livre du village
// ---------------------------------------------------------------------------

export function addBookEntry(ctx: Ctx, t: TileRef, title: string, body: string, authorName: string): string {
  const m = ctx.world.map!;
  const pm = playerMap(ctx);
  if (!pm.seen.includes(tileKey(t.x, t.y))) throw new RuleError('Tu ne peux décrire qu’un lieu que tu as exploré.');
  const name = title.trim().slice(0, 60);
  const text = body.trim().slice(0, 600);
  if (!name || !text) throw new RuleError('Il faut un nom de lieu et des indications.');
  const ws = (ctx.state.map ??= {});
  const book = (ws.book ??= []);
  const max = m.book?.maxEntries ?? 300;
  if (book.length >= max) book.shift();
  const entry: BookEntry = { id: `bk${ctx.now.toString(36)}${book.length}`, x: t.x, y: t.y, title: name, text, author: ctx.playerId, authorName, at: ctx.now };
  book.push(entry);
  questTag(ctx, 'map:book');
  return `📖 Ta page est écrite dans le Livre du village : **${name}**.`;
}

export function removeBookEntry(ctx: Ctx, id: Id, asAdmin = false) {
  const book = ctx.state.map?.book ?? [];
  const i = book.findIndex((e) => e.id === id && (asAdmin || e.author === ctx.playerId));
  if (i < 0) throw new RuleError('Entrée introuvable.');
  book.splice(i, 1);
}

// ---------------------------------------------------------------------------
// Rendu (aucune carte dans Discord : on voit là où l'on est, on avance à la boussole)
// ---------------------------------------------------------------------------

export interface MapEnv {
  ctx: Ctx;
  id(verb: string, arg?: string): string;
  ui<T extends object>(key: string, init: () => T): T;
  wake(at: number): void;
  random(): number;
}

/** Demande de saisie de texte (fenêtre Discord). */
export interface ModalRequest {
  verb: string;
  arg?: string;
  title: string;
  fields: { id: string; label: string; style?: 'short' | 'paragraph'; min?: number; max?: number; required?: boolean; value?: string; placeholder?: string }[];
}

const text = (content: string) => ({ type: 'text' as const, content });
const button = (customId: string, label: string, style: RButton['style'] = 'secondary', emoji?: string, disabled?: boolean): RButton => ({ type: 'button', customId, label, style, emoji, ...(disabled ? { disabled } : {}) });

const DIRS = { n: { dx: 0, dy: -1, label: 'Nord', emoji: '⬆️' }, s: { dx: 0, dy: 1, label: 'Sud', emoji: '⬇️' }, e: { dx: 1, dy: 0, label: 'Est', emoji: '➡️' }, o: { dx: -1, dy: 0, label: 'Ouest', emoji: '⬅️' } } as const;
type Dir = keyof typeof DIRS;

/** Position d'un lieu par rapport à la case de départ, en mots (« 2 au nord et 1 à l’est de la Place »). */
export function relative(ctx: Ctx, t: TileRef): string {
  const m = ctx.world.map!;
  // Repère : le point d'arrivée de la zone (ou la case de départ).
  const zone = zoneAt(m, t.x, t.y);
  const o = zone?.home ?? (zone && !sameZone(m, zone.areas[0]!, m.origin) ? { x: zone.areas[0]!.x, y: zone.areas[0]!.y } : m.origin);
  const fixedO = m.tiles?.find((x) => x.x === o.x && x.y === o.y);
  const originName = fixedO?.name ?? (fixedO?.building ? ctx.world.buildings.find((b) => b.id === fixedO.building)?.name : undefined) ?? 'départ';
  const parts: string[] = [];
  if (t.y < o.y) parts.push(`${o.y - t.y} au nord`);
  if (t.y > o.y) parts.push(`${t.y - o.y} au sud`);
  if (t.x > o.x) parts.push(`${t.x - o.x} à l’est`);
  if (t.x < o.x) parts.push(`${o.x - t.x} à l’ouest`);
  return parts.length ? `${parts.join(' et ')} de ${originName === 'départ' ? 'la case de départ' : originName}` : originName;
}

/** Position actuelle du joueur (case de départ par défaut). */
export const position = (ctx: Ctx, pm: PlayerMapState): TileRef => (pm.pos ? parseKey(pm.pos) : ctx.world.map!.origin);

export const placeName = (ctx: Ctx, info: TileInfo) => info.name ?? (info.building ? ctx.world.buildings.find((b) => b.id === info.building)?.name : undefined) ?? info.terrain.name;

/**
 * Bandeau d'attente (marche, fouille, récolte) avec sa barre, ou le dernier résultat ; `waiting` : boutons à griser.
 */
export function busyBanner(env: MapEnv, pm: PlayerMapState, accent?: number, skipResultAt?: number): { rows: RTopLevel[]; waiting: boolean } {
  const { ctx } = env;
  const busy = pm.busy;
  // Attente finie mais pas encore réglée par l'horloge : les boutons redeviennent cliquables (le clic la règle d'abord).
  const waiting = !!busy && busy.until > ctx.now;
  const rows: RTopLevel[] = [];
  // Le résultat d'une récolte faite dans un autre lieu ne s'affiche pas ici (déplacements par salon vocal).
  const elsewhere = (place?: string) => !!place && !!pm.at && place !== pm.at;
  if (busy) {
    if (busy.until > ctx.now) {
      env.wake(busy.until);
      const total = Math.max(1, busy.until - busy.since);
      const done = Math.min(10, Math.max(0, Math.round(((ctx.now - busy.since) / total) * 10)));
      rows.push({ type: 'container', accent, children: [text(`${busy.text}\n\`${'▰'.repeat(done)}${'▱'.repeat(10 - done)}\` encore **${fmt((busy.until - ctx.now) / 1000)}**`)] });
    } else {
      env.wake(ctx.now + 2000);
      rows.push({ type: 'container', accent, children: [text(`${busy.text.replace(/…$/, '')}… ✅`)] });
    }
  } else if (pm.result && !elsewhere(pm.result.place) && ctx.now - pm.result.at < 90_000 && skipResultAt !== pm.result.at) rows.push({ type: 'container', accent, children: [text(pm.result.text.slice(0, 1200))] });
  return { rows, waiting };
}

export function renderMap(env: MapEnv, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const m = ctx.world.map;
  if (!m) return [text('🧭 Aucune carte n’est définie pour ce monde.')];
  if (m.movement === 'marche' && !ctx.player.map?.trip) return renderWalk(env, accent);
  const pm = readMap(ctx);
  const here = position(ctx, pm);
  const info = tileInfo(ctx, here.x, here.y);
  const trip = pm.trip;
  if (trip && trip.endsAt > ctx.now) env.wake(trip.endsAt);
  const out: RTopLevel[] = [];

  const bHere = info.building ? ctx.world.buildings.find((b) => b.id === info.building) : undefined;
  const atOrigin = here.x === m.origin.x && here.y === m.origin.y;
  const zone = zoneAt(m, here.x, here.y);
  const where = atOrigin ? 'Ton point de départ' : relative(ctx, here);
  const lines = [`### ${bHere?.emoji ?? info.terrain.emoji} ${placeName(ctx, info)}`, `-# ${zone ? `${zone.emoji ?? '🗺️'} ${zone.name} · ` : ''}${where} · tu connais ${pm.seen.length} lieu${pm.seen.length > 1 ? 'x' : ''}`];
  const desc = info.description ?? info.terrain.description;
  if (desc) lines.push(`*${desc}*`);
  if (bHere && bHere.name !== placeName(ctx, info)) lines.push(`🏠 **${bHere.name}** se trouve ici.`);
  const passages = knownPassages(ctx, pm).filter((p) => p.from.x === here.x && p.from.y === here.y);
  for (const p of passages) {
    const dest = zoneAt(m, p.to.x, p.to.y);
    lines.push(`${p.def.emoji ?? '🚪'} **${p.def.name}** part d’ici${dest && dest !== zone ? ` vers ${dest.emoji ?? ''} ${dest.name}`.replace('  ', ' ') : ''}.`);
  }
  // Ce que l'on aperçoit autour.
  const around = (Object.keys(DIRS) as Dir[]).flatMap((d) => {
    const nx = here.x + DIRS[d].dx;
    const ny = here.y + DIRS[d].dy;
    if (!inside(m, nx, ny)) return [`${DIRS[d].emoji} ${DIRS[d].label} : le bout du Royaume`];
    const k = tileKey(nx, ny);
    const t = tileInfo(ctx, nx, ny);
    if (isBlocked(m, nx, ny) || !sameZone(m, here, { x: nx, y: ny })) return [`${DIRS[d].emoji} ${DIRS[d].label} : ${t.terrain.emoji} ${t.terrain.name} (infranchissable)`];
    if (pm.seen.includes(k)) return [`${DIRS[d].emoji} ${DIRS[d].label} : ${t.terrain.emoji} ${placeName(ctx, t)}`];
    return [`${DIRS[d].emoji} ${DIRS[d].label} : ❔ inconnu`];
  });
  lines.push('', ...around);
  // Chantier.
  const plan = info.site ? m.plans?.find((p) => p.building === info.site!.plan) : undefined;
  if (info.site && plan) {
    const name = ctx.world.buildings.find((b) => b.id === plan.building)?.name ?? plan.building;
    lines.push('', `🏗️ **Chantier : ${name}**`, ...Object.entries(plan.costs).map(([item, need]) => `${(info.site!.progress[item] ?? 0) >= need ? '✅' : '▫️'} ${itemName(ctx.world, item)} : ${Math.min(info.site!.progress[item] ?? 0, need)}/${need}`));
  }
  const inv = info.terrain.investigate;
  const until = pm.cooldowns?.[info.key] ?? 0;
  if (until > ctx.now) env.wake(until);
  const box: RContainer = { type: 'container', accent, children: [text(lines.join('\n'))] };
  if (trip) {
    const dest = parseKey(trip.tile);
    const dInfo = tileInfo(ctx, dest.x, dest.y);
    const what = trip.kind === 'explore' ? 'en exploration' : trip.kind === 'travel' ? `en route vers ${placeName(ctx, dInfo)}` : 'en train de fouiller les environs';
    box.children.push(
      trip.endsAt > ctx.now
        ? text(`🧭 **Tu es ${what}** · retour dans ${fmt((trip.endsAt - ctx.now) / 1000)}`)
        : { type: 'section', texts: [text(trip.kind === 'travel' ? `🚶 **Tu es arrivé·e.**` : `🎒 **Tu es de retour** : raconte ce que tu as trouvé.`)], accessory: button(env.id('back'), trip.kind === 'travel' ? 'Arriver' : 'Rentrer', 'success', '🎒') },
    );
  }
  out.push(box);
  if (trip) return out;

  // Boussole : explorer l'inconnu ou aller vers un lieu connu voisin.
  const front = new Set(frontier(ctx, pm, here).map((t) => tileKey(t.x, t.y)));
  out.push({
    type: 'row',
    items: (['n', 'o', 'e', 's'] as Dir[]).map((d) => {
      const nx = here.x + DIRS[d].dx;
      const ny = here.y + DIRS[d].dy;
      const k = tileKey(nx, ny);
      const known = pm.seen.includes(k);
      const can = front.has(k) || (known && inside(m, nx, ny) && !isBlocked(m, nx, ny) && sameZone(m, here, { x: nx, y: ny }));
      return button(env.id('go', d), `${known ? 'Aller' : 'Explorer'} : ${DIRS[d].label}`, known ? 'secondary' : 'primary', DIRS[d].emoji, !can);
    }),
  });
  const actions: RButton[] = [];
  if (inv) actions.push(button(env.id('investigate'), until > ctx.now ? `Fouillé (${fmt((until - ctx.now) / 1000)})` : 'Fouiller les environs', 'primary', '🔎', until > ctx.now));
  for (const p of passages.slice(0, 2)) actions.push(button(env.id('passage', p.def.id), `Emprunter : ${p.def.name}`.slice(0, 80), 'secondary', p.def.emoji ?? '🚪'));
  if (m.book) actions.push(button(env.id('write', info.key), 'Décrire ce lieu', 'secondary', '✍️'));
  if (actions.length) out.push({ type: 'row', items: actions.slice(0, 5) });
  // Se rendre dans un lieu connu.
  const known = pm.seen
    .map(parseKey)
    .filter((t) => (t.x !== here.x || t.y !== here.y) && !isBlocked(m, t.x, t.y) && sameZone(m, here, t))
    .sort((a, b) => dist(a, here) - dist(b, here))
    .slice(0, 25);
  if (known.length)
    out.push({
      type: 'row',
      items: [
        {
          type: 'select',
          customId: env.id('travel'),
          placeholder: '🚶 Se rendre dans un lieu connu…',
          options: known.map((t): RSelectOption => {
            const ti = tileInfo(ctx, t.x, t.y);
            return { label: placeName(ctx, ti).slice(0, 100), value: ti.key, emoji: ti.terrain.emoji, description: `${relative(ctx, t)} · ${fmt(travelSec(ctx, here, t))}`.slice(0, 100) };
          }),
        },
      ],
    });
  out.push(...buildRows(env, info, plan));
  return out;
}


/** Chantier : en ouvrir un ici, ou y livrer. */
export function buildRows(env: MapEnv, info: TileInfo, plan: PlanDef | undefined): RTopLevel[] {
  const { ctx } = env;
  const m = ctx.world.map!;
  const out: RTopLevel[] = [];
  // Construire ici.
  if (!info.building && !info.site) {
    const ws = ctx.state.map ?? {};
    const zid = zoneAt(m, info.x, info.y)?.id;
    const plans = (m.plans ?? []).filter((p) => canPlanHere(ctx, p, info) && (!p.zones?.length || (!!zid && p.zones.includes(zid))) && (isTemplate(ctx.world, p.building) || (!ws.built?.[p.building] && !Object.values(ws.sites ?? {}).some((s) => s.plan === p.building))) && evaluate(ctx, p.when).ok && planInHand(ctx, p)).slice(0, 25);
    if (plans.length)
      out.push({
        type: 'row',
        items: [
          {
            type: 'select',
            customId: env.id('site', info.key),
            placeholder: '🏗️ Ouvrir un chantier ici…',
            options: plans.map((p) => {
              const b = ctx.world.buildings.find((x) => x.id === p.building);
              return { label: (b?.name ?? p.building).slice(0, 100), value: p.building, emoji: b?.emoji, description: Object.entries(p.costs).map(([i, n]) => `${n} ${itemName(ctx.world, i)}`).join(', ').slice(0, 100) };
            }),
          },
        ],
      });
  }
  if (info.site && plan) {
    const all = remaining(plan, info.site.progress);
    const reserve = ctx.world.map?.reserve ? (ctx.state.inventories[scopeKey(ctx.world.map.reserve.building, ctx.world.map.reserve.inventory)] ?? {}) : undefined;
    // Un seul menu : de son sac (🎒) ou de la réserve du village (🏛️).
    const options: RSelectOption[] = [
      ...all.filter((x) => (ctx.player.items[x.item] ?? 0) > 0).map((x) => ({ label: `${itemName(ctx.world, x.item)} · de ton sac (${ctx.player.items[x.item]})`.slice(0, 100), value: `sac:${x.item}`, emoji: '🎒', description: `il en manque ${x.need - x.have}` })),
      ...(reserve ? all.filter((x) => (reserve[x.item] ?? 0) > 0).map((x) => ({ label: `${itemName(ctx.world, x.item)} · de la réserve (${reserve[x.item]})`.slice(0, 100), value: `reserve:${x.item}`, emoji: '🏛️', description: `il en manque ${x.need - x.have} · sans gain` })) : []),
    ];
    if (options.length) out.push({ type: 'row', items: [{ type: 'select', customId: env.id('deliver', info.key), placeholder: '📦 Livrer au chantier…', options: options.slice(0, 25) }] });
  }
  return out;
}

const LOOK: { s: Step; label: string; emoji: string; button: string }[] = [
  { s: 'avant', label: 'Devant', emoji: '⬆️', button: 'Avancer' },
  { s: 'gauche', label: 'À gauche', emoji: '⬅️', button: 'Tourner à gauche' },
  { s: 'droite', label: 'À droite', emoji: '➡️', button: 'Tourner à droite' },
  { s: 'arriere', label: 'Derrière', emoji: '⬇️', button: 'Reculer' },
];

/** Écran du déplacement « marche » : ce que l'on voit autour de soi, sans carte ni coordonnées. */
function renderWalk(env: MapEnv, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const m = ctx.world.map!;
  const pm = readMap(ctx);
  const here = position(ctx, pm);
  const info = tileInfo(ctx, here.x, here.y);
  const facing = pm.facing ?? 'n';
  const zone = zoneAt(m, here.x, here.y);
  const bHere = info.building ? ctx.world.buildings.find((b) => b.id === info.building) : undefined;
  const out: RTopLevel[] = [];
  // Juste arrivé dans la région (l'interface d'avant s'est fermée avec le changement de salon) : le récit.
  const arrival = pm.arrival && ctx.now - pm.arrival.at < 120_000 ? pm.arrival : undefined;
  if (arrival) out.push({ type: 'container', accent, children: [text(arrival.text.slice(0, 1200))] });
  // Marche ou fouille en cours : on attend (les boutons sont grisés) ; sinon, le dernier résultat.
  const { rows: busyBox, waiting } = busyBanner(env, pm, accent, arrival?.at);
  out.push(...busyBox);

  // 1. Où je suis : le lieu, la région, ce qu'il y a ici (lieu où entrer, passage, chantier).
  const head = [
    `### ${bHere?.emoji ?? info.terrain.emoji} ${placeName(ctx, info)}`,
    `🧭 Tu regardes **vers ${CARDINAL[facing]}**`,
    `-# ${zone ? `${zone.emoji ?? '🗺️'} ${zone.name} · ` : ''}${pm.seen.length} lieu${pm.seen.length > 1 ? 'x' : ''} découvert${pm.seen.length > 1 ? 's' : ''}`,
  ];
  const desc = info.description ?? info.terrain.description;
  if (desc) head.push(`*${desc}*`);
  const here_: RContainer = { type: 'container', accent, children: [text(head.join('\n'))] };
  if (bHere && bHere.name !== placeName(ctx, info) && (bHere.id === zone?.building || isUnbuilt(ctx.world, ctx.state, bHere.id))) here_.children.push(text(`🏠 **${bHere.name}** se trouve ici.`));
  if (bHere && bHere.id !== zone?.building && !isUnbuilt(ctx.world, ctx.state, bHere.id))
    here_.children.push({ type: 'section', texts: [text(`🏠 **${bHere.name}** se trouve ici.`)], accessory: button(env.id('enter', bHere.id), 'Entrer', 'success', bHere.emoji ?? '🚪', waiting) });
  const passages = knownPassages(ctx, pm).filter((p) => p.from.x === here.x && p.from.y === here.y);
  for (const p of passages.slice(0, 2)) {
    const dest = zoneAt(m, p.to.x, p.to.y);
    here_.children.push({ type: 'section', texts: [text(`${p.def.emoji ?? '🚪'} **${p.def.name}**${dest && dest.id !== zone?.id ? ` mène vers ${dest.emoji ?? ''} ${dest.name}`.replace('  ', ' ') : ' part d’ici'}.`)], accessory: button(env.id('passage', p.def.id), 'Emprunter', 'secondary', p.def.emoji ?? '🚪', waiting) });
  }
  const plan = info.site ? m.plans?.find((p) => p.building === info.site!.plan) : undefined;
  if (info.site && plan) {
    const name = ctx.world.buildings.find((b) => b.id === plan.building)?.name ?? plan.building;
    here_.children.push(text([`🏗️ **Chantier : ${name}**`, ...Object.entries(plan.costs).map(([item, need]) => `${(info.site!.progress[item] ?? 0) >= need ? '✅' : '▫️'} ${itemName(ctx.world, item)} : ${Math.min(info.site!.progress[item] ?? 0, need)}/${need}`)].join('\n')));
  }
  // Un lieu découvert ici (terres lointaines) : ce qu'il en reste, et y prendre quelque chose.
  const spotHere = isWild(m, here.x, here.y) ? spotAt(ctx.world, ctx.state, info.key) : undefined;
  if (spotHere) {
    // Un texte et une rangée de boutons (récolter, secrets) : peu de composants, l'écran de marche est déjà chargé.
    const g = spotHere.def.gather;
    const left = stockLine(ctx, info.key);
    here_.children.push(text(`${spotHere.emoji} **${spotHere.name}**${spotHere.def.description ? ` — *${pickText(ctx, spotHere.def.description)}*` : ''}${left ? `\n${left}` : ''}`));
    const btns: RButton[] = [];
    if (g) {
      const gUntil = pm.cooldowns?.[`spot:${info.key}`] ?? 0;
      if (gUntil > ctx.now) env.wake(gUntil);
      btns.push(button(env.id('gather'), gUntil > ctx.now ? `Encore ${fmt((gUntil - ctx.now) / 1000)}` : (g.label ?? 'Récolter').slice(0, 80), 'success', g.emoji ?? '🧺', waiting || gUntil > ctx.now));
    }
    for (const sec of (spotHere.def.secrets ?? []).slice(0, 2)) {
      const done = sec.once && pm.once?.includes(`${info.key}|secret:${sec.id}`);
      btns.push(button(env.id('secret', sec.id), done ? `${sec.name} : déjà exploré`.slice(0, 80) : sec.name.slice(0, 80), 'secondary', sec.emoji ?? '🔦', waiting || !!done));
    }
    if (btns.length) here_.children.push({ type: 'row', items: btns });
  }
  out.push(here_);

  // 2. Autour de moi : chaque direction avec ce qu'on y voit, et le bouton pour y aller.
  const around: RContainer = { type: 'container', accent, children: [] };
  for (const l of LOOK) {
    const d = stepDir(facing, l.s);
    const nx = here.x + DIRS[d].dx;
    const ny = here.y + DIRS[d].dy;
    const go = (disabled: boolean, style: RButton['style']) => button(env.id('step', l.s), l.button, style, l.emoji, disabled || waiting);
    // Gauche et droite : on tourne sur place, quoi qu'il y ait de ce côté (une lisière se passe une fois en face).
    const side = l.s === 'gauche' || l.s === 'droite';
    // Pas à pas : le chemin entamé vers cette case.
    const stride = pm.stride && pm.stride.to === tileKey(nx, ny) ? ' · 👣 *en chemin*' : '';
    let line: string;
    let acc: RButton;
    if (!inside(m, nx, ny)) {
      line = '🌫️ le bout du Royaume';
      acc = go(!side, 'secondary');
    } else {
      const t = tileInfo(ctx, nx, ny);
      const z = zoneAt(m, nx, ny);
      if (isBlocked(m, nx, ny)) {
        line = `${t.terrain.emoji} ${t.terrain.name} — *infranchissable*`;
        acc = go(!side, 'secondary');
      } else if (!sameZone(m, here, { x: nx, y: ny })) {
        line = `${z?.emoji ?? '🗺️'} la lisière de **${z?.name ?? 'une autre région'}**`;
        acc = side ? go(false, 'secondary') : button(env.id('cross', `${z?.id ?? ''}:${l.s}`), borderLabel(m, zone, z!), 'success', z?.emoji ?? '🗺️', waiting);
      } else if (pm.seen.includes(t.key)) {
        line = `${t.terrain.emoji} ${placeName(ctx, t)}${stride}`;
        acc = go(false, side ? 'secondary' : 'primary');
      } else {
        line = `${t.terrain.emoji} ${t.terrain.name} — ❔ *à découvrir*${stride}`;
        acc = go(false, side ? 'secondary' : 'primary');
      }
    }
    if (around.children.length) around.children.push({ type: 'separator' });
    around.children.push({ type: 'section', texts: [text(`${l.emoji} **${l.label}** · ${line}`)], accessory: acc });
  }
  out.push(around);

  // 3. Actions sur place.
  const inv = info.terrain.investigate;
  const until = pm.cooldowns?.[info.key] ?? 0;
  if (until > ctx.now) env.wake(until);
  const actions: RButton[] = [];
  if (inv) actions.push(button(env.id('investigate'), until > ctx.now ? `Fouillé · encore ${fmt((until - ctx.now) / 1000)}` : timedWalk(m) && inv.durationSec > 0 ? `Fouiller les environs (${fmt(inv.durationSec)})` : 'Fouiller les environs', 'primary', '🔎', until > ctx.now || waiting));
  if (m.book) actions.push(button(env.id('write', info.key), 'Décrire ce lieu', 'secondary', '✍️'));
  if (actions.length) out.push({ type: 'row', items: actions });
  // Retourner à un lieu connu de la région.
  const known = pm.seen
    .map(parseKey)
    .filter((t) => (t.x !== here.x || t.y !== here.y) && !isBlocked(m, t.x, t.y) && sameZone(m, here, t))
    .sort((a, b) => dist(a, here) - dist(b, here))
    .slice(0, 25);
  // Pendant une marche ou une fouille : pas de menu de retour (on ne peut pas partir).
  if (known.length && !waiting)
    out.push({
      type: 'row',
      items: [
        {
          type: 'select',
          customId: env.id('travel'),
          placeholder: '👣 Retourner à un lieu connu de la région…',
          options: known.map((t): RSelectOption => {
            const ti = tileInfo(ctx, t.x, t.y);
            return { label: placeName(ctx, ti).slice(0, 100), value: ti.key, emoji: ti.terrain.emoji, description: relative(ctx, t).slice(0, 100) };
          }),
        },
      ],
    });
  out.push(...buildRows(env, info, plan));
  return out;
}

export function handleMap(env: MapEnv, verb: string, arg: string, values: string[]): { notice?: string; modal?: ModalRequest } {
  const { ctx } = env;
  const m = ctx.world.map;
  if (!m) throw new RuleError('Aucune carte.');
  const pm = playerMap(ctx);
  const marche = m.movement === 'marche';
  // Une marche ou une fouille terminée depuis le dernier passage de l'horloge : son résultat d'abord.
  const settled = marche ? settleWalk(ctx, pm, env.random) : undefined;
  const here = position(ctx, pm);
  if (settled && (verb === 'refresh' || verb === 'noop')) return { notice: settled };
  switch (verb) {
    case 'step':
      return { notice: walk(ctx, arg as Step, env.random) };
    case 'cross': {
      // « zone:direction » (bouton d'une direction) ou « zone » (anciens messages).
      const [zid, dir] = arg.split(':');
      return { notice: dir ? crossToward(ctx, dir as Step, env.random) : crossBorder(ctx, zid ?? '', env.random) };
    }
    case 'enter': {
      const info = tileInfo(ctx, here.x, here.y);
      const b = ctx.world.buildings.find((x) => x.id === arg);
      if (!b || info.building !== arg || isUnbuilt(ctx.world, ctx.state, arg)) throw new RuleError('Ce lieu n’est pas ici.');
      notBusy(ctx, pm);
      ctx.events.push({ type: 'player.goto', player: ctx.playerId, building: arg });
      return { notice: `🚪 Tu entres : **${b.emoji ? b.emoji + ' ' : ''}${b.name}**.` };
    }
    case 'go': {
      const d = DIRS[arg as Dir];
      if (!d) throw new RuleError('Direction inconnue.');
      const t = { x: here.x + d.dx, y: here.y + d.dy };
      return { notice: pm.seen.includes(tileKey(t.x, t.y)) ? startTravel(ctx, t) : startExplore(ctx, t) };
    }
    case 'passage': {
      const p = knownPassages(ctx, pm).find((x) => x.def.id === arg && x.from.x === here.x && x.from.y === here.y);
      if (!p) throw new RuleError('Ce passage n’est pas ici.');
      const ok = evaluate(ctx, p.def.requires);
      if (!ok.ok) throw new RuleError(p.def.requiresText ? `⚠️ ${p.def.requiresText}` : `⚠️ Impossible de passer : ${ok.reason}`);
      if (marche) {
        if (pm.trip) throw new RuleError('Tu es déjà en route : attends d’arriver.');
        notBusy(ctx, pm);
        if (timedWalk(m)) {
          delete pm.stride;
          return { notice: startBusy(ctx, pm, p.def.travelSec ?? 20, `${p.def.emoji ?? '🚪'} Tu empruntes ${p.def.name}…`, { type: 'arrive', to: tileKey(p.to.x, p.to.y), prefix: `${p.def.emoji ?? '🚪'} Tu as emprunté **${p.def.name}**.` }, env.random) };
        }
        return { notice: `${p.def.emoji ?? '🚪'} Tu empruntes **${p.def.name}**.\n${arrive(ctx, pm, p.to, env.random)}` };
      }
      const sec = p.def.travelSec ?? travelSec(ctx, here, p.to);
      return { notice: pm.seen.includes(tileKey(p.to.x, p.to.y)) ? startTravel(ctx, p.to, sec) : startExplore(ctx, p.to, sec) };
    }
    case 'travel': {
      const t = parseKey(values[0] ?? '');
      if (!marche) return { notice: startTravel(ctx, t) };
      const k = tileKey(t.x, t.y);
      if (!pm.seen.includes(k) || isBlocked(m, t.x, t.y) || !sameZone(m, here, t)) throw new RuleError('Tu ne peux pas aller là d’ici.');
      if (timedWalk(m)) {
        // Retour vers un lieu connu : le chemin à pied, case par case (au plus 10 minutes).
        notBusy(ctx, pm);
        delete pm.stride;
        const sec = Math.min(600, dist(here, t) * stepsBetween(m, here, t) * stepSecAt(m, here));
        const info = tileInfo(ctx, t.x, t.y);
        return { notice: startBusy(ctx, pm, sec, `👣 Tu marches vers ${placeName(ctx, info)}…`, { type: 'move', to: k }, env.random) };
      }
      moveTo(ctx, pm, k);
      const info = tileInfo(ctx, t.x, t.y);
      return { notice: `👣 Te voici : ${info.terrain.emoji} **${placeName(ctx, info)}**.` };
    }
    case 'investigate':
      return { notice: marche ? searchNow(ctx, env.random) : startInvestigate(ctx, here) };
    case 'gather':
      return { notice: startGather(ctx, env.random) };
    case 'secret':
      return { notice: startSecret(ctx, arg, env.random) };
    case 'back':
      return { notice: finishTrip(ctx, env.random) };
    case 'site':
      return { notice: openSite(ctx, parseKey(arg), values[0] ?? '') };
    case 'deliver': {
      const [from, item] = (values[0] ?? '').includes(':') ? (values[0] ?? '').split(':') : ['sac', values[0] ?? ''];
      return { notice: deliverSite(ctx, parseKey(arg), item ?? '', from === 'reserve') };
    }
    case 'reserve':
      return { notice: deliverSite(ctx, parseKey(arg), values[0] ?? '', true) };
    case 'write': {
      if (!pm.seen.includes(arg)) throw new RuleError('Tu ne peux décrire qu’un lieu que tu as exploré.');
      return { modal: bookModal(ctx, parseKey(arg)) };
    }
    case 'submit': {
      const name = Object.values(ctx.state.sessions).find((s) => s.player === ctx.playerId && s.name)?.name ?? ctx.playerId;
      return { notice: addBookEntry(ctx, parseKey(arg), values[0] ?? '', values[1] ?? '', name) };
    }
  }
  return {};
}

const bookModal = (ctx: Ctx, t: TileRef): ModalRequest => ({
  verb: 'submit',
  arg: tileKey(t.x, t.y),
  title: `Livre du village · ${placeName(ctx, tileInfo(ctx, t.x, t.y))}`.slice(0, 45),
  fields: [
    { id: 'titre', label: 'Nom du lieu', style: 'short', min: 2, max: 60, required: true, placeholder: 'La clairière aux loups' },
    { id: 'indications', label: 'Indications pour y aller', style: 'paragraph', min: 5, max: 600, required: true, placeholder: 'Depuis la Place, plein est jusqu’au vieux chêne, puis…' },
  ],
});

// ---------------------------------------------------------------------------
// Livre du village (widget map.book)
// ---------------------------------------------------------------------------

const PAGE = 5;

export function renderBook(env: MapEnv & { local<T extends object>(init: () => T): T }, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const m = ctx.world.map;
  if (!m) return [text('📖 Aucune carte n’est définie pour ce monde.')];
  const st = env.local(() => ({ page: 0 }));
  const book = [...(ctx.state.map?.book ?? [])].reverse();
  const pages = Math.max(1, Math.ceil(book.length / PAGE));
  st.page = Math.min(st.page, pages - 1);
  const slice = book.slice(st.page * PAGE, st.page * PAGE + PAGE);
  const ago = (at: number) => fmt(Math.max(1, (ctx.now - at) / 1000));
  const body = slice.length
    ? slice.map((e) => `**📍 ${e.title}**\n${e.text.split('\n').map((l) => `> ${l}`).join('\n')}\n-# écrit par ${e.authorName}, il y a ${ago(e.at)}`).join('\n\n')
    : '*Le Livre est encore vierge. Explore, puis écris ici les lieux que tu as trouvés et comment y aller.*';
  const out: RTopLevel[] = [
    { type: 'container', accent, children: [text(`### 📖 Livre du village\n-# Les lieux découverts par les habitants, et leurs indications. Page ${st.page + 1}/${pages} · ${book.length} entrée(s).`), text(body.slice(0, 3500))] },
    {
      type: 'row',
      items: [button(env.id('prev'), 'Précédente', 'secondary', '◀️', st.page === 0), button(env.id('next'), 'Suivante', 'secondary', '▶️', st.page >= pages - 1)],
    },
  ];
  const pm = readMap(ctx);
  const mine = pm.seen
    .map(parseKey)
    .sort((a, b) => dist(b, m.origin) - dist(a, m.origin))
    .slice(0, 25);
  out.push({
    type: 'row',
    items: [
      {
        type: 'select',
        customId: env.id('write'),
        placeholder: '✍️ Écrire sur un lieu que tu connais…',
        options: mine.map((t) => {
          const info = tileInfo(ctx, t.x, t.y);
          return { label: placeName(ctx, info).slice(0, 100), value: info.key, emoji: info.terrain.emoji, description: relative(ctx, t).slice(0, 100) };
        }),
      },
    ],
  });
  const own = book.filter((e) => e.author === ctx.playerId).slice(0, 25);
  if (own.length)
    out.push({ type: 'row', items: [{ type: 'select', customId: env.id('remove'), placeholder: '🗑️ Retirer une de mes pages…', options: own.map((e) => ({ label: e.title.slice(0, 100), value: e.id })) }] });
  return out;
}

export function handleBook(env: MapEnv & { local<T extends object>(init: () => T): T }, verb: string, arg: string, values: string[]): { notice?: string; modal?: ModalRequest } {
  const { ctx } = env;
  const st = env.local(() => ({ page: 0 }));
  switch (verb) {
    case 'prev':
      st.page = Math.max(0, st.page - 1);
      return {};
    case 'next':
      st.page += 1;
      return {};
    case 'write': {
      const k = values[0] ?? arg;
      if (!readMap(ctx).seen.includes(k)) throw new RuleError('Tu ne peux décrire qu’un lieu que tu as exploré.');
      return { modal: bookModal(ctx, parseKey(k)) };
    }
    case 'submit': {
      const name = Object.values(ctx.state.sessions).find((s) => s.player === ctx.playerId && s.name)?.name ?? ctx.playerId;
      st.page = 0;
      return { notice: addBookEntry(ctx, parseKey(arg), values[0] ?? '', values[1] ?? '', name) };
    }
    case 'remove':
      removeBookEntry(ctx, values[0] ?? '');
      return { notice: '🗑️ Ta page est retirée du Livre.' };
  }
  return {};
}
