/**
 * Commandes de réapprovisionnement (module contracts, widget contracts.board).
 * - Quand un objet de la réserve du bâtiment passe sous sa cible, l'horloge du monde publie une commande.
 * - Un joueur l'accepte (une à la fois par lieu) : elle lui est réservée `holdMinutes`.
 * - Il livre depuis son sac, en une ou plusieurs fois : payé à chaque livraison ; prime à qui la termine.
 * - Le Studio peut poster une commande à la main (adminContract).
 * Tout passe par la transaction en cours : tout ou rien.
 */
import type { BuildingDef, ContractsModule, Id, InventoryModule } from './model.ts';
import type { ContractState } from './state.ts';
import type { RTopLevel } from './components.ts';
import { type Ctx, RuleError, applyAction, findItem, itemName } from './rules.ts';
import { questTag } from './quests.ts';
import { type KitEnv, box, button, duration, itemOption, money, nameOf, nextId, select } from './kit.ts';
import { isUnbuilt } from './map.ts';
import { ownerPay, ownerPurse } from './lords.ts';
import type { ModalRequest } from './map.ts';

const keyOf = (b: Id, m: Id) => `${b}/${m}`;
export function contractsOf(ctx: Ctx, building: Id, m: ContractsModule): ContractState[] {
  return ((ctx.state.contracts ??= {})[keyOf(building, m.id)] ??= []);
}
const readContracts = (ctx: Ctx, m: ContractsModule) => ctx.state.contracts?.[keyOf(ctx.building.id, m.id)] ?? [];
export const isOpen = (c: ContractState, now: number) => !c.doneAt && c.expiresAt > now;
const held = (c: ContractState, now: number) => !!c.holder && (c.heldUntil ?? 0) > now;

/** Prix d'un objet livré pour ce module. */
export function contractPrice(ctx: Ctx, m: ContractsModule, item: Id): number {
  return m.prices?.[item] ?? Math.max(1, Math.round((findItem(ctx.world, item)?.baseValue ?? 1) * (m.priceFactor ?? 1.5)));
}

/** Crée une commande (automatique ou du Studio). */
export function postContract(ctx: Ctx, building: BuildingDef, m: ContractsModule, item: Id, qty: number, opts: { unitPrice?: number; note?: string; origin: 'auto' | 'studio' }): ContractState {
  const unitPrice = Math.max(0, Math.round(opts.unitPrice ?? contractPrice(ctx, m, item)));
  const c: ContractState = {
    id: nextId(ctx, 'c'),
    item,
    qty,
    delivered: 0,
    unitPrice,
    bonus: Math.round((qty * unitPrice * (m.bonusPercent ?? 20)) / 100),
    createdAt: ctx.now,
    expiresAt: ctx.now + (m.expireHours ?? 48) * 3_600_000,
    origin: opts.origin,
    ...(opts.note ? { note: opts.note.slice(0, 200) } : {}),
  };
  contractsOf(ctx, building.id, m).push(c);
  // Les commandes automatiques se voient au tableau du lieu ; celles du Studio sont annoncées (événement, fête…).
  if (opts.origin === 'studio') ctx.events.push({ type: 'announce', text: `📜 **${building.name}** passe commande : ${qty} × ${itemName(ctx.world, item)}, ${money(ctx, m.currency, unitPrice)} pièce${c.bonus ? ` (+ ${money(ctx, m.currency, c.bonus)} de prime)` : ''}.`, source: m.name });
  return c;
}

/**
 * Horloge : commandes automatiques sous la cible, réservations échues, commandes expirées.
 * Les commandes terminées ou expirées sont gardées un jour (affichage, gazette), puis effacées.
 */
export function tickContracts(ctx: Ctx) {
  for (const b of ctx.world.buildings)
    for (const m of b.modules) {
      if (m.type !== 'contracts') continue;
      const list = ctx.state.contracts?.[keyOf(b.id, m.id)];
      if (list) {
        for (const c of list)
          if (c.holder && !held(c, ctx.now)) {
            delete c.holder;
            delete c.holderName;
            delete c.heldUntil;
          }
        const keep = list.filter((c) => (c.doneAt ?? c.expiresAt) > ctx.now - 24 * 3_600_000);
        if (keep.length !== list.length) ctx.state.contracts![keyOf(b.id, m.id)] = keep;
      }
      if (m.auto === false || isUnbuilt(ctx.world, ctx.state, b.id) || ctx.state.lords?.[b.id]?.noContracts) continue;
      const inv = b.modules.find((x): x is InventoryModule => x.type === 'inventory' && x.id === m.inventory);
      if (!inv) continue;
      const stock = ctx.state.inventories[keyOf(b.id, inv.id)] ?? {};
      // Ce qui manque le plus (en proportion de la cible) est commandé d'abord.
      const ratio = ([item, target]: [string, number]) => (stock[item] ?? 0) / Math.max(1, target);
      for (const [item, target] of Object.entries(inv.targets).sort((a, b) => ratio(a) - ratio(b))) {
        const open = (ctx.state.contracts?.[keyOf(b.id, m.id)] ?? []).filter((c) => isOpen(c, ctx.now));
        if (open.length >= (m.maxOpen ?? 4)) break;
        // Ce qui manque, moins ce qui est déjà commandé et pas encore livré.
        const pending = open.filter((c) => c.item === item).reduce((s, c) => s + c.qty - c.delivered, 0);
        const missing = target - (stock[item] ?? 0) - pending;
        if (missing <= 0 || open.some((c) => c.item === item && c.origin === 'auto')) continue;
        postContract(ctx, b, m, item, Math.min(missing, m.batch ?? 20), { origin: 'auto' });
      }
    }
}

const statusOf = (ctx: Ctx, m: ContractsModule, c: ContractState) => {
  const left = c.qty - c.delivered;
  const who = held(c, ctx.now) ? (c.holder === ctx.playerId ? ' · 🤝 **ta commande**' : ` · 🤝 prise par ${c.holderName ?? 'un habitant'}`) : '';
  return `${itemName(ctx.world, c.item)} — **${left}** à livrer${c.delivered ? ` (${c.delivered}/${c.qty})` : ''} · ${money(ctx, m.currency, c.unitPrice)} pièce${c.bonus ? ` · prime ${money(ctx, m.currency, c.bonus)}` : ''}${who}${c.note ? `\n-# ${c.note}` : ''}`;
};

export function renderContracts(env: KitEnv, m: ContractsModule, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const all = readContracts(ctx, m);
  const open = all.filter((c) => isOpen(c, ctx.now));
  const mine = open.find((c) => c.holder === ctx.playerId && held(c, ctx.now));
  const done = all.filter((c) => c.doneAt).sort((a, b) => b.doneAt! - a.doneAt!);
  const lines = [`### ${m.emoji ?? '📜'} ${m.name}`, `-# Le lieu a besoin de marchandises : accepte une commande, livre-la depuis ton sac, et tu es payé à chaque livraison. Prime à qui la termine.`, ''];
  if (!open.length) lines.push('*Aucune commande pour l’instant : la réserve est bien garnie.*');
  for (const c of open.slice(0, 12)) lines.push(`${c === mine ? '👉 ' : '• '}${statusOf(ctx, m, c)}`);
  if (done.length) lines.push('', '**Dernières commandes remplies**', ...done.slice(0, 3).map((c) => `-# ✅ ${c.qty} × ${itemName(ctx.world, c.item)}${c.by ? ` — ${Object.keys(c.by).map((p) => nameOf(ctx, p)).join(', ')}` : ''}`));
  const out: RTopLevel[] = [box(lines.join('\n'), accent)];
  if (mine) {
    const have = ctx.player.items[mine.item] ?? 0;
    const left = mine.qty - mine.delivered;
    out.push(
      box(
        `### 🤝 Ta commande\n${statusOf(ctx, m, mine)}\nTu en as **${have}** dans ton sac. Il te reste **${duration((mine.heldUntil ?? 0) - ctx.now)}** pour la livrer ; ensuite elle redevient libre (ce que tu as livré reste payé).`,
        accent,
      ),
    );
    out.push({
      type: 'row',
      items: [
        button(env.id('deliver', mine.id), have ? `Livrer ${Math.min(have, left)} ${findItem(ctx.world, mine.item)?.name ?? mine.item}` : 'Rien à livrer dans ton sac', 'success', '📦', !have),
        button(env.id('drop', mine.id), 'Abandonner la commande', 'secondary', '↩️'),
      ],
    });
  } else {
    const free = open.filter((c) => !held(c, ctx.now));
    if (free.length)
      out.push(
        select(
          env.id('accept'),
          '🤝 Accepter une commande…',
          free.map((c) => itemOption(ctx, c.item, `${c.qty - c.delivered} à livrer · ${money(ctx, m.currency, c.unitPrice)} pièce · tu en as ${ctx.player.items[c.item] ?? 0}`, c.id)),
        ),
      );
  }
  return out;
}

export function handleContracts(env: KitEnv, m: ContractsModule, verb: string, arg: string, values: string[]): { notice?: string; modal?: ModalRequest } {
  const { ctx } = env;
  const list = contractsOf(ctx, ctx.building.id, m);
  const find = (id: Id) => {
    const c = list.find((x) => x.id === id);
    if (!c || !isOpen(c, ctx.now)) throw new RuleError('Cette commande n’est plus d’actualité.');
    return c;
  };
  switch (verb) {
    case 'accept': {
      const c = find(values[0] ?? '');
      if (list.some((x) => x !== c && x.holder === ctx.playerId && held(x, ctx.now) && isOpen(x, ctx.now))) throw new RuleError('Tu as déjà une commande ici : livre-la ou abandonne-la d’abord.');
      if (held(c, ctx.now) && c.holder !== ctx.playerId) throw new RuleError(`${c.holderName ?? 'Quelqu’un'} vient de la prendre.`);
      c.holder = ctx.playerId;
      c.holderName = nameOf(ctx);
      c.heldUntil = ctx.now + (m.holdMinutes ?? 120) * 60_000;
      return { notice: `🤝 Commande acceptée : ${c.qty - c.delivered} × ${itemName(ctx.world, c.item)} à livrer ici d’ici ${duration(c.heldUntil - ctx.now)}.` };
    }
    case 'drop': {
      const c = find(arg);
      if (c.holder !== ctx.playerId) throw new RuleError('Ce n’est pas ta commande.');
      delete c.holder;
      delete c.holderName;
      delete c.heldUntil;
      return { notice: '↩️ Commande rendue : quelqu’un d’autre pourra la prendre.' };
    }
    case 'deliver': {
      const c = find(arg);
      if (c.holder !== ctx.playerId || !held(c, ctx.now)) throw new RuleError('Accepte d’abord cette commande.');
      const left = c.qty - c.delivered;
      let n = Math.min(left, ctx.player.items[c.item] ?? 0);
      if (n < 1) throw new RuleError(`Il te faut ${itemName(ctx.world, c.item)} dans ton sac.`);
      // Stock max de la réserve : on ne livre que ce qui rentre.
      const inv = ctx.building.modules.find((x): x is InventoryModule => x.type === 'inventory' && x.id === m.inventory);
      const stock = ctx.state.inventories[keyOf(ctx.building.id, m.inventory)]?.[c.item] ?? 0;
      if (inv?.max !== undefined) n = Math.min(n, Math.max(0, inv.max - stock));
      if (n < 1) throw new RuleError('La réserve est pleine : la commande attendra qu’elle se vide.');
      // Bâtiment possédé : son propriétaire paie (on ne livre que ce qu'il peut payer, prime comprise à la fin).
      const purse = ownerPurse(ctx, ctx.building.id, m.currency);
      if (purse !== null && c.unitPrice > 0) {
        const bonusNeeded = (k: number) => (c.delivered + k >= c.qty ? c.bonus : 0);
        while (n > 0 && n * c.unitPrice + bonusNeeded(n) > purse) n--;
        if (n < 1) throw new RuleError(ctx.state.lords?.[ctx.building.id] ? `💸 Le propriétaire de ${ctx.building.name} n’a plus de quoi payer cette commande. Reviens plus tard.` : '👑 Les caisses de la Couronne sont vides : la commande attendra. Reviens plus tard.');
      }
      applyAction(ctx, { type: 'item.take', item: c.item, qty: n });
      applyAction({ ...ctx, overflow: 'ignore' }, { type: 'item.give', item: c.item, qty: n, inventory: m.inventory });
      const pay = n * c.unitPrice;
      ownerPay(ctx, ctx.building, m.currency, pay, 'contracts', true);
      if (pay) applyAction(ctx, { type: 'stat.add', stat: m.currency, amount: pay });
      c.delivered += n;
      (c.by ??= {})[ctx.playerId] = (c.by[ctx.playerId] ?? 0) + n;
      questTag(ctx, 'contract:deliver', n);
      let note = `📦 Tu livres ${n} × ${itemName(ctx.world, c.item)}${pay ? ` : +${money(ctx, m.currency, pay)}` : ''}.`;
      if (c.delivered >= c.qty) {
        c.doneAt = ctx.now;
        delete c.heldUntil;
        if (c.bonus) {
          ownerPay(ctx, ctx.building, m.currency, c.bonus, 'contracts', true);
          applyAction(ctx, { type: 'stat.add', stat: m.currency, amount: c.bonus });
        }
        questTag(ctx, 'contract:done');
        note += ` ✅ Commande remplie !${c.bonus ? ` Prime : +${money(ctx, m.currency, c.bonus)}.` : ''}`;
        ctx.events.push({ type: 'announce', text: `📜 ${nameOf(ctx)} a rempli la commande de **${ctx.building.name}** : ${c.qty} × ${itemName(ctx.world, c.item)}.`, source: m.name });
      } else note += ` Encore ${c.qty - c.delivered} à livrer.`;
      return { notice: note };
    }
  }
  return {};
}
