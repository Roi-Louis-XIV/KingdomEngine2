/**
 * Titres de propriété (module lordship, widget lordship.manor).
 * - Un joueur achète le bâtiment à la Couronne (prix et matériaux ; l'argent remplit le trésor du Roi).
 * - Toutes les ventes du lieu lui reviennent (lordIncome) ; il paie ce que le lieu dépense (ownerPay) : paie des
 *   employés, commandes de réapprovisionnement, rachats aux joueurs, fournisseur PNJ ; et l'impôt du Roi.
 * - Personne ne peut le lui racheter tant qu'il joue et paie ses impôts. Inactif `forSaleDays` jours ou impôt impayé :
 *   le bâtiment est à vendre (il reste propriétaire tant que personne ne l'achète). Inactif `crownDays` jours ou trop
 *   d'impayés : il perd son titre, le bâtiment passe sous la tutelle du Roi (toujours à vendre).
 */
import type { BuildingDef, Id, InventoryModule, LordshipModule } from './model.ts';
import type { LordBook, LordState } from './state.ts';
import type { RTopLevel } from './components.ts';
import { type Ctx, RuleError, applyAction, buildingLevel, evaluate, findItem, itemName } from './rules.ts';
import { crownIn, crownPay, crownPays, crownPurse } from './economy.ts';
import { hasDecree, marketTax, rate, titlePrice } from './crown.ts';
import { describeCondition } from './codex.ts';
import { questTag } from './quests.ts';
import { type KitEnv, box, button, duration, itemOption, money, nameOf, readNumber, select } from './kit.ts';
import { isUnbuilt } from './map.ts';
import type { ModalRequest } from './map.ts';

const DAY = 24 * 3_600_000;
export const lordshipOf = (b: BuildingDef) => b.modules.find((m): m is LordshipModule => m.type === 'lordship');
export const titleOf = (b: BuildingDef, m: LordshipModule) => m.title ?? `Propriétaire de ${b.name}`;
const period = (m: LordshipModule) => (m.periodHours ?? 24) * 3_600_000;
const emptyBook = (): LordBook => ({ sales: 0, wages: 0, contracts: 0, buyback: 0, supply: 0 });
const book = (l: LordState) => (l.day ??= emptyBook());
const treasury = (ctx: Ctx, n: number, kind = 'impôts') => crownIn(ctx.world, ctx.state, ctx.now, kind, n);
const CROWN_KIND: Record<Exclude<keyof LordBook, 'sales'>, string> = { wages: 'paie', contracts: 'commandes', buyback: 'rachats', supply: 'fournisseur' };

/** Impôt du Roi pour ce bâtiment : majoré par niveau d'amélioration (entretien, world.economy). */
export function taxOf(ctx: Ctx, b: BuildingDef, m: LordshipModule): number {
  const lvl = buildingLevel(ctx.state, b.id);
  const upkeep = ctx.world.economy || hasDecree(ctx.state, 'upkeepPercent') ? rate(ctx.world, ctx.state, 'upkeepPercent') : 0;
  // Décret du Roi : impôt des propriétaires en % du barème.
  const scale = rate(ctx.world, ctx.state, 'ownerTaxPercent') / 100;
  return Math.round(m.tax * scale * (1 + ((Math.max(1, lvl) - 1) * upkeep) / 100));
}

/** Propriétaire actuel d'un bâtiment (joueur existant). */
export function ownerOf(ctx: Ctx, building: Id): LordState | undefined {
  const l = ctx.state.lords?.[building];
  return l && ctx.state.players[l.player] ? l : undefined;
}

/** Revenu du propriétaire du lieu (vente de la boutique, taxe du marché). Rien s'il n'y en a pas ou s'il est le payeur. */
export function lordIncome(ctx: Ctx, building: BuildingDef, amount: number, kind: 'share' | 'tax') {
  const m = lordshipOf(building);
  const lord = ownerOf(ctx, building.id);
  // Bâtiment public (sans propriétaire) : ses ventes remplissent le Trésor de la Couronne.
  if (!lord && crownPays(ctx.world)) return void crownIn(ctx.world, ctx.state, ctx.now, kind === 'share' ? 'ventes' : 'taxe du marché', Math.floor(amount));
  if (!m || !lord || lord.player === ctx.playerId) return;
  const gain = kind === 'share' ? Math.floor((amount * (m.sharePercent ?? 100)) / 100) : Math.floor(amount);
  if (gain <= 0) return;
  const p = ctx.state.players[lord.player]!;
  p.stats[m.currency] = (p.stats[m.currency] ?? 0) + gain;
  lord.earned += gain;
  book(lord).sales += gain;
}

/**
 * Dépense du lieu payée par son propriétaire (paie, commande, rachat). Sans propriétaire : null (la Couronne paie,
 * comme avant). `strict` : refus si sa bourse ne suffit pas ; sinon il paie ce qu'il peut (renvoyé).
 */
export function ownerPay(ctx: Ctx, building: BuildingDef, currency: Id, amount: number, kind: Exclude<keyof LordBook, 'sales'>, strict: boolean): number | null {
  const lord = ownerOf(ctx, building.id);
  // Sans propriétaire : le Trésor paie (si la Couronne paie dans ce monde), sinon l'argent est créé (null).
  if (!lord) return crownPay(ctx, amount, CROWN_KIND[kind], strict);
  if (amount <= 0) return 0;
  const p = ctx.state.players[lord.player]!;
  const have = p.stats[currency] ?? 0;
  if (have < amount && strict) throw new RuleError(`💸 ${lord.name}, propriétaire de ${building.name}, n’a plus de quoi payer (${money(ctx, currency, amount)}). Reviens plus tard.`);
  const paid = Math.min(have, amount);
  p.stats[currency] = have - paid;
  lord.spent = (lord.spent ?? 0) + paid;
  book(lord)[kind] += paid;
  return paid;
}

/** Ce que le propriétaire peut encore payer (null : pas de propriétaire). */
export function ownerPurse(ctx: Ctx, building: Id, currency: Id): number | null {
  const lord = ownerOf(ctx, building);
  return lord ? (ctx.state.players[lord.player]!.stats[currency] ?? 0) : crownPurse(ctx);
}

const lastActive = (ctx: Ctx, l: LordState) => Math.max(ctx.state.players[l.player]?.lastActiveAt ?? 0, l.since);

function toCrown(ctx: Ctx, b: BuildingDef, m: LordshipModule, l: LordState, why: string) {
  delete ctx.state.lords![b.id];
  (ctx.state.crown ??= {})[b.id] = { since: ctx.now, from: l.name };
  ctx.events.push({ type: 'announce', text: `👑 **${b.name}** passe sous la tutelle du Roi : ${l.name} perd son titre de propriété (${why}). Le bâtiment est à vendre.`, source: m.name });
  ctx.events.push({ type: 'player.dm', player: l.player, text: `👑 Tu as perdu ton titre de propriété de **${b.name}** (${why}). Le bâtiment passe sous la tutelle du Roi.` });
}

/** Prix d'un objet chez le fournisseur. */
export function supplyPrice(ctx: Ctx, m: LordshipModule, item: Id): number {
  return Math.max(1, Math.round((findItem(ctx.world, item)?.baseValue ?? 1) * (m.supplier?.priceFactor ?? 2)));
}
function supplyItems(b: BuildingDef, m: LordshipModule): Id[] {
  if (!m.supplier) return [];
  if (m.supplier.items?.length) return m.supplier.items;
  const inv = b.modules.find((x): x is InventoryModule => x.type === 'inventory' && x.id === m.supplier!.inventory);
  return Object.keys(inv?.targets ?? {});
}

/** Livraison du fournisseur : ce qui rentre dans la réserve et ce que le propriétaire peut payer. */
function deliverSupplies(ctx: Ctx, b: BuildingDef, m: LordshipModule, l: LordState): string[] {
  const sup = m.supplier;
  if (!sup || !l.supplies) return [];
  const p = ctx.state.players[l.player]!;
  const inv = b.modules.find((x): x is InventoryModule => x.type === 'inventory' && x.id === sup.inventory);
  const stock = (ctx.state.inventories[`${b.id}/${sup.inventory}`] ??= {});
  const out: string[] = [];
  for (const [item, want] of Object.entries(l.supplies)) {
    const price = supplyPrice(ctx, m, item);
    const room = inv?.max !== undefined ? Math.max(0, inv.max - (stock[item] ?? 0)) : want;
    const n = Math.min(want, room, Math.floor((p.stats[m.currency] ?? 0) / price));
    if (n <= 0) {
      out.push(`${itemName(ctx.world, item)} : ${room <= 0 ? 'réserve pleine' : 'bourse vide'}`);
      continue;
    }
    p.stats[m.currency] = (p.stats[m.currency] ?? 0) - n * price;
    stock[item] = (stock[item] ?? 0) + n;
    l.spent = (l.spent ?? 0) + n * price;
    book(l).supply += n * price;
    out.push(`${n} × ${itemName(ctx.world, item)} (−${money(ctx, m.currency, n * price)})${n < want ? ` sur ${want}` : ''}`);
  }
  return out;
}

/** Horloge : inactivité, impôt du Roi, fournisseur. */
export function tickLords(ctx: Ctx) {
  for (const [bid, lord] of Object.entries(ctx.state.lords ?? {})) {
    const b = ctx.world.buildings.find((x) => x.id === bid);
    const m = b && lordshipOf(b);
    const p = ctx.state.players[lord.player];
    if (!b || !m || !p) {
      delete ctx.state.lords![bid];
      continue;
    }
    const idle = ctx.now - lastActive(ctx, lord);
    if (idle >= (m.crownDays ?? 14) * DAY) {
      toCrown(ctx, b, m, lord, `${m.crownDays ?? 14} jours sans venir`);
      continue;
    }
    // Impôt du Roi (rattrapage borné si le serveur a été arrêté longtemps) ; la période clôt aussi les comptes du jour.
    for (let i = 0; i < 3 && ctx.now >= lord.nextTaxAt; i++) {
      lord.nextTaxAt += period(m);
      lord.lastDay = lord.day ?? emptyBook();
      lord.day = emptyBook();
      const tax = taxOf(ctx, b, m);
      if ((p.stats[m.currency] ?? 0) >= tax) {
        p.stats[m.currency] = (p.stats[m.currency] ?? 0) - tax;
        lord.paid += tax;
        lord.missed = 0;
        treasury(ctx, tax);
        const g = (ctx.state.gazette ??= { since: ctx.now, news: [], acts: {}, names: {} });
        g.taxes = (g.taxes ?? 0) + tax;
        continue;
      }
      lord.missed += 1;
      if (lord.missed > (m.graceMissed ?? 1)) break;
      ctx.events.push({ type: 'player.dm', player: lord.player, text: `⚠️ Impôt du Roi impayé pour **${b.name}** (${money(ctx, m.currency, taxOf(ctx, b, m))}) : ta bourse est trop légère. Ton bâtiment est **à vendre** tant que tu ne l’as pas payé (👑 Propriété › Payer l’impôt). Au prochain impayé, tu perds ton titre.` });
    }
    if (lord.missed > (m.graceMissed ?? 1)) {
      toCrown(ctx, b, m, lord, 'impôts impayés');
      continue;
    }
    // À vendre : inactif une semaine ou impôt en retard ; retiré de la vente quand tout est de nouveau en ordre.
    const shouldSell = idle >= (m.forSaleDays ?? 7) * DAY || lord.missed > 0;
    if (shouldSell && !lord.forSale) {
      lord.forSale = ctx.now;
      ctx.events.push({ type: 'announce', text: `🏷️ **${b.name}** est à vendre : ${lord.missed ? 'son propriétaire ne paie plus l’impôt du Roi' : `${lord.name} ne vient plus`}. Qui veut l’acheter ?`, source: m.name });
      if (!lord.missed) ctx.events.push({ type: 'player.dm', player: lord.player, text: `🏷️ Tu n’es pas venu depuis ${m.forSaleDays ?? 7} jours : **${b.name}** est mis en vente. Tu en restes propriétaire tant que personne ne l’achète ; reviens jouer pour le retirer de la vente. Après ${m.crownDays ?? 14} jours, il passe sous la tutelle du Roi.` });
    } else if (!shouldSell && lord.forSale) delete lord.forSale;
    // Fournisseur : une livraison par période.
    if (m.supplier && lord.supplies && Object.keys(lord.supplies).length) {
      lord.nextSupplyAt ??= ctx.now;
      if (ctx.now >= lord.nextSupplyAt) {
        lord.nextSupplyAt = ctx.now + period(m);
        const done = deliverSupplies(ctx, b, m, lord);
        if (done.some((x) => /bourse vide/.test(x))) ctx.events.push({ type: 'player.dm', player: lord.player, text: `${m.supplier.emoji ?? '🐴'} ${m.supplier.name} est passé à **${b.name}** : ${done.join(' · ')}.` });
      }
    }
  }
}

/** Ligne courte pour la fiche du joueur : ses bâtiments et leur état (détails : widget player.properties). */
export function ownedLine(ctx: Ctx): string | undefined {
  const mine = Object.entries(ctx.state.lords ?? {}).filter(([, l]) => l.player === ctx.playerId);
  if (!mine.length) return undefined;
  const parts = mine.map(([bid, l]) => {
    const b = ctx.world.buildings.find((x) => x.id === bid);
    const d = l.day ?? emptyBook();
    return `${b?.name ?? bid} ${l.forSale ? '🏷️ à vendre' : '✅'} (+${d.sales}/−${d.wages + d.contracts + d.buyback + d.supply})`;
  });
  return `🏠 **Mes bâtiments :** ${parts.join(' · ')}`.slice(0, 300);
}

/** Fiche « Mes bâtiments » : état de chaque bâtiment possédé. */
export function ownedSummary(ctx: Ctx): string | undefined {
  const mine = Object.entries(ctx.state.lords ?? {}).filter(([, l]) => l.player === ctx.playerId);
  if (!mine.length) return undefined;
  const lines = ['### 🏠 Mes bâtiments'];
  for (const [bid, l] of mine) {
    const b = ctx.world.buildings.find((x) => x.id === bid);
    const m = b && lordshipOf(b);
    if (!b || !m) continue;
    const d = l.day ?? emptyBook();
    const spent = d.wages + d.contracts + d.buyback + d.supply;
    const low = b.modules
      .filter((x): x is InventoryModule => x.type === 'inventory')
      .flatMap((inv) => Object.entries(inv.targets).filter(([i, t]) => (ctx.state.inventories[`${b.id}/${inv.id}`]?.[i] ?? 0) < t / 4).map(([i]) => i));
    const state = l.forSale ? `🏷️ **à vendre** (${l.missed ? 'impôt impayé' : 'tu ne venais plus'})` : '✅ en ordre';
    lines.push(
      `${b.emoji ?? '🏠'} **${b.name}** — ${state}`,
      `-# Aujourd’hui : +${money(ctx, m.currency, d.sales)} de ventes · −${money(ctx, m.currency, spent)} de dépenses${spent ? ` (paie ${d.wages}, commandes ${d.contracts}, rachats ${d.buyback}, fournisseur ${d.supply})` : ''} · impôt de ${money(ctx, m.currency, taxOf(ctx, b, m))} dans ${duration(l.nextTaxAt - ctx.now)}`,
      `-# ${low.length ? `📦 Presque épuisé : ${low.slice(0, 6).map((i) => itemName(ctx.world, i)).join(', ')}${low.length > 6 ? '…' : ''}` : '📦 Réserve correcte'}${l.supplies && Object.keys(l.supplies).length ? ` · ${m.supplier?.emoji ?? '🐴'} fournisseur engagé` : ''}`,
    );
  }
  return lines.join('\n');
}

export function renderLordship(env: KitEnv, m: LordshipModule, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const b = ctx.building;
  const lord = ownerOf(ctx, b.id);
  const title = titleOf(b, m);
  const rules = [
    `💰 Le propriétaire touche **${(m.sharePercent ?? 100) === 100 ? 'toutes les ventes' : `${m.sharePercent} % des ventes`}** du lieu${b.modules.some((x) => x.type === 'stalls' && marketTax(ctx.world, ctx.state, x)) ? ' et la taxe du marché des échoppes' : ''}. Il paie ce que le lieu dépense : la paie des employés, les commandes, les rachats${m.supplier ? ', son fournisseur' : ''}.`,
    `👑 Impôt du Roi : **${money(ctx, m.currency, taxOf(ctx, b, m))}**${buildingLevel(ctx.state, b.id) > 1 && ctx.world.economy ? ` (entretien du niveau ${buildingLevel(ctx.state, b.id)} compris)` : ''} toutes les ${m.periodHours ?? 24} h. Personne ne peut racheter le bâtiment tant que son propriétaire joue et paie ; ${m.forSaleDays ?? 7} jours d’absence ou un impôt impayé, il est à vendre ; ${m.crownDays ?? 14} jours, il passe sous la tutelle du Roi.`,
  ];
  if (lord && lord.player === ctx.playerId) return renderOwner(env, m, lord, accent);
  if (lord && !lord.forSale) return [box([`### ${m.emoji ?? '👑'} ${title}`, `Ce bâtiment appartient à **${lord.name}** depuis ${duration(ctx.now - lord.since)}. Il n’est pas à vendre.`, '', ...rules].join('\n'), accent)];
  const p = ctx.player;
  const cost = [
    ...Object.entries(m.costs ?? {}).map(([i, q]) => `${(p.items[i] ?? 0) >= q ? '✅' : '▫️'} ${q} ${itemName(ctx.world, i)} (tu en as ${p.items[i] ?? 0})`),
    `${(p.stats[m.currency] ?? 0) >= titlePrice(ctx.world, ctx.state, m.price) ? '✅' : '▫️'} ${money(ctx, m.currency, titlePrice(ctx.world, ctx.state, m.price))}, versés à la Couronne (tu as ${money(ctx, m.currency, p.stats[m.currency] ?? 0)})`,
  ];
  const ward = ctx.state.crown?.[b.id];
  const status = lord
    ? `🏷️ **À vendre** : ${lord.missed ? `${lord.name} ne paie plus l’impôt du Roi` : `${lord.name} ne vient plus depuis ${duration(ctx.now - lastActive(ctx, lord))}`}. En l’achetant, tu deviens propriétaire à sa place.`
    : ward
      ? `🏷️ **À vendre**, sous la tutelle du Roi depuis ${duration(ctx.now - ward.since)} (ancien propriétaire : ${ward.from}).`
      : '🏷️ **À vendre** : le Roi n’a encore vendu ce titre à personne.';
  const blocked = isUnbuilt(ctx.world, ctx.state, b.id) ? 'Ce lieu n’est pas encore construit.' : m.when && !evaluate(ctx, m.when).ok ? `Réservé : ${describeCondition(ctx.world, m.when).join(', ')}.` : '';
  return [
    box([`### ${m.emoji ?? '👑'} ${title}`, status, '', ...rules, '', '**Il faut :**', ...cost, ...(blocked ? ['', `🔒 ${blocked}`] : [])].join('\n'), accent),
    { type: 'row', items: [button(env.id('claim'), `Acheter ${b.name}`, 'success', '👑', !!blocked)] },
  ];
}

function renderOwner(env: KitEnv, m: LordshipModule, l: LordState, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const b = ctx.building;
  const d = l.day ?? emptyBook();
  const y = l.lastDay;
  const c = (n: number) => money(ctx, m.currency, n);
  const lines = [
    `### ${m.emoji ?? '👑'} ${titleOf(b, m)} — c’est toi`,
    l.forSale ? `🏷️ **Ton bâtiment est à vendre** : ${l.missed ? 'paie l’impôt en retard pour le retirer de la vente.' : 'il le restera jusqu’à ta prochaine visite.'}` : '✅ Tout est en ordre : personne ne peut te racheter ce bâtiment.',
    '',
    `**Aujourd’hui** : ventes +${c(d.sales)} · paie −${c(d.wages)} · commandes −${c(d.contracts)} · rachats −${c(d.buyback)} · fournisseur −${c(d.supply)}`,
    ...(y ? [`-# Hier : +${c(y.sales)} / −${c(y.wages + y.contracts + y.buyback + y.supply)}`] : []),
    `-# Depuis l’achat : gagné ${c(l.earned)} · dépensé ${c(l.spent ?? 0)} · impôts ${c(l.paid)} · prochain impôt (${c(taxOf(ctx, b, m))}) dans ${duration(l.nextTaxAt - ctx.now)}${l.missed ? ` · ⚠️ ${l.missed} impayé(s)` : ''}`,
  ];
  // État des réserves : ce qui manque.
  for (const inv of b.modules.filter((x): x is InventoryModule => x.type === 'inventory' && Object.keys(x.targets).length > 0)) {
    const stock = ctx.state.inventories[`${b.id}/${inv.id}`] ?? {};
    const low = Object.entries(inv.targets)
      .filter(([i, t]) => (stock[i] ?? 0) < t)
      .sort((a, z) => (stock[a[0]] ?? 0) / a[1] - (stock[z[0]] ?? 0) / z[1]);
    lines.push('', `**📦 ${inv.name}** : ${low.length ? `${low.length} objet(s) sous la cible` : 'tout est à la cible'}`);
    if (low.length) lines.push(`-# ${low.slice(0, 8).map(([i, t]) => `${itemName(ctx.world, i)} ${stock[i] ?? 0}/${t}`).join(' · ')}${low.length > 8 ? ' …' : ''}`);
  }
  const sup = m.supplier;
  if (sup) {
    const list = Object.entries(l.supplies ?? {});
    lines.push('', `**${sup.emoji ?? '🐴'} ${sup.name}** (fournisseur) : ${list.length ? `${list.map(([i, q]) => `${q} × ${itemName(ctx.world, i)} à ${c(supplyPrice(ctx, m, i))}`).join(', ')} chaque ${m.periodHours ?? 24} h, soit ${c(list.reduce((s, [i, q]) => s + q * supplyPrice(ctx, m, i), 0))}` : 'pas engagé'}`);
  }
  lines.push('', `📜 Commandes automatiques aux joueurs : **${l.noContracts ? 'arrêtées' : 'oui'}** (payées par toi à chaque livraison).`);
  const out: RTopLevel[] = [box(lines.join('\n'), accent)];
  const items = supplyItems(b, m);
  if (sup && items.length) out.push(select(env.id('supply'), `${sup.emoji ?? '🐴'} Commander au fournisseur, chaque jour…`, items.map((i) => itemOption(ctx, i, `${supplyPrice(ctx, m, i)} pièce · ${l.supplies?.[i] ? `${l.supplies[i]} par jour` : 'pas commandé'}`))));
  out.push({
    type: 'row',
    items: [
      ...(l.missed ? [button(env.id('paytax'), `Payer l’impôt en retard (${c(taxOf(ctx, b, m))})`, 'success', '👑')] : []),
      button(env.id('contracts'), l.noContracts ? 'Reprendre les commandes' : 'Arrêter les commandes', 'secondary', '📜'),
      button(env.id('resign'), 'Rendre le titre au Roi', 'danger', '🏳️'),
    ],
  });
  return out;
}

export function handleLordship(env: KitEnv, m: LordshipModule, verb: string, values: string[]): { notice?: string; modal?: ModalRequest } {
  const { ctx } = env;
  const b = ctx.building;
  const lords = (ctx.state.lords ??= {});
  const st = env.local(() => ({ item: '' }));
  const mine = () => {
    const l = lords[b.id];
    if (!l || l.player !== ctx.playerId) throw new RuleError('Tu n’es pas propriétaire de ce bâtiment.');
    return l;
  };
  switch (verb) {
    case 'claim': {
      const old = ownerOf(ctx, b.id);
      if (old?.player === ctx.playerId) throw new RuleError('Ce bâtiment est déjà à toi.');
      if (old && !old.forSale) throw new RuleError(`Ce bâtiment appartient à ${old.name} : il n’est pas à vendre.`);
      if (isUnbuilt(ctx.world, ctx.state, b.id)) throw new RuleError('Ce lieu n’est pas encore construit.');
      if (m.when) {
        const r = evaluate(ctx, m.when);
        if (!r.ok) throw new RuleError(`🔒 ${r.reason}`);
      }
      const owned = Object.values(lords).filter((l) => l.player === ctx.playerId).length;
      if (owned >= (m.maxPerPlayer ?? 1)) throw new RuleError(`Tu possèdes déjà ${owned} bâtiment${owned > 1 ? 's' : ''} (${m.maxPerPlayer ?? 1} au plus).`);
      const price = titlePrice(ctx.world, ctx.state, m.price);
      if ((ctx.player.stats[m.currency] ?? 0) < price) throw new RuleError(`Il te faut ${money(ctx, m.currency, price)} (tu as ${money(ctx, m.currency, ctx.player.stats[m.currency] ?? 0)}).`);
      for (const [i, q] of Object.entries(m.costs ?? {})) applyAction(ctx, { type: 'item.take', item: i, qty: q });
      applyAction(ctx, { type: 'stat.add', stat: m.currency, amount: -price });
      treasury(ctx, price, 'titres');
      const name = nameOf(ctx);
      lords[b.id] = { player: ctx.playerId, name, since: ctx.now, nextTaxAt: ctx.now + period(m), earned: 0, paid: 0, missed: 0, spent: 0, day: emptyBook() };
      delete ctx.state.crown?.[b.id];
      ctx.player.lastActiveAt = ctx.now;
      questTag(ctx, 'lord:claim');
      if (old) ctx.events.push({ type: 'player.dm', player: old.player, text: `🏷️ **${name}** a acheté **${b.name}**, que tu laissais à l’abandon : tu n’en es plus propriétaire.` });
      ctx.events.push({ type: 'announce', text: `👑 ${name} achète **${b.name}**${old ? ` (laissé à l’abandon par ${old.name})` : ''} et en devient propriétaire !`, source: m.name });
      return { notice: `👑 ${b.name} est à toi ! Toutes ses ventes te reviennent. Premier impôt du Roi (${money(ctx, m.currency, taxOf(ctx, b, m))}) dans ${duration(period(m))}.` };
    }
    case 'paytax': {
      const l = mine();
      if (!l.missed) throw new RuleError('Tu es à jour de tes impôts.');
      const tax = taxOf(ctx, b, m);
      if ((ctx.player.stats[m.currency] ?? 0) < tax) throw new RuleError(`Il te faut ${money(ctx, m.currency, tax)}.`);
      applyAction(ctx, { type: 'stat.add', stat: m.currency, amount: -tax });
      l.paid += tax;
      l.missed = 0;
      treasury(ctx, tax);
      delete l.forSale;
      return { notice: `👑 Impôt payé : ${b.name} n’est plus à vendre.` };
    }
    case 'contracts': {
      const l = mine();
      l.noContracts = !l.noContracts;
      return { notice: l.noContracts ? '📜 Plus de commandes automatiques : réapprovisionne-toi avec ton fournisseur ou les rachats.' : '📜 Les commandes automatiques reprennent quand la réserve passe sous sa cible.' };
    }
    case 'supply': {
      const l = mine();
      if (!m.supplier || !supplyItems(b, m).includes(values[0] ?? '')) throw new RuleError('Le fournisseur ne livre pas cet objet.');
      st.item = values[0]!;
      const max = m.supplier.maxPerDay ?? 50;
      const name = findItem(ctx.world, st.item)?.name ?? st.item;
      return { modal: { verb: 'supplyset', title: `${name} : combien par jour ?`.slice(0, 45), fields: [{ id: 'n', label: `Chaque jour (0 = arrêter, ${max} au plus)`.slice(0, 45), style: 'short', min: 1, max: String(max).length, required: true, value: String(l.supplies?.[st.item] ?? 10) }] } };
    }
    case 'supplyset': {
      const l = mine();
      const raw = (values[0] ?? '').trim();
      const n = raw === '0' ? 0 : readNumber(raw, m.supplier?.maxPerDay ?? 50);
      const s = (l.supplies ??= {});
      if (n) s[st.item] = n;
      else delete s[st.item];
      if (n && !l.nextSupplyAt) l.nextSupplyAt = ctx.now;
      return { notice: n ? `${m.supplier?.emoji ?? '🐴'} ${m.supplier?.name} livrera ${n} × ${itemName(ctx.world, st.item)} chaque jour, à ${money(ctx, m.currency, supplyPrice(ctx, m, st.item))} pièce (payé de ta bourse).` : `${itemName(ctx.world, st.item)} : commande au fournisseur arrêtée.` };
    }
    case 'resign': {
      const l = mine();
      delete lords[b.id];
      (ctx.state.crown ??= {})[b.id] = { since: ctx.now, from: l.name };
      ctx.events.push({ type: 'announce', text: `🏳️ ${l.name} rend son titre de propriété de **${b.name}** au Roi. Le bâtiment est à vendre !`, source: m.name });
      return { notice: '🏳️ Tu rends ton titre au Roi (le prix d’achat n’est pas remboursé).' };
    }
  }
  return {};
}

/** Propriétaire d'un lieu (nom), pour les textes. */
export const lordName = (ctx: Ctx, building: Id) => ctx.state.lords?.[building]?.name;
