/**
 * Diagnostic d'un monde : références cassées, doublons, écrans introuvables…
 * Utilisé par le Studio pour signaler les erreurs avant publication.
 */
import type { Action, Block, BuildingDef, Condition, Id, Text, WidgetDef, WorldDef } from './model.ts';
import { parseHHMM, parseLocalIso } from './clock.ts';

/** Actions qui ont un sens sans joueur (météo, événements). */
const WORLD_ACTIONS = new Set(['music.play', 'variable.set', 'variable.add', 'weather.set', 'players.each', 'objective.add', 'audio.play', 'announce']);
const worldAction = (a: Action): boolean => (a.type === 'if' ? [...a.then, ...(a.else ?? [])].every(worldAction) : WORLD_ACTIONS.has(a.type));

export interface Issue {
  level: 'error' | 'warning';
  /** Emplacement lisible : « Bâtiment taverne › écran cuisine › bloc 3 ». */
  where: string;
  message: string;
}

export function validateWorld(w: WorldDef): Issue[] {
  const issues: Issue[] = [];
  const err = (where: string, message: string) => issues.push({ level: 'error', where, message });
  if (w.settings?.ambienceVolume !== undefined && !(w.settings.ambienceVolume >= 0 && w.settings.ambienceVolume <= 2)) err('Réglages', 'volume des ambiances : entre 0 et 2');
  if (w.map?.nearRadius !== undefined && !(Number.isInteger(w.map.nearRadius) && w.map.nearRadius >= 0 && w.map.nearRadius <= 5)) err('Carte', 'portée des lieux visibles de près : de 0 à 5 cases');
  if (w.settings?.voiceVolume !== undefined && !(w.settings.voiceVolume > 0 && w.settings.voiceVolume <= 2)) err('Réglages', 'volume des voix : entre 0,05 et 2');
  const warn = (where: string, message: string) => issues.push({ level: 'warning', where, message });

  const ids = (list: { id: Id }[], label: string) => {
    const set = new Set<Id>();
    for (const x of list) {
      if (set.has(x.id)) err(label, `identifiant en double : ${x.id}`);
      set.add(x.id);
    }
    return set;
  };
  const stats = ids(w.stats, 'Statistiques');
  const items = ids(w.items, 'Objets');
  const mods = ids(w.modifiers, 'Bonus');
  const jobs = ids(w.jobs, 'Métiers');
  const vars = ids(w.variables, 'Variables');
  ids(w.buildings, 'Bâtiments');

  const checkItem = (where: string, id: Id) => items.has(id) || err(where, `objet inconnu : ${id}`);

  const checkCondition = (where: string, c: Condition | undefined, b?: BuildingDef): void => {
    if (!c) return;
    switch (c.type) {
      case 'all':
      case 'any':
        c.conditions.forEach((x) => checkCondition(where, x, b));
        break;
      case 'not':
        checkCondition(where, c.condition, b);
        break;
      case 'stat':
        if (!stats.has(c.stat)) err(where, `statistique inconnue : ${c.stat}`);
        break;
      case 'hasJob':
        if (c.job && !jobs.has(c.job)) err(where, `métier inconnu : ${c.job}`);
        break;
      case 'jobLevel':
        if (!jobs.has(c.job)) err(where, `métier inconnu : ${c.job}`);
        break;
      case 'variable': {
        const v = w.variables.find((x) => x.id === c.variable);
        if (!v) err(where, `variable inconnue : ${c.variable}`);
        else if (v.options && !v.options.some((o) => o.value === c.value)) warn(where, `valeur « ${c.value} » absente des options de ${v.id}`);
        break;
      }
      case 'item':
        checkItem(where, c.item);
        if (c.inventory && b && !b.modules.some((m) => m.id === c.inventory && m.type === 'inventory'))
          err(where, `inventaire inconnu : ${c.inventory}`);
        break;
      case 'modifierActive':
        if (c.modifier && !mods.has(c.modifier)) err(where, `bonus inconnu : ${c.modifier}`);
        break;
      case 'tool':
        if (!w.items.find((i) => i.id === c.item)?.tool) err(where, `${c.item} n’est pas un outil`);
        break;
      case 'equipment':
        if (!w.items.some((i) => i.equipment?.slot === c.slot)) warn(where, `aucun objet ne va dans l’emplacement « ${c.slot} »`);
        break;
      case 'compare':
        if (!vars.has(c.left)) err(where, `variable inconnue : ${c.left}`);
        if (!vars.has(c.right)) err(where, `variable inconnue : ${c.right}`);
        break;
      case 'objective':
        checkObjective(where, c.building, c.objective);
        break;
      case 'quest':
        if (!w.quests?.quests.some((q) => q.id === c.quest)) err(where, `quête inconnue : ${c.quest}`);
        break;
      case 'built':
        if (!w.map?.plans?.some((p) => p.building === c.building)) err(where, `${c.building} n’est pas un bâtiment à construire sur la carte`);
        break;
      case 'knows':
        if (!w.knowledge?.some((k) => k.id === c.knowledge)) err(where, `recette ou plan inconnu : ${c.knowledge}`);
        break;
      case 'buildingLevel': {
        const bb = w.buildings.find((x) => x.id === c.building);
        if (!bb) err(where, `bâtiment inconnu : ${c.building}`);
        else if (c.value > (bb.levels?.length ?? 0) + 1) warn(where, `${bb.name} n’a que ${(bb.levels?.length ?? 0) + 1} niveau(x)`);
        break;
      }
      case 'royalQuest':
        if (!w.quests?.royal?.some((q) => q.id === c.quest)) err(where, `quête du Royaume inconnue : ${c.quest}`);
        break;
      case 'king':
        break;
      case 'lord':
        if (c.building && !w.buildings.some((b) => b.id === c.building)) err(where, `bâtiment inconnu : ${c.building}`);
        break;
    }
  };

  function checkObjective(where: string, building: Id, objective: Id) {
    const bb = w.buildings.find((x) => x.id === building);
    if (!bb) err(where, `bâtiment inconnu : ${building}`);
    else if (!bb.modules.some((m) => m.id === objective && m.type === 'objective')) err(where, `objectif inconnu : ${building}/${objective}`);
  }

  const checkText = (where: string, t: Text | undefined, b?: BuildingDef) => {
    if (t && typeof t !== 'string') t.cases.forEach((c) => checkCondition(where, c.when, b));
  };

  const checkAction = (where: string, a: Action, b?: BuildingDef) => {
    switch (a.type) {
      case 'stat.add':
      case 'stat.set':
        if (!stats.has(a.stat)) err(where, `statistique inconnue : ${a.stat}`);
        break;
      case 'knowledge.learn':
        if (!w.knowledge?.some((k) => k.id === a.knowledge)) err(where, `recette ou plan inconnu : ${a.knowledge}`);
        break;
      case 'item.give':
      case 'item.take':
        checkItem(where, a.item);
        if (a.inventory && b && !b.modules.some((m) => m.id === a.inventory && m.type === 'inventory'))
          err(where, `inventaire inconnu : ${a.inventory}`);
        break;
      case 'job.join':
      case 'job.xp':
      case 'job.setLevel':
        if (!jobs.has(a.job)) err(where, `métier inconnu : ${a.job}`);
        break;
      case 'job.leave':
        if (a.job && !jobs.has(a.job)) err(where, `métier inconnu : ${a.job}`);
        break;
      case 'modifier.apply':
        if (!mods.has(a.modifier)) err(where, `bonus inconnu : ${a.modifier}`);
        break;
      case 'variable.set':
        if (!vars.has(a.variable)) err(where, `variable inconnue : ${a.variable}`);
        break;
      case 'audio.play':
        if (!a.sound) err(where, 'son non défini');
        if (a.character && !(w.characters ?? []).some((c) => c.id === a.character)) err(where, `personnage inconnu : ${a.character}`);
        if (a.building && !w.buildings.some((x) => x.id === a.building)) err(where, `bâtiment inconnu : ${a.building}`);
        if (a.repeat && !(a.repeat.forSec >= 30 && a.repeat.everySec >= 30)) err(where, 'réplique répétée : 30 s minimum');
        break;
      case 'tool.wear':
      case 'tool.repair':
        if (!w.items.find((i) => i.id === a.item)?.tool) err(where, `${a.item} n’est pas un outil`);
        break;
      case 'music.play': {
        const mb = a.building ? w.buildings.find((x) => x.id === a.building) : b;
        if (a.building && !mb) err(where, `bâtiment inconnu : ${a.building}`);
        else if (mb && !mb.audio?.music) err(where, `${mb.name} n’a pas de musique (Audio › Musique du lieu)`);
        if (!(a.minSec >= 1) || !(a.maxSec >= a.minSec)) err(where, 'durée de musique invalide');
        break;
      }
      case 'weather.set':
        if (!w.weather) err(where, 'aucune météo configurée dans ce monde');
        else if (!w.weather.states.some((s) => s.value === a.value)) err(where, `météo inconnue : ${a.value}`);
        break;
      case 'variable.add':
        if (!vars.has(a.variable)) err(where, `variable inconnue : ${a.variable}`);
        break;
      case 'if':
        checkCondition(where, a.when, b);
        a.then.forEach((x) => checkAction(where, x, b));
        a.else?.forEach((x) => checkAction(where, x, b));
        break;
      case 'players.each':
        a.actions.forEach((x) => checkAction(where, x, b));
        break;
      case 'quest.tag':
        if (!a.tag) err(where, 'repère de quête vide');
        break;
      case 'announce':
        checkText(where, a.text, b);
        break;
      case 'objective.add': {
        checkObjective(where, a.building, a.objective);
        const m = w.buildings.find((x) => x.id === a.building)?.modules.find((x) => x.id === a.objective);
        if (m?.type === 'objective' && !(a.item in m.goals)) err(where, `${a.item} ne fait pas partie de l’objectif ${a.objective}`);
        break;
      }
    }
  };

  for (const it of w.items) it.consumable?.effects.forEach((a) => checkAction(`Objet ${it.id}`, a));
  for (const it of w.items) if (it.equipment?.saving && !stats.has(it.equipment.saving.stat)) err(`Objet ${it.id}`, `statistique inconnue : ${it.equipment.saving.stat}`);

  for (const st of w.stats) {
    const where = `Statistique ${st.id}`;
    if (st.drift && (!(st.drift.everySec >= 5) || !Number.isFinite(st.drift.amount))) err(where, 'évolution automatique : au moins 5 secondes entre deux pas');
    for (const l of st.levels ?? []) {
      if (!l.name) err(where, 'palier sans nom');
      if (l.yield !== undefined && !(l.yield >= 0)) err(where, `palier ${l.name} : rendement négatif`);
      if (l.fumble !== undefined && (l.fumble < 0 || l.fumble > 1)) err(where, `palier ${l.name} : risque entre 0 et 1`);
    }
    const froms = (st.levels ?? []).map((l) => l.from);
    if (new Set(froms).size !== froms.length) err(where, 'deux paliers commencent au même seuil');
  }
  const creatures = ids(w.creatures ?? [], 'Bestiaire');
  for (const c of w.creatures ?? []) {
    const where = `Créature ${c.id}`;
    if (!(c.hp > 0)) err(where, 'points de vie à 0');
    if (c.attack < 0 || c.defense < 0) err(where, 'attaque et défense positives');
    if (c.dodge !== undefined && (c.dodge < 0 || c.dodge > 0.9)) err(where, 'esquive entre 0 et 0,9');
    c.rewards.forEach((a) => checkAction(where, a));
    for (const l of c.loot ?? []) {
      checkItem(where, l.item);
      if (l.chance <= 0 || l.chance > 1) err(where, `chance de butin entre 0 et 1 : ${l.item}`);
    }
  }

  if (w.characters) {
    const ids = new Set<string>();
    for (const c of w.characters) {
      const where = `Personnage ${c.name || c.id}`;
      if (!c.id || ids.has(c.id)) err(where, 'identifiant manquant ou en double');
      ids.add(c.id);
      if (!c.name?.trim()) err(where, 'nom manquant');
      if (!w.buildings.some((b) => b.id === c.home)) err(where, `bâtiment d’origine inconnu : ${c.home}`);
      if (c.chatter) {
        if (c.chatter.every !== undefined && !(c.chatter.every >= 20)) err(where, 'répliques de vie : 20 secondes minimum en moyenne');
        c.chatter.lines.forEach((l, i) => {
          if (!l.sound) err(where, `réplique de vie n° ${i + 1} : son manquant`);
          checkCondition(where, l.when);
        });
      }
      for (const m of c.moves ?? []) {
        if (m.building && !w.buildings.some((b) => b.id === m.building)) err(where, `déplacement vers un bâtiment inconnu : ${m.building}`);
        checkCondition(where, m.when);
      }
    }
  }

  if (w.closure) {
    if (!w.closure.when) err('Fermeture du monde', 'condition manquante');
    else checkCondition('Fermeture du monde', w.closure.when);
    checkText('Fermeture du monde', w.closure.text);
  }

  if (w.onboarding) {
    const ob = w.onboarding;
    if (!ob.title?.trim()) err('Serment', 'titre manquant');
    if (!ob.button?.trim()) err('Serment', 'texte du bouton manquant');
    if (!ob.roleName?.trim()) err('Serment', 'nom du rôle manquant');
    checkText('Serment', ob.text);
    checkText('Serment', ob.confirmation);
    ob.actions.forEach((a) => checkAction('Serment › dotation', a));
  }

  if (w.quests) {
    const qs = w.quests;
    if (!stats.has(qs.xpStat)) err('Quêtes', `statistique d’XP inconnue : ${qs.xpStat}`);
    if (!qs.levels.length) err('Quêtes', 'au moins un niveau est nécessaire');
    if (qs.offers < 1 || qs.offers > 5) err('Quêtes', 'le panneau propose de 1 à 5 quêtes');
    Object.values(qs.rewards ?? {}).forEach((list) => list?.forEach((a) => checkAction('Quêtes › récompenses', a)));
    ids(qs.quests, 'Quêtes');
    for (const q of qs.quests) {
      const where = `Quête ${q.id}`;
      if (![1, 2, 3].includes(q.difficulty)) err(where, 'difficulté de 1 à 3');
      if (!q.steps.length) err(where, 'au moins une étape');
      ids(q.steps, `${where} › étapes`);
      checkCondition(where, q.when);
      checkText(where, q.description);
      q.rewards.forEach((a) => checkAction(where, a));
      for (const st of q.steps) {
        if (st.kind === 'visit' && st.building && !w.buildings.some((x) => x.id === st.building)) err(where, `bâtiment inconnu : ${st.building}`);
        if (st.kind === 'deliver') {
          checkItem(where, st.item);
          if (!w.buildings.some((x) => x.id === st.building)) err(where, `bâtiment inconnu : ${st.building}`);
          if (st.qty < 1) err(where, 'quantité à livrer invalide');
        }
        if (st.kind === 'count' && (!st.tags.length || st.target < 1)) err(where, `étape ${st.id} : repère ou cible manquant`);
      }
    }
    if (qs.royal?.length) {
      ids(qs.royal, 'Quêtes du Royaume');
      const known = new Set(qs.royal.map((q) => q.id));
      for (const q of qs.royal) {
        const where = `Quête du Royaume ${q.name}`;
        for (const a of q.after ?? []) if (!known.has(a) || a === q.id) err(where, `quête préalable inconnue : ${a}`);
        checkCondition(where, q.goal);
        checkText(where, q.description);
        checkText(where, q.success);
        q.rewards.forEach((a) => checkAction(where, a));
        if (q.site && !w.map?.plans?.some((p) => p.building === q.site)) err(where, `chantier inconnu : ${q.site}`);
      }
      // Pas de boucle dans le parcours.
      const seen = new Set<string>();
      const visit = (id: string, path: string[]): void => {
        if (path.includes(id)) {
          err('Quêtes du Royaume', `parcours en boucle : ${[...path, id].join(' → ')}`);
          return;
        }
        if (seen.has(id)) return;
        seen.add(id);
        for (const a of qs.royal!.find((q) => q.id === id)?.after ?? []) visit(a, [...path, id]);
      };
      for (const q of qs.royal) visit(q.id, []);
    }
  }

  if (w.weather) {
    const where = 'Météo';
    const v = w.variables.find((x) => x.id === w.weather!.variable);
    if (!v) err(where, `variable inconnue : ${w.weather.variable}`);
    if (!w.weather.states.length) err(where, 'aucun temps défini');
    if (w.weather.states.every((s) => s.weight <= 0)) err(where, 'au moins un temps doit avoir un poids positif');
    for (const s of w.weather.states) {
      if (v?.options && !v.options.some((o) => o.value === s.value)) err(where, `« ${s.value} » n’est pas une valeur de la variable ${v.name}`);
      if (s.minMinutes < 1 || s.maxMinutes < s.minMinutes) err(where, `durées invalides pour « ${s.value} »`);
      checkText(where, s.announce);
    }
  }
  const evIds = ids(w.events ?? [], 'Événements');
  void evIds;
  for (const ev of w.events ?? []) {
    const where = `Événement ${ev.id}`;
    const sc = ev.schedule;
    if (sc.type === 'daily') {
      if (!parseHHMM(sc.at)) err(where, `heure invalide : « ${sc.at} » (format HH:MM)`);
      if (sc.days?.some((d) => d < 0 || d > 6)) err(where, 'jours invalides');
    }
    if (sc.type === 'interval' && !(sc.everyMinutes >= 1)) err(where, 'intervalle invalide');
    if (sc.type === 'once' && parseLocalIso(sc.at, w.settings.timezone) === null) err(where, `date invalide : « ${sc.at} »`);
    if (ev.durationMinutes < 0) err(where, 'durée négative');
    const all = [...ev.onStart, ...ev.onEnd, ...ev.steps.flatMap((s) => s.actions)];
    all.forEach((a) => checkAction(where, a));
    if (all.some((a) => !worldAction(a))) warn(where, 'certaines actions visent un joueur : sans joueur, elles seront ignorées');
    for (const s of ev.steps) {
      if (s.afterMinutes < 0) err(where, 'étape avec un délai négatif');
      if (ev.durationMinutes > 0 && s.afterMinutes >= ev.durationMinutes) warn(where, `l’étape à ${s.afterMinutes} min arrive après la fin de l’événement`);
      checkText(where, s.announce);
    }
    checkText(where, ev.announce?.start);
    checkText(where, ev.announce?.end);
  }

  if (w.knowledge?.length) {
    ids(w.knowledge, 'Recettes et plans');
    // Chaque recette doit pouvoir s'apprendre quelque part (parchemin, récompense…).
    const taught = new Set<string>();
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if (o.type === 'knowledge.learn' && typeof o.knowledge === 'string') taught.add(o.knowledge);
        Object.values(o).forEach(walk);
      }
    };
    walk([w.items, w.buildings, w.map, w.quests, w.creatures, w.events, w.onboarding]);
    for (const k of w.knowledge) if (!taught.has(k.id)) warn(`Recette ${k.name}`, 'aucun objet ni aucune récompense ne l’apprend : personne ne pourra la connaître');
  }
  if (w.settings.bag && !(w.settings.bag.capacity >= 1)) err('Réglages', 'la contenance du sac doit être d’au moins 1 objet');
  if (w.economy) {
    const e = w.economy;
    if (!stats.has(e.currency)) err('Économie', `monnaie inconnue : ${e.currency}`);
    if (e.wealthTax && !(e.wealthTax.percent > 0 && e.wealthTax.percent <= 100 && e.wealthTax.above >= 0)) err('Économie', 'impôt sur la fortune : pourcentage de 0 à 100, seuil positif');
    if (e.mint) {
      const mb = w.buildings.find((b) => b.id === e.mint!.building);
      if (!mb) err('Économie › Monnaie', `bâtiment inconnu : ${e.mint.building}`);
      else if (!mb.modules.some((x) => x.type === 'inventory' && x.id === e.mint!.inventory)) err('Économie › Monnaie', `coffre inconnu : ${e.mint.inventory}`);
      if (!e.mint.recipes.length) err('Économie › Monnaie', 'au moins une recette de frappe');
      e.mint.recipes.forEach((r) => {
        Object.keys(r.inputs).forEach((i) => checkItem('Économie › Monnaie', i));
        if (!(r.coins >= 1)) err('Économie › Monnaie', 'chaque recette doit frapper au moins 1 pièce');
      });
      Object.keys(e.mint.repair).forEach((i) => checkItem('Économie › Monnaie › réparation', i));
      if (e.mint.breakChance !== undefined && !(e.mint.breakChance >= 0 && e.mint.breakChance <= 1)) err('Économie › Monnaie', 'chance de casse de 0 à 1');
    }
  }
  if (w.gazette) {
    const h = w.gazette.hour;
    if (h !== undefined && !(Number.isInteger(h) && h >= 0 && h <= 23)) err('Gazette', 'heure de publication de 0 à 23');
    const mi = w.gazette.minute;
    if (mi !== undefined && !(Number.isInteger(mi) && mi >= 0 && mi <= 59)) err('Gazette', 'minute de publication de 0 à 59');
    if (w.gazette.channel !== undefined && !/^[a-z0-9-]{2,90}$/.test(w.gazette.channel)) err('Gazette', 'nom de salon : minuscules, chiffres et tirets');
  }
  for (const i of w.items) if (i.bulk !== undefined && i.bulk < 0) err(`Objet ${i.id}`, 'encombrement négatif');
  for (const b of w.buildings) {
    const at = `Bâtiment ${b.id}`;
    (b.levels ?? []).forEach((l, i) => {
      const where = `${at} › niveau ${i + 2}`;
      if (!Object.keys(l.costs).length) err(where, 'aucun matériau à livrer');
      for (const [item, n] of Object.entries(l.costs)) {
        checkItem(where, item);
        if (!(n >= 1)) err(where, `quantité invalide pour ${item}`);
      }
      for (const inv of Object.keys(l.max ?? {})) if (!b.modules.some((m) => m.id === inv && m.type === 'inventory')) err(where, `inventaire inconnu : ${inv}`);
      if (l.speed !== undefined && !(l.speed > 0)) err(where, 'la durée des travaux doit rester positive');
      if (l.yield !== undefined && !(l.yield > 0)) err(where, 'le rendement doit rester positif');
    });
    const mid = ids(b.modules, `${at} › modules`);
    const sid = ids(b.screens, `${at} › écrans`);
    const modOf = (id: Id, type: string, where: string) => {
      const m = b.modules.find((x) => x.id === id);
      if (!m) err(where, `module inconnu : ${id}`);
      else if (m.type !== type) err(where, `${id} n'est pas un module ${type}`);
    };
    const screen = (id: Id | undefined, where: string) => {
      if (id && !sid.has(id)) err(where, `écran inconnu : ${id}`);
    };
    screen(b.homeScreen, `${at} › écran d'accueil`);
    const mm = b.audio?.musicMoments;
    if (mm) {
      if (!b.audio?.music) err(`${at} › audio`, 'moments de musique sans musique du lieu');
      if (!(mm.gapMin >= 1 && mm.gapMax >= mm.gapMin && mm.durationMin >= 1 && mm.durationMax >= mm.durationMin)) err(`${at} › audio`, 'moments de musique : durées invalides');
    }
    const amb = b.audio?.ambience;
    if (amb && typeof amb !== 'string')
      amb.cases.forEach((c) => {
        checkCondition(`${at} › audio`, c.when, b);
        if (c.every !== undefined && !(c.every >= 5)) err(`${at} › audio`, 'message répété : 5 secondes minimum entre deux passages');
      });
    void mid;

    for (const m of b.modules) {
      const where = `${at} › module ${m.id}`;
      switch (m.type) {
        case 'inventory':
          Object.keys(m.initial).forEach((i) => checkItem(where, i));
          Object.keys(m.targets).forEach((i) => checkItem(where, i));
          break;
        case 'shop':
          modOf(m.inventory, 'inventory', where);
          if (!stats.has(m.currency)) err(where, `monnaie inconnue : ${m.currency}`);
          for (const o of m.offers) {
            checkItem(`${where} › ${o.id}`, o.stockItem);
            if (o.takeaway) checkItem(`${where} › ${o.id}`, o.takeaway.item);
            o.effects.forEach((a) => checkAction(`${where} › ${o.id}`, a, b));
            checkCondition(`${where} › ${o.id}`, o.when, b);
          }
          break;
        case 'stalls':
          if (!stats.has(m.currency)) err(where, `monnaie inconnue : ${m.currency}`);
          Object.keys(m.buildCost).forEach((i) => checkItem(where, i));
          if (m.capacity !== undefined && m.capacity < 1) err(where, 'contenance d’au moins 1 objet');
          if (m.taxPercent !== undefined && (m.taxPercent < 0 || m.taxPercent > 100)) err(where, 'taxe de 0 à 100 %');
          (m.levels ?? []).forEach((l, i) => {
            Object.keys(l.costs).forEach((it) => checkItem(`${where} › niveau ${i + 2}`, it));
            if (!(l.capacity >= 1) || !(l.maxListings >= 1) || l.maxListings > 25) err(`${where} › niveau ${i + 2}`, 'contenance et objets en vente (1 à 25) à régler');
          });
          break;
        case 'contracts': {
          if (!stats.has(m.currency)) err(where, `monnaie inconnue : ${m.currency}`);
          const inv = b.modules.find((x) => x.type === 'inventory' && x.id === m.inventory);
          if (!inv) err(where, `réserve inconnue : ${m.inventory}`);
          else if (inv.type === 'inventory' && m.auto !== false && !Object.keys(inv.targets).length) warn(where, 'la réserve n’a aucune cible : aucune commande automatique ne sera publiée');
          Object.keys(m.prices ?? {}).forEach((i) => checkItem(where, i));
          if (m.batch !== undefined && !(m.batch >= 1)) err(where, 'quantité par commande d’au moins 1');
          if (m.maxOpen !== undefined && !(m.maxOpen >= 1 && m.maxOpen <= 12)) err(where, 'commandes ouvertes : de 1 à 12');
          break;
        }
        case 'ads':
          if (!stats.has(m.currency)) err(where, `monnaie inconnue : ${m.currency}`);
          if (m.maxPerPlayer !== undefined && !(m.maxPerPlayer >= 1 && m.maxPerPlayer <= 10)) err(where, 'annonces par joueur : de 1 à 10');
          if (m.durationHours !== undefined && !(m.durationHours >= 1)) err(where, 'durée d’au moins 1 h');
          break;
        case 'lordship':
          if (!stats.has(m.currency)) err(where, `monnaie inconnue : ${m.currency}`);
          Object.keys(m.costs ?? {}).forEach((i) => checkItem(where, i));
          if (!(m.price >= 0) || !(m.tax >= 0)) err(where, 'prix et impôt positifs');
          if (m.periodHours !== undefined && !(m.periodHours >= 1)) err(where, 'période d’au moins 1 h');
          if (m.sharePercent !== undefined && (m.sharePercent < 0 || m.sharePercent > 100)) err(where, 'part des ventes de 0 à 100 %');
          checkCondition(where, m.when, b);
          if (b.modules.filter((x) => x.type === 'lordship').length > 1) err(where, 'un seul titre de propriété par lieu');
          if ((m.forSaleDays ?? 7) < 1 || (m.crownDays ?? 14) <= (m.forSaleDays ?? 7)) err(where, 'la tutelle du Roi doit venir après la mise en vente (jours)');
          if (m.supplier) {
            if (!b.modules.some((x) => x.type === 'inventory' && x.id === m.supplier!.inventory)) err(where, `fournisseur : réserve inconnue ${m.supplier.inventory}`);
            (m.supplier.items ?? []).forEach((i) => checkItem(`${where} › fournisseur`, i));
          }
          break;
        case 'buyback':
          modOf(m.inventory, 'inventory', where);
          Object.keys(m.prices).forEach((i) => checkItem(where, i));
          for (let i = 1; i < m.tiers.length; i++)
            if (m.tiers[i]!.maxRatio <= m.tiers[i - 1]!.maxRatio) err(where, 'les paliers doivent être croissants');
          break;
        case 'production':
          modOf(m.inputInventory, 'inventory', where);
          modOf(m.outputInventory, 'inventory', where);
          if (m.job && !jobs.has(m.job)) err(where, `métier inconnu : ${m.job}`);
          if (m.stationCount < 1) err(where, 'au moins un poste est nécessaire');
          for (const r of m.recipes) {
            if (r.pay && (!stats.has(r.pay.stat) || !(r.pay.amount >= 0))) err(where, `paie invalide pour ${r.id}`);
            Object.keys(r.inputs).forEach((i) => checkItem(`${where} › ${r.id}`, i));
            Object.keys(r.outputs).forEach((i) => checkItem(`${where} › ${r.id}`, i));
            if (r.durationSec <= 0) err(`${where} › ${r.id}`, 'durée nulle');
          }
          if (m.recipes.length > 25) warn(where, 'plus de 25 recettes : le menu Discord n’en affichera que 25');
          break;
        case 'dialogue': {
          const nodes = new Set(m.nodes.map((n) => n.id));
          if (!nodes.has(m.start)) err(where, `sujet de départ inconnu : ${m.start}`);
          checkText(where, m.narration, b);
          for (const n of m.nodes) {
            n.lines.forEach((t) => checkText(`${where} › ${n.id}`, t, b));
            if (n.choices.length > 15) warn(`${where} › ${n.id}`, 'beaucoup de choix : vérifier la limite de 40 composants');
            for (const c of n.choices) {
              if (c.goto && !nodes.has(c.goto)) err(`${where} › ${n.id}`, `sujet inconnu : ${c.goto}`);
              screen(c.screen, `${where} › ${n.id}`);
              checkCondition(`${where} › ${n.id}`, c.when, b);
            }
          }
          break;
        }
        case 'dice':
          if (m.dice < 1 || m.faces < 2) err(where, 'dés invalides');
          break;
        case 'trade':
          if (!stats.has(m.currency)) err(where, `monnaie inconnue : ${m.currency}`);
          if (m.expireSec !== undefined && m.expireSec < 10) err(where, 'délai de réponse trop court (10 s minimum)');
          if (m.screen) screen(m.screen, where);
          break;
        case 'diceDuel':
          if (m.dice < 1 || m.faces < 2) err(where, 'dés invalides');
          if (!stats.has(m.currency)) err(where, `monnaie inconnue : ${m.currency}`);
          if (m.stakes && (!m.stakes.length || m.stakes.some((n) => !(n > 0)))) err(where, 'mises invalides (nombres positifs)');
          if (m.expireSec !== undefined && m.expireSec < 5) err(where, 'délai de réponse trop court (5 s minimum)');
          if (m.screen) screen(m.screen, where);
          break;
        case 'combat': {
          const hs = w.stats.find((x) => x.id === m.health);
          if (!hs) err(where, `statistique de santé inconnue : ${m.health}`);
          else if (hs.max === undefined) warn(where, `la santé (${m.health}) devrait avoir un maximum`);
          for (const e of m.encounters) {
            if (!creatures.has(e.creature)) err(where, `créature inconnue : ${e.creature}`);
            checkCondition(where, e.when, b);
          }
          (m.costs ?? []).forEach((x) => checkAction(where, x, b));
          (m.defeat?.actions ?? []).forEach((x) => checkAction(where, x, b));
          checkCondition(where, m.when, b);
          if (m.heal && !stats.has(m.heal.currency)) err(where, `monnaie inconnue : ${m.heal.currency}`);
          if (m.duels) {
            if (!(m.duels.hp > 0)) err(where, 'points de vie des duels à 0');
            m.duels.rewards.forEach((x) => checkAction(where, x, b));
            checkCondition(where, m.duels.when, b);
          }
          if (!m.encounters.length && !m.duels) warn(where, 'ni créatures ni duels : l’arène sera vide');
          break;
        }
        case 'activity': {
          ids(m.activities, where);
          if (m.activities.length > 8) warn(where, 'plus de 8 activités : l’écran risque de dépasser la limite Discord');
          for (const a of m.activities) {
            const here = `${where} › ${a.id}`;
            checkCondition(here, a.when, b);
            a.costs.forEach((x) => checkAction(here, x, b));
            if (a.tool && !w.items.find((i) => i.id === a.tool!.item)?.tool) err(here, `${a.tool.item} n’est pas un outil`);
            if (a.job && !jobs.has(a.job.id)) err(here, `métier inconnu : ${a.job.id}`);
            if (!a.results.length || a.results.every((r) => r.weight <= 0)) err(here, 'au moins un résultat avec un poids positif');
            a.results.forEach((r) => {
              r.actions.forEach((x) => checkAction(here, x, b));
              checkCondition(here, r.when, b);
              r.bonus?.forEach((x) => checkCondition(here, x.when, b));
            });
            a.tool?.anyOf?.forEach((t) => w.items.find((i) => i.id === t)?.tool || err(here, `${t} n’est pas un outil`));
            a.boostedBy?.forEach((x) => mods.has(x) || err(here, `bonus inconnu : ${x}`));
            a.multipliers?.forEach((x) => {
              checkCondition(here, x.when, b);
              if (!(x.factor >= 0)) err(here, 'facteur de rendement invalide');
            });
            if (a.durationSec < 0 || a.cooldownSec < 0) err(here, 'durées négatives');
          }
          break;
        }
        case 'objective':
          Object.keys(m.goals).forEach((i) => checkItem(where, i));
          if (!Object.keys(m.goals).length) err(where, 'aucune ressource visée');
          if (m.currency && !stats.has(m.currency)) err(where, `monnaie inconnue : ${m.currency}`);
          checkText(where, m.description, b);
          m.onComplete?.actions.forEach((x) => checkAction(where, x, b));
          checkCondition(where, m.when, b);
          if (m.xpPerUnit && !stats.has(m.xpPerUnit.stat)) err(where, `statistique inconnue : ${m.xpPerUnit.stat}`);
          break;
      }
    }

    const checkWidget = (where: string, wd: WidgetDef) => {
      switch (wd.kind) {
        case 'player.status':
          wd.stats.forEach((s) => stats.has(s) || err(where, `statistique inconnue : ${s}`));
          break;
        case 'shop.catalog':
          modOf(wd.shop, 'shop', where);
          screen(wd.checkoutScreen, where);
          break;
        case 'shop.checkout':
          screen(wd.backScreen, where);
          break;
        case 'production.stations':
          modOf(wd.production, 'production', where);
          screen(wd.recipeScreen, where);
          break;
        case 'production.priorities':
          modOf(wd.production, 'production', where);
          break;
        case 'production.recipes':
          modOf(wd.production, 'production', where);
          screen(wd.backScreen, where);
          break;
        case 'inventory.stock':
          for (const v of wd.views) {
            modOf(v.inventory, 'inventory', where);
            if (v.buyback) modOf(v.buyback, 'buyback', where);
          }
          break;
        case 'buyback.sell':
          modOf(wd.buyback, 'buyback', where);
          break;
        case 'dialogue':
          modOf(wd.dialogue, 'dialogue', where);
          screen(wd.exitScreen, where);
          break;
        case 'dice':
          modOf(wd.dice, 'dice', where);
          break;
        case 'diceDuel':
          modOf(wd.diceDuel, 'diceDuel', where);
          break;
        case 'trade':
          modOf(wd.trade, 'trade', where);
          break;
        case 'map':
        case 'map.book':
        case 'nav':
        case 'expedition':
          if (!w.map) err(where, 'ce monde n’a pas de carte (page Carte)');
          break;
        case 'stalls.market':
          modOf(wd.stalls, 'stalls', where);
          break;
        case 'contracts.board':
          modOf(wd.contracts, 'contracts', where);
          break;
        case 'ads.board':
          modOf(wd.ads, 'ads', where);
          break;
        case 'lordship.manor':
          modOf(wd.lordship, 'lordship', where);
          break;
        case 'recipes.book':
          if (!w.knowledge?.length) warn(where, 'ce monde n’a pas de recettes à découvrir');
          break;
        case 'building.upgrade':
          if (!b?.levels?.length) warn(where, 'ce bâtiment n’a pas de niveaux d’amélioration');
          break;
        case 'combat.arena':
          modOf(wd.combat, 'combat', where);
          if (wd.openScreen) screen(wd.openScreen, where);
          break;
        case 'player.consumables':
          break;
        case 'activity.board':
          modOf(wd.activity, 'activity', where);
          break;
        case 'objective.board':
          modOf(wd.objective, 'objective', where);
          break;
        case 'player.tools':
          if (wd.repair && !stats.has(wd.repair.currency)) err(where, `monnaie inconnue : ${wd.repair.currency}`);
          break;
        case 'quest.board':
          if (!w.quests) err(where, 'aucune quête configurée dans ce monde');
          break;
        case 'player.sheet':
          wd.stats.forEach((s) => stats.has(s) || err(where, `statistique inconnue : ${s}`));
          break;
        case 'ranking':
          if (!stats.has(wd.stat)) err(where, `statistique inconnue : ${wd.stat}`);
          break;
      }
    };

    const walk = (blocks: Block[], where: string, nested: boolean) =>
      blocks.forEach((bl, i) => {
        const here = `${where} › bloc ${i + 1}`;
        checkCondition(here, bl.visibleIf, b);
        switch (bl.type) {
          case 'text':
            checkText(here, bl.text, b);
            break;
          case 'container':
            if (nested) err(here, 'un encadré ne peut pas contenir un autre encadré');
            walk(bl.children, here, true);
            break;
          case 'section':
            checkText(here, bl.text, b);
            checkButton(here, bl.button);
            break;
          case 'buttons':
            bl.buttons.forEach((bd, j) => checkButton(`${here} › bouton ${j + 1}`, bd));
            break;
          case 'widget':
            if (nested) err(here, 'un widget doit être placé au premier niveau de l’écran');
            checkWidget(here, bl.widget);
            break;
          default:
            break;
        }
      });
    const checkButton = (where: string, bd: { label: Text; visibleIf?: Condition; rule: import('./model.ts').Rule }) => {
      checkText(where, bd.label, b);
      checkCondition(where, bd.visibleIf, b);
      checkCondition(where, bd.rule.when, b);
      bd.rule.actions?.forEach((a) => checkAction(where, a, b));
      screen(bd.rule.onSuccess?.goto, where);
      screen(bd.rule.onFailure?.goto, where);
    };
    for (const s of b.screens) {
      const where = `${at} › écran ${s.id}`;
      if (s.guard) {
        checkCondition(where, s.guard.when, b);
        screen(s.guard.redirect, where);
      }
      walk(s.blocks, where, false);
    }
  }
  // Carte d'exploration.
  if (w.map) {
    const m = w.map;
    const W = 'Carte';
    if (!(m.width >= 3 && m.width <= 52 && m.height >= 3 && m.height <= 99)) err(W, 'taille : de 3 à 52 colonnes et de 3 à 99 lignes');
    const inside = (t: { x: number; y: number }) => t.x >= 0 && t.y >= 0 && t.x < m.width && t.y < m.height;
    const terrains = ids(m.terrains, 'Carte › terrains');
    if (!m.terrains.length) err(W, 'il faut au moins un terrain');
    if (!m.terrains.some((t) => t.weight > 0)) warn(W, 'aucun terrain n’a de poids : toute la carte sera du premier terrain');
    if (!inside(m.origin)) err(W, 'la case de départ est hors de la carte');
    for (const t of m.terrains) {
      const where = `Carte › terrain ${t.name}`;
      if (!t.emoji) err(where, 'emoji manquant');
      for (const a of [...(t.exploreCosts ?? []), ...(t.exploreActions ?? []), ...(t.investigate?.costs ?? []), ...(t.investigate?.actions ?? [])]) checkAction(where, a);
      for (const l of t.investigate?.loot ?? []) {
        checkItem(where, l.item);
        if (l.min > l.max || l.min < 0) err(where, `butin ${l.item} : minimum et maximum incohérents`);
      }
      for (const e of t.encounters ?? []) {
        for (const a of e.actions) checkAction(`${where} › ${e.name}`, a);
        checkCondition(`${where} › ${e.name}`, e.when);
      }
    }
    for (const t of m.tiles ?? []) {
      const where = `Carte › case ${t.x},${t.y}`;
      if (!inside(t)) err(where, 'hors de la carte');
      if (!terrains.has(t.terrain)) err(where, `terrain inconnu : ${t.terrain}`);
      if (t.building && !w.buildings.some((b) => b.id === t.building)) err(where, `bâtiment inconnu : ${t.building}`);
    }
    for (const p of m.passages ?? []) {
      const where = `Carte › passage ${p.name}`;
      if (!inside(p.from) || !inside(p.to)) err(where, 'case hors de la carte');
      checkCondition(where, p.when);
      checkCondition(where, p.requires);
    }
    if (m.reserve) {
      const rb = w.buildings.find((b) => b.id === m.reserve!.building);
      if (!rb?.modules.some((x) => x.id === m.reserve!.inventory && x.type === 'inventory')) err(W, `réserve des chantiers inconnue : ${m.reserve.building}/${m.reserve.inventory}`);
    }
    m.deliverRewards?.forEach((a) => checkAction('Carte › gains des livraisons', a));
    if (m.movement && m.movement !== 'boussole' && m.movement !== 'marche') err(W, `déplacement inconnu : ${m.movement}`);
    if (m.zones?.length) {
      ids(m.zones, 'Carte › zones');
      const inZone = (t: { x: number; y: number }) => m.zones!.find((z) => z.areas.some((a) => t.x >= a.x && t.y >= a.y && t.x < a.x + a.w && t.y < a.y + a.h));
      if (!inZone(m.origin)) err(W, 'la case de départ n’est dans aucune zone');
      if (m.zoneBorder && !terrains.has(m.zoneBorder)) err(W, `terrain des frontières inconnu : ${m.zoneBorder}`);
      for (const z of m.zones) {
        const where = `Carte › zone ${z.name}`;
        if (!z.areas.length) err(where, 'aucun rectangle de cases');
        for (const a of z.areas) if (a.w < 1 || a.h < 1 || !inside(a) || !inside({ x: a.x + a.w - 1, y: a.y + a.h - 1 })) err(where, 'rectangle hors de la carte');
        for (const t of Object.keys(z.terrains ?? {})) if (!terrains.has(t)) err(where, `terrain inconnu : ${t}`);
        if (z.home && inZone(z.home)?.id !== z.id) err(where, 'le point d’arrivée n’est pas dans la zone');
        if (z.building) {
          if (!w.buildings.some((b) => b.id === z.building)) err(where, `salon de la région inconnu : ${z.building}`);
          else if (m.plans?.some((p) => p.building === z.building)) err(where, 'le salon de la région ne peut pas être un bâtiment à construire');
          const at = m.tiles?.find((t) => t.building === z.building);
          if (at && inZone(at)?.id !== z.id) warn(where, 'le salon de la région est placé dans une autre zone');
        } else if (m.movement === 'marche') warn(where, 'pas de salon de région : en y entrant, les joueurs ne seront pas déplacés dans un salon vocal');
      }
      for (const p of m.passages ?? []) if (inZone(p.from)?.id === inZone(p.to)?.id) warn(`Carte › passage ${p.name}`, 'relie deux cases de la même zone');
    }
    const planned = new Set<string>();
    for (const p of m.plans ?? []) {
      const where = `Carte › plan ${p.building}`;
      if (!w.buildings.some((b) => b.id === p.building)) err(where, `bâtiment inconnu : ${p.building}`);
      if (planned.has(p.building)) err(where, 'ce bâtiment a déjà un plan');
      planned.add(p.building);
      if (p.item) checkItem(`${where} › plan à avoir`, p.item);
      if (m.tiles?.some((t) => t.building === p.building)) err(where, 'ce bâtiment est déjà placé sur une case fixe');
      for (const z of p.zones ?? []) if (!m.zones?.some((x) => x.id === z)) err(where, `région inconnue : ${z}`);
      for (const t of p.terrains) {
        if (!terrains.has(t)) err(where, `terrain inconnu : ${t}`);
        else if (!m.terrains.find((x) => x.id === t)!.buildable) warn(where, `le terrain ${t} n’est pas constructible`);
      }
      Object.keys(p.costs).forEach((i) => checkItem(where, i));
      for (const a of p.onBuilt ?? []) checkAction(where, a);
      for (const t of p.at ?? []) if (!inside(t)) err(where, `emplacement réservé hors de la carte : ${t.x},${t.y}`);
        else if (m.tiles?.some((x) => x.x === t.x && x.y === t.y && x.building && !w.buildings.find((b) => b.id === x.building)?.natural)) err(where, `l’emplacement ${t.x},${t.y} porte déjà un bâtiment`);
      if (p.atSpots && !(m.spots ?? []).some((s) => s.plans?.includes(p.building)) && !(m.wild?.spots ?? []).some((s) => s.plans?.includes(p.building))) warn(where, 'réservé aux points de collecte, mais aucun point ne le permet');
    }
    // Refonte du monde : bâtiments reproductibles, points de collecte, village et sorties, terres sauvages.
    for (const b of w.buildings.filter((x) => x.repeatable)) {
      if (!m.plans?.some((p) => p.building === b.id)) warn(`Bâtiment ${b.name}`, 'reproductible, mais aucun plan ne permet de le bâtir');
      if (m.tiles?.some((t) => t.building === b.id) || m.zones?.some((z) => z.building === b.id)) err(`Bâtiment ${b.name}`, 'un modèle reproductible ne peut pas être placé sur une case ni servir de salon de région');
    }
    const checkLoot = (where: string, loot: { item: string; chance: number; min: number; max: number }[] | undefined) => {
      for (const l of loot ?? []) {
        checkItem(where, l.item);
        if (!(l.chance >= 0 && l.chance <= 100) || l.min > l.max || l.min < 0) err(where, `butin ${l.item} : chance ou quantités incohérentes`);
      }
    };
    const checkSpotCommon = (where: string, s: NonNullable<typeof m.spots>[number] | NonNullable<NonNullable<typeof m.wild>['spots']>[number]) => {
      for (const id of s.plans ?? []) if (!w.buildings.some((b) => b.id === id)) err(where, `bâtiment constructible inconnu : ${id}`);
        else if (!m.plans?.some((p) => p.building === id)) warn(where, `${id} n’a pas de plan de construction`);
      for (const [a, b] of Object.entries(s.produce ?? {})) [a, b].forEach((i) => checkItem(where, i));
      if (s.yield !== undefined && !(s.yield > 0)) err(where, 'le rendement doit rester positif');
      if (s.gather) {
        checkLoot(`${where} › récolte`, s.gather.loot);
        s.gather.costs?.forEach((a) => checkAction(where, a));
        s.gather.actions?.forEach((a) => checkAction(where, a));
        checkCondition(where, s.gather.when);
      }
      for (const sec of s.secrets ?? []) {
        const sw = `${where} › secret ${sec.name}`;
        checkCondition(sw, sec.requires);
        sec.costs?.forEach((a) => checkAction(sw, a));
        sec.actions?.forEach((a) => checkAction(sw, a));
        checkLoot(sw, sec.loot);
        if (sec.reveals?.spot && !m.spots?.some((x) => x.id === sec.reveals!.spot)) err(sw, `point de collecte révélé inconnu : ${sec.reveals.spot}`);
        if (sec.reveals?.passage && !m.passages?.some((x) => x.id === sec.reveals!.passage)) err(sw, `passage révélé inconnu : ${sec.reveals.passage}`);
      }
    };
    if (m.spots?.length) ids(m.spots, 'Carte › points de collecte');
    const spotTiles = new Set<string>();
    for (const s of m.spots ?? []) {
      const where = `Carte › point de collecte ${s.name}`;
      if (!inside(s)) err(where, 'hors de la carte');
      const k = `${s.x},${s.y}`;
      if (spotTiles.has(k)) err(where, 'deux points de collecte sur la même case');
      spotTiles.add(k);
      checkCondition(where, s.when);
      checkSpotCommon(where, s);
    }
    if (m.village && !m.zones?.some((z) => z.id === m.village)) err(W, `village inconnu (région) : ${m.village}`);
    for (const e of m.exits ?? []) {
      const where = `Carte › sortie ${e.id}`;
      if (!w.buildings.some((b) => b.id === e.building)) err(where, `bâtiment inconnu : ${e.building}`);
      if (!m.zones?.some((z) => z.id === e.to)) err(where, `région inconnue : ${e.to}`);
      if (!m.village) err(where, 'aucun village défini : une sortie part du village');
      const at = m.tiles?.find((t) => t.building === e.building);
      if (!at) warn(where, 'le bâtiment de la sortie n’est placé sur aucune case');
      else if (m.village && m.zones?.find((z) => z.areas.some((a) => at.x >= a.x && at.y >= a.y && at.x < a.x + a.w && at.y < a.y + a.h))?.id !== m.village) err(where, 'la sortie doit être dans le village');
    }
    if (m.wild) {
      const ww = m.wild;
      for (const id of [ww.sea, ww.coast, ww.river, ww.ford]) if (id && !terrains.has(id)) err('Carte › terres sauvages', `terrain inconnu : ${id}`);
      if (!ww.biomes.length) err('Carte › terres sauvages', 'aucune règle de terrain');
      for (const b of ww.biomes) if (!terrains.has(b.terrain)) err('Carte › terres sauvages', `terrain inconnu : ${b.terrain}`);
      if (!ww.biomes.some((b) => !b.elevation && !b.moisture)) warn('Carte › terres sauvages', 'aucune règle « par défaut » (sans relief ni humidité) : le premier terrain franchissable servira');
      if (ww.spots?.length) ids(ww.spots, 'Carte › terres sauvages › points');
      for (const s of ww.spots ?? []) {
        const where = `Carte › terres sauvages › ${s.name}`;
        for (const t of s.terrains) if (!terrains.has(t)) err(where, `terrain inconnu : ${t}`);
        if (m.spots?.some((x) => x.id === s.id)) err(where, 'même identifiant qu’un point placé à la main');
        if (s.yieldRange && !(s.yieldRange[0] > 0 && s.yieldRange[1] >= s.yieldRange[0])) err(where, 'fourchette de rendement incohérente');
        checkSpotCommon(where, s);
        for (const l of s.stock ?? []) checkItem(`${where} › réserve`, l.item);
      }
      if (ww.pillage && !(ww.pillage.everyHours > 0 && ww.pillage.percent > 0 && ww.pillage.percent <= 100)) err('Carte › terres sauvages', 'pillards : une période en heures et un pourcentage entre 1 et 100');
    }
  }
  for (const b of w.buildings) {
    for (const l of b.links ?? []) if (!w.buildings.some((x) => x.id === l)) err(`Bâtiment ${b.name}`, `salon lié inconnu : ${l}`);
    for (const t of b.travel ?? []) {
      const dest = w.buildings.find((x) => x.id === t.to);
      if (!dest) err(`Bâtiment ${b.name}`, `voyage vers un lieu inconnu : ${t.to}`);
      else if (!dest.hidden) warn(`Bâtiment ${b.name}`, `voyage vers ${dest.name}, qui n’est pas caché (on peut y aller directement)`);
      checkCondition(`Bâtiment ${b.name}`, t.when);
    }
  }
  if (w.map?.expeditions?.length) ids(w.map.expeditions, 'Carte › explorations');
  for (const x of w.map?.expeditions ?? []) {
    const where = `Carte › exploration ${x.name}`;
    if (!w.buildings.some((b) => b.id === x.from)) err(where, `salon d’expédition inconnu : ${x.from}`);
    for (const i of x.provisions?.items ?? []) checkItem(where, i);
    for (const i of Object.keys(x.items ?? {})) checkItem(where, i);
    for (const slot of x.equipment ?? []) if (!w.items.some((i) => i.equipment?.slot === slot)) warn(where, `aucun objet ne va dans l’emplacement « ${slot} »`);
    if (x.minLevel && x.minLevel > (w.quests?.levels.length ?? 1)) err(where, `niveau ${x.minLevel} inexistant (il y en a ${w.quests?.levels.length ?? 1})`);
    x.costs?.forEach((a) => checkAction(where, a));
    checkCondition(where, x.when);
    if (x.destination) {
      x.destination.actions?.forEach((a) => checkAction(`${where} › but`, a));
      for (const l of x.destination.loot ?? []) checkItem(`${where} › but`, l.item);
      for (const l of x.destination.stock ?? []) checkItem(`${where} › réserve du but`, l.item);
      if (w.map && !(w.map.wild || (x.destination.x >= 0 && x.destination.y >= 0 && x.destination.x < w.map.width && x.destination.y < w.map.height))) err(where, 'le but est hors de la carte (et il n’y a pas de terres sauvages)');
    }
    if (x.encounters?.length) ids(x.encounters, `${where} › rencontres`);
    for (const r of x.encounters ?? []) {
      const rw = `${where} › rencontre ${r.name}`;
      if (!(r.chance >= 0 && r.chance <= 100)) err(rw, 'chance entre 0 et 100');
      checkCondition(rw, r.when);
      r.actions.forEach((a) => checkAction(rw, a));
      r.otherwise?.actions.forEach((a) => checkAction(rw, a));
    }
  }
  if (w.map?.navigation === 'salons' && !w.map.tiles?.some((t) => t.x === w.map!.origin.x && t.y === w.map!.origin.y && t.building)) err('Carte', 'déplacements par salon vocal : la case de départ doit porter un bâtiment (le lieu visible de tous)');
  for (const j of w.jobs) if (j.xpGrowth !== undefined && !(j.xpGrowth >= 1)) err(`Métier ${j.name}`, 'la hausse par niveau doit être d’au moins 1');
  for (const it of w.items) if (it.bagSlot && !it.bagBonus) warn(`Objet ${it.name}`, 'emplacement de transport sans bonus de sac');

  return issues;
}
