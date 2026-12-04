/**
 * La Couronne : le Roi (désigné dans le Studio, rôle Discord « 👑 Roi »), ses décrets (taux d'imposition, frappe,
 * prix des titres, réglables à chaud et annoncés à tous), ses domaines (bâtiments publics, sous tutelle, possédés)
 * et la salle du trône (widget crown.throne, réservé au Roi) où il gouverne depuis Discord.
 */
import type { Id, StallsModule, WorldDef } from './model.ts';
import type { WorldState } from './state.ts';
import type { Ctx, EngineEvent } from './rules.ts';
import type { RTopLevel } from './components.ts';
import type { ModalRequest } from './map.ts';
import { RuleError, applyAction } from './rules.ts';
import { type KitEnv, box, button, money, nameOf, readNumber, select } from './kit.ts';
import { crownOut, mintCoins, pressBroken, today } from './economy.ts';
import { isUnbuilt } from './map.ts';

export type DecreeKey = 'wealthPercent' | 'wealthAbove' | 'ownerTaxPercent' | 'upkeepPercent' | 'marketTaxPercent' | 'mintPerActive' | 'titlePricePercent';

interface DecreeDef {
  key: DecreeKey;
  label: string;
  unit: 'pct' | 'coins';
  min: number;
  max: number;
  /** Valeur du monde (avant tout décret). */
  base: (w: WorldDef) => number;
  /** Phrase de l'annonce. */
  say: (v: number, w: WorldDef, state: WorldState) => string;
}

const firstStalls = (w: WorldDef) => w.buildings.flatMap((b) => b.modules).find((m): m is StallsModule => m.type === 'stalls');
const unitOf = (w: WorldDef) => {
  const st = w.stats.find((s) => s.id === w.economy?.currency) ?? w.stats.find((s) => s.kind === 'currency');
  return st?.unit ?? st?.name.toLowerCase() ?? 'pièces';
};

export const DECREES: DecreeDef[] = [
  { key: 'wealthPercent', label: 'Impôt sur la fortune (% par jour)', unit: 'pct', min: 0, max: 50, base: (w) => w.economy?.wealthTax?.percent ?? 0, say: (v, w, s) => (v ? `l’impôt sur la fortune passe à **${v} %** par jour, au-delà de ${rate(w, s, 'wealthAbove')} ${unitOf(w)}` : 'l’impôt sur la fortune est **supprimé**') },
  { key: 'wealthAbove', label: 'Fortune exemptée (au-dessous, pas d’impôt)', unit: 'coins', min: 0, max: 100_000_000, base: (w) => w.economy?.wealthTax?.above ?? 0, say: (v, w) => `l’impôt sur la fortune ne frappe plus qu’au-delà de **${v} ${unitOf(w)}**` },
  { key: 'ownerTaxPercent', label: 'Impôt des propriétaires (% du barème)', unit: 'pct', min: 0, max: 500, base: () => 100, say: (v) => `l’impôt des propriétaires est fixé à **${v} %** du barème` },
  { key: 'upkeepPercent', label: 'Entretien par niveau d’amélioration (%)', unit: 'pct', min: 0, max: 500, base: (w) => w.economy?.upkeepPercentPerLevel ?? 50, say: (v) => `l’entretien des bâtiments améliorés est de **${v} %** de l’impôt par niveau` },
  { key: 'marketTaxPercent', label: 'Taxe du marché des échoppes (%)', unit: 'pct', min: 0, max: 50, base: (w) => firstStalls(w)?.taxPercent ?? 0, say: (v) => (v ? `la taxe du marché des échoppes passe à **${v} %**` : 'la taxe du marché des échoppes est **supprimée**') },
  { key: 'mintPerActive', label: 'Frappe quotidienne par habitant actif', unit: 'coins', min: 0, max: 1_000_000, base: (w) => w.economy?.mintPerActive ?? 0, say: (v, w) => (v ? `la Monnaie frappera **${v} ${unitOf(w)}** par habitant actif et par jour` : 'la frappe quotidienne est **suspendue**') },
  { key: 'titlePricePercent', label: 'Prix des titres de propriété (% du barème)', unit: 'pct', min: 10, max: 1000, base: () => 100, say: (v) => `les titres de propriété se vendent désormais à **${v} %** de leur prix` },
];

/** Taux en vigueur : décret du Roi, sinon valeur du monde. */
export function rate(w: WorldDef, state: WorldState, key: DecreeKey): number {
  const v = state.decrees?.rates[key];
  return v ?? DECREES.find((d) => d.key === key)!.base(w);
}
export const hasDecree = (state: WorldState, key: DecreeKey) => state.decrees?.rates[key] !== undefined;

/** Taxe du marché d'un module d'échoppes (décret compris). */
export const marketTax = (w: WorldDef, state: WorldState, m: StallsModule) => (hasDecree(state, 'marketTaxPercent') ? rate(w, state, 'marketTaxPercent') : (m.taxPercent ?? 0));
/** Prix d'un titre de propriété (décret compris). */
export const titlePrice = (w: WorldDef, state: WorldState, base: number) => Math.round((base * rate(w, state, 'titlePricePercent')) / 100);

/** Promulguer un décret : nouveau taux, inscrit à l'historique, annoncé à tous. */
export function decree(world: WorldDef, state: WorldState, now: number, key: DecreeKey, value: number, events: EngineEvent[]): string {
  const d = DECREES.find((x) => x.key === key);
  if (!d) throw new RuleError('Décret inconnu.');
  if (!Number.isFinite(value) || value < d.min || value > d.max || (d.unit === 'coins' && !Number.isInteger(value))) throw new RuleError(`${d.label} : de ${d.min} à ${d.max}.`);
  const dec = (state.decrees ??= { rates: {}, history: [] });
  dec.rates[key] = value;
  const king = state.king?.name;
  const text = `📜 **Décret royal**${king ? ` de Sa Majesté ${king}` : ''} : ${d.say(value, world, state)}.`;
  dec.history.unshift({ at: now, key, value, text });
  dec.history.splice(30);
  events.push({ type: 'announce', text, source: 'La Couronne' });
  return text;
}

export const isKing = (ctx: Ctx) => !!ctx.state.king && ctx.state.king.player === ctx.playerId;

/** Domaines : chaque bâtiment du Royaume, et à qui il est (la Couronne, un propriétaire, la tutelle). */
export function domains(world: WorldDef, state: WorldState): { id: Id; name: string; emoji: string; status: 'couronne' | 'tutelle' | 'proprietaire' | 'a-batir'; owner?: string; forSale?: boolean; since?: number }[] {
  return world.buildings.map((b) => {
      const l = state.lords?.[b.id];
      const ward = state.crown?.[b.id];
      const base = { id: b.id, name: b.name, emoji: b.emoji ?? '🏠' };
      if (isUnbuilt(world, state, b.id)) return { ...base, status: 'a-batir' as const };
      if (l && state.players[l.player]) return { ...base, status: 'proprietaire' as const, owner: l.name, forSale: !!l.forSale, since: l.since };
      if (ward) return { ...base, status: 'tutelle' as const, owner: ward.from, since: ward.since };
      return { ...base, status: 'couronne' as const };
  });
}

const sumOf = (o: Record<string, number> = {}) => Object.values(o).reduce((a, b) => a + b, 0);
const top = (o: Record<string, number> = {}, n = 4) =>
  Object.entries(o)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([k, v]) => `${k} ${v}`)
    .join(' · ');

const fmtRate = (w: WorldDef, d: DecreeDef, v: number) => (d.unit === 'pct' ? `${v} %` : `${v} ${unitOf(w)}`);

export function renderThrone(env: KitEnv, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const king = ctx.state.king;
  if (!isKing(ctx)) return [box(`### 👑 La salle du trône\n${king ? `Seul **Sa Majesté ${king.name}** entre ici.` : 'Le trône est vide : aucun Roi n’a été désigné.'}`, accent)];
  const w = ctx.world;
  const cur = w.economy?.currency ?? w.stats.find((s) => s.kind === 'currency')?.id ?? '';
  const c = (n: number) => money(ctx, cur, n);
  const days = ctx.state.economy?.days ?? [];
  const d = today(w, ctx.state, ctx.now);
  const y = days.length > 1 ? days.at(-2) : undefined;
  const doms = domains(w, ctx.state);
  const lines = [
    `### 👑 La salle du trône — Sa Majesté ${king!.name}`,
    `**Trésor de la Couronne : ${c(ctx.state.treasury ?? 0)}**${w.economy?.mint ? (pressBroken(ctx.state) ? ' · ⚠️ presse cassée' : ' · ✅ presse en marche') : ''}`,
    `-# Aujourd’hui : +${c(sumOf(d.crownIn))} (${top(d.crownIn) || '—'}) · −${c(sumOf(d.crownOut))} (${top(d.crownOut) || '—'})`,
    ...(y ? [`-# Hier : +${c(sumOf(y.crownIn))} · −${c(sumOf(y.crownOut))}`] : []),
    '',
    '**📜 Taux en vigueur**',
    ...DECREES.filter((x) => w.economy || x.key === 'marketTaxPercent' || x.key === 'titlePricePercent' || x.key === 'ownerTaxPercent').map((x) => `${hasDecree(ctx.state, x.key) ? '▸' : '·'} ${x.label} : **${fmtRate(w, x, rate(w, ctx.state, x.key))}**`),
    '',
    '**🏰 Domaines**',
    `🏛️ À la Couronne : ${doms.filter((x) => x.status === 'couronne').map((x) => x.name).join(', ') || '—'}`,
    ...(doms.some((x) => x.status === 'tutelle') ? [`⚖️ Sous tutelle (à vendre) : ${doms.filter((x) => x.status === 'tutelle').map((x) => x.name).join(', ')}`] : []),
    ...doms.filter((x) => x.status === 'proprietaire').map((x) => `🏠 ${x.name} — ${x.owner}${x.forSale ? ' · 🏷️ à vendre' : ''}`),
    ...(doms.some((x) => x.status === 'a-batir') ? [`-# À bâtir : ${doms.filter((x) => x.status === 'a-batir').map((x) => x.name).join(', ')}`] : []),
  ];
  const out: RTopLevel[] = [box(lines.join('\n').slice(0, 3400), accent)];
  out.push(select(env.id('decree'), '📜 Promulguer un décret…', DECREES.filter((x) => w.economy || ['marketTaxPercent', 'titlePricePercent', 'ownerTaxPercent'].includes(x.key)).map((x) => ({ label: x.label, value: x.key, description: `en vigueur : ${fmtRate(w, x, rate(w, ctx.state, x.key))}`, emoji: '📜' }))));
  // Habitants à qui verser : les plus récemment actifs (25 au plus).
  const people = Object.entries(ctx.state.players)
    .filter(([id]) => id !== ctx.playerId && !id.startsWith('__'))
    .sort((a, b) => (b[1].lastActiveAt ?? 0) - (a[1].lastActiveAt ?? 0))
    .slice(0, 25);
  if (people.length) out.push(select(env.id('give'), '👑 Verser du Trésor à un habitant…', people.map(([id]) => ({ label: nameOf(ctx, id), value: id, emoji: '👤' }))));
  out.push({ type: 'row', items: [...(w.economy ? [button(env.id('mint'), 'Frapper de la monnaie', 'success', '⚒️', pressBroken(ctx.state))] : [])] });
  if (!(out.at(-1) as { items: unknown[] }).items.length) out.pop();
  return out;
}

export function handleThrone(env: KitEnv, verb: string, values: string[]): { notice?: string; modal?: ModalRequest } {
  const { ctx } = env;
  if (!isKing(ctx)) throw new RuleError('👑 Seul le Roi peut faire cela.');
  const w = ctx.world;
  const st = env.local(() => ({ key: '' as DecreeKey | '', player: '' }));
  const cur = w.economy?.currency ?? w.stats.find((s) => s.kind === 'currency')?.id ?? '';
  switch (verb) {
    case 'decree': {
      const d = DECREES.find((x) => x.key === values[0]);
      if (!d) throw new RuleError('Décret inconnu.');
      st.key = d.key;
      return { modal: { verb: 'decreeset', title: 'Décret royal', fields: [{ id: 'v', label: `${d.label}`.slice(0, 45), style: 'short', min: 1, max: 12, required: true, value: String(rate(w, ctx.state, d.key)) }] } };
    }
    case 'decreeset': {
      if (!st.key) throw new RuleError('Choisis d’abord un décret.');
      const v = Number((values[0] ?? '').replace(',', '.').replace(/\s/g, ''));
      decree(w, ctx.state, ctx.now, st.key, v, ctx.events);
      return { notice: `📜 Décret promulgué et annoncé : ${DECREES.find((x) => x.key === st.key)!.label} = ${v}.` };
    }
    case 'mint':
      return { modal: { verb: 'mintset', title: 'Frapper de la monnaie', fields: [{ id: 'n', label: 'Combien ? (métal du coffre)', style: 'short', min: 1, max: 9, required: true, value: '1000' }] } };
    case 'mintset': {
      if (pressBroken(ctx.state)) throw new RuleError('La presse est cassée : faites-la réparer d’abord.');
      const want = readNumber(values[0], 100_000_000);
      const done = mintCoins(w, ctx.state, ctx.now, want, 'frappe royale');
      if (!done) throw new RuleError('Le coffre de la Monnaie n’a pas assez de métal.');
      return { notice: `⚒️ ${money(ctx, cur, done)} frappés${done < want ? ` (le métal ne permettait pas plus)` : ''}. Trésor : ${money(ctx, cur, ctx.state.treasury ?? 0)}.` };
    }
    case 'give': {
      const p = values[0] ?? '';
      if (!ctx.state.players[p]) throw new RuleError('Habitant inconnu.');
      st.player = p;
      return { modal: { verb: 'giveset', title: `Verser à ${nameOf(ctx, p)}`.slice(0, 45), fields: [{ id: 'n', label: `Montant (Trésor : ${ctx.state.treasury ?? 0})`.slice(0, 45), style: 'short', min: 1, max: 9, required: true }, { id: 'why', label: 'Pour… (facultatif, dit à l’habitant)', style: 'short', min: 0, max: 120, required: false }] } };
    }
    case 'giveset': {
      const p = ctx.state.players[st.player];
      if (!p) throw new RuleError('Choisis d’abord un habitant.');
      const n = readNumber(values[0], ctx.state.treasury ?? 0);
      crownOut(w, ctx.state, ctx.now, 'versements', n);
      applyAction({ ...ctx, playerId: st.player, player: p }, { type: 'stat.add', stat: cur, amount: n });
      const why = (values[1] ?? '').trim();
      ctx.events.push({ type: 'player.dm', player: st.player, text: `👑 Sa Majesté ${ctx.state.king!.name} te verse **${money(ctx, cur, n)}** du Trésor de la Couronne${why ? ` : ${why}` : ''}.` });
      return { notice: `👑 ${money(ctx, cur, n)} versés à ${nameOf(ctx, st.player)}.` };
    }
  }
  return {};
}
