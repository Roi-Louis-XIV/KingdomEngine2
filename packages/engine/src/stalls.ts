/**
 * Échoppes des joueurs (module stalls, widget stalls.market).
 * - Chacun bâtit son échoppe dans le lieu (matériaux et prix), y range ses affaires (en plus de son sac).
 * - Il met en vente ce qu'il veut, au prix qu'il veut ; la quantité en vente est celle rangée.
 * - Les autres achètent même quand il est absent : l'argent va directement dans sa bourse (moins la taxe éventuelle).
 * Tout passe par la transaction en cours (ctx) : tout ou rien.
 */
import type { Id, StallsModule } from './model.ts';
import type { StallState } from './state.ts';
import type { RButton, RSelectOption, RTopLevel } from './components.ts';
import { type Ctx, RuleError, applyAction, findItem, itemName } from './rules.ts';
import { questTag } from './quests.ts';
import { lordIncome } from './lords.ts';
import { marketTax } from './crown.ts';
import type { ModalRequest } from './map.ts';

export interface StallsEnv {
  ctx: Ctx;
  id(verb: string, arg?: string): string;
  local<T extends object>(init: () => T): T;
}

type View = 'mine' | 'market' | 'visit';
const ui = (env: StallsEnv) => env.local(() => ({ view: 'market' as View, pick: '', filter: '', visit: '' }));

const key = (ctx: Ctx, m: StallsModule) => `${ctx.building.id}/${m.id}`;
function stallsOf(ctx: Ctx, m: StallsModule): Record<Id, StallState> {
  return ((ctx.state.stalls ??= {})[key(ctx, m)] ??= {});
}
const readStalls = (ctx: Ctx, m: StallsModule): Record<Id, StallState> => ctx.state.stalls?.[key(ctx, m)] ?? {};
/** Réglages du niveau de l'échoppe : contenance et nombre d'objets différents en vente. */
function tier(m: StallsModule, s: StallState | undefined) {
  const lvl = s?.level ?? 1;
  const l = lvl > 1 ? m.levels?.[lvl - 2] : undefined;
  return { level: lvl, capacity: l?.capacity ?? m.capacity ?? 100, maxListings: l?.maxListings ?? m.maxListings ?? 3, next: m.levels?.[lvl - 1] };
}
/** Quantité en vente d'un objet : la part mise en vente, dans la limite de ce qui est rangé. */
const onSale = (s: StallState, item: Id) => (s.prices[item] === undefined ? 0 : Math.min(s.storage[item] ?? 0, s.forSale?.[item] ?? s.storage[item] ?? 0));
const load = (s: StallState) => Object.values(s.storage).reduce((a, b) => a + b, 0);
const curName = (ctx: Ctx, m: StallsModule) => {
  const st = ctx.world.stats.find((s) => s.id === m.currency);
  return st?.unit ?? st?.name.toLowerCase() ?? m.currency;
};
const money = (ctx: Ctx, m: StallsModule, n: number) => `${n} ${curName(ctx, m)}`;

/** Ce qui ne va pas en échoppe : outils (leur usure est personnelle), catégories exclues. */
function sellable(ctx: Ctx, m: StallsModule, item: Id): boolean {
  const def = findItem(ctx.world, item);
  if (!def || def.tool) return false;
  return !m.excludeCategories?.includes(def.category ?? '');
}

const playerName = (ctx: Ctx) => Object.values(ctx.state.sessions).find((s) => s.player === ctx.playerId && s.name)?.name ?? 'Un habitant';

const button = (customId: string, label: string, style: RButton['style'] = 'secondary', emoji?: string, disabled?: boolean): RButton => ({ type: 'button', customId, label, style, emoji, ...(disabled ? { disabled } : {}) });
const select = (customId: string, placeholder: string, options: RSelectOption[]): RTopLevel => ({ type: 'row', items: [{ type: 'select', customId, placeholder, options: options.slice(0, 25) }] });
const number = (verb: string, title: string, label: string, max: number, value: number): { modal: ModalRequest } => ({
  modal: { verb, title: title.slice(0, 45), fields: [{ id: 'n', label: label.slice(0, 45), style: 'short', min: 1, max: Math.max(1, String(max).length), required: true, value: String(Math.max(1, Math.min(value, max))) }] },
});
function readNumber(raw: string | undefined, max: number): number {
  const t = (raw ?? '').replace(/\s/g, '');
  if (!/^\d+$/.test(t)) throw new RuleError('⚠️ Écris un nombre entier (par exemple 12).');
  const n = Number(t);
  if (n < 1) throw new RuleError('⚠️ Il faut au moins 1.');
  if (n > max) throw new RuleError(`⚠️ C’est trop : ${max} au maximum.`);
  return n;
}

export function renderStalls(env: StallsEnv, m: StallsModule, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const st = ui(env);
  const mine = readStalls(ctx, m)[ctx.playerId];
  const out: RTopLevel[] = [
    {
      type: 'row',
      items: [
        button(env.id('view', 'market'), 'Le marché', st.view === 'market' ? 'primary' : 'secondary', '🛍️'),
        button(env.id('view', 'mine'), mine ? 'Mon échoppe' : 'Bâtir mon échoppe', st.view === 'mine' ? 'primary' : 'secondary', '🏪'),
      ],
    },
  ];
  if (st.view === 'mine') out.push(...renderMine(env, m, mine, accent));
  else if (st.view === 'visit' && readStalls(ctx, m)[st.visit]) out.push(...renderVisit(env, m, st.visit, accent));
  else out.push(...renderMarket(env, m, accent));
  return out;
}

function renderMine(env: StallsEnv, m: StallsModule, s: StallState | undefined, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const p = ctx.player;
  if (!s) {
    const cost = [...Object.entries(m.buildCost).map(([i, q]) => `${(p.items[i] ?? 0) >= q ? '✅' : '▫️'} ${q} ${itemName(ctx.world, i)} (tu en as ${p.items[i] ?? 0})`), ...(m.buildPrice ? [`${(p.stats[m.currency] ?? 0) >= m.buildPrice ? '✅' : '▫️'} ${money(ctx, m, m.buildPrice)}`] : [])];
    return [
      { type: 'container', accent, children: [{ type: 'text', content: `### ${m.emoji ?? '🏪'} Bâtir ton échoppe\nTon étal à toi, sur la ${ctx.building.name} : tu y ranges jusqu’à **${tier(m, s).capacity} objets** (en plus de ton sac) et tu mets en vente ce que tu veux, au prix que tu veux. Les autres t’achètent même quand tu n’es pas là.\n\n**Il faut :**\n${cost.join('\n') || 'rien'}` }] },
      { type: 'row', items: [button(env.id('build'), 'Construire maintenant', 'success', '🔨')] },
    ];
  }
  const items = Object.entries(s.storage).filter(([, q]) => q > 0);
  const listed = items.filter(([i]) => s.prices[i] !== undefined);
  const lines = [
    `### ${m.emoji ?? '🏪'} ${s.name}`,
    `-# Niveau ${tier(m, s).level} · rangé : **${load(s)}/${tier(m, s).capacity}** · objets en vente : ${listed.length}/${tier(m, s).maxListings}${s.earned ? ` · gagné en tout : ${money(ctx, m, s.earned)}` : ''}${marketTax(ctx.world, ctx.state, m) ? ` · taxe du marché : ${marketTax(ctx.world, ctx.state, m)} %` : ''}`,
    '',
    ...(items.length ? items.map(([i, q]) => `${itemName(ctx.world, i)} ×${q}${s.prices[i] !== undefined ? ` — 💰 **${onSale(s, i)} en vente** à **${money(ctx, m, s.prices[i]!)}** l’unité${onSale(s, i) < q ? ` (${q - onSale(s, i)} gardé${q - onSale(s, i) > 1 ? 's' : ''} pour toi)` : ''}` : ' — *gardé pour toi*'}`) : ['*Ton échoppe est vide : range-y des objets de ton sac.*']),
  ];
  if (s.sales?.length) lines.push('', '**Dernières ventes**', ...s.sales.slice(0, 5).map((x) => `-# ${x.buyer} a acheté ${x.qty} × ${itemName(ctx.world, x.item)} pour ${money(ctx, m, x.total)}`));
  const out: RTopLevel[] = [{ type: 'container', accent, children: [{ type: 'text', content: lines.join('\n').slice(0, 3500) }] }];
  const bag = Object.entries(p.items).filter(([i, q]) => q > 0 && sellable(ctx, m, i));
  if (bag.length && load(s) < tier(m, s).capacity) out.push(select(env.id('deposit'), '📥 Ranger un objet de ton sac…', [...bag].sort((a, b) => b[1] - a[1]).map(([i, q]) => ({ label: findItem(ctx.world, i)!.name, value: i, emoji: findItem(ctx.world, i)!.emoji, description: `${q} dans ton sac` }))));
  if (items.length) {
    out.push(select(env.id('withdraw'), '📤 Reprendre dans ton sac…', items.map(([i, q]) => ({ label: findItem(ctx.world, i)?.name ?? i, value: i, emoji: findItem(ctx.world, i)?.emoji, description: `${q} rangé(s)` }))));
    out.push(select(env.id('price'), '💰 Mettre en vente ou changer le prix…', items.map(([i]) => ({ label: findItem(ctx.world, i)?.name ?? i, value: i, emoji: findItem(ctx.world, i)?.emoji, description: s.prices[i] !== undefined ? `en vente à ${money(ctx, m, s.prices[i]!)}` : 'pas en vente' }))));
  }
  const actions: RButton[] = [
    button(env.id('rename'), 'Renommer mon échoppe', 'secondary', '✏️'),
    button(env.id('notify'), `Me prévenir des ventes en MP : ${s.notify ? 'oui' : 'non'}`, s.notify ? 'success' : 'secondary', s.notify ? '🔔' : '🔕'),
  ];
  const t = tier(m, s);
  if (t.next) {
    const cost = [...Object.entries(t.next.costs).map(([i, q]) => `${q} ${itemName(ctx.world, i)}`), ...(t.next.price ? [money(ctx, m, t.next.price)] : [])].join(', ');
    lines.push('', `🔨 **Agrandir au niveau ${t.level + 1}${t.next.name ? ` (${t.next.name})` : ''}** : ${t.next.maxListings} objets différents en vente, ${t.next.capacity} rangés. Il faut : ${cost}.`);
    out[0] = { type: 'container', accent, children: [{ type: 'text', content: lines.join('\n').slice(0, 3500) }] };
    actions.unshift(button(env.id('upgrade'), `Agrandir (niveau ${t.level + 1})`, 'success', '🔨'));
  }
  if (listed.length) out.push(select(env.id('unlist'), '🚫 Retirer de la vente…', listed.map(([i]) => ({ label: findItem(ctx.world, i)?.name ?? i, value: i, emoji: findItem(ctx.world, i)?.emoji }))));
  out.push({ type: 'row', items: actions });
  return out;
}

/** Toutes les offres des autres échoppes (objet rangé et en vente). */
function offers(ctx: Ctx, m: StallsModule) {
  const out: { owner: Id; stall: StallState; item: Id; qty: number; price: number }[] = [];
  for (const [owner, s] of Object.entries(readStalls(ctx, m))) {
    if (owner === ctx.playerId) continue;
    for (const [item, price] of Object.entries(s.prices)) {
      const qty = onSale(s, item);
      if (qty > 0) out.push({ owner, stall: s, item, qty, price });
    }
  }
  return out.sort((a, b) => itemName(ctx.world, a.item).localeCompare(itemName(ctx.world, b.item)) || a.price - b.price);
}

function renderMarket(env: StallsEnv, m: StallsModule, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const st = ui(env);
  const all = offers(ctx, m);
  const stalls = Object.keys(readStalls(ctx, m)).length;
  const kinds = [...new Set(all.map((o) => o.item))];
  if (st.filter && !kinds.includes(st.filter)) st.filter = '';
  const shown = st.filter ? all.filter((o) => o.item === st.filter) : all;
  const lines = [`### 🛍️ Le marché`, `-# ${stalls} échoppe${stalls > 1 ? 's' : ''} · ${all.length} offre${all.length > 1 ? 's' : ''}. L’argent va directement au marchand, même absent.`, ''];
  if (!shown.length) lines.push(stalls ? '*Rien en vente pour l’instant.*' : '*Aucune échoppe encore : bâtis la première !*');
  for (const o of shown.slice(0, 30)) lines.push(`${itemName(ctx.world, o.item)} ×${o.qty} — **${money(ctx, m, o.price)}** l’unité · ${o.stall.name}`);
  if (shown.length > 30) lines.push(`-# … et ${shown.length - 30} autre(s) : filtre par objet.`);
  const out: RTopLevel[] = [{ type: 'container', accent, children: [{ type: 'text', content: lines.join('\n').slice(0, 3500) }] }];
  if (kinds.length > 1)
    out.push(select(env.id('filter'), '🔎 Voir un seul objet…', [{ label: 'Tous les objets', value: '*', default: !st.filter }, ...kinds.map((i) => ({ label: findItem(ctx.world, i)?.name ?? i, value: i, emoji: findItem(ctx.world, i)?.emoji, default: st.filter === i }))]));
  // Visiter l'échoppe d'un habitant : les plus fournies d'abord.
  const others = Object.entries(readStalls(ctx, m))
    .filter(([owner]) => owner !== ctx.playerId)
    .map(([owner, s]) => ({ owner, s, n: Object.keys(s.prices).filter((i) => onSale(s, i) > 0).length }))
    .sort((a, b) => b.n - a.n || a.s.name.localeCompare(b.s.name));
  if (others.length)
    out.push(select(env.id('visit'), '🏪 Visiter l’échoppe d’un habitant…', others.slice(0, 25).map((o) => ({ label: o.s.name.slice(0, 100), value: o.owner, emoji: '🏪', description: `${o.s.ownerName} · ${o.n} objet${o.n > 1 ? 's' : ''} en vente`.slice(0, 100) }))));
  if (shown.length)
    out.push(
      select(
        env.id('buy'),
        '💰 Acheter…',
        shown.slice(0, 25).map((o) => ({ label: `${findItem(ctx.world, o.item)?.name ?? o.item} — ${money(ctx, m, o.price)}`.slice(0, 100), value: `${o.owner}|${o.item}`, emoji: findItem(ctx.world, o.item)?.emoji, description: `${o.qty} en stock · ${o.stall.name}`.slice(0, 100) })),
      ),
    );
  return out;
}

/** L'échoppe d'un habitant : ce qu'il vend, et acheter chez lui. */
function renderVisit(env: StallsEnv, m: StallsModule, owner: Id, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const s = readStalls(ctx, m)[owner]!;
  const listed = Object.keys(s.prices).filter((i) => onSale(s, i) > 0);
  const lines = [
    `### 🏪 ${s.name}`,
    `-# Tenue par **${s.ownerName}** · niveau ${tier(m, s).level}${s.sales?.length ? ` · ${s.sales.length >= 10 ? '10+' : s.sales.length} vente${s.sales.length > 1 ? 's' : ''} récente${s.sales.length > 1 ? 's' : ''}` : ''}`,
    '',
    ...(listed.length ? listed.map((i) => `${itemName(ctx.world, i)} ×${onSale(s, i)} — **${money(ctx, m, s.prices[i]!)}** l’unité`) : ['*Rien en vente pour l’instant.*']),
  ];
  const out: RTopLevel[] = [{ type: 'container', accent, children: [{ type: 'text', content: lines.join('\n').slice(0, 3500) }] }];
  if (owner !== ctx.playerId && listed.length)
    out.push(select(env.id('buy'), '💰 Acheter ici…', listed.slice(0, 25).map((i) => ({ label: `${findItem(ctx.world, i)?.name ?? i} — ${money(ctx, m, s.prices[i]!)}`.slice(0, 100), value: `${owner}|${i}`, emoji: findItem(ctx.world, i)?.emoji, description: `${onSale(s, i)} en stock` }))));
  out.push({ type: 'row', items: [button(env.id('back'), 'Retour au marché', 'secondary', '↩️')] });
  return out;
}

export function handleStalls(env: StallsEnv, m: StallsModule, verb: string, arg: string, values: string[]): { notice?: string; modal?: ModalRequest } {
  const { ctx } = env;
  const st = ui(env);
  const p = ctx.player;
  const value = values[0] ?? '';
  const mine = () => {
    const s = stallsOf(ctx, m)[ctx.playerId];
    if (!s) throw new RuleError('Bâtis d’abord ton échoppe.');
    return s;
  };
  switch (verb) {
    case 'view':
      st.view = arg === 'mine' ? 'mine' : 'market';
      return {};
    case 'back':
      st.view = 'market';
      return {};
    case 'visit':
      if (!readStalls(ctx, m)[value]) throw new RuleError('Cette échoppe n’existe plus.');
      st.view = 'visit';
      st.visit = value;
      return {};
    case 'notify': {
      const s = mine();
      s.notify = !s.notify;
      return { notice: s.notify ? '🔔 Tu recevras un message privé à chaque vente.' : '🔕 Plus de message privé pour les ventes.' };
    }
    case 'filter':
      st.filter = value === '*' ? '' : value;
      return {};
    case 'build': {
      if (stallsOf(ctx, m)[ctx.playerId]) throw new RuleError('Tu as déjà ton échoppe.');
      for (const [i, q] of Object.entries(m.buildCost)) applyAction(ctx, { type: 'item.take', item: i, qty: q });
      if (m.buildPrice) {
        if ((p.stats[m.currency] ?? 0) < m.buildPrice) throw new RuleError(`Il te faut ${money(ctx, m, m.buildPrice)}.`);
        applyAction(ctx, { type: 'stat.add', stat: m.currency, amount: -m.buildPrice });
      }
      const name = playerName(ctx);
      stallsOf(ctx, m)[ctx.playerId] = { name: `L’échoppe ${/^[aeiouyàâéèêëîïôöûü]/i.test(name) ? 'd’' : 'de '}${name}`, ownerName: name, builtAt: ctx.now, storage: {}, prices: {} };
      st.view = 'mine';
      questTag(ctx, 'stall:build');
      ctx.events.push({ type: 'announce', text: `🏪 ${name} ouvre son échoppe sur la ${ctx.building.name} !`, source: m.name });
      return { notice: '🔨 Ton échoppe est bâtie ! Range-y des objets, puis mets-les en vente.' };
    }
    case 'deposit': {
      const s = mine();
      if (!sellable(ctx, m, value)) throw new RuleError('Cet objet ne va pas en échoppe.');
      const have = p.items[value] ?? 0;
      const room = tier(m, s).capacity - load(s);
      if (!have) throw new RuleError('⚠️ Objet absent de ton sac.');
      if (room <= 0) throw new RuleError(`Ton échoppe est pleine (${tier(m, s).capacity} objets).`);
      st.pick = value;
      return number('depositqty', `Ranger combien de ${findItem(ctx.world, value)?.name ?? value} ?`, `Quantité (de 1 à ${Math.min(have, room)})`, Math.min(have, room), Math.min(have, room));
    }
    case 'depositqty': {
      const s = mine();
      const have = p.items[st.pick] ?? 0;
      const n = readNumber(value, Math.min(have, tier(m, s).capacity - load(s)));
      applyAction(ctx, { type: 'item.take', item: st.pick, qty: n });
      s.storage[st.pick] = (s.storage[st.pick] ?? 0) + n;
      return { notice: `📥 Tu ranges ${n} × ${itemName(ctx.world, st.pick)} dans ton échoppe.` };
    }
    case 'withdraw': {
      const s = mine();
      const have = s.storage[value] ?? 0;
      if (!have) throw new RuleError('Cet objet n’est plus dans ton échoppe.');
      st.pick = value;
      return number('withdrawqty', `Reprendre combien de ${findItem(ctx.world, value)?.name ?? value} ?`, `Quantité (de 1 à ${have})`, have, have);
    }
    case 'withdrawqty': {
      const s = mine();
      const n = readNumber(value, s.storage[st.pick] ?? 0);
      applyAction(ctx, { type: 'item.give', item: st.pick, qty: n });
      s.storage[st.pick] = (s.storage[st.pick] ?? 0) - n;
      if (!s.storage[st.pick]) delete s.storage[st.pick];
      if (s.forSale?.[st.pick] !== undefined) s.forSale[st.pick] = Math.min(s.forSale[st.pick]!, s.storage[st.pick] ?? 0);
      return { notice: `📤 Tu reprends ${n} × ${itemName(ctx.world, st.pick)}.` };
    }
    case 'price': {
      const s = mine();
      if (!s.storage[value]) throw new RuleError('Range d’abord cet objet dans ton échoppe.');
      if (s.prices[value] === undefined && Object.keys(s.prices).length >= tier(m, s).maxListings) throw new RuleError(`${tier(m, s).maxListings} objets différents en vente au plus : retires-en un d’abord.`);
      st.pick = value;
      const base = findItem(ctx.world, value)?.baseValue;
      const stored = s.storage[value] ?? 0;
      return {
        modal: {
          verb: 'priceset',
          title: `Vendre : ${findItem(ctx.world, value)?.name ?? value}`.slice(0, 45),
          fields: [
            { id: 'quantite', label: `Combien en vente ? (de 1 à ${stored})`.slice(0, 45), style: 'short', min: 1, max: String(stored).length, required: true, value: String(onSale(s, value) || stored) },
            { id: 'prix', label: `Prix à l’unité, en ${curName(ctx, m)}${base ? ` (valeur ≈ ${base})` : ''}`.slice(0, 45), style: 'short', min: 1, max: 5, required: true, value: String(s.prices[value] ?? base ?? 5) },
          ],
        },
      };
    }
    case 'priceset': {
      const s = mine();
      const stored = s.storage[st.pick] ?? 0;
      if (!stored) throw new RuleError('Range d’abord cet objet dans ton échoppe.');
      const qty = readNumber(values[0], stored);
      const price = readNumber(values[1], 99999);
      s.prices[st.pick] = price;
      (s.forSale ??= {})[st.pick] = qty;
      return { notice: `💰 ${qty} × ${itemName(ctx.world, st.pick)} en vente à ${money(ctx, m, price)} l’unité${qty < stored ? ` (tu en gardes ${stored - qty})` : ''}.` };
    }
    case 'upgrade': {
      const s = mine();
      const t = tier(m, s);
      if (!t.next) throw new RuleError('Ton échoppe est déjà au plus grand.');
      for (const [i, q] of Object.entries(t.next.costs)) applyAction(ctx, { type: 'item.take', item: i, qty: q });
      if (t.next.price) {
        if ((p.stats[m.currency] ?? 0) < t.next.price) throw new RuleError(`Il te faut ${money(ctx, m, t.next.price)}.`);
        applyAction(ctx, { type: 'stat.add', stat: m.currency, amount: -t.next.price });
      }
      s.level = t.level + 1;
      questTag(ctx, 'stall:upgrade');
      return { notice: `🔨 Ton échoppe passe au niveau ${s.level} : ${t.next.maxListings} objets différents en vente, ${t.next.capacity} rangés.` };
    }
    case 'unlist': {
      const s = mine();
      delete s.prices[value];
      delete s.forSale?.[value];
      return { notice: `🚫 ${itemName(ctx.world, value)} n’est plus en vente (il reste rangé).` };
    }
    case 'rename': {
      const s = mine();
      return { modal: { verb: 'renameset', title: 'Nom de ton échoppe', fields: [{ id: 'nom', label: 'Nom', style: 'short', min: 3, max: 40, required: true, value: s.name }] } };
    }
    case 'renameset': {
      const s = mine();
      const name = value.trim().replace(/\s+/g, ' ');
      if (name.length < 3) throw new RuleError('Un nom de 3 lettres au moins.');
      s.name = name.slice(0, 40);
      return { notice: `✏️ Ton échoppe s’appelle désormais **${s.name}**.` };
    }
    case 'buy': {
      const [owner, item] = value.split('|');
      const s = readStalls(ctx, m)[owner ?? ''];
      const price = s?.prices[item ?? ''];
      const stock = s ? onSale(s, item ?? '') : 0;
      if (!s || price === undefined || !stock) throw new RuleError('Cette offre n’est plus disponible.');
      if (owner === ctx.playerId) throw new RuleError('C’est ta propre échoppe.');
      const purse = p.stats[m.currency] ?? 0;
      const max = Math.min(stock, Math.floor(purse / Math.max(1, price)));
      if (max < 1) throw new RuleError(`Il te faut ${money(ctx, m, price)} pour en acheter un.`);
      st.pick = value;
      return number('buyqty', `Combien de ${findItem(ctx.world, item!)?.name ?? item} ?`, `Quantité (de 1 à ${max}, ${price} l’unité)`, max, 1);
    }
    case 'buyqty': {
      const [owner, item] = st.pick.split('|') as [Id, Id];
      const stalls = stallsOf(ctx, m);
      const s = stalls[owner];
      const price = s?.prices[item];
      if (!s || price === undefined) throw new RuleError('Cette offre n’est plus disponible.');
      const n = readNumber(value, onSale(s, item));
      const total = n * price;
      if ((p.stats[m.currency] ?? 0) < total) throw new RuleError(`Il te faut ${money(ctx, m, total)}.`);
      applyAction(ctx, { type: 'stat.add', stat: m.currency, amount: -total });
      applyAction(ctx, { type: 'item.give', item, qty: n }); // refusé si le sac est plein
      s.storage[item] = (s.storage[item] ?? 0) - n;
      if (!s.storage[item]) delete s.storage[item];
      if (s.forSale?.[item] !== undefined) s.forSale[item] = Math.max(0, s.forSale[item]! - n);
      // Le marchand est payé tout de suite, même absent (moins la taxe du marché).
      const net = total - Math.floor((total * marketTax(ctx.world, ctx.state, m)) / 100);
      const seller = ctx.state.players[owner];
      if (seller) {
        seller.stats[m.currency] = (seller.stats[m.currency] ?? 0) + net;
        questTag({ ...ctx, playerId: owner, player: seller }, 'stall:sell', n);
      }
      s.earned = (s.earned ?? 0) + net;
      // La taxe du marché va au propriétaire du lieu, s'il y en a un.
      if (total > net) lordIncome(ctx, ctx.building, total - net, 'tax');
      const g = (ctx.state.gazette ??= { since: ctx.now, news: [], acts: {}, names: {} });
      g.sales = (g.sales ?? 0) + total;
      if (s.notify) ctx.events.push({ type: 'player.dm', player: owner, text: `🏪 **${playerName(ctx)}** a acheté ${n} × ${itemName(ctx.world, item)} dans ${s.name} pour ${money(ctx, m, total)}${net !== total ? ` (${money(ctx, m, net)} pour toi après la taxe)` : ''}.${(s.storage[item] ?? 0) ? '' : ' Il ne t’en reste plus.'}` });
      s.sales = [{ item, qty: n, total: net, buyer: playerName(ctx), at: ctx.now }, ...(s.sales ?? [])].slice(0, 10);
      questTag(ctx, 'stall:buy', n);
      return { notice: `🛍️ Tu achètes ${n} × ${itemName(ctx.world, item)} à ${s.name} pour ${money(ctx, m, total)}.` };
    }
  }
  return {};
}
