/**
 * Amélioration des bâtiments (widget building.upgrade) : chantier collectif vers le niveau suivant.
 * Tout le monde livre les matériaux ; à la dernière livraison, le bâtiment monte d'un niveau (stock max, travaux
 * plus rapides ou plus rentables, activités et articles réservés au niveau). Tout passe par la transaction (ctx).
 */
import type { BuildingDef, BuildingLevelDef, Id } from './model.ts';
import type { RTopLevel } from './components.ts';
import { type Ctx, RuleError, applyAction, buildingLevel, describeChanges, itemName, knows } from './rules.ts';
import { knowledgeUnlocks } from './codex.ts';
import { checkRoyal, questTag } from './quests.ts';
import { applyTimes } from './map.ts';

export interface UpgradeEnv {
  ctx: Ctx;
  id(verb: string, arg?: string): string;
}

const pct = (f: number) => `${f > 1 ? '+' : '−'}${Math.round(Math.abs(f - 1) * 100)} %`;

/** Ce que donne un niveau, en mots. */
export function levelEffects(b: BuildingDef, l: BuildingLevelDef): string[] {
  const out: string[] = [];
  if (l.speed && l.speed !== 1) out.push(`⏱️ travaux ${l.speed < 1 ? 'plus rapides' : 'plus lents'} (durée ${pct(l.speed)})`);
  if (l.yield && l.yield !== 1) out.push(`📦 récoltes ${pct(l.yield)}`);
  for (const [inv, max] of Object.entries(l.max ?? {})) {
    const m = b.modules.find((x) => x.id === inv);
    out.push(`🏛️ ${m?.name ?? inv} : jusqu’à ${max} de chaque`);
  }
  return out;
}

function remaining(l: BuildingLevelDef, progress: Record<Id, number>) {
  return Object.entries(l.costs)
    .map(([item, need]) => ({ item, need, have: progress[item] ?? 0 }))
    .filter((x) => x.have < x.need);
}

export function renderUpgrade(env: UpgradeEnv, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const b = ctx.building;
  const levels = b.levels ?? [];
  const lvl = buildingLevel(ctx.state, b.id);
  const current = lvl > 1 ? levels[lvl - 2] : undefined;
  const next = levels[lvl - 1];
  const lines = [`### 🔨 Améliorer : ${b.emoji ? b.emoji + ' ' : ''}${b.name}`, `-# Niveau **${lvl}**${current?.name ? ` · ${current.name}` : ''}. Tout le monde peut livrer : le bâtiment monte d’un niveau à la dernière livraison.`];
  if (current) {
    const fx = levelEffects(b, current);
    if (fx.length) lines.push(`**Aujourd’hui :** ${fx.join(' · ')}`);
  }
  if (!levels.length) return [{ type: 'container', accent, children: [{ type: 'text', content: `${lines[0]}\n*Ce bâtiment ne s’améliore pas.*` }] }];
  if (!next) {
    // On ne dit jamais aux joueurs jusqu'où un bâtiment peut monter (sensation d'infini, demandé par Louis).
    lines.push('', '🏗️ *Les maîtres d’œuvre du Roi réfléchissent encore au prochain agrandissement…*');
    return [{ type: 'container', accent, children: [{ type: 'text', content: lines.join('\n') }] }];
  }
  const progress = ctx.state.upgrades?.[b.id]?.progress ?? {};
  lines.push('', `**Niveau ${lvl + 1}${next.name ? ` · ${next.name}` : ''}**`);
  if (next.description) lines.push(`*${next.description}*`);
  const fx = levelEffects(b, next);
  if (fx.length) lines.push(fx.join(' · '));
  lines.push(...Object.entries(next.costs).map(([item, need]) => `${(progress[item] ?? 0) >= need ? '✅' : '▫️'} ${itemName(ctx.world, item)} : ${Math.min(progress[item] ?? 0, need)}/${need}`));
  const out: RTopLevel[] = [{ type: 'container', accent, children: [{ type: 'text', content: lines.join('\n').slice(0, 3800) }] }];
  const left = remaining(next, progress);
  const mine = left.filter((x) => (ctx.player.items[x.item] ?? 0) > 0);
  if (mine.length)
    out.push({
      type: 'row',
      items: [
        {
          type: 'select',
          customId: env.id('deliver'),
          placeholder: '📦 Livrer pour l’amélioration…',
          options: mine.slice(0, 25).map((x) => ({ label: `${itemName(ctx.world, x.item)} (tu en as ${ctx.player.items[x.item]}, il en manque ${x.need - x.have})`.slice(0, 100), value: x.item })),
        },
      ],
    });
  // Lecture seule : sans créer la réserve dans l'état.
  const r = ctx.world.map?.reserve;
  const reserve = r ? ctx.state.inventories[`${r.building}/${r.inventory}`] : undefined;
  const fromReserve = reserve ? left.filter((x) => (reserve[x.item] ?? 0) > 0) : [];
  if (fromReserve.length)
    out.push({
      type: 'row',
      items: [
        {
          type: 'select',
          customId: env.id('reserve'),
          placeholder: '🏛️ Livrer depuis la réserve du village…',
          options: fromReserve.slice(0, 25).map((x) => ({ label: `${itemName(ctx.world, x.item)} (réserve : ${reserve![x.item]}, il en manque ${x.need - x.have})`.slice(0, 100), value: x.item })),
        },
      ],
    });
  if (!mine.length && !fromReserve.length) out.push({ type: 'text', content: '-# Tu n’as rien de ce qui manque : fouille, travaille ou échange, puis reviens livrer.' });
  return out;
}

export function handleUpgrade(env: UpgradeEnv, verb: string, values: string[]): { notice?: string } {
  if (verb === 'deliver') return { notice: deliverUpgrade(env.ctx, values[0] ?? '', false) };
  if (verb === 'reserve') return { notice: deliverUpgrade(env.ctx, values[0] ?? '', true) };
  return {};
}

export function deliverUpgrade(ctx: Ctx, item: Id, fromReserve: boolean): string {
  const b = ctx.building;
  const lvl = buildingLevel(ctx.state, b.id);
  const next = b.levels?.[lvl - 1];
  if (!next) throw new RuleError('Aucun nouvel agrandissement n’est prévu pour l’instant.');
  const up = ((ctx.state.upgrades ??= {})[b.id] ??= { progress: {}, contributors: {} });
  const left = remaining(next, up.progress).find((x) => x.item === item);
  if (!left) throw new RuleError('Ce matériau n’est plus attendu pour l’amélioration.');
  const r = ctx.world.map?.reserve;
  const reserve = fromReserve && r ? (ctx.state.inventories[`${r.building}/${r.inventory}`] ??= {}) : undefined;
  if (fromReserve && !reserve) throw new RuleError('Il n’y a pas de réserve commune.');
  const stock = reserve ?? ctx.player.items;
  const qty = Math.min(stock[item] ?? 0, left.need - left.have);
  if (qty <= 0) throw new RuleError(fromReserve ? `La réserve n’a plus de ${itemName(ctx.world, item)}.` : `Tu n’as pas de ${itemName(ctx.world, item)}.`);
  const before = ctx.changes.length;
  if (reserve) {
    reserve[item] = (reserve[item] ?? 0) - qty;
    if (!reserve[item]) delete reserve[item];
  } else applyAction(ctx, { type: 'item.take', item, qty });
  up.progress[item] = left.have + qty;
  up.contributors[ctx.playerId] = (up.contributors[ctx.playerId] ?? 0) + qty;
  questTag(ctx, 'upgrade:deliver', qty);
  // Mêmes gains que pour les chantiers de la carte, par matériau livré de son sac.
  if (!reserve) applyTimes(ctx, ctx.world.map?.deliverRewards, qty);
  const gains = describeChanges(ctx, ctx.changes.slice(before).filter((c) => !(c.kind === 'item' && c.item === item && c.delta < 0)));
  const what = `${qty} × ${itemName(ctx.world, item)}`;
  if (remaining(next, up.progress).length) return `📦 ${reserve ? 'Tu puises dans la réserve et livres' : 'Tu livres'} ${what} pour l’amélioration.${gains ? `\n${gains}` : ''}`;
  // Dernière livraison : niveau suivant.
  (ctx.state.levels ??= {})[b.id] = lvl + 1;
  delete ctx.state.upgrades![b.id];
  questTag(ctx, `upgrade:${b.id}`);
  questTag(ctx, `upgrade:${b.id}:${lvl + 1}`);
  ctx.events.push({ type: 'announce', text: `🔨 **${b.emoji ? b.emoji + ' ' : ''}${b.name}** passe au niveau ${lvl + 1}${next.name ? ` : ${next.name}` : ''} !${levelEffects(b, next).length ? ` ${levelEffects(b, next).join(' · ')}.` : ''}`, source: 'Améliorations' });
  checkRoyal(ctx);
  return `🔨 Dernière livraison : **${b.name}** passe au niveau ${lvl + 1} !${gains ? `\n${gains}` : ''}`;
}

// ---------------------------------------------------------------------------
// Carnet de recettes (widget recipes.book)
// ---------------------------------------------------------------------------

/** Les recettes et plans connus du joueur (et du Royaume), page par page, avec ce qu'ils permettent. */
export function renderRecipesBook(env: UpgradeEnv & { local<T extends object>(init: () => T): T }, accent?: number): RTopLevel[] {
  const { ctx } = env;
  const all = ctx.world.knowledge ?? [];
  const known = all.filter((k) => knows(ctx.state, ctx.player, k.id, ctx.world));
  const st = env.local(() => ({ page: 0 }));
  const pages = Math.max(1, known.length);
  st.page = Math.min(st.page, pages - 1);
  const head = `### 📚 Carnet de recettes\n-# Tu connais ${known.length} recette${known.length > 1 ? 's' : ''} ou plan${known.length > 1 ? 's' : ''} sur ${all.length}. Les autres se trouvent en fouillant, dans les ruines, en récompense… Lis un parchemin (🎒 Mon inventaire) pour l’apprendre.`;
  if (!known.length) return [{ type: 'container', accent, children: [{ type: 'text', content: `${head}\n\n*Ton carnet est encore vide.*` }] }];
  const k = known[st.page]!;
  const unlocks = knowledgeUnlocks(ctx.world, k.id);
  const body = [
    `## ${k.emoji ? k.emoji + ' ' : ''}${k.name}`,
    `-# ${k.kind === 'plan' ? 'Plan' : 'Recette'}${k.shared ? ' · connu de tout le Royaume' : ''}`,
    ...(k.description ? [`*${k.description}*`] : []),
    ...unlocks.map((e) => `**${e.where}** — ${e.how}${e.needs ? `\n> Il faut : ${e.needs}` : ''}${e.conditions.length ? `\n> Conditions : ${e.conditions.join(', ')}` : ''}`),
  ].join('\n');
  const out: RTopLevel[] = [{ type: 'container', accent, children: [{ type: 'text', content: head }, { type: 'text', content: body.slice(0, 3000) }] }];
  if (known.length > 1)
    out.push({
      type: 'row',
      items: [
        {
          type: 'select',
          customId: env.id('open'),
          placeholder: '📖 Ouvrir une autre page…',
          options: known.slice(0, 25).map((x, i) => ({ label: x.name.slice(0, 100), value: String(i), emoji: x.emoji, default: i === st.page })),
        },
      ],
    });
  return out;
}

export function handleRecipesBook(env: UpgradeEnv & { local<T extends object>(init: () => T): T }, verb: string, values: string[]): { notice?: string } {
  const st = env.local(() => ({ page: 0 }));
  if (verb === 'open') st.page = Math.max(0, Number(values[0]) || 0);
  return {};
}
