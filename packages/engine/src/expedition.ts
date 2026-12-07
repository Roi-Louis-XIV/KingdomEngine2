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
import type { RContainer } from './components.ts';
import { questTag as qtag } from './quests.ts';
import { ensureStock, stockLine, takeHalf } from './stocks.ts';
import { isWild } from './wild.ts';
import { breadcrumb } from './nav.ts';
import { nameOf } from './kit.ts';
import { salonsMode } from './places.ts';
import { questLevel } from './quests.ts';
import type { ExplorationDef } from './model.ts';
import { applyAction, describeChanges, evaluate, pickText } from './rules.ts';
import { isBlocked, inside, tileKey as tk } from './map.ts';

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
  if (salonsMode(ctx.world) && !pm.expedition) return renderExplorations(env, accent);
  // En expédition : l'écran de marche, et de quoi rentrer.
  if (pm.expedition) {
    const walk = renderMap(env, accent);
    const busy = !!pm.busy && pm.busy.until > ctx.now;
    const since = fmt((ctx.now - pm.expedition.since) / 1000);
    walk.push({ type: 'row', items: [button(env.id('return'), `Rentrer au point de départ`, 'danger', '🏕️', busy), button(env.id('found'), 'Mes découvertes', 'secondary', '📜')] });
    const ui = env.ui('exp', () => ({ found: false }));
    if (ui.found) walk.unshift({ type: 'container', accent, children: [text(discoveries(ctx).join('\n').slice(0, 3000))] });
    const hint = destinationHint(ctx);
    walk.unshift({ type: 'container', accent, children: [text(`🧭 **Expédition en cours** · depuis ${since}${hint ? `\n${hint}` : ''}`)] });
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
    case 'explore':
      return { notice: startExploration(ctx, arg) };
    case 'depart':
      if (salonsMode(ctx.world)) throw new RuleError('Les expéditions partent des salons d’expédition, au-delà des portes du village.');
      return { notice: departExpedition(ctx, arg || values[0] || '') };
    case 'return':
      return { notice: returnExpedition(ctx, env.random) };
    case 'pick': {
      const ui = env.ui('exp', () => ({ found: false, pick: '' }));
      ui.pick = values[0] ?? arg;
      return {};
    }
    case 'found': {
      const ui = env.ui('exp', () => ({ found: false, pick: '' }));
      ui.found = !ui.found;
      return {};
    }
  }
  // Le reste (avancer, tourner, fouiller, lisières, passages, chantiers…) : l'écran de marche.
  if (!readMap(ctx).expedition) throw new RuleError('Pars d’abord en expédition.');
  return handleMap(env, verb, arg, values);
}

// ---------------------------------------------------------------------------
// Explorations (déplacements par salon vocal) : dans le salon d'expédition, chacune avec ses conditions
// ---------------------------------------------------------------------------

/** Rang du niveau du joueur (1 = le premier niveau des quêtes). */
function levelRank(ctx: Ctx): { rank: number; name: (r: number) => string } {
  const levels = [...(ctx.world.quests?.levels ?? [])].sort((a, b) => a.minXp - b.minXp);
  const cur = questLevel(ctx);
  const rank = cur ? levels.indexOf(cur) + 1 : 1;
  return { rank, name: (r) => levels[r - 1] ? `${levels[r - 1]!.emoji ?? ''} ${levels[r - 1]!.name}`.trim() : `niveau ${r}` };
}

/** Ce qu'il faut pour partir, ligne à ligne (✅ / ❌), et si tout y est. */
export function explorationChecks(ctx: Ctx, x: ExplorationDef): { lines: string[]; ok: boolean } {
  const p = ctx.player;
  const w = ctx.world;
  const lines: string[] = [];
  let ok = true;
  const line = (good: boolean, label: string) => {
    if (!good) ok = false;
    lines.push(`${good ? '✅' : '❌'} ${label}`);
  };
  if (x.minLevel && x.minLevel > 1) {
    const { rank, name } = levelRank(ctx);
    line(rank >= x.minLevel, `Niveau : ${name(x.minLevel)} au moins (toi : ${name(rank)})`);
  }
  for (const slot of x.equipment ?? []) {
    const have = w.items.filter((i) => i.equipment?.slot === slot && (p.items[i.id] ?? 0) > 0);
    line(have.length > 0, `${SLOT_LABEL[slot] ?? `Équipement (${slot})`}${have.length ? ` : ${itemName(w, have[0]!.id)}` : ''}`);
  }
  if (x.provisions && x.provisions.qty > 0) {
    const have = x.provisions.items.reduce((n, i) => n + (p.items[i] ?? 0), 0);
    line(have >= x.provisions.qty, `Vivres : ${x.provisions.qty} à emporter (tu en as ${have} : ${x.provisions.items.filter((i) => (p.items[i] ?? 0) > 0).map((i) => itemName(w, i)).join(', ') || 'aucun'})`);
  }
  for (const [i, n] of Object.entries(x.items ?? {})) line((p.items[i] ?? 0) >= n, `${n} × ${itemName(w, i)} (gardé${n > 1 ? 's' : ''})`);
  if (x.when) {
    const v = evaluate(ctx, x.when);
    line(v.ok, x.whenText ?? v.reason);
  }
  return { lines, ok };
}
const SLOT_LABEL: Record<string, string> = { arme: '⚔️ Une arme', tir: '🏹 Une arme de tir', armure: '🛡️ Une armure', bouclier: '🛡️ Un bouclier', tete: '⛑️ Un casque', dos: '🧥 Une cape', pieds: '🥾 Des bottes', mains: '🧤 Des gants' };

function renderExplorations(env: MapEnv, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const m = ctx.world.map!;
  const list = (m.expeditions ?? []).filter((x) => x.from === ctx.building.id);
  const out: RTopLevel[] = [];
  const pm = readMap(ctx);
  if (pm.arrival && ctx.now - pm.arrival.at < 120_000) out.push({ type: 'container', accent, children: [text(pm.arrival.text.slice(0, 1200))] });
  if (!list.length) {
    out.push({ type: 'container', accent, children: [text('### 🧭 Expéditions\nLes expéditions partent des salons d’expédition : depuis une porte du village, « Voyager vers… ».')] });
    return out;
  }
  const head: RContainer = { type: 'container', accent, children: [text(['### 🧭 Préparer une expédition', ...equipmentLines(ctx)].join('\n'))] };
  out.push(head);
  // Un menu pour choisir parmi toutes les expéditions du salon (jusqu'à 25), puis le détail de celle choisie.
  const ui = env.ui('exp', () => ({ found: false, pick: '' }));
  const shown = list.slice(0, 25);
  const state = (x: ExplorationDef) => {
    const done = !!x.destination && !!pm.once?.includes(`exp:${x.id}`);
    const ok = explorationChecks(ctx, x).ok;
    return { done, ok };
  };
  const chosen = shown.find((x) => x.id === ui.pick) ?? shown.find((x) => state(x).ok && !state(x).done) ?? shown[0]!;
  const c = explorationChecks(ctx, chosen);
  const done = state(chosen).done;
  const lvl = (x: ExplorationDef) => (x.minLevel && x.minLevel > 1 ? `niveau ${x.minLevel}` : 'débutant');
  out.push({
    type: 'row',
    items: [
      {
        type: 'select',
        customId: env.id('pick'),
        placeholder: `🗺️ ${list.length} expédition${list.length > 1 ? 's' : ''} : choisir…`,
        options: shown.map((x) => {
          const st = state(x);
          return { value: x.id, label: `${st.done ? '🏁' : st.ok ? '✅' : '🔒'} ${x.name}`.slice(0, 100), description: `${lvl(x)}${x.objective ? ` · ${x.objective}` : ''}`.slice(0, 100), emoji: x.emoji ?? '🧭', default: x.id === chosen.id };
        }),
      },
    ],
  });
  out.push({
    type: 'container',
    accent,
    children: [
      { type: 'section', texts: [text([`**${chosen.emoji ?? '🧭'} ${chosen.name}**${done ? ' · 🏁 déjà accomplie' : ''}${chosen.description ? `\n*${chosen.description}*` : ''}${chosen.objective ? `\n🎯 ${chosen.objective}` : ''}`, ...c.lines].join('\n').slice(0, 1800))], accessory: button(env.id('explore', chosen.id), c.ok ? 'Partir' : 'Pas encore', c.ok ? 'success' : 'secondary', chosen.emoji ?? '🧭', !c.ok) },
    ],
  });
  if (ui.found) out.push({ type: 'container', accent, children: [text(discoveries(ctx).join('\n').slice(0, 3000))] });
  out.push({ type: 'row', items: [button(env.id('found'), ui.found ? 'Cacher mes découvertes' : 'Mes découvertes', 'secondary', '📜')] });
  return out;
}

/** La case franchissable la plus proche (en spirale) : le départ prévu peut tomber sur un lac ou une montagne. */
function nearestOpen(ctx: Ctx, at: { x: number; y: number }): { x: number; y: number } {
  const m = ctx.world.map!;
  for (let r = 0; r <= 8; r++)
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = at.x + dx;
        const y = at.y + dy;
        if (inside(m, x, y) && !isBlocked(m, x, y)) return { x, y };
      }
  return at;
}

/** Partir : conditions vérifiées, vivres et coûts pris, la marche commence au départ de l'exploration. */
export function startExploration(ctx: Ctx, id: Id): string {
  const m = ctx.world.map!;
  const pm = playerMap(ctx);
  if (pm.expedition) throw new RuleError('Tu es déjà en expédition.');
  notBusy(ctx, pm);
  const x = (m.expeditions ?? []).find((e) => e.id === id && e.from === ctx.building.id);
  if (!x) throw new RuleError('Cette exploration ne part pas d’ici.');
  const c = explorationChecks(ctx, x);
  if (!c.ok) throw new RuleError(`Pas encore prêt·e :\n${c.lines.filter((l) => l.startsWith('❌')).join('\n')}`);
  // Vivres : pris dans l'ordre de la liste.
  let left = x.provisions?.qty ?? 0;
  for (const i of x.provisions?.items ?? []) {
    if (left <= 0) break;
    const n = Math.min(left, ctx.player.items[i] ?? 0);
    if (n > 0) applyAction(ctx, { type: 'item.take', item: i, qty: n });
    left -= n;
  }
  for (const a of x.costs ?? []) applyAction(ctx, a);
  const home = pm.pos ?? tk(m.origin.x, m.origin.y);
  const s = nearestOpen(ctx, x.start);
  const k = tk(s.x, s.y);
  if (!pm.seen.includes(k)) pm.seen.push(k);
  const z = zoneAt(m, s.x, s.y);
  const dest = x.destination ? nearestOpen(ctx, x.destination) : undefined;
  pm.expedition = { zone: z?.id ?? '', from: home, since: ctx.now, id: x.id, ...(dest ? { dest: tk(dest.x, dest.y) } : {}) };
  moveTo(ctx, pm, k);
  pm.facing ??= 'n';
  delete pm.stride;
  qtag(ctx, 'expedition:start');
  qtag(ctx, `expedition:${x.id}`);
  return `${x.emoji ?? '🧭'} **En route : ${x.name}.**${x.objective ? `\n🎯 ${x.objective}` : ''}\nTu marches à la première personne ; « Rentrer » te ramène ici.`;
}

/** « au nord-est, encore loin » : où est le but, vu d'ici (jamais de coordonnées). */
export function destinationHint(ctx: Ctx): string {
  const pm = readMap(ctx);
  const e = pm.expedition;
  const x = e?.id ? ctx.world.map?.expeditions?.find((d) => d.id === e.id) : undefined;
  if (!e?.dest || !x?.destination) return x?.objective ? `🎯 ${x.objective}` : '';
  if (e.done) return `🏁 ${x.destination.emoji ?? ''} ${x.destination.name} : atteint. Tu peux rentrer, ou explorer encore.`.replace('  ', ' ');
  const here = position(ctx, pm);
  const to = parseKey(e.dest);
  const dx = to.x - here.x;
  const dy = to.y - here.y;
  const d = Math.max(Math.abs(dx), Math.abs(dy));
  if (d === 0) return `🎯 ${x.destination.name} : tu y es !`;
  const ns = dy < 0 && Math.abs(dy) * 2 >= Math.abs(dx) ? 'nord' : dy > 0 && Math.abs(dy) * 2 >= Math.abs(dx) ? 'sud' : '';
  const ew = dx > 0 && Math.abs(dx) * 2 >= Math.abs(dy) ? 'est' : dx < 0 && Math.abs(dx) * 2 >= Math.abs(dy) ? 'ouest' : '';
  const dir = ns && ew ? `${ns}-${ew}` : ns || ew;
  const far = d <= 2 ? 'tout près' : d <= 5 ? 'pas très loin' : d <= 10 ? 'encore loin' : 'très loin';
  return `🎯 ${x.objective ?? x.destination.name} — **au ${dir}**, ${far}.`;
}

/**
 * Un pas d'expédition est fait : rencontres (sur une case nouvelle, chacune au plus une fois par expédition), puis
 * le but s'il est atteint (récit, gains, butin, une fois par joueur ; annoncé au Royaume).
 */
export function expeditionStep(ctx: Ctx, pm: import('./state.ts').PlayerMapState, fresh: boolean, random: () => number): string {
  const e = pm.expedition;
  const x = e?.id ? ctx.world.map?.expeditions?.find((d) => d.id === e.id) : undefined;
  if (!e || !x) return '';
  const lines: string[] = [];
  const before = ctx.changes.length;
  const prev = ctx.overflow;
  ctx.overflow = prev ?? 'drop';
  try {
    if (fresh)
      for (const r of x.encounters ?? []) {
        if (e.met?.includes(r.id) || random() * 100 >= r.chance) continue;
        (e.met ??= []).push(r.id);
        const ok = evaluate(ctx, r.when).ok;
        const out = ok || !r.otherwise ? { text: r.text, actions: r.actions } : r.otherwise;
        for (const a of out.actions) applyAction(ctx, a);
        lines.push(`${r.emoji ?? '❗'} **${r.name}** — ${pickText(ctx, out.text)}`);
        qtag(ctx, 'expedition:encounter');
        qtag(ctx, `expedition:encounter:${r.id}`);
        // Une rencontre à condition (une arme…) : réussie, ou subie (« otherwise »).
        if (r.when) qtag(ctx, ok ? `expedition:encounter:${r.id}:won` : `expedition:encounter:${r.id}:lost`);
        break;
      }
    const here = position(ctx, pm);
    if (e.dest && !e.done && tk(here.x, here.y) === e.dest && x.destination) {
      e.done = true;
      const dst = x.destination;
      const key = `exp:${x.id}`;
      // Réserve commune du lieu : chacun emporte la moitié de ce qui reste ; les pillards en prennent avec le temps.
      const stocked = ensureStock(ctx, key, dst.stock, random);
      const takeStock = () => {
        if (!stocked) return '';
        const got = takeHalf(ctx, key);
        const after = stockLine(ctx, key);
        return got ? `\n${after}` : `\n🕳️ *Il ne reste rien à prendre : d’autres sont passés avant toi.*${after.includes('🏴') ? `\n${after.split('\n').pop()}` : ''}`;
      };
      if (pm.once?.includes(key)) lines.push(`🏁 ${dst.emoji ?? ''} **${dst.name}** — tu reconnais l’endroit, tu y es déjà venu.${takeStock()}`.replace('  ', ' '));
      else {
        (pm.once ??= []).push(key);
        for (const a of dst.actions ?? []) applyAction(ctx, a);
        for (const l of dst.loot ?? []) {
          if (random() * 100 >= l.chance) continue;
          const qty = l.min + Math.floor(random() * (l.max - l.min + 1));
          if (qty > 0) applyAction(ctx, { type: 'item.give', item: l.item, qty });
        }
        const fromStock = takeStock();
        lines.push(`🏁 **Objectif atteint : ${dst.emoji ?? ''} ${dst.name} !**${dst.text ? `\n${pickText(ctx, dst.text)}` : ''}${fromStock}`.replace('  ', ' '));
        ctx.events.push({ type: 'announce', text: `🏁 ${nameOf(ctx)} a atteint **${dst.name}** (${x.name}).`, source: 'Expéditions' });
        qtag(ctx, `expedition:done:${x.id}`);
      }
    }
  } finally {
    ctx.overflow = prev;
  }
  const gains = describeChanges(ctx, ctx.changes.slice(before));
  if (gains && lines.length) lines.push(gains);
  return lines.join('\n');
}
