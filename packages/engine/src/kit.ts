/** Petits outils partagés par les écrans d'échange (commandes, annonces, seigneurie). */
import type { Id } from './model.ts';
import type { RButton, RSelectOption, RTopLevel } from './components.ts';
import type { ModalRequest } from './map.ts';
import { type Ctx, RuleError, findItem } from './rules.ts';

export interface KitEnv {
  ctx: Ctx;
  id(verb: string, arg?: string): string;
  local<T extends object>(init: () => T): T;
}

export const button = (customId: string, label: string, style: RButton['style'] = 'secondary', emoji?: string, disabled?: boolean): RButton => ({
  type: 'button',
  customId,
  label: label.slice(0, 80),
  style,
  emoji,
  ...(disabled ? { disabled } : {}),
});

export const select = (customId: string, placeholder: string, options: RSelectOption[]): RTopLevel => ({
  type: 'row',
  items: [{ type: 'select', customId, placeholder: placeholder.slice(0, 150), options: options.slice(0, 25).map((o) => ({ ...o, label: o.label.slice(0, 100), ...(o.description ? { description: o.description.slice(0, 100) } : {}) })) }],
});

export const box = (content: string, accent?: number): RTopLevel => ({ type: 'container', accent, children: [{ type: 'text', content: content.slice(0, 3500) }] });

/** Nom de la monnaie (unité de la statistique). */
export function currencyName(ctx: Ctx, currency: Id): string {
  const st = ctx.world.stats.find((s) => s.id === currency);
  return st?.unit ?? st?.name.toLowerCase() ?? currency;
}
export const money = (ctx: Ctx, currency: Id, n: number) => `${n} ${currencyName(ctx, currency)}`;

/** Nom affiché d'un joueur (celui de sa session Discord). */
export const nameOf = (ctx: Ctx, player: Id = ctx.playerId) => Object.values(ctx.state.sessions).find((s) => s.player === player && s.name)?.name ?? ctx.state.gazette?.names[player] ?? 'Un habitant';

/** Fenêtre de saisie d'un nombre. */
export function numberModal(verb: string, title: string, label: string, max: number, value: number): { modal: ModalRequest } {
  return { modal: { verb, title: title.slice(0, 45), fields: [{ id: 'n', label: label.slice(0, 45), style: 'short', min: 1, max: Math.max(1, String(max).length), required: true, value: String(Math.max(1, Math.min(value, max))) }] } };
}

export function readNumber(raw: string | undefined, max: number): number {
  const t = (raw ?? '').replace(/\s/g, '');
  if (!/^\d+$/.test(t)) throw new RuleError('⚠️ Écris un nombre entier (par exemple 12).');
  const n = Number(t);
  if (n < 1) throw new RuleError('⚠️ Il faut au moins 1.');
  if (n > max) throw new RuleError(`⚠️ C’est trop : ${max} au maximum.`);
  return n;
}

export const itemOption = (ctx: Ctx, item: Id, description?: string, value = item): RSelectOption => {
  const d = findItem(ctx.world, item);
  return { label: d?.name ?? item, value, emoji: d?.emoji, ...(description ? { description } : {}) };
};

/** Durée lisible : « 1 h 05 », « 12 min », « 2 j ». */
export function duration(ms: number): string {
  const min = Math.max(1, Math.ceil(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h${min % 60 ? ` ${String(min % 60).padStart(2, '0')}` : ''}`;
  return `${Math.round(h / 24)} j`;
}

/** Identifiant court et unique dans l'état du monde. */
export function nextId(ctx: Ctx, prefix: string): Id {
  ctx.state.seq = (ctx.state.seq ?? 0) + 1;
  return `${prefix}${ctx.state.seq}`;
}

/** Contexte d'un autre joueur (pour lui verser ou lui prendre). */
export const ctxFor = (ctx: Ctx, player: Id): Ctx => (player === ctx.playerId ? ctx : { ...ctx, playerId: player, player: ctx.state.players[player]!, changes: [], notes: [] });
