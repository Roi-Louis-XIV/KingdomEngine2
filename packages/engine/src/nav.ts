/**
 * Navigation de la vie quotidienne (refonte du monde, décembre 2026) : par menus, sans avancer ni tourner.
 *
 *   Place du village → Sortie Nord → Région Nord → Forêt de chênes → Camp de bûcherons, et retour.
 *
 * Chaque lieu garde une case sur la carte (la géographie sert toujours aux régions, aux salons « de près » et aux
 * expéditions) : se déplacer par menu place le joueur sur la case du lieu. Changer de région passe par une sortie
 * du village ; le bot suit (rôle de la région, salon vocal), comme pour une lisière.
 *
 * Le widget `nav` s'adapte au lieu où il est affiché :
 * - au village (salon du village) : les bâtiments, les sorties, les lots à bâtir ;
 * - dans une sortie : prendre la route, revenir au village ;
 * - dans le salon d'une région : ses points de collecte et ses bâtiments ; sur un point, récolter, bâtir, secrets ;
 * - ailleurs : où l'on est, et comment revenir.
 */
import type { BuildingDef, ExitDef, Id, ZoneDef } from './model.ts';
import type { RButton, RContainer, RSelectOption, RTopLevel } from './components.ts';
import type { PlayerMapState } from './state.ts';
import { type Ctx, RuleError, buildingLevel, evaluate, itemName } from './rules.ts';
import {
  type MapEnv,
  buildRows,
  buildingTile,
  busyBanner,
  canPlanHere,
  planInHand,
  deliverSite,
  fmt,
  isUnbuilt,
  moveTo,
  notBusy,
  openSite,
  parseKey,
  playerMap,
  position,
  readMap,
  tileInfo,
  tileKey,
  zoneAt,
} from './map.ts';
import { type ResolvedSpot, spotAt, spotsIn, startGather, startSecret } from './spots.ts';
import { isTemplate } from './instances.ts';
import { originBuilding, salonsMode, travelTo, visibleFrom } from './places.ts';

const text = (content: string) => ({ type: 'text' as const, content });
const button = (customId: string, label: string, style: RButton['style'] = 'secondary', emoji?: string, disabled?: boolean): RButton => ({ type: 'button', customId, label: label.slice(0, 80), style, emoji, ...(disabled ? { disabled } : {}) });

// ---------------------------------------------------------------------------
// Lieux
// ---------------------------------------------------------------------------

const zoneById = (ctx: Ctx, id: Id | undefined) => (id ? ctx.world.map?.zones?.find((z) => z.id === id) : undefined);
const hubOf = (ctx: Ctx, z: ZoneDef | undefined) => (z?.building ? ctx.world.buildings.find((b) => b.id === z.building) : undefined);
export const exitOfBuilding = (ctx: Ctx, buildingId: Id) => ctx.world.map?.exits?.find((e) => e.building === buildingId);
/** La sortie du village qui mène à cette région (pour revenir). */
const exitTo = (ctx: Ctx, zoneId: Id | undefined) => ctx.world.map?.exits?.find((e) => e.to === zoneId);

/** Région d'un bâtiment (sa case). */
function zoneOfBuilding(ctx: Ctx, id: Id): ZoneDef | undefined {
  const t = buildingTile(ctx.world, ctx.state, id);
  return t ? zoneAt(ctx.world.map!, t.x, t.y) : undefined;
}

/** Bâtiments existants d'une région (ni modèles, ni à construire), avec leur case. */
export function buildingsIn(ctx: Ctx, zoneId: Id | undefined): BuildingDef[] {
  return ctx.world.buildings.filter((b) => !isTemplate(ctx.world, b.id) && !isUnbuilt(ctx.world, ctx.state, b.id) && zoneOfBuilding(ctx, b.id)?.id === zoneId);
}

/** « 📍 🏘️ Le Village › ⛲ Place du village » : où l'on est, en une ligne. */
export function breadcrumb(ctx: Ctx): string {
  const m = ctx.world.map!;
  const pm = readMap(ctx);
  const here = position(ctx, pm);
  const z = zoneAt(m, here.x, here.y);
  const parts: string[] = [];
  if (z) parts.push(`${z.emoji ?? '🗺️'} ${z.name}`);
  const spot = spotAt(ctx.world, ctx.state, tileKey(here.x, here.y));
  const info = tileInfo(ctx, here.x, here.y);
  const b = info.building && !isUnbuilt(ctx.world, ctx.state, info.building) ? ctx.world.buildings.find((x) => x.id === info.building) : undefined;
  if (spot) parts.push(`${spot.emoji} ${spot.name}`);
  if (b && b.id !== z?.building) parts.push(`${b.emoji ?? '🏠'} ${b.name}`);
  else if (!spot && !b && info.name) parts.push(info.name);
  if (pm.expedition) parts.push('🧭 en expédition');
  return `📍 ${parts.join(' › ') || 'Quelque part'}`;
}

// ---------------------------------------------------------------------------
// Déplacements
// ---------------------------------------------------------------------------

function canMove(ctx: Ctx, pm: PlayerMapState) {
  if (pm.trip) throw new RuleError('Tu es déjà en route : attends d’arriver.');
  if (pm.expedition) throw new RuleError('🧭 Tu es en expédition : rentre d’abord (menu Expéditions).');
  notBusy(ctx, pm);
}

/** Se placer sur une case (connue d'office). Renvoie true si l'on a changé de région (le bot suit). */
function teleport(ctx: Ctx, pm: PlayerMapState, x: number, y: number): boolean {
  const k = tileKey(x, y);
  if (!pm.seen.includes(k)) pm.seen.push(k);
  delete pm.stride;
  return !!moveTo(ctx, pm, k).to;
}

/** Aller dans un bâtiment : dans sa région, ou en revenant au village par la sortie qui mène ici. */
export function goBuilding(ctx: Ctx, id: Id): string {
  const m = ctx.world.map!;
  const pm = playerMap(ctx);
  canMove(ctx, pm);
  const b = ctx.world.buildings.find((x) => x.id === id);
  const t = buildingTile(ctx.world, ctx.state, id);
  if (!b || !t || isUnbuilt(ctx.world, ctx.state, id) || isTemplate(ctx.world, id)) throw new RuleError('Ce lieu n’existe pas (encore).');
  const here = position(ctx, pm);
  const from = zoneAt(m, here.x, here.y);
  const to = zoneAt(m, t.x, t.y);
  // On reste dans sa région, sauf pour revenir au village par la sortie de la région où l'on est.
  const backHome = !!to && to.id === m.village && !!exitOfBuilding(ctx, id) && exitOfBuilding(ctx, id)!.to === from?.id;
  if (to?.id !== from?.id && !backHome) throw new RuleError(`Ce lieu est dans ${to?.name ?? 'une autre région'} : passe par une sortie du village.`);
  const crossed = teleport(ctx, pm, t.x, t.y);
  // Changer de région : le bot emmène dans le salon de la région (événement player.zone) ; sinon dans le lieu.
  if (!crossed || to?.building !== id) ctx.events.push({ type: 'player.goto', player: ctx.playerId, building: id });
  return `${b.emoji ?? '🚪'} Tu te rends : **${b.name}**.`;
}

/** Prendre la route d'une sortie : on arrive dans la région où elle mène. */
export function takeExit(ctx: Ctx, exitId: Id): string {
  const m = ctx.world.map!;
  const pm = playerMap(ctx);
  canMove(ctx, pm);
  const e = m.exits?.find((x) => x.id === exitId);
  const z = zoneById(ctx, e?.to);
  if (!e || !z) throw new RuleError('Cette sortie ne mène nulle part.');
  const here = position(ctx, pm);
  if (zoneAt(m, here.x, here.y)?.id !== m.village) throw new RuleError('Il faut être au village pour prendre cette route.');
  const at = e.arrive ?? z.home ?? { x: z.areas[0]!.x, y: z.areas[0]!.y };
  teleport(ctx, pm, at.x, at.y);
  pm.arrival = { text: `${z.emoji ?? '🗺️'} **${z.name}**${z.description ? `\n*${z.description}*` : ''}`, at: ctx.now };
  return `${z.emoji ?? '🗺️'} Tu prends la route : **${z.name}**.`;
}

/** Aller sur un point de collecte (ou un lot à bâtir) de la région où l'on est. */
export function goTile(ctx: Ctx, key: string): string {
  const m = ctx.world.map!;
  const pm = playerMap(ctx);
  canMove(ctx, pm);
  const t = parseKey(key);
  const here = position(ctx, pm);
  if (zoneAt(m, t.x, t.y)?.id !== zoneAt(m, here.x, here.y)?.id) throw new RuleError('Ce lieu n’est pas dans cette région.');
  teleport(ctx, pm, t.x, t.y);
  const spot = spotAt(ctx.world, ctx.state, key);
  const info = tileInfo(ctx, t.x, t.y);
  return `👣 Te voici : **${spot ? `${spot.emoji} ${spot.name}` : info.name ?? info.terrain.name}**.`;
}

/** Revenir au cœur de la région (son salon). */
export function goHub(ctx: Ctx): string {
  const m = ctx.world.map!;
  const pm = playerMap(ctx);
  canMove(ctx, pm);
  const here = position(ctx, pm);
  const z = zoneAt(m, here.x, here.y);
  const hub = hubOf(ctx, z);
  const at = z?.home ?? (hub ? buildingTile(ctx.world, ctx.state, hub.id) : undefined);
  if (!z || !at) throw new RuleError('Pas de point de ralliement ici.');
  teleport(ctx, pm, at.x, at.y);
  if (hub && ctx.building.id !== hub.id) ctx.events.push({ type: 'player.goto', player: ctx.playerId, building: hub.id });
  return `↩️ Retour : **${hub?.name ?? z.name}**.`;
}

// ---------------------------------------------------------------------------
// Rendu
// ---------------------------------------------------------------------------

function levelName(ctx: Ctx, b: BuildingDef, base: string): string {
  const lvl = buildingLevel(ctx.state, b.id);
  return lvl > 1 ? b.levels?.[lvl - 2]?.name ?? base : base;
}

function selectRow(customId: string, placeholder: string, options: RSelectOption[]): RTopLevel[] {
  return options.length ? [{ type: 'row', items: [{ type: 'select', customId, placeholder, options: options.slice(0, 25) }] }] : [];
}

const buildingOption = (b: BuildingDef, description?: string): RSelectOption => ({ label: b.name.slice(0, 100), value: b.id, emoji: b.emoji, ...(description ? { description: description.slice(0, 100) } : {}) });

export function renderNav(env: MapEnv, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const m = ctx.world.map;
  if (!m) return [text('🧭 Aucune carte n’est définie pour ce monde.')];
  if (salonsMode(ctx.world)) return renderSalons(env, accent);
  const pm = readMap(ctx);
  const here = position(ctx, pm);
  const zone = zoneAt(m, here.x, here.y);
  const b = ctx.building;
  const out: RTopLevel[] = [];
  const arrival = pm.arrival && ctx.now - pm.arrival.at < 120_000 ? pm.arrival : undefined;
  if (arrival) out.push({ type: 'container', accent, children: [text(arrival.text.slice(0, 1200))] });
  const { rows, waiting } = busyBanner(env, pm, accent, arrival?.at);
  out.push(...rows);
  const exit = exitOfBuilding(ctx, b.id);
  const hubZone = m.zones?.find((z) => z.building === b.id);
  if (pm.expedition) out.push(...expeditionNote(env, accent));
  else if (exit) out.push(...exitPanel(env, exit, accent, waiting));
  else if (hubZone && hubZone.id === m.village) out.push(...villagePanel(env, hubZone, accent, waiting));
  else if (hubZone) {
    const spot = zone?.id === hubZone.id ? spotAt(ctx.world, ctx.state, tileKey(here.x, here.y)) : undefined;
    const lot = zone?.id === hubZone.id && !spot && !(here.x === hubZone.home?.x && here.y === hubZone.home?.y) ? tileKey(here.x, here.y) : undefined;
    out.push(...(spot ? spotPanel(env, spot, accent, waiting) : lot ? lotPanel(env, lot, accent) : regionPanel(env, hubZone, accent, waiting)));
  } else out.push(...placePanel(env, accent, waiting));
  return out;
}

function expeditionNote(env: MapEnv, accent?: number): RTopLevel[] {
  return [{ type: 'container', accent, children: [text(`${breadcrumb(env.ctx)}\n🧭 **Tu es en expédition.** Reprends-la ou rentre depuis le menu Expéditions.`)] }];
}

/** Au village : les bâtiments, les sorties, les lots à bâtir. */
function villagePanel(env: MapEnv, z: ZoneDef, accent: number | undefined, waiting: boolean): RTopLevel[] {
  const { ctx } = env;
  const m = ctx.world.map!;
  const pm = readMap(ctx);
  const here = position(ctx, pm);
  // Le joueur s'est arrêté sur un lot du village : le chantier.
  const atHome = here.x === (z.home?.x ?? m.origin.x) && here.y === (z.home?.y ?? m.origin.y);
  const info = tileInfo(ctx, here.x, here.y);
  if (!atHome && zoneAt(m, here.x, here.y)?.id === z.id && !info.building) return lotPanel(env, info.key, accent);
  const out: RTopLevel[] = [{ type: 'container', accent, children: [text(`${breadcrumb(ctx)}\n-# Choisis où aller : tu y es tout de suite.`)] }];
  const exits = new Set((m.exits ?? []).map((e) => e.building));
  const inVillage = buildingsIn(ctx, z.id).filter((x) => x.id !== z.building && !exits.has(x.id));
  out.push(...selectRow(env.id('go'), '🏘️ Aller dans un bâtiment du village…', inVillage.map((x) => buildingOption(x))));
  const exitOpts = (m.exits ?? [])
    .map((e) => ({ e, b: ctx.world.buildings.find((x) => x.id === e.building), to: zoneById(ctx, e.to) }))
    .filter((x) => x.b && !isUnbuilt(ctx.world, ctx.state, x.b.id))
    .map((x) => buildingOption(x.b!, `${levelName(ctx, x.b!, 'Simple chemin')} · vers ${x.to?.name ?? '…'}`));
  out.push(...selectRow(env.id('go'), '🚪 Sorties du village…', exitOpts));
  const lots = villageLots(ctx, z);
  out.push(...selectRow(env.id('tile'), '🏗️ Lots à bâtir…', lots.map((l) => ({ label: l.label.slice(0, 100), value: l.key, emoji: l.site ? '🏗️' : '📐', description: l.description.slice(0, 100) }))));
  if (waiting) for (const r of out) if (r.type === 'row') for (const i of r.items) if (i.type === 'select') i.placeholder = `⏳ ${i.placeholder}`;
  return out;
}

/** Lots du village : cases nommées sans bâtiment (avec ou sans chantier ouvert) où un plan peut s'élever. */
function villageLots(ctx: Ctx, z: ZoneDef): { key: string; label: string; description: string; site: boolean }[] {
  const m = ctx.world.map!;
  const out: { key: string; label: string; description: string; site: boolean }[] = [];
  for (const t of m.tiles ?? []) {
    if (zoneAt(m, t.x, t.y)?.id !== z.id || t.building) continue;
    const info = tileInfo(ctx, t.x, t.y);
    if (info.building) continue;
    if (info.site) {
      const name = ctx.world.buildings.find((b) => b.id === info.site!.plan)?.name ?? info.site.plan;
      out.push({ key: info.key, label: t.name ?? info.terrain.name, description: `chantier en cours : ${name}`, site: true });
      continue;
    }
    // Sans le plan en main, le bâtiment n'apparaît pas (PlanDef.item).
    const plans = (m.plans ?? []).filter((p) => canPlanHere(ctx, p, info) && (!p.zones?.length || p.zones.includes(z.id)) && planInHand(ctx, p));
    if (!plans.length) continue;
    const open = plans.filter((p) => evaluate(ctx, p.when).ok);
    const names = plans.map((p) => ctx.world.buildings.find((b) => b.id === p.building)?.name ?? p.building).join(', ');
    out.push({ key: info.key, label: t.name ?? info.terrain.name, description: open.length ? `libre · ${names}` : `🔒 ${names} : ${evaluate(ctx, plans[0]!.when).reason}`, site: false });
  }
  return out;
}

/** Un lot (village ou région) : son chantier, ou en ouvrir un ; revenir. */
function lotPanel(env: MapEnv, key: string, accent?: number, noBack = false): RTopLevel[] {
  const { ctx } = env;
  const m = ctx.world.map!;
  const t = parseKey(key);
  const info = tileInfo(ctx, t.x, t.y);
  const lines = [breadcrumb(ctx)];
  if (info.description) lines.push(`*${info.description}*`);
  const plan = info.site ? m.plans?.find((p) => p.building === info.site!.plan) : undefined;
  if (info.site && plan) {
    const name = ctx.world.buildings.find((b) => b.id === plan.building)?.name ?? plan.building;
    lines.push('', `🏗️ **Chantier : ${name}**`, ...Object.entries(plan.costs).map(([item, need]) => `${(info.site!.progress[item] ?? 0) >= need ? '✅' : '▫️'} ${itemName(ctx.world, item)} : ${Math.min(info.site!.progress[item] ?? 0, need)}/${need}`));
  } else {
    const plans = (m.plans ?? []).filter((p) => canPlanHere(ctx, p, info) && planInHand(ctx, p));
    const open = plans.filter((p) => evaluate(ctx, p.when).ok);
    if (open.length) lines.push('📐 Un emplacement libre. Ouvre un chantier : tout le monde pourra y livrer.');
    else if (!plans.length) lines.push('📐 Un emplacement libre. Il te faut le plan d’un bâtiment pour y ouvrir un chantier.');
    for (const p of plans.filter((x) => !open.includes(x))) lines.push(`🔒 **${ctx.world.buildings.find((b) => b.id === p.building)?.name ?? p.building}** : ${evaluate(ctx, p.when).reason}.`);
  }
  const box: RContainer = { type: 'container', accent, children: [text(lines.join('\n'))] };
  return [box, ...buildRows(env, info, plan), ...(noBack ? [] : [{ type: 'row' as const, items: [button(env.id('hub'), 'Revenir', 'secondary', '↩️')] }])];
}

/** Dans une sortie : son état (niveau de la porte), prendre la route, revenir au village. */
function exitPanel(env: MapEnv, e: ExitDef, accent: number | undefined, waiting: boolean): RTopLevel[] {
  const { ctx } = env;
  const m = ctx.world.map!;
  const b = ctx.building;
  const to = zoneById(ctx, e.to);
  const village = zoneById(ctx, m.village);
  const lines = [breadcrumb(ctx), `🚪 **${levelName(ctx, b, 'Simple sortie du village')}**`];
  if (to) lines.push(`La route mène vers ${to.emoji ?? '🗺️'} **${to.name}**.${to.description ? `\n*${to.description}*` : ''}`);
  const items: RButton[] = [button(env.id('out', e.id), e.label ?? `Partir vers ${to?.name ?? 'la région'}`, 'primary', to?.emoji ?? '🧭', waiting)];
  const hub = hubOf(ctx, village);
  if (hub) items.push(button(env.id('go', hub.id), hub.name, 'secondary', '↩️', waiting));
  return [{ type: 'container', accent, children: [text(lines.join('\n'))] }, { type: 'row', items }];
}

/** Dans le salon d'une région : ses points de collecte et ses bâtiments ; revenir au village. */
function regionPanel(env: MapEnv, z: ZoneDef, accent: number | undefined, waiting: boolean): RTopLevel[] {
  const { ctx } = env;
  const lines = [breadcrumb(ctx)];
  if (z.description) lines.push(`*${z.description}*`);
  const spots = spotsIn(ctx.world, ctx.state, z.id);
  const atSpot = new Map<string, BuildingDef>();
  const buildings = buildingsIn(ctx, z.id).filter((b) => b.id !== z.building);
  for (const b of buildings) {
    const t = buildingTile(ctx.world, ctx.state, b.id)!;
    atSpot.set(tileKey(t.x, t.y), b);
  }
  if (!spots.length && !buildings.length) lines.push('-# Rien de connu ici pour l’instant : pars en expédition pour découvrir la région.');
  const out: RTopLevel[] = [{ type: 'container', accent, children: [text(lines.join('\n'))] }];
  const opts: RSelectOption[] = [
    ...spots.map((s) => {
      const b = atSpot.get(s.key);
      const site = ctx.state.map?.sites?.[s.key];
      const extra = b ? `${b.emoji ?? '🏠'} ${b.name}` : site ? '🏗️ chantier en cours' : s.def.plans?.length ? '📐 on peut y bâtir' : s.def.gather ? '🧺 récolte' : '';
      return { label: s.name.slice(0, 100), value: `t:${s.key}`, emoji: s.emoji, ...(extra || s.def.rarity ? { description: [s.def.rarity, extra].filter(Boolean).join(' · ').slice(0, 100) } : {}) };
    }),
    ...buildings.filter((b) => !spots.some((s) => atSpot.get(s.key)?.id === b.id)).map((b) => ({ ...buildingOption(b), value: `b:${b.id}` })),
  ];
  out.push(...selectRow(env.id('place'), '📍 Aller vers un lieu de la région…', opts));
  const back = exitTo(ctx, z.id);
  const backB = back ? ctx.world.buildings.find((x) => x.id === back.building) : undefined;
  if (backB) out.push({ type: 'row', items: [button(env.id('go', backB.id), `Retour au village (${backB.name})`, 'secondary', '🏘️', waiting)] });
  return out;
}

/** Sur un point de collecte : récolter, explorer ses secrets, entrer dans son bâtiment ou en bâtir un ; revenir. */
function spotPanel(env: MapEnv, s: ResolvedSpot, accent: number | undefined, waiting: boolean, noBack = false): RTopLevel[] {
  const { ctx } = env;
  const m = ctx.world.map!;
  const pm = readMap(ctx);
  const info = tileInfo(ctx, s.x, s.y);
  const lines = [breadcrumb(ctx)];
  if (s.def.description) lines.push(`*${s.def.description}*`);
  const facts: string[] = [];
  if (s.def.rarity) facts.push(`✨ ${s.def.rarity}`);
  if (s.yield !== 1) facts.push(`📦 rendement ${s.yield > 1 ? '+' : '−'}${Math.round(Math.abs(s.yield - 1) * 100)} %`);
  const produce = Object.values(s.def.produce ?? {});
  if (produce.length) facts.push(`🌿 donne : ${produce.map((i) => itemName(ctx.world, i)).join(', ')}`);
  if (s.found) facts.push(`🔎 découvert par ${Object.values(ctx.state.sessions).find((x) => x.player === s.found!.by && x.name)?.name ?? 'un habitant'}`);
  if (facts.length) lines.push(`-# ${facts.join(' · ')}`);
  const box: RContainer = { type: 'container', accent, children: [text(lines.join('\n'))] };
  const b = info.building && !isUnbuilt(ctx.world, ctx.state, info.building) ? ctx.world.buildings.find((x) => x.id === info.building) : undefined;
  if (b) box.children.push({ type: 'section', texts: [text(`${b.emoji ?? '🏠'} **${b.name}** s’élève ici.`)], accessory: button(env.id('go', b.id), 'Entrer', 'success', b.emoji ?? '🚪', waiting) });
  const plan = info.site ? m.plans?.find((p) => p.building === info.site!.plan) : undefined;
  if (info.site && plan) {
    const name = ctx.world.buildings.find((x) => x.id === plan.building)?.name ?? plan.building;
    box.children.push(text([`🏗️ **Chantier : ${name}**`, ...Object.entries(plan.costs).map(([item, need]) => `${(info.site!.progress[item] ?? 0) >= need ? '✅' : '▫️'} ${itemName(ctx.world, item)} : ${Math.min(info.site!.progress[item] ?? 0, need)}/${need}`)].join('\n')));
  }
  for (const sec of (s.def.secrets ?? []).slice(0, 3)) {
    const done = sec.once && pm.once?.includes(`${s.key}|secret:${sec.id}`);
    box.children.push({ type: 'section', texts: [text(`${sec.emoji ?? '🔦'} **${sec.name}**${sec.description ? ` — ${sec.description}` : ''}`)], accessory: button(env.id('secret', sec.id), done ? 'Déjà exploré' : `Explorer (${fmt(sec.durationSec)})`, 'secondary', sec.emoji ?? '🔦', waiting || !!done) });
  }
  const out: RTopLevel[] = [box];
  const actions: RButton[] = [];
  const g = s.def.gather;
  if (g) {
    const until = pm.cooldowns?.[`spot:${s.key}`] ?? 0;
    if (until > ctx.now) env.wake(until);
    actions.push(button(env.id('gather'), until > ctx.now ? `Récolté · encore ${fmt((until - ctx.now) / 1000)}` : `${g.label ?? 'Récolter'}${g.durationSec > 0 ? ` (${fmt(g.durationSec)})` : ''}`, 'primary', g.emoji ?? '🧺', waiting || until > ctx.now));
  }
  if (!noBack) actions.push(button(env.id('hub'), 'Retour à la région', 'secondary', '↩️', waiting));
  if (actions.length) out.push({ type: 'row', items: actions });
  out.push(...buildRows(env, info, plan));
  return out;
}

/** Ailleurs (un bâtiment, une instance) : où l'on est, et comment revenir. */
function placePanel(env: MapEnv, accent: number | undefined, waiting: boolean): RTopLevel[] {
  const { ctx } = env;
  const m = ctx.world.map!;
  const z = zoneOfBuilding(ctx, ctx.building.id);
  const hub = hubOf(ctx, z);
  const items: RButton[] = [];
  if (hub && hub.id !== ctx.building.id) items.push(button(env.id('go', hub.id), z?.id === m.village ? hub.name : `Retour : ${hub.name}`, 'secondary', '↩️', waiting));
  const out: RTopLevel[] = [{ type: 'container', accent, children: [text(breadcrumb(ctx))] }];
  if (items.length) out.push({ type: 'row', items });
  return out;
}

export function handleNav(env: MapEnv, verb: string, arg: string, values: string[]): { notice?: string } {
  const { ctx } = env;
  const m = ctx.world.map;
  if (!m) throw new RuleError('Aucune carte.');
  const v = values[0] ?? '';
  if (salonsMode(ctx.world)) return handleSalons(env, verb, arg, v);
  switch (verb) {
    case 'go':
      return { notice: goBuilding(ctx, arg || v) };
    case 'out':
      return { notice: takeExit(ctx, arg) };
    case 'tile':
      return { notice: goTile(ctx, arg || v) };
    case 'place':
      return { notice: v.startsWith('b:') ? goBuilding(ctx, v.slice(2)) : goTile(ctx, v.replace(/^t:/, '')) };
    case 'hub': {
      // Au village, revenir d'un lot : sur la Place.
      return { notice: goHub(ctx) };
    }
    case 'gather':
      return { notice: startGather(ctx, env.random) };
    case 'secret':
      return { notice: startSecret(ctx, arg, env.random) };
    case 'site':
      return { notice: openSite(ctx, parseKey(arg), v) };
    case 'deliver': {
      const [from, item] = v.includes(':') ? v.split(':') : ['sac', v];
      return { notice: deliverSite(ctx, parseKey(arg), item ?? '', from === 'reserve') };
    }
  }
  return {};
}

// ---------------------------------------------------------------------------
// Déplacements par salon vocal (map.navigation « salons »)
// ---------------------------------------------------------------------------

/** Le lieu où s'affiche le widget, et ce que l'on peut y faire ; les salons voisins, les voyages. */
function renderSalons(env: MapEnv, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const m = ctx.world.map!;
  const pm = readMap(ctx);
  const b = ctx.building;
  const out: RTopLevel[] = [];
  const { rows, waiting } = busyBanner(env, pm, accent);
  out.push(...rows);
  const t = buildingTile(ctx.world, ctx.state, b.id);
  const z = t ? zoneAt(m, t.x, t.y) : undefined;
  const near = visibleFrom(ctx.world, ctx.state, b.id).filter((id) => id !== b.id);
  const names = near.map((id) => ctx.world.buildings.find((x) => x.id === id)!).filter(Boolean);
  const lines = [`📍 ${z ? `${z.emoji ?? '🗺️'} ${z.name} › ` : ''}${b.emoji ?? '🏠'} ${b.name}`];
  if (names.length) lines.push(`-# 🔊 D’ici, tu vois les salons : ${names.map((x) => `${x.emoji ?? '🏠'} ${x.name}`).join(' · ')}. Rejoins un salon vocal pour y aller.`);
  const box: RContainer = { type: 'container', accent, children: [text(lines.join('\n').slice(0, 3500))] };
  out.push(box);
  // Voyages vers un lieu caché (« Voyager vers les montagnes »).
  const trips = (b.travel ?? []).filter((x) => ctx.world.buildings.some((y) => y.id === x.to));
  if (trips.length) out.push({ type: 'row', items: trips.slice(0, 5).map((x) => button(env.id('travel', x.to), x.label, 'success', x.emoji ?? '🧭', waiting)) });
  // Ce qu'il y a sur la case du lieu : point de collecte, lot à bâtir.
  if (t) {
    const k = tileKey(t.x, t.y);
    const spot = spotAt(ctx.world, ctx.state, k);
    const info = tileInfo(ctx, t.x, t.y);
    const plan = info.site ? m.plans?.find((p) => p.building === info.site!.plan) : undefined;
    if (spot) out.push(...spotPanel(env, spot, accent, waiting, true));
    else if (b.natural || b.id === originBuilding(ctx.world)) {
      // Au village (la Place) : les lots ; ailleurs, la case du lieu naturel.
      const lots = b.id === originBuilding(ctx.world) && m.village ? villageLots(ctx, zoneById(ctx, m.village)!) : [];
      const ui = env.ui('nav-lot', () => ({ lot: '' }));
      if (lots.length) out.push(...selectRow(env.id('lot'), '🏗️ Lots à bâtir…', lots.map((l) => ({ label: l.label.slice(0, 100), value: l.key, emoji: l.site ? '🏗️' : '📐', description: l.description.slice(0, 100), ...(ui.lot === l.key ? { default: true } : {}) }))));
      if (ui.lot && lots.some((l) => l.key === ui.lot)) out.push(...lotPanel(env, ui.lot, accent, true));
      else if (b.natural && !info.building) out.push(...buildRows(env, info, plan));
    }
  }
  // Y aller tout de suite (le bot déplace en vocal) : pratique sur téléphone.
  if (names.length) out.push(...selectRow(env.id('go'), '🚶 Rejoindre un salon voisin…', names.map((x) => ({ label: x.name.slice(0, 100), value: x.id, emoji: x.emoji }))));
  return out;
}

function handleSalons(env: MapEnv, verb: string, arg: string, v: string): { notice?: string } {
  const { ctx } = env;
  const m = ctx.world.map!;
  switch (verb) {
    case 'go': {
      const id = arg || v;
      const b = ctx.world.buildings.find((x) => x.id === id);
      if (!b || !visibleFrom(ctx.world, ctx.state, ctx.building.id).includes(id)) throw new RuleError('Ce lieu n’est pas visible d’ici.');
      ctx.events.push({ type: 'player.goto', player: ctx.playerId, building: id });
      return { notice: `${b.emoji ?? '🚶'} En route vers **${b.name}** : le bot t’emmène dans son salon vocal (ou rejoins-le toi-même).` };
    }
    case 'travel':
      return { notice: travelTo(ctx, arg) };
    case 'lot': {
      const ui = env.ui('nav-lot', () => ({ lot: '' }));
      ui.lot = v;
      return {};
    }
    case 'gather':
      hereTile(ctx);
      return { notice: startGather(ctx, env.random) };
    case 'secret':
      hereTile(ctx);
      return { notice: startSecret(ctx, arg, env.random) };
    case 'site': {
      // Ouvrir un chantier sur un lot ou la case du lieu : on la connaît d'office (on la voit depuis le salon).
      const pm = playerMap(ctx);
      if (!pm.seen.includes(arg)) pm.seen.push(arg);
      return { notice: openSite(ctx, parseKey(arg), v) };
    }
    case 'deliver': {
      const [from, item] = v.includes(':') ? v.split(':') : ['sac', v];
      return { notice: deliverSite(ctx, parseKey(arg), item ?? '', from === 'reserve') };
    }
  }
  void m;
  return {};
}

/** Par salon vocal : on agit sur la case du lieu dont on utilise l'interface (on y est, en vocal). */
function hereTile(ctx: Ctx) {
  const t = buildingTile(ctx.world, ctx.state, ctx.building.id);
  if (!t) return;
  const pm = playerMap(ctx);
  const k = tileKey(t.x, t.y);
  if (!pm.expedition) pm.pos = k;
  if (!pm.seen.includes(k)) pm.seen.push(k);
}
