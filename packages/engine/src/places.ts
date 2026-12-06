/**
 * Déplacements par salon vocal (Louis, 6 décembre 2026 : « plus de déplacements, tout se fait par salon vocal »).
 *
 * Avec `map.navigation: 'salons'`, le joueur est là où il est en vocal : le bot prévient le moteur à chaque salon
 * rejoint (`Engine.arrive`). De chaque lieu, il voit les salons des lieux liés (`BuildingDef.links`) — à la Porte
 * Nord, ceux du village et ceux des forêts, mines et plaines du Nord — et peut les rejoindre. Les lieux cachés
 * (`hidden` : le salon d'expédition) ne se voient que lorsqu'on y est : on y va en voyageant (`travel`, « Voyager
 * vers les montagnes »), et le bot y emmène le joueur.
 *
 * La visibilité passe par le mécanisme des lieux « de près » (événement `player.near`, une permission par joueur).
 * Seul le lieu de départ (la Place) est visible de tous, pour que chacun puisse entrer dans le jeu.
 */
import type { BuildingDef, Id, WorldDef } from './model.ts';
import type { WorldState } from './state.ts';
import { type Ctx, RuleError, evaluate, pickText } from './rules.ts';
import { buildingTile, isUnbuilt, parseKey, playerMap, tileKey, zoneAt } from './map.ts';
import { isTemplate } from './instances.ts';
import { spotAt } from './spots.ts';
import { questTag } from './quests.ts';

export const salonsMode = (world: WorldDef) => world.map?.navigation === 'salons';

/** Le lieu de départ (bâtiment de la case de départ) : visible de tous. */
export function originBuilding(world: WorldDef): Id | undefined {
  const m = world.map;
  if (!m) return undefined;
  return m.tiles?.find((t) => t.x === m.origin.x && t.y === m.origin.y)?.building ?? m.zones?.find((z) => z.id === m.village)?.building;
}

/** Lieu où se trouve un joueur (le lieu de départ s'il n'est encore allé nulle part). */
export function placeOf(world: WorldDef, state: WorldState, playerId: Id): Id | undefined {
  return state.players[playerId]?.map?.at ?? originBuilding(world);
}

/** Lieu naturel dont le point de collecte est caché et pas encore découvert : il n'existe pas encore pour les joueurs. */
function undiscovered(world: WorldDef, state: WorldState, b: BuildingDef): boolean {
  if (!b.natural) return false;
  const t = buildingTile(world, state, b.id);
  if (!t) return false;
  const fixed = world.map?.spots?.find((s) => s.x === t.x && s.y === t.y);
  return !!fixed?.hidden && !spotAt(world, state, tileKey(t.x, t.y));
}

/** Un lieu qu'un joueur peut voir : il existe (construit, pas un modèle, découvert). */
function exists(world: WorldDef, state: WorldState, id: Id): BuildingDef | undefined {
  // Une instance tout juste bâtie (pendant la transaction, avant d'être matérialisée) : son modèle fait foi.
  const inst = state.map?.instances?.[id];
  const b = world.buildings.find((x) => x.id === id) ?? (inst ? world.buildings.find((x) => x.id === inst.template) : undefined);
  if (!b || (!inst && isTemplate(world, id)) || isUnbuilt(world, state, id) || undiscovered(world, state, b)) return undefined;
  return b;
}

/** Lieu « parent » d'une instance : le lieu naturel où elle a été bâtie, sinon la sortie qui mène à sa région. */
function parentOf(world: WorldDef, state: WorldState, id: Id): Id | undefined {
  const inst = state.map?.instances?.[id];
  if (!inst) return undefined;
  if (inst.place) return inst.place;
  const t = buildingTile(world, state, id);
  const z = t && world.map ? zoneAt(world.map, t.x, t.y)?.id : undefined;
  return world.map?.exits?.find((e) => e.to === z)?.building;
}

/** Instances bâties depuis un lieu (sur sa case, ou dans sa région pour une sortie). */
function childrenOf(world: WorldDef, state: WorldState, id: Id): Id[] {
  return Object.keys(state.map?.instances ?? {}).filter((i) => parentOf(world, state, i) === id);
}

/** Salons visibles depuis un lieu : lui-même, ses liens, les bâtiments bâtis chez lui ; pour une instance, son parent. */
export function visibleFrom(world: WorldDef, state: WorldState, id: Id): Id[] {
  const out = new Set<Id>([id]);
  const add = (x: Id) => {
    const b = exists(world, state, x);
    if (b && (!b.hidden || x === id)) out.add(x);
  };
  const linksOf = (x: Id) => [...(world.buildings.find((b) => b.id === x)?.links ?? []), ...childrenOf(world, state, x)];
  for (const x of linksOf(id)) add(x);
  const parent = parentOf(world, state, id);
  if (parent) {
    add(parent);
    for (const x of linksOf(parent)) add(x);
  }
  return [...out];
}

/** Salons visibles pour un joueur (depuis le lieu où il est). */
export function visibleFor(world: WorldDef, state: WorldState, playerId: Id): Id[] {
  const at = placeOf(world, state, playerId);
  return at ? visibleFrom(world, state, at) : [];
}

/** Refus d'accès à un lieu qui n'est pas visible d'où l'on est (undefined si l'accès est libre). */
export function salonDenied(world: WorldDef, state: WorldState, playerId: Id, buildingId: Id): string | undefined {
  if (buildingId === originBuilding(world) || visibleFor(world, state, playerId).includes(buildingId)) return undefined;
  const at = placeOf(world, state, playerId);
  const here = world.buildings.find((b) => b.id === at);
  const b = world.buildings.find((x) => x.id === buildingId);
  return `🧭 **${b?.name ?? 'Ce lieu'} n’est pas accessible d’ici.** Tu es ${here ? `à **${here.name}**` : 'ailleurs'} : rejoins d’abord le salon vocal d’un lieu voisin.`;
}

/**
 * Le joueur rejoint le salon vocal d'un lieu (prévenu par le bot) : il y est. Sa case sur la carte suit (récolte,
 * chantiers, expéditions), sans déplacer personne. Quitter le salon d'expédition met fin à l'expédition en cours.
 */
export function arriveAt(ctx: Ctx, buildingId: Id): boolean {
  const m = ctx.world.map;
  if (!m) return false;
  const pm = playerMap(ctx);
  if (pm.at === buildingId) return false;
  const before = pm.pos ? parseKey(pm.pos) : m.origin;
  pm.at = buildingId;
  const t = buildingTile(ctx.world, ctx.state, buildingId);
  if (pm.expedition) {
    delete pm.expedition;
    delete pm.busy;
    delete pm.stride;
  }
  if (t) {
    const k = tileKey(t.x, t.y);
    pm.pos = k;
    if (!pm.seen.includes(k)) pm.seen.push(k);
    const z0 = zoneAt(m, before.x, before.y)?.id;
    const z1 = zoneAt(m, t.x, t.y)?.id;
    if (z1 && z1 !== z0) questTag(ctx, `map:zone:${z1}`);
  }
  questTag(ctx, `place:${buildingId}`);
  return true;
}

/** Voyager depuis le lieu où l'on est vers un lieu caché (le salon d'expédition) : le bot y emmène le joueur. */
export function travelTo(ctx: Ctx, to: Id): string {
  const at = placeOf(ctx.world, ctx.state, ctx.playerId);
  const here = ctx.world.buildings.find((b) => b.id === at);
  const t = here?.travel?.find((x) => x.to === to);
  const dest = ctx.world.buildings.find((b) => b.id === to);
  if (!t || !dest) throw new RuleError('On ne voyage pas vers là d’ici.');
  const ok = evaluate(ctx, t.when);
  if (!ok.ok) throw new RuleError(`⚠️ Pas encore : ${ok.reason}.`);
  arriveAt(ctx, to);
  ctx.events.push({ type: 'player.goto', player: ctx.playerId, building: to });
  return pickText(ctx, t.text) || `${t.emoji ?? '🧭'} Tu prends la route : **${dest.name}**.`;
}
