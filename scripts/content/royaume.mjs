// Génère content/royaume-exploration/world.json : « Le Royaume — exploration ».
// Monde ouvert en continu : une seule Place du village au départ, une carte de 15×15 cases à explorer
// (brouillard propre à chaque joueur, on avance à la boussole), un Livre du village écrit par les joueurs,
// et des bâtiments à construire ensemble sur la carte (leurs salons Discord naissent à la construction).
// Lancer : node scripts/content/royaume.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '../../content/royaume-exploration/world.json');

// Mode test rapide (demandé par Louis le 3 décembre) : toutes les durées ramenées à environ 20 secondes
// (exploration d'une case voisine, fouille et son délai, travaux des bâtiments, prière). Mettre à false pour le vrai rythme.
const RAPIDE = true;

// ---------------------------------------------------------------------------
// Aides
// ---------------------------------------------------------------------------
const give = (item, qty = 1) => ({ type: 'item.give', item, qty });
const take = (item, qty = 1) => ({ type: 'item.take', item, qty });
const stat = (s, amount) => ({ type: 'stat.add', stat: s, amount });
const energy = (n) => stat('energie', -n);
const xp = (n) => stat('xp', n);
const go = (label, screen, o = {}) => ({ label, rule: { onSuccess: { goto: screen } }, ...o });
const buttons = (list) => ({ type: 'buttons', buttons: list });
const text = (t) => ({ type: 'text', text: t });
const box = (children, accent) => ({ type: 'container', children, ...(accent ? { accent } : {}) });
const widget = (w) => ({ type: 'widget', widget: w });
const notice = () => ({ type: 'notice' });
const loot = (item, chance, min, max = min) => ({ item, chance, min, max });

/** Activité temporisée simple. */
function activity(id, name, emoji, o) {
  return {
    id,
    name,
    emoji,
    ...(o.description ? { description: o.description } : {}),
    durationSec: o.duration ?? 120,
    cooldownSec: o.cooldown ?? 0,
    costs: o.costs ?? [],
    ...(o.job ? { job: { id: o.job, xp: o.jobXp ?? 6 } } : {}),
    rolls: 1,
    results: o.results ?? [{ weight: 1, label: o.label ?? name, actions: o.actions ?? [] }],
  };
}

// ---------------------------------------------------------------------------
// Statistiques, objets, métiers
// ---------------------------------------------------------------------------
const stats = [
  { id: 'ecus', name: 'Écus', emoji: '💰', min: 0, initial: 0, kind: 'currency', unit: 'écus' },
  { id: 'xp', name: 'XP', emoji: '⭐', min: 0, initial: 0, kind: 'value', unit: 'XP' },
  { id: 'energie', name: 'Endurance', emoji: '⚡', min: 0, max: 100, initial: 100, kind: 'gauge', drift: { amount: 2, everySec: 60, restSec: 120 } },
];

const food = (amount) => ({ effects: [stat('energie', amount)] });
const items = [
  { id: 'buche', name: 'Bûche', emoji: '🪵', category: 'Ressources' },
  { id: 'planche', name: 'Planche', emoji: '🟫', category: 'Matériaux' },
  { id: 'pierre', name: 'Pierre', emoji: '🪨', category: 'Ressources' },
  { id: 'minerai', name: 'Minerai de fer', emoji: '⚫', category: 'Ressources' },
  { id: 'lingot', name: 'Lingot de fer', emoji: '🔩', category: 'Matériaux' },
  { id: 'ble', name: 'Gerbe de blé', emoji: '🌾', category: 'Ressources' },
  { id: 'farine', name: 'Sac de farine', emoji: '🥡', category: 'Matériaux' },
  { id: 'herbes', name: 'Herbes sauvages', emoji: '🌿', category: 'Ressources' },
  { id: 'plume', name: 'Plume', emoji: '🪶', category: 'Ressources' },
  { id: 'corde', name: 'Corde', emoji: '🪢', category: 'Outils' },
  { id: 'gemme', name: 'Gemme brute', emoji: '💎', category: 'Trésors' },
  { id: 'piece', name: 'Pièce ancienne', emoji: '🪙', category: 'Trésors' },
  { id: 'carte_tresor', name: 'Carte au trésor déchirée', emoji: '📜', category: 'Trésors' },
  { id: 'champignon', name: 'Champignon', emoji: '🍄', category: 'Vivres', consumable: food(5) },
  { id: 'baies', name: 'Baies', emoji: '🫐', category: 'Vivres', consumable: food(8) },
  { id: 'poisson', name: 'Poisson', emoji: '🐟', category: 'Vivres', consumable: food(10) },
  { id: 'pain', name: 'Pain', emoji: '🍞', category: 'Vivres', consumable: food(25) },
  { id: 'soupe', name: 'Soupe', emoji: '🥣', category: 'Vivres', consumable: food(35) },
];

const jobs = [
  { id: 'bucheron', name: 'Bûcheron', emoji: '🪓', xpPerLevel: 120, maxLevel: 5 },
  { id: 'mineur', name: 'Mineur', emoji: '⛏️', xpPerLevel: 120, maxLevel: 5 },
  { id: 'fermier', name: 'Fermier', emoji: '🌾', xpPerLevel: 120, maxLevel: 5 },
  { id: 'pecheur', name: 'Pêcheur', emoji: '🎣', xpPerLevel: 120, maxLevel: 5 },
  { id: 'artisan', name: 'Artisan', emoji: '🔨', xpPerLevel: 120, maxLevel: 5 },
  { id: 'cuisinier', name: 'Cuisinier', emoji: '🧑‍🍳', xpPerLevel: 120, maxLevel: 5 },
];

// ---------------------------------------------------------------------------
// Carte
// ---------------------------------------------------------------------------
const W = 15;
const H = 15;
const ORIGIN = { x: 7, y: 7 };

const terrains = [
  {
    id: 'plaine',
    name: 'Plaine',
    emoji: '🌾',
    description: 'Des herbes hautes à perte de vue, idéales pour bâtir ou cultiver.',
    weight: 28,
    buildable: true,
    exploreSec: 120,
    exploreCosts: [energy(4)],
    exploreActions: [xp(3)],
    investigate: { durationSec: 240, cooldownSec: 1800, costs: [energy(5)], actions: [xp(2)], loot: [loot('ble', 45, 1, 3), loot('herbes', 35, 1, 2), loot('pierre', 15, 1)] },
    encounters: [
      { id: 'voyageur', name: 'Un voyageur', emoji: '🧳', on: 'investigate', chance: 8, text: 'Un voyageur égaré te paie pour le remettre sur la route.', actions: [stat('ecus', 10)] },
      { id: 'piece-plaine', name: 'Une pièce dans l’herbe', emoji: '🪙', on: 'investigate', chance: 6, once: true, text: 'Quelque chose brille entre deux touffes d’herbe.', actions: [give('piece')] },
    ],
  },
  {
    id: 'foret',
    name: 'Forêt',
    emoji: '🌲',
    description: 'De grands arbres serrés, du bois en abondance et des sentiers à peine marqués.',
    weight: 26,
    buildable: true,
    exploreSec: 180,
    exploreCosts: [energy(5)],
    exploreActions: [xp(3)],
    investigate: { durationSec: 300, cooldownSec: 1800, costs: [energy(6)], actions: [xp(2)], loot: [loot('buche', 85, 2, 4), loot('champignon', 35, 1, 3), loot('baies', 30, 1, 3), loot('plume', 12, 1)] },
    encounters: [
      { id: 'loup', name: 'Un loup', emoji: '🐺', on: 'explore', chance: 10, text: 'Un loup te prend en chasse : tu t’en sors, épuisé·e.', actions: [energy(10)] },
      { id: 'coffre-foret', name: 'Un coffre sous les racines', emoji: '🧰', on: 'investigate', chance: 6, once: true, text: 'Entre les racines d’un vieux chêne, un coffre moussu.', actions: [give('piece', 2), stat('ecus', 15)] },
    ],
  },
  {
    id: 'colline',
    name: 'Colline',
    emoji: '⛰️',
    description: 'Des pentes rocheuses, des affleurements de fer et un vent qui porte loin.',
    weight: 14,
    buildable: true,
    exploreSec: 240,
    exploreCosts: [energy(6)],
    exploreActions: [xp(4)],
    investigate: { durationSec: 360, cooldownSec: 2400, costs: [energy(8)], actions: [xp(3)], loot: [loot('pierre', 80, 2, 4), loot('minerai', 40, 1, 2), loot('gemme', 3, 1)] },
    encounters: [{ id: 'eboulis', name: 'Un éboulis', emoji: '🪨', on: 'explore', chance: 8, text: 'Des pierres dévalent la pente : tu t’abrites de justesse.', actions: [energy(8)] }],
  },
  {
    id: 'berge',
    name: 'Berge',
    emoji: '🎣',
    description: 'Une rive calme où les poissons viennent mordre.',
    weight: 6,
    buildable: true,
    exploreSec: 150,
    exploreCosts: [energy(4)],
    exploreActions: [xp(3)],
    investigate: { durationSec: 240, cooldownSec: 1500, costs: [energy(5)], actions: [xp(2)], loot: [loot('poisson', 65, 1, 3), loot('herbes', 20, 1)] },
  },
  {
    id: 'marais',
    name: 'Marais',
    emoji: '🐸',
    description: 'Une eau stagnante, des herbes rares… et des lueurs étranges à la nuit tombée.',
    weight: 7,
    exploreSec: 240,
    exploreCosts: [energy(7)],
    exploreActions: [xp(4)],
    investigate: { durationSec: 300, cooldownSec: 2400, costs: [energy(7)], actions: [xp(3)], loot: [loot('herbes', 70, 2, 3), loot('champignon', 40, 1, 2)] },
    encounters: [{ id: 'feu-follet', name: 'Un feu follet', emoji: '👻', on: 'explore', chance: 15, text: 'Une lueur t’égare dans la vase pendant de longues minutes.', actions: [energy(6)] }],
  },
  {
    id: 'ruines',
    name: 'Ruines',
    emoji: '🏚️',
    description: 'Les restes d’un ancien bourg. Quelqu’un vivait ici, bien avant le Royaume.',
    weight: 3,
    exploreSec: 300,
    exploreCosts: [energy(6)],
    exploreActions: [xp(6)],
    investigate: { durationSec: 600, cooldownSec: 7200, costs: [energy(10)], actions: [xp(5)], loot: [loot('piece', 50, 1, 3), loot('carte_tresor', 10, 1), loot('gemme', 8, 1)] },
    encounters: [{ id: 'tresor-oublie', name: 'Un trésor oublié', emoji: '💰', on: 'investigate', chance: 20, once: true, text: 'Sous une dalle descellée, une bourse oubliée depuis des siècles.', actions: [stat('ecus', 50)] }],
  },
  { id: 'gue', name: 'Gué', emoji: '🪨', description: 'Des pierres plates permettent de traverser la rivière à pied.', weight: 0, exploreSec: 150, exploreCosts: [energy(5)], exploreActions: [xp(5)] },
  { id: 'riviere', name: 'Rivière', emoji: '🌊', description: 'Un courant trop fort pour être traversé à la nage.', weight: 0, blocked: true },
  { id: 'montagne', name: 'Montagne', emoji: '🏔️', description: 'Des parois à pic. Impossible de passer… sauf peut-être par un col.', weight: 8, blocked: true },
  { id: 'lac', name: 'Lac', emoji: '🏞️', description: 'Un grand lac aux eaux sombres.', weight: 4, blocked: true },
];

const tiles = [
  { ...ORIGIN, terrain: 'plaine', name: 'Place du village', description: 'Le cœur du Royaume : tout part d’ici.', building: 'place' },
  // Les abords de la Place sont praticables.
  { x: 7, y: 6, terrain: 'plaine' },
  { x: 6, y: 7, terrain: 'plaine' },
  { x: 8, y: 7, terrain: 'foret' },
  { x: 7, y: 8, terrain: 'plaine' },
  // La rivière, du nord au sud, à l'est ; un gué au sud-est.
  ...Array.from({ length: H }, (_, y) => ({ x: 11, y, terrain: y === 10 ? 'gue' : 'riviere', ...(y === 10 ? { name: 'Le Gué aux Saules' } : {}) })),
  { x: 10, y: 10, terrain: 'berge', name: 'La berge du gué' },
  { x: 12, y: 10, terrain: 'berge' },
  // La chaîne des Crocs, au nord ; un col caché la traverse.
  ...Array.from({ length: 7 }, (_, i) => ({ x: 3 + i, y: 2, terrain: 'montagne' })),
  { x: 6, y: 3, terrain: 'colline', name: 'Le pied des Crocs' },
  { x: 6, y: 1, terrain: 'plaine', name: 'Le plateau des Brumes' },
  // Des ruines à découvrir.
  { x: 2, y: 12, terrain: 'ruines', name: 'La tour de guet effondrée' },
  { x: 13, y: 3, terrain: 'ruines', name: 'Le temple englouti' },
];

const passages = [
  { id: 'col', name: 'Le col des Brumes', emoji: '🌫️', from: { x: 6, y: 3 }, to: { x: 6, y: 1 }, hidden: true, chance: 30, text: '🌫️ **Passage découvert : le col des Brumes !** Un sentier de chèvres serpente entre deux pics. On peut l’emprunter depuis le pied des Crocs.' },
  {
    id: 'pont',
    name: 'Le vieux pont effondré',
    emoji: '🌉',
    from: { x: 10, y: 4 },
    to: { x: 12, y: 4 },
    hidden: true,
    chance: 40,
    when: { type: 'item', item: 'corde', op: 'gte', value: 1 },
    text: '🌉 **Passage découvert : le vieux pont effondré !** Avec ta corde, tu peux franchir la rivière sur ce qu’il en reste.',
  },
];

// ---------------------------------------------------------------------------
// Bâtiments
// ---------------------------------------------------------------------------
const ACCENT = 0x0a6b45;

/** Écrans communs : inventaire et échange. */
function commonScreens(accent) {
  return [
    {
      id: 'inventaire',
      name: 'Mon inventaire',
      blocks: [
        widget({ kind: 'player.sheet', stats: ['ecus', 'energie', 'xp'], jobs: true, accent }),
        notice(),
        widget({ kind: 'player.consumables', title: '🎒 Mon inventaire', all: true, accent }),
        buttons([go('↩️ Retour', 'accueil'), go('🤝 Échanger', 'echange', { style: 'success' }), go('🔄 Actualiser', 'inventaire')]),
      ],
    },
    { id: 'echange', name: 'Échange', blocks: [notice(), widget({ kind: 'trade', trade: 'echange' }), buttons([go('↩️ Mon inventaire', 'inventaire'), go('🔄 Actualiser', 'echange')])] },
  ];
}
const tradeModule = () => ({ type: 'trade', id: 'echange', name: 'Échange', emoji: '🤝', currency: 'ecus', expireSec: 60, screen: 'echange' });

/** Bâtiment à construire : un accueil, ses travaux, l'inventaire. */
function workshop(id, name, emoji, intro, acts, extra = {}) {
  return {
    id,
    name,
    emoji,
    accentColor: ACCENT,
    entrance: { text: intro, button: `Entrer : ${name}`, buttonEmoji: emoji },
    modules: [{ type: 'activity', id: 'travaux', name: `${emoji} Travaux`, activities: acts }, tradeModule(), ...(extra.modules ?? [])],
    screens: [
      {
        id: 'accueil',
        name: 'Accueil',
        blocks: [
          box([text(`## ${emoji} ${name}\n*${intro}*\n💰 **Bourse :** {player.stat.ecus} écus · ⚡ **Endurance :** {player.stat.energie}`)], ACCENT),
          notice(),
          widget({ kind: 'activity.board', activity: 'travaux', accent: ACCENT }),
          ...(extra.blocks ?? []),
          buttons([go('🎒 Mon inventaire', 'inventaire'), go('🔄 Actualiser', 'accueil')]),
        ],
      },
      ...commonScreens(ACCENT),
      ...(extra.screens ?? []),
    ],
    homeScreen: 'accueil',
  };
}

// Camp de bûcherons (demandé par Louis) : seulement couper du bois, en forêt. Peu cher : c'est souvent le premier chantier.
const camp = workshop('camp', 'Camp de bûcherons', '🪓', 'Quelques tentes, un billot et des haches plantées dans les souches : ici, on coupe du bois.', [
  activity('couper', 'Couper du bois', '🪓', {
    duration: 120,
    costs: [energy(5)],
    job: 'bucheron',
    results: [
      { weight: 70, label: '3 bûches', actions: [give('buche', 3)] },
      { weight: 30, label: '5 bûches', actions: [give('buche', 5)] },
    ],
  }),
]);
const scierie = workshop('scierie', 'Scierie', '🪚', 'Le ronflement de la scie : ici, les bûches deviennent des planches.', [
  activity('scier', 'Scier des planches', '🪚', { duration: 120, costs: [energy(6), take('buche', 2)], job: 'artisan', actions: [give('planche', 2)], label: '2 planches', description: '2 bûches → 2 planches' }),
]);
const mine = workshop('mine', 'Mine', '⛏️', 'Une galerie creusée à flanc de colline. Ça sent la poussière et le fer.', [
  activity('miner', 'Miner la galerie', '⛏️', {
    duration: 180,
    costs: [energy(8)],
    job: 'mineur',
    results: [
      { weight: 55, label: '3 pierres', actions: [give('pierre', 3)] },
      { weight: 40, label: '2 minerais de fer', actions: [give('minerai', 2)] },
      { weight: 5, label: 'Une gemme brute !', actions: [give('gemme', 1)] },
    ],
  }),
]);
const ferme = workshop('ferme', 'Ferme', '🌾', 'Des champs bien droits et une grange qui sent le foin.', [
  activity('cultiver', 'Cultiver le blé', '🌾', { duration: 240, costs: [energy(6)], job: 'fermier', actions: [give('ble', 4)], label: '4 gerbes de blé' }),
  activity('tresser', 'Tresser une corde', '🪢', { duration: 90, costs: [energy(3), take('herbes', 3)], job: 'artisan', actions: [give('corde', 1)], label: 'une corde', description: '3 herbes sauvages → 1 corde' }),
]);
const moulin = workshop('moulin', 'Moulin', '🌀', 'Les ailes tournent au vent : farine et pain chaud.', [
  activity('moudre', 'Moudre le blé', '🌀', { duration: 90, costs: [energy(3), take('ble', 2)], job: 'fermier', actions: [give('farine', 1)], label: '1 sac de farine', description: '2 gerbes → 1 sac de farine' }),
  activity('cuire', 'Cuire du pain', '🍞', { duration: 150, costs: [energy(3), take('farine', 1), take('buche', 1)], job: 'cuisinier', actions: [give('pain', 3)], label: '3 pains', description: '1 farine + 1 bûche → 3 pains' }),
]);
const forge = workshop('forge', 'Forge', '🔨', 'L’enclume chante : le fer devient lingot, puis outil.', [
  activity('fondre', 'Fondre du fer', '🔥', { duration: 150, costs: [energy(6), take('minerai', 2), take('buche', 1)], job: 'artisan', jobXp: 8, actions: [give('lingot', 1)], label: '1 lingot de fer', description: '2 minerais + 1 bûche → 1 lingot' }),
]);
const port = workshop('port', 'Port de pêche', '⚓', 'Un ponton de planches et des filets qui sèchent au soleil.', [
  activity('pecher', 'Pêcher depuis le ponton', '🎣', {
    duration: 150,
    costs: [energy(5)],
    job: 'pecheur',
    results: [
      { weight: 60, label: '2 poissons', actions: [give('poisson', 2)] },
      { weight: 35, label: '4 poissons', actions: [give('poisson', 4)] },
      { weight: 5, label: 'Une pièce ancienne au bout de l’hameçon !', actions: [give('piece', 1)] },
    ],
  }),
]);
const chapelle = workshop('chapelle', 'Chapelle', '⛪', 'Une petite chapelle de pierre, fraîche et silencieuse.', [
  activity('prier', 'Prier', '🙏', { duration: 0, cooldown: 900, costs: [], actions: [stat('energie', 15), xp(2)], label: 'Un moment de paix', description: 'Rend de l’endurance.' }),
]);
// La taverne : cuisine, et une carte servie sur place (stock rempli par ce que les joueurs lui vendent).
const taverne = workshop(
  'taverne',
  'Taverne',
  '🍺',
  'Une salle chaude, des tables de bois et l’odeur de la soupe.',
  [activity('soupe', 'Préparer une soupe', '🥣', { duration: 120, costs: [energy(3), take('champignon', 2), take('herbes', 1)], job: 'cuisinier', actions: [give('soupe', 2)], label: '2 soupes', description: '2 champignons + 1 herbes → 2 soupes' })],
  {
    modules: [
      { type: 'inventory', id: 'cave', name: 'Cuisine de la taverne', emoji: '🍲', initial: { soupe: 6, pain: 6 }, targets: { soupe: 20, pain: 20, poisson: 20 } },
      {
        type: 'shop',
        id: 'carte',
        name: 'La carte',
        emoji: '🍽️',
        inventory: 'cave',
        currency: 'ecus',
        offers: [
          { id: 'soupe', name: 'Bol de soupe', emoji: '🥣', category: 'Repas', stockItem: 'soupe', price: 8, effects: [stat('energie', 35)], takeaway: { item: 'soupe', surcharge: 2 } },
          { id: 'pain', name: 'Pain chaud', emoji: '🍞', category: 'Repas', stockItem: 'pain', price: 6, effects: [stat('energie', 25)], takeaway: { item: 'pain', surcharge: 1 } },
          { id: 'poisson', name: 'Poisson grillé', emoji: '🐟', category: 'Repas', stockItem: 'poisson', price: 6, effects: [stat('energie', 15)] },
        ],
      },
      { type: 'buyback', id: 'achat', name: 'La taverne achète', inventory: 'cave', currency: 'ecus', prices: { soupe: 5, pain: 4, poisson: 3 }, emptyFactor: 1.5, tiers: [{ maxRatio: 0.25, factor: 1.3 }, { maxRatio: 0.5, factor: 1.15 }, { maxRatio: 0.8, factor: 1 }], aboveFactor: 0.8, quantities: [1, 5, 10] },
    ],
    blocks: [buttons([go('🍽️ La carte', 'carte', { style: 'success' }), go('💰 Vendre à la taverne', 'vendre')])],
    screens: [
      { id: 'carte', name: 'La carte', blocks: [notice(), widget({ kind: 'shop.catalog', shop: 'carte', checkoutScreen: 'carte-achat', accent: ACCENT, filters: false }), buttons([go('↩️ Retour', 'accueil')])] },
      { id: 'carte-achat', name: 'Commande', blocks: [widget({ kind: 'shop.checkout', backScreen: 'carte', prompt: '« Et avec ceci ? »', accent: ACCENT }), notice()] },
      { id: 'vendre', name: 'Vendre', blocks: [notice(), widget({ kind: 'buyback.sell', buyback: 'achat', accent: ACCENT }), buttons([go('↩️ Retour', 'accueil')])] },
    ],
  },
);

// La Place du village : le seul lieu au départ.
const place = {
  id: 'place',
  name: 'Place du village',
  emoji: '⛲',
  accentColor: ACCENT,
  entrance: { text: 'Le cœur du Royaume : d’ici partent toutes les expéditions.', button: 'Entrer sur la Place', buttonEmoji: '⛲' },
  modules: [
    { type: 'inventory', id: 'reserve', name: 'Réserve du village', emoji: '📦', initial: { pain: 30, corde: 4, buche: 20, pierre: 20 }, targets: { buche: 60, pierre: 60, minerai: 30, ble: 40, herbes: 30, champignon: 30, baies: 30, poisson: 30, plume: 20, planche: 40, lingot: 20, piece: 10, gemme: 5, pain: 40, corde: 10 } },
    {
      type: 'shop',
      id: 'colporteur',
      name: 'Le colporteur',
      emoji: '🛒',
      inventory: 'reserve',
      currency: 'ecus',
      offers: [
        { id: 'pain', name: 'Pain', emoji: '🍞', category: 'Vivres', stockItem: 'pain', price: 6, effects: [], takeaway: { item: 'pain', surcharge: 0 } },
        { id: 'corde', name: 'Corde', emoji: '🪢', category: 'Outils', stockItem: 'corde', price: 20, effects: [], takeaway: { item: 'corde', surcharge: 0 } },
        { id: 'buche', name: 'Bûche', emoji: '🪵', category: 'Matériaux', stockItem: 'buche', price: 4, effects: [], takeaway: { item: 'buche', surcharge: 0 } },
        { id: 'pierre', name: 'Pierre', emoji: '🪨', category: 'Matériaux', stockItem: 'pierre', price: 4, effects: [], takeaway: { item: 'pierre', surcharge: 0 } },
        { id: 'planche', name: 'Planche', emoji: '🟫', category: 'Matériaux', stockItem: 'planche', price: 8, effects: [], takeaway: { item: 'planche', surcharge: 0 } },
      ],
    },
    {
      type: 'buyback',
      id: 'comptoir',
      name: 'Le comptoir du village',
      inventory: 'reserve',
      currency: 'ecus',
      prices: { buche: 2, pierre: 2, minerai: 4, ble: 2, herbes: 2, champignon: 3, baies: 2, poisson: 3, plume: 3, planche: 5, lingot: 15, piece: 20, gemme: 60, carte_tresor: 25 },
      emptyFactor: 1.5,
      tiers: [{ maxRatio: 0.25, factor: 1.3 }, { maxRatio: 0.5, factor: 1.15 }, { maxRatio: 0.8, factor: 1 }],
      aboveFactor: 0.8,
      quantities: [1, 5, 10],
    },
    tradeModule(),
  ],
  screens: [
    {
      id: 'accueil',
      name: 'Accueil',
      blocks: [
        box(
          [
            text(
              '## ⛲ Place du village\n*Une fontaine, quelques maisons, et tout autour l’inconnu. Le Royaume ne demande qu’à grandir : explorez, décrivez ce que vous trouvez dans le Livre du village, et bâtissez ensemble.*\n💰 **Bourse :** {player.stat.ecus} écus · ⚡ **Endurance :** {player.stat.energie}',
            ),
          ],
          ACCENT,
        ),
        notice(),
        buttons([go('🧭 Explorer', 'explorer', { style: 'success' }), go('📜 Mes quêtes', 'quetes'), go('📦 Stock', 'stock'), go('🎒 Mon inventaire', 'inventaire'), go('📖 Livre du village', 'livre')]),
        buttons([go('🛒 Le colporteur', 'colporteur'), go('💰 Vendre au comptoir', 'vendre')]),
      ],
    },
    { id: 'explorer', name: 'Explorer', blocks: [notice(), widget({ kind: 'map', accent: ACCENT }), buttons([go('↩️ Place', 'accueil'), go('📖 Livre du village', 'livre'), go('🎒 Mon inventaire', 'inventaire'), go('🔄 Actualiser', 'explorer')])] },
    { id: 'quetes', name: 'Mes quêtes', blocks: [notice(), widget({ kind: 'quest.board', title: '📜 Mes quêtes', accent: ACCENT }), buttons([go('↩️ Place', 'accueil'), go('🔄 Actualiser', 'quetes')])] },
    { id: 'stock', name: 'Stock', blocks: [notice(), widget({ kind: 'inventory.stock', views: [{ label: 'Réserve du village', emoji: '📦', inventory: 'reserve', buyback: 'comptoir' }] }), buttons([go('↩️ Place', 'accueil'), go('🔄 Actualiser', 'stock')])] },
    { id: 'livre', name: 'Livre du village', blocks: [notice(), widget({ kind: 'map.book', accent: ACCENT }), buttons([go('↩️ Place', 'accueil'), go('🧭 Explorer', 'explorer')])] },
    { id: 'colporteur', name: 'Le colporteur', blocks: [notice(), widget({ kind: 'shop.catalog', shop: 'colporteur', checkoutScreen: 'colporteur-achat', accent: ACCENT, filters: false }), buttons([go('↩️ Place', 'accueil'), go('🎒 Mon inventaire', 'inventaire')])] },
    { id: 'colporteur-achat', name: 'Achat', blocks: [widget({ kind: 'shop.checkout', backScreen: 'colporteur', prompt: '« Bonne route, voyageur ! »', accent: ACCENT }), notice()] },
    { id: 'vendre', name: 'Vendre', blocks: [notice(), widget({ kind: 'buyback.sell', buyback: 'comptoir', accent: ACCENT }), buttons([go('↩️ Place', 'accueil'), go('🎒 Mon inventaire', 'inventaire')])] },
    ...commonScreens(ACCENT),
  ],
  homeScreen: 'accueil',
};

const plans = [
  { building: 'camp', terrains: ['foret'], costs: { buche: 10, pierre: 5 }, onBuilt: [xp(15)] },
  { building: 'scierie', terrains: ['foret'], costs: { buche: 40, pierre: 10 }, onBuilt: [xp(20)] },
  { building: 'mine', terrains: ['colline'], costs: { buche: 30, pierre: 20 }, onBuilt: [xp(20)] },
  { building: 'ferme', terrains: ['plaine'], costs: { buche: 30, pierre: 15, ble: 10 }, onBuilt: [xp(20)] },
  { building: 'moulin', terrains: ['plaine'], costs: { planche: 20, pierre: 30, ble: 10 }, onBuilt: [xp(25)] },
  { building: 'forge', terrains: ['colline', 'plaine'], costs: { pierre: 40, buche: 20, minerai: 10 }, onBuilt: [xp(25)] },
  { building: 'port', terrains: ['berge'], costs: { planche: 20, buche: 20, corde: 2 }, onBuilt: [xp(25)] },
  { building: 'taverne', terrains: ['plaine', 'foret'], costs: { planche: 30, pierre: 20, buche: 20 }, onBuilt: [xp(30)] },
  { building: 'chapelle', terrains: ['plaine', 'colline'], costs: { pierre: 50, planche: 20, gemme: 1 }, onBuilt: [xp(40)] },
];

// ---------------------------------------------------------------------------
// Quêtes
// ---------------------------------------------------------------------------
const count = (id, label, tags, target) => ({ id, kind: 'count', label, tags: Array.isArray(tags) ? tags : [tags], target });
const q = (id, name, giver, difficulty, steps, o = {}) => ({ id, name, giver, difficulty, steps, rewards: o.rewards ?? [], ...(o.description ? { description: o.description } : {}), ...(o.featured ? { featured: true } : {}), ...(difficulty === 3 ? { unique: true } : {}) });

const quests = {
  xpStat: 'xp',
  offers: 4,
  rerollMinutes: 30,
  levels: [
    { name: 'Vagabond', emoji: '🥾', minXp: 0, weights: [70, 30, 0] },
    { name: 'Éclaireur', emoji: '🧭', minXp: 150, weights: [30, 50, 20] },
    { name: 'Pionnier', emoji: '🏕️', minXp: 400, weights: [10, 40, 50] },
    { name: 'Bâtisseur', emoji: '🏰', minXp: 900, weights: [0, 40, 60] },
  ],
  rewards: { 1: [stat('ecus', 15), xp(10)], 2: [stat('ecus', 30), xp(25)], 3: [stat('ecus', 60), xp(50)] },
  quests: [
    q('q01', 'Premiers pas hors du village', 'Le Roi', 1, [count('explorer', 'Explorer 3 lieux', 'map:explore', 3)], { featured: true, description: 'Place du village → 🧭 Explorer : choisis une direction à la boussole.' }),
    q('q02', 'Une page dans le Livre', 'Le Roi', 1, [count('livre', 'Décrire un lieu dans le Livre du village', 'map:book', 1)], { featured: true, description: 'Explore un lieu, puis « Décrire ce lieu » : nom et indications pour y aller.' }),
    q('q03', 'Fouiller les environs', 'Le Roi', 1, [count('fouiller', 'Fouiller 3 fois', 'map:investigate', 3)]),
    q('q04', 'Du bois pour l’hiver', 'Le Roi', 1, [count('foret', 'Fouiller 2 fois une forêt', 'map:investigate:foret', 2)]),
    q('q05', 'Les pieds dans l’eau', 'Le Roi', 1, [count('berge', 'Fouiller une berge', 'map:investigate:berge', 1)]),
    q('q06', 'Un coup de main', 'Le Roi', 1, [count('echange', 'Conclure un échange avec un autre habitant', 'trade', 1)]),
    q('q07', 'Cartographe', 'Le Roi', 2, [count('explorer', 'Explorer 10 lieux', 'map:explore', 10)]),
    q('q08', 'La première pierre', 'Le Roi', 2, [count('chantier', 'Ouvrir un chantier sur la carte', 'map:site', 1)]),
    q('q09', 'Porteur de pierres', 'Le Roi', 2, [count('livrer', 'Livrer 20 matériaux sur un chantier', 'map:deliver', 20)]),
    q('q10', 'Les brumes du marais', 'Le Roi', 2, [count('marais', 'Explorer un marais', 'map:explore:marais', 1)]),
    q('q11', 'Le chroniqueur', 'Le Roi', 2, [count('livre', 'Écrire 3 pages dans le Livre du village', 'map:book', 3)]),
    q('q12', 'Chercheur de trésors', 'Le Roi', 3, [count('ruines', 'Fouiller des ruines', 'map:investigate:ruines', 1)], { rewards: [give('gemme')] }),
    q('q13', 'Le passage secret', 'Le Roi', 3, [count('passage', 'Découvrir un passage caché', ['map:passage:col', 'map:passage:pont'], 1)]),
    q('q14', 'Bâtisseur du Royaume', 'Le Roi', 3, [count('construire', 'Poser la dernière pierre d’un bâtiment', plans.map((p) => `map:build:${p.building}`), 1)]),
  ],
};

// ---------------------------------------------------------------------------
// Monde
// ---------------------------------------------------------------------------
const world = {
  format: 'kingdom-world@1',
  id: 'royaume-exploration',
  name: 'Le Royaume — exploration',
  description: 'Monde ouvert en continu : une seule Place du village, une carte de 15×15 cases à explorer à la boussole (brouillard propre à chacun), un Livre du village écrit par les joueurs, et des bâtiments à construire ensemble.',
  settings: { maxActiveJobs: 3, maxActivities: 1, timezone: 'Europe/Paris' },
  stats,
  items,
  modifiers: [],
  jobs,
  variables: [],
  newPlayer: { items: { pain: 2 } },
  quests,
  onboarding: {
    enabled: true,
    channelName: '📜・serment',
    title: '📜 Le serment du Royaume',
    text: 'Voyageur, avant d’entrer dans le Royaume, jure :\n\n• de respecter les habitants, leurs biens et leurs écrits ;\n• de ne pas tricher ni profiter des failles du monde ;\n• d’écrire dans le Livre du village des indications honnêtes ;\n• de prêter la main aux chantiers du Royaume.\n\nEn cliquant ci-dessous, tu deviens habitant.',
    button: 'Je le jure',
    buttonEmoji: '✋',
    roleName: '🛡️ Habitant du Royaume',
    confirmation: '✋ **Serment prêté !** Rejoins le salon vocal de la **Place du village**, puis 🧭 **Explorer** : le Royaume ne demande qu’à grandir.',
    actions: [stat('ecus', 50), give('pain', 3)],
  },
  map: { width: W, height: H, seed: 2026, origin: ORIGIN, travelSecPerTile: 30, viewRadius: 4, book: { maxEntries: 500 }, terrains, tiles, passages, plans },
  buildings: [place, camp, scierie, mine, ferme, moulin, forge, port, taverne, chapelle],
};

if (RAPIDE) {
  // Trajet : 5 s par case ; exploration : 15 s, donc 20 s pour une case voisine. Fouille, délai et travaux : 20 s.
  world.map.travelSecPerTile = 5;
  for (const t of world.map.terrains) {
    if (t.exploreSec !== undefined) t.exploreSec = 15;
    if (t.investigate) Object.assign(t.investigate, { durationSec: 20, cooldownSec: 20 });
  }
  for (const b of world.buildings)
    for (const m of b.modules)
      if (m.type === 'activity')
        for (const a of m.activities) {
          if (a.durationSec > 0) a.durationSec = 20;
          if (a.cooldownSec > 0) a.cooldownSec = 20;
        }
  world.description += ' (Mode test rapide : environ 20 secondes pour chaque action.)';
}

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(world, null, 2) + '\n');
console.log(`Monde écrit : ${out} (${world.buildings.length} bâtiments, carte ${W}×${H}, ${terrains.length} terrains, ${quests.quests.length} quêtes)`);
