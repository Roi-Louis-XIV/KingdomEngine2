/**
 * Échange entre joueurs présents dans le même lieu (interface ouverte = dans le salon vocal).
 *
 * 1. Un joueur choisit un partenaire parmi les présents, ce qu'il donne (un objet de son sac, ou de la monnaie)
 *    et, s'il le veut, ce qu'il demande en retour (sinon c'est un cadeau). Rien n'est prélevé à ce moment.
 * 2. Le partenaire voit la proposition (sur l'écran de l'échange, et en bannière sur les autres écrans du lieu) :
 *    il accepte ou refuse. À l'acceptation, les deux côtés sont transférés ensemble, dans la même transaction :
 *    si l'un n'a plus ce qu'il faut, rien ne bouge.
 * Une proposition sans réponse expire (`expireSec`, 60 s par défaut), de même si l'un des deux quitte le lieu.
 * Les objets de certaines catégories (titres…) ne s'échangent pas (`excludeCategories`).
 */
import type { Id, TradeModule } from './model.ts';
import type { RButton, RContainer, RTopLevel } from './components.ts';
import type { TradeState, WorldState } from './state.ts';
import { type Ctx, RuleError, applyAction, findStat } from './rules.ts';
import { presentOthers } from './diceduel.ts';
import { questTag } from './quests.ts';

export interface TradeEnv {
  ctx: Ctx;
  id(verb: string, arg?: string): string;
  local<T extends object>(init: () => T): T;
  wake(at: number): void;
  random(): number;
}

const DEFAULT_EXPIRE_SEC = 60;
const pendingMs = (mod: TradeModule) => (mod.expireSec ?? DEFAULT_EXPIRE_SEC) * 1000;
const RESULT_MS = 5 * 60_000;
/** Quantités proposées dans les menus (limitées à ce que l'on possède). */
const QTY = [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 75, 100, 150, 200, 300, 500];
/** Valeur des menus pour la monnaie (distincte de tout identifiant d'objet). */
const MONEY = '$money';
const NOTHING = '$nothing';

const text = (content: string) => ({ type: 'text' as const, content });
const box = (content: string, accent?: number): RContainer => ({ type: 'container', accent, children: [text(content)] });
const button = (customId: string, label: string, style: RButton['style'] = 'secondary', emoji?: string): RButton => ({ type: 'button', customId, label, style, emoji });
const secs = (ms: number) => `${Math.max(0, Math.ceil(ms / 1000))} s`;

export const tradeKey = (building: Id, module: Id) => `${building}/${module}`;
const tradesOf = (state: WorldState) => (state.trades ??= {});
const present = (state: WorldState, building: Id, player: Id) => Object.values(state.sessions).some((s) => s.building === building && s.player === player);

function nameOf(state: WorldState, player: Id): string {
  const s = Object.values(state.sessions).find((x) => x.player === player && x.name);
  return s?.name ?? `<@${player}>`;
}

/** Contexte d'un autre joueur (pour lui prendre ou lui donner). */
const ctxFor = (ctx: Ctx, player: Id): Ctx => (player === ctx.playerId ? ctx : { ...ctx, playerId: player, player: ctx.state.players[player]!, changes: [], notes: [] });

type Side = { item?: Id; money?: boolean; qty: number };

function describe(ctx: Ctx, mod: TradeModule, s: Side | null | undefined): string {
  if (!s || !s.qty) return 'rien (cadeau)';
  if (s.money) {
    const def = findStat(ctx.world, mod.currency);
    return `${s.qty} ${def?.unit ?? def?.name ?? mod.currency}`;
  }
  const def = ctx.world.items.find((i) => i.id === s.item);
  return `${s.qty} × ${def?.emoji ? `${def.emoji} ` : ''}${def?.name ?? s.item}`;
}

/** Objets échangeables du joueur : ceux qu'il possède, hors catégories exclues. */
function tradeable(ctx: Ctx, mod: TradeModule, player: Id): { id: Id; qty: number }[] {
  const p = ctx.state.players[player];
  if (!p) return [];
  const excluded = new Set(mod.excludeCategories ?? []);
  return Object.entries(p.items)
    .filter(([id, n]) => n > 0 && ctx.world.items.some((i) => i.id === id && !excluded.has(i.category ?? '')))
    .map(([id, qty]) => ({ id, qty }))
    .sort((a, b) => b.qty - a.qty);
}

function has(ctx: Ctx, mod: TradeModule, player: Id, s: Side): boolean {
  const p = ctx.state.players[player];
  if (!p) return false;
  if (s.money) return (p.stats[mod.currency] ?? findStat(ctx.world, mod.currency)?.initial ?? 0) >= s.qty;
  return !!s.item && (p.items[s.item] ?? 0) >= s.qty && tradeable(ctx, mod, player).some((x) => x.id === s.item);
}

/** Transfert d'un côté de l'échange (de → à). */
function move(ctx: Ctx, mod: TradeModule, from: Id, to: Id, s: Side) {
  if (!s.qty) return;
  if (s.money) {
    applyAction(ctxFor(ctx, from), { type: 'stat.add', stat: mod.currency, amount: -s.qty });
    applyAction(ctxFor(ctx, to), { type: 'stat.add', stat: mod.currency, amount: s.qty });
  } else {
    applyAction(ctxFor(ctx, from), { type: 'item.take', item: s.item!, qty: s.qty });
    applyAction(ctxFor(ctx, to), { type: 'item.give', item: s.item!, qty: s.qty });
  }
}

const isLive = (mod: TradeModule, t: TradeState, now: number) => now - t.createdAt < pendingMs(mod);

function setResult(state: WorldState, player: Id, text: string, at: number) {
  const p = state.players[player];
  if (p) p.lastTrade = { text, at };
}

/** Propositions expirées ou dont un joueur est parti. Appelé par Engine.tick() et avant chaque action de l'échange. */
export function expireTrades(ctx: Ctx, now: number): void {
  for (const t of Object.values(ctx.state.trades ?? {})) {
    const [b, m] = t.key.split('/');
    const mod = ctx.world.buildings.find((x) => x.id === b)?.modules.find((x) => x.id === m);
    if (!mod || mod.type !== 'trade') {
      delete ctx.state.trades![t.id];
      continue;
    }
    const timeout = !isLive(mod, t, now);
    if (timeout || !present(ctx.state, b!, t.from) || !present(ctx.state, b!, t.to)) {
      setResult(ctx.state, t.from, timeout ? `⌛ **${nameOf(ctx.state, t.to)}** n’a pas répondu à temps : proposition expirée, rien n’a bougé.` : '🚪 Échange annulé : l’un de vous a quitté les lieux. Rien n’a bougé.', now);
      delete ctx.state.trades![t.id];
    }
  }
}

/** Proposition reçue par ce joueur dans ce lieu (pour la bannière des autres écrans). */
export function incomingTrade(ctx: Ctx, building: Id, mod: TradeModule, player: Id): { from: string; give: string; ask: string; until: number } | undefined {
  const key = tradeKey(building, mod.id);
  const t = Object.values(ctx.state.trades ?? {}).find((x) => x.to === player && x.key === key && isLive(mod, x, ctx.now));
  return t ? { from: nameOf(ctx.state, t.from), give: describe(ctx, mod, t.give), ask: describe(ctx, mod, t.ask), until: t.createdAt + pendingMs(mod) } : undefined;
}

type Local = { partner: string; give: string; giveQty: number; ask: string; askQty: number };
const blank = (): Local => ({ partner: '', give: '', giveQty: 0, ask: NOTHING, askQty: 0 });

export function renderTrade(env: TradeEnv, mod: TradeModule, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const p = ctx.player;
  const key = tradeKey(ctx.building.id, mod.id);
  const st = env.local(blank);
  const cur = findStat(ctx.world, mod.currency);
  const curName = cur?.unit ?? cur?.name ?? mod.currency;
  const balance = p.stats[mod.currency] ?? cur?.initial ?? 0;
  const out: RTopLevel[] = [];
  const lines = [`### ${mod.emoji ?? '🤝'} ${mod.name}\nPropose à un joueur présent ici : ce que tu donnes, et ce que tu veux en retour (ou rien : c’est un cadeau).\n-# Rien ne bouge tant qu’il n’a pas accepté.`];
  if (p.lastTrade && ctx.now - p.lastTrade.at < RESULT_MS) lines.push('', p.lastTrade.text);
  out.push(box(lines.join('\n'), accent));

  const mine = Object.values(ctx.state.trades ?? {}).filter((t) => t.key === key && isLive(mod, t, ctx.now));
  const incoming = mine.filter((t) => t.to === ctx.playerId);
  const outgoing = mine.find((t) => t.from === ctx.playerId);
  for (const t of [...incoming, ...(outgoing ? [outgoing] : [])]) env.wake(t.createdAt + pendingMs(mod));

  if (incoming.length) {
    for (const t of incoming.slice(0, 3)) {
      const can = !t.ask || has(ctx, mod, ctx.playerId, t.ask);
      out.push(
        box(
          `📣 **${nameOf(ctx.state, t.from)}** te propose un échange :\n🎁 Il te donne : **${describe(ctx, mod, t.give)}**\n🔁 Il demande : **${describe(ctx, mod, t.ask)}**\n-# ${secs(t.createdAt + pendingMs(mod) - ctx.now)} pour répondre${can ? '' : ' · tu n’as pas ce qu’il demande'}`,
          0xc9a227,
        ),
      );
      out.push({ type: 'row', items: [{ ...button(env.id('accept', t.id), 'Accepter l’échange', 'success', '🤝'), disabled: !can }, button(env.id('refuse', t.id), 'Refuser', 'danger', '✖️')] });
    }
    return out;
  }
  if (outgoing) {
    out.push(text(`⏳ Tu proposes à **${nameOf(ctx.state, outgoing.to)}** : tu donnes **${describe(ctx, mod, outgoing.give)}** contre **${describe(ctx, mod, outgoing.ask)}**. En attente de sa réponse… (${secs(outgoing.createdAt + pendingMs(mod) - ctx.now)})`));
    out.push({ type: 'row', items: [button(env.id('cancel', outgoing.id), 'Annuler ma proposition', 'secondary', '↩️')] });
    return out;
  }

  const others = presentOthers(ctx.state, ctx.building.id, ctx.playerId);
  if (!others.length) {
    out.push(text('🔒 **Personne d’autre n’est ici.** Pour échanger, il faut être au moins deux dans le salon vocal de ce lieu (et l’autre doit avoir ouvert son interface).'));
    return out;
  }
  if (!others.some((o) => o.id === st.partner)) st.partner = '';
  out.push({ type: 'row', items: [{ type: 'select', customId: env.id('partner'), placeholder: '1. Avec qui échanger ?', options: others.slice(0, 25).map((o) => ({ label: o.name.slice(0, 100), value: o.id, emoji: '🤝', default: o.id === st.partner })) }] });
  if (!st.partner) return out;

  // 2. Ce que je donne : un objet de mon sac, ou de la monnaie.
  const items = tradeable(ctx, mod, ctx.playerId);
  const giveOpts = [...(balance > 0 ? [{ label: `${cur?.name ?? curName} (tu as ${balance})`.slice(0, 100), value: MONEY, emoji: cur?.emoji || '💰' }] : []), ...items.slice(0, 24).map((x) => {
    const def = ctx.world.items.find((i) => i.id === x.id)!;
    return { label: `${def.name} (tu en as ${x.qty})`.slice(0, 100), value: x.id, emoji: def.emoji };
  })];
  if (!giveOpts.length) {
    out.push(text('🎒 Tu n’as rien à échanger pour l’instant.'));
    return out;
  }
  if (!giveOpts.some((o) => o.value === st.give)) (st.give = ''), (st.giveQty = 0);
  out.push({ type: 'row', items: [{ type: 'select', customId: env.id('give'), placeholder: '2. Que donnes-tu ?', options: giveOpts.map((o) => ({ ...o, default: o.value === st.give })) }] });
  if (st.give) {
    const max = st.give === MONEY ? balance : (p.items[st.give] ?? 0);
    const qs = QTY.filter((n) => n <= max);
    if (!qs.includes(max) && max <= 500) qs.push(max);
    qs.sort((a, b) => a - b);
    if (!qs.includes(st.giveQty)) st.giveQty = 0;
    out.push({ type: 'row', items: [{ type: 'select', customId: env.id('giveQty'), placeholder: 'Combien ?', options: qs.slice(-25).map((n) => ({ label: String(n), value: String(n), default: n === st.giveQty })) }] });
  }

  // 3. Ce que je demande : rien (cadeau), de la monnaie, ou un objet que l'autre possède.
  const theirs = tradeable(ctx, mod, st.partner);
  const theirMoney = ctx.state.players[st.partner]?.stats[mod.currency] ?? 0;
  const askOpts = [
    { label: 'Rien en retour (cadeau)', value: NOTHING, emoji: '🎁' },
    ...(theirMoney > 0 ? [{ label: cur?.name ?? curName, value: MONEY, emoji: cur?.emoji || '💰' }] : []),
    ...theirs.slice(0, 23).map((x) => {
      const def = ctx.world.items.find((i) => i.id === x.id)!;
      return { label: `${def.name} (il en a ${x.qty})`.slice(0, 100), value: x.id, emoji: def.emoji };
    }),
  ];
  if (!askOpts.some((o) => o.value === st.ask)) (st.ask = NOTHING), (st.askQty = 0);
  out.push({ type: 'row', items: [{ type: 'select', customId: env.id('ask'), placeholder: '3. Que demandes-tu en retour ?', options: askOpts.map((o) => ({ ...o, default: o.value === st.ask })) }] });
  if (st.ask !== NOTHING) {
    const max = st.ask === MONEY ? theirMoney : (ctx.state.players[st.partner]?.items[st.ask] ?? 0);
    const qs = QTY.filter((n) => n <= max);
    if (!qs.includes(max) && max <= 500) qs.push(max);
    qs.sort((a, b) => a - b);
    if (!qs.includes(st.askQty)) st.askQty = 0;
    out.push({ type: 'row', items: [{ type: 'select', customId: env.id('askQty'), placeholder: 'Combien en retour ?', options: qs.slice(-25).map((n) => ({ label: String(n), value: String(n), default: n === st.askQty })) }] });
  }
  const ready = !!st.give && st.giveQty > 0 && (st.ask === NOTHING || st.askQty > 0);
  const partnerName = others.find((o) => o.id === st.partner)?.name ?? '';
  out.push({ type: 'row', items: [{ ...button(env.id('propose'), ready ? `Proposer à ${partnerName}`.slice(0, 80) : 'Proposer', 'primary', '🤝'), disabled: !ready }] });
  return out;
}

export function handleTrade(env: TradeEnv, mod: TradeModule, verb: string, arg: string, values: string[]): { notice?: string } {
  const { ctx } = env;
  const key = tradeKey(ctx.building.id, mod.id);
  const st = env.local(blank);
  expireTrades(ctx, ctx.now);
  switch (verb) {
    case 'partner':
      Object.assign(st, blank(), { partner: values[0] ?? '' });
      return {};
    case 'give':
      st.give = values[0] ?? '';
      st.giveQty = 0;
      return {};
    case 'giveQty':
      st.giveQty = Number(values[0] ?? 0) || 0;
      return {};
    case 'ask':
      st.ask = values[0] ?? NOTHING;
      st.askQty = 0;
      return {};
    case 'askQty':
      st.askQty = Number(values[0] ?? 0) || 0;
      return {};
    case 'propose': {
      const to = st.partner;
      if (!to || !st.give || !st.giveQty) throw new RuleError('Choisis avec qui échanger et ce que tu donnes.');
      if (!presentOthers(ctx.state, ctx.building.id, ctx.playerId).some((o) => o.id === to)) throw new RuleError('Ce joueur n’est plus là.');
      if (Object.values(ctx.state.trades ?? {}).some((t) => t.from === ctx.playerId && isLive(mod, t, ctx.now))) throw new RuleError('Tu as déjà une proposition en cours.');
      const give: Side = st.give === MONEY ? { money: true, qty: st.giveQty } : { item: st.give, qty: st.giveQty };
      const ask: Side | null = st.ask === NOTHING || !st.askQty ? null : st.ask === MONEY ? { money: true, qty: st.askQty } : { item: st.ask, qty: st.askQty };
      if (!has(ctx, mod, ctx.playerId, give)) throw new RuleError('Tu n’as pas (ou plus) ce que tu proposes.');
      const id = `tr${ctx.now.toString(36)}${Math.floor(env.random() * 1e6).toString(36)}`;
      tradesOf(ctx.state)[id] = { id, key, from: ctx.playerId, to, give, ask, createdAt: ctx.now };
      Object.assign(st, blank());
      return { notice: `🤝 Proposition envoyée à **${nameOf(ctx.state, to)}** : ${describe(ctx, mod, give)} contre ${describe(ctx, mod, ask)}.` };
    }
    case 'cancel':
    case 'refuse': {
      const t = ctx.state.trades?.[arg];
      if (!t || t.key !== key || (verb === 'cancel' ? t.from : t.to) !== ctx.playerId) throw new RuleError('Cette proposition n’existe plus.');
      delete ctx.state.trades![t.id];
      if (verb === 'refuse') {
        setResult(ctx.state, t.from, `✖️ **${nameOf(ctx.state, t.to)}** a refusé ton échange. Rien n’a bougé.`, ctx.now);
        return { notice: `Tu as refusé l’échange de **${nameOf(ctx.state, t.from)}**.` };
      }
      return { notice: 'Proposition annulée.' };
    }
    case 'accept': {
      const t = ctx.state.trades?.[arg];
      if (!t || t.key !== key || t.to !== ctx.playerId || !isLive(mod, t, ctx.now)) throw new RuleError('Cette proposition n’existe plus.');
      delete ctx.state.trades![t.id];
      if (!present(ctx.state, ctx.building.id, t.from)) throw new RuleError(`**${nameOf(ctx.state, t.from)}** n’est plus là : échange annulé.`);
      if (!has(ctx, mod, t.from, t.give)) throw new RuleError(`**${nameOf(ctx.state, t.from)}** n’a plus ce qu’il proposait : échange impossible.`);
      if (t.ask && !has(ctx, mod, t.to, t.ask)) throw new RuleError('Tu n’as pas (ou plus) ce qui est demandé.');
      // Les deux côtés dans la même transaction : tout ou rien.
      move(ctx, mod, t.from, t.to, t.give);
      if (t.ask) move(ctx, mod, t.to, t.from, t.ask);
      questTag(ctx, 'trade');
      questTag(ctxFor(ctx, t.from), 'trade');
      const summary = `🤝 **Échange conclu** entre **${nameOf(ctx.state, t.from)}** et **${nameOf(ctx.state, t.to)}** : ${describe(ctx, mod, t.give)} contre ${describe(ctx, mod, t.ask)}.`;
      setResult(ctx.state, t.from, summary, ctx.now);
      setResult(ctx.state, t.to, summary, ctx.now);
      return { notice: summary };
    }
  }
  return {};
}
