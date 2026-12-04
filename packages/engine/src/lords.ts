/**
 * Seigneurie (module lordship, widget lordship.manor).
 * - Un joueur achète le titre de seigneur du lieu (prix et matériaux versés au Roi).
 * - Il touche `sharePercent` % de chaque vente de la boutique du lieu et la taxe du marché des échoppes (lordIncome).
 * - Chaque période, l'impôt du Roi est prélevé dans sa bourse ; impayé plus de `graceMissed` fois d'affilée,
 *   il perd son titre (tickLords). Il peut aussi y renoncer.
 */
import type { BuildingDef, Id, LordshipModule } from './model.ts';
import type { LordState } from './state.ts';
import type { RTopLevel } from './components.ts';
import { type Ctx, RuleError, applyAction, evaluate, itemName } from './rules.ts';
import { describeCondition } from './codex.ts';
import { questTag } from './quests.ts';
import { type KitEnv, box, button, duration, money, nameOf } from './kit.ts';
import { isUnbuilt } from './map.ts';

export const lordshipOf = (b: BuildingDef) => b.modules.find((m): m is LordshipModule => m.type === 'lordship');
export const titleOf = (b: BuildingDef, m: LordshipModule) => m.title ?? `Seigneur de ${b.name}`;
const period = (m: LordshipModule) => (m.periodHours ?? 24) * 3_600_000;

/** Revenu du seigneur du lieu (part d'une vente, taxe du marché). Rien si pas de seigneur ou s'il est le payeur. */
export function lordIncome(ctx: Ctx, building: BuildingDef, amount: number, kind: 'share' | 'tax') {
  const m = lordshipOf(building);
  const lord = ctx.state.lords?.[building.id];
  if (!m || !lord || lord.player === ctx.playerId) return;
  const gain = kind === 'share' ? Math.floor((amount * (m.sharePercent ?? 10)) / 100) : Math.floor(amount);
  const p = ctx.state.players[lord.player];
  if (gain <= 0 || !p) return;
  p.stats[m.currency] = (p.stats[m.currency] ?? 0) + gain;
  lord.earned += gain;
}

/** Horloge : impôt du Roi. */
export function tickLords(ctx: Ctx) {
  for (const [bid, lord] of Object.entries(ctx.state.lords ?? {})) {
    const b = ctx.world.buildings.find((x) => x.id === bid);
    const m = b && lordshipOf(b);
    const p = ctx.state.players[lord.player];
    if (!b || !m || !p) {
      delete ctx.state.lords![bid];
      continue;
    }
    // Rattrapage borné : au plus quelques périodes d'un coup (serveur arrêté longtemps).
    for (let i = 0; i < 3 && ctx.now >= lord.nextTaxAt; i++) {
      lord.nextTaxAt += period(m);
      if ((p.stats[m.currency] ?? 0) >= m.tax) {
        p.stats[m.currency] = (p.stats[m.currency] ?? 0) - m.tax;
        lord.paid += m.tax;
        lord.missed = 0;
        ctx.state.treasury = (ctx.state.treasury ?? 0) + m.tax;
        const g = (ctx.state.gazette ??= { since: ctx.now, news: [], acts: {}, names: {} });
        g.taxes = (g.taxes ?? 0) + m.tax;
        ctx.events.push({ type: 'player.dm', player: lord.player, text: `👑 Impôt du Roi payé pour **${b.name}** : −${money(ctx, m.currency, m.tax)}. Prochain dans ${duration(lord.nextTaxAt - ctx.now)}.` });
        continue;
      }
      lord.missed += 1;
      if (lord.missed > (m.graceMissed ?? 1)) {
        delete ctx.state.lords![bid];
        ctx.events.push({ type: 'announce', text: `👑 ${lord.name} perd son titre de ${titleOf(b, m)}, faute d’avoir payé l’impôt du Roi. Le titre est à prendre !`, source: m.name });
        ctx.events.push({ type: 'player.dm', player: lord.player, text: `👑 Tu as perdu ton titre de ${titleOf(b, m)} : l’impôt du Roi (${money(ctx, m.currency, m.tax)}) n’a pas pu être payé.` });
        break;
      }
      ctx.events.push({ type: 'player.dm', player: lord.player, text: `⚠️ Impôt du Roi impayé pour **${b.name}** (${money(ctx, m.currency, m.tax)}) : ta bourse est trop légère. Au prochain impayé, tu perds ton titre.` });
    }
  }
}

export function renderLordship(env: KitEnv, m: LordshipModule, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const b = ctx.building;
  const lord = ctx.state.lords?.[b.id];
  const title = titleOf(b, m);
  const rules = [
    `💰 Le seigneur touche **${m.sharePercent ?? 10} %** des ventes du lieu${b.modules.some((x) => x.type === 'stalls' && x.taxPercent) ? ' et la taxe du marché des échoppes' : ''}.`,
    `👑 Il paie au Roi **${money(ctx, m.currency, m.tax)}** toutes les ${m.periodHours ?? 24} h. Impayé ${(m.graceMissed ?? 1) + 1} fois de suite : le titre est perdu.`,
  ];
  if (lord) {
    const me = lord.player === ctx.playerId;
    const lines = [
      `### ${m.emoji ?? '👑'} ${title}`,
      me ? `Tu es **${title}** depuis ${duration(ctx.now - lord.since)}.` : `Le titre appartient à **${lord.name}** depuis ${duration(ctx.now - lord.since)}.`,
      '',
      ...rules,
      '',
      `-# Gagné : ${money(ctx, m.currency, lord.earned)} · impôts payés : ${money(ctx, m.currency, lord.paid)} · prochain impôt dans ${duration(lord.nextTaxAt - ctx.now)}${lord.missed ? ` · ⚠️ ${lord.missed} impayé(s)` : ''}`,
    ];
    const out: RTopLevel[] = [box(lines.join('\n'), accent)];
    if (me) out.push({ type: 'row', items: [button(env.id('resign'), 'Renoncer au titre', 'danger', '🏳️')] });
    return out;
  }
  const p = ctx.player;
  const cost = [
    ...Object.entries(m.costs ?? {}).map(([i, q]) => `${(p.items[i] ?? 0) >= q ? '✅' : '▫️'} ${q} ${itemName(ctx.world, i)} (tu en as ${p.items[i] ?? 0})`),
    `${(p.stats[m.currency] ?? 0) >= m.price ? '✅' : '▫️'} ${money(ctx, m.currency, m.price)}, versés au Roi`,
  ];
  const blocked = isUnbuilt(ctx.world, ctx.state, b.id) ? 'Ce lieu n’est pas encore construit.' : m.when && !evaluate(ctx, m.when).ok ? `Réservé : ${describeCondition(ctx.world, m.when).join(', ')}.` : '';
  const out: RTopLevel[] = [box([`### ${m.emoji ?? '👑'} ${title}`, `*Le titre est libre.* Deviens seigneur du lieu :`, '', ...rules, '', '**Il faut :**', ...cost, ...(blocked ? ['', `🔒 ${blocked}`] : [])].join('\n'), accent)];
  out.push({ type: 'row', items: [button(env.id('claim'), `Devenir ${title}`, 'success', '👑', !!blocked)] });
  return out;
}

export function handleLordship(env: KitEnv, m: LordshipModule, verb: string): { notice?: string } {
  const { ctx } = env;
  const b = ctx.building;
  const lords = (ctx.state.lords ??= {});
  if (verb === 'claim') {
    if (lords[b.id]) throw new RuleError(`Le titre appartient déjà à ${lords[b.id]!.name}.`);
    if (isUnbuilt(ctx.world, ctx.state, b.id)) throw new RuleError('Ce lieu n’est pas encore construit.');
    if (m.when) {
      const r = evaluate(ctx, m.when);
      if (!r.ok) throw new RuleError(`🔒 ${r.reason}`);
    }
    const owned = Object.values(lords).filter((l) => l.player === ctx.playerId).length;
    if (owned >= (m.maxPerPlayer ?? 1)) throw new RuleError(`Tu es déjà seigneur ailleurs (${m.maxPerPlayer ?? 1} titre${(m.maxPerPlayer ?? 1) > 1 ? 's' : ''} au plus).`);
    if ((ctx.player.stats[m.currency] ?? 0) < m.price) throw new RuleError(`Il te faut ${money(ctx, m.currency, m.price)}.`);
    for (const [i, q] of Object.entries(m.costs ?? {})) applyAction(ctx, { type: 'item.take', item: i, qty: q });
    applyAction(ctx, { type: 'stat.add', stat: m.currency, amount: -m.price });
    ctx.state.treasury = (ctx.state.treasury ?? 0) + m.price;
    const name = nameOf(ctx);
    const lord: LordState = { player: ctx.playerId, name, since: ctx.now, nextTaxAt: ctx.now + period(m), earned: 0, paid: 0, missed: 0 };
    lords[b.id] = lord;
    questTag(ctx, 'lord:claim');
    ctx.events.push({ type: 'announce', text: `👑 ${name} devient **${titleOf(b, m)}** !`, source: m.name });
    return { notice: `👑 Te voilà ${titleOf(b, m)} ! Premier impôt du Roi dans ${duration(period(m))}.` };
  }
  if (verb === 'resign') {
    const lord = lords[b.id];
    if (!lord || lord.player !== ctx.playerId) throw new RuleError('Tu n’es pas seigneur de ce lieu.');
    delete lords[b.id];
    ctx.events.push({ type: 'announce', text: `🏳️ ${lord.name} renonce à son titre de ${titleOf(b, m)}. Le titre est à prendre !`, source: m.name });
    return { notice: '🏳️ Tu renonces à ton titre.' };
  }
  return {};
}

/** Seigneur d'un lieu (nom), pour les textes. */
export const lordName = (ctx: Ctx, building: Id) => ctx.state.lords?.[building]?.name;
