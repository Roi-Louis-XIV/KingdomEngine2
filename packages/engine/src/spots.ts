/**
 * Points de collecte : une particularité naturelle exploitable (forêt de chênes, gisement de fer, rivière
 * poissonneuse…). Chacun a sa récolte à la main, les bâtiments que l'on peut y bâtir, et le rendement et l'essence
 * qu'il donne aux travaux de ces bâtiments.
 *
 * - Placés à la main (`map.spots`) : visibles de tous, sauf les cachés, qui se découvrent en fouillant leur case
 *   ou par un secret.
 * - Découverts dans les terres sauvages (`map.wild.spots`) : tirés au hasard (reproductible) sur les cases
 *   générées, révélés par la fouille.
 *
 * Une découverte est commune au Royaume (`state.map.spots`, par case) : la première écriture fait foi, une seconde
 * découverte au même endroit ne crée rien (pas de doublon).
 */
import type { Id, LootDef, SpotDef, WildSpotDef, WorldDef } from './model.ts';
import type { PlayerMapState, TileKey, WorldState } from './state.ts';
import { type Ctx, RuleError, applyAction, describeChanges, evaluate, pickText } from './rules.ts';
import { fmt, notBusy, parseKey, playerMap, position, startBusy, tileKey, zoneAt } from './map.ts';
import { questTag } from './quests.ts';
import { readStock, takeFromStock } from './stocks.ts';

export interface ResolvedSpot {
  key: TileKey;
  x: number;
  y: number;
  def: SpotDef | WildSpotDef;
  id: Id;
  name: string;
  emoji: string;
  /** Rendement des travaux et récoltes ici. */
  yield: number;
  /** Découvert par un joueur (point caché ou des terres sauvages). */
  found?: { by: Id; at: number };
}

/** Point de collecte d'une case, s'il est connu (visible, ou découvert). */
export function spotAt(world: WorldDef, state: WorldState, key: TileKey): ResolvedSpot | undefined {
  const m = world.map;
  if (!m) return undefined;
  const { x, y } = parseKey(key);
  const found = state.map?.spots?.[key];
  const fixed = m.spots?.find((s) => s.x === x && s.y === y);
  if (fixed && (!fixed.hidden || found)) return { key, x, y, def: fixed, id: fixed.id, name: fixed.name, emoji: fixed.emoji ?? '📍', yield: fixed.yield ?? 1, ...(found ? { found: { by: found.by, at: found.at } } : {}) };
  if (!found) return undefined;
  const wild = m.wild?.spots?.find((s) => s.id === found.id);
  if (!wild) return undefined;
  return { key, x, y, def: wild, id: wild.id, name: found.name, emoji: wild.emoji ?? '📍', yield: found.yield ?? wild.yield ?? 1, found: { by: found.by, at: found.at } };
}

/** Tous les points de collecte connus (placés visibles et découverts). */
export function knownSpots(world: WorldDef, state: WorldState): ResolvedSpot[] {
  const keys = new Set<TileKey>([...(world.map?.spots ?? []).map((s) => tileKey(s.x, s.y)), ...Object.keys(state.map?.spots ?? {})]);
  return [...keys].map((k) => spotAt(world, state, k)).filter((s): s is ResolvedSpot => !!s);
}

/** Points de collecte connus d'une région. */
export function spotsIn(world: WorldDef, state: WorldState, zoneId: Id | undefined): ResolvedSpot[] {
  const m = world.map!;
  return knownSpots(world, state).filter((s) => zoneAt(m, s.x, s.y)?.id === zoneId);
}

/** Point de collecte d'une instance de bâtiment (celui où elle a été bâtie). */
export function spotOfBuilding(world: WorldDef, state: WorldState, buildingId: Id): ResolvedSpot | undefined {
  const key = world.buildings.find((b) => b.id === buildingId)?.spot ?? state.map?.instances?.[buildingId]?.spot;
  return key ? spotAt(world, state, key) : undefined;
}

/** Objet donné par ce point à la place d'un autre (essence de bois, minerai…). */
export const produceOf = (spot: ResolvedSpot | undefined, item: Id): Id => spot?.def.produce?.[item] ?? item;

/**
 * Découverte d'un point de collecte (commune au Royaume). Renvoie false s'il était déjà connu : deux joueurs qui
 * le trouvent en même temps ne créent pas deux points.
 */
export function discoverSpot(ctx: Ctx, key: TileKey, id: Id, name: string, yieldValue?: number): boolean {
  const ws = (ctx.state.map ??= {});
  if (ws.spots?.[key]) return false;
  (ws.spots ??= {})[key] = { id, name, by: ctx.playerId, at: ctx.now, ...(yieldValue !== undefined ? { yield: yieldValue } : {}) };
  questTag(ctx, 'map:spot');
  questTag(ctx, `map:spot:${id}`);
  return true;
}

// ---------------------------------------------------------------------------
// Récolte à la main et secrets
// ---------------------------------------------------------------------------

/** Butin tiré ligne par ligne, multiplié par le rendement du point, avec l'essence du point. */
function lootAt(ctx: Ctx, spot: ResolvedSpot, loot: LootDef[] | undefined, random: () => number) {
  // Lieu lointain avec une réserve : ces objets-là s'épuisent (ce qui est pris n'y est plus pour personne).
  const limited = new Set(((spot.def as WildSpotDef).stock ?? []).map((l) => l.item));
  const stocked = limited.size > 0 && !!readStock(ctx, spot.key);
  for (const l of loot ?? []) {
    if (random() * 100 >= l.chance) continue;
    const base = l.min + Math.floor(random() * (l.max - l.min + 1));
    let qty = spot.yield > 1 ? Math.max(base, Math.round(base * spot.yield)) : Math.round(base * spot.yield);
    if (stocked && limited.has(l.item)) qty = takeFromStock(ctx, spot.key, l.item, qty);
    if (qty > 0) applyAction(ctx, { type: 'item.give', item: produceOf(spot, l.item), qty });
  }
}

/** Récolter sur le point de collecte où l'on se trouve (on attend sur place). */
export function startGather(ctx: Ctx, random: () => number): string {
  const pm = playerMap(ctx);
  const here = position(ctx, pm);
  const k = tileKey(here.x, here.y);
  const spot = spotAt(ctx.world, ctx.state, k);
  const g = spot?.def.gather;
  if (!spot || !g) throw new RuleError('Il n’y a rien à récolter ici.');
  notBusy(ctx, pm);
  const ok = evaluate(ctx, g.when);
  if (!ok.ok) throw new RuleError(g.lockedText ? `⚠️ ${g.lockedText}` : `⚠️ Pas encore : ${ok.reason}.`);
  const until = pm.cooldowns?.[`spot:${k}`] ?? 0;
  if (until > ctx.now) throw new RuleError(`Tu as déjà récolté ici : reviens dans ${fmt((until - ctx.now) / 1000)}.`);
  for (const a of g.costs ?? []) applyAction(ctx, a);
  return startBusy(ctx, pm, g.durationSec, `${g.emoji ?? '🧺'} ${g.label ?? 'Tu récoltes'} : ${spot.name}…`, { type: 'gather', tile: k }, random);
}

export function resolveGather(ctx: Ctx, pm: PlayerMapState, tile: TileKey, random: () => number): string {
  const spot = spotAt(ctx.world, ctx.state, tile);
  const g = spot?.def.gather;
  if (!spot || !g) return '';
  const before = ctx.changes.length;
  const prev = ctx.overflow;
  ctx.overflow = prev ?? 'drop';
  try {
    (pm.cooldowns ??= {})[`spot:${tile}`] = ctx.now + g.cooldownSec * 1000;
    for (const a of g.actions ?? []) applyAction(ctx, a);
    lootAt(ctx, spot, g.loot, random);
  } finally {
    ctx.overflow = prev;
  }
  questTag(ctx, 'spot:gather');
  questTag(ctx, `spot:gather:${spot.id}`);
  if (spot.def.kind) questTag(ctx, `spot:gather:${spot.def.kind}`);
  const gains = describeChanges(ctx, ctx.changes.slice(before));
  return `${g.emoji ?? '🧺'} **Récolte terminée : ${spot.name}.**${gains ? `\n${gains}` : ' Rien cette fois.'}`;
}

/** S'aventurer dans un secret du lieu (condition, coûts, attente). */
export function startSecret(ctx: Ctx, secretId: Id, random: () => number): string {
  const pm = playerMap(ctx);
  const here = position(ctx, pm);
  const k = tileKey(here.x, here.y);
  const spot = spotAt(ctx.world, ctx.state, k);
  const s = spot?.def.secrets?.find((x) => x.id === secretId);
  if (!spot || !s) throw new RuleError('Ce secret n’est pas ici.');
  notBusy(ctx, pm);
  if (s.once && pm.once?.includes(`${k}|secret:${s.id}`)) throw new RuleError('Tu as déjà percé ce secret.');
  const ok = evaluate(ctx, s.requires);
  if (!ok.ok) throw new RuleError(s.requiresText ? `⚠️ ${s.requiresText}` : `⚠️ Impossible : ${ok.reason}.`);
  for (const a of s.costs ?? []) applyAction(ctx, a);
  return startBusy(ctx, pm, s.durationSec, `${s.emoji ?? '🔦'} Tu t’aventures : ${s.name}…`, { type: 'secret', tile: k, secret: s.id }, random);
}

export function resolveSecret(ctx: Ctx, pm: PlayerMapState, tile: TileKey, secretId: Id, random: () => number): string {
  const spot = spotAt(ctx.world, ctx.state, tile);
  const s = spot?.def.secrets?.find((x) => x.id === secretId);
  if (!spot || !s) return '';
  const before = ctx.changes.length;
  const lines = [`${s.emoji ?? '🔦'} **${s.name}**${s.text ? ` — ${pickText(ctx, s.text)}` : ''}`];
  const prev = ctx.overflow;
  ctx.overflow = prev ?? 'drop';
  try {
    if (s.once) (pm.once ??= []).push(`${tile}|secret:${s.id}`);
    for (const a of s.actions ?? []) applyAction(ctx, a);
    lootAt(ctx, spot, s.loot, random);
  } finally {
    ctx.overflow = prev;
  }
  const m = ctx.world.map!;
  if (s.reveals?.spot) {
    const target = m.spots?.find((x) => x.id === s.reveals!.spot);
    if (target) {
      const tk = tileKey(target.x, target.y);
      if (discoverSpot(ctx, tk, target.id, target.name)) {
        lines.push(`${target.emoji ?? '📍'} **Découverte : ${target.name}** ! Ce lieu est désormais connu de tout le Royaume.`);
        ctx.events.push({ type: 'announce', text: `${target.emoji ?? '📍'} **${target.name}** vient d’être découvert par une expédition.`, source: 'Carte' });
      }
      if (!pm.seen.includes(tk)) pm.seen.push(tk);
    }
  }
  if (s.reveals?.passage && !pm.passages?.includes(s.reveals.passage)) {
    const p = m.passages?.find((x) => x.id === s.reveals!.passage);
    if (p) {
      (pm.passages ??= []).push(p.id);
      lines.push(`${p.emoji ?? '🚪'} **Passage découvert : ${p.name}** !`);
    }
  }
  questTag(ctx, `spot:secret:${s.id}`);
  const gains = describeChanges(ctx, ctx.changes.slice(before));
  if (gains) lines.push(gains);
  return lines.join('\n');
}
