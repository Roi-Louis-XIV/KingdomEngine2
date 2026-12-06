/**
 * Widgets : blocs prêts à l'emploi qui affichent et pilotent un module générique
 * (boutique, production, stocks, rachat, dialogue, dés, état du joueur).
 * Chaque widget = un rendu + un gestionnaire d'interactions.
 */
import type { Action, ActivityDef, ActivityModule, Id, ItemDef, ShopOffer, WidgetDef, ProductionModule, Recipe, BuybackModule } from './model.ts';
import type { RButton, RContainer, RSelect, RSelectOption, RTopLevel, RText } from './components.ts';
import type { SessionState } from './state.ts';
import { scopeKey } from './state.ts';
import {
  type Ctx,
  RuleError,
  activeModifiers,
  applyAction,
  describeChanges,
  evaluate,
  findItem,
  findModifier,
  findModule,
  findStat,
  findJob,
  inventoryOf,
  itemName,
  jobProgress,
  pickText,
  contributeObjective,
  activeLevels,
  levelEffects,
  levelLine,
  levelTooLow,
  levelDef,
  levelSpeed,
  buildingLevel,
  bagLoad,
  bagCapacity,
  inventoryMax,
  jobXpFor,
} from './rules.ts';
import { renderDiceDuel, renderDiceDuelLive, handleDiceDuel } from './diceduel.ts';
import { renderTrade, handleTrade } from './trade.ts';
import { produceOf, spotOfBuilding } from './spots.ts';
import { handleNav, renderNav } from './nav.ts';
import { handleExpedition, renderExpedition } from './expedition.ts';
import { renderMap, handleMap, renderBook, handleBook, type ModalRequest } from './map.ts';
import { renderUpgrade, handleUpgrade, renderRecipesBook, handleRecipesBook } from './upgrade.ts';
import { renderStalls, handleStalls } from './stalls.ts';
import { renderContracts, handleContracts } from './contracts.ts';
import { renderAds, handleAds } from './ads.ts';
import { renderMint, handleMint } from './economy.ts';
import { renderThrone, handleThrone } from './crown.ts';
import { renderLordship, handleLordship, lordIncome, ownerPay, ownedLine, ownedSummary } from './lords.ts';
import { STARS, abandonQuest, acceptQuest, claimQuest, claimQuestDetail, claimRoyal, royalOpen, royalUnclaimed, currentOffers, findQuest, nextLevel, questDeliver, questLevel, questTag, rerollOffers, stepDone, stepTarget } from './quests.ts';
import type { QuestDef } from './model.ts';
import { equipmentTotals, handleCombat, renderCombat, renderCombatSummary } from './combat.ts';

export interface WidgetEnv {
  ctx: Ctx;
  session: SessionState;
  screenId: Id;
  path: string;
  /** customId d'une interaction de ce widget. */
  id(verb: string, arg?: string): string;
  /** État d'interface persistant (partagé entre écrans). */
  ui<T extends object>(key: string, init: () => T): T;
  /** État d'interface réinitialisé à chaque entrée dans l'écran. */
  local<T extends object>(init: () => T): T;
  /** Demande un rafraîchissement automatique à cet instant (minuteurs). */
  wake(at: number): void;
  random(): number;
}

export interface HandleResult {
  goto?: Id;
  notice?: string;
  /** Demande de saisie de texte : le bot ouvre une fenêtre, la réponse revient au widget (verbe `modal.verb`). */
  modal?: ModalRequest;
}

// ---------------------------------------------------------------------------
// Aides d'affichage
// ---------------------------------------------------------------------------

export const text = (content: string): RText => ({ type: 'text', content });
export const box = (content: string, accent?: number): RContainer => ({
  type: 'container',
  accent,
  children: [text(content)],
});
const button = (customId: string, label: string, style: RButton['style'] = 'secondary', emoji?: string): RButton => ({
  type: 'button',
  customId,
  label,
  style,
  emoji,
});
const select = (customId: string, placeholder: string, options: RSelectOption[]): RSelect => ({
  type: 'select',
  customId,
  placeholder,
  options: options.slice(0, 25),
});
const rowOf = (items: RButton[]): RTopLevel[] => {
  const rows: RTopLevel[] = [];
  for (let i = 0; i < items.length; i += 5) rows.push({ type: 'row', items: items.slice(i, i + 5) });
  return rows;
};

export function money(ctx: Ctx, stat: Id, amount: number): string {
  const def = findStat(ctx.world, stat);
  return `${amount} ${def?.unit ?? def?.name ?? ''}`.trim();
}

const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const gauge = (value: number, max: number) => {
  const filled = Math.max(0, Math.min(10, Math.floor((value / max) * 10)));
  return '█'.repeat(filled) + '░'.repeat(10 - filled);
};

/** « ⚡ +5 énergie · 🍺 +10 alcoolémie · ✨ Bonus (10 min) » */
export function effectsLine(ctx: Ctx, effects: Action[]): string {
  const parts: string[] = [];
  for (const e of effects) {
    if (e.type === 'stat.add') {
      const def = findStat(ctx.world, e.stat);
      parts.push(`${def?.emoji ?? ''} ${e.amount >= 0 ? '+' : ''}${e.amount} ${def?.unit ?? (def?.name ?? e.stat).toLowerCase()}`.trim());
    } else if (e.type === 'modifier.apply') {
      const m = findModifier(ctx.world, e.modifier);
      parts.push(`${m?.emoji ?? '✨'} ${m?.name ?? e.modifier} (${Math.round(e.durationSec / 60)} min)`);
    } else if (e.type === 'item.give') {
      parts.push(`🎁 ${itemName(ctx.world, e.item)} ×${e.qty}`);
    } else if (e.type === 'item.take') {
      parts.push(`−${e.qty} ${itemName(ctx.world, e.item)}`);
    }
  }
  return parts.join(' · ') || 'Aucun effet';
}

const offerModifier = (o: ShopOffer): Id | undefined =>
  o.highlightModifier ?? o.effects.find((e): e is Extract<Action, { type: 'modifier.apply' }> => e.type === 'modifier.apply')?.modifier;

/** Urgence d'une réserve : 0 = prioritaire, 1 = faible, 2 = suffisante. */
export function urgency(qty: number, target: number): 0 | 1 | 2 {
  const ratio = qty / Math.max(1, target);
  return qty === 0 || ratio <= 0.25 ? 0 : ratio <= 0.5 ? 1 : 2;
}
const URGENCY_MARK = ['🔴', '🟠', '🟢'] as const;

export function buybackUnitPrice(m: BuybackModule, base: number, qty: number, target: number): number {
  const ratio = qty / Math.max(1, target);
  let factor = m.aboveFactor;
  if (qty === 0) factor = m.emptyFactor;
  else {
    for (const tier of m.tiers) {
      if (ratio <= tier.maxRatio) {
        factor = tier.factor;
        break;
      }
    }
  }
  return Math.max(1, Math.round(base * factor));
}

/** Chaque unité livrée est tarifée selon la réserve au moment de son entrée. */
export function buybackQuote(m: BuybackModule, item: Id, stock: number, qty: number, target: number): number {
  const base = m.prices[item] ?? 0;
  let total = 0;
  for (let i = 0; i < qty; i++) total += buybackUnitPrice(m, base, stock + i, target);
  return total;
}

function targetOf(ctx: Ctx, inventory: Id, item: Id): number {
  return findModule(ctx.building, inventory, 'inventory').targets[item] ?? 0;
}

function requireJob(ctx: Ctx, job: Id | undefined) {
  if (job && !ctx.player.activeJobs.includes(job))
    throw new RuleError(`🔒 Métier ${findJob(ctx.world, job)?.name ?? job} requis.`, ctx.building.homeScreen);
}

// ---------------------------------------------------------------------------
// Rendu
// ---------------------------------------------------------------------------

export function renderWidget(env: WidgetEnv, w: WidgetDef): RTopLevel[] {
  const { ctx } = env;
  const p = ctx.player;
  switch (w.kind) {
    case 'player.status': {
      const lines = [`### ${w.title ?? '👤 Votre état'}`];
      for (const id of w.stats) {
        const def = findStat(ctx.world, id);
        if (!def) continue;
        const v = p.stats[id] ?? def.initial;
        let line = `${def.emoji ?? ''} **${def.name} :** ${def.kind === 'currency' ? money(ctx, id, v) : v}`.trim();
        if (def.max !== undefined) line += `/${def.max}`;
        if (def.kind === 'gauge' && def.max) line += `  \`${gauge(v, def.max)}\``;
        const lvl = activeLevels(ctx.world, p).find((x) => x.stat.id === id);
        if (lvl) line += ` · ${levelLine(lvl.level).replace('\n', ' — ').replace('-# ', '')}`;
        if (def.drift && v !== (def.drift.amount < 0 ? def.min : def.max)) line += `\n-# ${driftText(def.drift)}`;
        lines.push(line);
      }
      if (w.showModifier !== false) lines.push(modifierLine(env));
      return [box(lines.join('\n'), w.accent)];
    }

    case 'player.consumables': {
      const owned = Object.entries(p.items).filter(([id, q]) => q > 0 && findItem(ctx.world, id)?.consumable);
      const out: RTopLevel[] = [];
      // Beaucoup d'objets : une ligne par consommable (plus de détail des effets), et le texte s'arrête avant la limite Discord.
      const compact = owned.length > 8;
      const cap = bagCapacity(ctx.world, p);
      const load = bagLoad(ctx.world, p);
      const bagLine = cap === Infinity ? '' : `🎒 **Sac : ${load}/${cap}**${load >= cap ? ' — plein ! Vends, livre ou jette pour faire de la place.' : load >= cap * 0.9 ? ' — presque plein' : ''}`;
      const lines = [`### ${w.title ?? '🎒 Inventaire'}${bagLine ? `\n${bagLine}` : ''}`, modifierLine(env)]
        .concat(
          owned.length
            ? compact
              ? [owned.map(([id, q]) => `**${itemName(ctx.world, id)}** ×${q}`).join(' · ')]
              : owned.map(([id, q]) => `**${itemName(ctx.world, id)}** ×${q}\n${effectsLine(ctx, findItem(ctx.world, id)!.consumable!.effects)}`)
            : [w.all ? '*Rien à consommer.*' : '*Ton inventaire est vide.*'],
        )
        .concat(w.all ? [inventoryLines(ctx)] : [])
        .join('\n\n');
      // Le message entier (fiche, boutons…) doit rester sous 4 000 caractères : l'inventaire en prend au plus 2 600.
      const MAX = 2600;
      const cut = Math.max(lines.lastIndexOf('\n', MAX), lines.lastIndexOf(' · ', MAX));
      out.push(box(lines.length > MAX ? `${lines.slice(0, cut > 0 ? cut : MAX)}\n\n-# … et d’autres objets (la liste est trop longue pour Discord).` : lines, w.accent));
      if (owned.length) {
        const st = env.local(() => ({ selected: '' as string }));
        out.push({
          type: 'row',
          items: [
            select(
              env.id('pick'),
              owned.length > 25 ? 'Choisir un objet à consommer (les 25 plus nombreux)…' : 'Choisir un objet à consommer…',
              [...owned].sort((a, b) => b[1] - a[1] || (a[0] === st.selected ? -1 : 0)).slice(0, 25).map(([id, q]) => ({
                label: findItem(ctx.world, id)!.name,
                value: id,
                emoji: findItem(ctx.world, id)!.emoji,
                description: `${q} en inventaire`,
                default: st.selected === id,
              })),
            ),
          ],
        });
        if (st.selected && (p.items[st.selected] ?? 0) > 0)
          out.push({
            type: 'row',
            items: [
              findItem(ctx.world, st.selected)?.consumable?.effects.some((e) => e.type === 'knowledge.learn')
                ? button(env.id('consume'), 'Lire ce parchemin', 'success', '📜')
                : button(env.id('consume'), 'Consommer cet objet', 'success', '🍽️'),
            ],
          });
      }
      // Sac limité : on peut jeter pour faire de la place.
      const all = Object.entries(p.items).filter(([, q]) => q > 0);
      if (cap !== Infinity && w.all && all.length)
        out.push({
          type: 'row',
          items: [
            select(
              env.id('drop'),
              '🗑️ Jeter un objet pour faire de la place…',
              [...all].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([id, q]) => ({ label: findItem(ctx.world, id)?.name ?? id, value: id, emoji: findItem(ctx.world, id)?.emoji, description: `${q} dans ton sac` })),
            ),
          ],
        });
      return out;
    }

    case 'shop.catalog': {
      const shop = findModule(ctx.building, w.shop, 'shop');
      const f = env.ui(`catalog:${shop.id}`, () => ({ category: 'Toutes', bonus: 'Tous' }));
      const out: RTopLevel[] = [];
      // Pas de « Toutes » : une catégorie à la fois, la première par défaut (sinon la liste est immense).
      const cats = shopCategories(shop);
      const filtering = w.filters !== false && cats.length > 1;
      if (!filtering) f.category = 'Toutes';
      else if (!cats.includes(f.category)) {
        // Par défaut : la première catégorie où il y a quelque chose à acheter.
        const stock = inventoryOf(ctx, shop.inventory);
        f.category = cats.find((c) => offersOf(ctx, shop).some((o) => (o.category || OTHER) === c && (stock[o.stockItem] ?? 0) > 0)) ?? cats[0]!;
      }
      if (w.filters !== false) {
        if (filtering)
          out.push({
            type: 'row',
            items: [select(env.id('cat'), '📂 Catégorie…', cats.map((c) => ({ label: c, value: c, default: c === f.category })))],
          });
        const mods = [...new Set(offersOf(ctx, shop).map(offerModifier).filter((m): m is Id => !!m))];
        if (mods.length)
          out.push({
            type: 'row',
            items: [
              select(env.id('bonus'), '✨ Filtrer par bonus…', [
                { label: 'Tous les bonus', value: 'Tous', default: f.bonus === 'Tous' },
                { label: 'Sans bonus spécial', value: 'aucun', default: f.bonus === 'aucun' },
                ...mods.map((m) => {
                  const def = findModifier(ctx.world, m);
                  return { label: def?.shortName ?? def?.name ?? m, value: m, emoji: def?.emoji, default: f.bonus === m };
                }),
              ]),
            ],
          });
      }
      const inv = inventoryOf(ctx, shop.inventory);
      const lines: string[] = [];
      const options: RSelectOption[] = [];
      for (const o of offersOf(ctx, shop)) {
        if (f.category !== 'Toutes' && (o.category || OTHER) !== f.category) continue;
        const mod = offerModifier(o);
        if (f.bonus !== 'Tous' && (mod ?? 'aucun') !== f.bonus) continue;
        const qty = inv[o.stockItem] ?? 0;
        const objectOnly = !o.effects.length && !!o.takeaway;
        const carry = objectOnly ? '' : o.takeaway ? ` · 🎒 +${money(ctx, shop.currency, o.takeaway.surcharge)}` : ' · sur place uniquement';
        const def = objectOnly ? findItem(ctx.world, o.takeaway!.item) : undefined;
        const what = !objectOnly ? effectsLine(ctx, o.effects) : def?.tool ? `🛠️ Outil · ${def.tool.maxDurability} utilisations` : def?.consumable ? `🎒 À emporter · ${effectsLine(ctx, def.consumable.effects)}` : `📦 ${def?.category ?? 'Objet'}`;
        lines.push(`**${o.emoji ?? ''} ${o.name}** — ${money(ctx, shop.currency, o.price + (objectOnly ? o.takeaway!.surcharge : 0))}${carry}\n${what}\n${qty ? '✅' : '❌'} Disponible : ${qty}`);
        if (qty) options.push({ label: o.name, value: o.id, emoji: o.emoji, description: `${money(ctx, shop.currency, o.price)} · ${qty} disponible(s)` });
      }
      out.push(box(lines.length ? lines.join('\n\n') : '*Aucun article pour ces filtres.*', w.accent));
      if (options.length) out.push({ type: 'row', items: [select(env.id('buy'), 'Choisir un article…', options)] });
      else out.push(text('⚠️ Aucun article disponible avec ces filtres.'));
      return out;
    }

    case 'shop.checkout': {
      const c = env.ui('checkout', () => ({ shop: '', offer: '', mode: '' as '' | 'place' | 'takeaway', back: '', qty: 1 }));
      const shop = c.shop ? ctx.building.modules.find((m) => m.id === c.shop && m.type === 'shop') : undefined;
      const offer = shop?.type === 'shop' ? offersOf(ctx, shop).find((o) => o.id === c.offer) : undefined;
      if (!shop || shop.type !== 'shop' || !offer) return [box('⚠️ Commande expirée.')];
      const cur = shop.currency;
      const out: RTopLevel[] = [
        box(
          [
            `## 🧾 ${offer.emoji ?? ''} ${offer.name}`,
            `**Prix de base :** ${money(ctx, cur, offer.price)}`,
            offer.effects.length || !offer.takeaway ? `**Effets :** ${effectsLine(ctx, offer.effects)}` : `**Objet :** ${itemName(ctx.world, offer.takeaway.item)}`,
            `**Bourse :** ${money(ctx, cur, p.stats[cur] ?? 0)}`,
            w.prompt ? `*${pickText(ctx, w.prompt)}*` : '',
          ]
            .filter(Boolean)
            .join('\n'),
          w.accent,
        ),
      ];
      if (!c.mode && !offer.effects.length && offer.takeaway) {
        out.push(...rowOf([button(env.id('mode', 'takeaway'), `Acheter · ${money(ctx, cur, offer.price + offer.takeaway.surcharge)}`, 'success', '🛒')]));
      } else if (!c.mode) {
        const b = [button(env.id('mode', 'place'), `🍽️ Sur place · ${money(ctx, cur, offer.price)}`, 'success')];
        if (offer.takeaway) b.push(button(env.id('mode', 'takeaway'), `🎒 À emporter · +${money(ctx, cur, offer.takeaway.surcharge)}`, 'primary'));
        out.push(...rowOf(b));
      } else {
        const unit = offer.price + (c.mode === 'takeaway' ? offer.takeaway?.surcharge ?? 0 : 0);
        const qty = Math.max(1, c.qty ?? 1);
        const total = unit * qty;
        const stock = inventoryOf(ctx, shop.inventory)[offer.stockItem] ?? 0;
        const result =
          c.mode === 'place'
            ? '⚡ Effets appliqués immédiatement'
            : `🎒 Objet reçu : **${itemName(ctx.world, offer.takeaway!.item)}**${offer.effects.length ? ' · consommable plus tard' : ''}`;
        out.push(
          box(
            `### ${c.mode === 'place' ? '🍽️ Sur place' : offer.effects.length ? '🎒 À emporter' : '🛒 Achat'}\n${result}\n**Quantité :** ${qty} · en stock : ${stock}\n**Total : ${money(ctx, cur, total)}**${qty > 1 ? ` (${money(ctx, cur, unit)} pièce)` : ''}`,
            0x37774c,
          ),
        );
        out.push(...rowOf([button(env.id('confirm'), qty > 1 ? `Confirmer l’achat ×${qty}` : 'Confirmer l’achat', 'success', '💰'), button(env.id('qtyask'), 'Quantité…', 'secondary', '✏️'), button(env.id('mode', ''), 'Changer de service')]));
      }
      out.push(...rowOf([button(env.id('cancel'), 'Annuler')]));
      return out;
    }

    case 'production.stations': {
      const prod = findModule(ctx.building, w.production, 'production');
      const stations = ctx.state.stations[scopeKey(ctx.building.id, prod.id)] ?? [];
      const st = env.local(() => ({ selected: -1 }));
      return stations.map((s, i) => {
        const recipe = s ? prod.recipes.find((r) => r.id === s.recipe) : undefined;
        const state = !s ? 'free' : ctx.now < s.endsAt ? 'cooking' : 'ready';
        const status = { free: '🟢 Libre', cooking: '🟠 En cours', ready: '✅ Prêt' }[state];
        let info = 'Aucune préparation';
        if (s) {
          info = recipe?.name ?? 'Production inconnue';
          if (state === 'cooking') {
            info += ` · ⏳ **${mmss(s.endsAt - ctx.now)}**\n🏁 Fin prévue : <t:${Math.floor(s.endsAt / 1000)}:T>`;
            env.wake(Math.min(s.endsAt, ctx.now + 5000));
          }
          info += `\n👤 Lancé par <@${s.by}>`;
        }
        const label = {
          free: prod.labels?.start ?? 'Lancer',
          cooking: prod.labels?.details ?? 'Détails',
          ready: prod.labels?.collect ?? 'Récupérer',
        }[state];
        const style = ({ free: 'success', cooking: 'secondary', ready: 'primary' } as const)[state];
        const children: RContainer['children'] = [
          {
            type: 'section',
            texts: [text(`**${prod.stationName} ${i + 1} · ${status}**\n${info}`)],
            accessory: button(env.id('station', String(i)), label, style),
          },
        ];
        if (st.selected === i && s) {
          const xp = recipe?.xp ?? prod.xp;
          children.push({ type: 'separator' });
          children.push(
            text(
              `**📋 Détails**\n**Production :** ${recipe?.name ?? '?'} → ${Object.entries(recipe?.outputs ?? {})
                .map(([it, q]) => `${itemName(ctx.world, it)} ×${q}`)
                .join(', ')}\n**XP :** ${xp.start} au lancement · ${xp.collect} à la récupération${recipe?.pay?.amount ? `\n**Paie :** ${money(ctx, recipe.pay.stat, recipe.pay.amount)} à la récupération` : ''}\n*Tout titulaire du métier peut récupérer la production, même si son auteur a démissionné.*`,
            ),
          );
        }
        return { type: 'container', accent: { free: 0x36965e, cooking: 0xc58b38, ready: 0x468bbf }[state], children } as RContainer;
      });
    }

    case 'production.priorities': {
      const prod = findModule(ctx.building, w.production, 'production');
      const out = inventoryOf(ctx, prod.outputInventory);
      const stations = ctx.state.stations[scopeKey(ctx.building.id, prod.id)] ?? [];
      const rows = prod.recipes.map((r) => {
        const [item, perBatch] = Object.entries(r.outputs)[0] ?? ['', 0];
        const qty = out[item] ?? 0;
        const target = targetOf(ctx, prod.outputInventory, item);
        const pending = stations.filter((s) => s?.recipe === r.id).length * perBatch;
        return { r, qty, target, pending, ratio: qty / Math.max(1, target) };
      });
      rows.sort((a, b) => a.ratio - b.ratio || a.r.name.localeCompare(b.r.name));
      const lines = rows.slice(0, w.limit ?? 4).map(({ r, qty, target, pending }) => {
        let status = feasible(ctx, prod, r) ? '✅ Réalisable' : '⚠️ Ingrédients manquants';
        if (r.level > jobLevelFor(ctx, prod)) status += ` · 🔒 Niveau ${r.level}`;
        return `${URGENCY_MARK[urgency(qty, target)]} **${r.name}** : ${qty}/${target} · en cours +${pending} · ${status}`;
      });
      return [box(`### ${w.title ?? '📋 À produire en priorité'}\n${lines.join('\n')}\n*Objectifs de réserve indicatifs ; aucun plafond de stockage.*`, w.accent ?? 0x526d52)];
    }

    case 'production.recipes': {
      const prod = findModule(ctx.building, w.production, 'production');
      const pick = env.ui('production', () => ({ module: '', station: -1 }));
      const local = env.local(() => ({ recipe: '' }));
      const level = jobLevelFor(ctx, prod);
      const stock = inventoryOf(ctx, prod.inputInventory);
      // Niveau de métier atteint et recette apprise (condition de la recette).
      const unlocked = prod.recipes.filter((r) => r.level <= level && evaluate(ctx, r.when).ok);
      const secret = prod.recipes.filter((r) => r.when && !evaluate(ctx, r.when).ok).length;
      const out: RTopLevel[] = [];
      out.push(
        text(`${prod.stationName} ${pick.module === prod.id && pick.station >= 0 ? pick.station + 1 : '?'} · niveau ${level}`),
      );
      const lines = unlocked.map((r) => {
        const ok = feasible(ctx, prod, r);
        const ing = Object.entries(r.inputs)
          .map(([it, q]) => `${(stock[it] ?? 0) >= q ? '✅' : '❌'} ${findItem(ctx.world, it)?.name ?? it} ${stock[it] ?? 0}/${q}`)
          .join(' · ');
        const outs = Object.entries(r.outputs).map(([it, q]) => `${q} ${findItem(ctx.world, it)?.name ?? it}`).join(', ');
        return `**${r.name}** — niveau ${r.level} · ${scaled(ctx, r.durationSec)}s · ${outs}\n${ok ? '✅ Réalisable' : '❌ Stock insuffisant'}\n${ing}`;
      });
      out.push(box((lines.join('\n\n') || '*Aucune recette débloquée.*') + (secret ? `\n\n-# 📜 ${secret} recette(s) encore secrète(s) : à découvrir (parchemins trouvés en fouillant…).` : ''), w.accent ?? 0x4b5263));
      const available = unlocked.filter((r) => feasible(ctx, prod, r));
      if (available.length)
        out.push({
          type: 'row',
          items: [
            select(
              env.id('recipe'),
              'Choisir une recette réalisable…',
              available.map((r) => ({
                label: r.name,
                value: r.id,
                emoji: r.emoji,
                description: `Niveau ${r.level} · ${scaled(ctx, r.durationSec)}s`,
                default: r.id === local.recipe,
              })),
            ),
          ],
        });
      else out.push(text('⚠️ Aucune recette réalisable.'));
      const chosen = available.find((r) => r.id === local.recipe);
      if (chosen) {
        const xp = chosen.xp ?? prod.xp;
        out.push(
          box(
            `### 🍳 Confirmer : ${chosen.name}\n**Durée :** ${scaled(ctx, chosen.durationSec)}s · **Production :** ${Object.entries(chosen.outputs)
              .map(([it, q]) => `${q} ${findItem(ctx.world, it)?.name ?? it}`)
              .join(', ')}\n**XP :** ${xp.start} au lancement, ${xp.collect} à la récupération.${chosen.pay?.amount ? `\n**Paie :** ${money(ctx, chosen.pay.stat, chosen.pay.amount)} à la récupération.` : ''}\n*Ingrédients prélevés à la confirmation.*`,
            0x36965e,
          ),
        );
        out.push({ type: 'row', items: [button(env.id('start'), 'Lancer la production', 'success', '🔥')] });
      }
      return out;
    }

    case 'inventory.stock': {
      const st = env.ui(`stock:${env.screenId}`, () => ({ view: 0 }));
      const view = w.views[st.view] ?? w.views[0];
      const out: RTopLevel[] = [];
      if (!view) return out;
      const inv = inventoryOf(ctx, view.inventory);
      const mod = findModule(ctx.building, view.inventory, 'inventory');
      const buy = view.buyback ? findModule(ctx.building, view.buyback, 'buyback') : undefined;
      const items = [...new Set([...Object.keys(mod.targets), ...Object.keys(inv)])];
      const groups: string[][] = [[], [], []];
      // Beaucoup d'objets : une ligne par objet (le message entier doit rester sous 4 000 caractères).
      const compact = items.length > 12;
      for (const it of items) {
        const qty = inv[it] ?? 0;
        const target = mod.targets[it] ?? 0;
        const price = buy && buy.prices[it] !== undefined ? money(ctx, buy.currency, buybackUnitPrice(buy, buy.prices[it]!, qty, target)) : undefined;
        const entry = compact
          ? `**${itemName(ctx.world, it)}** ${qty}${target ? `/${target}` : ''}${price ? ` · 💰 ${price}/u` : ''}`
          : `**${itemName(ctx.world, it)}** — ${qty} en stock${target ? ` / objectif ${target}` : ''}${price ? `\n💰 Rachat actuel : **${price}/u**` : ''}`;
        groups[target ? urgency(qty, target) : 2]!.push(entry);
      }
      const titles = ['🔴 Prioritaires', '🟠 Réserves faibles', '🟢 Réserves suffisantes'];
      const colours = [0xa84a4a, 0xb88039, 0x526d52];
      const budget = Math.floor(3300 / Math.max(1, groups.filter((g) => g.length).length));
      groups.forEach((g, i) => {
        if (!g.length) return;
        let body = '';
        let shown = 0;
        for (const e of g) {
          if (body.length + e.length + 2 > budget) break;
          body += (body ? (compact ? '\n' : '\n\n') : '') + e;
          shown++;
        }
        if (shown < g.length) body += `\n-# … et ${g.length - shown} autre(s).`;
        out.push(box(`### ${titles[i]}\n\n${body}`, colours[i]));
      });
      if (!out.length) out.push(box('*Inventaire vide.*'));
      if (w.views.length > 1)
        out.push(
          ...rowOf(
            w.views.map((v, i) => button(env.id('view', String(i)), `${v.emoji ?? ''} ${v.label}`.trim(), i === st.view ? 'primary' : 'secondary')),
          ),
        );
      return out;
    }

    case 'buyback.sell': {
      const buy = findModule(ctx.building, w.buyback, 'buyback');
      const inv = inventoryOf(ctx, buy.inventory);
      const sell = env.ui(`sell:${buy.id}`, () => ({ item: '', qty: 1 }));
      const owned = Object.entries(p.items).filter(([id, q]) => q > 0 && buy.prices[id] !== undefined);
      const out: RTopLevel[] = [];
      const lines = owned.map(
        ([id, q]) =>
          `🎒 **${itemName(ctx.world, id)}** ×${q} · rachat ${money(ctx, buy.currency, buybackUnitPrice(buy, buy.prices[id]!, inv[id] ?? 0, targetOf(ctx, buy.inventory, id)))}/u`,
      );
      out.push(box(`### 🎒 Tes ressources vendables\n${lines.join('\n') || '*Aucune ressource à vendre.*'}`, w.accent ?? 0x526d52));
      if (owned.length)
        out.push({
          type: 'row',
          items: [
            select(
              env.id('item'),
              'Choisir une ressource de ton inventaire…',
              owned.map(([id, q]) => ({ label: findItem(ctx.world, id)?.name ?? id, value: id, description: `${q} disponible(s)`, default: id === sell.item })),
            ),
          ],
        });
      const have = sell.item ? p.items[sell.item] ?? 0 : 0;
      if (sell.item && have > 0) {
        const qty = Math.min(sell.qty, have);
        const stock = inv[sell.item] ?? 0;
        const quote = buybackQuote(buy, sell.item, stock, qty, targetOf(ctx, buy.inventory, sell.item));
        out.push(
          box(
            `### 📋 Proposition de rachat\n**Ressource :** ${itemName(ctx.world, sell.item)} · **Quantité :** ${qty}\n**Stock actuel :** ${stock} · **Après vente :** ${stock + qty}\n**Tu recevras : ${money(ctx, buy.currency, quote)}**`,
            0x36965e,
          ),
        );
        const qb = buy.quantities.filter((n) => n <= have).slice(0, 4).map((n) => button(env.id('qty', String(n)), `×${n}`, n === qty ? 'primary' : 'secondary'));
        qb.push(button(env.id('qtyask'), buy.quantities.includes(qty) ? 'Quantité…' : `×${qty} ✏️`, buy.quantities.includes(qty) ? 'secondary' : 'primary', buy.quantities.includes(qty) ? '✏️' : undefined));
        out.push(...rowOf(qb));
        out.push({ type: 'row', items: [button(env.id('sell'), 'Confirmer la vente', 'success', '💰')] });
      }
      return out;
    }

    case 'dialogue': {
      const dlg = findModule(ctx.building, w.dialogue, 'dialogue');
      const st = env.local(() => ({ node: dlg.start, visits: {} as Record<string, number> }));
      const node = dlg.nodes.find((n) => n.id === st.node) ?? dlg.nodes.find((n) => n.id === dlg.start);
      if (!node) return [box('⚠️ Dialogue vide.')];
      const visits = st.visits[node.id] ?? 1;
      const line = node.lines.length ? pickText(ctx, node.lines[(visits - 1) % node.lines.length]) : '';
      const narration = dlg.narration ? `*${pickText(ctx, dlg.narration)}*\n\n` : '';
      const out: RTopLevel[] = [
        box(`## ${node.title}\n${narration}**${dlg.speaker.emoji ?? '💬'} ${dlg.speaker.name} :** ${line}`, w.accent),
      ];
      const choices = node.choices
        .map((c, i) => ({ c, i }))
        .filter(({ c }) => evaluate(ctx, c.when).ok)
        .map(({ c, i }) => button(env.id('choice', String(i)), `${c.emoji ? c.emoji + ' ' : ''}${c.label}`, 'primary'));
      out.push(...rowOf(choices));
      const nav = [button(env.id('exit'), `Retour`)];
      if (node.id !== dlg.start) nav.unshift(button(env.id('topics'), '← Sujets'));
      out.push(...rowOf(nav));
      return out;
    }

    case 'activity.board': {
      const mod = findModule(ctx.building, w.activity, 'activity');
      // Paliers qui changent le travail (ivresse…), rappelés en tête si une activité de métier est proposée.
      const lv = mod.activities.some((x) => x.job) ? activeLevels(ctx.world, p).filter((x) => levelEffects(x.level)) : [];
      const children: RContainer['children'] = [text([`### ${mod.name}`, ...lv.map((x) => levelLine(x.level))].join('\n'))];
      // Réglage du monde : ce qui demande un niveau pas encore atteint n'apparaît pas (sauf un travail déjà lancé).
      const shown = mod.activities.filter((a) => !ctx.world.settings.hideAboveLevel || p.activities[activityKey(ctx, mod, a)] || !levelTooLow(ctx, a.when));
      if (!shown.length) children.push(text('*Rien à ta portée ici pour l’instant : monte en niveau dans ce métier pour débloquer ces travaux.*'));
      shown.forEach((a, i) => {
        if (i > 0) children.push({ type: 'separator' });
        const key = activityKey(ctx, mod, a);
        const pending = p.activities[key];
        const reqs: string[] = [];
        if (a.costs.length) reqs.push(effectsLine(ctx, activityCosts(ctx, a)));
        if (a.tool) {
          const used = pickTool(ctx, a) ?? a.tool.item;
          const def = findItem(ctx.world, used);
          const dur = p.tools[used];
          reqs.push(`${itemName(ctx.world, used)}${pickTool(ctx, a) ? '' : a.tool.anyOf?.length ? ' ou mieux' : ''} (−${a.tool.wear} durabilité${(p.items[used] ?? 0) > 0 ? ` · état ${dur ?? def?.tool?.maxDurability}/${def?.tool?.maxDurability}` : ''})`);
        }
        reqs.push(a.durationSec ? `⏱️ ${duration(scaled(ctx, a.durationSec))}` : '⚡ immédiat');
        let status: string;
        let btn: RButton;
        if (pending && ctx.now < pending.endsAt) {
          status = `⏳ En cours : **${mmss(pending.endsAt - ctx.now)}**`;
          env.wake(Math.min(pending.endsAt, ctx.now + 5000));
          btn = { ...button(env.id('claim', a.id), 'En cours', 'secondary'), disabled: true };
        } else if (pending) {
          status = '✅ **Terminé !** Récupère ta récolte.';
          btn = button(env.id('claim', a.id), 'Récupérer', 'primary');
        } else {
          const lock = activityLock(ctx, mod, a);
          if (lock) {
            status = `🔒 ${lock.text}`;
            if (lock.until) env.wake(Math.min(lock.until, ctx.now + 5000));
            btn = { ...button(env.id('start', a.id), 'Lancer', 'secondary'), disabled: true };
          } else {
            status = '🟢 Disponible';
            btn = button(env.id('start', a.id), 'Lancer', 'success');
          }
        }
        // Chances de chaque résultat, pour ce joueur (lieu, niveau, outil).
        let odds = '';
        if (a.results.length > 1) {
          const ws = resultWeights(ctx, a);
          const total = ws.reduce((s, x) => s + x, 0);
          if (total > 0)
            odds = '\n🎲 ' + a.results.map((r, i) => (ws[i]! > 0 ? `${r.label} ${Math.max(1, Math.round((ws[i]! / total) * 100))} %` : '')).filter(Boolean).join(' · ');
        }
        children.push({
          type: 'section',
          texts: [text(`**${a.emoji ?? ''} ${a.name}**${a.description ? `\n${a.description}` : ''}\n${reqs.join(' · ')}${odds}\n${status}`)],
          accessory: btn,
        });
      });
      return [{ type: 'container', accent: w.accent, children }];
    }

    case 'objective.board': {
      const mod = findModule(ctx.building, w.objective, 'objective');
      const st = objectiveState(ctx, mod.id);
      const goals = Object.entries(mod.goals);
      const total = goals.reduce((s, [, g]) => s + g, 0);
      const done = goals.reduce((s, [it, g]) => s + Math.min(g, st.progress[it] ?? 0), 0);
      const lines = [`### ${mod.name}`];
      const desc = pickText(ctx, mod.description);
      if (desc) lines.push(desc);
      lines.push('');
      for (const [it, g] of goals) {
        const q = Math.min(g, st.progress[it] ?? 0);
        lines.push(`${q >= g ? '✅' : '▫️'} **${itemName(ctx.world, it)}** ${q}/${g}  \`${gauge(q, g)}\``);
      }
      lines.push('', st.completedAt ? '🎉 **Objectif atteint !** Merci à tous les contributeurs.' : `**Avancement : ${Math.floor((done / Math.max(1, total)) * 100)} %**`);
      const top = Object.entries(st.contributors).sort((a, b) => b[1] - a[1]).slice(0, 3);
      if (top.length) lines.push(`🏅 ${top.map(([id, n]) => `<@${id}> (${n})`).join(' · ')}`);
      const out: RTopLevel[] = [box(lines.join('\n'), w.accent ?? 0x526d52)];
      if (st.completedAt) return out;
      if (mod.when && !evaluate(ctx, mod.when).ok) {
        out.push(text(`*${pickText(ctx, mod.closedText) || 'Les contributions sont fermées pour l’instant.'}*`));
        return out;
      }
      const sel = env.ui(`objective:${mod.id}`, () => ({ item: '', qty: 1 }));
      const usable = goals.filter(([it, g]) => (p.items[it] ?? 0) > 0 && (st.progress[it] ?? 0) < g);
      if (!usable.length) {
        out.push(text('*Tu n’as rien à apporter pour l’instant.*'));
        return out;
      }
      out.push({
        type: 'row',
        items: [
          select(
            env.id('item'),
            'Choisir ce que tu apportes…',
            usable.map(([it, g]) => ({
              label: findItem(ctx.world, it)?.name ?? it,
              value: it,
              emoji: findItem(ctx.world, it)?.emoji,
              description: `Tu en as ${p.items[it]} · il en manque ${g - (st.progress[it] ?? 0)}`,
              default: it === sel.item,
            })),
          ),
        ],
      });
      if (sel.item && usable.some(([it]) => it === sel.item)) {
        const max = Math.min(p.items[sel.item] ?? 0, (mod.goals[sel.item] ?? 0) - (st.progress[sel.item] ?? 0));
        const qty = Math.min(sel.qty, max);
        const reward = mod.currency && mod.unitRewards?.[sel.item] ? ` · récompense ${money(ctx, mod.currency, mod.unitRewards[sel.item]! * qty)}` : '';
        const quick = [...new Set([...mod.quantities.filter((n) => n < max), max])].map((n) => button(env.id('qty', String(n)), n === max ? `Tout (${n})` : `×${n}`, n === qty ? 'primary' : 'secondary'));
        out.push(...rowOf(quick));
        out.push({ type: 'row', items: [button(env.id('give'), `Apporter ×${qty}${reward}`, 'success', '🤝')] });
      }
      return out;
    }

    case 'player.tools': {
      const owned = Object.entries(p.items).filter(([id, q]) => q > 0 && findItem(ctx.world, id)?.tool);
      const lines = [`### ${w.title ?? '🧰 Tes outils'}`];
      for (const [id] of owned) {
        const max = findItem(ctx.world, id)!.tool!.maxDurability;
        const dur = p.tools[id] ?? max;
        lines.push(`**${itemName(ctx.world, id)}** ${dur}/${max}  \`${gauge(dur, max)}\`${dur === 0 ? ' · 💥 cassé' : ''}`);
      }
      if (!owned.length) lines.push('*Aucun outil.*');
      const out: RTopLevel[] = [box(lines.join('\n'), w.accent)];
      if (w.repair) {
        const worn = owned.filter(([id]) => (p.tools[id] ?? 0) < findItem(ctx.world, id)!.tool!.maxDurability);
        if (worn.length) {
          const rep = w.repair;
          out.push({
            type: 'row',
            items: [
              select(
                env.id('repair'),
                'Faire réparer un outil…',
                worn.map(([id]) => {
                  const max = findItem(ctx.world, id)!.tool!.maxDurability;
                  return { label: findItem(ctx.world, id)!.name, value: id, emoji: findItem(ctx.world, id)!.emoji, description: `${p.tools[id] ?? 0}/${max} · réparation : ${money(ctx, rep.currency, (max - (p.tools[id] ?? 0)) * rep.costPerPoint)}` };
                }),
              ),
            ],
          });
        }
      }
      return out;
    }

    case 'quest.board': {
      const sys = ctx.world.quests;
      if (!sys) return [box('⚠️ Aucune quête n’est configurée dans ce monde.')];
      // Quêtes du Royaume (communes) en tête, puis la quête personnelle.
      const royal = royalBoard(env, w.accent);
      const current = findQuest(ctx, p.quest?.id);
      if (current && p.quest?.done) {
        return [
          ...royal,
          box(`### ${w.title ?? '📜 Panneau des quêtes'}\n🏆 **Quête terminée !** Ta récompense t’attend.\n\n${questCard(env, current, true)}`, w.accent),
          { type: 'row', items: [button(env.id('claim'), 'Récupérer ma récompense', 'success', '🎁')] },
        ];
      }
      if (current) {
        return [
          ...royal,
          box(`### ${w.title ?? '📜 Panneau des quêtes'}\nTu mènes déjà une quête. Termine-la avant d’en choisir une autre.\n\n${questCard(env, current, true)}`, w.accent),
          { type: 'row', items: [button(env.id('abandon'), 'Abandonner cette quête', 'danger', '✖️')] },
        ];
      }
      const offers = currentOffers(ctx);
      const level = questLevel(ctx);
      const children: RContainer['children'] = [
        text(`### ${w.title ?? '📜 Panneau des quêtes'}\n${level ? `Ton niveau : **${level.emoji ? level.emoji + ' ' : ''}${level.name}**. ` : ''}Choisis **une** quête. Quand elle sera réussie, reviens ici pour en prendre une autre.`),
      ];
      if (!offers.length) children.push(text('*Aucune quête disponible pour l’instant. Repasse plus tard !*'));
      offers.forEach((q) => {
        children.push({ type: 'separator' });
        children.push({ type: 'section', texts: [text(questCard(env, q, false))], accessory: button(env.id('accept', q.id), 'Choisir', 'success', '✅') });
      });
      const out: RTopLevel[] = [{ type: 'container', accent: w.accent, children }];
      const until = (p.questRerollAt ?? 0) + sys.rerollMinutes * 60_000;
      if (p.questRerollAt && ctx.now < until) {
        env.wake(Math.min(until, ctx.now + 60_000));
        out.push({ type: 'row', items: [{ ...button(env.id('reroll'), `Autres quêtes dans ${Math.ceil((until - ctx.now) / 60_000)} min`, 'secondary', '🎲'), disabled: true }] });
      } else if (offers.length) out.push({ type: 'row', items: [button(env.id('reroll'), 'Autres quêtes', 'secondary', '🎲')] });
      return [...royal, ...out];
    }

    case 'player.sheet': {
      const lines = ['### 🧾 Ta fiche'];
      // Bâtiments possédés : une ligne (le détail est sur l'écran « Mes bâtiments », widget player.properties).
      const owned = ownedLine(ctx);
      if (owned) lines.push(owned);
      for (const id of w.stats) {
        const def = findStat(ctx.world, id);
        if (!def) continue;
        const v = p.stats[id] ?? def.initial;
        let line = `${def.emoji ?? ''} **${def.name} :** ${def.kind === 'currency' ? money(ctx, id, v) : v}`.trim();
        if (def.max !== undefined) line += `/${def.max}`;
        if (def.kind === 'gauge' && def.max) line += `  \`${gauge(v, def.max)}\``;
        const lvl = activeLevels(ctx.world, p).find((x) => x.stat.id === id);
        if (lvl) line += ` · ${levelLine(lvl.level).replace('\n', ' — ').replace('-# ', '')}`;
        if (def.drift && v !== (def.drift.amount < 0 ? def.min : def.max)) line += `\n-# ${driftText(def.drift)}`;
        lines.push(line);
      }
      const sys = ctx.world.quests;
      if (sys) {
        const xp = p.stats[sys.xpStat] ?? 0;
        const xpDef = findStat(ctx.world, sys.xpStat);
        const level = questLevel(ctx);
        const next = nextLevel(ctx);
        lines.push(`${xpDef?.emoji ?? '⭐'} **${xpDef?.name ?? 'XP'} :** ${xp}${level ? ` · ${level.emoji ? level.emoji + ' ' : ''}**${level.name}**` : ''}${next ? ` (prochain : ${next.name} à ${next.minXp})` : ''}`);
      }
      // Équipement porté : le meilleur objet de chaque emplacement (décoratif sauf si le monde a des combats).
      const worn = wornEquipment(ctx);
      if (worn.length) {
        lines.push('', '**🛡️ Équipement**');
        for (const x of worn) lines.push(`${x.item.emoji ?? '•'} ${slotName(x.slot)} : **${x.item.name}**`);
        const fights = hasCombat(ctx);
        const eqt = equipmentTotals(ctx);
        if (fights && (eqt.attack || eqt.defense)) lines.push(`⚔️ **Attaque :** ${eqt.attack} · 🛡️ **Défense :** ${eqt.defense}`);
      }
      if (w.jobs && ctx.world.jobs.length) {
        // Seuls les métiers déjà exercés apparaissent (le métier actuel en premier).
        const done = ctx.world.jobs.filter((j) => p.jobs[j.id] || p.activeJobs.includes(j.id)).sort((a, b) => Number(p.activeJobs.includes(b.id)) - Number(p.activeJobs.includes(a.id)));
        lines.push('', '**🛠️ Métiers**');
        if (!done.length) lines.push('*Aucun métier exercé pour l’instant.*');
        for (const j of done) {
          const prog = p.jobs[j.id] ?? { xp: 0, level: 1 };
          const max = j.maxLevel && prog.level >= j.maxLevel;
          const next = jobXpFor(j, prog.level + 1);
          lines.push(`${j.emoji ?? '•'} ${j.name} · **niv. ${prog.level}**${max ? ' (maximum)' : ` · ${prog.xp}/${next} XP`}${p.activeJobs.includes(j.id) ? ' · *métier actuel*' : ''}`);
        }
      }
      const q = findQuest(ctx, p.quest?.id);
      const inInventory = !!sys?.claimInInventory;
      // Ce que la dernière récompense a rapporté (après « Récupérer ma récompense »), en tête de la fiche.
      const st = env.local(() => ({ claimed: '' }));
      if (st.claimed) lines.splice(1, 0, st.claimed, '');
      if (q && p.quest?.done && inInventory) {
        const reward = effectsLine(ctx, [...(sys!.rewards?.[String(q.difficulty) as '1' | '2' | '3'] ?? []), ...q.rewards]);
        lines.push('', `🏆 **Quête terminée : ${q.emoji ?? '📜'} ${q.name}** ${STARS[q.difficulty]}\n🎁 **Ta récompense :** ${reward}`);
      } else lines.push('', q && p.quest?.done ? `🏆 **Quête terminée : ${q.emoji ?? '📜'} ${q.name}**\n🎁 Va récupérer ta récompense au panneau des quêtes de la Place.` : q ? questCard(env, q, true) : '📜 *Aucune quête en cours : passe au panneau des quêtes de la Place.*');
      // Quêtes du Royaume accomplies dont le joueur n'a pas encore pris sa part.
      const royalLeft = inInventory ? royalUnclaimed(ctx) : [];
      if (royalLeft.length) lines.push('', `🏰 **Quête${royalLeft.length > 1 ? 's' : ''} du Royaume accomplie${royalLeft.length > 1 ? 's' : ''} :** ta part t’attend.`);
      const out: RTopLevel[] = [box(lines.join('\n'), w.accent)];
      const claims = [
        ...(q && p.quest?.done && inInventory ? [button(env.id('claim'), 'Récupérer ma récompense', 'success', '🎁')] : []),
        ...royalLeft.slice(0, 4).map((r) => button(env.id('royal', r.id), `Ma part : ${r.name}`.slice(0, 80), 'success', r.emoji ?? '🏰')),
      ];
      if (claims.length) out.push(...rowOf(claims));
      if (q && !p.quest?.done) {
        const btns = q.steps
          .filter((st) => st.kind === 'deliver' && st.building === ctx.building.id && !stepDone(ctx, st) && (p.items[st.item] ?? 0) > 0)
          .filter((st, i, all) => !q.ordered || q.steps.find((x) => !stepDone(ctx, x)) === st || all.length === 0)
          .map((st) => button(env.id('deliver', st.id), `Livrer : ${st.label}`.slice(0, 80), 'success', '📦'));
        out.push(...rowOf(btns));
      }
      return out;
    }

    case 'ranking': {
      const def = findStat(ctx.world, w.stat);
      const rows = Object.entries(ctx.state.players)
        .map(([id, pl]) => ({ id, v: pl.stats[w.stat] ?? 0 }))
        .filter((r) => r.v > 0)
        .sort((a, b) => b.v - a.v)
        .slice(0, w.limit ?? 10);
      const medals = ['🥇', '🥈', '🥉'];
      const lines = [`### ${w.title ?? '🏅 Classement'}`];
      rows.forEach((r, i) => lines.push(`${medals[i] ?? `**${i + 1}.**`} <@${r.id}> — ${r.v} ${def?.unit ?? def?.name ?? ''}`.trim()));
      if (!rows.length) lines.push('*Personne pour l’instant.*');
      return [box(lines.join('\n'), w.accent)];
    }

    case 'dice': {
      const dice = findModule(ctx.building, w.dice, 'dice');
      const st = env.local(() => ({ me: [] as number[], them: [] as number[], rounds: 0 }));
      const out: RTopLevel[] = [];
      if (st.me.length) {
        const a = st.me.reduce((x, y) => x + y, 0);
        const b = st.them.reduce((x, y) => x + y, 0);
        const verdict = pickText(ctx, a > b ? dice.texts.win : a < b ? dice.texts.lose : dice.texts.draw);
        out.push(
          box(
            `### Résultat de la manche ${st.rounds}\n🎲 **Toi :** ${st.me.join(' + ')} = **${a}**\n🎲 **${dice.opponent} :** ${st.them.join(' + ')} = **${b}**\n\n${verdict}`,
            a >= b ? 0x526d52 : 0x885c34,
          ),
        );
      }
      out.push({ type: 'row', items: [button(env.id('roll'), st.me.length ? '🔄 Rejouer' : '🎲 Lancer les dés', 'success')] });
      return out;
    }

    case 'diceDuel':
      return (w.live ? renderDiceDuelLive : renderDiceDuel)(env, findModule(ctx.building, w.diceDuel, 'diceDuel'), w.accent);

    case 'trade':
      return renderTrade(env, findModule(ctx.building, w.trade, 'trade'), w.accent);

    case 'map':
      return renderMap(env, w.accent);

    case 'nav':
      return renderNav(env, w.accent);

    case 'expedition':
      return renderExpedition(env, w.accent);

    case 'map.book':
      return renderBook(env, w.accent);

    case 'building.upgrade':
      return renderUpgrade(env, w.accent);

    case 'recipes.book':
      return renderRecipesBook(env, w.accent);

    case 'stalls.market':
      return renderStalls(env, findModule(ctx.building, w.stalls, 'stalls'), w.accent);

    case 'contracts.board':
      return renderContracts(env, findModule(ctx.building, w.contracts, 'contracts'), w.accent);

    case 'ads.board':
      return renderAds(env, findModule(ctx.building, w.ads, 'ads'), w.accent);

    case 'lordship.manor':
      return renderLordship(env, findModule(ctx.building, w.lordship, 'lordship'), w.accent);

    case 'economy.mint':
      return renderMint(env, w.accent);

    case 'crown.throne':
      return renderThrone(env, w.accent);

    case 'player.properties':
      return [box(ownedSummary(ctx)?.slice(0, 3500) ?? '### 🏠 Mes bâtiments\n*Tu ne possèdes aucun bâtiment. Les lieux qui vendent ont un titre de propriété (👑 Propriété) à acheter à la Couronne.*', w.accent)];

    case 'combat.arena':
      return w.openScreen
        ? renderCombatSummary(env, findModule(ctx.building, w.combat, 'combat'), w.openLabel)
        : renderCombat(env, findModule(ctx.building, w.combat, 'combat'), w.accent);
  }
}

/** Objets non consommables du joueur, regroupés par catégorie. */
/** Le monde a-t-il des combats ? Sinon armes et armures sont décoratives (on n'affiche pas leurs valeurs). */
const hasCombat = (ctx: Ctx) => ctx.world.buildings.some((b) => b.modules.some((m) => m.type === 'combat'));

function inventoryLines(ctx: Ctx): string {
  const groups = new Map<string, string[]>();
  const fights = hasCombat(ctx);
  for (const [id, q] of Object.entries(ctx.player.items)) {
    const def = findItem(ctx.world, id);
    if (!def || q <= 0 || def.consumable) continue;
    const cat = def.category ?? 'Objets';
    const dur = def.tool ? ` (${ctx.player.tools[id] ?? def.tool.maxDurability}/${def.tool.maxDurability})` : '';
    const eq = def.equipment;
    const stats = eq && fights ? [eq.attack ? `⚔️${eq.attack}` : '', eq.defense ? `🛡️${eq.defense}` : ''].filter(Boolean).join(' ') : '';
    (groups.get(cat) ?? groups.set(cat, []).get(cat)!).push(`${itemName(ctx.world, id)} ×${q}${dur}${stats ? ` [${stats}]` : ''}`);
  }
  if (!groups.size) return '**🧺 Sac :** *vide*';
  return [...groups].map(([cat, list]) => `**${cat} :** ${list.join(' · ')}`).join('\n');
}

/** Carte d'une quête : titre, donneur, difficulté, étapes (avec avancement si en cours), récompense. */
function questCard(env: WidgetEnv, q: QuestDef, active: boolean): string {
  const { ctx } = env;
  const sys = ctx.world.quests!;
  const head = `**${q.emoji ?? '📜'} ${q.name}** ${STARS[q.difficulty]}${q.giver ? ` · ${q.giver}` : ''}`;
  const desc = pickText(ctx, q.description);
  const steps = q.steps.map((s) => {
    const target = stepTarget(s);
    const done = active ? Math.min(target, ctx.player.quest?.progress[s.id] ?? 0) : 0;
    const count = target > 1 ? ` (${done}/${target})` : '';
    // Où et comment livrer : le bouton n'existe que dans « Mon inventaire » du bon lieu, et seulement avec l'objet en poche.
    const where = s.kind === 'deliver' && done < target ? `\n   ↳ *${itemName(ctx.world, s.item)} : bouton 📦 Livrer dans 🎒 Mon inventaire, ${ctx.world.buildings.find((b) => b.id === s.building)?.name ?? s.building}*` : '';
    return active ? `${done >= target ? '✅' : '▫️'} ${s.label}${count}${where}` : `• ${s.label}${target > 1 ? ` (${target})` : ''}`;
  });
  const reward = effectsLine(ctx, [...(sys.rewards?.[String(q.difficulty) as '1' | '2' | '3'] ?? []), ...q.rewards]);
  return [head, desc ? `*${desc}*` : '', ...steps, `🎁 ${reward}`].filter(Boolean).join('\n');
}

const duration = (sec: number) => (sec < 60 ? `${sec} s` : sec % 60 ? `${Math.floor(sec / 60)} min ${sec % 60} s` : `${sec / 60} min`);

export const activityKey = (ctx: Ctx, mod: ActivityModule, a: ActivityDef) => `${ctx.building.id}/${mod.id}/${a.id}`;

/** Raison pour laquelle une activité ne peut pas être lancée, ou null. */
const OTHER = 'Autres';
/** Catégories d'une boutique, dans l'ordre des articles (« Autres » pour ceux qui n'en ont pas). */
function shopCategories(shop: { offers: { category?: string }[] }): string[] {
  return [...new Set(shop.offers.map((o) => o.category || OTHER))];
}

export function activityLock(ctx: Ctx, mod: ActivityModule, a: ActivityDef): { text: string; until?: number } | null {
  const p = ctx.player;
  const until = p.cooldowns[activityKey(ctx, mod, a)];
  if (until && until > ctx.now) return { text: `Disponible dans ${mmss(until - ctx.now)}`, until };
  const v = evaluate(ctx, a.when);
  if (!v.ok) {
    // Un métier trop bas s'explique toujours ; sinon le message choisi par l'auteur.
    const custom = pickText(ctx, a.lockedText);
    const reason = custom && !v.reason.startsWith('il faut être') ? custom : v.reason;
    return { text: reason.charAt(0).toUpperCase() + reason.slice(1) };
  }
  // Métier à prendre d'abord (réglage du monde) : un seul métier à la fois, on démissionne pour en changer.
  if (a.job && ctx.world.settings.jobsRequireJoin && !p.activeJobs.includes(a.job.id)) {
    const job = findJob(ctx.world, a.job.id);
    return { text: `Prends le métier ${job?.emoji ? job.emoji + ' ' : ''}${job?.name ?? a.job.id} pour faire ce travail` };
  }
  // Palier qui empêche de travailler (ivre mort…) : seulement pour le travail d'un métier.
  if (a.job) {
    const block = activeLevels(ctx.world, p).find((x) => x.level.blocksWork);
    if (block) return { text: `${block.level.emoji ?? ''} ${block.level.name} : ${block.level.text ?? 'impossible de travailler pour l’instant'}`.trim() };
  }
  // Travaux menés de front (réglage du monde) : un travail demande d'être sur place, on ne peut pas être partout.
  // Toute activité qui dure compte (métier ou chantier commun) ; les productions (cuisine, brassage) cuisent seules et n'en font pas partie.
  const max = ctx.world.settings.maxActivities;
  if (a.durationSec > 0 && max) {
    const own = activityKey(ctx, mod, a);
    const running = Object.entries(p.activities).filter(([k, x]) => k !== own && ctx.now < x.endsAt);
    if (running.length >= max) {
      const next = Math.min(...running.map(([, x]) => x.endsAt));
      if (max > 1) return { text: `${max} travaux à la fois au maximum : attends qu’un se termine`, until: next };
      const [key, x] = running[0]!;
      const [bid, mid, aid] = key.split('/');
      const b = ctx.world.buildings.find((y) => y.id === bid);
      const m = b?.modules.find((y) => y.id === mid);
      const what = m?.type === 'activity' ? m.activities.find((y) => y.id === aid) : undefined;
      const where = b && b.id !== ctx.building.id ? ` (${b.name})` : '';
      return { text: `Tu es déjà occupé·e${what ? ` : ${what.emoji ? what.emoji + ' ' : ''}${what.name}${where}` : ''}. Libre dans ${mmss(x.endsAt - ctx.now)}`, until: x.endsAt };
    }
  }
  if (a.maxConcurrent) {
    const key = activityKey(ctx, mod, a);
    const busy = Object.values(ctx.state.players).filter((o) => o.activities?.[key] && ctx.now < o.activities[key]!.endsAt).length;
    if (busy >= a.maxConcurrent) return { text: `Déjà ${busy} personnes à l’ouvrage : attends qu’une place se libère`, until: ctx.now + 15_000 };
  }
  if (a.tool && !pickTool(ctx, a)) {
    const t = evaluate(ctx, { type: 'tool', item: a.tool.item });
    const alt = a.tool.anyOf?.length ? ' (ou un meilleur outil)' : '';
    return { text: (t.ok ? `${itemName(ctx.world, a.tool.item)} requis(e)` : t.reason.charAt(0).toUpperCase() + t.reason.slice(1)) + alt };
  }
  for (const c of activityCosts(ctx, a)) {
    if (c.type === 'stat.add' && c.amount < 0) {
      const def = findStat(ctx.world, c.stat);
      const have = p.stats[c.stat] ?? def?.initial ?? 0;
      if (have + c.amount < (def?.min ?? 0)) return { text: `${def?.emoji ?? ''} ${def?.name ?? c.stat} insuffisant(e) (${have}/${-c.amount})`.trim() };
    }
    if (c.type === 'item.take' && !c.inventory && (p.items[c.item] ?? 0) < c.qty) return { text: `${itemName(ctx.world, c.item)} : ${p.items[c.item] ?? 0}/${c.qty}` };
  }
  return null;
}

function objectiveState(ctx: Ctx, module: Id) {
  return (ctx.state.objectives[scopeKey(ctx.building.id, module)] ??= { progress: {}, contributors: {} });
}

/** Applique les résultats tirés, avec les bonus actifs qui augmentent les objets reçus. */
function claimActivity(ctx: Ctx, mod: ActivityModule, a: ActivityDef, results: number[], fumble?: string): string {
  const p = ctx.player;
  const active = activeModifiers(p, ctx.now).filter((m) => a.boostedBy?.includes(m.id));
  const boost = active.reduce((s, m) => s + (findModifier(ctx.world, m.id)?.value ?? 0), 0);
  const mult = a.multipliers?.find((x) => evaluate(ctx, x.when).ok);
  // Paliers (ivresse…) : rendement du travail de métier.
  const levels = a.job ? activeLevels(ctx.world, p).filter((x) => x.level.yield !== undefined && x.level.yield !== 1) : [];
  const levelFactor = levels.reduce((f, x) => f * x.level.yield!, 1);
  // Niveau du bâtiment : rendement des travaux.
  const lvl = levelDef(ctx.world, ctx.state, ctx.building.id);
  // Point de collecte où s'élève le bâtiment : son rendement, et ce qu'il donne (essence de bois, minerai…).
  const spot = spotOfBuilding(ctx.world, ctx.state, ctx.building.id);
  const factor = (1 + boost) * (mult?.factor ?? 1) * levelFactor * (lvl?.yield ?? 1) * (spot?.yield ?? 1);
  const labels: string[] = [];
  const before = ctx.changes.length;
  // Trouvailles : sac plein, on garde ce qui rentre (le reste est perdu, et dit).
  const prevOverflow = ctx.overflow;
  ctx.overflow = prevOverflow ?? 'drop';
  for (const i of results) {
    const r = a.results[i];
    if (!r) continue;
    labels.push(r.label);
    for (const raw of r.actions) {
      const act = raw.type === 'item.give' && !raw.inventory && spot ? { ...raw, item: produceOf(spot, raw.item) } : raw;
      if (act.type === 'item.give' && !act.inventory && factor !== 1) {
        const qty = factor > 1 ? Math.max(act.qty, Math.round(act.qty * factor)) : Math.max(0, Math.round(act.qty * factor));
        if (qty > 0) applyAction(ctx, { ...act, qty });
      } else applyAction(ctx, act);
    }
  }
  ctx.overflow = prevOverflow;
  if (a.job?.xp) applyAction(ctx, { type: 'job.xp', job: a.job.id, amount: a.job.xp });
  delete p.activities[activityKey(ctx, mod, a)];
  if (a.cooldownSec) p.cooldowns[activityKey(ctx, mod, a)] = ctx.now + a.cooldownSec * 1000;
  const fx = describeChanges(ctx, ctx.changes.slice(before));
  questTag(ctx, `activity:${ctx.building.id}/${a.id}`);
  let bonus = active.length ? ` (${active.map((m) => findModifier(ctx.world, m.id)?.emoji ?? '✨').join('')} bonus +${Math.round(boost * 100)} %)` : '';
  if (mult) bonus += ` (${mult.label ?? `rendement ×${mult.factor}`})`;
  for (const { level } of levels) bonus += ` (${level.emoji ?? ''} ${level.name} : ${level.yield! > 1 ? '+' : '−'}${Math.round(Math.abs(level.yield! - 1) * 100)} %)`;
  if (spot && spot.yield !== 1) bonus += ` (${spot.emoji} ${spot.name} : ${spot.yield > 1 ? '+' : '−'}${Math.round(Math.abs(spot.yield - 1) * 100)} %)`;
  if (lvl?.yield && lvl.yield !== 1) bonus += ` (🔨 niveau ${buildingLevel(ctx.state, ctx.building.id)} : ${lvl.yield > 1 ? '+' : '−'}${Math.round(Math.abs(lvl.yield - 1) * 100)} %)`;
  if (fumble) return `💫 **${a.emoji ?? ''} ${a.name}** : ${fumble}, tu t’emmêles les pinceaux… **rien récolté** cette fois.${fx ? ` · ${fx}` : ''}`;
  return `✅ **${a.emoji ?? ''} ${a.name}** : ${labels.join(', ') || 'terminé'}${fx ? ` · ${fx}` : ''}${bonus}`;
}

/** Poids de chaque résultat pour ce joueur (lieu, niveau de métier, outil…). */
export function resultWeights(ctx: Ctx, a: ActivityDef): number[] {
  return a.results.map((r) => {
    if (r.when && !evaluate(ctx, r.when).ok) return 0;
    return Math.max(0, r.weight + (r.bonus ?? []).reduce((s, b) => s + (evaluate(ctx, b.when).ok ? b.weight : 0), 0));
  });
}

/** Outil utilisé : le meilleur possédé et en état parmi ceux acceptés. */
export function pickTool(ctx: Ctx, a: ActivityDef): Id | null {
  if (!a.tool) return null;
  for (const id of [...(a.tool.anyOf ?? []), a.tool.item]) {
    const def = findItem(ctx.world, id);
    if (!def?.tool || (ctx.player.items[id] ?? 0) < 1) continue;
    if ((ctx.player.tools[id] ?? def.tool.maxDurability) > 0) return id;
  }
  return null;
}

/** Économie d'effort procurée par l'équipement (meilleur objet de chaque emplacement). */
export function equipmentSaving(ctx: Ctx, stat: Id): number {
  const best = new Map<string, number>();
  for (const [id, q] of Object.entries(ctx.player.items)) {
    const eq = q > 0 ? findItem(ctx.world, id)?.equipment : undefined;
    if (eq?.saving?.stat === stat) best.set(eq.slot, Math.max(best.get(eq.slot) ?? 0, eq.saving.amount));
  }
  return [...best.values()].reduce((s, n) => s + n, 0);
}

/** Coûts d'une activité, allégés par l'équipement (jamais en dessous de 1). */
export function activityCosts(ctx: Ctx, a: ActivityDef): Action[] {
  return a.costs.map((c) => {
    if (c.type !== 'stat.add' || c.amount >= 0) return c;
    const saving = equipmentSaving(ctx, c.stat);
    return saving ? { ...c, amount: Math.min(-1, c.amount + saving) } : c;
  });
}

export { equipmentTotals } from './combat.ts';

function rollResults(a: ActivityDef, random: () => number, weights: number[] = a.results.map((r) => r.weight)): number[] {
  const total = weights.reduce((s, x) => s + Math.max(0, x), 0);
  const out: number[] = [];
  for (let n = 0; n < Math.max(1, a.rolls); n++) {
    let x = random() * total;
    let idx = a.results.length - 1;
    for (let i = 0; i < a.results.length; i++) {
      x -= Math.max(0, weights[i]!);
      if (x < 0) {
        idx = i;
        break;
      }
    }
    if (total > 0) out.push(idx);
  }
  return out;
}

const SLOT_NAMES: Record<string, string> = { arme: 'Arme', tir: 'Arme de tir', armure: 'Armure', tete: 'Tête', bouclier: 'Bouclier', dos: 'Dos', mains: 'Mains', pieds: 'Pieds', bijou: 'Bijou', outil: 'Outil' };
const slotName = (slot: string) => SLOT_NAMES[slot] ?? slot.charAt(0).toUpperCase() + slot.slice(1);

/** Objets portés : le meilleur de chaque emplacement (attaque + défense, puis le plus cher), dans l'ordre des emplacements. */
function wornEquipment(ctx: Ctx): { slot: string; item: ItemDef }[] {
  const best = new Map<string, ItemDef>();
  const score = (i: ItemDef) => (i.equipment?.attack ?? 0) + (i.equipment?.defense ?? 0) + (i.baseValue ?? 0) / 1000;
  for (const [id, q] of Object.entries(ctx.player.items)) {
    const item = q > 0 ? findItem(ctx.world, id) : undefined;
    if (!item?.equipment) continue;
    const cur = best.get(item.equipment.slot);
    if (!cur || score(item) > score(cur)) best.set(item.equipment.slot, item);
  }
  const order = Object.keys(SLOT_NAMES);
  return [...best].map(([slot, item]) => ({ slot, item })).sort((a, b) => (order.indexOf(a.slot) + 1 || 99) - (order.indexOf(b.slot) + 1 || 99));
}

/** « ↘️ redescend de 5 toutes les 90 s » (évolution automatique d'une statistique). */
function driftText(d: { amount: number; everySec: number; restSec?: number }): string {
  const every = d.everySec === 60 ? 'chaque minute' : d.everySec % 60 === 0 ? `toutes les ${d.everySec / 60} minutes` : `toutes les ${d.everySec} s`;
  const rest = d.restSec ? ` au repos (après ${d.restSec % 60 === 0 ? `${d.restSec / 60} min` : `${d.restSec} s`} sans travailler)` : '';
  return `${d.amount < 0 ? '↘️ redescend' : '↗️ remonte'} de ${Math.abs(d.amount)} ${every}${rest}`;
}

function modifierLine(env: WidgetEnv): string {
  const { ctx } = env;
  const active = activeModifiers(ctx.player, ctx.now);
  if (!active.length) return '✨ **Bonus actif :** Aucun';
  return active
    .map((m) => {
      const def = findModifier(ctx.world, m.id);
      const left = Math.ceil((m.expiresAt - ctx.now) / 1000);
      env.wake(Math.min(m.expiresAt, ctx.now + 5000));
      return `✨ **Bonus actif :** ${def?.emoji ?? ''} ${def?.name ?? m.id} · ${Math.floor(left / 60)} min ${String(left % 60).padStart(2, '0')} s restantes`;
    })
    .join('\n');
}

function jobLevelFor(ctx: Ctx, prod: ProductionModule): number {
  return prod.job ? jobProgress(ctx.player, prod.job).level : Infinity;
}

function feasible(ctx: Ctx, prod: ProductionModule, r: Recipe): boolean {
  const stock = inventoryOf(ctx, prod.inputInventory);
  return Object.entries(r.inputs).every(([it, q]) => (stock[it] ?? 0) >= q);
}

// ---------------------------------------------------------------------------
// Interactions
// ---------------------------------------------------------------------------

/** Fenêtre « combien ? » : un nombre entier entre 1 et max. */
function qtyModal(verb: string, title: string, max: number, current: number): HandleResult {
  return {
    modal: {
      verb,
      title: title.slice(0, 45),
      fields: [{ id: 'quantite', label: `Quantité (de 1 à ${max})`.slice(0, 45), style: 'short', min: 1, max: String(max).length, required: true, value: String(Math.min(Math.max(1, current), max)), placeholder: String(Math.min(10, max)) }],
    },
  };
}
function readQty(raw: string | undefined, max: number): number {
  const t = (raw ?? '').replace(/\s/g, '');
  if (!/^\d+$/.test(t)) throw new RuleError('⚠️ Écris un nombre entier (par exemple 12).');
  const n = Number(t);
  if (n < 1) throw new RuleError('⚠️ Il faut au moins 1.');
  if (n > max) throw new RuleError(`⚠️ C’est trop : ${max} au maximum.`);
  return n;
}

export function handleWidget(env: WidgetEnv, w: WidgetDef, verb: string, arg: string, values: string[]): HandleResult {
  const { ctx } = env;
  const p = ctx.player;
  const value = values[0] ?? '';
  switch (w.kind) {
    case 'player.consumables': {
      const st = env.local(() => ({ selected: '', drop: '' }));
      if (verb === 'pick') {
        st.selected = value;
        return {};
      }
      if (verb === 'drop') {
        const have = p.items[value] ?? 0;
        if (!have) throw new RuleError('⚠️ Objet absent de ton sac.');
        st.drop = value;
        return qtyModal('dropqty', `Jeter combien de ${itemName(ctx.world, value).replace(/\*/g, '')} ?`, have, have);
      }
      if (verb === 'dropqty') {
        const have = p.items[st.drop] ?? 0;
        if (!have) throw new RuleError('⚠️ Objet absent de ton sac.');
        const n = readQty(value, have);
        applyAction(ctx, { type: 'item.take', item: st.drop, qty: n });
        const name = itemName(ctx.world, st.drop);
        st.drop = '';
        return { notice: `🗑️ Tu jettes ${n} × ${name}.` };
      }
      if (verb === 'consume') {
        const item = findItem(ctx.world, st.selected);
        if (!item?.consumable || (p.items[item.id] ?? 0) <= 0) {
          st.selected = '';
          throw new RuleError('⚠️ Objet absent de ton inventaire.');
        }
        applyAction(ctx, { type: 'item.take', item: item.id, qty: 1 });
        const before = ctx.changes.length;
        for (const e of item.consumable.effects) applyAction(ctx, e);
        questTag(ctx, `consume:${item.id}`);
        st.selected = '';
        const fx = describeChanges(ctx, ctx.changes.slice(before));
        const reads = item.consumable.effects.some((e) => e.type === 'knowledge.learn');
        return { notice: `✅ ${itemName(ctx.world, item.id)} ${reads ? 'lu' : 'consommé'} !${fx ? ' ' + fx : ''}` };
      }
      break;
    }

    case 'shop.catalog': {
      const f = env.ui(`catalog:${w.shop}`, () => ({ category: 'Toutes', bonus: 'Tous' }));
      if (verb === 'cat') f.category = value || 'Toutes';
      else if (verb === 'bonus') f.bonus = value || 'Tous';
      else if (verb === 'buy') {
        const shop = findModule(ctx.building, w.shop, 'shop');
        if (!offersOf(ctx, shop).some((o) => o.id === value)) throw new RuleError('Article inconnu.');
        const c = env.ui('checkout', () => ({ shop: '', offer: '', mode: '', back: '', qty: 1 }));
        Object.assign(c, { shop: shop.id, offer: value, mode: '', back: env.screenId, qty: 1 });
        return { goto: w.checkoutScreen };
      }
      return {};
    }

    case 'shop.checkout': {
      const c = env.ui('checkout', () => ({ shop: '', offer: '', mode: '' as string, back: '', qty: 1 }));
      const back = c.back || w.backScreen;
      if (verb === 'cancel') {
        Object.assign(c, { shop: '', offer: '', mode: '', qty: 1 });
        return { goto: back };
      }
      const shop = findModule(ctx.building, c.shop, 'shop');
      const offer = offersOf(ctx, shop).find((o) => o.id === c.offer);
      if (!offer) throw new RuleError('Commande introuvable.', back);
      if (verb === 'mode') {
        c.mode = (arg === 'takeaway' && !offer.takeaway) || (arg === 'place' && !offer.effects.length && offer.takeaway) ? '' : arg;
        return {};
      }
      const unitPrice = () => offer.price + (c.mode === 'takeaway' ? offer.takeaway?.surcharge ?? 0 : 0);
      // Quantité exacte : au plus ce que permettent le stock et la bourse.
      const maxQty = () => Math.max(1, Math.min(inventoryOf(ctx, shop.inventory)[offer.stockItem] ?? 0, unitPrice() > 0 ? Math.floor((p.stats[shop.currency] ?? 0) / unitPrice()) : 999, 999));
      if (verb === 'qtyask') return qtyModal('qtyset', `Combien de ${offer.name} ?`, maxQty(), c.qty ?? 1);
      if (verb === 'qtyset') {
        c.qty = readQty(values[0], maxQty());
        return {};
      }
      if (verb === 'confirm') {
        if (c.mode !== 'place' && c.mode !== 'takeaway') throw new RuleError('⚠️ Choisis un service disponible.');
        const qty = Math.max(1, c.qty ?? 1);
        const price = unitPrice() * qty;
        // Ordre : paiement puis stock, le tout atomique.
        applyAction(ctx, { type: 'stat.add', stat: shop.currency, amount: -price });
        if ((inventoryOf(ctx, shop.inventory)[offer.stockItem] ?? 0) < qty)
          throw new RuleError(qty > 1 ? `⚠️ Stock insuffisant pour ${qty} : commande annulée.` : '⚠️ Stock épuisé : commande annulée.', back);
        applyAction(ctx, { type: 'item.take', item: offer.stockItem, qty, inventory: shop.inventory });
        let msg: string;
        const mode = c.mode;
        if (mode === 'takeaway') {
          applyAction(ctx, { type: 'item.give', item: offer.takeaway!.item, qty });
          msg = `🎒 ${itemName(ctx.world, offer.takeaway!.item)}${qty > 1 ? ` ×${qty}` : ''} ajouté à ton inventaire.`;
        } else {
          const before = ctx.changes.length;
          for (let i = 0; i < qty; i++) for (const e of offer.effects) applyAction(ctx, e);
          const fx = describeChanges(ctx, ctx.changes.slice(before));
          msg = `🍽️ ${offer.name}${qty > 1 ? ` ×${qty}` : ''} consommé !${fx ? ' ' + fx + '.' : ''}`;
        }
        Object.assign(c, { shop: '', offer: '', mode: '', qty: 1 });
        lordIncome(ctx, ctx.building, price, 'share');
        questTag(ctx, `buy:${ctx.building.id}/${offer.id}`, qty);
        questTag(ctx, `shop:${ctx.building.id}/${shop.id}`, qty);
        if (mode === 'place') questTag(ctx, `consume:${offer.stockItem}`, qty);
        return {
          goto: back,
          notice: `✅ ${msg} −${money(ctx, shop.currency, price)} · Solde : ${money(ctx, shop.currency, p.stats[shop.currency] ?? 0)}.`,
        };
      }
      return {};
    }

    case 'production.stations': {
      const prod = findModule(ctx.building, w.production, 'production');
      const st = env.local(() => ({ selected: -1 }));
      if (verb !== 'station') return {};
      requireJob(ctx, prod.job);
      const i = Number(arg);
      const stations = ctx.state.stations[scopeKey(ctx.building.id, prod.id)]!;
      if (!(i >= 0 && i < stations.length)) throw new RuleError('Poste inconnu.');
      const s = stations[i];
      if (!s) {
        const pick = env.ui('production', () => ({ module: '', station: -1 }));
        Object.assign(pick, { module: prod.id, station: i });
        return { goto: w.recipeScreen };
      }
      if (ctx.now < s.endsAt) {
        st.selected = st.selected === i ? -1 : i;
        return {};
      }
      // Récupération : sorties dans la réserve, XP au récupérateur.
      const recipe = prod.recipes.find((r) => r.id === s.recipe);
      let wage = 0;
      let unpaid = '';
      stations[i] = null;
      st.selected = -1;
      if (recipe) {
        for (const [it, q] of Object.entries(recipe.outputs)) applyAction(ctx, { type: 'item.give', item: it, qty: q, inventory: prod.outputInventory });
        const xp = (recipe.xp ?? prod.xp).collect;
        if (prod.job && xp) applyAction(ctx, { type: 'job.xp', job: prod.job, amount: xp });
        if (recipe.pay?.amount) {
          // Bâtiment possédé : la paie sort de la bourse du propriétaire (ce qu'il peut payer).
          const byOwner = ownerPay(ctx, ctx.building, recipe.pay.stat, recipe.pay.amount, 'wages', false);
          wage = byOwner ?? recipe.pay.amount;
          if (wage) applyAction(ctx, { type: 'stat.add', stat: recipe.pay.stat, amount: wage });
          if (byOwner !== null && byOwner < recipe.pay.amount) unpaid = ` ⚠️ ${ctx.state.lords?.[ctx.building.id] ? 'Le propriétaire' : 'La Couronne'} n’a pu te payer que ${money(ctx, recipe.pay.stat, byOwner)} sur ${money(ctx, recipe.pay.stat, recipe.pay.amount)}.`;
        }
        questTag(ctx, `production:${ctx.building.id}/${recipe.id}`);
      }
      const job = prod.job ? findJob(ctx.world, prod.job)?.name : '';
      const xp = recipe ? (recipe.xp ?? prod.xp).collect : 0;
      const pay = (wage ? ` +${money(ctx, recipe!.pay!.stat, wage)} de paie.` : '') + unpaid;
      return {
        notice: `✅ ${recipe?.name ?? 'Production'} récupéré !${xp && job ? ` +${xp} XP ${job.toLowerCase()}.` : ''}${pay}${s.by !== ctx.playerId ? ` Lancé par <@${s.by}>.` : ''}`,
      };
    }

    case 'production.recipes': {
      const prod = findModule(ctx.building, w.production, 'production');
      const local = env.local(() => ({ recipe: '' }));
      if (verb === 'recipe') {
        local.recipe = value;
        return {};
      }
      if (verb === 'start') {
        requireJob(ctx, prod.job);
        const pick = env.ui('production', () => ({ module: '', station: -1 }));
        const recipe = prod.recipes.find((r) => r.id === local.recipe);
        const stations = ctx.state.stations[scopeKey(ctx.building.id, prod.id)]!;
        local.recipe = '';
        if (!recipe || pick.module !== prod.id || !(pick.station >= 0) || stations[pick.station] !== null)
          throw new RuleError(`⚠️ ${prod.stationName} déjà utilisé(e). Recommence.`, w.backScreen);
        if (recipe.level > jobLevelFor(ctx, prod) || !evaluate(ctx, recipe.when).ok || !feasible(ctx, prod, recipe))
          throw new RuleError('⚠️ Recette devenue indisponible : stocks ou niveau insuffisants.');
        for (const [it, q] of Object.entries(recipe.inputs)) applyAction(ctx, { type: 'item.take', item: it, qty: q, inventory: prod.inputInventory });
        stations[pick.station] = { recipe: recipe.id, by: ctx.playerId, startedAt: ctx.now, endsAt: ctx.now + scaled(ctx, recipe.durationSec) * 1000 };
        questTag(ctx, `cook:${ctx.building.id}/${recipe.id}`);
        if (prod.startSound) applyAction(ctx, { type: 'audio.play', sound: prod.startSound });
        const xp = (recipe.xp ?? prod.xp).start;
        if (prod.job && xp) applyAction(ctx, { type: 'job.xp', job: prod.job, amount: xp });
        pick.station = -1;
        const job = prod.job ? findJob(ctx.world, prod.job)?.name : '';
        return { goto: w.backScreen, notice: `🔥 ${recipe.name} lancé !${xp && job ? ` +${xp} XP ${job.toLowerCase()}.` : ''}` };
      }
      return {};
    }

    case 'inventory.stock': {
      if (verb === 'view') env.ui(`stock:${env.screenId}`, () => ({ view: 0 })).view = Number(arg) || 0;
      return {};
    }

    case 'buyback.sell': {
      const buy = findModule(ctx.building, w.buyback, 'buyback');
      const sell = env.ui(`sell:${buy.id}`, () => ({ item: '', qty: 1 }));
      if (verb === 'item') {
        sell.item = value;
        sell.qty = 1;
        return {};
      }
      if (verb === 'qty') {
        sell.qty = Math.max(1, Number(arg) || 1);
        return {};
      }
      if (verb === 'qtyask') {
        const have = sell.item ? p.items[sell.item] ?? 0 : 0;
        if (!have) throw new RuleError('⚠️ Choisis d’abord une ressource.');
        return qtyModal('qtyset', `Combien de ${itemName(ctx.world, sell.item).replace(/\*/g, '')} ?`, have, sell.qty);
      }
      if (verb === 'qtyset') {
        sell.qty = readQty(values[0], p.items[sell.item] ?? 0);
        return {};
      }
      if (verb === 'sell') {
        const item = sell.item;
        const qty = sell.qty;
        if (!item || buy.prices[item] === undefined || (p.items[item] ?? 0) < qty)
          throw new RuleError('⚠️ Inventaire modifié : vente impossible.');
        const inv = inventoryOf(ctx, buy.inventory);
        const before = inv[item] ?? 0;
        const amount = buybackQuote(buy, item, before, qty, targetOf(ctx, buy.inventory, item));
        // Bâtiment possédé : c'est son propriétaire qui rachète (refusé si sa bourse ne suffit pas).
        ownerPay(ctx, ctx.building, buy.currency, amount, 'buyback', true);
        applyAction(ctx, { type: 'item.take', item, qty });
        applyAction(ctx, { type: 'item.give', item, qty, inventory: buy.inventory });
        applyAction(ctx, { type: 'stat.add', stat: buy.currency, amount });
        sell.item = '';
        sell.qty = 1;
        return {
          notice: `✅ **${itemName(ctx.world, item)} ×${qty} livré(s) !** +${money(ctx, buy.currency, amount)} · Stock ${before} → ${before + qty} · Bourse : ${money(ctx, buy.currency, p.stats[buy.currency] ?? 0)}.`,
        };
      }
      return {};
    }

    case 'dialogue': {
      const dlg = findModule(ctx.building, w.dialogue, 'dialogue');
      const st = env.local(() => ({ node: dlg.start, visits: {} as Record<string, number> }));
      const goNode = (id: Id) => {
        st.node = id;
        st.visits[id] = (st.visits[id] ?? 0) + 1;
        questTag(ctx, `dialogue:${ctx.building.id}/${id}`);
      };
      if (verb === 'exit') return { goto: w.exitScreen };
      if (verb === 'topics') {
        goNode(dlg.start);
        return {};
      }
      if (verb === 'choice') {
        const node = dlg.nodes.find((n) => n.id === st.node) ?? dlg.nodes.find((n) => n.id === dlg.start)!;
        const choice = node.choices[Number(arg)];
        if (!choice) throw new RuleError('Choix inconnu.');
        const v = evaluate(ctx, choice.when);
        if (!v.ok) throw new RuleError(`Ce choix n'est pas disponible (${v.reason}).`);
        if (choice.goto) goNode(choice.goto);
        if (choice.screen) return { goto: choice.screen };
      }
      return {};
    }

    case 'activity.board': {
      const mod = findModule(ctx.building, w.activity, 'activity');
      const a = mod.activities.find((x) => x.id === arg);
      if (!a) throw new RuleError('Activité inconnue (contenu modifié ?).');
      const key = activityKey(ctx, mod, a);
      if (verb === 'start') {
        if (p.activities[key]) throw new RuleError('⏳ Cette activité est déjà en cours.');
        const lock = activityLock(ctx, mod, a);
        if (lock) throw new RuleError(`🔒 ${lock.text}`);
        const tool = pickTool(ctx, a);
        if (a.tool && tool) applyAction(ctx, { type: 'tool.wear', item: tool, amount: a.tool.wear });
        for (const c of activityCosts(ctx, a)) applyAction(ctx, c);
        // Le hasard est tiré au lancement (selon le lieu, le niveau et l'outil) : relancer l'interface ne change pas le résultat.
        let results = rollResults(a, env.random, resultWeights(ctx, a));
        // Maladresse (palier d'ivresse…) : l'effort est dépensé, rien n'est récolté. Tirée au lancement, comme le reste.
        let fumble: string | undefined;
        for (const { level } of a.job ? activeLevels(ctx.world, p) : [])
          if (!fumble && level.fumble && env.random() < level.fumble) fumble = `${level.emoji ?? ''} ${level.name}`.trim();
        if (fumble) results = [];
        if (!a.durationSec) return { notice: claimActivity(ctx, mod, a, results, fumble) };
        p.activities[key] = { startedAt: ctx.now, endsAt: ctx.now + scaled(ctx, a.durationSec) * 1000, results, ...(fumble ? { fumble } : {}) };
        return { notice: `${a.emoji ?? '⏳'} **${a.name}** lancé(e) : retour dans ${duration(scaled(ctx, a.durationSec))}.` };
      }
      if (verb === 'claim') {
        const pending = p.activities[key];
        if (!pending) throw new RuleError('Rien à récupérer.');
        if (ctx.now < pending.endsAt) throw new RuleError(`⏳ Encore ${mmss(pending.endsAt - ctx.now)}.`);
        return { notice: claimActivity(ctx, mod, a, pending.results, pending.fumble) };
      }
      return {};
    }

    case 'objective.board': {
      const mod = findModule(ctx.building, w.objective, 'objective');
      const st = objectiveState(ctx, mod.id);
      const sel = env.ui(`objective:${mod.id}`, () => ({ item: '', qty: 1 }));
      if (verb === 'item') {
        sel.item = value;
        sel.qty = 1;
        return {};
      }
      if (verb === 'qty') {
        sel.qty = Math.max(1, Number(arg) || 1);
        return {};
      }
      if (verb === 'give') {
        if (st.completedAt) throw new RuleError('Cet objectif est déjà atteint.');
        const goal = mod.goals[sel.item];
        if (!goal) throw new RuleError('Choisis ce que tu apportes.');
        const remaining = goal - (st.progress[sel.item] ?? 0);
        const qty = Math.min(sel.qty, remaining, p.items[sel.item] ?? 0);
        if (qty <= 0) throw new RuleError(remaining <= 0 ? 'Cette ressource est déjà complète.' : 'Tu n’en as plus.');
        applyAction(ctx, { type: 'item.take', item: sel.item, qty });
        const r = contributeObjective(ctx, ctx.building.id, mod.id, sel.item, qty);
        let notice = `🤝 Merci ! ${qty} ${itemName(ctx.world, sel.item)} apporté(s).`;
        const unit = mod.unitRewards?.[sel.item];
        if (mod.currency && unit) notice += ` +${money(ctx, mod.currency, unit * qty)}.`;
        if (mod.xpPerUnit) notice += ` +${mod.xpPerUnit.amount * qty} ${findStat(ctx.world, mod.xpPerUnit.stat)?.name ?? ''}.`;
        sel.item = '';
        sel.qty = 1;
        if (r.completed) notice += `\n🎉 **Objectif atteint !** ${pickText(ctx, mod.onComplete?.announce)}`;
        return { notice };
      }
      return {};
    }

    case 'player.tools': {
      if (verb === 'repair' && w.repair) {
        const def = findItem(ctx.world, value);
        if (!def?.tool || (p.items[value] ?? 0) < 1) throw new RuleError('Outil introuvable.');
        const cost = (def.tool.maxDurability - (p.tools[value] ?? 0)) * w.repair.costPerPoint;
        if (cost > 0) applyAction(ctx, { type: 'stat.add', stat: w.repair.currency, amount: -cost });
        applyAction(ctx, { type: 'tool.repair', item: value });
        questTag(ctx, `repair:${value}`);
        questTag(ctx, 'repair');
        return { notice: `🔧 ${itemName(ctx.world, value)} réparé(e) comme neuf·ve. −${money(ctx, w.repair.currency, cost)}.` };
      }
      return {};
    }

    case 'dice': {
      const dice = findModule(ctx.building, w.dice, 'dice');
      const st = env.local(() => ({ me: [] as number[], them: [] as number[], rounds: 0 }));
      if (verb === 'roll') {
        // Tirage côté serveur, jamais réutilisé.
        const roll = () => Array.from({ length: dice.dice }, () => 1 + Math.floor(env.random() * dice.faces));
        st.me = roll();
        st.them = roll();
        st.rounds += 1;
        const sum = (x: number[]) => x.reduce((a, b) => a + b, 0);
        if (sum(st.me) > sum(st.them)) questTag(ctx, `dice:${ctx.building.id}/${dice.id}:win`);
      }
      return {};
    }

    case 'diceDuel':
      return handleDiceDuel(env, findModule(ctx.building, w.diceDuel, 'diceDuel'), verb, arg, values);

    case 'trade':
      return handleTrade(env, findModule(ctx.building, w.trade, 'trade'), verb, arg, values);

    case 'map':
      return handleMap(env, verb, arg, values);

    case 'nav':
      return handleNav(env, verb, arg, values);

    case 'expedition':
      return handleExpedition(env, verb, arg, values);

    case 'map.book':
      return handleBook(env, verb, arg, values);

    case 'building.upgrade':
      return handleUpgrade(env, verb, values);

    case 'recipes.book':
      return handleRecipesBook(env, verb, values);

    case 'stalls.market':
      return handleStalls(env, findModule(ctx.building, w.stalls, 'stalls'), verb, arg, values);
    case 'contracts.board':
      return handleContracts(env, findModule(ctx.building, w.contracts, 'contracts'), verb, arg, values);
    case 'ads.board':
      return handleAds(env, findModule(ctx.building, w.ads, 'ads'), verb, arg, values);
    case 'lordship.manor':
      return handleLordship(env, findModule(ctx.building, w.lordship, 'lordship'), verb, values);
    case 'economy.mint':
      return handleMint(env, verb, values);
    case 'crown.throne':
      return handleThrone(env, verb, values);

    case 'combat.arena':
      if (verb === 'open' && w.openScreen) return { goto: w.openScreen };
      return handleCombat(env, findModule(ctx.building, w.combat, 'combat'), verb, arg, values);

    case 'quest.board': {
      if (verb === 'royal') return { notice: claimRoyal(ctx, arg) };
      if (verb === 'accept') {
        const q = acceptQuest(ctx, arg);
        return { notice: `📜 Quête acceptée : **${q.name}** ${STARS[q.difficulty]}. Tu la retrouves dans « Mon inventaire », dans chaque bâtiment.` };
      }
      if (verb === 'claim') return { notice: claimQuest(ctx) };
      if (verb === 'abandon') {
        const q = abandonQuest(ctx);
        return { notice: q ? `Quête **${q.name}** abandonnée. Choisis-en une autre.` : 'Aucune quête en cours.' };
      }
      if (verb === 'reroll') {
        if (p.quest) throw new RuleError('Termine ou abandonne d’abord ta quête en cours.');
        rerollOffers(ctx);
        return { notice: '🎲 De nouvelles quêtes sont affichées.' };
      }
      return {};
    }

    case 'player.sheet': {
      if (verb === 'deliver') return { notice: questDeliver(ctx, arg) };
      if (verb === 'claim' || verb === 'royal') {
        const st = env.local(() => ({ claimed: '' }));
        if (verb === 'claim') {
          const r = claimQuestDetail(ctx);
          const sys = ctx.world.quests!;
          const won = effectsLine(ctx, [...(sys.rewards?.[String(r.quest.difficulty) as '1' | '2' | '3'] ?? []), ...r.quest.rewards]);
          st.claimed = `🎁 **Récompense de ${r.quest.emoji ?? '📜'} ${r.quest.name} récupérée !**\nTu as gagné : ${won || r.gains || 'rien de plus'}\n-# Choisis ta prochaine quête au panneau des quêtes de la Place.`;
        } else st.claimed = claimRoyal(ctx, arg);
        return {};
      }
      return {};
    }

    default:
      break;
  }
  return {};
}

/** Articles proposés maintenant (condition de l'article : niveau du bâtiment, phase…). */
const offersOf = (ctx: Ctx, shop: { offers: ShopOffer[] }) => shop.offers.filter((o) => evaluate(ctx, o.when).ok);

/** Durée d'un travail du bâtiment courant selon son niveau. */
const scaled = (ctx: Ctx, sec: number) => Math.max(1, Math.round(sec * levelSpeed(ctx.world, ctx.state, ctx.building.id)));

/** Quêtes du Royaume : celles en cours (avec l'avancement de leur chantier) et les récompenses à récupérer. */
function royalBoard(env: WidgetEnv, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const all = ctx.world.quests?.royal ?? [];
  if (!all.length) return [];
  const open = royalOpen(ctx);
  const toClaim = royalUnclaimed(ctx);
  const doneCount = all.filter((q) => ctx.state.royal?.[q.id]).length;
  const lines = [`### 🏰 Quêtes du Royaume\n-# Communes à tous les habitants · ${doneCount}/${all.length} accomplie${doneCount > 1 ? 's' : ''}. Chacun reçoit sa part de la récompense.`];
  if (!open.length) lines.push(doneCount === all.length ? '🎉 *Le Royaume est bâti : toutes les quêtes du Royaume sont accomplies !*' : '*Rien pour l’instant.*');
  for (const q of open.slice(0, 4)) {
    lines.push('', `**${q.emoji ?? '🏰'} ${q.name}**`);
    const d = pickText(ctx, q.description);
    if (d) lines.push(d);
    if (q.site) {
      const plan = ctx.world.map?.plans?.find((x) => x.building === q.site);
      // Le chantier de ce bâtiment, ou de l'une de ses copies dans une autre région (but « l'un d'eux construit »).
      const alts = new Set([q.site, ...(q.goal.type === 'any' ? q.goal.conditions.flatMap((c) => (c.type === 'built' ? [c.building] : [])) : [])]);
      const site = Object.values(ctx.state.map?.sites ?? {}).find((x) => alts.has(x.plan));
      const lock = plan?.when ? evaluate(ctx, plan.when) : undefined;
      if (lock && !lock.ok && !site) lines.push(`📜 Pas encore possible : ${lock.reason}.`);
      if (plan && site) lines.push(`🏗️ Chantier ouvert : ${Object.entries(plan.costs).map(([i, n]) => `${itemName(ctx.world, i)} ${Math.min(site.progress[i] ?? 0, n)}/${n}`).join(' · ')}`);
      else if (plan) lines.push(`-# 🏗️ Pas encore de chantier. Il faudra : ${Object.entries(plan.costs).map(([i, n]) => `${n} ${itemName(ctx.world, i)}`).join(', ')}.`);
    }
  }
  if (open.length > 4) lines.push(`-# … et ${open.length - 4} autre(s).`);
  const out: RTopLevel[] = [box(lines.join('\n').slice(0, 3000), accent)];
  if (toClaim.length) out.push({ type: 'row', items: toClaim.slice(0, 5).map((q) => button(env.id('royal', q.id), `Récompense : ${q.name}`.slice(0, 80), 'success', '🎁')) });
  return out;
}

/** Libellé de bouton d'une offre pour d'éventuels usages externes. */
export const describeOffer = (ctx: Ctx, o: ShopOffer) => `${o.name} — ${effectsLine(ctx, o.effects)}`;
export type { BuybackModule };
