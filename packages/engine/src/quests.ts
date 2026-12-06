/**
 * Quêtes personnelles : propositions tirées selon le niveau, une quête à la fois,
 * étapes (visiter, livrer, compter), récompenses, jamais deux fois la même.
 * Tout passe par le Ctx d'une transaction : un échec annule tout.
 */
import type { CompareOp, Id, QuestDef, QuestLevel, QuestStep, RoyalQuestDef } from './model.ts';
import { type Ctx, RuleError, applyAction, describeChanges, evaluate, itemName, pickText } from './rules.ts';
import { gazetteAct } from './gazette.ts';

export const STARS = ['', '★', '★★', '★★★'] as const;

export function questLevel(ctx: Ctx, xp?: number): QuestLevel | undefined {
  const sys = ctx.world.quests;
  if (!sys) return undefined;
  const value = xp ?? ctx.player.stats[sys.xpStat] ?? 0;
  const sorted = [...sys.levels].sort((a, b) => a.minXp - b.minXp);
  let level = sorted[0];
  for (const l of sorted) if (value >= l.minXp) level = l;
  return level;
}

export function nextLevel(ctx: Ctx): QuestLevel | undefined {
  const sys = ctx.world.quests;
  if (!sys) return undefined;
  const xp = ctx.player.stats[sys.xpStat] ?? 0;
  return [...sys.levels].sort((a, b) => a.minXp - b.minXp).find((l) => l.minXp > xp);
}

export const findQuest = (ctx: Ctx, id: Id | undefined) => (id ? ctx.world.quests?.quests.find((q) => q.id === id) : undefined);

/** Quête proposable à ce joueur, maintenant. */
export function questAvailable(ctx: Ctx, q: QuestDef): boolean {
  const p = ctx.player;
  if (p.questsDone.includes(q.id) || p.quest?.id === q.id) return false;
  if (!evaluate(ctx, q.when).ok) return false;
  if (q.unique) for (const [id, other] of Object.entries(ctx.state.players)) if (id !== ctx.playerId && other.quest?.id === q.id) return false;
  return true;
}

/** Hasard reproductible : les propositions restent les mêmes tant que rien ne change. */
function seeded(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Propositions du panneau, pondérées par le niveau (la quête « en vedette » d'abord).
 * Elles changent après une quête réussie, un abandon ou un nouveau tirage, et quand l'une n'est plus disponible.
 */
export function currentOffers(ctx: Ctx): QuestDef[] {
  const sys = ctx.world.quests;
  if (!sys) return [];
  const p = ctx.player;
  const pool = sys.quests.filter((q) => questAvailable(ctx, q)).sort((a, b) => a.id.localeCompare(b.id));
  const random = seeded(`${ctx.playerId}|${p.questDraws ?? 0}|${p.questsDone.length}|${pool.map((q) => q.id).join(',')}`);
  const out: QuestDef[] = pool.filter((q) => q.featured).slice(0, sys.offers);
  const weights = questLevel(ctx)?.weights ?? [1, 1, 1];
  // Tirage sans remise : les quêtes pas encore proposées d'abord ; celles déjà vues seulement s'il en manque.
  const seen = new Set(p.questSeen ?? []);
  const others = pool.filter((q) => !out.includes(q));
  drawInto(out, others.filter((q) => !seen.has(q.id)), sys.offers, weights, random);
  drawInto(out, others.filter((q) => seen.has(q.id)), sys.offers, weights, random);
  return out;
}

/** Complète `out` jusqu'à `n` quêtes tirées dans `rest`, une difficulté au hasard selon le niveau. */
function drawInto(out: QuestDef[], rest: QuestDef[], n: number, weights: readonly number[], random: () => number) {
  while (out.length < n && rest.length) {
    // Une difficulté au hasard selon le niveau, parmi celles qui ont encore des quêtes.
    const tiers = ([1, 2, 3] as const).filter((d) => rest.some((q) => q.difficulty === d) && (weights[d - 1] ?? 0) > 0);
    const total = tiers.reduce((s, d) => s + (weights[d - 1] ?? 0), 0);
    if (!tiers.length || total <= 0) break; // le niveau n'autorise aucune des difficultés restantes
    let x = random() * total;
    let pick: 1 | 2 | 3 = tiers.at(-1)!;
    for (const d of tiers) {
      x -= (weights[d - 1] ?? 0);
      if (x < 0) {
        pick = d;
        break;
      }
    }
    const candidates = rest.filter((q) => q.difficulty === pick);
    const q = candidates[Math.floor(random() * candidates.length)]!;
    out.push(q);
    rest = rest.filter((x) => x !== q);
  }
}

/**
 * Nouveau tirage : les quêtes affichées jusque-là sont marquées « déjà proposées ». Quand toutes les quêtes
 * disponibles l'ont été, un nouveau tour commence (seules celles qu'on vient de voir restent marquées).
 */
export function nextDraw(ctx: Ctx) {
  const sys = ctx.world.quests;
  const p = ctx.player;
  if (sys) {
    const shown = currentOffers(ctx).filter((q) => !q.featured).map((q) => q.id);
    const seen = new Set([...(p.questSeen ?? []), ...shown]);
    const pool = sys.quests.filter((q) => !q.featured && questAvailable(ctx, q));
    // Les quêtes réussies ou disparues ne comptent plus.
    const live = [...seen].filter((id) => pool.some((q) => q.id === id) || id === p.quest?.id);
    p.questSeen = pool.length && pool.every((q) => seen.has(q.id)) ? shown.filter((id) => id !== p.quest?.id) : live;
  }
  p.questDraws = (p.questDraws ?? 0) + 1;
}

export function acceptQuest(ctx: Ctx, id: Id): QuestDef {
  const p = ctx.player;
  if (p.quest) throw new RuleError('Tu as déjà une quête en cours : termine-la ou abandonne-la.');
  const q = currentOffers(ctx).find((x) => x.id === id);
  if (!q) throw new RuleError('Cette quête n’est plus proposée.');
  nextDraw(ctx); // nouvelles propositions au prochain passage
  p.quest = { id, since: ctx.now, progress: {} };
  // Une étape déjà remplie par la situation (visiter ce lieu) compte tout de suite.
  questVisit(ctx, ctx.building.id);
  return q;
}

export function abandonQuest(ctx: Ctx): QuestDef | undefined {
  if (ctx.player.quest?.done) throw new RuleError('Ta quête est réussie : récupère plutôt ta récompense.');
  const q = findQuest(ctx, ctx.player.quest?.id);
  nextDraw(ctx);
  ctx.player.quest = undefined;
  return q;
}

export function rerollOffers(ctx: Ctx) {
  const sys = ctx.world.quests;
  const p = ctx.player;
  const until = (p.questRerollAt ?? 0) + (sys?.rerollMinutes ?? 0) * 60_000;
  if (p.questRerollAt && ctx.now < until) throw new RuleError(`Nouveau tirage possible dans ${Math.ceil((until - ctx.now) / 60_000)} min.`);
  p.questRerollAt = ctx.now;
  nextDraw(ctx);
}

/** Quête en cours devenue indisponible (fin de sa fenêtre) : rendue sans pénalité. */
export function dropExpiredQuest(ctx: Ctx): QuestDef | undefined {
  if (!ctx.player.quest || ctx.player.quest.done) return undefined;
  const q = findQuest(ctx, ctx.player.quest.id);
  if (q && evaluate(ctx, q.when).ok) return undefined;
  ctx.player.quest = undefined;
  if (q) ctx.notes?.push(`📜 La quête **${q.name}** n’est plus d’actualité. Passe au panneau des quêtes de la Place pour en choisir une autre.`);
  return q;
}

// ---------------------------------------------------------------------------
// Avancement
// ---------------------------------------------------------------------------

export function stepTarget(s: QuestStep): number {
  return s.kind === 'visit' ? (s.building ? 1 : (s.count ?? 1)) : s.kind === 'deliver' ? s.qty : s.target;
}

export function stepDone(ctx: Ctx, s: QuestStep): boolean {
  return (ctx.player.quest?.progress[s.id] ?? 0) >= stepTarget(s);
}

/** Étapes qui acceptent de l'avancement maintenant (la première non faite si la quête est ordonnée). */
function openSteps(ctx: Ctx, q: QuestDef): QuestStep[] {
  const pending = q.steps.filter((s) => !stepDone(ctx, s));
  return q.ordered ? pending.slice(0, 1) : pending;
}

function bump(ctx: Ctx, s: QuestStep, n: number) {
  const prog = ctx.player.quest!.progress;
  prog[s.id] = Math.min(stepTarget(s), (prog[s.id] ?? 0) + n);
}

export function questVisit(ctx: Ctx, building: Id) {
  const q = findQuest(ctx, ctx.player.quest?.id);
  if (!q) return;
  let moved = false;
  for (const s of openSteps(ctx, q)) {
    if (s.kind !== 'visit') continue;
    if (s.building) {
      if (s.building === building) bump(ctx, s, 1), (moved = true);
    } else {
      const seen = ((ctx.player.quest!.seen ??= {})[s.id] ??= []);
      if (!seen.includes(building)) {
        seen.push(building);
        bump(ctx, s, 1);
        moved = true;
      }
    }
  }
  if (moved) completeIfDone(ctx, q);
}

export function questTag(ctx: Ctx, tag: string, amount = 1) {
  gazetteAct(ctx, tag, amount);
  const q = findQuest(ctx, ctx.player.quest?.id);
  if (!q || amount <= 0) return;
  let moved = false;
  // Dans une instance (« camp~2 »), le repère compte aussi sous le nom du modèle (« camp »).
  const generic = tag.replace(/([^:/~]+)~\d+/, '$1');
  for (const s of openSteps(ctx, q))
    if (s.kind === 'count' && (s.tags.includes(tag) || s.tags.includes(generic))) {
      bump(ctx, s, amount);
      moved = true;
    }
  if (moved) completeIfDone(ctx, q);
}

/** Livraison d'une étape « livrer », dans le bon bâtiment. */
export function questDeliver(ctx: Ctx, stepId: Id): string {
  const q = findQuest(ctx, ctx.player.quest?.id);
  const s = q?.steps.find((x) => x.id === stepId);
  if (!q || !s || s.kind !== 'deliver') throw new RuleError('Rien à livrer pour ta quête.');
  if (!openSteps(ctx, q).includes(s)) throw new RuleError(stepDone(ctx, s) ? 'Cette livraison est déjà faite.' : 'Termine d’abord l’étape précédente.');
  if (s.building !== ctx.building.id) throw new RuleError('Ce n’est pas ici qu’il faut livrer.');
  const missing = s.qty - (ctx.player.quest!.progress[s.id] ?? 0);
  const qty = Math.min(missing, ctx.player.items[s.item] ?? 0);
  if (qty <= 0) throw new RuleError(`Il te faut ${itemName(ctx.world, s.item)} pour cette livraison.`);
  applyAction(ctx, { type: 'item.take', item: s.item, qty });
  bump(ctx, s, qty);
  const note = `📦 Livré : ${qty} ${itemName(ctx.world, s.item)}.`;
  completeIfDone(ctx, q);
  return note;
}

function completeIfDone(ctx: Ctx, q: QuestDef) {
  if (ctx.player.quest?.done || !q.steps.every((s) => stepDone(ctx, s))) return;
  const p = ctx.player;
  p.questsDone.push(q.id);
  gazetteAct(ctx, 'quest:done', 1);
  p.questDraws = (p.questDraws ?? 0) + 1;
  const sys = ctx.world.quests!;
  if (sys.claimAtBoard || sys.claimInInventory) {
    // Réussie, mais la récompense attend (panneau ou inventaire) : la quête reste affichée jusque-là.
    p.quest!.done = true;
    const msg = pickText(ctx, q.success);
    const where = sys.claimInInventory ? 'dans 🎒 Mon inventaire' : 'au panneau des quêtes de la Place';
    ctx.notes?.push(`🏆 **Quête terminée : ${q.name}** ${STARS[q.difficulty]}${msg ? `\n${msg}` : ''}\n🎁 Va récupérer ta récompense ${where}.`);
    return;
  }
  p.quest = undefined;
  const gains = giveRewards(ctx, q);
  const msg = pickText(ctx, q.success);
  ctx.notes?.push(`🏆 **Quête réussie : ${q.name}** ${STARS[q.difficulty]}${msg ? `\n${msg}` : ''}${gains ? `\n${gains}` : ''}\nRetourne au panneau des quêtes de la Place pour en choisir une nouvelle.`);
}

/** Récompenses de la quête (difficulté + propres) ; renvoie le résumé des gains. */
function giveRewards(ctx: Ctx, q: QuestDef): string {
  const sys = ctx.world.quests!;
  const before = ctx.changes.length;
  for (const a of [...(sys.rewards?.[String(q.difficulty) as '1' | '2' | '3'] ?? []), ...q.rewards]) applyAction(ctx, a);
  return ctx.changes
    .slice(before)
    .map((c) => (c.kind === 'stat' ? `+${c.after - c.before} ${ctx.world.stats.find((x) => x.id === c.stat)?.name ?? c.stat}` : c.kind === 'item' && c.delta > 0 && !c.inventory ? `+${c.delta} ${itemName(ctx.world, c.item)}` : ''))
    .filter(Boolean)
    .join(' · ');
}

/** Récupérer la récompense d'une quête réussie (claimAtBoard, claimInInventory). */
export function claimQuest(ctx: Ctx): string {
  return claimQuestDetail(ctx).text;
}

/** Idem, avec le détail : la quête et ce qu'elle a rapporté (« +15 Écus · +10 XP »). */
export function claimQuestDetail(ctx: Ctx): { quest: QuestDef; gains: string; text: string } {
  const q = findQuest(ctx, ctx.player.quest?.id);
  if (!q || !ctx.player.quest?.done) throw new RuleError('Aucune récompense à récupérer.');
  ctx.player.quest = undefined;
  const gains = giveRewards(ctx, q);
  return { quest: q, gains, text: `🎁 Récompense de **${q.name}** récupérée !${gains ? ` ${gains}` : ''} Choisis ta prochaine quête.` };
}

export const compare = (op: CompareOp, a: number, b: number) =>
  op === 'eq' ? a === b : op === 'neq' ? a !== b : op === 'gt' ? a > b : op === 'gte' ? a >= b : op === 'lt' ? a < b : a <= b;

/**
 * Intervention du Studio sur la quête d'un joueur :
 * - complete : toutes les étapes remplies (la récompense suit la règle habituelle : panneau ou immédiate) ;
 * - abandon : la quête est retirée sans pénalité ;
 * - assign : la quête donnée devient la quête en cours (remplace l'ancienne).
 */
export function adminQuest(ctx: Ctx, cmd: 'complete' | 'abandon' | 'assign', id?: Id): string {
  const p = ctx.player;
  if (cmd === 'assign') {
    const q = ctx.world.quests?.quests.find((x) => x.id === id);
    if (!q) throw new RuleError('Quête inconnue.');
    p.quest = { id: q.id, since: ctx.now, progress: {} };
    p.questDraws = (p.questDraws ?? 0) + 1;
    return `📜 Quête donnée : ${q.name}`;
  }
  const q = findQuest(ctx, p.quest?.id);
  if (!q || !p.quest) throw new RuleError('Ce joueur n’a pas de quête en cours.');
  if (cmd === 'abandon') {
    p.quest = undefined;
    p.questDraws = (p.questDraws ?? 0) + 1;
    return `📜 Quête retirée : ${q.name}`;
  }
  if (p.quest.done) throw new RuleError('Quête déjà terminée : la récompense attend au panneau de la Place.');
  for (const s of q.steps) p.quest.progress[s.id] = stepTarget(s);
  completeIfDone(ctx, q);
  return `🏆 Quête validée : ${q.name}`;
}

// ---------------------------------------------------------------------------
// Quêtes du Royaume : communes à tous, en parcours
// ---------------------------------------------------------------------------

const royalDone = (ctx: Ctx, id: Id) => !!ctx.state.royal?.[id];

/** Ouvertes : préalables accomplis, but pas encore atteint. */
export function royalOpen(ctx: Ctx): RoyalQuestDef[] {
  return (ctx.world.quests?.royal ?? []).filter((q) => !royalDone(ctx, q.id) && (q.after ?? []).every((a) => royalDone(ctx, a)));
}

/** Accomplies, dont ce joueur n'a pas encore récupéré la récompense. */
export function royalUnclaimed(ctx: Ctx): RoyalQuestDef[] {
  return (ctx.world.quests?.royal ?? []).filter((q) => royalDone(ctx, q.id) && q.rewards.length && !ctx.player.royalClaimed?.includes(q.id));
}

/**
 * Marque accomplies les quêtes ouvertes dont le but est atteint (en chaîne : une quête accomplie peut en ouvrir
 * une autre déjà atteinte). Annonce publique pour chacune.
 */
export function checkRoyal(ctx: Ctx): RoyalQuestDef[] {
  const done: RoyalQuestDef[] = [];
  for (let again = true; again; ) {
    again = false;
    for (const q of royalOpen(ctx)) {
      if (!evaluate(ctx, q.goal).ok) continue;
      (ctx.state.royal ??= {})[q.id] = ctx.now;
      done.push(q);
      again = true;
      const next = royalOpen(ctx).filter((n) => n.after?.includes(q.id));
      const text = pickText(ctx, q.success) || `🏰 **Quête du Royaume accomplie : ${q.emoji ? q.emoji + ' ' : ''}${q.name}** !${q.rewards.length ? ' Chaque habitant peut venir chercher sa récompense au panneau des quêtes.' : ''}`;
      ctx.events.push({ type: 'announce', text: `${text}${next.length ? `\nNouvelle${next.length > 1 ? 's' : ''} quête${next.length > 1 ? 's' : ''} du Royaume : ${next.map((n) => `${n.emoji ?? '🏰'} **${n.name}**`).join(', ')}.` : ''}`, source: 'Quêtes du Royaume' });
    }
  }
  return done;
}

export function claimRoyal(ctx: Ctx, id: Id): string {
  const q = royalUnclaimed(ctx).find((x) => x.id === id);
  if (!q) throw new RuleError('Rien à récupérer pour cette quête du Royaume.');
  const before = ctx.changes.length;
  for (const a of q.rewards) applyAction(ctx, a);
  (ctx.player.royalClaimed ??= []).push(q.id);
  const gains = describeChanges(ctx, ctx.changes.slice(before));
  return `🎁 **${q.emoji ? q.emoji + ' ' : ''}${q.name}** : ta part de la récompense du Royaume.${gains ? `\n${gains}` : ''}`;
}
