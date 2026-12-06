/** Conditions expliquées, textes conditionnels, actions transactionnelles. */
import { instancesOf } from './instances.ts';
import type { Action, CompareOp, Condition, Id, Text, WorldDef, ModuleDef, BuildingDef, StatDef, StatLevel, BuildingLevelDef, InventoryModule } from './model.ts';
import type { PlayerState, WorldState } from './state.ts';
import { normalizePlayer, scopeKey } from './state.ts';
import { compare, questTag } from './quests.ts';

/** Tout ce dont une règle a besoin : monde, état (brouillon en transaction), joueur, bâtiment, horloge. */
export interface Ctx {
  world: WorldDef;
  state: WorldState;
  playerId: Id;
  player: PlayerState;
  building: BuildingDef;
  now: number;
  /** Changements accumulés pendant la transaction (pour les messages « avant → après »). */
  changes: Change[];
  /** Effets externes à transmettre aux adaptateurs (audio…), émis seulement si la transaction est validée. */
  events: EngineEvent[];
  /** Retard de l'étape d'événement en cours sur son horaire (saut dans le temps) : les répliques répétées en tiennent compte. */
  lagMs?: number;
  /** Hasard (tirage de la météo par weather.set sans durée). */
  random?: () => number;
  /** Messages supplémentaires pour le joueur (quête réussie…), ajoutés au message de retour. */
  notes?: string[];
  /**
   * Sac ou stock plein : par défaut l'action est refusée ; « drop » garde ce qui rentre et perd le reste
   * (trouvailles) ; « ignore » passe outre (interventions du Studio).
   */
  overflow?: 'drop' | 'ignore';
}

export type EngineEvent =
  | { type: 'audio.play'; building: Id; sound: Id; player: Id; character?: Id }
  /** Annonce publique (événement, météo) à diffuser dans le salon d'annonces. */
  | { type: 'announce'; text: string; source: string }
  /** Bâtiment construit sur la carte : ses salons doivent être créés. */
  | { type: 'building.built'; building: Id; x: number; y: number }
  /** Un bâtiment n'existe plus (réinitialisation, retrait) : le bot supprime sa catégorie et ses salons. */
  | { type: 'building.removed'; building: Id }
  /** Le joueur change de région : le bot lui donne le rôle de la région et le déplace dans son salon vocal. */
  | { type: 'player.zone'; player: Id; zone: Id; from?: Id; building?: Id }
  /** Le joueur entre dans un bâtiment de sa case : le bot le déplace dans son salon vocal. */
  | { type: 'player.goto'; player: Id; building: Id }
  /** Message privé à un joueur (vente dans son échoppe…), s'il l'a demandé. */
  | { type: 'player.dm'; player: Id; text: string }
  /** Édition de la gazette du Royaume, à publier dans son salon (créé s'il manque). */
  | { type: 'gazette'; text: string; channel: string }
  /** Lieux « de près » à portée du joueur (map.nearRadius) : le bot lui ouvre leurs salons et ferme les autres. */
  | { type: 'player.near'; player: Id; buildings: Id[] }
  /** Nouveau Roi (ou trône vide) : le bot donne le rôle « 👑 Roi » et le retire à l'ancien. */
  | { type: 'king'; player: Id | null; previous?: Id };

export type Change =
  | { kind: 'stat'; stat: Id; before: number; after: number }
  | { kind: 'item'; item: Id; delta: number; inventory?: Id }
  | { kind: 'modifier'; modifier: Id; durationSec: number; replaced?: Id }
  | { kind: 'job'; job: Id; joined: boolean }
  | { kind: 'xp'; job: Id; amount: number; levelBefore: number; levelAfter: number }
  | { kind: 'variable'; variable: Id; value: string | number }
  | { kind: 'tool'; item: Id; before: number; after: number; max: number }
  /** Recette ou plan appris. */
  | { kind: 'learn'; knowledge: Id; shared: boolean }
  /** Trouvaille perdue faute de place (sac ou stock plein). */
  | { kind: 'lost'; item: Id; qty: number; inventory?: Id };

/** Refus métier : annule la transaction et affiche un message (avec redirection éventuelle). */
export class RuleError extends Error {
  readonly goto?: Id;
  constructor(message: string, goto?: Id) {
    super(message);
    this.name = 'RuleError';
    this.goto = goto;
  }
}

// ---------------------------------------------------------------------------
// Recherches
// ---------------------------------------------------------------------------

export const findStat = (w: WorldDef, id: Id) => w.stats.find((s) => s.id === id);
export const findItem = (w: WorldDef, id: Id) => w.items.find((i) => i.id === id);

// ---------------------------------------------------------------------------
// Sac des joueurs, stock des bâtiments, niveaux des bâtiments
// ---------------------------------------------------------------------------

/** Recette ou plan connu de ce joueur (ou du Royaume, pour un savoir partagé). */
export function knows(state: WorldState, p: PlayerState, id: Id, w: WorldDef): boolean {
  const k = w.knowledge?.find((x) => x.id === id);
  return k?.shared ? !!state.known?.includes(id) : !!p.known?.includes(id);
}

/**
 * Un modèle reproductible cité dans ses propres règles (« niveau du camp ≥ 2 ») désigne, dans une instance, cette
 * instance-là : chaque camp a son niveau, ses objectifs, son propriétaire.
 */
export const here = (ctx: { building: BuildingDef }, id: Id): Id => (ctx.building.instanceOf === id ? ctx.building.id : id);

/** Place occupée dans le sac (somme des quantités × encombrement). */
export function bagLoad(w: WorldDef, p: PlayerState): number {
  let n = 0;
  for (const [id, q] of Object.entries(p.items)) n += q * (findItem(w, id)?.bulk ?? 1);
  return n;
}
/** Contenance du sac : réglage du monde + objets qui l'agrandissent. Infinity sans réglage. */
export function bagCapacity(w: WorldDef, p: PlayerState): number {
  const base = w.settings.bag?.capacity;
  if (base === undefined) return Infinity;
  return base + bagBonusTotal(w, p.items);
}
/**
 * Places ajoutées par les objets possédés : on additionne les objets sans emplacement ; pour ceux qui partagent un
 * emplacement (`bagSlot` : une seule charrette à la fois…), seul le meilleur compte.
 */
export function bagBonusTotal(w: WorldDef, items: Record<Id, number>): number {
  let free = 0;
  const best: Record<string, number> = {};
  for (const i of w.items) {
    if (!i.bagBonus || !((items[i.id] ?? 0) > 0)) continue;
    if (i.bagSlot) best[i.bagSlot] = Math.max(best[i.bagSlot] ?? 0, i.bagBonus);
    else free += i.bagBonus;
  }
  return free + Object.values(best).reduce((a, b) => a + b, 0);
}
/** Combien d'unités de cet objet rentrent encore dans le sac. */
export function bagRoom(w: WorldDef, p: PlayerState, item: Id): number {
  const cap = bagCapacity(w, p);
  if (cap === Infinity) return Infinity;
  const def = findItem(w, item);
  const bulk = def?.bulk ?? 1;
  if (bulk <= 0) return Infinity;
  // Un objet qui agrandit le sac fait aussi de la place pour lui-même (seulement ce qu'il ajoute de plus).
  const bonus = def?.bagBonus && !(p.items[item] ?? 0) ? bagBonusTotal(w, { ...p.items, [item]: 1 }) - bagBonusTotal(w, p.items) : 0;
  return Math.max(0, Math.floor((cap + bonus - bagLoad(w, p)) / bulk));
}
export function buildingLevel(state: WorldState, building: Id): number {
  return state.levels?.[building] ?? 1;
}
/** Réglages du niveau actuel d'un bâtiment (undefined au niveau 1). */
export function levelDef(w: WorldDef, state: WorldState, building: Id): BuildingLevelDef | undefined {
  const lvl = buildingLevel(state, building);
  return lvl > 1 ? w.buildings.find((b) => b.id === building)?.levels?.[lvl - 2] : undefined;
}
/** Stock max par objet d'un inventaire de bâtiment (selon son niveau). Infinity sans réglage. */
export function inventoryMax(ctx: { world: WorldDef; state: WorldState }, building: Id, inventory: Id): number {
  const lvl = buildingLevel(ctx.state, building);
  const b = ctx.world.buildings.find((x) => x.id === building);
  for (let l = lvl; l >= 2; l--) {
    const m = b?.levels?.[l - 2]?.max?.[inventory];
    if (m !== undefined) return m;
  }
  const mod = b?.modules.find((m) => m.id === inventory && m.type === 'inventory') as InventoryModule | undefined;
  return mod?.max ?? Infinity;
}
export function stockRoom(ctx: { world: WorldDef; state: WorldState }, building: Id, inventory: Id, item: Id): number {
  const max = inventoryMax(ctx, building, inventory);
  if (max === Infinity) return Infinity;
  return Math.max(0, max - (ctx.state.inventories[`${building}/${inventory}`]?.[item] ?? 0));
}
/** Durée des travaux d'un bâtiment selon son niveau. */
export function levelSpeed(w: WorldDef, state: WorldState, building: Id): number {
  return levelDef(w, state, building)?.speed ?? 1;
}
export const findJob = (w: WorldDef, id: Id) => w.jobs.find((j) => j.id === id);
export const findModifier = (w: WorldDef, id: Id) => w.modifiers.find((m) => m.id === id);
export const findVariable = (w: WorldDef, id: Id) => w.variables.find((v) => v.id === id);

export function findModule<T extends ModuleDef['type']>(
  b: BuildingDef,
  id: Id,
  type: T,
): Extract<ModuleDef, { type: T }> {
  const m = b.modules.find((x) => x.id === id);
  if (!m || m.type !== type) throw new RuleError(`Module ${type} « ${id} » introuvable dans ${b.id}`);
  return m as Extract<ModuleDef, { type: T }>;
}

export const itemName = (w: WorldDef, id: Id) => {
  const it = findItem(w, id);
  return it ? `${it.emoji ? it.emoji + ' ' : ''}${it.name}` : id;
};

/** XP totale pour atteindre un niveau de métier (niveau 1 : 0), selon `xpPerLevel` et `xpGrowth`. */
export function jobXpFor(job: { xpPerLevel: number; xpGrowth?: number }, level: number): number {
  const base = Math.max(1, job.xpPerLevel);
  const g = job.xpGrowth && job.xpGrowth > 1 ? job.xpGrowth : 1;
  let total = 0;
  for (let l = 1; l < level; l++) total += Math.round(base * g ** (l - 1));
  return total;
}
/** Niveau de métier atteint avec cette XP (sans limite : le niveau maximum s'applique à part). */
export function jobLevelFor(job: { xpPerLevel: number; xpGrowth?: number }, xp: number): number {
  let level = 1;
  while (level < 1000 && xp >= jobXpFor(job, level + 1)) level++;
  return level;
}

export function jobProgress(p: PlayerState, job: Id) {
  return p.jobs[job] ?? { xp: 0, level: 1 };
}

export function activeModifiers(p: PlayerState, now: number) {
  return p.modifiers.filter((m) => m.expiresAt > now);
}

/** Inventaire ciblé : celui du joueur, ou un inventaire du bâtiment courant. */
export function inventoryOf(ctx: Ctx, inventory?: Id): Record<Id, number> {
  if (!inventory) return ctx.player.items;
  findModule(ctx.building, inventory, 'inventory');
  const key = scopeKey(ctx.building.id, inventory);
  return (ctx.state.inventories[key] ??= {});
}

// ---------------------------------------------------------------------------
// Conditions
// ---------------------------------------------------------------------------

const OPS: Record<CompareOp, (a: number | string, b: number | string) => boolean> = {
  eq: (a, b) => a === b,
  neq: (a, b) => a !== b,
  gt: (a, b) => a > b,
  gte: (a, b) => a >= b,
  lt: (a, b) => a < b,
  lte: (a, b) => a <= b,
};
const OP_LABEL: Record<CompareOp, string> = { eq: '=', neq: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤' };

export interface Verdict {
  ok: boolean;
  /** Explication lisible par un créateur (diagnostic du Studio). */
  reason: string;
}

export function evaluate(ctx: Ctx, c: Condition | undefined): Verdict {
  if (!c) return { ok: true, reason: 'aucune condition' };
  const w = ctx.world;
  const p = ctx.player;
  switch (c.type) {
    case 'all': {
      for (const sub of c.conditions) {
        const v = evaluate(ctx, sub);
        if (!v.ok) return v;
      }
      return { ok: true, reason: 'toutes les conditions sont remplies' };
    }
    case 'any': {
      const reasons: string[] = [];
      for (const sub of c.conditions) {
        const v = evaluate(ctx, sub);
        if (v.ok) return v;
        reasons.push(v.reason);
      }
      return { ok: false, reason: `aucune alternative remplie (${reasons.join(' ; ')})` };
    }
    case 'not': {
      const v = evaluate(ctx, c.condition);
      return { ok: !v.ok, reason: v.ok ? `refusé car ${v.reason}` : `accepté car ${v.reason}` };
    }
    case 'stat': {
      const value = p.stats[c.stat] ?? findStat(w, c.stat)?.initial ?? 0;
      const ok = OPS[c.op](value, c.value);
      const name = findStat(w, c.stat)?.name ?? c.stat;
      return { ok, reason: `${name} = ${value} (attendu ${OP_LABEL[c.op]} ${c.value})` };
    }
    case 'hasJob': {
      if (!c.job) {
        const ok = p.activeJobs.length > 0;
        return { ok, reason: ok ? `métier actif : ${p.activeJobs.join(', ')}` : 'aucun métier actif' };
      }
      const ok = p.activeJobs.includes(c.job);
      const name = findJob(w, c.job)?.name ?? c.job;
      return { ok, reason: ok ? `exerce le métier ${name}` : `n'exerce pas le métier ${name}` };
    }
    case 'jobLevel': {
      const level = jobProgress(p, c.job).level;
      const ok = OPS[c.op](level, c.value);
      const job = findJob(w, c.job);
      const name = `${job?.emoji ? job.emoji + ' ' : ''}${job?.name ?? c.job}`;
      if (c.op === 'gte') return { ok, reason: ok ? `${name} niveau ${level}` : `il faut être ${name} niveau ${c.value} (tu es niveau ${level})` };
      return { ok, reason: `niveau ${name} = ${level} (attendu ${OP_LABEL[c.op]} ${c.value})` };
    }
    case 'variable': {
      const value = ctx.state.variables[c.variable];
      const ok = value !== undefined && OPS[c.op](value, c.value);
      return { ok, reason: `${findVariable(w, c.variable)?.name ?? c.variable} = ${value} (attendu ${OP_LABEL[c.op]} ${c.value})` };
    }
    case 'item': {
      const qty = inventoryOf(ctx, c.inventory)[c.item] ?? 0;
      const ok = OPS[c.op](qty, c.value);
      const where = c.inventory ? `stock ${c.inventory}` : 'inventaire du joueur';
      return { ok, reason: `${itemName(w, c.item)} : ${qty} dans ${where} (attendu ${OP_LABEL[c.op]} ${c.value})` };
    }
    case 'modifierActive': {
      const active = activeModifiers(p, ctx.now);
      const ok = c.modifier ? active.some((m) => m.id === c.modifier) : active.length > 0;
      return { ok, reason: ok ? 'bonus actif' : 'aucun bonus correspondant actif' };
    }
    case 'tool': {
      const name = itemName(w, c.item);
      if ((p.items[c.item] ?? 0) < 1) return { ok: false, reason: `${name} requis(e)` };
      const dur = p.tools?.[c.item] ?? findItem(w, c.item)?.tool?.maxDurability ?? 0;
      const min = c.minDurability ?? 1;
      return dur >= min ? { ok: true, reason: `${name} : ${dur} de durabilité` } : { ok: false, reason: dur <= 0 ? `${name} cassé(e) : fais-le réparer` : `${name} trop usé(e) (${dur}/${min})` };
    }
    case 'equipment': {
      const it = w.items.find((i) => i.equipment?.slot === c.slot && (p.items[i.id] ?? 0) > 0);
      const label = c.slot === 'arme' ? 'une arme' : c.slot === 'armure' ? 'une armure' : `un équipement « ${c.slot} »`;
      return it ? { ok: true, reason: `${itemName(w, it.id)}` } : { ok: false, reason: `il faut ${label}` };
    }
    case 'compare': {
      const a = Number(ctx.state.variables[c.left] ?? 0);
      const b = Number(ctx.state.variables[c.right] ?? 0);
      const ok = compare(c.op, a, b);
      return { ok, reason: `${findVariable(w, c.left)?.name ?? c.left} = ${a}, ${findVariable(w, c.right)?.name ?? c.right} = ${b} (attendu ${OP_LABEL[c.op]})` };
    }
    case 'objective': {
      const pct = objectivePercent(ctx, here(ctx, c.building), c.objective);
      const ok = compare(c.op, pct, c.value);
      return { ok, reason: `objectif ${c.objective} à ${pct} % (attendu ${OP_LABEL[c.op]} ${c.value} %)` };
    }
    case 'quest': {
      const done = p.questsDone?.includes(c.quest) ?? false;
      const active = p.quest?.id === c.quest;
      const status = done ? 'done' : active ? 'active' : 'none';
      const name = w.quests?.quests.find((q) => q.id === c.quest)?.name ?? c.quest;
      return { ok: status === c.status, reason: `quête ${name} : ${status === 'done' ? 'réussie' : status === 'active' ? 'en cours' : 'non commencée'}` };
    }
    case 'knows': {
      const ok = knows(ctx.state, p, c.knowledge, w);
      const k = w.knowledge?.find((x) => x.id === c.knowledge);
      return { ok, reason: ok ? `${k?.name ?? c.knowledge} : connu` : `il faut d’abord trouver ${k?.kind === 'plan' ? 'le plan' : 'la recette'} : ${k?.name ?? c.knowledge}` };
    }
    case 'buildingLevel': {
      const bid = here(ctx, c.building);
      const lvl = buildingLevel(ctx.state, bid);
      const name = w.buildings.find((b) => b.id === bid)?.name ?? c.building;
      const ok = compare(c.op, lvl, c.value);
      return { ok, reason: (c.op === 'gte' || c.op === 'gt') && !ok ? `il faut ${name} au niveau ${c.op === 'gt' ? c.value + 1 : c.value} (aujourd’hui ${lvl}) : 🔨 Améliorer` : `${name} est au niveau ${lvl} (attendu ${OP_LABEL[c.op]} ${c.value})` };
    }
    case 'built': {
      const planned = !!w.map?.plans?.some((x) => x.building === c.building);
      // Un modèle reproductible est « construit » dès qu'une de ses instances existe.
      const ok = !planned || !!ctx.state.map?.built?.[c.building] || instancesOf(ctx.state, c.building).length > 0;
      const name = w.buildings.find((b) => b.id === c.building)?.name ?? c.building;
      return { ok, reason: ok ? `${name} est construit` : `${name} n’est pas encore construit` };
    }
    case 'king': {
      const ok = !!ctx.state.king && ctx.state.king.player === ctx.playerId;
      return { ok, reason: ok ? 'le Roi' : 'réservé au Roi' };
    }
    case 'lord': {
      const lords = Object.entries(ctx.state.lords ?? {}).filter(([, l]) => l.player === ctx.playerId);
      const ok = c.building ? lords.some(([b]) => b === here(ctx, c.building!)) : lords.length > 0;
      const bname = c.building ? (w.buildings.find((b) => b.id === c.building)?.name ?? c.building) : undefined;
      return { ok, reason: ok ? 'propriétaire' : bname ? `il faut être propriétaire de ${bname}` : 'il faut être propriétaire d’un bâtiment' };
    }
    case 'royalQuest': {
      const ok = !!ctx.state.royal?.[c.quest];
      const name = w.quests?.royal?.find((q) => q.id === c.quest)?.name ?? c.quest;
      return { ok, reason: `quête du Royaume ${name} : ${ok ? 'accomplie' : 'pas encore accomplie'}` };
    }
  }
}

// ---------------------------------------------------------------------------
// Textes
// ---------------------------------------------------------------------------

export function pickText(ctx: Ctx, t: Text | undefined): string {
  if (t === undefined) return '';
  if (typeof t === 'string') return interpolate(ctx, t);
  for (const c of t.cases) if (evaluate(ctx, c.when).ok) return interpolate(ctx, c.text);
  return '';
}

/**
 * Variables disponibles dans les textes :
 * {player} {player.stat.<id>} {player.job} {player.level.<job>} {player.xp.<job>}
 * {var.<id>} {var.<id>.label} {building.name} {npc.name}
 * {stock.<inventaire>.<objet>} {production.<module>.free|cooking|ready} {objective.<bâtiment>.<objectif>} (en %)
 * {event.left.<minute>} : temps restant avant la minute <minute> de l'événement en cours (« 12 min »)
 */
export function interpolate(ctx: Ctx, s: string): string {
  return s.replace(/\{([a-zA-Z0-9_.\-]+)\}/g, (whole, path: string) => {
    const v = resolvePath(ctx, path.split('.'));
    return v === undefined ? whole : String(v);
  });
}

function resolvePath(ctx: Ctx, parts: string[]): string | number | undefined {
  const [head, a, b] = parts;
  const p = ctx.player;
  switch (head) {
    case 'player':
      if (!a) return `<@${ctx.playerId}>`;
      if (a === 'stat' && b) return p.stats[b];
      if (a === 'job')
        return p.activeJobs.length ? p.activeJobs.map((j) => findJob(ctx.world, j)?.name ?? j).join(', ') : 'aucun';
      if (a === 'level' && b) return jobProgress(p, b).level;
      // Sac : « 34/60 » (ou le nombre d'objets si le sac est illimité).
      if (a === 'bag') {
        const cap = bagCapacity(ctx.world, p);
        return cap === Infinity ? bagLoad(ctx.world, p) : `${bagLoad(ctx.world, p)}/${cap}`;
      }
      // Région où se trouve le joueur (carte avec régions).
      if (a === 'zone') {
        const m = ctx.world.map;
        const pos = p.map?.pos?.split(',').map(Number) ?? (m ? [m.origin.x, m.origin.y] : undefined);
        return m && pos ? m.zones?.find((z) => z.areas.some((r) => pos[0]! >= r.x && pos[1]! >= r.y && pos[0]! < r.x + r.w && pos[1]! < r.y + r.h))?.name : undefined;
      }
      if (a === 'xp' && b) return jobProgress(p, b).xp;
      return undefined;
    case 'var': {
      if (!a) return undefined;
      const value = ctx.state.variables[a];
      if (b === 'label') return findVariable(ctx.world, a)?.options?.find((o) => o.value === value)?.label ?? value;
      return value;
    }
    case 'event': {
      // Événement en cours (le scénario) : temps restant avant une de ses minutes.
      if (a !== 'left' || b === undefined) return undefined;
      const minute = Number(b);
      const st = Object.values(ctx.state.events ?? {}).find((e) => e.status === 'running' || e.status === 'paused');
      if (!Number.isFinite(minute)) return undefined;
      if (!st) return '—';
      const el = st.elapsedMs + (st.status === 'running' && st.resumedAt !== undefined ? ctx.now - st.resumedAt : 0);
      const left = Math.ceil((minute * 60_000 - el) / 60_000);
      return left <= 0 ? 'terminé' : left === 1 ? 'moins d’une minute' : left >= 60 ? `${Math.floor(left / 60)} h ${String(left % 60).padStart(2, '0')}` : `${left} min`;
    }
    case 'king': {
      // Le Roi : {king.name} (« personne » s'il n'y en a pas).
      if (a === 'name') return ctx.state.king?.name ?? 'personne';
      return undefined;
    }
    case 'building': {
      if (a === 'name') return ctx.building.name;
      // Seigneur du lieu : {building.lord} (« personne » s'il n'y en a pas).
      if (a === 'lord') return ctx.state.lords?.[ctx.building.id]?.name ?? 'personne';
      // Niveau d'amélioration : {building.level}, {building.levels} (niveau maximal), {building.levelName}.
      const lvl = buildingLevel(ctx.state, ctx.building.id);
      if (a === 'level') return lvl;
      if (a === 'levels') return (ctx.building.levels?.length ?? 0) + 1;
      if (a === 'levelName') return (lvl > 1 ? ctx.building.levels?.[lvl - 2]?.name : undefined) ?? (lvl > 1 ? `niveau ${lvl}` : 'de base');
      return undefined;
    }
    case 'npc':
      return a === 'name' ? ctx.building.npc?.name : a === 'title' ? ctx.building.npc?.title : undefined;
    case 'stock':
      if (!a || !b) return undefined;
      return inventoryOf(ctx, a)[b] ?? 0;
    case 'production': {
      if (!a || !b) return undefined;
      const counts = stationCounts(ctx, a);
      return counts[b as keyof typeof counts];
    }
    case 'objective':
      if (!a || !b) return undefined;
      try {
        return objectivePercent(ctx, a, b);
      } catch {
        return undefined;
      }
  }
  return undefined;
}

export function stationCounts(ctx: Ctx, production: Id) {
  const stations = ctx.state.stations[scopeKey(ctx.building.id, production)] ?? [];
  const counts = { free: 0, cooking: 0, ready: 0 };
  for (const s of stations) {
    if (!s) counts.free++;
    else if (ctx.now < s.endsAt) counts.cooking++;
    else counts.ready++;
  }
  return counts;
}

// ---------------------------------------------------------------------------
// Actions (dans une transaction : une erreur annule tout)
// ---------------------------------------------------------------------------

function clampStat(ctx: Ctx, stat: Id, value: number) {
  const def = findStat(ctx.world, stat);
  if (!def) throw new RuleError(`Statistique inconnue : ${stat}`);
  return Math.min(def.max ?? Infinity, Math.max(def.min, value));
}

export function applyAction(ctx: Ctx, a: Action): void {
  const w = ctx.world;
  const p = ctx.player;
  switch (a.type) {
    case 'stat.add': {
      const def = findStat(w, a.stat);
      if (!def) throw new RuleError(`Statistique inconnue : ${a.stat}`);
      const before = p.stats[a.stat] ?? def.initial;
      // Une dépense impossible échoue (bourse insuffisante) ; un gain est simplement plafonné.
      if (a.amount < 0 && before + a.amount < def.min && !def.floorAtMin)
        throw new RuleError(`${def.emoji ?? ''} ${def.name} insuffisant(e) : il manque ${def.min - (before + a.amount)}`.trim());
      const after = clampStat(ctx, a.stat, before + a.amount);
      p.stats[a.stat] = after;
      ctx.changes.push({ kind: 'stat', stat: a.stat, before, after });
      // Dépense d'une statistique « au repos » (endurance…) : le repos recommence à zéro.
      if (a.amount < 0 && def.drift?.restSec) {
        (p.restUntil ??= {})[a.stat] = ctx.now + def.drift.restSec * 1000;
        if (p.driftAt) delete p.driftAt[a.stat];
      }
      return;
    }
    case 'stat.set': {
      const before = p.stats[a.stat] ?? 0;
      const after = clampStat(ctx, a.stat, a.value);
      p.stats[a.stat] = after;
      ctx.changes.push({ kind: 'stat', stat: a.stat, before, after });
      return;
    }
    case 'item.give': {
      const def = findItem(w, a.item);
      if (!def) throw new RuleError(`Objet inconnu : ${a.item}`);
      const inv = inventoryOf(ctx, a.inventory);
      // Place disponible : sac du joueur (total) ou stock du bâtiment (par objet).
      let qty = a.qty;
      const room = a.inventory ? stockRoom(ctx, ctx.building.id, a.inventory, a.item) : bagRoom(w, p, a.item);
      if (qty > room && ctx.overflow !== 'ignore') {
        const where = a.inventory ? `le stock de ${ctx.building.name} est plein (${inventoryMax(ctx, ctx.building.id, a.inventory)} ${itemName(w, a.item)} au plus)` : `ton sac est plein (${bagLoad(w, p)}/${bagCapacity(w, p)})`;
        if (ctx.overflow !== 'drop') throw new RuleError(`🎒 Pas assez de place : ${where}. Fais de la place d’abord.`);
        ctx.changes.push({ kind: 'lost', item: a.item, qty: qty - Math.max(0, room), inventory: a.inventory });
        qty = Math.max(0, room);
        if (!qty) return;
      }
      // Un outil reçu par un joueur qui n'en avait pas arrive neuf.
      if (!a.inventory && def.tool && (inv[a.item] ?? 0) === 0) p.tools[a.item] = def.tool.maxDurability;
      inv[a.item] = (inv[a.item] ?? 0) + qty;
      ctx.changes.push({ kind: 'item', item: a.item, delta: qty, inventory: a.inventory });
      return;
    }
    case 'knowledge.learn': {
      const k = w.knowledge?.find((x) => x.id === a.knowledge);
      if (!k) throw new RuleError(`Recette inconnue : ${a.knowledge}`);
      if (knows(ctx.state, p, k.id, w)) throw new RuleError(`📜 ${k.shared ? 'Le Royaume connaît' : 'Tu connais'} déjà ${k.kind === 'plan' ? 'ce plan' : 'cette recette'} : ${k.name}.`);
      if (k.shared) (ctx.state.known ??= []).push(k.id);
      else (p.known ??= []).push(k.id);
      ctx.changes.push({ kind: 'learn', knowledge: k.id, shared: !!k.shared });
      questTag(ctx, `learn:${k.id}`);
      return;
    }
    case 'item.take': {
      const inv = inventoryOf(ctx, a.inventory);
      const have = inv[a.item] ?? 0;
      if (have < a.qty) throw new RuleError(`${itemName(w, a.item)} : ${have}/${a.qty} disponible(s)`);
      inv[a.item] = have - a.qty;
      if (inv[a.item] === 0) {
        delete inv[a.item];
        if (!a.inventory) delete p.tools[a.item];
        // Se défaire de sa charrette (ou de son sac) alors que le sac déborderait sans elle : refusé.
        if (!a.inventory && findItem(w, a.item)?.bagBonus && ctx.overflow !== 'ignore' && bagLoad(w, p) > bagCapacity(w, p))
          throw new RuleError(`🎒 Sans ${itemName(w, a.item)}, ton sac déborderait (${bagLoad(w, p)}/${bagCapacity(w, p)}) : allège-le d’abord.`);
      }
      ctx.changes.push({ kind: 'item', item: a.item, delta: -a.qty, inventory: a.inventory });
      return;
    }
    case 'job.join': {
      const job = findJob(w, a.job);
      if (!job) throw new RuleError(`Métier inconnu : ${a.job}`);
      if (p.activeJobs.includes(a.job)) throw new RuleError(`Tu exerces déjà le métier ${job.name}.`);
      if (p.activeJobs.length >= w.settings.maxActiveJobs)
        throw new RuleError(
          w.settings.maxActiveJobs === 1 ? 'Tu exerces déjà un métier.' : `Maximum ${w.settings.maxActiveJobs} métiers simultanés.`,
        );
      p.activeJobs.push(a.job);
      p.jobs[a.job] ??= { xp: 0, level: 1 };
      ctx.changes.push({ kind: 'job', job: a.job, joined: true });
      return;
    }
    case 'job.leave': {
      const target = a.job ?? p.activeJobs[0];
      if (!target || !p.activeJobs.includes(target)) throw new RuleError("Tu n'exerces pas ce métier.");
      // La progression (XP, niveau) est conservée.
      p.activeJobs = p.activeJobs.filter((j) => j !== target);
      ctx.changes.push({ kind: 'job', job: target, joined: false });
      return;
    }
    case 'job.xp': {
      const job = findJob(w, a.job);
      if (!job) throw new RuleError(`Métier inconnu : ${a.job}`);
      const prog = (p.jobs[a.job] ??= { xp: 0, level: 1 });
      const levelBefore = prog.level;
      prog.xp += a.amount;
      const computed = jobLevelFor(job, prog.xp);
      // Le niveau ne redescend jamais.
      prog.level = Math.min(job.maxLevel ?? Infinity, Math.max(prog.level, computed));
      ctx.changes.push({ kind: 'xp', job: a.job, amount: a.amount, levelBefore, levelAfter: prog.level });
      return;
    }
    case 'job.setLevel': {
      const job = findJob(w, a.job);
      if (!job) throw new RuleError(`Métier inconnu : ${a.job}`);
      const prog = (p.jobs[a.job] ??= { xp: 0, level: 1 });
      const levelBefore = prog.level;
      prog.level = a.level;
      prog.xp = jobXpFor(job, a.level);
      ctx.changes.push({ kind: 'xp', job: a.job, amount: 0, levelBefore, levelAfter: a.level });
      return;
    }
    case 'modifier.apply': {
      const mod = findModifier(w, a.modifier);
      if (!mod) throw new RuleError(`Bonus inconnu : ${a.modifier}`);
      let replaced: Id | undefined;
      p.modifiers = p.modifiers.filter((m) => {
        if (m.expiresAt <= ctx.now) return false; // nettoyage des bonus expirés
        const other = findModifier(w, m.id);
        const sameSlot = m.id === mod.id || (mod.exclusiveGroup && other?.exclusiveGroup === mod.exclusiveGroup);
        if (sameSlot && m.id !== mod.id) replaced = m.id;
        return !sameSlot;
      });
      p.modifiers.push({ id: mod.id, expiresAt: ctx.now + a.durationSec * 1000 });
      ctx.changes.push({ kind: 'modifier', modifier: mod.id, durationSec: a.durationSec, replaced });
      return;
    }
    case 'tool.wear': {
      const def = findItem(w, a.item);
      if (!def?.tool) throw new RuleError(`${itemName(w, a.item)} n'est pas un outil.`);
      if ((p.items[a.item] ?? 0) < 1) throw new RuleError(`${itemName(w, a.item)} requis(e).`);
      const before = p.tools[a.item] ?? def.tool.maxDurability;
      if (before <= 0) throw new RuleError(`${itemName(w, a.item)} est cassé(e) : fais-le réparer.`);
      p.tools[a.item] = Math.max(0, before - a.amount);
      ctx.changes.push({ kind: 'tool', item: a.item, before, after: p.tools[a.item]!, max: def.tool.maxDurability });
      return;
    }
    case 'tool.repair': {
      const def = findItem(w, a.item);
      if (!def?.tool) throw new RuleError(`${itemName(w, a.item)} n'est pas un outil.`);
      if ((p.items[a.item] ?? 0) < 1) throw new RuleError(`${itemName(w, a.item)} absent(e) de l'inventaire.`);
      const before = p.tools[a.item] ?? def.tool.maxDurability;
      if (before >= def.tool.maxDurability) throw new RuleError(`${itemName(w, a.item)} est déjà en parfait état.`);
      p.tools[a.item] = Math.min(def.tool.maxDurability, before + (a.amount ?? def.tool.maxDurability));
      ctx.changes.push({ kind: 'tool', item: a.item, before, after: p.tools[a.item]!, max: def.tool.maxDurability });
      return;
    }
    case 'music.play': {
      const bid = here(ctx, a.building ?? ctx.building.id);
      const b = w.buildings.find((x) => x.id === bid);
      if (!b?.audio?.music) throw new RuleError('Pas de musique dans ce lieu.');
      const cur = (ctx.state.music ??= {})[bid];
      if (cur && cur.until > ctx.now) throw new RuleError('🎶 La musique joue déjà.');
      const lo = Math.max(1, Math.min(a.minSec, a.maxSec));
      const hi = Math.max(a.minSec, a.maxSec);
      const sec = lo + Math.floor((ctx.random ?? Math.random)() * (hi - lo + 1));
      ctx.state.music[bid] = { ...cur, until: ctx.now + sec * 1000 };
      break;
    }
    case 'weather.set': {
      const def = w.weather;
      if (!def) throw new RuleError('Aucune météo configurée dans ce monde.');
      const st = def.states.find((s) => s.value === a.value);
      if (!st) throw new RuleError(`Météo inconnue : ${a.value}`);
      const minutes = a.minutes ?? Math.round((st.minMinutes + st.maxMinutes) / 2);
      const prev = ctx.state.weather;
      ctx.state.weather = { value: st.value, since: ctx.now, until: ctx.now + Math.max(1, minutes) * 60_000, auto: prev?.auto ?? true };
      ctx.state.variables[def.variable] = st.value;
      ctx.changes.push({ kind: 'variable', variable: def.variable, value: st.value });
      const text = pickText(ctx, st.announce);
      if (text) ctx.events.push({ type: 'announce', text, source: 'météo' });
      return;
    }
    case 'audio.play': {
      if (!a.sound) throw new RuleError('Son non défini.');
      if (a.repeat) {
        // Répétée : les Voice Workers la disent quand des joueurs sont là (voir Engine.lineFor), pas d'événement unique.
        const key = a.character ?? `@${here(ctx, a.building ?? ctx.building.id)}`;
        // Après un saut dans le temps, la fenêtre court depuis l'heure prévue de l'étape : une réplique déjà passée n'est pas redite.
        const until = ctx.now - (ctx.lagMs ?? 0) + a.repeat.forSec * 1000;
        if (until > ctx.now) (ctx.state.lines ??= {})[key] = { sound: a.sound, until, every: Math.max(30, a.repeat.everySec), since: ctx.now, building: here(ctx, a.building ?? ctx.building.id) };
        return;
      }
      ctx.events.push({ type: 'audio.play', building: here(ctx, a.building ?? ctx.building.id), sound: a.sound, player: ctx.playerId, ...(a.character ? { character: a.character } : {}) });
      return;
    }
    case 'variable.add': {
      if (!findVariable(w, a.variable)) throw new RuleError(`Variable inconnue : ${a.variable}`);
      const value = Number(ctx.state.variables[a.variable] ?? 0) + a.amount;
      ctx.state.variables[a.variable] = value;
      ctx.changes.push({ kind: 'variable', variable: a.variable, value });
      return;
    }
    case 'if': {
      for (const sub of evaluate(ctx, a.when).ok ? a.then : (a.else ?? [])) applyAction(ctx, sub);
      return;
    }
    case 'players.each': {
      for (const [id, pl] of Object.entries(ctx.state.players)) {
        const sub: Ctx = { ...ctx, playerId: id, player: normalizePlayer(pl), changes: [] };
        for (const act of a.actions) applyAction(sub, act);
      }
      return;
    }
    case 'quest.tag': {
      questTag(ctx, a.tag, a.amount ?? 1);
      return;
    }
    case 'announce': {
      const msg = pickText(ctx, a.text);
      if (msg) ctx.events.push({ type: 'announce', text: msg, source: ctx.building.name || 'Royaume' });
      return;
    }
    case 'objective.add': {
      contributeObjective(ctx, here(ctx, a.building), a.objective, a.item, a.qty);
      return;
    }
    case 'variable.set': {
      if (!findVariable(w, a.variable)) throw new RuleError(`Variable inconnue : ${a.variable}`);
      ctx.state.variables[a.variable] = a.value;
      ctx.changes.push({ kind: 'variable', variable: a.variable, value: a.value });
      return;
    }
  }
}

// ---------------------------------------------------------------------------
// Objectifs communs
// ---------------------------------------------------------------------------

export function objectiveDef(w: WorldDef, building: Id, objective: Id) {
  const b = w.buildings.find((x) => x.id === building);
  const m = b?.modules.find((x) => x.id === objective);
  if (!b || !m || m.type !== 'objective') throw new RuleError(`Objectif inconnu : ${building}/${objective}`);
  return { b, m };
}

export function objectivePercent(ctx: Ctx, building: Id, objective: Id): number {
  const { m } = objectiveDef(ctx.world, building, objective);
  const st = ctx.state.objectives[scopeKey(building, objective)];
  if (st?.completedAt) return 100;
  const goals = Object.entries(m.goals);
  const total = goals.reduce((s, [, g]) => s + g, 0);
  const done = goals.reduce((s, [it, g]) => s + Math.min(g, st?.progress[it] ?? 0), 0);
  return Math.floor((done / Math.max(1, total)) * 100);
}

/**
 * Contribution à un objectif commun (objets déjà retirés par l'appelant, ou contribution directe).
 * Crédite le joueur, donne l'XP par unité, déclenche la réussite. Renvoie la quantité retenue.
 */
export function contributeObjective(ctx: Ctx, building: Id, objective: Id, item: Id, qty: number): { qty: number; completed: boolean } {
  const { b, m } = objectiveDef(ctx.world, building, objective);
  const sub: Ctx = b.id === ctx.building.id ? ctx : { ...ctx, building: b };
  if (m.when && !evaluate(sub, m.when).ok) throw new RuleError(pickText(sub, m.closedText) || `${m.name} n’accepte pas de contribution pour l’instant.`);
  const st = (ctx.state.objectives[scopeKey(b.id, m.id)] ??= { progress: {}, contributors: {} });
  if (st.completedAt) throw new RuleError(`${m.name} : objectif déjà atteint.`);
  const goal = m.goals[item];
  if (!goal) throw new RuleError(`${itemName(ctx.world, item)} ne sert pas à cet objectif.`);
  const kept = Math.min(qty, goal - (st.progress[item] ?? 0));
  if (kept <= 0) throw new RuleError('Cette ressource est déjà complète.');
  st.progress[item] = (st.progress[item] ?? 0) + kept;
  if (ctx.playerId !== '__monde__') {
    st.contributors[ctx.playerId] = (st.contributors[ctx.playerId] ?? 0) + kept;
    if (m.currency && m.unitRewards?.[item]) applyAction(ctx, { type: 'stat.add', stat: m.currency, amount: m.unitRewards[item]! * kept });
    if (m.xpPerUnit) applyAction(ctx, { type: 'stat.add', stat: m.xpPerUnit.stat, amount: m.xpPerUnit.amount * kept });
    questTag(ctx, `objective:${b.id}/${m.id}`, kept);
    questTag(ctx, `objective:${b.id}/${m.id}:${item}`, kept);
  }
  let completed = false;
  if (Object.entries(m.goals).every(([it, g]) => (st.progress[it] ?? 0) >= g)) {
    st.completedAt = ctx.now;
    completed = true;
    for (const act of m.onComplete?.actions ?? []) applyAction(sub, act);
    const msg = pickText(sub, m.onComplete?.announce);
    if (msg) ctx.events.push({ type: 'announce', text: msg, source: m.name });
  }
  return { qty: kept, completed };
}

/** Résumé lisible des changements (« ⚡ Énergie 70 → 100 · ✨ … activé 10 min »). */
export function describeChanges(ctx: Ctx, changes: Change[] = ctx.changes): string {
  const parts: string[] = [];
  for (const c of changes) {
    switch (c.kind) {
      case 'learn': {
        const k = ctx.world.knowledge?.find((x) => x.id === c.knowledge);
        parts.push(`📜 ${k?.kind === 'plan' ? 'Plan découvert' : 'Recette apprise'} : **${k?.emoji ? k.emoji + ' ' : ''}${k?.name ?? c.knowledge}**${c.shared ? ' (pour tout le Royaume)' : ''}`);
        break;
      }
      case 'lost':
        parts.push(`🎒 ${c.inventory ? 'stock plein' : 'sac plein'} : ${c.qty} × ${itemName(ctx.world, c.item)} perdu${c.qty > 1 ? 's' : ''}`);
        break;
      case 'stat': {
        const def = findStat(ctx.world, c.stat);
        if (def?.kind === 'currency') continue; // la dépense est annoncée séparément
        if (c.before !== c.after)
          parts.push(`${def?.emoji ?? ''} ${def?.name ?? c.stat} **${c.before} → ${c.after}${def?.max ? '/' + def.max : ''}**`.trim());
        break;
      }
      case 'modifier': {
        const m = findModifier(ctx.world, c.modifier);
        let s = `✨ **${m?.emoji ?? ''} ${m?.name ?? c.modifier}** activé pour ${Math.round(c.durationSec / 60)} min`;
        if (c.replaced) s += ' (bonus précédent remplacé)';
        parts.push(s);
        break;
      }
      case 'tool':
        parts.push(`${itemName(ctx.world, c.item)} **${c.before} → ${c.after}/${c.max}**${c.after === 0 ? ' (cassé·e !)' : ''}`);
        break;
      case 'item':
        if (!c.inventory && c.delta > 0) parts.push(`+${c.delta} ${itemName(ctx.world, c.item)}`);
        break;
      case 'xp':
        if (c.amount) parts.push(`+${c.amount} XP ${findJob(ctx.world, c.job)?.name ?? c.job}`);
        if (c.levelAfter > c.levelBefore) parts.push(`🎉 Niveau ${c.levelAfter} atteint !`);
        break;
      default:
        break;
    }
  }
  return parts.join(' · ');
}


/**
 * La condition échoue-t-elle à cause d'un niveau de métier pas atteint ?
 * (un « jobLevel » au premier niveau de la condition, ou dans un « all »). Sert à cacher ce qui est hors de portée.
 */
export function levelTooLow(ctx: Ctx, c: Condition | undefined): boolean {
  if (!c) return false;
  if (c.type === 'jobLevel') return !evaluate(ctx, c).ok;
  if (c.type === 'all') return c.conditions.some((x) => levelTooLow(ctx, x));
  return false;
}

/** Paliers atteints par le joueur (un par statistique : le plus haut atteint). */
export function activeLevels(world: WorldDef, player: PlayerState): { stat: StatDef; level: StatLevel }[] {
  const out: { stat: StatDef; level: StatLevel }[] = [];
  for (const def of world.stats) {
    if (!def.levels?.length) continue;
    const v = player.stats[def.id] ?? def.initial;
    let best: StatLevel | undefined;
    for (const l of def.levels) if (v >= l.from && (!best || l.from > best.from)) best = l;
    if (best) out.push({ stat: def, level: best });
  }
  return out;
}

/** Résumé des effets d'un palier, en mots simples. */
export function levelEffects(l: StatLevel): string {
  const fx: string[] = [];
  if (l.blocksWork) fx.push('impossible de travailler');
  else {
    if (l.yield !== undefined && l.yield !== 1) fx.push(`récoltes ${l.yield > 1 ? '+' : '−'}${Math.round(Math.abs(l.yield - 1) * 100)} %`);
    if (l.fumble) fx.push(`${Math.round(l.fumble * 100)} % de risque de tout rater`);
  }
  return fx.join(' · ');
}

/** Ligne affichée au joueur pour un palier : « 🥴 Éméché : récoltes −20 % · 10 % de risque de tout rater ». */
export function levelLine(l: StatLevel): string {
  const fx = levelEffects(l);
  return `${l.emoji ?? '•'} **${l.name}**${fx ? ` : ${fx}` : ''}${l.text ? `\n-# ${l.text}` : ''}`;
}

/**
 * Évolution automatique des statistiques (StatDef.drift), appelée par Engine.tick().
 * Un pas tous les `everySec` depuis le dernier ; arrivé à la borne, le compteur s'arrête (aucune écriture inutile).
 */
export function driftStats(world: WorldDef, state: WorldState, now: number): void {
  const defs = world.stats.filter((d) => d.drift && d.drift.amount !== 0 && d.drift.everySec > 0);
  if (!defs.length) return;
  for (const p of Object.values(state.players)) {
    for (const d of defs) {
      const { amount, everySec } = d.drift!;
      const v = p.stats[d.id] ?? d.initial;
      const bound = amount < 0 ? d.min : (d.max ?? Infinity);
      const atBound = amount < 0 ? v <= bound : v >= bound;
      if (atBound) {
        if (p.driftAt?.[d.id] !== undefined) delete p.driftAt[d.id];
        continue;
      }
      // Repos pas encore terminé : rien ne bouge. Terminé : on compte à partir de sa fin.
      const rest = p.restUntil?.[d.id];
      if (rest !== undefined) {
        if (rest > now) continue;
        delete p.restUntil![d.id];
        (p.driftAt ??= {})[d.id] = rest;
      }
      const last = p.driftAt?.[d.id];
      if (last === undefined) {
        (p.driftAt ??= {})[d.id] = now;
        continue;
      }
      const steps = Math.floor((now - last) / (everySec * 1000));
      if (steps <= 0) continue;
      const next = amount < 0 ? Math.max(bound, v + amount * steps) : Math.min(bound, v + amount * steps);
      p.stats[d.id] = next;
      if (next === bound) delete p.driftAt![d.id];
      else p.driftAt![d.id] = last + steps * everySec * 1000;
    }
  }
}
