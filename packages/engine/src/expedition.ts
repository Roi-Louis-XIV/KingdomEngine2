/**
 * Expéditions (refonte du monde, décembre 2026) : l'exploration à la première personne, réservée aux sorties hors
 * des sentiers battus. On prépare son équipement, on choisit sa région de départ, on part ; on marche pas à pas
 * vers l'inconnu (et au-delà de la carte, dans les terres sauvages qui se génèrent), on fouille, on découvre des
 * passages, des secrets et de nouveaux points de collecte ; puis on rentre au point de départ.
 *
 * Le widget `expedition` réutilise l'écran de marche de la carte (widget `map`) pendant l'expédition.
 */
import type { Id, ZoneDef } from './model.ts';
import type { RButton, RSelectOption, RTopLevel } from './components.ts';
import { type Ctx, RuleError, bagCapacity, bagLoad, itemName } from './rules.ts';
import { type MapEnv, fmt, handleMap, moveTo, notBusy, parseKey, playerMap, position, readMap, renderMap, startBusy, tileKey, zoneAt } from './map.ts';
import { isWild } from './wild.ts';
import { breadcrumb } from './nav.ts';

const text = (content: string) => ({ type: 'text' as const, content });
const button = (customId: string, label: string, style: RButton['style'] = 'secondary', emoji?: string, disabled?: boolean): RButton => ({ type: 'button', customId, label: label.slice(0, 80), style, emoji, ...(disabled ? { disabled } : {}) });

/** Régions d'où l'on peut partir : toutes sauf le village. */
function departures(ctx: Ctx): ZoneDef[] {
  const m = ctx.world.map!;
  return (m.zones ?? []).filter((z) => z.id !== m.village);
}

/** Point de départ d'une région : son point d'arrivée. */
const startOf = (z: ZoneDef) => z.home ?? { x: z.areas[0]!.x, y: z.areas[0]!.y };

/** Partir en expédition depuis une région (on y est conduit si l'on est au village ou ailleurs). */
export function departExpedition(ctx: Ctx, zoneId: Id): string {
  const m = ctx.world.map!;
  const pm = playerMap(ctx);
  if (pm.expedition) throw new RuleError('Tu es déjà en expédition : reprends-la.');
  if (pm.trip) throw new RuleError('Tu es déjà en route : attends d’arriver.');
  notBusy(ctx, pm);
  const z = departures(ctx).find((x) => x.id === zoneId);
  if (!z) throw new RuleError('On ne part pas en expédition d’ici.');
  const here = position(ctx, pm);
  const s = startOf(z);
  const k = tileKey(s.x, s.y);
  if (zoneAt(m, here.x, here.y)?.id !== z.id || pm.pos === undefined) {
    if (!pm.seen.includes(k)) pm.seen.push(k);
    moveTo(ctx, pm, k);
  }
  pm.facing ??= 'n';
  pm.expedition = { zone: z.id, from: pm.pos ?? k, since: ctx.now };
  delete pm.arrival;
  return `🧭 **Tu pars en expédition** depuis ${z.emoji ?? '🗺️'} ${z.name}. Avance vers l’inconnu ; « Rentrer » te ramène au point de départ.`;
}

/** Rentrer : le chemin du retour prend du temps (selon la distance, au plus 10 minutes), puis l'expédition finit. */
export function returnExpedition(ctx: Ctx, random: () => number): string {
  const m = ctx.world.map!;
  const pm = playerMap(ctx);
  const e = pm.expedition;
  if (!e) throw new RuleError('Tu n’es pas en expédition.');
  notBusy(ctx, pm);
  const here = position(ctx, pm);
  const to = parseKey(e.from);
  const d = Math.abs(here.x - to.x) + Math.abs(here.y - to.y);
  const sec = m.stepSec ? Math.min(600, d * (m.travelSecPerTile ?? 20)) : 0;
  delete pm.stride;
  return startBusy(ctx, pm, sec, `🏕️ Tu rentres au point de départ…`, { type: 'return', to: e.from }, random) || '';
}

function equipmentLines(ctx: Ctx): string[] {
  const p = ctx.player;
  const w = ctx.world;
  const cap = bagCapacity(w, p);
  const lines = [`🎒 Sac : **${bagLoad(w, p)}${cap === Infinity ? '' : `/${cap}`}**`];
  const carry = w.items.filter((i) => i.bagBonus && (p.items[i.id] ?? 0) > 0).map((i) => `${itemName(w, i.id)} (+${i.bagBonus})`);
  if (carry.length) lines.push(`🛒 Transport : ${carry.join(', ')}`);
  const tools = w.items.filter((i) => i.tool && (p.items[i.id] ?? 0) > 0).map((i) => `${itemName(w, i.id)} ${p.tools[i.id] ?? i.tool!.maxDurability}/${i.tool!.maxDurability}`);
  if (tools.length) lines.push(`🛠️ Outils : ${tools.join(', ')}`);
  const food = w.items.filter((i) => i.consumable && (p.items[i.id] ?? 0) > 0).map((i) => `${itemName(w, i.id)} ×${p.items[i.id]}`);
  lines.push(food.length ? `🍞 Provisions : ${food.slice(0, 6).join(', ')}` : '🍞 Aucune provision : emporte de quoi reprendre des forces.');
  return lines;
}

/** Découvertes du joueur : points de collecte trouvés, passages, terres inconnues parcourues. */
function discoveries(ctx: Ctx): string[] {
  const m = ctx.world.map!;
  const pm = readMap(ctx);
  const spots = Object.entries(ctx.state.map?.spots ?? {}).filter(([, s]) => s.by === ctx.playerId);
  const passages = (pm.passages ?? []).map((id) => m.passages?.find((p) => p.id === id)).filter((p) => !!p);
  const wild = pm.seen.filter((k) => {
    const t = parseKey(k);
    return isWild(m, t.x, t.y);
  }).length;
  const lines = ['### 📜 Mes découvertes'];
  if (spots.length) lines.push('**Points de collecte**', ...spots.slice(0, 15).map(([k, s]) => `• ${m.spots?.find((x) => x.id === s.id)?.emoji ?? m.wild?.spots?.find((x) => x.id === s.id)?.emoji ?? '📍'} ${s.name}${s.yield && s.yield !== 1 ? ` · rendement ${s.yield > 1 ? '+' : '−'}${Math.round(Math.abs(s.yield - 1) * 100)} %` : ''}${zoneAt(m, parseKey(k).x, parseKey(k).y) ? ` · ${zoneAt(m, parseKey(k).x, parseKey(k).y)!.name}` : ''}`));
  if (passages.length) lines.push('**Passages**', ...passages.map((p) => `• ${p!.emoji ?? '🚪'} ${p!.name}`));
  lines.push(`🗺️ Lieux explorés : **${pm.seen.length}**${m.wild ? ` · dont ${wild} en terres inconnues` : ''}`);
  if (!spots.length && !passages.length) lines.push('-# Rien encore à ton nom : fouille les lieux inconnus, ils cachent parfois des trésors.');
  return lines;
}

export function renderExpedition(env: MapEnv, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const m = ctx.world.map;
  if (!m) return [text('🧭 Aucune carte n’est définie pour ce monde.')];
  const pm = readMap(ctx);
  // En expédition : l'écran de marche, et de quoi rentrer.
  if (pm.expedition) {
    const walk = renderMap(env, accent);
    const busy = !!pm.busy && pm.busy.until > ctx.now;
    const since = fmt((ctx.now - pm.expedition.since) / 1000);
    walk.push({ type: 'row', items: [button(env.id('return'), `Rentrer au point de départ`, 'danger', '🏕️', busy), button(env.id('found'), 'Mes découvertes', 'secondary', '📜')] });
    const ui = env.ui('exp', () => ({ found: false }));
    if (ui.found) walk.unshift({ type: 'container', accent, children: [text(discoveries(ctx).join('\n').slice(0, 3000))] });
    walk.unshift({ type: 'container', accent, children: [text(`🧭 **Expédition en cours** · depuis ${since}`)] });
    return walk;
  }
  const ui = env.ui('exp', () => ({ found: false }));
  const here = position(ctx, pm);
  const zHere = zoneAt(m, here.x, here.y);
  const lines = ['### 🧭 Expéditions', breadcrumb(ctx), '', ...equipmentLines(ctx)];
  const out: RTopLevel[] = [];
  if (pm.arrival && ctx.now - pm.arrival.at < 120_000) out.push({ type: 'container', accent, children: [text(pm.arrival.text.slice(0, 1200))] });
  out.push({ type: 'container', accent, children: [text(lines.join('\n'))] });
  if (ui.found) out.push({ type: 'container', accent, children: [text(discoveries(ctx).join('\n').slice(0, 3000))] });
  const deps = departures(ctx);
  const here_ = deps.find((z) => z.id === zHere?.id);
  const opts: RSelectOption[] = deps.map((z) => ({ label: `Partir de ${z.name}`.slice(0, 100), value: z.id, emoji: z.emoji, ...(z.id === here_?.id ? { description: 'tu y es' } : {}) }));
  if (here_) out.push({ type: 'row', items: [button(env.id('depart', here_.id), `Partir en exploration depuis ${here_.name}`, 'primary', '🧭'), button(env.id('found'), ui.found ? 'Cacher mes découvertes' : 'Mes découvertes', 'secondary', '📜')] });
  else out.push({ type: 'row', items: [button(env.id('found'), ui.found ? 'Cacher mes découvertes' : 'Mes découvertes', 'secondary', '📜')] });
  if (opts.length) out.push({ type: 'row', items: [{ type: 'select', customId: env.id('depart'), placeholder: '🗺️ Choisir sa région de départ…', options: opts.slice(0, 25) }] });
  return out;
}

export function handleExpedition(env: MapEnv, verb: string, arg: string, values: string[]): ReturnType<typeof handleMap> {
  const { ctx } = env;
  switch (verb) {
    case 'depart':
      return { notice: departExpedition(ctx, arg || values[0] || '') };
    case 'return':
      return { notice: returnExpedition(ctx, env.random) };
    case 'found': {
      const ui = env.ui('exp', () => ({ found: false }));
      ui.found = !ui.found;
      return {};
    }
  }
  // Le reste (avancer, tourner, fouiller, lisières, passages, chantiers…) : l'écran de marche.
  if (!readMap(ctx).expedition) throw new RuleError('Pars d’abord en expédition.');
  return handleMap(env, verb, arg, values);
}
