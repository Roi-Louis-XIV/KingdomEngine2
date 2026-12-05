// Génère content/royaume-exploration/world.json : « Le Royaume — exploration ».
// Monde ouvert en continu : une seule Place du village au départ, une carte de 15×15 cases à explorer
// (brouillard propre à chaque joueur, on avance à la boussole), un Livre du village écrit par les joueurs,
// et des bâtiments à construire ensemble sur la carte (leurs salons Discord naissent à la construction).
// Lancer : node scripts/content/royaume.mjs
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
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
// Interfaces comme celles des lieux de la bêta (Louis, 4 décembre) : un en-tête (titre, ambiance, informations
// utiles), puis un menu en sections (titre, description, bouton), puis une rangée de boutons.
const header = (title, intro, info, accent) => box([text(`## ${title}\n*${intro}*`), text(info.join('\n'))], accent);
const section = (label, desc, button, screen, o = {}) => ({ type: 'section', text: `**${label}**\n${desc}`, button: { label: button, rule: { onSuccess: { goto: screen } }, ...o } });
const menu = (title, items, accent) => box([text(`### ${title}`), ...items.flatMap((x, i) => (i ? [{ type: 'separator' }, x] : [x]))], accent);
const INFO = {
  niveau: '🏰 **Niveau {building.level}** · {building.levelName}',
  bourse: '💰 **Votre bourse :** {player.stat.ecus} écus',
  endurance: '⚡ **Endurance :** {player.stat.energie}/100',
  sac: '🎒 **Sac :** {player.bag}',
  metier: '👷 **Métier :** {player.job}',
  region: '🗺️ **Région :** {player.zone}',
  meteo: '🌦️ **Météo :** {var.meteo.label}',
};
/** Couleur de chaque lieu (comme dans la bêta, chacun la sienne). */
const COLORS = { camp: 0x7a5230, scierie: 0x9a6a2f, moulin: 0xc9a227, port: 0x2f6fa8, place: 0x0a6b45, 'camp-oree': 0x2f7a3a, refuge: 0x6b6b7a, cabane: 0x4a6b3a, ponton: 0x2f5fa8 };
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
    ...(o.when ? { when: o.when } : {}),
  };
}
/** Réservé à un niveau du bâtiment (amélioration). */
const atLevel = (building, value) => ({ type: 'buildingLevel', building, op: 'gte', value });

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
  // Objets de prestige (Louis, 4 décembre) : très chers, ils retirent de l'argent quand les bourses débordent.
  { id: 'blason', name: 'Blason familial', emoji: '🛡️', category: 'Prestige', description: 'Tes armoiries, peintes par l’héraldiste du Roi.', baseValue: 2000 },
  { id: 'banniere', name: 'Bannière brodée', emoji: '🚩', category: 'Prestige', description: 'Une bannière à tes couleurs, brodée de fil d’or.', baseValue: 5000 },
  { id: 'statue', name: 'Statue à ton effigie', emoji: '🗿', category: 'Prestige', description: 'Pour que le Royaume se souvienne de toi.', baseValue: 20000 },
  { id: 'buche', name: 'Bûche', emoji: '🪵', category: 'Ressources' },
  { id: 'planche', name: 'Planche', emoji: '🟫', category: 'Matériaux' },
  { id: 'pierre', name: 'Pierre', emoji: '🪨', category: 'Ressources' },
  { id: 'minerai', name: 'Minerai de fer', emoji: '⚫', category: 'Ressources' },
  { id: 'lingot', name: 'Lingot de fer', emoji: '🔩', category: 'Matériaux' },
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
  // Sac limité (Louis, 4 décembre) : de quoi l'agrandir.
  { id: 'sac', name: 'Sac de cuir', emoji: '🎒', category: 'Outils', description: 'Agrandit ton sac de 40 places.', baseValue: 40, bagBonus: 40 },
  { id: 'charrette', name: 'Charrette à bras', emoji: '🛒', category: 'Outils', description: 'Agrandit ton sac de 100 places.', baseValue: 150, bagBonus: 100, bulk: 0 },
];

// Recettes et plans à découvrir (Louis, 4 décembre : pendant la bêta, personne ne savait comment fabriquer certains
// objets). Chacun s'apprend en lisant un parchemin trouvé en fouillant (surtout dans les ruines). Les plans sont
// appris pour tout le Royaume ; les recettes, par chacun.
const knowledge = [
  { id: 'plan-moulin', name: 'Plan du moulin', emoji: '🌀', kind: 'plan', shared: true, description: 'Les ailes, la meule, le grenier : de quoi bâtir un moulin.' },
  { id: 'plan-forge', name: 'Plan de la forge', emoji: '🔨', kind: 'plan', shared: true, description: 'Le foyer, le soufflet, l’enclume : de quoi bâtir une forge.' },
  { id: 'plan-taverne', name: 'Plan de la taverne', emoji: '🍺', kind: 'plan', shared: true, description: 'Une grande salle, une cave, un comptoir.' },
  { id: 'plan-port', name: 'Plan du port de pêche', emoji: '⚓', kind: 'plan', shared: true, description: 'Un ponton sur pilotis et des séchoirs à filets.' },
  { id: 'plan-pont', name: 'Plan du pont', emoji: '🌉', kind: 'plan', shared: true, description: 'Des piles de pierre et un tablier de planches.' },
  { id: 'plan-eglise', name: 'Plan de l’église', emoji: '⛪', kind: 'plan', shared: true, description: 'Le grand œuvre : nef, clocher et vitraux.' },
  { id: 'rec-soupe', name: 'Soupe du marais', emoji: '🥣', kind: 'recette', description: 'Herbes, champignons et poisson : la soupe qui redonne des forces.' },
  { id: 'rec-corde', name: 'Corde tressée', emoji: '🪢', kind: 'recette', description: 'Tresser des herbes solides, renforcées d’une plume.' },
];
const parchemin = (k) => ({ id: `parchemin-${k.id}`, name: k.kind === 'plan' ? k.name : `Recette : ${k.name}`, emoji: '📜', category: 'Parchemins', description: `À lire pour apprendre : ${k.name}.`, baseValue: 15, bulk: 0, consumable: { effects: [{ type: 'knowledge.learn', knowledge: k.id }] } });
items.push(...knowledge.map(parchemin));
const knows = (id) => ({ type: 'knows', knowledge: id });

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
const ORIGIN = { x: 7, y: 8 };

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
    investigate: { durationSec: 240, cooldownSec: 1800, costs: [energy(5)], actions: [xp(2)], loot: [loot('gerbe', 50, 1, 3), loot('herbes', 35, 1, 2), loot('pierre', 55, 1, 3), loot('buche', 30, 1, 2)] },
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
    investigate: { durationSec: 300, cooldownSec: 1800, costs: [energy(6)], actions: [xp(2)], loot: [loot('buche', 95, 3, 5), loot('pierre', 40, 1, 2), loot('champignon', 35, 1, 3), loot('baies', 30, 1, 3), loot('plume', 12, 1)] },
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
    investigate: { durationSec: 360, cooldownSec: 2400, costs: [energy(8)], actions: [xp(3)], loot: [loot('pierre', 95, 3, 5), loot('minerai', 45, 1, 2), loot('gemme', 3, 1), loot('parchemin-plan-forge', 4, 1)] },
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
    investigate: { durationSec: 240, cooldownSec: 1500, costs: [energy(5)], actions: [xp(2)], loot: [loot('poisson', 65, 1, 3), loot('herbes', 20, 1), loot('parchemin-rec-corde', 5, 1), loot('parchemin-plan-port', 3, 1)] },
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
    investigate: { durationSec: 300, cooldownSec: 2400, costs: [energy(7)], actions: [xp(3)], loot: [loot('herbes', 70, 2, 3), loot('champignon', 40, 1, 2), loot('parchemin-rec-soupe', 6, 1)] },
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
    investigate: { durationSec: 600, cooldownSec: 7200, costs: [energy(10)], actions: [xp(5)], loot: [loot('piece', 50, 1, 3), loot('carte_tresor', 10, 1), loot('gemme', 8, 1), loot('parchemin-plan-moulin', 18, 1), loot('parchemin-plan-taverne', 15, 1), loot('parchemin-plan-forge', 15, 1), loot('parchemin-plan-port', 12, 1), loot('parchemin-plan-pont', 12, 1), loot('parchemin-plan-eglise', 8, 1), loot('parchemin-rec-soupe', 15, 1), loot('parchemin-rec-corde', 15, 1)] },
    encounters: [{ id: 'tresor-oublie', name: 'Un trésor oublié', emoji: '💰', on: 'investigate', chance: 20, once: true, text: 'Sous une dalle descellée, une bourse oubliée depuis des siècles.', actions: [stat('ecus', 50)] }],
  },
  { id: 'gue', name: 'Gué', emoji: '🪨', description: 'Des pierres plates permettent de traverser la rivière à pied.', weight: 0, exploreSec: 150, exploreCosts: [energy(5)], exploreActions: [xp(5)] },
  { id: 'riviere', name: 'Rivière', emoji: '🌊', description: 'Un courant trop fort pour être traversé à la nage.', weight: 0, blocked: true },
  { id: 'montagne', name: 'Montagne', emoji: '🏔️', description: 'Des parois à pic. Impossible de passer… sauf peut-être par un col.', weight: 8, blocked: true },
  { id: 'lac', name: 'Lac', emoji: '🏞️', description: 'Un grand lac aux eaux sombres.', weight: 4, blocked: true },
];

// Régions (Louis, 3 et 4 décembre) : on se déplace pas à pas (avancer, gauche, droite, reculer), sans temps de trajet.
// Chaque région a son salon : en passant sa lisière (« Entrer dans la forêt »), le joueur est emmené dans le salon
// vocal de la région et ne voit plus que les salons de celle-ci. Lisières ouvertes : Vallée ↔ Forêt, Forêt ↔ Côte.
// Les autres régions ne s'atteignent que par un passage : le pont (visible), le gué (une corde), le col (caché),
// l'éboulis (caché, une pioche).
//   Forêt (A1:D12 + E7:E11) │ Monts du Nord (F1:O5)
//                           ├──── montagnes (ligne 6) ────
//                           │ Vallée (F7:J11) ┊ rivière ┊ Marais (L7:O15)
//   ── lisière ──  rivière (F12:J12)          ┊ (col. K)┊
//   Côte du Sud (A13:J15)                     ┊
const zones = [
  { id: 'vallee', name: 'La Vallée', emoji: '🌾', description: 'Le berceau du Royaume : des champs, quelques bosquets, et le village.', areas: [{ x: 5, y: 6, w: 5, h: 5 }], terrains: { plaine: 55, foret: 20, berge: 10, colline: 10 }, home: ORIGIN, building: 'place', enterLabel: 'Rejoindre la vallée' },
  { id: 'foret', name: 'La Forêt profonde', emoji: '🌲', description: 'Des arbres à perte de vue : du bois, du gibier, et des ruines oubliées.', areas: [{ x: 0, y: 0, w: 4, h: 12 }, { x: 4, y: 6, w: 1, h: 5 }], terrains: { foret: 70, marais: 8, plaine: 8, ruines: 4, lac: 6 }, home: { x: 3, y: 8 }, building: 'camp-oree', enterLabel: 'Entrer dans la forêt', exitLabel: 'Sortir de la forêt' },
  { id: 'monts', name: 'Les Monts du Nord', emoji: '⛰️', description: 'Des pentes rocheuses : pierre, minerai… et des sommets infranchissables.', areas: [{ x: 5, y: 0, w: 10, h: 5 }], terrains: { colline: 55, montagne: 14, plaine: 10, foret: 10, ruines: 4 }, home: { x: 7, y: 4 }, building: 'refuge', enterLabel: 'Monter vers les Monts', exitLabel: 'Redescendre des Monts' },
  { id: 'marais', name: 'Le Marais', emoji: '🐸', description: 'Une eau stagnante, des herbes rares et des trésors engloutis.', areas: [{ x: 11, y: 6, w: 4, h: 9 }], terrains: { marais: 50, berge: 15, lac: 10, foret: 10, ruines: 5 }, home: { x: 11, y: 9 }, building: 'cabane', enterLabel: 'Entrer dans le marais', exitLabel: 'Sortir du marais' },
  { id: 'cote', name: 'La Côte du Sud', emoji: '🎣', description: 'Des berges et des prés salés : la pêche et le commerce par l’eau.', areas: [{ x: 0, y: 12, w: 10, h: 3 }], terrains: { berge: 45, plaine: 30, marais: 5, ruines: 3 }, home: { x: 7, y: 12 }, building: 'ponton', enterLabel: 'Descendre vers la côte' },
];

const tiles = [
  { ...ORIGIN, terrain: 'plaine', name: 'Place du village', description: 'Le cœur du Royaume : tout part d’ici.', building: 'place' },
  // Points d'arrivée des zones.
  { x: 3, y: 8, terrain: 'foret', name: 'Camp de l’orée', description: 'Quelques tentes au bord de la Forêt profonde.', building: 'camp-oree' },
  { x: 7, y: 4, terrain: 'colline', name: 'Refuge du col', description: 'Une cabane de pierre adossée à la montagne.', building: 'refuge' },
  { x: 11, y: 9, terrain: 'berge', name: 'Cabane du passeur', description: 'Une cabane sur pilotis, au bord du marais.', building: 'cabane' },
  { x: 7, y: 12, terrain: 'berge', name: 'Le Ponton', description: 'Un ponton de bois où accostent les barques.', building: 'ponton' },
  // Lisière de la forêt, départs des passages.
  { x: 5, y: 8, terrain: 'foret', name: 'L’orée des chênes' },
  { x: 7, y: 6, terrain: 'colline', name: 'Le pied des Crocs' },
  { x: 9, y: 9, terrain: 'berge', name: 'Le Gué aux Saules' },
  { x: 7, y: 10, terrain: 'plaine', name: 'La tête du pont' },
  { x: 1, y: 10, terrain: 'foret', name: 'Le vieux chêne creux' },
  { x: 1, y: 12, terrain: 'berge', name: 'La crique des contrebandiers' },
  { x: 13, y: 4, terrain: 'colline', name: 'Le bord de l’éboulis' },
  { x: 13, y: 6, terrain: 'marais', name: 'Le pied de l’éboulis' },
  // Ruines à découvrir.
  { x: 1, y: 2, terrain: 'ruines', name: 'La tour de guet effondrée' },
  { x: 13, y: 1, terrain: 'ruines', name: 'Le temple des cimes' },
  { x: 13, y: 13, terrain: 'ruines', name: 'Le temple englouti' },
  // La rivière sépare la Côte de la Vallée (sous la forêt, on passe à pied : la lisière).
  ...Array.from({ length: 5 }, (_, i) => ({ x: 5 + i, y: 11, terrain: 'riviere' })),
  { x: 4, y: 11, terrain: 'riviere' },
  ...Array.from({ length: 9 }, (_, i) => ({ x: 10, y: 6 + i, terrain: 'riviere' })),
];

const PASSAGE_SEC = 60;
const passages = [
  { id: 'col', name: 'Le col des Brumes', emoji: '🌫️', from: { x: 7, y: 6 }, to: { x: 7, y: 4 }, twoWay: true, hidden: true, chance: 35, travelSec: PASSAGE_SEC * 2, text: '🌫️ **Passage découvert : le col des Brumes !** Un sentier de chèvres grimpe entre deux pics, vers les Monts du Nord.' },
  { id: 'gue', name: 'Le gué aux Saules', emoji: '🪨', from: { x: 9, y: 9 }, to: { x: 11, y: 9 }, twoWay: true, travelSec: PASSAGE_SEC, requires: { type: 'item', item: 'corde', op: 'gte', value: 1 }, requiresText: 'Le courant est fort : il te faut une corde pour traverser le gué.' },
  { id: 'pont', name: 'Le vieux pont de bois', emoji: '🌉', from: { x: 7, y: 10 }, to: { x: 7, y: 12 }, twoWay: true, travelSec: PASSAGE_SEC },
  { id: 'eboulis', name: 'L’éboulis', emoji: '🪨', from: { x: 13, y: 4 }, to: { x: 13, y: 6 }, twoWay: true, hidden: true, chance: 30, travelSec: PASSAGE_SEC, requires: { type: 'tool', item: 'pioche' }, requiresText: 'Des rochers barrent le passage : il faut une pioche pour dégager l’éboulis.', text: '🪨 **Passage découvert : l’éboulis !** Derrière les rochers, une pente descend vers le Marais.' },
];

// ---------------------------------------------------------------------------
// Bâtiments
// ---------------------------------------------------------------------------
const ACCENT = 0x0a6b45;

/** Écrans communs : inventaire et échange. */
// Mes bâtiments (Louis, 4 décembre) : depuis l'inventaire, l'état des bâtiments que le joueur possède.
const ownedButton = { ...go('🏠 Mes bâtiments', 'proprietes'), visibleIf: { type: 'lord' } };
const propertiesScreen = (accent, back) => ({ id: 'proprietes', name: 'Mes bâtiments', blocks: [notice(), widget({ kind: 'player.properties', accent }), buttons([go('↩️ Mon inventaire', back), go('🔄 Actualiser', 'proprietes')])] });
function commonScreens(accent) {
  return [
    {
      id: 'inventaire',
      name: 'Mon inventaire',
      blocks: [
        widget({ kind: 'player.sheet', stats: ['ecus', 'energie', 'xp'], jobs: true, accent }),
        notice(),
        widget({ kind: 'player.consumables', title: '🎒 Mon inventaire', all: true, accent }),
        buttons([go('↩️ Retour', 'accueil'), go('🤝 Échanger', 'echange', { style: 'success' }), go('📚 Carnet de recettes', 'carnet'), ownedButton, go('🔄 Actualiser', 'inventaire')]),
      ],
    },
    propertiesScreen(accent, 'inventaire'),
    { id: 'carnet', name: 'Carnet de recettes', blocks: [notice(), widget({ kind: 'recipes.book', accent }), buttons([go('↩️ Mon inventaire', 'inventaire'), go('🔄 Actualiser', 'carnet')])] },
    { id: 'echange', name: 'Échange', blocks: [notice(), widget({ kind: 'trade', trade: 'echange' }), buttons([go('↩️ Mon inventaire', 'inventaire'), go('🔄 Actualiser', 'echange')])] },
  ];
}
const tradeModule = () => ({ type: 'trade', id: 'echange', name: 'Échange', emoji: '🤝', currency: 'ecus', expireSec: 60, screen: 'echange' });

/** Bâtiment à construire : un accueil, ses travaux, l'inventaire. */
function workshop(id, name, emoji, intro, acts, extra = {}) {
  const ACCENT = COLORS[id] ?? 0x0a6b45;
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
          header(`${emoji} ${name.toUpperCase()}`, intro, [INFO.niveau, `${INFO.bourse} · ${INFO.endurance}`, `${INFO.sac} · ${INFO.metier}`], ACCENT),
          notice(),
          widget({ kind: 'activity.board', activity: 'travaux', accent: ACCENT }),
          ...(extra.blocks ?? []),
          buttons([go('🎒 Mon inventaire', 'inventaire'), go('📚 Carnet de recettes', 'carnet'), go('🔨 Améliorer', 'ameliorer'), go('🔄 Actualiser', 'accueil')]),
        ],
      },
      upgradeScreen(ACCENT),
      ...commonScreens(ACCENT),
      ...(extra.screens ?? []),
    ],
    homeScreen: 'accueil',
    ...(extra.levels ? { levels: extra.levels } : {}),
  };
}
/** Écran « Améliorer » : chantier collectif vers le niveau suivant. */
const upgradeScreen = (accent) => ({ id: 'ameliorer', name: 'Améliorer', blocks: [notice(), widget({ kind: 'building.upgrade', accent }), buttons([go('↩️ Retour', 'accueil'), go('🎒 Mon inventaire', 'inventaire'), go('🔄 Actualiser', 'ameliorer')])] });
/**
 * Vie du Royaume (Louis, 4 décembre) : seigneurie (titre acheté au Roi, part des ventes, impôt chaque jour),
 * commandes du lieu (réserve sous sa cible) et petites annonces.
 */
const lordship = (title, price, tax, inventory, supplier) => ({
  type: 'lordship', id: 'seigneurie', name: 'Titre de propriété', emoji: '👑', title, currency: 'ecus', price, tax, periodHours: 24, graceMissed: 1, maxPerPlayer: 1, forSaleDays: 7, crownDays: 14,
  ...(inventory ? { supplier: { name: supplier?.[0] ?? 'Le charretier', emoji: supplier?.[1] ?? '🐴', inventory, priceFactor: 2, maxPerDay: 50 } } : {}),
});
const contracts = (inventory) => ({ type: 'contracts', id: 'commandes', name: 'Commandes', emoji: '📜', inventory, currency: 'ecus', batch: 15, maxOpen: 3, bonusPercent: 25, holdMinutes: 120, expireHours: 48 });
function lifeScreens(accent, back, backLabel, o = {}) {
  const nav = (id) => buttons([go(backLabel, back), go('🎒 Mon inventaire', 'inventaire'), go('🔄 Actualiser', id)]);
  return [
    ...(o.lord === false ? [] : [{ id: 'seigneurie', name: 'Propriété', blocks: [notice(), widget({ kind: 'lordship.manor', lordship: 'seigneurie', accent }), nav('seigneurie')] }]),
    ...(o.contracts === false ? [] : [{ id: 'commandes', name: 'Commandes', blocks: [notice(), widget({ kind: 'contracts.board', contracts: 'commandes', accent }), nav('commandes')] }]),
    ...(o.ads ? [{ id: 'annonces', name: 'Petites annonces', blocks: [notice(), widget({ kind: 'ads.board', ads: 'annonces', accent }), nav('annonces')] }] : []),
  ];
}
/** Deux niveaux d'amélioration : travaux plus rapides et plus rentables. */
const workshopLevels = (l2, l3, max) => [
  { name: 'Agrandi', description: 'Plus d’outils, plus de bras : les travaux vont plus vite et rapportent plus.', costs: l2, speed: 0.75, yield: 1.25, ...(max ? { max: max(2) } : {}) },
  { name: 'Renommé', description: 'Le meilleur de la région : encore plus vite, encore plus.', costs: l3, speed: 0.6, yield: 1.5, ...(max ? { max: max(3) } : {}) },
];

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
  activity('grand-chene', 'Abattre un grand chêne', '🌳', {
    duration: 240,
    costs: [energy(10)],
    job: 'bucheron',
    when: atLevel('camp', 2),
    results: [
      { weight: 80, label: '10 bûches', actions: [give('buche', 10)] },
      { weight: 20, label: '10 bûches et un nid de plumes', actions: [give('buche', 10), give('plume', 2)] },
    ],
  }),
], { levels: workshopLevels({ buche: 40, pierre: 20 }, { planche: 100, pierre: 100 }) });
const scierie = workshop('scierie', 'Scierie', '🪚', 'Le ronflement de la scie : ici, les bûches deviennent des planches.', [
  activity('scier', 'Scier des planches', '🪚', { duration: 120, costs: [energy(6), take('buche', 2)], job: 'artisan', actions: [give('planche', 2)], label: '2 planches', description: '2 bûches → 2 planches' }),
  activity('serie', 'Scier en série', '🪚', { duration: 240, costs: [energy(8), take('buche', 6)], job: 'artisan', actions: [give('planche', 8)], label: '8 planches', description: '6 bûches → 8 planches', when: atLevel('scierie', 2) }),
], { levels: workshopLevels({ buche: 100, pierre: 50 }, { planche: 250, pierre: 200, lingot: 10 }) });
const moulin = workshop('moulin', 'Moulin', '🌀', 'Les ailes tournent au vent : farine et pain chaud.', [
  activity('moudre', 'Moudre le blé', '🌀', { duration: 90, costs: [energy(3), take('gerbe', 2)], job: 'fermier', actions: [give('farine', 1)], label: '1 sac de farine', description: '2 gerbes → 1 sac de farine' }),
  activity('cuire', 'Cuire du pain', '🍞', { duration: 150, costs: [energy(3), take('farine', 1), take('buche', 1)], job: 'cuisinier', actions: [give('pain', 3)], label: '3 pains', description: '1 farine + 1 bûche → 3 pains' }),
  activity('soupe', 'Cuire une soupe du marais', '🥣', { duration: 120, costs: [energy(3), take('herbes', 2), take('champignon', 2), take('poisson', 1)], job: 'cuisinier', actions: [give('soupe', 2)], label: '2 soupes', description: '2 herbes + 2 champignons + 1 poisson → 2 soupes', when: knows('rec-soupe') }),
  activity('fournee', 'Grande fournée', '🥖', { duration: 300, costs: [energy(6), take('farine', 3), take('buche', 2)], job: 'cuisinier', actions: [give('pain', 12)], label: '12 pains', description: '3 farines + 2 bûches → 12 pains', when: atLevel('moulin', 2) }),
], { levels: workshopLevels({ planche: 150, pierre: 150 }, { planche: 400, pierre: 400, lingot: 20 }) });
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
  activity('corde', 'Tresser une corde', '🪢', { duration: 90, costs: [energy(3), take('herbes', 3), take('plume', 1)], job: 'pecheur', actions: [give('corde', 1)], label: '1 corde', description: '3 herbes + 1 plume → 1 corde', when: knows('rec-corde') }),
  activity('large', 'Pêcher au large', '⛵', {
    duration: 300,
    costs: [energy(10)],
    job: 'pecheur',
    when: atLevel('port', 2),
    results: [
      { weight: 70, label: '8 poissons', actions: [give('poisson', 8)] },
      { weight: 25, label: '8 poissons et une plume de goéland', actions: [give('poisson', 8), give('plume', 1)] },
      { weight: 5, label: 'Un coffret remonté dans le filet !', actions: [give('piece', 2), give('gemme', 1)] },
    ],
  }),
], { levels: workshopLevels({ planche: 150, buche: 100 }, { planche: 400, pierre: 250, corde: 10 }) });
/** Point d'arrivée d'une zone : explorer, inventaire, Livre, quêtes, échange (pas de commerce). */
function hub(id, name, emoji, intro) {
  const ACCENT = COLORS[id] ?? 0x0a6b45;
  return {
    id,
    name,
    emoji,
    accentColor: ACCENT,
    entrance: { text: intro, button: `Entrer : ${name}`, buttonEmoji: emoji },
    modules: [tradeModule()],
    screens: [
      {
        id: 'accueil',
        name: 'Accueil',
        blocks: [
          header(`${emoji} ${name.toUpperCase()}`, intro, [INFO.region, `${INFO.bourse} · ${INFO.endurance}`, INFO.sac], ACCENT),
          notice(),
          menu(
            `📋 ${name}`,
            [
              section('🧭 Explorer', 'Marcher dans la région, fouiller, découvrir des lieux et des passages', 'Explorer', 'explorer', { style: 'success' }),
              section('📜 Quêtes', 'Les quêtes du Royaume, communes à tous, et la tienne', 'Mes quêtes', 'quetes'),
              section('📖 Livre du village', 'Les lieux décrits par les habitants, et comment y aller', 'Lire', 'livre'),
            ],
            ACCENT,
          ),
          buttons([go('🎒 Mon inventaire', 'inventaire'), go('📚 Carnet de recettes', 'carnet'), go('🔄 Actualiser', 'accueil')]),
        ],
      },
      { id: 'explorer', name: 'Explorer', blocks: [text(`-# ${emoji} ${name} · ${INFO.endurance} · ${INFO.sac}`), notice(), widget({ kind: 'map', accent: ACCENT }), buttons([go(`${emoji} ${name}`, 'accueil'), go('📖 Livre du village', 'livre'), go('🎒 Mon inventaire', 'inventaire'), go('🔄 Actualiser', 'explorer')])] },
      { id: 'quetes', name: 'Mes quêtes', blocks: [notice(), widget({ kind: 'quest.board', title: '📜 Mes quêtes', accent: ACCENT }), buttons([go('↩️ Retour', 'accueil'), go('🔄 Actualiser', 'quetes')])] },
      { id: 'livre', name: 'Livre du village', blocks: [notice(), widget({ kind: 'map.book', accent: ACCENT }), buttons([go('↩️ Retour', 'accueil'), go('🧭 Explorer', 'explorer')])] },
      ...commonScreens(ACCENT),
    ],
    // On arrive dans la région en marchant : l'écran s'ouvre sur la marche (avec le récit de l'arrivée).
    homeScreen: 'explorer',
  };
}
const hubs = [
  hub('camp-oree', 'Camp de l’orée', '⛺', 'Quelques tentes au bord de la Forêt profonde. D’ici partent les expéditions sous les arbres.'),
  hub('refuge', 'Refuge du col', '🛖', 'Une cabane de pierre adossée à la montagne, un feu qui ne s’éteint jamais.'),
  hub('cabane', 'Cabane du passeur', '🏚️', 'Une cabane sur pilotis. Le passeur connaît chaque chenal du marais.'),
  hub('ponton', 'Le Ponton', '⛵', 'Un ponton de bois où accostent les barques de la côte.'),
];

// La Place du village : le seul lieu au départ.
const place = {
  id: 'place',
  name: 'Place du village',
  emoji: '⛲',
  accentColor: ACCENT,
  entrance: { text: 'Le cœur du Royaume : d’ici partent toutes les expéditions.', button: 'Entrer sur la Place', buttonEmoji: '⛲' },
  modules: [
    // La Monnaie royale : le métal à frapper (world.economy.mint).
    { type: 'inventory', id: 'coffre', name: 'Coffre de la Monnaie', emoji: '⚒️', max: 400, initial: { lingot: 20, minerai: 30 }, targets: { minerai_cuivre: 60, minerai_etain: 60, minerai: 90, lingot: 30, minerai_argent: 30, minerai_or: 15 } },
    { type: 'contracts', id: 'commandes-monnaie', name: 'Commandes de la Monnaie', emoji: '⚒️', inventory: 'coffre', currency: 'ecus', batch: 20, maxOpen: 4, bonusPercent: 25, holdMinutes: 120, expireHours: 48 },
    { type: 'inventory', id: 'reserve', name: 'Réserve du village', emoji: '📦', max: 80, initial: { pain: 30, corde: 4, buche: 20, pierre: 20, sac: 3, blason: 10, banniere: 5, statue: 2 }, targets: { buche: 60, pierre: 60, minerai: 30, gerbe: 40, herbes: 30, champignon: 30, baies: 30, poisson: 30, plume: 20, planche: 40, lingot: 20, piece: 10, gemme: 5, pain: 40, corde: 10 } },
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
        { id: 'sac', name: 'Sac de cuir (+40 places)', emoji: '🎒', category: 'Outils', stockItem: 'sac', price: 40, effects: [], takeaway: { item: 'sac', surcharge: 0 } },
        { id: 'charrette', name: 'Charrette à bras (+100 places)', emoji: '🛒', category: 'Outils', stockItem: 'charrette', price: 150, effects: [], takeaway: { item: 'charrette', surcharge: 0 }, when: atLevel('place', 2) },
        { id: 'buche', name: 'Bûche', emoji: '🪵', category: 'Matériaux', stockItem: 'buche', price: 4, effects: [], takeaway: { item: 'buche', surcharge: 0 } },
        { id: 'pierre', name: 'Pierre', emoji: '🪨', category: 'Matériaux', stockItem: 'pierre', price: 4, effects: [], takeaway: { item: 'pierre', surcharge: 0 } },
        { id: 'planche', name: 'Planche', emoji: '🟫', category: 'Matériaux', stockItem: 'planche', price: 8, effects: [], takeaway: { item: 'planche', surcharge: 0 } },
        { id: 'blason', name: 'Blason familial', emoji: '🛡️', category: 'Prestige', stockItem: 'blason', price: 2000, effects: [], takeaway: { item: 'blason', surcharge: 0 } },
        { id: 'banniere', name: 'Bannière brodée', emoji: '🚩', category: 'Prestige', stockItem: 'banniere', price: 5000, effects: [], takeaway: { item: 'banniere', surcharge: 0 } },
        { id: 'statue', name: 'Statue à ton effigie', emoji: '🗿', category: 'Prestige', stockItem: 'statue', price: 20000, effects: [], takeaway: { item: 'statue', surcharge: 0 } },
      ],
    },
    {
      type: 'buyback',
      id: 'comptoir',
      name: 'Le comptoir du village',
      inventory: 'reserve',
      currency: 'ecus',
      prices: { buche: 2, pierre: 2, minerai: 4, gerbe: 2, herbes: 2, champignon: 3, baies: 2, poisson: 3, plume: 3, planche: 5, lingot: 15, piece: 20, gemme: 60, carte_tresor: 25 },
      emptyFactor: 1.5,
      tiers: [{ maxRatio: 0.25, factor: 1.3 }, { maxRatio: 0.5, factor: 1.15 }, { maxRatio: 0.8, factor: 1 }],
      aboveFactor: 0.8,
      quantities: [1, 5, 10],
    },
    tradeModule(),
    { type: 'stalls', id: 'echoppes', name: 'Les échoppes', emoji: '🏪', currency: 'ecus', buildCost: { buche: 10, pierre: 5 }, buildPrice: 20, capacity: 100, maxListings: 3, taxPercent: 5, excludeCategories: ['Titres'],
      // Agrandir son échoppe : plus d'objets en vente, plus de place ; chaque niveau coûte bien plus que le précédent.
      levels: [
        { name: 'Étal couvert', costs: { planche: 15, pierre: 15 }, price: 60, capacity: 200, maxListings: 6 },
        { name: 'Boutique', costs: { planche: 50, pierre: 50, lingot: 5 }, price: 200, capacity: 400, maxListings: 10 },
        { name: 'Comptoir de marchand', costs: { planche: 150, pierre: 150, lingot: 20 }, price: 600, capacity: 800, maxListings: 15 },
      ] },
    // Vie du Royaume (Louis, 4 décembre) : commandes du village, petites annonces, seigneur de la Place.
    { type: 'contracts', id: 'commandes', name: 'Commandes du village', emoji: '📜', inventory: 'reserve', currency: 'ecus', batch: 20, maxOpen: 4, bonusPercent: 25, holdMinutes: 120, expireHours: 48 },
    { type: 'ads', id: 'annonces', name: 'Petites annonces', emoji: '📌', currency: 'ecus', maxPerPlayer: 3, durationHours: 72, excludeCategories: ['Titres'] },
  ],
  screens: [
    {
      id: 'accueil',
      name: 'Accueil',
      blocks: [
        header(
          '⛲ PLACE DU VILLAGE',
          'Une fontaine, quelques maisons, et tout autour l’inconnu. Le Royaume ne demande qu’à grandir : explorez, décrivez ce que vous trouvez dans le Livre du village, et bâtissez ensemble.',
          ['👑 **Roi du Royaume :** {king.name}', INFO.niveau, `${INFO.bourse} · ${INFO.endurance}`, `${INFO.sac} · ${INFO.meteo}`],
          COLORS.place,
        ),
        notice(),
        menu(
          '📋 Sur la Place',
          [
            section('🧭 Explorer le Royaume', 'Sortir du village pas à pas, fouiller, trouver des lieux, des plans et des passages', 'Explorer', 'explorer', { style: 'success' }),
            section('📜 Quêtes', 'Les quêtes du Royaume, communes à tous, et ta quête personnelle', 'Mes quêtes', 'quetes'),
            section('🛒 Le colporteur', 'Pain, cordes, matériaux, sac de cuir… pris dans la réserve du village', 'Acheter', 'colporteur'),
            section('💰 Le comptoir', 'Vends tes ressources au village : il paie mieux ce qui manque', 'Vendre', 'vendre'),
            section('🏪 Les échoppes', 'Les étals des habitants : ranger ses affaires, vendre, acheter aux autres', 'Échoppes', 'echoppes'),
            section('📌 Petites annonces', 'Je cherche, je vends : on te répond même quand tu n’es pas là', 'Annonces', 'annonces'),
            section('📜 Commandes du village', 'La réserve manque de quelque chose ? Livre-le et sois payé', 'Commandes', 'commandes'),
            section('🏛️ La Monnaie royale', 'Le Trésor de la Couronne, le métal à frapper, la presse', 'Monnaie', 'monnaie'),
            section('🔨 Améliorer la Place', 'Une réserve plus grande, des charrettes chez le colporteur', 'Améliorer', 'ameliorer'),
          ],
          COLORS.place,
        ),
        buttons([go('🎒 Mon inventaire', 'inventaire'), go('📖 Livre du village', 'livre'), go('📦 Réserve du village', 'stock'), go('🔄 Actualiser', 'accueil')]),
        // La salle du trône : le bouton n'apparaît qu'au Roi.
        buttons([{ ...go('👑 Salle du trône', 'trone', { style: 'primary' }), visibleIf: { type: 'king' } }]),
      ],
    },
    { id: 'trone', name: 'Salle du trône', blocks: [notice(), widget({ kind: 'crown.throne', accent: 0xe0b04f }), buttons([go('↩️ Place', 'accueil'), go('🏛️ La Monnaie', 'monnaie'), go('🔄 Actualiser', 'trone')])] },
    upgradeScreen(ACCENT),
    ...lifeScreens(ACCENT, 'accueil', '↩️ Place', { ads: true, lord: false }),
    { id: 'monnaie', name: 'La Monnaie royale', blocks: [notice(), widget({ kind: 'economy.mint', accent: ACCENT }), buttons([go('↩️ Place', 'accueil'), go('⚒️ Apporter du métal', 'monnaie-commandes', { style: 'success' }), go('🔄 Actualiser', 'monnaie')])] },
    { id: 'monnaie-commandes', name: 'Commandes de la Monnaie', blocks: [notice(), widget({ kind: 'contracts.board', contracts: 'commandes-monnaie', accent: ACCENT }), buttons([go('↩️ La Monnaie', 'monnaie'), go('🎒 Mon inventaire', 'inventaire'), go('🔄 Actualiser', 'monnaie-commandes')])] },
    // Échoppes des joueurs (Louis, 4 décembre) : chacun bâtit la sienne, y range ses affaires et vend aux autres.
    { id: 'echoppes', name: 'Les échoppes', blocks: [notice(), widget({ kind: 'stalls.market', stalls: 'echoppes', accent: ACCENT }), buttons([go('↩️ Place', 'accueil'), go('🎒 Mon inventaire', 'inventaire'), go('🔄 Actualiser', 'echoppes')])] },
    { id: 'explorer', name: 'Explorer', blocks: [text(`-# ⛲ Place du village · ${INFO.endurance} · ${INFO.sac}`), notice(), widget({ kind: 'map', accent: ACCENT }), buttons([go('↩️ Place', 'accueil'), go('📖 Livre du village', 'livre'), go('🎒 Mon inventaire', 'inventaire'), go('🔄 Actualiser', 'explorer')])] },
    { id: 'quetes', name: 'Mes quêtes', blocks: [notice(), widget({ kind: 'quest.board', title: '📜 Mes quêtes', accent: ACCENT }), buttons([go('↩️ Place', 'accueil'), go('🔄 Actualiser', 'quetes')])] },
    { id: 'stock', name: 'Stock', blocks: [notice(), widget({ kind: 'inventory.stock', views: [{ label: 'Réserve du village', emoji: '📦', inventory: 'reserve', buyback: 'comptoir' }] }), buttons([go('↩️ Place', 'accueil'), go('🔄 Actualiser', 'stock')])] },
    { id: 'livre', name: 'Livre du village', blocks: [notice(), widget({ kind: 'map.book', accent: ACCENT }), buttons([go('↩️ Place', 'accueil'), go('🧭 Explorer', 'explorer')])] },
    { id: 'colporteur', name: 'Le colporteur', blocks: [notice(), widget({ kind: 'shop.catalog', shop: 'colporteur', checkoutScreen: 'colporteur-achat', accent: ACCENT, filters: false }), buttons([go('↩️ Place', 'accueil'), go('🎒 Mon inventaire', 'inventaire')])] },
    { id: 'colporteur-achat', name: 'Achat', blocks: [widget({ kind: 'shop.checkout', backScreen: 'colporteur', prompt: '« Bonne route, voyageur ! »', accent: ACCENT }), notice()] },
    { id: 'vendre', name: 'Vendre', blocks: [notice(), widget({ kind: 'buyback.sell', buyback: 'comptoir', accent: ACCENT }), buttons([go('↩️ Place', 'accueil'), go('🎒 Mon inventaire', 'inventaire')])] },
    ...commonScreens(ACCENT),
  ],
  homeScreen: 'accueil',
  // Améliorer la Place : une réserve plus grande, la charrette chez le colporteur.
  levels: [
    { name: 'Place pavée', description: 'Des pavés, un grand entrepôt : la réserve contient bien plus, et le colporteur vend des charrettes.', costs: { pierre: 150, planche: 60 }, max: { reserve: 150 } },
    { name: 'Grand marché', description: 'Le cœur marchand du Royaume : une réserve immense.', costs: { pierre: 500, planche: 300, lingot: 30 }, max: { reserve: 300 } },
  ],
};

// ---------------------------------------------------------------------------
// Les lieux de la bêta « La Nuit de la Sainte Pelle » (demandé par Louis le 3 décembre)
// ---------------------------------------------------------------------------
// Repris tels quels depuis content/sainte-pelle/world.json (régénérer d'abord scripts/content/sainte-pelle.mjs).
// Leurs conditions dépendent des variables du scénario : ces variables sont figées sur un « jour calme »
// (aucun événement ne les change), donc pas de tempête, d'incendie, de messe ni de finale. Ils deviennent des
// bâtiments à construire sur la carte. Leurs sons sont ceux de la Médiathèque du serveur.
const beta = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../content/sainte-pelle/world.json'), 'utf8'));
const CALME = { t: 5, acte: 'veille', phase: 'calme', meteo: 'soleil', monde: 'ouvert', apocalypse: 'non' };
const betaVariables = beta.variables.map((v) => (v.id in CALME ? { ...v, initial: CALME[v.id] } : v));
const BETA_LIEUX = ['taverne', 'mine', 'forge', 'foret', 'ferme', 'pont', 'eglise'];
// Titres de propriété des lieux qui vendent (Louis, 4 décembre) : achetés à la Couronne, impôt de 1 % du prix par
// jour ; la Place reste au Roi. Fournisseur (PNJ) : livre chaque jour ce que le propriétaire commande, au prix fort.
const LORDS = {
  taverne: ['Propriétaire de la Taverne', 25000, 250, ['Le brasseur ambulant', '🛒']],
  forge: ['Propriétaire de la Forge', 20000, 200, ['Le marchand de fer', '⚒️']],
  pont: ['Propriétaire du Pont', 12000, 120],
  mine: ['Propriétaire de la Mine', 10000, 100],
  foret: ['Propriétaire de la Forêt', 10000, 100],
  ferme: ['Propriétaire de la Ferme', 10000, 100],
};
// Les lieux de la bêta n'acceptent qu'un métier à la fois (« Devenir forgeron »… seulement sans métier) : le monde fait de même.
const betaBuildings = beta.buildings
  .filter((b) => BETA_LIEUX.includes(b.id))
  .map((b) => {
    // Stock max : le double de ce que le lieu vise (au moins 60), agrandi par les niveaux.
    const base = Object.fromEntries(b.modules.filter((m) => m.type === 'inventory').map((m) => [m.id, Math.max(60, 2 * Math.max(0, ...Object.values(m.targets ?? {}), ...Object.values(m.initial ?? {})))]));
    const home = b.screens.find((s) => s.id === b.homeScreen);
    const rows = home.blocks.filter((x) => x.type === 'buttons');
    rows.at(-1).buttons.push(go('🔨 Améliorer', 'ameliorer'));
    // Commandes : la réserve qui a des cibles (la taverne : sa grande réserve ; les autres : leur étal).
    const stock = b.modules.filter((m) => m.type === 'inventory' && Object.keys(m.targets ?? {}).length).sort((x, y) => Object.keys(y.targets).length - Object.keys(x.targets).length)[0];
    const lord = LORDS[b.id];
    const life = [...(stock ? [go('📜 Commandes', 'commandes')] : []), ...(lord ? [go('👑 Propriété', 'seigneurie')] : [])];
    if (life.length) {
      const i = home.blocks.indexOf(rows.at(-1));
      home.blocks.splice(i + 1, 0, buttons(life));
    }
    const accent = b.accentColor ?? ACCENT;
    const inv = b.screens.find((s) => s.id === 'inventaire');
    const invRow = inv?.blocks.filter((x) => x.type === 'buttons').at(-1);
    if (invRow) invRow.buttons.splice(invRow.buttons.length - 1, 0, ownedButton);
    if (inv) b.screens.push(propertiesScreen(accent, 'inventaire'));
    return {
      ...b,
      modules: [...b.modules.map((m) => (m.type === 'inventory' ? { ...m, max: base[m.id] } : m)), ...(stock ? [contracts(stock.id)] : []), ...(lord ? [lordship(lord[0], lord[1], lord[2], stock?.id, lord[3])] : [])],
      screens: [...b.screens, { ...upgradeScreen(accent), blocks: [notice(), widget({ kind: 'building.upgrade', accent }), buttons([go('↩️ Retour', b.homeScreen), go('🔄 Actualiser', 'ameliorer')])] }, ...lifeScreens(accent, b.homeScreen, '↩️ Retour', { lord: !!lord, contracts: !!stock })],
      levels: workshopLevels({ planche: 60, pierre: 60 }, { planche: 200, pierre: 200, lingot: 15 }, (lvl) => Object.fromEntries(Object.entries(base).map(([k, v]) => [k, v * lvl]))),
    };
  });
// Personnages : chacun dans son lieu, Maëlis sur la Place (Louis, 5 décembre) ; personne ne se déplace.
const betaCharacters = (beta.characters ?? []).filter((c) => BETA_LIEUX.includes(c.home) || c.home === 'place').map(({ moves, ...c }) => c);

// Ambiances (Louis, 5 décembre) : celles « calmes » de la bêta, la même pour tous les lieux du même genre,
// bien plus douces (settings.ambienceVolume) — le volume trop fort était l'une des principales remarques des testeurs.
const AMBIENCE = {
  place: 'place-calme',
  taverne: 'taverne-calme',
  mine: 'mine-calme',
  refuge: 'mine-calme', // col de montagne : la roche
  forge: 'forge-calme',
  foret: 'foret-calme',
  'camp-oree': 'foret-calme',
  camp: 'foret-calme',
  scierie: 'foret-calme',
  ferme: 'ferme-calme',
  moulin: 'ferme-calme',
  pont: 'pont-calme',
  port: 'pont-calme',
  ponton: 'pont-calme',
  cabane: 'pont-calme', // marais : l'eau
  eglise: 'eglise-calme',
};
const betaAudio = Object.fromEntries((beta.buildings ?? []).map((b) => [b.id, b.audio ?? {}]));
// La musique du lieu reste (Edgar en joue quand on la lui demande), mais plus de moments de musique au hasard.
const withAudio = (b) => {
  if (!AMBIENCE[b.id]) return b;
  const old = betaAudio[b.id] ?? {};
  return { ...b, audio: { ambience: AMBIENCE[b.id], ...(old.welcome ? { welcome: old.welcome } : {}), ...(old.music ? { music: old.music } : {}), volume: 0.5 } };
};

// Coûts (Louis, 4 décembre) : seuls le camp de bûcherons et la mine sont bon marché (ils donnent les matières
// premières) ; ensuite, chaque palier de construction et d'amélioration coûte bien plus que le précédent.
const plans = [
  // Bon marché : les matières premières.
  { building: 'camp', terrains: ['foret'], costs: { buche: 6, pierre: 2 }, onBuilt: [xp(15)] },
  { building: 'mine', terrains: ['colline'], costs: { buche: 8, pierre: 3 }, onBuilt: [xp(15)] },
  // Premier palier : quelques dizaines de matériaux.
  { building: 'foret', terrains: ['foret'], costs: { buche: 30, pierre: 12 }, onBuilt: [xp(25)] },
  { building: 'ferme', terrains: ['plaine'], costs: { buche: 30, pierre: 15, gerbe: 10 }, onBuilt: [xp(25)] },
  { building: 'scierie', terrains: ['foret'], costs: { buche: 40, pierre: 20 }, onBuilt: [xp(30)] },
  // Deuxième palier : planches, minerai, et le plan à trouver.
  { building: 'forge', terrains: ['colline', 'plaine'], costs: { pierre: 80, buche: 50, minerai: 20 }, onBuilt: [xp(50)], when: knows('plan-forge') },
  { building: 'moulin', terrains: ['plaine'], costs: { planche: 60, pierre: 80, gerbe: 30 }, onBuilt: [xp(50)], when: knows('plan-moulin') },
  { building: 'port', terrains: ['berge'], costs: { planche: 70, buche: 60, corde: 3 }, onBuilt: [xp(50)], when: knows('plan-port') },
  { building: 'pont', terrains: ['berge'], costs: { planche: 80, pierre: 100, corde: 4 }, onBuilt: [xp(60)], when: knows('plan-pont') },
  { building: 'taverne', terrains: ['plaine', 'foret'], costs: { planche: 100, pierre: 80, buche: 60 }, onBuilt: [xp(60)], when: knows('plan-taverne') },
  // Le grand œuvre.
  { building: 'eglise', terrains: ['plaine', 'colline'], costs: { pierre: 300, planche: 200, lingot: 20, gemme: 3 }, onBuilt: [xp(150)], when: knows('plan-eglise') },
];

// ---------------------------------------------------------------------------
// Quêtes
// ---------------------------------------------------------------------------
/** Quête du Royaume : accomplie dès que le bâtiment est construit ; récompense selon son rang dans le parcours. */
const royal = (id, name, emoji, building, after, description, tier = after.length ? 2 : 1) => ({
  id,
  name,
  emoji,
  after,
  description,
  goal: { type: 'built', building },
  site: building,
  rewards: tier === 1 ? [stat('ecus', 15), xp(15)] : tier === 2 ? [stat('ecus', 25), xp(25)] : [stat('ecus', 60), xp(60)],
  success: `🏰 **Quête du Royaume accomplie : ${emoji} ${name}** ! Chaque habitant peut venir chercher sa part au panneau des quêtes.`,
});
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
    q('q01', 'Premiers pas hors du village', 'Le Roi', 1, [count('explorer', 'Explorer 3 lieux', 'map:explore', 3)], { featured: true, description: 'Place du village → 🧭 Explorer : Avancer, Gauche, Droite… chaque lieu nouveau se découvre au premier pas.' }),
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
    q('q13', 'Le passage secret', 'Le Roi', 3, [count('passage', 'Découvrir un passage caché', ['map:passage:col', 'map:passage:eboulis'], 1)]),
    q('q15', 'Au-delà de la lisière', 'Le Roi', 1, [count('foret', 'Entrer dans la Forêt profonde', 'map:zone:foret', 1)], { description: 'Depuis la Place, marche vers l’ouest jusqu’à la lisière : « Entrer dans la forêt ».' }),
    q('q16', 'Fouineur', 'Le Roi', 1, [count('fouiller', 'Fouiller 5 fois', 'map:investigate', 5)], { description: 'Branchages, cailloux, et parfois mieux : 🔎 Fouiller partout où tu passes.' }),
    q('q17', 'Main-d’œuvre', 'Le Roi', 1, [count('livrer', 'Livrer 5 matériaux sur un chantier', 'map:deliver', 5)], { description: 'Rejoins un chantier des quêtes du Royaume et livre-lui ce qu’il attend.' }),
    q('q18', 'De l’autre côté des arbres', 'Le Roi', 2, [count('cote', 'Gagner la Côte du Sud', 'map:zone:cote', 1)], { description: 'Traverse la Forêt profonde vers le sud… ou trouve le pont.' }),
    q('q19', 'Le passeur', 'Le Roi', 2, [count('marais', 'Entrer dans le Marais', 'map:zone:marais', 1)], { description: 'Au bord de la rivière, à l’est de la Vallée, un gué. Il te faudra une corde.' }),
    q('q20', 'Les cimes', 'Le Roi', 3, [count('monts', 'Atteindre les Monts du Nord', 'map:zone:monts', 1)], { description: 'Au pied des Crocs, au nord de la Vallée, un col se cache. Fouille.' }),
    q('q21', 'Pignon sur place', 'Le Roi', 2, [count('echoppe', 'Bâtir son échoppe sur la Place', 'stall:build', 1)], { description: 'Place du village → 🏪 Les échoppes : bâtis la tienne, range-y tes affaires.' }),
    q('q22', 'Le sens du commerce', 'Le Roi', 2, [count('vendre', 'Vendre 10 objets dans son échoppe', 'stall:sell', 10)], { description: 'Mets en vente ce que tu trouves : les autres t’achètent même quand tu n’es pas là.' }),
    q('q23', 'Le bon fournisseur', 'Le Roi', 1, [count('commande', 'Remplir une commande', 'contract:done', 1)], { description: 'Place du village → 📜 Commandes du village : accepte une commande, livre-la depuis ton sac.' }),
    q('q24', 'Avis à la population', 'Le Roi', 1, [count('annonce', 'Publier une petite annonce', 'ad:post', 1)], { description: 'Place du village → 📌 Petites annonces : « je cherche » ou « je vends ».' }),
    q('q25', 'Au service du village', 'Le Roi', 2, [count('livrer', 'Livrer 40 objets aux commandes', 'contract:deliver', 40)], { description: 'Les commandes des lieux paient chaque livraison, et une prime à qui les termine.' }),
    q('q26', 'Répondre à l’appel', 'Le Roi', 2, [count('repondre', 'Répondre à 5 objets de petites annonces', 'ad:fill', 5)], { description: 'Fournis ce que les autres cherchent, ou achète ce qu’ils vendent.' }),
    q('q27', 'Propriétaire terrien', 'Le Roi', 3, [count('titre', 'Acheter un bâtiment', 'lord:claim', 1)], { description: 'Chaque lieu qui vend a son titre de propriété (👑 Propriété) : toutes les ventes pour toi, la paie et l’impôt du Roi à ta charge.' }),
    q('q28', 'La presse de la Couronne', 'Le Roi', 2, [count('presse', 'Livrer 10 matériaux pour réparer la presse', 'mint:repair', 10)], { description: 'Quand la presse de la Monnaie casse, plus une pièce n’est frappée : Place du village → 🏛️ La Monnaie royale.' }),
    q('q14', 'Bâtisseur du Royaume', 'Le Roi', 3, [count('construire', 'Poser la dernière pierre d’un bâtiment', plans.map((p) => `map:build:${p.building}`), 1)]),
  ],
  // Quêtes du Royaume (Louis, 4 décembre) : communes à tous, en parcours de construction. Accomplies dès que le
  // bâtiment est construit ; chaque habitant récupère sa part au panneau des quêtes.
  royal: [
    royal('r-camp', 'Le camp de bûcherons', '🪓', 'camp', [], 'Marchez vers l’ouest jusqu’à la forêt, ouvrez un chantier sur une case de forêt (🏗️) et livrez-y bûches et pierres. Fouillez pour ramasser branchages et cailloux ; la réserve de la Place peut aussi aider.'),
    royal('r-foret', 'La Forêt de Sylvain', '🌳', 'foret', ['r-camp'], 'Un vrai domaine forestier : un chantier en forêt, encore du bois et de la pierre.'),
    royal('r-mine', 'La mine', '⛏️', 'mine', [], 'Trouvez une colline (au nord de la Vallée) et ouvrez-y le chantier de la mine.'),
    royal('r-ferme', 'La ferme', '🌾', 'ferme', ['r-camp'], 'Dans la plaine : du bois, de la pierre et quelques gerbes, ramassées en fouillant les champs.'),
    royal('r-scierie', 'La scierie', '🪚', 'scierie', ['r-foret'], 'En forêt : avec elle, les bûches deviennent des planches.'),
    royal('r-forge', 'La forge', '🔨', 'forge', ['r-mine', 'r-scierie'], 'Il faut d’abord trouver le plan de la forge (ruines, collines). Puis pierre, bois et un peu de minerai de la mine.'),
    royal('r-moulin', 'Le moulin', '🌀', 'moulin', ['r-ferme', 'r-scierie'], 'Il faut d’abord trouver le plan du moulin (dans des ruines). Puis planches de la scierie, pierre et gerbes de la ferme.'),
    royal('r-taverne', 'La taverne', '🍺', 'taverne', ['r-scierie'], 'Il faut d’abord trouver le plan de la taverne (dans des ruines). Un toit pour se retrouver : planches, pierre et bois.'),
    royal('r-port', 'Le port de pêche', '⚓', 'port', ['r-scierie'], 'Il faut d’abord trouver le plan du port (ruines, berges). Sur une berge de la Côte du Sud (de l’autre côté de la forêt) : planches, bois et une corde.'),
    royal('r-pont', 'Le pont', '🌉', 'pont', ['r-scierie'], 'Il faut d’abord trouver le plan du pont (dans des ruines). Sur une berge : planches, pierre et une corde.'),
    royal('r-eglise', 'L’église', '⛪', 'eglise', ['r-moulin', 'r-forge', 'r-taverne'], 'Le grand œuvre : il faut le plan de l’église (ruines, rare), beaucoup de pierre, des planches… et une gemme trouvée dans les collines ou les ruines.', 3),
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
  settings: {
    bag: { capacity: 60 }, maxActiveJobs: 1, maxActivities: 1, hideAboveLevel: true, voiceVolume: beta.settings.voiceVolume ?? 0.6, ambienceVolume: 0.09, timezone: 'Europe/Paris' },
  // Ce qui vient de la bêta l'emporte ; on ajoute ce qui n'existe que dans l'exploration.
  stats: [...beta.stats, ...stats.filter((x) => !beta.stats.some((y) => y.id === x.id))],
  items: [...beta.items, ...items.filter((x) => !beta.items.some((y) => y.id === x.id))],
  modifiers: beta.modifiers,
  jobs: [...beta.jobs, ...jobs.filter((x) => !beta.jobs.some((y) => y.id === x.id))],
  variables: betaVariables,
  newPlayer: { items: { ...(beta.newPlayer?.items ?? {}), pain: 2 } },
  characters: betaCharacters,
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
  knowledge,
  // Économie de la Couronne (Louis, 4 décembre) : la Couronne est la banque. Elle frappe chaque jour selon les
  // habitants actifs, avec le métal du coffre de la Monnaie ; sa presse casse parfois (les habitants la réparent).
  // Elle paie les dépenses des lieux sans propriétaire et encaisse leurs ventes, les impôts et les titres.
  economy: {
    currency: 'ecus',
    startTreasury: 5000,
    mintPerActive: 100,
    crownPays: true,
    wealthTax: { above: 5000, percent: 2 },
    upkeepPercentPerLevel: 50,
    mint: {
      building: 'place',
      inventory: 'coffre',
      // Chaque métal vaut plus ou moins à la frappe (Louis, 4 décembre) ; le métal courant part en premier,
      // l'or et l'argent restent en réserve tant qu'il en reste.
      recipes: [
        { inputs: { minerai_cuivre: 1 }, coins: 6 },
        { inputs: { minerai_etain: 1 }, coins: 6 },
        { inputs: { minerai: 1 }, coins: 8 },
        { inputs: { lingot_bronze: 1 }, coins: 50 },
        { inputs: { lingot: 1 }, coins: 60 },
        { inputs: { minerai_argent: 1 }, coins: 20 },
        { inputs: { lingot_argent: 1 }, coins: 140 },
        { inputs: { minerai_or: 1 }, coins: 40 },
        { inputs: { lingot_or: 1 }, coins: 300 },
      ],
      breakChance: 0.08,
      repair: { planche: 20, buche: 30, lingot: 5 },
      repairRewards: [stat('ecus', 3), xp(2)],
    },
  },
  // Gazette du Royaume (Louis, 4 décembre) : chaque soir dans le salon « la-gazette-du-royaume », créé automatiquement.
  gazette: {
    hour: 20,
    intro: '*Oyez, oyez, habitants du Royaume ! Voici ce qui s’est dit et fait en ce {date}.*',
    outro: '-# La gazette paraît chaque soir à 20 h. Vos exploits feront peut-être la une de demain !',
    channel: 'la-gazette-du-royaume',
  },
  map: { width: W, height: H, seed: 2026, origin: ORIGIN, movement: 'marche', deliverRewards: [stat('ecus', 1), xp(1)], reserve: { building: 'place', inventory: 'reserve' }, travelSecPerTile: 30, viewRadius: 4, nearRadius: 1, book: { maxEntries: 500 }, zones, zoneBorder: 'montagne', terrains, tiles, passages, plans },
  buildings: [place, ...hubs, camp, scierie, moulin, port, ...betaBuildings].map(withAudio),
};

// Un bâtiment de chaque sorte par région (Louis, 5 décembre : « au moins 1 par région »). Chaque plan est copié
// pour chaque région qui a son terrain : un vrai lieu à part (son salon, sa réserve, son propriétaire), bâti par un
// chantier de cette région. Le premier (dans l'ordre des régions) garde l'identifiant d'origine et ses personnages.
{
  const extraPlans = [];
  const extraBuildings = [];
  for (const p of world.map.plans) {
    const ok = zones.filter((z) => p.terrains.some((t) => (z.terrains[t] ?? 0) > 0));
    if (!ok.length) continue;
    const [first, ...rest] = ok;
    p.zones = [first.id];
    const b = world.buildings.find((x) => x.id === p.building);
    for (const z of rest) {
      const id = `${p.building}-${z.id}`;
      const c = structuredClone(b);
      c.id = id;
      c.name = `${b.name} (${z.name})`;
      // Le mot d'accueil est la voix d'un personnage, qui reste dans le lieu d'origine.
      if (c.audio?.welcome) delete c.audio.welcome;
      for (const m of c.modules) if (m.type === 'lordship' && m.title) m.title = `${m.title} (${z.name})`;
      extraBuildings.push(c);
      extraPlans.push({ ...structuredClone(p), building: id, zones: [z.id] });
    }
  }
  world.map.plans.push(...extraPlans);
  world.buildings.push(...extraBuildings);
  const copies = (id) => world.map.plans.filter((p) => p.building === id || p.building.startsWith(`${id}-`) && zones.some((z) => p.building === `${id}-${z.id}`)).map((p) => p.building);
  // Quêtes du Royaume : accomplies au premier bâtiment de la sorte, dans n'importe quelle région.
  for (const r of world.quests.royal) {
    const ids = copies(r.goal.building);
    if (ids.length > 1) r.goal = { type: 'any', conditions: ids.map((building) => ({ type: 'built', building })) };
  }
  for (const x of world.quests.quests) for (const st of x.steps ?? []) if (st.tags?.some((t) => t.startsWith('map:build:'))) st.tags = world.map.plans.map((p) => `map:build:${p.building}`);
}

// Marche pas à pas (Louis, 5 décembre) : traverser la carte doit prendre du temps. Une case de plaine se traverse
// en 2 pas, une colline en 3, une forêt ou un marais en 4 ; chaque pas dure 6 à 9 s selon le terrain.
// La fouille dure 20 s, sur place.
const MARCHE = { plaine: [2, 6], berge: [2, 6], ruines: [2, 6], gue: [2, 8], colline: [3, 8], foret: [4, 8], marais: [4, 9] };
world.map.stepSec = 6;
for (const t of world.map.terrains) {
  const [steps, sec] = MARCHE[t.id] ?? [];
  if (steps) Object.assign(t, { steps, stepSec: sec });
  if (t.investigate) t.investigate.durationSec = 20;
}

if (RAPIDE) {
  // Trajet : 5 s par case ; exploration : 15 s, donc 20 s pour une case voisine. Fouille, délai et travaux : 20 s.
  world.map.travelSecPerTile = 5;
  for (const p of world.map.passages) p.travelSec = 20;
  for (const t of world.map.terrains) {
    if (t.exploreSec !== undefined) t.exploreSec = 15;
    if (t.investigate) Object.assign(t.investigate, { durationSec: 20, cooldownSec: 20 });
  }
  // Travaux, recettes et productions de tous les lieux (y compris ceux de la bêta).
  const fast = (o) => {
    if (Array.isArray(o)) return o.forEach(fast);
    if (!o || typeof o !== 'object') return;
    for (const k of ['durationSec', 'cooldownSec']) if (typeof o[k] === 'number' && o[k] > 20) o[k] = 20;
    Object.values(o).forEach(fast);
  };
  for (const b of world.buildings) fast(b.modules);
  world.description += ' (Mode test rapide : environ 20 secondes pour chaque action.)';
}

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(world, null, 2) + '\n');
console.log(`Monde écrit : ${out} (${world.buildings.length} bâtiments, carte ${W}×${H}, ${terrains.length} terrains, ${quests.quests.length} quêtes)`);
