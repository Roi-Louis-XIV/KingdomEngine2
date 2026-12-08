/**
 * Gazette du Royaume (world.gazette).
 * Le moteur note au fil de la journée les annonces publiques (nouvelles) et ce que fait chaque joueur
 * (repères de quête : livrer, explorer, vendre…). Chaque jour à l'heure dite, l'horloge rédige l'édition,
 * l'émet (événement « gazette », publié par le bot dans le salon de la gazette) et repart de zéro.
 */
import type { GazetteDef, Id, WorldDef } from './model.ts';
import type { GazetteState, WorldState } from './state.ts';
import type { Ctx, EngineEvent } from './rules.ts';
import { zoned } from './clock.ts';

const MAX_NEWS = 60;

export const gazetteOn = (w: WorldDef) => !!w.gazette && w.gazette.enabled !== false;
const gz = (state: WorldState, now: number): GazetteState => (state.gazette ??= { since: now, news: [], acts: {}, names: {} });

/** Famille d'un repère de quête, pour les « habitants à l'honneur ». */
function family(tag: string): string | undefined {
  // Un seul repère par geste : « map:explore » et pas aussi « map:explore:<terrain> » (sinon tout compte double).
  if (tag === 'map:deliver' || tag === 'upgrade:deliver' || tag === 'contract:deliver') return 'build';
  if (tag === 'expedition:start') return 'explore';
  if (tag.startsWith('expedition:done:') || tag === 'map:spot') return 'found';
  if (tag === 'map:explore') return 'land';
  if (tag === 'map:investigate') return 'search';
  if (tag === 'spot:gather') return 'gather';
  if (tag === 'stall:sell' || tag === 'ad:fill') return 'trade';
  if (tag === 'contract:done') return 'contract';
  if (tag === 'quest:done') return 'quest';
  if (tag === 'combat:win' || tag === 'duel:win') return 'fight';
  if (tag.startsWith('activity:') || tag.startsWith('production:') || tag.startsWith('cook:')) return 'work';
  return undefined;
}

/** Appelé par questTag : compte ce que fait le joueur (même sans quête en cours). */
export function gazetteAct(ctx: Ctx, tag: string, amount: number) {
  if (!gazetteOn(ctx.world) || ctx.playerId.startsWith('__')) return;
  const f = family(tag);
  if (!f || amount <= 0) return;
  const g = gz(ctx.state, ctx.now);
  const a = (g.acts[ctx.playerId] ??= {});
  a[f] = (a[f] ?? 0) + amount;
  const name = Object.values(ctx.state.sessions).find((s) => s.player === ctx.playerId && s.name)?.name;
  if (name) g.names[ctx.playerId] = name;
}

/** Appelé après chaque transaction validée : les annonces publiques deviennent les nouvelles du jour. */
export function gazetteNews(world: WorldDef, state: WorldState, events: EngineEvent[], now: number) {
  if (!gazetteOn(world)) return;
  const texts = events.filter((e): e is Extract<EngineEvent, { type: 'announce' }> => e.type === 'announce').map((e) => e.text.trim());
  if (!texts.length) return;
  const g = gz(state, now);
  for (const text of texts) if (text && !g.news.some((n) => n.text === text)) g.news.push({ at: now, text });
  if (g.news.length > MAX_NEWS) g.news.splice(0, g.news.length - MAX_NEWS);
}

const DAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
export function dayKey(now: number, tz: string): string {
  const z = zoned(now, tz);
  return `${z.y}-${String(z.m).padStart(2, '0')}-${String(z.d).padStart(2, '0')}`;
}
function frenchDate(now: number, tz: string): string {
  const z = zoned(now, tz);
  return `${DAYS[z.dow]} ${z.d === 1 ? '1er' : z.d} ${MONTHS[z.m - 1]} ${z.y}`;
}

const HONOURS: { key: string; emoji: string; title: string; unit: (n: number) => string }[] = [
  { key: 'build', emoji: '🔨', title: 'Bâtisseur du jour', unit: (n) => `${n} matériau${n > 1 ? 'x' : ''} livré${n > 1 ? 's' : ''} aux chantiers et commandes` },
  { key: 'explore', emoji: '🧭', title: 'Explorateur du jour', unit: (n) => `${n} expédition${n > 1 ? 's' : ''}` },
  { key: 'found', emoji: '🏁', title: 'Découvreur du jour', unit: (n) => `${n} lieu${n > 1 ? 'x' : ''} atteint${n > 1 ? 's' : ''} ou découvert${n > 1 ? 's' : ''}` },
  { key: 'land', emoji: '🗺️', title: 'Arpenteur du jour', unit: (n) => `${n} lieu${n > 1 ? 'x' : ''} parcouru${n > 1 ? 's' : ''} pour la première fois` },
  { key: 'search', emoji: '🔎', title: 'Fouilleur du jour', unit: (n) => `${n} fouille${n > 1 ? 's' : ''}` },
  { key: 'gather', emoji: '🧺', title: 'Récolteur du jour', unit: (n) => `${n} récolte${n > 1 ? 's' : ''}` },
  { key: 'trade', emoji: '🏪', title: 'Marchand du jour', unit: (n) => `${n} objet${n > 1 ? 's' : ''} vendu${n > 1 ? 's' : ''}` },
  { key: 'contract', emoji: '📜', title: 'Fournisseur du jour', unit: (n) => `${n} commande${n > 1 ? 's' : ''} remplie${n > 1 ? 's' : ''}` },
  { key: 'quest', emoji: '🎯', title: 'Aventurier du jour', unit: (n) => `${n} quête${n > 1 ? 's' : ''} réussie${n > 1 ? 's' : ''}` },
  { key: 'fight', emoji: '⚔️', title: 'Bretteur du jour', unit: (n) => `${n} victoire${n > 1 ? 's' : ''}` },
  { key: 'work', emoji: '⚒️', title: 'Travailleur du jour', unit: (n) => `${n} travau${n > 1 ? 'x' : ''}` },
];

/** L'édition à partir de ce qui a été noté (null : rien à raconter). */
export function composeGazette(world: WorldDef, state: WorldState, now: number, tz: string, force = false): string | null {
  const def: GazetteDef = world.gazette ?? {};
  const g = state.gazette;
  const news = g?.news ?? [];
  const acts = g?.acts ?? {};
  const active = Object.keys(acts).filter((p) => Object.values(acts[p]!).some((n) => n > 0));
  if (!force && def.skipQuiet !== false && !news.length && !active.length) return null;
  const name = (p: Id) => g?.names[p] ?? 'Un habitant';
  const date = frenchDate(now, tz);
  const out: string[] = [`# ${def.title ?? '📰 La Gazette du Royaume'}`, `-# Édition du ${date}`];
  if (def.intro) out.push('', def.intro.replace(/\{date\}/g, date));
  out.push('', '## 📣 Les nouvelles du jour');
  if (news.length) {
    const shown = news.slice(-12);
    out.push(...shown.map((n) => `- ${n.text.replace(/\n+/g, ' ')}`));
    if (news.length > shown.length) out.push(`-# … et ${news.length - shown.length} autre(s) nouvelle(s).`);
  } else out.push('*Journée calme dans le Royaume : pas de grande nouvelle.*');
  const honours: string[] = [];
  for (const h of HONOURS) {
    const best = active.map((p) => ({ p, n: acts[p]![h.key] ?? 0 })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n || name(a.p).localeCompare(name(b.p)));
    if (best[0]) honours.push(`- ${h.emoji} **${h.title}** : ${name(best[0].p)} (${h.unit(best[0].n)})${best[1] ? `, suivi de ${name(best[1].p)}` : ''}`);
  }
  if (honours.length) out.push('', '## 🏅 Les habitants à l’honneur', ...honours);
  const sum = (k: string) => active.reduce((s, p) => s + (acts[p]![k] ?? 0), 0);
  const figures = [
    active.length ? `${active.length} habitant${active.length > 1 ? 's' : ''} actif${active.length > 1 ? 's' : ''}` : 'aucun habitant à l’ouvrage',
    sum('quest') ? `${sum('quest')} quête${sum('quest') > 1 ? 's' : ''} réussie${sum('quest') > 1 ? 's' : ''}` : '',
    sum('build') ? `${sum('build')} matériaux livrés` : '',
    sum('contract') ? `${sum('contract')} commande${sum('contract') > 1 ? 's' : ''} remplie${sum('contract') > 1 ? 's' : ''}` : '',
    g?.sales ? `${g.sales} pièces échangées entre habitants` : '',
    g?.taxes ? `${g.taxes} pièces d’impôt pour le Roi` : '',
    state.economy?.days.at(-1)?.crownIn.frappe ? `${state.economy.days.at(-1)!.crownIn.frappe} pièces frappées par la Monnaie` : '',
    state.economy?.press ? '⚠️ la presse de la Couronne est cassée' : '',
    state.treasury ? `trésor de la Couronne : ${state.treasury} pièces` : '',
  ].filter(Boolean);
  out.push('', '## 📊 Le Royaume en chiffres', figures.join(' · '));
  const lords = Object.entries(state.lords ?? {});
  if (lords.length) out.push('', '## 👑 Les propriétaires', lords.map(([b, l]) => `${l.name} (${world.buildings.find((x) => x.id === b)?.name ?? b})`).join(' · '));
  if (def.outro) out.push('', def.outro.replace(/\{date\}/g, date));
  if (state.king) out.push(`-# 👑 Sous le règne de Sa Majesté ${state.king.name}`);
  return out.join('\n');
}

/**
 * Horloge : l'édition du jour une fois l'heure passée. Renvoie le texte publié (ou null).
 * `force` : publication immédiate (bouton du Studio), même un jour calme.
 */
export function tickGazette(world: WorldDef, state: WorldState, now: number, tz: string, events: EngineEvent[], force = false): string | null {
  if (!gazetteOn(world)) return null;
  const g = gz(state, now);
  const today = dayKey(now, tz);
  if (!force) {
    const z = zoned(now, tz);
    if (g.lastDay === today || z.h * 60 + z.mi < (world.gazette?.hour ?? 20) * 60 + (world.gazette?.minute ?? 0)) return null;
  }
  const text = composeGazette(world, state, now, tz, force);
  state.gazette = { since: now, lastDay: force ? g.lastDay : today, lastAt: text ? now : g.lastAt, news: [], acts: {}, names: { ...g.names } };
  if (text) events.push({ type: 'gazette', text, channel: world.gazette?.channel ?? 'la-gazette-du-royaume' });
  return text;
}
