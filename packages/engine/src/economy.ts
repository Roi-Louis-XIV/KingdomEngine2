/**
 * Économie de la Couronne (world.economy).
 * Le Trésor est la caisse publique : il reçoit la frappe de la monnaie, les ventes des bâtiments sans propriétaire,
 * les impôts et les titres ; il paie les dépenses de ces bâtiments. Chaque mouvement est inscrit au registre du jour
 * (WorldState.economy), que le Studio affiche (tableau de bord Économie).
 */
import type { Id, MintDef, WorldDef } from './model.ts';
import type { EconomyDay, WorldState } from './state.ts';
import type { Ctx, EngineEvent } from './rules.ts';
import type { RTopLevel } from './components.ts';
import { RuleError, applyAction, itemName } from './rules.ts';
import { questTag } from './quests.ts';
import { type KitEnv, box, itemOption, money, nameOf, select } from './kit.ts';
import { DEFAULT_TZ } from './clock.ts';
import { dayKey } from './gazette.ts';

const KEEP_DAYS = 30;
const DAY = 24 * 3_600_000;
const tzOf = (w: WorldDef) => w.settings.timezone || DEFAULT_TZ;

export const economyOn = (w: WorldDef) => !!w.economy;
export const crownPays = (w: WorldDef) => !!w.economy?.crownPays;

/** Relevé du jour (créé s'il manque). */
export function today(world: WorldDef, state: WorldState, now: number): EconomyDay {
  const key = dayKey(now, tzOf(world));
  const days = (state.economy ??= { days: [] }).days;
  let d = days.at(-1);
  if (!d || d.day !== key) {
    d = { day: key, crownIn: {}, crownOut: {} };
    days.push(d);
    if (days.length > KEEP_DAYS) days.splice(0, days.length - KEEP_DAYS);
  }
  return d;
}

/** Entrée dans le Trésor, inscrite au registre. */
export function crownIn(world: WorldDef, state: WorldState, now: number, kind: string, amount: number) {
  if (amount <= 0) return;
  state.treasury = (state.treasury ?? 0) + amount;
  const d = today(world, state, now);
  d.crownIn[kind] = (d.crownIn[kind] ?? 0) + amount;
}

/** Sortie du Trésor, inscrite au registre (le solde doit avoir été vérifié). */
export function crownOut(world: WorldDef, state: WorldState, now: number, kind: string, amount: number) {
  if (amount <= 0) return;
  state.treasury = (state.treasury ?? 0) - amount;
  const d = today(world, state, now);
  d.crownOut[kind] = (d.crownOut[kind] ?? 0) + amount;
}

/**
 * Dépense publique payée par le Trésor (bâtiment sans propriétaire). null : la Couronne ne paie pas dans ce monde
 * (l'argent est créé, comme avant). `strict` : refus si le Trésor est trop pauvre ; sinon il paie ce qu'il peut.
 */
export function crownPay(ctx: Ctx, amount: number, kind: string, strict: boolean): number | null {
  if (!crownPays(ctx.world)) return null;
  if (amount <= 0) return 0;
  const have = ctx.state.treasury ?? 0;
  if (have < amount && strict) throw new RuleError('👑 Les caisses de la Couronne sont vides : le Roi ne peut pas payer pour l’instant. Reviens plus tard.');
  const paid = Math.min(have, amount);
  crownOut(ctx.world, ctx.state, ctx.now, kind, paid);
  return paid;
}

/** Ce que le Trésor peut payer (null : la Couronne ne paie pas dans ce monde). */
export const crownPurse = (ctx: Ctx): number | null => (crownPays(ctx.world) ? (ctx.state.treasury ?? 0) : null);

/** Argent dans les bourses des joueurs (monnaie du Royaume). */
export function moneySupply(world: WorldDef, state: WorldState): number {
  const cur = world.economy?.currency;
  if (!cur) return 0;
  return Object.values(state.players).reduce((s, p) => s + Math.max(0, p.stats[cur] ?? 0), 0);
}

export const activePlayers = (state: WorldState, now: number): Id[] => Object.entries(state.players).filter(([, p]) => (p.lastActiveAt ?? 0) > now - DAY).map(([id]) => id);

// ---------------------------------------------------------------------------
// La Monnaie : la frappe consomme du métal ; la presse peut casser
// ---------------------------------------------------------------------------

const coffer = (state: WorldState, m: MintDef) => (state.inventories[`${m.building}/${m.inventory}`] ??= {});
export const pressBroken = (state: WorldState) => !!state.economy?.press;

/** Écus que le métal du coffre permet de frapper (sans rien consommer). */
export function mintCapacity(world: WorldDef, state: WorldState): number {
  const m = world.economy?.mint;
  if (!m) return Infinity;
  const stock = { ...coffer(state, m) };
  let coins = 0;
  for (const r of m.recipes) {
    while (r.coins > 0 && Object.entries(r.inputs).every(([i, q]) => (stock[i] ?? 0) >= q)) {
      for (const [i, q] of Object.entries(r.inputs)) stock[i]! -= q;
      coins += r.coins;
      if (coins > 1e9) return coins;
    }
  }
  return coins;
}

/**
 * Frappe jusqu'à `want` écus dans le Trésor : sans Monnaie, librement ; avec, autant que le métal du coffre le
 * permet (par fournées entières, la dernière peut dépasser un peu), rien si la presse est cassée. Renvoie la frappe.
 */
export function mintCoins(world: WorldDef, state: WorldState, now: number, want: number, kind = 'frappe'): number {
  if (want <= 0) return 0;
  const m = world.economy?.mint;
  if (!m) {
    crownIn(world, state, now, kind, want);
    return want;
  }
  if (pressBroken(state)) return 0;
  const stock = coffer(state, m);
  let coins = 0;
  for (const r of m.recipes) {
    while (coins < want && r.coins > 0 && Object.entries(r.inputs).every(([i, q]) => (stock[i] ?? 0) >= q)) {
      for (const [i, q] of Object.entries(r.inputs)) {
        stock[i] = (stock[i] ?? 0) - q;
        if (!stock[i]) delete stock[i];
      }
      coins += r.coins;
    }
  }
  crownIn(world, state, now, kind, coins);
  return coins;
}

/** La presse casse : plus de frappe jusqu'à sa réparation par les habitants. */
export function breakPress(world: WorldDef, state: WorldState, now: number, events: EngineEvent[]): boolean {
  const m = world.economy?.mint;
  if (!m || pressBroken(state)) return false;
  (state.economy ??= { days: [] }).press = { brokenAt: now, progress: {}, contributors: {} };
  const b = world.buildings.find((x) => x.id === m.building);
  const need = Object.entries(m.repair).map(([i, q]) => `${q} ${itemName(world, i)}`).join(', ');
  events.push({ type: 'announce', text: `⚠️ **La presse de la Couronne est cassée !** Plus une pièce ne sera frappée tant qu’elle ne sera pas réparée. Apportez-lui ${need}${b ? ` (${b.name} › Monnaie royale)` : ''}.`, source: 'Monnaie royale' });
  return true;
}

export function renderMint(env: KitEnv, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const e = ctx.world.economy;
  if (!e) return [box('### 🏛️ La Monnaie royale\n*Ce monde n’a pas d’économie de la Couronne (Objets & règles › Règles).*', accent)];
  const m = e.mint;
  const d = today(ctx.world, ctx.state, ctx.now);
  const c = (n: number) => money(ctx, e.currency, n);
  const lines = [
    '### 🏛️ La Monnaie royale',
    `👑 **Trésor de la Couronne : ${c(ctx.state.treasury ?? 0)}**`,
    `-# La Couronne frappe chaque jour${(ctx.state.decrees?.rates.mintPerActive ?? e.mintPerActive) ? ` ${c(ctx.state.decrees?.rates.mintPerActive ?? e.mintPerActive ?? 0)} par habitant actif` : ''}${m ? ', autant que le métal du coffre le permet' : ''}. Elle paie les commandes, les rachats et la paie des lieux publics, et encaisse leurs ventes et les impôts.`,
    `-# Frappé aujourd’hui : ${c(d.crownIn.frappe ?? 0)}`,
  ];
  const out: RTopLevel[] = [];
  if (m) {
    const stock = coffer(ctx.state, m);
    lines.push('', `**⚒️ Coffre de la Monnaie** — de quoi frapper **${c(mintCapacity(ctx.world, ctx.state))}**`);
    // Ce que vaut chaque métal à la frappe, et combien il y en a dans le coffre.
    for (const r of m.recipes.slice(0, 15)) {
      const parts = Object.entries(r.inputs);
      const have = parts.map(([i]) => stock[i] ?? 0);
      lines.push(`${parts.map(([i, q]) => `${q > 1 ? `${q} ` : ''}${itemName(ctx.world, i)}`).join(' + ')} → **${c(r.coins)}**${parts.length === 1 ? ` · dans le coffre : ${have[0]}` : ''}`);
    }
    const press = ctx.state.economy?.press;
    if (press) {
      lines.push('', '### ⚠️ La presse est cassée !', 'Plus une pièce ne sort de la Monnaie. Apportez de quoi la réparer :');
      for (const [i, q] of Object.entries(m.repair)) lines.push(`${(press.progress[i] ?? 0) >= q ? '✅' : '▫️'} ${itemName(ctx.world, i)} : **${press.progress[i] ?? 0}/${q}** (tu en as ${ctx.player.items[i] ?? 0})`);
      const best = Object.entries(press.contributors).sort((a, z) => z[1] - a[1]).slice(0, 3);
      if (best.length) lines.push(`-# Merci à ${best.map(([p, n]) => `${nameOf(ctx, p)} (${n})`).join(', ')}`);
      out.push(box(lines.join('\n'), 0xf05252));
      const can = Object.entries(m.repair).filter(([i, q]) => (press.progress[i] ?? 0) < q && (ctx.player.items[i] ?? 0) > 0);
      if (can.length) out.push(select(env.id('repair'), '🔧 Livrer pour réparer la presse…', can.map(([i, q]) => itemOption(ctx, i, `il en manque ${q - (press.progress[i] ?? 0)} · tu en as ${ctx.player.items[i] ?? 0}`))));
      return out;
    }
    lines.push('', '✅ La presse tourne.');
  }
  return [box(lines.join('\n'), accent)];
}

export function handleMint(env: KitEnv, verb: string, values: string[]): { notice?: string } {
  const { ctx } = env;
  const m = ctx.world.economy?.mint;
  const press = ctx.state.economy?.press;
  if (verb !== 'repair') return {};
  if (!m || !press) throw new RuleError('La presse tourne : rien à réparer.');
  const item = values[0] ?? '';
  const need = (m.repair[item] ?? 0) - (press.progress[item] ?? 0);
  const n = Math.min(need, ctx.player.items[item] ?? 0);
  if (n <= 0) throw new RuleError(need <= 0 ? 'Il n’en faut plus.' : `Il te faut ${itemName(ctx.world, item)}.`);
  applyAction(ctx, { type: 'item.take', item, qty: n });
  press.progress[item] = (press.progress[item] ?? 0) + n;
  press.contributors[ctx.playerId] = (press.contributors[ctx.playerId] ?? 0) + n;
  for (let i = 0; i < Math.min(n, 200); i++) for (const a of m.repairRewards ?? []) applyAction(ctx, a);
  questTag(ctx, 'mint:repair', n);
  let note = `🔧 Tu livres ${n} × ${itemName(ctx.world, item)} pour la presse.`;
  if (Object.entries(m.repair).every(([i, q]) => (press.progress[i] ?? 0) >= q)) {
    delete ctx.state.economy!.press;
    questTag(ctx, 'mint:repaired');
    const best = Object.entries(press.contributors).sort((a, z) => z[1] - a[1]).slice(0, 3).map(([p]) => nameOf(ctx, p));
    ctx.events.push({ type: 'announce', text: `🏛️ **La presse de la Couronne est réparée !** La Monnaie frappe de nouveau. Merci à ${best.join(', ')}.`, source: 'Monnaie royale' });
    note += ' 🎉 La presse est réparée, la Monnaie frappe de nouveau !';
  }
  return { notice: note };
}

/**
 * Horloge : Trésor de départ ; au changement de jour, relevé de la veille, frappe pour les habitants actifs,
 * impôt sur la fortune.
 */
export function tickEconomy(world: WorldDef, state: WorldState, now: number, events: EngineEvent[], random: () => number = Math.random) {
  const e = world.economy;
  if (!e) return;
  const eco = (state.economy ??= { days: [] });
  if (!eco.started) {
    eco.started = now;
    if (e.startTreasury) crownIn(world, state, now, 'départ', e.startTreasury);
  }
  const key = dayKey(now, tzOf(world));
  const last = eco.days.at(-1);
  if (last && last.day === key) return;
  // Nouveau jour : on clôt la veille (masse monétaire, actifs), puis frappe et impôt sur la fortune.
  if (last) {
    last.money = moneySupply(world, state);
    last.treasury = state.treasury ?? 0;
    last.actives = activePlayers(state, now).length;
  }
  today(world, state, now);
  const actives = activePlayers(state, now);
  // Taux du jour : décrets du Roi, sinon ceux du monde.
  const r = state.decrees?.rates ?? {};
  // La presse casse parfois (avant la frappe du jour).
  if (e.mint?.breakChance && random() < e.mint.breakChance) breakPress(world, state, now, events);
  const perActive = r.mintPerActive ?? e.mintPerActive ?? 0;
  if (perActive && actives.length) mintCoins(world, state, now, perActive * actives.length);
  const wealth = { above: r.wealthAbove ?? e.wealthTax?.above ?? 0, percent: r.wealthPercent ?? e.wealthTax?.percent ?? 0 };
  if (wealth.percent > 0) {
    for (const [id, p] of Object.entries(state.players)) {
      const over = (p.stats[e.currency] ?? 0) - wealth.above;
      const tax = over > 0 ? Math.floor((over * wealth.percent) / 100) : 0;
      if (tax <= 0) continue;
      p.stats[e.currency] = (p.stats[e.currency] ?? 0) - tax;
      crownIn(world, state, now, 'fortune', tax);
      events.push({ type: 'player.dm', player: id, text: `👑 Impôt sur la fortune : −${tax} (${wealth.percent} % de ce qui dépasse ${wealth.above} dans ta bourse), versé au Trésor de la Couronne.` });
    }
  }
}
