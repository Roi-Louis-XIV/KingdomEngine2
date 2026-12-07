/**
 * Quêtes générées du Royaume (Louis, 7 décembre : « au moins 500 quêtes au total, pour faire vivre le jeu même sans
 * lore pour le moment »). Elles sont tirées de ce qui existe dans le monde : lieux de récolte, travaux de chaque
 * bâtiment, expéditions et leurs rencontres, fouilles, commerce et vie du village.
 *
 * Règle : une quête n'est proposée que si on peut la faire. Bâtiment construit (`built`), niveau du joueur (XP),
 * métier ou recette (les mêmes conditions que le travail visé). Les travaux qui dépendent du niveau d'un bâtiment
 * (amélioration) ne donnent pas de quête : le panneau ne sait pas dans quel bâtiment on se trouvera.
 */

const built = (building) => ({ type: 'built', building });
const xpAtLeast = (value) => ({ type: 'stat', stat: 'xp', op: 'gte', value });
const all = (...conditions) => {
  const c = conditions.filter(Boolean);
  return c.length === 0 ? undefined : c.length === 1 ? c[0] : { type: 'all', conditions: c };
};
const count = (id, label, tags, target) => ({ id, kind: 'count', label, tags: Array.isArray(tags) ? tags : [tags], target });
const plural = (n, one, many = `${one}s`) => `${n} ${n > 1 ? many : one}`;
const lower = (s) => s.charAt(0).toLowerCase() + s.slice(1);

/**
 * Condition d'un travail, vue du panneau des quêtes : les variables du monde prennent leur valeur de départ ; le
 * métier et les recettes restent (condition du joueur) ; le niveau d'un bâtiment ou un objectif : pas de quête.
 * Renvoie { skip } ou { when }.
 */
function gate(world, c) {
  if (!c) return { when: undefined };
  const vars = Object.fromEntries((world.variables ?? []).map((v) => [v.id, v.initial]));
  const OPS = { eq: (a, b) => a === b, neq: (a, b) => a !== b, gt: (a, b) => a > b, gte: (a, b) => a >= b, lt: (a, b) => a < b, lte: (a, b) => a <= b };
  // Simplifie : true / false / condition du joueur / 'skip'.
  const walk = (x) => {
    switch (x.type) {
      case 'variable':
        return OPS[x.op]?.(vars[x.variable], x.value) ?? false;
      case 'jobLevel':
      case 'knows':
        return x;
      case 'all': {
        const parts = x.conditions.map(walk);
        if (parts.includes('skip')) return 'skip';
        if (parts.includes(false)) return false;
        const rest = parts.filter((p) => p !== true);
        return rest.length === 0 ? true : rest.length === 1 ? rest[0] : { type: 'all', conditions: rest };
      }
      case 'not': {
        const v = walk(x.condition);
        return v === 'skip' ? 'skip' : v === true ? false : v === false ? true : { type: 'not', condition: v };
      }
      default:
        return 'skip';
    }
  };
  const v = walk(c);
  if (v === 'skip' || v === false) return { skip: true };
  return { when: v === true ? undefined : v };
}

// Qui confie la quête, selon le lieu.
const GIVER = { ferme: 'Agathe', foret: 'Sylvain', camp: 'Sylvain', mine: 'Roland', carriere: 'Roland', forge: 'Wagner', taverne: 'Edgar', moulin: 'Agathe', eglise: 'Père Anselme', port: 'Maëlis', pont: 'Maëlis', scierie: 'Le Roi', charpentier: 'Le Roi', tannerie: 'Agathe', tailleur: 'Maëlis' };
const DIR_GIVER = { nord: 'Roland', sud: 'Maëlis', est: 'Edgar Brassebarbe', ouest: 'Sylvain' };
const LEVEL_XP = [0, 0, 150, 400, 900];

export function moreQuests(world, existing) {
  const out = [];
  const used = new Set(existing.flatMap((q) => q.steps.flatMap((s) => (s.kind === 'count' ? s.tags.map((t) => `${t}#${s.target}`) : []))));
  const ids = new Set(existing.map((q) => q.id));
  const add = (id, name, emoji, giver, difficulty, steps, o = {}) => {
    // Pas deux quêtes qui demandent exactement la même chose.
    const key = steps.map((s) => `${s.tags.join('|')}#${s.target}`).join('+');
    if (used.has(key) || ids.has(id)) return;
    used.add(key);
    ids.add(id);
    out.push({ id, name, emoji, giver, difficulty, steps, rewards: o.rewards ?? [], ...(o.description ? { description: o.description } : {}), ...(o.when ? { when: o.when } : {}) });
  };
  const bname = (id) => world.buildings.find((b) => b.id === id)?.name ?? id;

  // ── 1. Récoltes, lieu par lieu ─────────────────────────────────────────────────────────────────
  const GATHER_NAMES = {
    'Ramasser du bois': ['Fagots de', 'Le bois de', 'Le bûcheron de'],
    'Ramasser des pierres': ['Cailloux de', 'Les pierres de', 'Le carrier de'],
    Glaner: ['Glanage à', 'Les gerbes de', 'Le glaneur de'],
    'Pêcher à la ligne': ['Une ligne à', 'Le panier de', 'Le pêcheur de'],
  };
  for (const s of world.map.spots.filter((x) => x.gather && !x.hidden)) {
    const names = GATHER_NAMES[s.gather.label] ?? ['Récolte à', 'Récoltes à', 'Le récolteur de'];
    const place = lower(s.name);
    [5, 12, 25].forEach((n, i) =>
      add(`g-recolte-${s.id}-${n}`, `${names[i]} ${place}`.replace(/de le /g, 'du ').replace(/à le /g, 'au ').replace(/de la /g, 'de la '), s.emoji, i === 2 ? 'Le Roi' : 'Maëlis', i + 1, [count('n', `${s.gather.label} : ${s.name}`, `spot:gather:${s.id}`, n)], {
        description: `Rejoins le salon de ${s.name} (depuis la porte de sa région), puis « ${s.gather.label} » ${plural(n, 'fois', 'fois')}.`,
      }),
    );
  }
  // Par sorte de lieu, sur tout le Royaume.
  const KINDS = [
    ['foret-chene', 'Les chênes du Royaume', '🌳', 'dans les forêts de chênes'],
    ['foret-bouleau', 'Les bouleaux du Royaume', '🌳', 'dans les forêts de bouleaux'],
    ['plaine', 'Les blés du Royaume', '🌾', 'dans les plaines'],
    ['colline', 'Les pierres du Royaume', '🪨', 'dans les collines et les carrières'],
  ];
  for (const [kind, name, emoji, where] of KINDS)
    if (world.map.spots.some((s) => s.kind === kind)) add(`g-sorte-${kind}`, name, emoji, 'Le Roi', 3, [count('n', `Récolter ${where}`, `spot:gather:${kind}`, 40)], { description: `Quarante récoltes ${where}, où que ce soit dans le Royaume.` });

  // ── 2. Travaux des bâtiments ───────────────────────────────────────────────────────────────────
  const TIER = [
    ['Coup de main', 'Un premier essai'],
    ['À la tâche', 'Le métier rentre'],
    ['Ouvrier émérite', 'Les mains d’or'],
  ];
  for (const b of world.buildings) {
    if (b.hidden || b.natural) continue;
    const acts = b.modules.flatMap((m) => m.activities ?? []);
    for (const a of acts) {
      const g = gate(world, a.when);
      if (g.skip) continue;
      const when = all(built(b.id), g.when);
      const long = (a.durationSec ?? 0) >= 240;
      const targets = long ? [1, 3, 6] : [3, 8, 15];
      const giver = GIVER[b.id] ?? 'Le Roi';
      targets.forEach((n, i) => {
        const title = `${TIER[i][long ? 1 : 0]} : ${lower(a.name)}`;
        add(`g-travail-${b.id}-${a.id}-${n}`, title.charAt(0).toUpperCase() + title.slice(1), a.emoji, giver, i + 1, [count('n', `${a.name} (${b.name})`, `activity:${b.id}/${a.id}`, n)], {
          when,
          description: `${b.name} : lance « ${a.name} » ${plural(n, 'fois', 'fois')}.${a.description ? ` ${a.description}.` : ''}`.replace('..', '.'),
        });
      });
    }
  }

  // ── 3. Expéditions ─────────────────────────────────────────────────────────────────────────────
  const dirOf = (x) => Object.entries({ refuge: 'nord', ponton: 'sud', cabane: 'est', 'camp-oree': 'ouest' }).find(([h]) => h === x.from)?.[1] ?? 'nord';
  const TRAVEL = { nord: 'Porte Nord → « Voyager vers les montagnes »', sud: 'Porte Sud → « Voyager vers la mer »', est: 'Porte Est → « Voyager vers les collines lointaines »', ouest: 'Porte Ouest → « Voyager vers les grandes forêts »' };
  for (const x of world.map.expeditions) {
    const lvl = x.minLevel ?? 1;
    const dir = dirOf(x);
    const d = x.destination;
    if (!d) continue;
    add(`g-exp-${x.id}`, x.name, x.emoji, DIR_GIVER[dir], Math.min(3, lvl), [count('n', `Atteindre : ${d.name}`, `expedition:done:${x.id}`, 1)], {
      when: lvl > 1 ? xpAtLeast(LEVEL_XP[lvl]) : undefined,
      description: `${TRAVEL[dir]} → ${x.name}. ${x.objective ?? ''}`.trim(),
    });
  }
  // Par porte : toutes les expéditions faciles, puis toutes.
  for (const dir of ['nord', 'sud', 'est', 'ouest']) {
    const xs = world.map.expeditions.filter((x) => dirOf(x) === dir);
    const easy = xs.filter((x) => (x.minLevel ?? 1) <= 1);
    const word = { nord: 'du Nord', sud: 'du Sud', est: 'de l’Est', ouest: 'de l’Ouest' }[dir];
    if (easy.length >= 3) add(`g-porte-${dir}-3`, `Les sentiers ${word}`, '🧭', DIR_GIVER[dir], 2, [count('n', `Accomplir 3 expéditions ${word}`, easy.map((x) => `expedition:done:${x.id}`), 3)], { description: `Trois expéditions différentes au-delà de la porte ${word.replace('du ', '').replace('de l’', '')}.` });
    add(`g-porte-${dir}-6`, `Connaître les terres ${word}`, '🗺️', DIR_GIVER[dir], 3, [count('n', `Accomplir 6 expéditions ${word}`, xs.map((x) => `expedition:done:${x.id}`), 6)], { when: xpAtLeast(400) });
    add(`g-porte-${dir}-all`, `Maître des terres ${word}`, '👑', 'Le Roi', 3, [count('n', `Accomplir toutes les expéditions ${word} (${xs.length})`, xs.map((x) => `expedition:done:${x.id}`), xs.length)], { when: xpAtLeast(900), rewards: [{ type: 'item.give', item: 'gemme', qty: 2 }] });
  }
  const allDone = world.map.expeditions.map((x) => `expedition:done:${x.id}`);
  [5, 10, 20, 35].forEach((n, i) => add(`g-exp-total-${n}`, ['Voyageur', 'Grand voyageur', 'Explorateur du Royaume', 'Légende des chemins'][i], '🧭', 'Le Roi', i < 1 ? 2 : 3, [count('n', `Accomplir ${n} expéditions différentes`, allDone, n)], { when: xpAtLeast([0, 150, 400, 900][i]) }));
  [3, 10, 25, 50].forEach((n, i) => add(`g-depart-${n}`, ['Le goût du départ', 'Toujours sur la route', 'L’appel du lointain', 'Sans attaches'][i], '🎒', 'Maëlis', Math.min(3, i + 1), [count('n', `Partir ${n} fois en expédition`, 'expedition:start', n)]));

  // Rencontres.
  const encs = new Map();
  for (const x of world.map.expeditions) for (const e of x.encounters ?? []) if (!encs.has(e.id)) encs.set(e.id, e);
  for (const e of encs.values()) {
    if (e.when) {
      const fight = e.when.slot === 'arme';
      add(`g-rencontre-${e.id}-1`, fight ? `Face à face : ${lower(e.name)}` : `Paré pour : ${lower(e.name)}`, e.emoji, 'Le Roi', 2, [count('n', fight ? `Repousser ${lower(e.name)} en expédition` : `Affronter ${lower(e.name)} bien équipé`, `expedition:encounter:${e.id}:won`, 1)], { description: fight ? 'Il te faudra une arme.' : 'Le bon vêtement fait toute la différence.' });
      add(`g-rencontre-${e.id}-3`, fight ? `Le fléau des chemins : ${lower(e.name)}` : `Aguerri : ${lower(e.name)}`, e.emoji, 'Le Roi', 3, [count('n', fight ? `Repousser 3 fois ${lower(e.name)}` : `Affronter 3 fois ${lower(e.name)} bien équipé`, `expedition:encounter:${e.id}:won`, 3)], { when: xpAtLeast(400) });
    } else add(`g-rencontre-${e.id}`, `Rencontre : ${lower(e.name)}`, e.emoji, 'Maëlis', 1, [count('n', `Rencontrer ${lower(e.name)} en expédition`, `expedition:encounter:${e.id}`, 1)], { description: 'Au hasard des chemins, au-delà des portes.' });
  }
  [5, 15, 40].forEach((n, i) => add(`g-rencontres-${n}`, ['Les gens de la route', 'Rien ne m’étonne', 'J’ai tout vu'][i], '❗', 'Le Roi', i + 1, [count('n', `Faire ${n} rencontres en expédition`, 'expedition:encounter', n)]));

  // ── 4. Fouilles, terres inconnues, découvertes ─────────────────────────────────────────────────
  const T = { colline: 'les collines', foret: 'les forêts', marais: 'les marais', prairie: 'les prairies', plaine: 'les plaines', berge: 'les berges', gue: 'les gués' };
  for (const [t, label] of Object.entries(T)) {
    if (!world.map.terrains.some((x) => x.id === t)) continue;
    [3, 8].forEach((n, i) => add(`g-fouille-${t}-${n}`, `${i ? 'Ratisser' : 'Fouiller'} ${label}`, '🔎', 'Le Roi', i + 1, [count('n', `Fouiller ${plural(n, 'fois', 'fois')} ${label} en expédition`, `map:investigate:${t}`, n)], { description: 'En expédition, « Fouiller les environs » sur une case du bon terrain.' }));
  }
  [10, 25, 50].forEach((n, i) => add(`g-fouilles-${n}`, ['Les yeux partout', 'Rien ne m’échappe', 'Le grand fouilleur'][i], '🔎', 'Le Roi', i + 1, [count('n', `Fouiller ${n} fois en expédition`, 'map:investigate', n)]));
  [10, 60, 100].forEach((n, i) => add(`g-sauvage-${n}`, ['Hors des sentiers', 'Le marcheur infatigable', 'Cent lieux inconnus'][i], '🗺️', 'Le Roi', i + 1, [count('n', `Parcourir ${n} lieux des terres inconnues`, 'map:wild', n)]));
  [1, 3, 6].forEach((n, i) => add(`g-decouverte-${n}`, ['Une trouvaille', 'Le découvreur', 'Le cartographe'][i], '📍', 'Le Roi', i + 1, [count('n', `Découvrir ${plural(n, 'lieu', 'lieux')} en terres inconnues`, 'map:spot', n)], { description: 'En fouillant en expédition, on découvre parfois une forêt, un filon, des ruines…' }));
  for (const s of world.map.wild?.spots ?? []) add(`g-trouver-${s.id}`, `À la recherche : ${lower(s.name)}`, s.emoji, 'Le Roi', s.rarity === 'rare' || s.id.includes('or') || s.id.includes('ruines') ? 3 : 2, [count('n', `Découvrir : ${s.name}`, [`map:spot:${s.id}`, `spot:gather:${s.id}`], 1)], { description: 'Quelque part au-delà des portes. Fouille en expédition, puis récolte sur place.' });

  // ── 5. Vie du village : commerce, commandes, chantiers, repas ──────────────────────────────────
  const life = [
    ['g-commandes-5', 'Le fournisseur', '📜', 'Maëlis', 2, 'Remplir 5 commandes', 'contract:done', 5],
    ['g-commandes-10', 'Le fournisseur attitré', '📜', 'Maëlis', 3, 'Remplir 10 commandes', 'contract:done', 10],
    ['g-commandes-20', 'Le pilier du Royaume', '📜', 'Le Roi', 3, 'Remplir 20 commandes', 'contract:done', 20],
    ['g-livraisons-10', 'Livreur', '📦', 'Maëlis', 1, 'Livrer 10 objets aux commandes', 'contract:deliver', 10],
    ['g-livraisons-40', 'Le roulier', '📦', 'Maëlis', 2, 'Livrer 40 objets aux commandes', 'contract:deliver', 40],
    ['g-annonce-1', 'Petite annonce', '📢', 'Maëlis', 1, 'Publier une petite annonce', 'ad:post', 1],
    ['g-annonce-5', 'Le crieur', '📢', 'Maëlis', 2, 'Publier 5 petites annonces', 'ad:post', 5],
    ['g-annonce-rep-1', 'Rendre service', '🤝', 'Maëlis', 1, 'Répondre à une petite annonce', 'ad:fill', 1],
    ['g-annonce-rep-10', 'Toujours là pour les autres', '🤝', 'Maëlis', 2, 'Fournir 10 objets à des annonces', 'ad:fill', 10],
    ['g-echoppe', 'Mon échoppe', '🏪', 'Maëlis', 1, 'Ouvrir son échoppe', 'stall:build', 1],
    ['g-echoppe-plus', 'Une plus belle échoppe', '🏪', 'Maëlis', 2, 'Agrandir son échoppe', 'stall:upgrade', 1],
    ['g-vente-5', 'Premières ventes', '💰', 'Maëlis', 1, 'Vendre 5 objets dans son échoppe', 'stall:sell', 5],
    ['g-vente-25', 'Le marchand', '💰', 'Maëlis', 2, 'Vendre 25 objets dans son échoppe', 'stall:sell', 25],
    ['g-vente-100', 'Le négociant', '💰', 'Le Roi', 3, 'Vendre 100 objets dans son échoppe', 'stall:sell', 100],
    ['g-achat-5', 'Le client', '🛍️', 'Maëlis', 1, 'Acheter 5 objets dans les échoppes des autres', 'stall:buy', 5],
    ['g-echange-1', 'Troc', '🔄', 'Maëlis', 1, 'Conclure un échange avec un autre habitant', 'trade', 1],
    ['g-echange-5', 'Le troqueur', '🔄', 'Maëlis', 2, 'Conclure 5 échanges', 'trade', 5],
    ['g-chantier-20', 'Porteur de pierres', '🏗️', 'Le Roi', 1, 'Livrer 20 matériaux à des chantiers', 'map:deliver', 20],
    ['g-chantier-60', 'Bâtisseur', '🏗️', 'Le Roi', 2, 'Livrer 60 matériaux à des chantiers', 'map:deliver', 60],
    ['g-chantier-200', 'Maître d’œuvre', '🏗️', 'Le Roi', 3, 'Livrer 200 matériaux à des chantiers', 'map:deliver', 200],
    ['g-ouvrir-chantier', 'Premier chantier', '📐', 'Le Roi', 2, 'Ouvrir un chantier (avec le plan d’un bâtiment)', 'map:site', 1],
    ['g-ouvrir-chantier-3', 'Fondateur', '📐', 'Le Roi', 3, 'Ouvrir 3 chantiers', 'map:site', 3],
    ['g-ameliorer-30', 'Agrandir le village', '🔨', 'Le Roi', 2, 'Livrer 30 matériaux pour améliorer des bâtiments', 'upgrade:deliver', 30],
    ['g-ameliorer-100', 'Le grand œuvre', '🔨', 'Le Roi', 3, 'Livrer 100 matériaux pour améliorer des bâtiments', 'upgrade:deliver', 100],
    ['g-titre', 'Seigneur', '📜', 'Le Roi', 3, 'Prendre le titre de propriété d’un bâtiment', 'lord:claim', 1],
    ['g-colporteur', 'Chez le colporteur', '🧺', 'Maëlis', 1, 'Acheter 3 objets au colporteur de la Place', 'shop:place/colporteur', 3],
  ];
  for (const [id, name, emoji, giver, d, label, tag, n] of life) add(id, name, emoji, giver, d, [count('n', label, tag, n)]);
  if (world.buildings.some((b) => b.id === 'taverne')) {
    add('g-taverne-3', 'Un habitué', '🍺', 'Edgar Brassebarbe', 1, [count('n', 'Commander 3 plats ou boissons à la taverne', ['shop:taverne/carte', 'shop:taverne/comptoir'], 3)], { when: built('taverne') });
    add('g-taverne-15', 'Pilier de comptoir', '🍺', 'Edgar Brassebarbe', 2, [count('n', 'Commander 15 plats ou boissons à la taverne', ['shop:taverne/carte', 'shop:taverne/comptoir'], 15)], { when: built('taverne') });
    add('g-des-3', 'La main chanceuse', '🎲', 'Edgar Brassebarbe', 2, [count('n', 'Gagner 3 parties de dés', 'dice:taverne/des:win', 3)], { when: built('taverne') });
    add('g-des-10', 'Le roi des dés', '🎲', 'Edgar Brassebarbe', 3, [count('n', 'Gagner 10 parties de dés', 'dice:taverne/des:win', 10)], { when: built('taverne') });
  }
  // Manger et boire ce qu'on emporte en expédition.
  for (const id of ['pain', 'soupe', 'poisson', 'baies', 'champignon', 'pain_emballe', 'gamelle_soupe', 'gamelle_ragout', 'gourde_eau', 'miel']) {
    const it = world.items.find((i) => i.id === id);
    if (it) add(`g-manger-${id}`, `Goûter : ${lower(it.name)}`, it.emoji, 'Edgar Brassebarbe', 1, [count('n', `Consommer 3 × ${it.name}`, `consume:${id}`, 3)], { description: 'Dans 🎒 Mon inventaire, « Consommer ».' });
  }
  for (const k of world.knowledge ?? []) add(`g-lire-${k.id}`, `Le savoir : ${lower(k.name)}`, '📖', 'Père Anselme', 2, [count('n', `Apprendre : ${k.name}`, `learn:${k.id}`, 1)], { description: 'Trouve le parchemin (fouilles, ruines) et lis-le.' });

  // ── 6. Les lieux, région par région ────────────────────────────────────────────────────────────
  const GATES = { nord: 'sortie-nord', sud: 'sortie-sud', est: 'sortie-est', ouest: 'sortie-ouest' };
  for (const [dir, gate] of Object.entries(GATES)) {
    const g = world.buildings.find((b) => b.id === gate);
    const places = (g?.links ?? []).filter((id) => world.buildings.find((b) => b.id === id)?.natural);
    const word = { nord: 'du Nord', sud: 'du Sud', est: 'de l’Est', ouest: 'de l’Ouest' }[dir];
    if (places.length >= 2)
      add(`g-tour-${dir}`, `Le tour ${word}`, '🧭', DIR_GIVER[dir], 1, places.slice(0, 6).map((id, i) => count(`l${i}`, `Rejoindre : ${bname(id)}`, `place:${id}`, 1)), { description: `Depuis la porte ${word.replace('du ', '').replace('de l’', '')}, rejoins chacun de ces salons.` });
    // Une journée dans la région : récolter dans trois lieux différents.
    const spots = world.map.spots.filter((s) => !s.hidden && s.gather && places.includes(`lieu-${s.id}`));
    for (let k = 0; k + 2 < spots.length; k += 2) {
      const trio = spots.slice(k, k + 3);
      add(`g-journee-${dir}-${k}`, `Une journée ${word}${k ? ` (${k / 2 + 1})` : ''}`, '☀️', DIR_GIVER[dir], 2, trio.map((s, i) => count(`s${i}`, `${s.gather.label} : ${s.name}`, `spot:gather:${s.id}`, 3)), { description: 'Trois lieux de la même région, trois récoltes dans chacun.' });
    }
  }
  return out;
}
