/**
 * Codex : d'où vient chaque objet, à quoi il sert, et ce qu'il faut pour l'obtenir (métier, niveau, recette apprise,
 * niveau du bâtiment…). Calculé à partir de la définition du monde seule (aucun état) : le Studio l'affiche pour
 * chaque objet, le carnet de recettes des joueurs en montre la part qu'ils connaissent.
 */
import type { Action, ActivityDef, BuildingDef, CompareOp, Condition, Id, WorldDef } from './model.ts';

const OP: Record<CompareOp, string> = { eq: '=', neq: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤' };

const itemLabel = (w: WorldDef, id: Id) => {
  const i = w.items.find((x) => x.id === id);
  return i ? `${i.emoji ? i.emoji + ' ' : ''}${i.name}` : id;
};
const bLabel = (b: { name: string; emoji?: string }) => `${b.emoji ? b.emoji + ' ' : ''}${b.name}`;
const name = <T extends { id: Id; name: string }>(list: T[] | undefined, id: Id | undefined) => list?.find((x) => x.id === id)?.name ?? id ?? '';

/** Une condition en mots (une ligne par condition de « toutes ces conditions »). */
export function describeCondition(w: WorldDef, c: Condition | undefined): string[] {
  if (!c) return [];
  switch (c.type) {
    case 'all':
      return c.conditions.flatMap((x) => describeCondition(w, x));
    case 'any':
      return [`l’une de : ${c.conditions.map((x) => describeCondition(w, x).join(' et ')).join(' | ')}`];
    case 'not':
      return c.condition.type === 'hasJob' && !c.condition.job ? ['n’exercer aucun métier'] : [`pas : ${describeCondition(w, c.condition).join(' et ')}`];
    case 'stat':
      return [`${name(w.stats, c.stat)} ${OP[c.op]} ${c.value}`];
    case 'hasJob':
      return [c.job ? `exercer le métier ${name(w.jobs, c.job)}` : 'exercer un métier'];
    case 'jobLevel':
      return [`${name(w.jobs, c.job)} niveau ${OP[c.op]} ${c.value}`];
    case 'variable': {
      const v = w.variables.find((x) => x.id === c.variable);
      const label = v?.options?.find((o) => o.value === c.value)?.label ?? c.value;
      return [`${v?.name ?? c.variable} ${OP[c.op]} ${label}`];
    }
    case 'item':
      return [`avoir ${OP[c.op]} ${c.value} ${itemLabel(w, c.item)}${c.inventory ? ` (réserve ${c.inventory})` : ''}`];
    case 'modifierActive':
      return [c.modifier ? `bonus ${name(w.modifiers, c.modifier)} actif` : 'un bonus actif'];
    case 'tool':
      return [`outil ${itemLabel(w, c.item)} en état`];
    case 'equipment':
      return [`posséder un équipement « ${c.slot} »`];
    case 'compare':
      return [`${name(w.variables, c.left)} ${OP[c.op]} ${name(w.variables, c.right)}`];
    case 'objective':
      return [`objectif ${c.objective} (${name(w.buildings, c.building)}) ${OP[c.op]} ${c.value} %`];
    case 'quest':
      return [`quête ${name(w.quests?.quests, c.quest)} ${c.status === 'done' ? 'réussie' : c.status === 'active' ? 'en cours' : 'pas commencée'}`];
    case 'built':
      return [`${name(w.buildings, c.building)} construit`];
    case 'buildingLevel':
      return [`${name(w.buildings, c.building)} niveau ${OP[c.op]} ${c.value}`];
    case 'knows': {
      const k = w.knowledge?.find((x) => x.id === c.knowledge);
      return [`📜 ${k?.kind === 'plan' ? 'plan' : 'recette'} connu${k?.kind === 'plan' ? '' : 'e'} : ${k?.name ?? c.knowledge}`];
    }
    case 'royalQuest':
      return [`quête du Royaume ${name(w.quests?.royal, c.quest)} accomplie`];
    case 'king':
      return ['être le Roi'];
    case 'lord':
      return [c.building ? `être propriétaire de ${name(w.buildings, c.building)}` : 'être propriétaire d’un bâtiment'];
  }
}

/** Une entrée du codex : où, comment, ce qu'il faut y mettre, et à quelles conditions. */
export interface CodexEntry {
  where: string;
  how: string;
  needs?: string;
  conditions: string[];
}

/** Toutes les actions d'une liste, y compris dans les « si… alors… sinon ». */
function flatActions(list: Action[] | undefined): Action[] {
  const out: Action[] = [];
  for (const a of list ?? []) {
    out.push(a);
    const x = a as unknown as { then?: Action[]; else?: Action[] };
    out.push(...flatActions(x.then), ...flatActions(x.else));
  }
  return out;
}
const gives = (list: Action[] | undefined, item: Id) => flatActions(list).filter((a) => a.type === 'item.give' && a.item === item && !a.inventory) as { qty: number }[];
const takes = (list: Action[] | undefined, item: Id) => flatActions(list).filter((a) => a.type === 'item.take' && a.item === item && !a.inventory) as { qty: number }[];
/** Une action « donner cet objet » n'importe où dans une valeur (dialogues, écrans, événements). */
function deepGives(v: unknown, item: Id): boolean {
  if (Array.isArray(v)) return v.some((x) => deepGives(x, item));
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  if (o.type === 'item.give' && o.item === item && !o.inventory) return true;
  return Object.values(o).some((x) => deepGives(x, item));
}
const learns = (list: Action[] | undefined, k: Id) => flatActions(list).some((a) => a.type === 'knowledge.learn' && a.knowledge === k);

const duration = (sec: number) => (sec >= 3600 ? `${Math.round(sec / 360) / 10} h` : sec >= 60 ? `${Math.round(sec / 60)} min` : `${sec} s`);

function activityNeeds(w: WorldDef, a: ActivityDef): string {
  const parts: string[] = [];
  for (const x of flatActions(a.costs)) {
    if (x.type === 'item.take') parts.push(`${x.qty} ${itemLabel(w, x.item)}`);
    if (x.type === 'stat.add' && x.amount < 0) parts.push(`${-x.amount} ${name(w.stats, x.stat)}`);
  }
  if (a.tool) parts.push(`outil ${itemLabel(w, a.tool.item)}${a.tool.anyOf?.length ? ' (ou mieux)' : ''}`);
  if (a.durationSec) parts.push(`⏱️ ${duration(a.durationSec)}`);
  return parts.join(' + ');
}
function activityConditions(w: WorldDef, a: ActivityDef): string[] {
  const out = describeCondition(w, a.when);
  if (a.job && !out.some((x) => x.includes(name(w.jobs, a.job!.id)))) out.push(`métier ${name(w.jobs, a.job.id)} (gagne de l’XP)`);
  return out;
}

/** Bâtiment à construire sur la carte : rappelé dans les conditions de ce qu'il abrite. */
function builtCondition(w: WorldDef, b: BuildingDef): string[] {
  const plan = w.map?.plans?.find((p) => p.building === b.id);
  return plan ? [`${b.name} construit sur la carte`, ...(plan.item ? [`il faut ${itemLabel(w, plan.item)} pour ouvrir son chantier`] : []), ...describeCondition(w, plan.when)] : [];
}

/** D'où vient un objet. */
export function itemSources(w: WorldDef, item: Id): CodexEntry[] {
  const out: CodexEntry[] = [];
  for (const b of w.buildings) {
    const built = builtCondition(w, b);
    for (const m of b.modules) {
      if (m.type === 'activity')
        for (const a of m.activities) {
          const total = a.results.reduce((s, r) => s + r.weight, 0) || 1;
          for (const r of a.results) {
            const g = gives(r.actions, item);
            if (!g.length) continue;
            out.push({
              where: bLabel(b),
              how: `Travail « ${a.name} » : ${r.label}${a.results.length > 1 ? ` (${Math.round((r.weight / total) * 100)} % des fois)` : ''}`,
              needs: activityNeeds(w, a),
              conditions: [...built, ...activityConditions(w, a), ...describeCondition(w, r.when)],
            });
          }
        }
      if (m.type === 'production')
        for (const r of m.recipes) {
          if (!r.outputs[item]) continue;
          out.push({
            where: bLabel(b),
            how: `${m.stationName} : « ${r.name} » (${r.outputs[item]} par fournée, dans la réserve du lieu)`,
            needs: [...Object.entries(r.inputs).map(([i, q]) => `${q} ${itemLabel(w, i)}`), `⏱️ ${duration(r.durationSec)}`].join(' + '),
            conditions: [...built, ...(m.job ? [`métier ${name(w.jobs, m.job)} niveau ≥ ${r.level}`] : r.level > 1 ? [`niveau ${r.level}`] : []), ...describeCondition(w, r.when)],
          });
        }
      if (m.type === 'shop')
        for (const o of m.offers) {
          if (o.takeaway?.item !== item) continue;
          out.push({ where: bLabel(b), how: `Acheté à ${m.name} : « ${o.name} »`, needs: `${o.price + o.takeaway.surcharge} ${name(w.stats, m.currency)}`, conditions: [...built, ...describeCondition(w, o.when)] });
        }
      if (m.type === 'objective' && gives(m.onComplete?.actions, item).length) out.push({ where: bLabel(b), how: `Récompense de l’objectif commun « ${m.name} »`, conditions: built });
      if (m.type === 'inventory' && m.initial[item]) out.push({ where: bLabel(b), how: `Dans « ${m.name} » au départ (${m.initial[item]}) : réserve du lieu, pas dans le sac des joueurs`, conditions: built });
      // Dialogues et autres modules : toute action qui donne l'objet.
      if (m.type === 'dialogue' && deepGives(m, item)) out.push({ where: bLabel(b), how: `En parlant à ${b.npc?.name ?? 'quelqu’un'} (« ${m.name} »)`, conditions: built });
    }
    if (deepGives(b.screens, item)) out.push({ where: bLabel(b), how: 'Un bouton d’un écran du lieu', conditions: built });
  }
  for (const e of w.events ?? []) if (deepGives(e, item)) out.push({ where: '📅 Événements', how: `Pendant « ${e.name} »`, conditions: [] });
  const map = w.map;
  for (const t of map?.terrains ?? []) {
    for (const l of t.investigate?.loot ?? []) if (l.item === item) out.push({ where: `${t.emoji} ${t.name} (carte)`, how: `En fouillant : ${l.min === l.max ? l.min : `${l.min} à ${l.max}`} (${l.chance} % des fois)`, conditions: [] });
    if (gives(t.investigate?.actions, item).length) out.push({ where: `${t.emoji} ${t.name} (carte)`, how: 'À chaque fouille', conditions: [] });
    if (gives(t.exploreActions, item).length) out.push({ where: `${t.emoji} ${t.name} (carte)`, how: 'En découvrant le lieu', conditions: [] });
    for (const e of t.encounters ?? []) if (gives(e.actions, item).length) out.push({ where: `${t.emoji} ${t.name} (carte)`, how: `Rencontre « ${e.name} » en ${e.on === 'explore' ? 'découvrant' : 'fouillant'} (${e.chance} %${e.once ? ', une fois par lieu' : ''})`, conditions: describeCondition(w, e.when) });
  }
  for (const p of map?.plans ?? []) if (gives(p.onBuilt, item).length) out.push({ where: name(w.buildings, p.building), how: 'En posant la dernière pierre du chantier', conditions: [] });
  for (const q of w.quests?.quests ?? []) if (gives(q.rewards, item).length) out.push({ where: '📜 Quêtes', how: `Récompense de « ${q.name} »`, conditions: describeCondition(w, q.when) });
  for (const q of w.quests?.royal ?? []) if (gives(q.rewards, item).length) out.push({ where: '🏰 Quêtes du Royaume', how: `Récompense de « ${q.name} »`, conditions: [] });
  for (const c of w.creatures ?? []) {
    for (const l of c.loot ?? []) if (l.item === item) out.push({ where: '⚔️ Combat', how: `Butin de ${c.name} (${l.chance} %)`, conditions: [] });
    if (gives(c.rewards, item).length) out.push({ where: '⚔️ Combat', how: `Victoire contre ${c.name}`, conditions: [] });
  }
  for (const i of w.items) if (gives(i.consumable?.effects, item).length) out.push({ where: '🎒 Inventaire', how: `En utilisant ${itemLabel(w, i.id)}`, conditions: [] });
  if (w.onboarding && gives(w.onboarding.actions, item).length) out.push({ where: '✋ Serment', how: 'Dotation d’arrivée', conditions: [] });
  return out;
}

/** À quoi sert un objet. */
export function itemUses(w: WorldDef, item: Id): CodexEntry[] {
  const out: CodexEntry[] = [];
  const def = w.items.find((i) => i.id === item);
  if (def?.consumable) {
    const fx = flatActions(def.consumable.effects).map((a) => (a.type === 'stat.add' ? `${a.amount > 0 ? '+' : ''}${a.amount} ${name(w.stats, a.stat)}` : a.type === 'knowledge.learn' ? `apprend ${name(w.knowledge, a.knowledge)}` : a.type === 'modifier.apply' ? `bonus ${name(w.modifiers, a.modifier)}` : '')).filter(Boolean);
    out.push({ where: '🎒 Inventaire', how: `Se consomme${fx.length ? ` : ${fx.join(', ')}` : ''}`, conditions: [] });
  }
  if (def?.bagBonus) out.push({ where: '🎒 Sac', how: `Agrandit le sac de ${def.bagBonus} places`, conditions: [] });
  for (const b of w.buildings) {
    for (const m of b.modules) {
      if (m.type === 'activity')
        for (const a of m.activities) {
          const t = takes(a.costs, item);
          if (t.length) out.push({ where: bLabel(b), how: `Travail « ${a.name} » (${t[0]!.qty} par fois)`, needs: activityNeeds(w, a), conditions: activityConditions(w, a) });
          if (a.tool && (a.tool.item === item || a.tool.anyOf?.includes(item))) out.push({ where: bLabel(b), how: `Outil pour « ${a.name} »`, conditions: activityConditions(w, a) });
        }
      if (m.type === 'production')
        for (const r of m.recipes)
          if (r.inputs[item]) out.push({ where: bLabel(b), how: `${m.stationName} : « ${r.name} » (${r.inputs[item]} par fournée, pris dans la réserve du lieu)`, needs: Object.entries(r.inputs).map(([i, q]) => `${q} ${itemLabel(w, i)}`).join(' + '), conditions: [...(m.job ? [`métier ${name(w.jobs, m.job)} niveau ≥ ${r.level}`] : []), ...describeCondition(w, r.when)] });
      if (m.type === 'buyback' && m.prices[item]) out.push({ where: bLabel(b), how: `Se vend à ${m.name} (environ ${m.prices[item]} ${name(w.stats, m.currency)})`, conditions: [] });
      if (m.type === 'objective' && m.goals[item]) out.push({ where: bLabel(b), how: `Objectif commun « ${m.name} » (${m.goals[item]} demandés)`, conditions: [] });
    }
    (b.levels ?? []).forEach((l, i) => {
      if (l.costs[item]) out.push({ where: bLabel(b), how: `Amélioration au niveau ${i + 2} (${l.costs[item]} demandés)`, conditions: [] });
    });
  }
  for (const p of w.map?.plans ?? []) if (p.costs[item]) out.push({ where: name(w.buildings, p.building), how: `Construction (${p.costs[item]} demandés)`, conditions: describeCondition(w, p.when) });
  for (const p of w.map?.plans ?? []) if (p.item === item) out.push({ where: name(w.buildings, p.building), how: 'Plan : ouvrir son chantier (il est utilisé)', conditions: describeCondition(w, p.when) });
  for (const p of w.map?.passages ?? []) if (JSON.stringify(p.requires ?? {}).includes(`"${item}"`)) out.push({ where: `${p.emoji ?? '🚪'} ${p.name} (carte)`, how: 'Nécessaire pour passer', conditions: [] });
  for (const q of w.quests?.quests ?? []) for (const s of q.steps) if (s.kind === 'deliver' && s.item === item) out.push({ where: '📜 Quêtes', how: `À livrer pour « ${q.name} » (${s.qty})`, conditions: [] });
  return out;
}

/** Ce que débloque une recette ou un plan (tout ce dont la condition la cite). */
export function knowledgeUnlocks(w: WorldDef, k: Id): CodexEntry[] {
  const cites = (c: Condition | undefined) => !!c && JSON.stringify(c).includes(`"knowledge":"${k}"`);
  const out: CodexEntry[] = [];
  for (const b of w.buildings) {
    const built = builtCondition(w, b);
    for (const m of b.modules) {
      if (m.type === 'activity')
        for (const a of m.activities) if (cites(a.when)) out.push({ where: bLabel(b), how: `Travail « ${a.name} » : ${a.results.map((r) => r.label).join(', ')}`, needs: activityNeeds(w, a), conditions: [...built, ...activityConditions(w, a)] });
      if (m.type === 'production')
        for (const r of m.recipes)
          if (cites(r.when))
            out.push({
              where: bLabel(b),
              how: `${m.stationName} : « ${r.name} » → ${Object.entries(r.outputs).map(([i, q]) => `${q} ${itemLabel(w, i)}`).join(', ')}`,
              needs: Object.entries(r.inputs).map(([i, q]) => `${q} ${itemLabel(w, i)}`).join(' + '),
              conditions: [...(m.job ? [`métier ${name(w.jobs, m.job)} niveau ≥ ${r.level}`] : []), ...describeCondition(w, r.when)],
            });
      if (m.type === 'shop') for (const o of m.offers) if (cites(o.when)) out.push({ where: bLabel(b), how: `Article « ${o.name} »`, needs: `${o.price} ${name(w.stats, m.currency)}`, conditions: [...built, ...describeCondition(w, o.when)] });
    }
  }
  for (const p of w.map?.plans ?? [])
    if (cites(p.when)) out.push({ where: name(w.buildings, p.building), how: `Ouvrir le chantier de ${name(w.buildings, p.building)} sur ${p.terrains.map((t) => name(w.map?.terrains, t)).join(' ou ')}`, needs: Object.entries(p.costs).map(([i, q]) => `${q} ${itemLabel(w, i)}`).join(' + '), conditions: describeCondition(w, p.when) });
  return out;
}

/** Comment apprendre une recette ou un plan : les objets qui l'enseignent (et d'où ils viennent), les autres actions. */
export function knowledgeSources(w: WorldDef, k: Id): CodexEntry[] {
  const out: CodexEntry[] = [];
  for (const i of w.items)
    if (learns(i.consumable?.effects, k)) {
      const src = itemSources(w, i.id);
      out.push({ where: '🎒 Inventaire', how: `Lire ${itemLabel(w, i.id)}`, needs: src.length ? `on le trouve : ${src.map((s) => `${s.where} — ${s.how}`).join(' ; ')}` : '⚠️ personne ne peut l’obtenir', conditions: [] });
    }
  for (const q of w.quests?.quests ?? []) if (learns(q.rewards, k)) out.push({ where: '📜 Quêtes', how: `Récompense de « ${q.name} »`, conditions: [] });
  for (const t of w.map?.terrains ?? []) for (const e of t.encounters ?? []) if (learns(e.actions, k)) out.push({ where: `${t.emoji} ${t.name} (carte)`, how: `Rencontre « ${e.name} » (${e.chance} %)`, conditions: describeCondition(w, e.when) });
  return out;
}

/** Entrée du codex en une ligne de texte. */
export const entryLine = (e: CodexEntry) => `${e.where} — ${e.how}${e.needs ? ` · il faut : ${e.needs}` : ''}${e.conditions.length ? ` · conditions : ${e.conditions.join(', ')}` : ''}`;
