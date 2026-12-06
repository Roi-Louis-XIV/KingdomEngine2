/**
 * Réserves des lieux lointains (Louis, 6 décembre au soir) : un lieu découvert au loin, ou le but d'une expédition,
 * a une réserve commune et limitée, tirée une fois pour toutes. Ce qu'un joueur emporte n'y est plus pour les autres,
 * et des pillards qui rôdent en emportent une partie avec le temps (`WildDef.pillage`). On peut recroiser le lieu dans
 * une autre expédition : il reste ce que personne n'a pris.
 *
 * Les pillards sont comptés à la lecture (pas besoin de l'horloge) : depuis le dernier passage, autant de fois
 * `percent` % que de périodes écoulées.
 */
import type { Id, LootDef } from './model.ts';
import type { StockState } from './state.ts';
import { type Ctx, applyAction, itemName } from './rules.ts';

const HOUR = 3_600_000;

/** Crée la réserve d'un lieu la première fois (rien si elle existe déjà ou si le lieu n'en a pas). */
export function ensureStock(ctx: Ctx, key: string, lines: LootDef[] | undefined, random: () => number): StockState | undefined {
  const ws = (ctx.state.map ??= {});
  const have = ws.stocks?.[key];
  if (have) return readStock(ctx, key);
  if (!lines?.length) return undefined;
  const items: Record<Id, number> = {};
  for (const l of lines) {
    if (random() * 100 >= l.chance) continue;
    const qty = l.min + Math.floor(random() * (l.max - l.min + 1));
    if (qty > 0) items[l.item] = (items[l.item] ?? 0) + qty;
  }
  return ((ws.stocks ??= {})[key] = { items, at: ctx.now, checked: ctx.now });
}

/** La réserve d'un lieu, après le passage des pillards depuis la dernière fois. */
export function readStock(ctx: Ctx, key: string): StockState | undefined {
  const st = ctx.state.map?.stocks?.[key];
  if (!st) return undefined;
  const pillage = ctx.world.map?.wild?.pillage;
  if (pillage && pillage.everyHours > 0 && pillage.percent > 0) {
    const period = pillage.everyHours * HOUR;
    const n = Math.floor((ctx.now - st.checked) / period);
    if (n > 0) {
      let lost = 0;
      for (let i = 0; i < Math.min(n, 50); i++)
        for (const [item, q] of Object.entries(st.items)) {
          if (q <= 0) continue;
          const take = Math.min(q, Math.max(1, Math.round((q * pillage.percent) / 100)));
          st.items[item] = q - take;
          lost += take;
        }
      for (const [item, q] of Object.entries(st.items)) if (q <= 0) delete st.items[item];
      st.checked += n * period;
      if (lost) st.pillaged = (st.pillaged ?? 0) + lost;
    }
  }
  return st;
}

/** Prend jusqu'à `qty` d'un objet de la réserve ; renvoie ce qui a été pris (sans le donner). */
export function takeFromStock(ctx: Ctx, key: string, item: Id, qty: number): number {
  const st = readStock(ctx, key);
  if (!st) return qty;
  const have = st.items[item] ?? 0;
  const got = Math.min(have, Math.max(0, qty));
  if (got >= have) delete st.items[item];
  else st.items[item] = have - got;
  return got;
}

/** Un joueur arrive : il emporte la moitié (arrondie au-dessus) de ce qui reste de chaque objet. */
export function takeHalf(ctx: Ctx, key: string): number {
  const st = readStock(ctx, key);
  if (!st) return 0;
  let n = 0;
  for (const [item, q] of Object.entries(st.items)) {
    const got = takeFromStock(ctx, key, item, Math.ceil(q / 2));
    if (got > 0) {
      applyAction(ctx, { type: 'item.give', item, qty: got });
      n += got;
    }
  }
  return n;
}

/** « Il reste : … » ; ce que les pillards ont emporté ; « tout a été pris ». */
export function stockLine(ctx: Ctx, key: string): string {
  const st = readStock(ctx, key);
  if (!st) return '';
  const left = Object.entries(st.items).filter(([, q]) => q > 0);
  const pillaged = st.pillaged ? `\n-# 🏴 Des pillards sont passés par là : ils ont emporté ${st.pillaged} objet${st.pillaged > 1 ? 's' : ''}.` : '';
  if (!left.length) return `🕳️ *Il ne reste rien à prendre : tout a été emporté.*${pillaged}`;
  return `📦 **Il reste :** ${left.map(([item, q]) => `${itemName(ctx.world, item)} ×${q}`).join(' · ')}${pillaged}`;
}
